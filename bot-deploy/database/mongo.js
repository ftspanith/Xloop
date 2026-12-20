const { MongoClient } = require('mongodb');
const { MONGODB_URI, MONGODB_DB } = require('../config/env');

let client;
let database;

async function connectDB() {
  client = new MongoClient(MONGODB_URI, {
    serverSelectionTimeoutMS: 15000,
    connectTimeoutMS: 15000,
    maxPoolSize: 10
  });

  await client.connect();
  database = client.db(MONGODB_DB);
  await database.command({ ping: 1 });
  await Promise.all([
    database.collection('queue').createIndex({ status: 1, priority: -1, createdAt: 1 }),
    database.collection('queue').createIndex({ status: 1, lockUntil: 1 }),
    database.collection('jobs').createIndex({ jobId: 1 }),
    database.collection('jobs').createIndex({ telegramId: 1, createdAt: -1 }),
    database.collection('users').createIndex({ telegramId: 1 }),
  ]);

  console.log(`MongoDB connected: ${MONGODB_DB}`);
  return database;
}

async function closeDB() {
  if (client) {
    await client.close();
    client = null;
    database = null;
  }
}

module.exports = { connectDB, closeDB };
