'use strict';

const {
  MONGODB_URI,
  MONGODB_DB,
  ADMIN_IDS,
  getSafeMongoTarget,
} = require('./mongo-env');

const BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN || '').trim();
const TELEGRAM_WEBHOOK_SECRET = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();

if (!BOT_TOKEN || BOT_TOKEN.startsWith('PASTE_')) {
  throw new Error('BOT_TOKEN missing. Configure your .env file.');
}

module.exports = {
  BOT_TOKEN,
  MONGODB_URI,
  MONGODB_DB,
  ADMIN_IDS,
  TELEGRAM_WEBHOOK_SECRET,
  getSafeMongoTarget,
};
