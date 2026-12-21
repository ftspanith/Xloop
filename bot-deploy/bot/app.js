'use strict';

const { Telegraf } = require('telegraf');
const { BOT_TOKEN } = require('../config/env');
const { trackUser } = require('./middleware/user-tracker');
const { reportError } = require('./services/error-monitor');
const registerUserCommands = require('./commands/user');
const registerAdminCommands = require('./commands/admin');
const { PUBLIC_COMMANDS } = require('./commands/public-commands');

async function createConfiguredBot(db, options = {}) {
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

  registerUserCommands(bot, db, { onEnqueue: options.onEnqueue });
  registerAdminCommands(bot, db);

  bot.catch(async (error, ctx) => {
    console.error('Telegram update error:', error.message);
    await reportError({ db, bot, error, context: { stage: error.xloopStage || 'telegram-catch', updateType: ctx.updateType, telegramId: ctx.from?.id } });
  });

  if (options.syncCommands !== false) {
    try {
      await bot.telegram.setMyCommands([...PUBLIC_COMMANDS]);
    } catch (error) {
      console.warn('Could not sync Telegram commands:', error.message);
    }
  }

  return bot;
}

module.exports = { createConfiguredBot, PUBLIC_COMMANDS };
