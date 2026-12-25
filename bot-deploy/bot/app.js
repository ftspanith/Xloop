'use strict';

const { Telegraf } = require('telegraf');
const { BOT_TOKEN } = require('../config/env');
const { trackUser } = require('./middleware/user-tracker');
const { isAdmin } = require('./services/access');
const { getMaintenanceState, formatMaintenanceUserNotice } = require('./services/maintenance');
const { trackChatMessage } = require('./services/message-expiry');
const { stripHtmlTags, withReplyTo } = require('./services/ui-progress');
const { reportError } = require('./services/error-monitor');
const registerUserCommands = require('./commands/user');
const registerAdminCommands = require('./commands/admin');
const { PUBLIC_COMMANDS, syncCommandMenus } = require('./commands/public-commands');

async function createConfiguredBot(db, options = {}) {
  const bot = new Telegraf(BOT_TOKEN);
  bot._maxSeenMessageId = 0;

  function recordSeenMessage(chatId, messageId, telegramId = null) {
    const numMsg = Number(messageId);
    const numChat = Number(chatId);
    if (Number.isSafeInteger(numMsg) && numMsg > bot._maxSeenMessageId) {
      bot._maxSeenMessageId = numMsg;
    }
    if (Number.isSafeInteger(numChat) && Number.isSafeInteger(numMsg) && numMsg > 0) {
      void trackChatMessage(db, numChat, numMsg, telegramId ?? numChat);
    }
  }

  if (typeof bot.telegram?.sendMessage === 'function') {
    const origSendMessage = bot.telegram.sendMessage.bind(bot.telegram);
    bot.telegram.sendMessage = async (chatId, text, extra) => {
      const res = await origSendMessage(chatId, text, extra);
      if (res?.message_id) recordSeenMessage(res.chat?.id ?? chatId, res.message_id, chatId);
      return res;
    };
  }
  if (typeof bot.telegram?.copyMessage === 'function') {
    const origCopyMessage = bot.telegram.copyMessage.bind(bot.telegram);
    bot.telegram.copyMessage = async (chatId, fromChatId, messageId, extra) => {
      const res = await origCopyMessage(chatId, fromChatId, messageId, extra);
      if (res?.message_id) recordSeenMessage(chatId, res.message_id, chatId);
      return res;
    };
  }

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
    if (ctx.chat?.type === 'private' && ctx.message?.message_id) {
      recordSeenMessage(ctx.chat.id, ctx.message.message_id, ctx.from.id);
    }
    if (!admin && ctx.chat?.type === 'private') {
      const origReply = ctx.reply.bind(ctx);
      ctx.reply = async (...args) => {
        const res = await origReply(...args);
        if (res?.message_id) recordSeenMessage(res.chat?.id ?? ctx.chat.id, res.message_id, ctx.from.id);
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
          const replyOpts = withReplyTo(ctx, { parse_mode: 'HTML', disable_web_page_preview: true });
          await ctx.reply(notice, replyOpts).catch(async () => {
            await ctx.reply(stripHtmlTags(notice), withReplyTo(ctx, { disable_web_page_preview: true })).catch(() => {});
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
