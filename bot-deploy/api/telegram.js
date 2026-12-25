'use strict';

const { waitUntil } = require('@vercel/functions');
const { safeSecretMatch, readJsonBody, retryTelegramCall, isTransientTelegramError } = require('../bot/http-helpers');

let runtimePromise;

function resolveRenderWakeUrl() {
  const explicit = String(process.env.RENDER_WORKER_WAKE_URL || '').trim();
  if (explicit) return explicit;
  const external = String(process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  return external ? `${external}/worker/wake` : '';
}

async function wakeRenderWorker(fetchImpl = globalThis.fetch) {
  const wakeUrl = resolveRenderWakeUrl();
  if (!wakeUrl || typeof fetchImpl !== 'function') return false;
  const secret = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  try {
    const res = await fetchImpl(wakeUrl, {
      method: /\/health$/i.test(wakeUrl) ? 'GET' : 'POST',
      headers: {
        accept: 'application/json',
        ...(secret ? { 'x-xloop-wake-secret': secret } : {}),
      },
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(3000) : undefined,
    });
    return Boolean(res && res.ok);
  } catch {
    return false;
  }
}

async function getDefaultRuntime() {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const { connectDB, recoverStaleQueueJobs } = require('../database/mongo');
      const { createConfiguredBot } = require('../bot/app');
      const { createResolverWorker } = require('../bot/workers/resolver-worker');
      const { reportError } = require('../bot/services/error-monitor');

      const db = await connectDB();
      await recoverStaleQueueJobs(db).catch(() => 0);
      const bot = await createConfiguredBot(db, { syncCommands: false });
      try {
        bot.botInfo = await retryTelegramCall(() => bot.telegram.getMe(), { attempts: 3, delayMs: 800 });
      } catch (error) {
        if (!isTransientTelegramError(error)) throw error;
      }
      const worker = createResolverWorker({
        db,
        bot,
        reportError,
        concurrency: 1,
        pollIntervalMs: 250,
        allowBrowser: false,
        persistenceOnlyExpiry: true,
        onBrowserDeferred: () => wakeRenderWorker(),
      });
      return { db, bot, worker, reportError };
    })();
  }
  try {
    return await runtimePromise;
  } catch (error) {
    runtimePromise = null;
    throw error;
  }
}

async function drainPendingQueue(worker, maxJobs = 3) {
  let processed = 0;
  while (processed < maxJobs) {
    const worked = await worker.processNext();
    if (!worked) break;
    processed += 1;
  }
  return processed;
}

function createTelegramWebhookHandler({
  getRuntime = getDefaultRuntime,
  webhookSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim(),
  scheduleBackground = waitUntil,
  maxDrainJobs = Number(process.env.VERCEL_MAX_DRAIN_JOBS || 3),
  wakeWorker = wakeRenderWorker,
} = {}) {
  return async function handleTelegramWebhook(req, res) {
    if (req.method === 'GET') {
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify({
        status: 'ok',
        service: 'xloop-telegrambot',
        mode: 'vercel-hybrid-webhook',
        renderWakeConfigured: Boolean(resolveRenderWakeUrl()),
      }));
      return;
    }

    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    const activeSecret = webhookSecret || (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
    if (activeSecret && !safeSecretMatch(req.headers?.['x-telegram-bot-api-secret-token'], activeSecret)) {
      res.statusCode = 401;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    let runtime;
    try {
      const update = await readJsonBody(req);
      runtime = await getRuntime();
      await runtime.bot.handleUpdate(update);

      if (runtime.worker && typeof scheduleBackground === 'function') {
        scheduleBackground((async () => {
          try {
            const drained = await drainPendingQueue(runtime.worker, maxDrainJobs);
            if (drained > 0 || resolveRenderWakeUrl()) {
              await Promise.resolve(wakeWorker()).catch(() => false);
            }
          } catch (error) {
            if (runtime?.db && runtime?.bot && runtime?.reportError) {
              return runtime.reportError({ db: runtime.db, bot: runtime.bot, error, context: { stage: 'vercel-queue-drain' } });
            }
          }
        })());
      }

      res.statusCode = 200;
      res.setHeader('content-type', 'text/plain');
      res.setHeader('cache-control', 'no-store');
      res.end('OK');
    } catch (error) {
      const status = Number(error?.statusCode) || 500;
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify({ error: status === 500 ? 'Webhook processing failed' : error.message }));
      if (status === 500 && runtime?.db && runtime?.bot && runtime?.reportError) {
        await runtime.reportError({ db: runtime.db, bot: runtime.bot, error, context: { stage: 'vercel-webhook' } });
      }
    }
  };
}

module.exports = createTelegramWebhookHandler();
module.exports.createTelegramWebhookHandler = createTelegramWebhookHandler;
module.exports.drainPendingQueue = drainPendingQueue;
module.exports.wakeRenderWorker = wakeRenderWorker;
module.exports.resolveRenderWakeUrl = resolveRenderWakeUrl;
