'use strict';

const { connectDB, closeDB, recoverStaleQueueJobs } = require('../database/mongo');
const { reportError } = require('./services/error-monitor');
const { createResolverWorker } = require('./workers/resolver-worker');
const { createConfiguredBot } = require('./app');

let bot;
let db;
let shuttingDown = false;
let resolverWorker;

async function shutdown(signal, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Stopping bot: ${signal}`);
  try { if (resolverWorker) await resolverWorker.stop(); } catch (error) { console.error('Resolver worker stop error:', error.message); }
  try { if (bot) bot.stop(signal); } catch (error) { console.error('Bot stop error:', error.message); }
  try { await closeDB(); } catch (error) { console.error('Mongo close error:', error.message); }
  process.exit(code);
}

async function main() {
  db = await connectDB();
  const recovered = await recoverStaleQueueJobs(db);
  if (recovered) console.log(`Recovered ${recovered} stale queue job(s).`);
  bot = await createConfiguredBot(db, { onEnqueue: () => resolverWorker?.poke() });
  resolverWorker = createResolverWorker({
    db,
    bot,
    reportError,
    concurrency: Number(process.env.RESOLVER_WORKER_CONCURRENCY || 2),
    pollIntervalMs: Number(process.env.RESOLVER_WORKER_POLL_MS || 1500),
  });

  process.on('unhandledRejection', reason => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    console.error('Unhandled rejection:', error.message);
    void reportError({ db, bot, error, context: { stage: 'unhandled-rejection' } });
  });
  process.once('uncaughtException', error => {
    console.error('Uncaught exception:', error.message);
    void reportError({ db, bot, error, context: { stage: 'uncaught-exception' } })
      .finally(() => shutdown('uncaughtException', 1));
  });
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  await bot.launch();
  resolverWorker.start();
  console.log('Xloop Telegram Bot started in polling mode.');
}

main().catch(async error => {
  console.error('Startup failed:', error.message);
  if (db) await reportError({ db, bot, error, context: { stage: 'startup' } });
  await closeDB();
  process.exit(1);
});
