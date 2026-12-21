'use strict';

const { MongoClient } = require('mongodb');
const { MONGODB_URI, MONGODB_DB, getSafeMongoTarget } = require('../config/mongo-env');

let client;
let database;
let connectPromise;

function sameIndexKeys(actual, expected) {
  const left = Object.entries(actual || {});
  const right = Object.entries(expected || {});
  return left.length === right.length
    && right.every(([key, value], index) =>
      left[index][0] === key && left[index][1] === value
    );
}

async function ensureCollectionIndexes(db, collectionName, definitions) {
  const collection = db.collection(collectionName);
  let existing = [];
  try {
    existing = await collection.listIndexes().toArray();
  } catch (error) {
    // listIndexes on a collection that has not been created yet returns
    // NamespaceNotFound. createIndex below will create that collection.
    if (error?.code !== 26 && error?.codeName !== 'NamespaceNotFound') throw error;
  }

  for (const keys of definitions) {
    // Reuse any existing index with the same ordered key pattern. Atlas may
    // already have a unique index or a legacy custom name for this key; calling
    // createIndex again with default options can fail with IndexOptionsConflict.
    if (existing.some(index => sameIndexKeys(index.key, keys))) continue;

    const name = await collection.createIndex(keys);
    existing.push({ name, key: keys });
  }
}

async function ensureBotIndexes(db) {
  const definitions = {
    queue: [
      { status: 1, priority: -1, createdAt: 1 },
      { status: 1, lockUntil: 1 },
      { jobId: 1 },
    ],
    jobs: [
      { jobId: 1 },
      { telegramId: 1, createdAt: -1 },
    ],
    users: [{ telegramId: 1 }],
    admins: [{ telegramId: 1 }],
    bot_config: [{ key: 1 }],
    sites: [{ enabled: 1, name: 1 }],
    error_events: [{ fingerprint: 1, createdAt: -1 }],
    message_expiry: [{ status: 1, deleteAt: 1 }],
    bot_messages: [{ chatId: 1, createdAt: 1 }],
  };

  await Promise.all(
    Object.entries(definitions).map(([collectionName, indexes]) =>
      ensureCollectionIndexes(db, collectionName, indexes)
    )
  );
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
