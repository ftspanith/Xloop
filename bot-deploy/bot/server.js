'use strict';

const dns = require('node:dns');
const http = require('node:http');
const { connectDB, closeDB, recoverStaleQueueJobs } = require('../database/mongo');
const { TELEGRAM_WEBHOOK_SECRET } = require('../config/env');
const { safeSecretMatch, readJsonBody, retryTelegramCall, isTransientTelegramError } = require('./http-helpers');

if (typeof dns.setDefaultResultOrder === 'function') {
  try { dns.setDefaultResultOrder('ipv4first'); } catch {}
}
const { createConfiguredBot } = require('./app');
const { createResolverWorker } = require('./workers/resolver-worker');
const { reportError } = require('./services/error-monitor');
const { dispatchPendingStartupBroadcast } = require('./services/startup-broadcast');

const PORT = Number(process.env.PORT || 10000);
const WEBHOOK_PATH = '/telegram/webhook';
const WAKE_PATH = '/worker/wake';
const HYBRID_WORKER_ONLY = /^(?:1|true|yes)$/i.test(String(
  process.env.HYBRID_WORKER_ONLY || process.env.DISABLE_WEBHOOK_REGISTRATION || ''
).trim());

let server;
let bot;
let db;
let worker;
let shuttingDown = false;

async function handleRequest(req, res) {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;

  if (req.method === 'GET' && pathname === '/health') {
    if (worker) worker.poke();
    try {
      await db.command({ ping: 1 });
      const [pending, processing] = await Promise.all([
        db.collection('queue').countDocuments({ status: 'pending' }),
        db.collection('queue').countDocuments({ status: 'processing' }),
      ]);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({
        status: 'ok',
        service: 'xloop-telegrambot',
        hybridWorkerOnly: HYBRID_WORKER_ONLY,
        queue: { pending, processing },
      }));
    } catch {
      res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ status: 'degraded', service: 'xloop-telegrambot' }));
    }
    return;
  }

  if ((req.method === 'POST' || req.method === 'GET') && pathname === WAKE_PATH) {
    const providedSecret = req.headers['x-xloop-wake-secret'] || req.headers['x-telegram-bot-api-secret-token'];
    if (!safeSecretMatch(providedSecret, TELEGRAM_WEBHOOK_SECRET)) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    if (worker) worker.poke();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, woken: true }));
    return;
  }

  if (req.method !== 'POST' || pathname !== WEBHOOK_PATH) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
    return;
  }

  if (!safeSecretMatch(req.headers['x-telegram-bot-api-secret-token'], TELEGRAM_WEBHOOK_SECRET)) {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }

  try {
    const update = await readJsonBody(req);
    await bot.handleUpdate(update);
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    res.end('OK');
  } catch (error) {
    const status = Number(error.statusCode) || 500;
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: status === 500 ? 'Webhook processing failed' : error.message }));
    if (status === 500) {
      void reportError({ db, bot, error, context: { stage: 'telegram-webhook' } });
    }
  }
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Stopping Xloop Telegram Bot: ${signal}`);
  try { if (worker) await worker.stop(); } catch (error) { console.error('Worker shutdown error:', error.message); }
  if (server) {
    await new Promise(resolve => server.close(resolve));
  }
  try { await closeDB(); } catch (error) { console.error('Mongo shutdown error:', error.message); }
  process.exit(0);
}

async function main() {
  if (!TELEGRAM_WEBHOOK_SECRET || TELEGRAM_WEBHOOK_SECRET.length < 32) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET must be configured with at least 32 characters.');
  }

  db = await connectDB();
  const recovered = await recoverStaleQueueJobs(db);
  if (recovered) console.log(`Recovered ${recovered} stale queue job(s).`);
  bot = await createConfiguredBot(db, { onEnqueue: () => worker?.poke() });
  try {
    bot.botInfo = await retryTelegramCall(() => bot.telegram.getMe(), { attempts: 3, delayMs: 1000 });
  } catch (error) {
    if (!isTransientTelegramError(error)) throw error;
    console.warn('Telegram getMe deferred after retries:', error.message);
  }
  worker = createResolverWorker({
    db,
    bot,
    reportError,
    concurrency: Math.max(1, Number(process.env.RESOLVER_WORKER_CONCURRENCY) || 1),
    pollIntervalMs: Number(process.env.RESOLVER_WORKER_POLL_MS || 1500),
  });

  server = http.createServer((req, res) => {
    void handleRequest(req, res).catch(error => {
      console.error('HTTP handler error:', error.message);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal server error' }));
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '0.0.0.0', resolve);
  });

  const externalHost = (process.env.RENDER_EXTERNAL_HOSTNAME || '').trim();
  const configuredWebhook = (process.env.WEBHOOK_URL || '').trim();
  const webhookUrl = configuredWebhook || (externalHost ? `https://${externalHost}${WEBHOOK_PATH}` : '');

  if (HYBRID_WORKER_ONLY) {
    console.log('Hybrid worker mode active: skipping Telegram webhook registration on Render.');
  } else {
    if (!webhookUrl || !webhookUrl.startsWith('https://')) {
      throw new Error('Render HTTPS webhook URL is unavailable. Set WEBHOOK_URL or RENDER_EXTERNAL_HOSTNAME.');
    }

    let currentWebhookUrl = '';
    try {
      const info = await retryTelegramCall(() => bot.telegram.getWebhookInfo(), { attempts: 3, delayMs: 1000 });
      currentWebhookUrl = String(info?.url || '');
    } catch (error) {
      console.warn('Could not read existing webhook info:', error.message);
    }
    if (currentWebhookUrl !== webhookUrl) {
      try {
        await retryTelegramCall(() => bot.telegram.setWebhook(webhookUrl, {
          secret_token: TELEGRAM_WEBHOOK_SECRET,
          allowed_updates: ['message', 'callback_query'],
          drop_pending_updates: false,
        }), { attempts: 3, delayMs: 1000 });
      } catch (error) {
        if (currentWebhookUrl || isTransientTelegramError(error)) {
          console.warn('setWebhook skipped/deferred:', error.message);
        } else {
          throw error;
        }
      }
    }
  }

  try {
    const summary = await dispatchPendingStartupBroadcast({ db, bot });
    if (summary) {
      console.log(
        `Startup announcement complete: ${summary.delivered} delivered, ${summary.failed} failed, ${summary.blocked} blocked.`
      );
    }
  } catch (error) {
    console.error('Startup announcement failed:', error.message);
    await reportError({ db, bot, error, context: { stage: 'startup-broadcast' } });
  }

  worker.start();
  console.log(HYBRID_WORKER_ONLY
    ? 'Xloop Telegram Bot Render Chrome/background worker active (hybrid mode).'
    : `Xloop Telegram Bot webhook active on ${webhookUrl.replace(WEBHOOK_PATH, WEBHOOK_PATH)}; resolver worker active.`);
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', reason => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  console.error('Unhandled rejection:', error.message);
  if (db && bot) void reportError({ db, bot, error, context: { stage: 'unhandled-rejection' } });
});

main().catch(async error => {
  console.error('Startup failed:', error.message);
  if (db && bot) await reportError({ db, bot, error, context: { stage: 'startup' } });
  if (server) await new Promise(resolve => server.close(resolve));
  await closeDB();
  process.exit(1);
});
