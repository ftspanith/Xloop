'use strict';

const { stripHtmlTags } = require('./ui-progress');
const { trackChatMessage } = require('./message-expiry');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isPermanentDeliveryError(error) {
  const code = error?.response?.error_code || error?.code;
  const description = String(error?.response?.description || error?.description || error?.message || '');
  return code === 403 || /bot was blocked|user is deactivated|chat not found/i.test(description);
}

function getRetryAfter(error) {
  return Number(error?.response?.parameters?.retry_after || error?.parameters?.retry_after) || 0;
}

function unwrapFindOneAndUpdate(result) {
  if (!result) return null;
  if (Object.prototype.hasOwnProperty.call(result, 'value')) return result.value || null;
  return result;
}

async function dispatchPendingStartupBroadcast({
  db,
  bot,
  sleepImpl = sleep,
  trackMessage = trackChatMessage,
} = {}) {
  if (!db || !bot?.telegram?.sendMessage) {
    throw new TypeError('A database and configured Telegram bot are required.');
  }

  const announcements = db.collection('announcements');
  const claim = await announcements.findOneAndUpdate(
    { kind: 'startup_broadcast', status: 'pending' },
    { $set: { status: 'sending', startedAt: new Date() } },
    { sort: { createdAt: 1 }, returnDocument: 'after' }
  );
  const announcement = unwrapFindOneAndUpdate(claim);
  if (!announcement) return null;

  const htmlMessage = String(announcement.htmlMessage || '').trim();
  if (!htmlMessage) {
    await announcements.updateOne(
      { _id: announcement._id },
      { $set: { status: 'failed', failureReason: 'Missing htmlMessage', completedAt: new Date() } }
    );
    throw new Error('Pending startup broadcast has no message body.');
  }
  const plainMessage = stripHtmlTags(htmlMessage);

  const summary = { delivered: 0, failed: 0, blocked: 0 };
  const users = db.collection('users');
  const sendOne = async telegramId => {
    try {
      return await bot.telegram.sendMessage(telegramId, htmlMessage, {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
    } catch (error) {
      const description = String(error?.response?.description || error?.description || error?.message || '');
      if (!/can't parse entities/i.test(description)) throw error;
      return bot.telegram.sendMessage(telegramId, plainMessage, {
        disable_web_page_preview: true,
      });
    }
  };

  try {
    const cursor = users.find(
      { isActive: { $ne: false } },
      { projection: { telegramId: 1 } }
    );

    for await (const user of cursor) {
      const telegramId = Number(user?.telegramId);
      if (!Number.isSafeInteger(telegramId)) continue;

      try {
        let result;
        try {
          result = await sendOne(telegramId);
        } catch (error) {
          const retryAfter = getRetryAfter(error);
          if (!retryAfter) throw error;
          await sleepImpl((retryAfter + 1) * 1000);
          result = await sendOne(telegramId);
        }

        summary.delivered += 1;
        if (result?.message_id) {
          void Promise.resolve(trackMessage(db, telegramId, result.message_id, telegramId)).catch(() => {});
        }
      } catch (error) {
        if (isPermanentDeliveryError(error)) {
          summary.blocked += 1;
          await users.updateOne(
            { telegramId },
            { $set: { isActive: false, blockedAt: new Date() } }
          );
        } else {
          summary.failed += 1;
        }
      }

      await sleepImpl(50);
    }

    await announcements.updateOne(
      { _id: announcement._id },
      { $set: { ...summary, status: 'completed', completedAt: new Date() } }
    );
    return summary;
  } catch (error) {
    await announcements.updateOne(
      { _id: announcement._id },
      {
        $set: {
          status: 'failed',
          failureReason: String(error?.message || 'Unknown broadcast failure').slice(0, 500),
          ...summary,
          completedAt: new Date(),
        },
      }
    ).catch(() => {});
    throw error;
  }
}

module.exports = { dispatchPendingStartupBroadcast, isPermanentDeliveryError };
