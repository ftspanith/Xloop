'use strict';

const { Telegraf } = require('telegraf');
const { BOT_TOKEN } = require('../config/env');
const { trackUser } = require('./middleware/user-tracker');
const { reportError } = require('./services/error-monitor');
const registerUserCommands = require('./commands/user');
const registerAdminCommands = require('./commands/admin');

const PUBLIC_COMMANDS = [
  { command: 'start', description: 'Open the main menu' },
  { command: 'menu', description: 'Open the main menu' },
  { command: 'b', description: 'Submit a link' },
  { command: 'q', description: 'View recent jobs' },
  { command: 'h', description: 'Help' },
  { command: 'config', description: 'Notification settings' },
  { command: 'ls', description: 'Supported sites' },
  { command: 'ac', description: 'Admin contact' }
];

async function createConfiguredBot(db) {
  const bot = new Telegraf(BOT_TOKEN);

  bot.use(async (ctx, next) => {
    if (!ctx.from) return next();
    try {
      await trackUser(ctx, db);
    } catch (error) {
      await reportError({ db, bot, error, context: { stage: 'user-tracker', updateType: ctx.updateType, telegramId: ctx.from.id } });
    }
    return next();
  });

  registerUserCommands(bot, db);
  registerAdminCommands(bot, db);

  bot.catch(async (error, ctx) => {
    console.error('Telegram update error:', error.message);
    await reportError({ db, bot, error, context: { stage: error.xloopStage || 'telegram-catch', updateType: ctx.updateType, telegramId: ctx.from?.id } });
  });

  await bot.telegram.setMyCommands(PUBLIC_COMMANDS);
  return bot;
}

module.exports = { createConfiguredBot, PUBLIC_COMMANDS };
