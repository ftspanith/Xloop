#!/usr/bin/env node
'use strict';

const { connectDB, closeDB, ensureBotIndexes, recoverStaleQueueJobs } = require('../database/mongo');
const { ADMIN_IDS, getSafeMongoTarget } = require('../config/mongo-env');

const RECOVER_STALE = process.argv.includes('--recover-stale');

async function main() {
  const target = getSafeMongoTarget();
  console.log(`\n=== Xloop Telegram Bot Cluster Setup ===`);
  console.log(`Target: ${target.dbName} @ ${target.host}`);

  const db = await connectDB();
  await ensureBotIndexes(db);
  console.log('✓ Indexes verified on queue, jobs, users, admins, bot_config, sites, error_events.');

  for (const telegramId of ADMIN_IDS) {
    await db.collection('admins').updateOne(
      { telegramId },
      { $set: { telegramId, active: true, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
  }
  if (ADMIN_IDS.length) {
    console.log(`✓ Synced ${ADMIN_IDS.length} admin ID(s) from BOT_ADMIN_IDS.`);
  }

  if (RECOVER_STALE) {
    const recovered = await recoverStaleQueueJobs(db);
    console.log(`✓ Recovered stale processing queue items: ${recovered}`);
  }

  const [admins, users, jobs, pending, processing, errors] = await Promise.all([
    db.collection('admins').countDocuments({ active: { $ne: false } }),
    db.collection('users').countDocuments({}),
    db.collection('jobs').countDocuments({}),
    db.collection('queue').countDocuments({ status: 'pending' }),
    db.collection('queue').countDocuments({ status: 'processing' }),
    db.collection('error_events').countDocuments({}),
  ]);

  console.log(`Stats -> admins=${admins}, users=${users}, jobs=${jobs}, pending=${pending}, processing=${processing}, errors=${errors}\n`);
}

main()
  .catch(error => {
    console.error('Cluster setup failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closeDB().catch(() => {}));
