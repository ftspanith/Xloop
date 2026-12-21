'use strict';

if (!process.env.BOT_TOKEN || process.env.BOT_TOKEN.startsWith('PASTE_')) {
  process.env.BOT_TOKEN = '123456:test-token';
}
if (!process.env.MONGODB_URI || process.env.MONGODB_URI.startsWith('PASTE_')) {
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/xloop_telegram';
}
