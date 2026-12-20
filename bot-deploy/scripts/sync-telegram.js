#!/usr/bin/env node
'use strict';

const { Telegraf } = require('telegraf');
const { BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET } = require('../config/env');
const { PUBLIC_COMMANDS } = require('../bot/commands/public-commands');

const SET_WEBHOOK = process.argv.includes('--set-webhook');

async function main() {
  const bot = new Telegraf(BOT_TOKEN);
  const me = await bot.telegram.getMe();
  console.log(`Connected to @${me.username} (id=${me.id})`);

  await bot.telegram.setMyCommands([...PUBLIC_COMMANDS]);
  console.log(`✓ Synced ${PUBLIC_COMMANDS.length} public commands: ${PUBLIC_COMMANDS.map(c => '/' + c.command).join(', ')}`);

  if (SET_WEBHOOK) {
    const webhookUrl = (process.env.WEBHOOK_URL || '').trim();
    if (!webhookUrl || !webhookUrl.startsWith('https://')) {
      throw new Error('WEBHOOK_URL must be an https:// URL when using --set-webhook.');
    }
    const opts = {
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
    };
    if (TELEGRAM_WEBHOOK_SECRET && TELEGRAM_WEBHOOK_SECRET.length >= 32) {
      opts.secret_token = TELEGRAM_WEBHOOK_SECRET;
    }
    await bot.telegram.setWebhook(webhookUrl, opts);
    console.log(`✓ Webhook updated: ${webhookUrl}`);
  }

  const info = await bot.telegram.getWebhookInfo();
  console.log(`Webhook info -> url=${info.url || '(polling/unset)'}, pending=${info.pending_update_count || 0}`);
}

main().catch(error => {
  console.error('Telegram sync failed:', error.message);
  process.exit(1);
});
