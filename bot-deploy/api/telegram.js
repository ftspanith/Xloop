'use strict';

const { waitUntil } = require('@vercel/functions');
const { safeSecretMatch, readJsonBody } = require('../bot/http-helpers');

let runtimePromise;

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
      bot.botInfo = await bot.telegram.getMe();
      const worker = createResolverWorker({
        db,
        bot,
        reportError,
        concurrency: 1,
        pollIntervalMs: 250,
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
  maxDrainJobs = 3,
} = {}) {
  return async function handleTelegramWebhook(req, res) {
    if (req.method === 'GET') {
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify({ status: 'ok', service: 'xloop-telegrambot', mode: 'vercel-webhook' }));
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
        scheduleBackground(
          drainPendingQueue(runtime.worker, maxDrainJobs).catch(error => {
            if (runtime?.db && runtime?.bot && runtime?.reportError) {
              return runtime.reportError({ db: runtime.db, bot: runtime.bot, error, context: { stage: 'vercel-queue-drain' } });
            }
          })
        );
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
