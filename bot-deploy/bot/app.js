'use strict';

const { Telegraf } = require('telegraf');
const { BOT_TOKEN } = require('../config/env');
const { trackUser } = require('./middleware/user-tracker');
const { isAdmin } = require('./services/access');
const { getMaintenanceState, formatMaintenanceUserNotice } = require('./services/maintenance');
const { trackChatMessage } = require('./services/message-expiry');
const { stripHtmlTags } = require('./services/ui-progress');
const { reportError } = require('./services/error-monitor');
const registerUserCommands = require('./commands/user');
const registerAdminCommands = require('./commands/admin');
const { PUBLIC_COMMANDS, syncCommandMenus } = require('./commands/public-commands');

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

  // Strict global maintenance gate: while maintenance is ON, non-admin users receive
  // the maintenance notice on every message/command/button and cannot use bot features,
  // while administrators keep full access for testing, upgrades, and deployments.
  bot.use(async (ctx, next) => {
    if (!ctx.from || ctx.from.is_bot) return next();
    const admin = await isAdmin(ctx, db).catch(() => false);
    if (!admin && ctx.chat?.type === 'private') {
      if (ctx.message?.message_id) {
        void trackChatMessage(db, ctx.chat.id, ctx.message.message_id, ctx.from.id);
      }
      const origReply = ctx.reply.bind(ctx);
      ctx.reply = async (...args) => {
        const res = await origReply(...args);
        if (res?.message_id) void trackChatMessage(db, res.chat?.id ?? ctx.chat.id, res.message_id, ctx.from.id);
        return res;
      };
    }

    try {
      const maintenance = await getMaintenanceState(db);
      if (maintenance.enabled && !admin) {
        const notice = formatMaintenanceUserNotice(maintenance);
        if (ctx.callbackQuery) {
          await ctx.answerCbQuery('Bot is currently under maintenance.', { show_alert: true }).catch(() => {});
        }
        if (ctx.chat?.type === 'private' || ctx.callbackQuery) {
          await ctx.reply(notice, { parse_mode: 'HTML', disable_web_page_preview: true }).catch(async () => {
            await ctx.reply(stripHtmlTags(notice), { disable_web_page_preview: true }).catch(() => {});
          });
        }
        return;
      }
    } catch (error) {
      await reportError({ db, bot, error, context: { stage: 'maintenance-gate', updateType: ctx.updateType, telegramId: ctx.from.id } });
    }
    return next();
  });

  // Register admin handlers before user message fallback so Admin Post Mode can
  // intercept drafts (including URLs) without queueing them as download jobs.
  registerAdminCommands(bot, db);
  registerUserCommands(bot, db, { onEnqueue: options.onEnqueue });

  bot.catch(async (error, ctx) => {
    console.error('Telegram update error:', error.message);
    await reportError({ db, bot, error, context: { stage: error.xloopStage || 'telegram-catch', updateType: ctx.updateType, telegramId: ctx.from?.id } });
  });

  if (options.syncCommands !== false) {
    try {
      await syncCommandMenus(bot, db);
    } catch (error) {
      console.warn('Could not sync Telegram commands:', error.message);
    }
  }

  return bot;
}

module.exports = { createConfiguredBot, PUBLIC_COMMANDS };
