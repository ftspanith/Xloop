'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

const BOT_ROOT = path.resolve(__dirname, '..');
const LOCAL_ENV = path.join(BOT_ROOT, '.env');
const PARENT_ENV = path.resolve(BOT_ROOT, '..', '.env');

if (fs.existsSync(LOCAL_ENV)) dotenv.config({ path: LOCAL_ENV });
if (fs.existsSync(PARENT_ENV)) dotenv.config({ path: PARENT_ENV });

const MONGODB_URI = (
  process.env.BOT_MONGODB_URI ||
  process.env.MONGODB_URI_2 ||
  process.env.MONGODB_URI ||
  ''
).trim();

const MONGODB_DB = (
  process.env.BOT_MONGODB_DB ||
  process.env.MONGODB_DB ||
  'xloop_telegram'
).trim() || 'xloop_telegram';

if (!MONGODB_URI || MONGODB_URI.startsWith('PASTE_')) {
  throw new Error('MONGODB_URI (or BOT_MONGODB_URI / MONGODB_URI_2) missing. Configure your .env file.');
}

const ADMIN_IDS = (process.env.BOT_ADMIN_IDS || '')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean)
  .map(Number)
  .filter(Number.isSafeInteger);

function getSafeMongoTarget() {
  const maskedUri = MONGODB_URI.replace(/(mongodb(?:\+srv)?:\/\/[^:@/\s]+):[^@\s]+@/i, '$1:***@');
  let host = '';
  try {
    host = new URL(MONGODB_URI).hostname;
  } catch {
    host = maskedUri;
  }
  return { host, dbName: MONGODB_DB, maskedUri };
}

module.exports = {
  MONGODB_URI,
  MONGODB_DB,
  ADMIN_IDS,
  getSafeMongoTarget,
};
