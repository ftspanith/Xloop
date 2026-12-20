'use strict';

const { MongoClient } = require('mongodb');
const { MONGODB_URI, MONGODB_DB, getSafeMongoTarget } = require('../config/mongo-env');

let client;
let database;
let connectPromise;

async function ensureBotIndexes(db) {
  await Promise.all([
    db.collection('queue').createIndex({ status: 1, priority: -1, createdAt: 1 }),
    db.collection('queue').createIndex({ status: 1, lockUntil: 1 }),
    db.collection('queue').createIndex({ jobId: 1 }),
    db.collection('jobs').createIndex({ jobId: 1 }),
    db.collection('jobs').createIndex({ telegramId: 1, createdAt: -1 }),
    db.collection('users').createIndex({ telegramId: 1 }),
    db.collection('admins').createIndex({ telegramId: 1 }),
    db.collection('bot_config').createIndex({ key: 1 }),
    db.collection('sites').createIndex({ enabled: 1, name: 1 }),
    db.collection('error_events').createIndex({ fingerprint: 1, createdAt: -1 }),
  ]);
}

async function recoverStaleQueueJobs(db, now = new Date()) {
  const result = await db.collection('queue').updateMany(
    { status: 'processing', lockUntil: { $lt: now } },
    {
      $set: { status: 'pending', updatedAt: now },
      $unset: { lockUntil: '', lockedAt: '', workerId: '' },
    }
  );
  return Number(result?.modifiedCount || 0);
}

async function connectDB() {
  if (database) return database;
  if (connectPromise) return connectPromise;

  connectPromise = (async () => {
    const nextClient = new MongoClient(MONGODB_URI, {
      serverSelectionTimeoutMS: 15000,
      connectTimeoutMS: 15000,
      maxPoolSize: 10,
    });

    await nextClient.connect();
    const db = nextClient.db(MONGODB_DB);
    await db.command({ ping: 1 });
    await ensureBotIndexes(db);

    client = nextClient;
    database = db;
    const target = getSafeMongoTarget();
    console.log(`MongoDB connected: ${target.dbName} (${target.host})`);
    return database;
  })();

  try {
    return await connectPromise;
  } catch (error) {
    connectPromise = null;
    throw error;
  }
}

async function closeDB() {
  connectPromise = null;
  if (client) {
    await client.close();
    client = null;
    database = null;
  }
}

module.exports = {
  connectDB,
  closeDB,
  ensureBotIndexes,
  recoverStaleQueueJobs,
};
