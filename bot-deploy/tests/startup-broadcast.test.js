'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatchPendingStartupBroadcast } = require('../bot/services/startup-broadcast');

function makeDb(usersList, announcement) {
  const sentUpdates = [];
  const db = {
    collection(name) {
      if (name === 'announcements') {
        return {
          async findOneAndUpdate(filter, update) {
            if (announcement.status !== 'pending' || filter.kind !== announcement.kind) return null;
            Object.assign(announcement, update.$set);
            return { value: { ...announcement } };
          },
          async updateOne(filter, update) {
            Object.assign(announcement, update.$set);
            sentUpdates.push({ filter, update });
            return { modifiedCount: 1 };
          },
        };
      }
      if (name === 'users') {
        return {
          find() {
            return {
              async *[Symbol.asyncIterator]() {
                for (const user of usersList) yield user;
              },
            };
          },
          async updateOne() { return { modifiedCount: 1 }; },
        };
      }
      throw new Error('Unexpected collection: ' + name);
    },
  };
  return { db, sentUpdates };
}

test('startup broadcast atomically claims once and sends to each active user', async () => {
  const announcement = {
    _id: 'announcement-1',
    kind: 'startup_broadcast',
    status: 'pending',
    htmlMessage: '<b>From Xloop Resolver • Admin</b>\n\nTest update',
  };
  const users = [{ telegramId: 101 }, { telegramId: 202 }];
  const { db, sentUpdates } = makeDb(users, announcement);
  const sent = [];
  const bot = {
    telegram: {
      async sendMessage(id, message, options) {
        sent.push({ id, message, options });
        return { message_id: sent.length };
      },
    },
  };

  const summary = await dispatchPendingStartupBroadcast({
    db,
    bot,
    sleepImpl: async () => {},
    trackMessage: async () => {},
  });

  assert.deepEqual(summary, { delivered: 2, failed: 0, blocked: 0 });
  assert.deepEqual(sent.map(item => item.id), [101, 202]);
  assert.equal(sent[0].options.parse_mode, 'HTML');
  assert.equal(announcement.status, 'completed');
  assert.equal(announcement.delivered, 2);
  assert.equal(sentUpdates.length, 1);

  const duplicate = await dispatchPendingStartupBroadcast({
    db,
    bot,
    sleepImpl: async () => {},
    trackMessage: async () => {},
  });
  assert.equal(duplicate, null);
  assert.equal(sent.length, 2);
});
