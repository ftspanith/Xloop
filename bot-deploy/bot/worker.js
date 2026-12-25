'use strict';

const { Telegraf } = require('telegraf');
const { BOT_TOKEN } = require('../config/env');
const { connectDB, closeDB, recoverStaleQueueJobs } = require('../database/mongo');
const { reportError } = require('./services/error-monitor');
const { createResolverWorker } = require('./workers/resolver-worker');

let bot;
let db;
let resolverWorker;
let shuttingDown = false;

async function shutdown(signal, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Stopping resolver worker: ${signal}`);
  try { if (resolverWorker) await resolverWorker.stop(); } catch (error) { console.error('Worker stop error:', error.message); }
  try { await closeDB(); } catch (error) { console.error('Mongo close error:', error.message); }
  process.exit(code);
}

async function main() {
  db = await connectDB();
  const recovered = await recoverStaleQueueJobs(db);
  if (recovered) console.log(`Recovered ${recovered} stale queue job(s).`);

  bot = new Telegraf(BOT_TOKEN);
  bot.botInfo = await bot.telegram.getMe();

  resolverWorker = createResolverWorker({
    db,
    bot,
    reportError,
    concurrency: Math.max(1, Number(process.env.RESOLVER_WORKER_CONCURRENCY) || 1),
    pollIntervalMs: Number(process.env.RESOLVER_WORKER_POLL_MS || 1500),
  });

  process.on('unhandledRejection', reason => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    console.error('Unhandled rejection:', error.message);
    void reportError({ db, bot, error, context: { stage: 'worker-unhandled-rejection' } });
  });
  process.once('uncaughtException', error => {
    console.error('Uncaught exception:', error.message);
    void reportError({ db, bot, error, context: { stage: 'worker-uncaught-exception' } })
      .finally(() => shutdown('uncaughtException', 1));
  });
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  resolverWorker.start();
  console.log(`Xloop standalone resolver worker active for @${bot.botInfo.username} (no polling conflict with webhook).`);
}

main().catch(async error => {
  console.error('Worker startup failed:', error.message);
  if (db && bot) await reportError({ db, bot, error, context: { stage: 'worker-startup' } });
  await closeDB();
  process.exit(1);
});
