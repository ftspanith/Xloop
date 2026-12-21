'use strict';

const { buildVanishFrames, stripHtmlTags } = require('./ui-progress');

const AUTO_DELETE_DELAY_MS = Math.max(5000, Number(process.env.AUTO_DELETE_DELAY_MS) || 30000);
const MESSAGE_RETENTION_MS = 47 * 60 * 60 * 1000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function normalizeMessageIds(ids) {
  const unique = [];
  const seen = new Set();
  for (const raw of Array.isArray(ids) ? ids : [ids]) {
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

async function deleteSingleMessage(bot, chatId, id) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await bot.telegram.deleteMessage(chatId, id);
      return true;
    } catch (error) {
      const retryAfter = error?.response?.parameters?.retry_after || error?.parameters?.retry_after;
      if (retryAfter) {
        await new Promise(resolve => setTimeout(resolve, (Number(retryAfter) + 1) * 1000));
        continue;
      }
      return false;
    }
  }
  return false;
}

async function deleteMessagesSafely(bot, chatId, messageIds) {
  const targetChatId = Number(chatId);
  const ids = normalizeMessageIds(messageIds);
  if (!Number.isSafeInteger(targetChatId) || !ids.length || !bot?.telegram) return 0;
  if (typeof bot.telegram.deleteMessage !== 'function') return 0;

  // Use individual deleteMessage calls rather than batch deleteMessages, because
  // Telegram's batch endpoint can return ok:true while skipping valid messages in private chats.
  let deletedCount = 0;
  for (let offset = 0; offset < ids.length; offset += 10) {
    const chunk = ids.slice(offset, offset + 10);
    const results = await Promise.all(chunk.map(id => deleteSingleMessage(bot, targetChatId, id)));
    deletedCount += results.filter(Boolean).length;
    if (offset + 10 < ids.length) {
      await new Promise(resolve => setTimeout(resolve, 350));
    }
  }

  return deletedCount;
}

async function trackChatMessage(db, chatId, messageId, telegramId = null) {
  const numChat = Number(chatId);
  const numMsg = Number(messageId);
  if (!db || !Number.isSafeInteger(numChat) || !Number.isSafeInteger(numMsg) || numMsg <= 0) return;
  try {
    await db.collection('bot_messages').updateOne(
      { chatId: numChat, messageId: numMsg },
      {
        $set: {
          chatId: numChat,
          messageId: numMsg,
          telegramId: Number.isSafeInteger(Number(telegramId)) ? Number(telegramId) : null,
          createdAt: new Date(),
        },
      },
      { upsert: true }
    );
  } catch {
    // Non-fatal best-effort message tracking for future /clearusers.
  }
}

async function clearNonAdminUserChats({
  db,
  bot,
  adminIds = [],
  maxSequentialId = 0,
  extraUserIds = [],
} = {}) {
  if (!db || !bot?.telegram) return { usersCleared: 0, adminsSkipped: 0, batchesSent: 0 };

  const adminSet = new Set(
    (Array.isArray(adminIds) ? adminIds : [])
      .map(Number)
      .filter(Number.isSafeInteger)
  );

  try {
    const dbAdmins = await db.collection('admins')
      .find({ active: { $ne: false } }, { projection: { telegramId: 1 } })
      .toArray();
    for (const adm of dbAdmins) {
      const id = Number(adm?.telegramId);
      if (Number.isSafeInteger(id)) adminSet.add(id);
    }
  } catch {
    // Keep passed adminIds if lookup fails.
  }

  const userIds = new Set();
  const users = await db.collection('users')
    .find({ isActive: { $ne: false } }, { projection: { telegramId: 1 } })
    .toArray();
  for (const user of users) {
    const id = Number(user?.telegramId);
    if (Number.isSafeInteger(id)) userIds.add(id);
  }
  for (const extra of Array.isArray(extraUserIds) ? extraUserIds : []) {
    const id = Number(extra);
    if (Number.isSafeInteger(id)) userIds.add(id);
  }

  let usersCleared = 0;
  let adminsSkipped = 0;
  let batchesSent = 0;
  let messagesDeleted = 0;
  const since = new Date(Date.now() - MESSAGE_RETENTION_MS);

  for (const userId of userIds) {
    if (adminSet.has(userId)) {
      adminsSkipped += 1;
      continue;
    }

    const idSet = new Set();
    try {
      const tracked = await db.collection('bot_messages')
        .find({ chatId: userId, createdAt: { $gte: since } }, { projection: { messageId: 1 } })
        .toArray();
      for (const row of tracked) {
        const msgId = Number(row?.messageId);
        if (Number.isSafeInteger(msgId) && msgId > 0) idSet.add(msgId);
      }
    } catch {
      // Fall back cleanly if bot_messages is empty or unsupported.
    }

    if (maxSequentialId > 0) {
      for (let i = 1; i <= maxSequentialId; i += 1) idSet.add(i);
    }

    const allIds = [...idSet].sort((a, b) => a - b);
    if (allIds.length) {
      messagesDeleted += await deleteMessagesSafely(bot, userId, allIds);
      batchesSent += Math.ceil(allIds.length / 10);
      try {
        await db.collection('bot_messages').deleteMany({ chatId: userId });
      } catch {
        // Ignore cleanup errors in minimal mocks.
      }
    }
    usersCleared += 1;
    await new Promise(resolve => setTimeout(resolve, 60));
  }

  return { usersCleared, adminsSkipped, batchesSent, messagesDeleted };
}

async function playVanishAnimation({
  bot,
  chatId,
  messageId,
  headline = '',
  frameDelayMs = 400,
  isStopped = null,
} = {}) {
  const targetChatId = Number(chatId);
  const targetMsgId = Number(messageId);
  if (!bot?.telegram?.editMessageText || !Number.isSafeInteger(targetChatId) || !Number.isSafeInteger(targetMsgId) || targetMsgId <= 0) {
    return false;
  }

  const frames = buildVanishFrames({ headline });
  const stepWait = Math.max(0, Number(frameDelayMs) || 0);
  const clearedMarkup = { inline_keyboard: [] };
  let editedAny = false;

  for (let index = 0; index < frames.length; index += 1) {
    const htmlFrame = frames[index];
    let frameSent = false;
    let shouldAbort = false;

    for (const attempt of [
      { text: htmlFrame, parseMode: 'HTML' },
      { text: stripHtmlTags(htmlFrame), parseMode: undefined },
    ]) {
      try {
        await bot.telegram.editMessageText(targetChatId, targetMsgId, undefined, attempt.text, {
          disable_web_page_preview: true,
          reply_markup: clearedMarkup,
          ...(attempt.parseMode ? { parse_mode: attempt.parseMode } : {}),
        });
        frameSent = true;
        editedAny = true;
        break;
      } catch (error) {
        const desc = String(error?.response?.description || error?.description || error?.message || '');
        const retryAfter = error?.response?.parameters?.retry_after || error?.parameters?.retry_after;
        if (/message is not modified/i.test(desc)) {
          frameSent = true;
          break;
        }
        if (attempt.parseMode && /can't parse entities|unsupported/i.test(desc)) {
          continue;
        }
        if (retryAfter || /too many requests|message to edit not found|message_id_invalid|message can't be edited|chat not found/i.test(desc)) {
          shouldAbort = true;
          break;
        }
        shouldAbort = true;
        break;
      }
    }

    if (shouldAbort || !frameSent) break;
    if (isStopped?.()) break;
    if (stepWait > 0) {
      const pause = index === frames.length - 1 ? Math.min(280, stepWait) : stepWait;
      await sleep(pause);
    }
  }

  return editedAny;
}

function createExpiryManager({ db, bot, delayMs = AUTO_DELETE_DELAY_MS, vanishFrameDelayMs } = {}) {
  const timers = new Set();
  const effectiveDelay = Math.max(0, Number(delayMs) || 0);
  const effectiveVanishDelay = Number.isFinite(Number(vanishFrameDelayMs))
    ? Math.max(0, Number(vanishFrameDelayMs))
    : (effectiveDelay >= 5000 ? 400 : 4);
  let stopped = false;

  async function processEntry(entry) {
    if (!entry) return;
    const ids = normalizeMessageIds(entry.messageIds);
    const preferredVanishId = Number(entry.vanishMessageId);
    const vanishTargetId = entry.animateVanish !== false
      ? (Number.isSafeInteger(preferredVanishId) && preferredVanishId > 0
          ? preferredVanishId
          : (ids.length ? ids[ids.length - 1] : null))
      : null;

    const otherIds = vanishTargetId ? ids.filter(id => id !== vanishTargetId) : ids;
    if (otherIds.length) {
      await deleteMessagesSafely(bot, entry.chatId, otherIds);
    }
    if (vanishTargetId) {
      await playVanishAnimation({
        bot,
        chatId: entry.chatId,
        messageId: vanishTargetId,
        headline: entry.headline || '',
        frameDelayMs: effectiveVanishDelay,
        isStopped: () => stopped,
      });
      await deleteMessagesSafely(bot, entry.chatId, [vanishTargetId]);
    }
    try {
      if (entry._id) {
        await db.collection('message_expiry').updateOne(
          { _id: entry._id },
          { $set: { status: 'deleted', deletedAt: new Date() } }
        );
      }
    } catch {
      // Ignore mock DBs without message_expiry.
    }
  }

  async function sweepDue(now = new Date()) {
    if (stopped || !db || !bot?.telegram) return 0;
    if (!bot.telegram.deleteMessage && !bot.telegram.deleteMessages) return 0;

    let swept = 0;
    for (let guard = 0; guard < 10; guard += 1) {
      let claimed = null;
      try {
        const res = await db.collection('message_expiry').findOneAndUpdate(
          { status: 'pending', deleteAt: { $lte: now } },
          { $set: { status: 'deleting', claimedAt: now } },
          { sort: { deleteAt: 1 }, returnDocument: 'after' }
        );
        claimed = res && Object.prototype.hasOwnProperty.call(res, 'value') ? res.value : res;
      } catch {
        return swept;
      }
      if (!claimed) break;
      await processEntry(claimed);
      swept += 1;
    }
    return swept;
  }

  async function scheduleDeletion({
    chatId,
    messageIds,
    telegramId = null,
    vanishMessageId = null,
    headline = '',
    animateVanish = true,
  } = {}) {
    const ids = normalizeMessageIds(messageIds);
    const numChat = Number(chatId);
    if (stopped || effectiveDelay <= 0 || !Number.isSafeInteger(numChat) || !ids.length) return false;
    if (!bot?.telegram?.deleteMessage && !bot?.telegram?.deleteMessages) return false;

    const rawVanish = Number(vanishMessageId);
    const resolvedVanishId = animateVanish !== false
      ? (Number.isSafeInteger(rawVanish) && rawVanish > 0 ? rawVanish : ids[ids.length - 1])
      : null;
    const safeHeadline = String(headline || '').slice(0, 240);
    const deleteAt = new Date(Date.now() + effectiveDelay);
    let insertedId = null;
    try {
      const saved = await db.collection('message_expiry').insertOne({
        chatId: numChat,
        messageIds: ids,
        vanishMessageId: resolvedVanishId,
        headline: safeHeadline,
        animateVanish: animateVanish !== false,
        telegramId: Number.isSafeInteger(Number(telegramId)) ? Number(telegramId) : null,
        deleteAt,
        status: 'pending',
        createdAt: new Date(),
      });
      insertedId = saved?.insertedId || null;
    } catch {
      // Still schedule in-memory timer even if DB lacks message_expiry collection.
    }

    const timer = setTimeout(async () => {
      timers.delete(timer);
      if (stopped) return;
      if (insertedId) {
        try {
          const claimed = await db.collection('message_expiry').findOneAndUpdate(
            { _id: insertedId, status: 'pending' },
            { $set: { status: 'deleting', claimedAt: new Date() } },
            { returnDocument: 'after' }
          );
          const doc = claimed && Object.prototype.hasOwnProperty.call(claimed, 'value') ? claimed.value : claimed;
          if (doc) {
            await processEntry(doc);
            return;
          }
          return;
        } catch {
          // Fall through to direct animated expiry on minimal mocks.
        }
      }
      await processEntry({
        chatId: numChat,
        messageIds: ids,
        vanishMessageId: resolvedVanishId,
        headline: safeHeadline,
        animateVanish: animateVanish !== false,
      });
    }, effectiveDelay);
    if (typeof timer.unref === 'function') timer.unref();
    timers.add(timer);
    return true;
  }

  function stop() {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  return { scheduleDeletion, sweepDue, stop };
}

module.exports = {
  AUTO_DELETE_DELAY_MS,
  normalizeMessageIds,
  deleteMessagesSafely,
  playVanishAnimation,
  trackChatMessage,
  clearNonAdminUserChats,
  createExpiryManager,
};
