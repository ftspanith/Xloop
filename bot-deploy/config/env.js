require('dotenv').config();

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const MONGODB_URI = (process.env.MONGODB_URI || '').trim();
const MONGODB_DB = process.env.MONGODB_DB || 'xloop_telegram';
const TELEGRAM_WEBHOOK_SECRET = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();

if (!BOT_TOKEN || BOT_TOKEN.startsWith('PASTE_')) {
  throw new Error('BOT_TOKEN missing. Configure your .env file.');
}
if (!MONGODB_URI || MONGODB_URI.startsWith('PASTE_')) {
  throw new Error('MONGODB_URI missing. Configure your .env file.');
}

const ADMIN_IDS = (process.env.BOT_ADMIN_IDS || '')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean)
  .map(Number)
  .filter(Number.isSafeInteger);

module.exports = { BOT_TOKEN, MONGODB_URI, MONGODB_DB, ADMIN_IDS, TELEGRAM_WEBHOOK_SECRET };
