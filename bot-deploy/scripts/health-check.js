#!/usr/bin/env node
'use strict';

const https = require('node:https');
const { connectDB, closeDB } = require('../database/mongo');
const { ADMIN_IDS, getSafeMongoTarget } = require('../config/mongo-env');
const { getSupportedSites } = require('../resolver');

let failures = 0;
let warnings = 0;

function pass(label, detail = '') {
  console.log(`  ✅ PASS  ${label}${detail ? ' — ' + detail : ''}`);
}
function warn(label, detail = '') {
  console.log(`  ⚠️  WARN  ${label}${detail ? ' — ' + detail : ''}`);
  warnings += 1;
}
function fail(label, detail = '') {
  console.log(`  ❌ FAIL  ${label}${detail ? ' — ' + detail : ''}`);
  failures += 1;
}

function telegramApiGet(token, method) {
  return new Promise((resolve, reject) => {
    const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/${method}`;
    const req = https.get(url, { timeout: 8000 }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode || 0, data: JSON.parse(body) });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('Request timed out')); });
  });
}

async function main() {
  console.log('\n━━━ Xloop Telegram Bot Health Check ━━━\n');

  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 18) pass('Node.js', process.version);
  else fail('Node.js', `${process.version} (requires >= 18)`);

  const target = getSafeMongoTarget();
  pass('Mongo target', `${target.dbName} @ ${target.host}`);
  pass('Resolver adapters', `${getSupportedSites().length} provider groups loaded`);
  if (ADMIN_IDS.length) pass('BOT_ADMIN_IDS', `${ADMIN_IDS.length} admin ID(s)`);
  else warn('BOT_ADMIN_IDS', 'not set in env (relying on admins collection)');

  const webhookSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (webhookSecret.length >= 32) pass('TELEGRAM_WEBHOOK_SECRET', 'set (>= 32 chars)');
  else warn('TELEGRAM_WEBHOOK_SECRET', 'missing or < 32 chars (required for bot/server.js webhook mode)');

  try {
    const db = await connectDB();
    const [admins, users, jobs, pending, processing] = await Promise.all([
      db.collection('admins').countDocuments({ active: { $ne: false } }),
      db.collection('users').countDocuments({}),
      db.collection('jobs').countDocuments({}),
      db.collection('queue').countDocuments({ status: 'pending' }),
      db.collection('queue').countDocuments({ status: 'processing' }),
    ]);
    pass('MongoDB connection', `admins=${admins}, users=${users}, jobs=${jobs}, pending=${pending}, processing=${processing}`);
  } catch (error) {
    fail('MongoDB connection', error.message);
  } finally {
    await closeDB().catch(() => {});
  }

  const botToken = (process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN || '').trim();
  if (!botToken || botToken.startsWith('PASTE_')) {
    warn('BOT_TOKEN', 'placeholder or missing — paste your Telegram bot API token in bot-deploy/.env');
  } else {
    try {
      const me = await telegramApiGet(botToken, 'getMe');
      if (me.status === 200 && me.data?.ok) {
        pass('Telegram getMe', `@${me.data.result.username} (id=${me.data.result.id})`);
        const hook = await telegramApiGet(botToken, 'getWebhookInfo');
        if (hook.status === 200 && hook.data?.ok) {
          const url = hook.data.result?.url || '';
          if (url) pass('Telegram webhook', `${url} (pending=${hook.data.result.pending_update_count || 0})`);
          else warn('Telegram webhook', 'not set (polling mode or Render WEBHOOK_URL not active yet)');
        }
      } else {
        fail('Telegram getMe', me.data?.description || `HTTP ${me.status}`);
      }
    } catch (error) {
      warn('Telegram API check', error.message);
    }
  }

  console.log(`\nSummary: ${failures} failure(s), ${warnings} warning(s)\n`);
  if (failures > 0) process.exit(1);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
