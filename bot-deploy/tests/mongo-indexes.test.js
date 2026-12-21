'use strict';

require('./setup-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const { ensureBotIndexes } = require('../database/mongo');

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

function makeDb(existing = {}) {
  const calls = [];
  const collections = {};
  for (const [name, indexes] of Object.entries(definitions)) {
    collections[name] = {
      listIndexes() {
        return { async toArray() { return existing[name] || [{ name: '_id_', key: { _id: 1 } }]; } };
      },
      async createIndex(keys) {
        calls.push({ collection: name, keys });
        return Object.keys(keys).join('_') + '_1';
      },
    };
  }
  return {
    calls,
    collection(name) { return collections[name]; },
  };
}

test('ensureBotIndexes reuses existing indexes even when Atlas marks them unique or uses legacy names', async () => {
  const existing = {};
  for (const [name, indexes] of Object.entries(definitions)) {
    existing[name] = [
      { name: '_id_', key: { _id: 1 } },
      ...indexes.map((key, index) => ({
        name: index === 0 && name === 'jobs' ? 'legacy_job_id_unique' : Object.keys(key).join('_'),
        key,
        ...(name === 'jobs' && index === 0 ? { unique: true } : {}),
      })),
    ];
  }

  const db = makeDb(existing);
  await ensureBotIndexes(db);
  assert.equal(db.calls.length, 0);
});

test('ensureBotIndexes creates only genuinely missing key patterns', async () => {
  const existing = {
    queue: [{ name: '_id_', key: { _id: 1 } }, { name: 'jobId_1', key: { jobId: 1 }, unique: true }],
    jobs: [{ name: '_id_', key: { _id: 1 } }, { name: 'jobId_1', key: { jobId: 1 }, unique: true }],
  };
  const db = makeDb(existing);
  await ensureBotIndexes(db);

  assert.ok(db.calls.length > 0);
  assert.equal(db.calls.some(call => call.collection === 'queue' && Object.keys(call.keys).join(',') === 'jobId'), false);
  assert.equal(db.calls.some(call => call.collection === 'jobs' && Object.keys(call.keys).join(',') === 'jobId'), false);
});

test('ensureBotIndexes creates indexes when collections do not exist yet', async () => {
  const calls = [];
  const db = {
    collection(name) {
      return {
        listIndexes() {
          return { async toArray() {
            const error = new Error('ns not found');
            error.code = 26;
            throw error;
          } };
        },
        async createIndex(keys) {
          calls.push({ collection: name, keys });
          return 'created';
        },
      };
    },
  };

  await ensureBotIndexes(db);
  assert.equal(calls.length, Object.values(definitions).reduce((sum, list) => sum + list.length, 0));
});
