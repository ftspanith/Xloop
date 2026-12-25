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
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await bot.telegram.deleteMessage(chatId, id);
      return 'deleted';
    } catch (error) {
      const code = error?.response?.error_code || error?.code;
      const desc = String(error?.response?.description || error?.message || '');
      const retryAfter = error?.response?.parameters?.retry_after || error?.parameters?.retry_after;
      if (retryAfter) {
        await sleep((Number(retryAfter) + 0.5) * 1000);
        continue;
      }
      if (code === 403 || /bot was blocked|user is deactivated|chat not found|user_deactivated/i.test(desc)) {
        return 'blocked';
      }
      if (/message to delete not found/i.test(desc)) {
        return 'not_found';
      }
      if (/message can't be deleted/i.test(desc)) {
        return 'cant_delete';
      }
      return 'error';
    }
  }
  return 'error';
}

async function deleteMessagesSafely(bot, chatId, messageIds, options = {}) {
  const targetChatId = Number(chatId);
  const rawIds = normalizeMessageIds(messageIds);
  if (!Number.isSafeInteger(targetChatId) || !rawIds.length || !bot?.telegram) return 0;
  if (typeof bot.telegram.deleteMessage !== 'function') return 0;

  const {
    batchSize = 6,
    batchDelayMs,
    shouldSkipId = null,
    onDeleted = null,
    onBlocked = null,
  } = options;

  const ids = typeof shouldSkipId === 'function' ? rawIds.filter(id => !shouldSkipId(id)) : rawIds;
  if (!ids.length) return 0;

  // Pace just below Telegram's global ~20-25 req/s flood threshold on large scans
  // to avoid 30s Retry-After pauses, while small batches run with 0 extra delay.
  const chunkLimit = Math.max(1, Math.min(10, Number(batchSize) || 6));
  const effectiveDelay = Number.isFinite(Number(batchDelayMs))
    ? Math.max(0, Number(batchDelayMs))
    : (ids.length <= 20 ? 0 : 340);

  let deletedCount = 0;
  for (let offset = 0; offset < ids.length; offset += chunkLimit) {
    const chunk = ids
      .slice(offset, offset + chunkLimit)
      .filter(id => (typeof shouldSkipId === 'function' ? !shouldSkipId(id) : true));
    if (!chunk.length) continue;

    const results = await Promise.all(
      chunk.map(async id => ({ id, outcome: await deleteSingleMessage(bot, targetChatId, id) }))
    );

    let blocked = false;
    for (const { id, outcome } of results) {
      if (outcome === 'deleted') {
        deletedCount += 1;
        if (typeof onDeleted === 'function') onDeleted(id);
      } else if (outcome === 'blocked') {
        blocked = true;
      }
    }
    if (blocked) {
      if (typeof onBlocked === 'function') onBlocked(targetChatId);
      break;
    }

    if (effectiveDelay > 0 && offset + chunkLimit < ids.length) {
      await sleep(effectiveDelay);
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
  minSequentialId = 1,
  useWatermark = false,
  fullScan = false,
  extraUserIds = [],
  batchDelayMs,
} = {}) {
  if (!db || !bot?.telegram) {
    return { usersCleared: 0, adminsSkipped: 0, batchesSent: 0, messagesDeleted: 0, startSeq: 0, endSeq: 0 };
  }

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
    .find({ isActive: { $ne: false } }, { projection: { telegramId: 1, lastSeenAt: 1 } })
    .sort({ lastSeenAt: -1 })
    .toArray();
  for (const user of users) {
    const id = Number(user?.telegramId);
    if (Number.isSafeInteger(id)) userIds.add(id);
  }

  const since = new Date(Date.now() - MESSAGE_RETENTION_MS);
  const trackedByUser = new Map();
  const claimedIds = new Set();
  const allTrackedIds = new Set();
  let maxTrackedId = 0;

  try {
    const allTracked = await db.collection('bot_messages')
      .find({ createdAt: { $gte: since } }, { projection: { chatId: 1, messageId: 1 } })
      .toArray();
    for (const row of allTracked) {
      const cId = Number(row?.chatId);
      const mId = Number(row?.messageId);
      if (!Number.isSafeInteger(cId) || !Number.isSafeInteger(mId) || mId <= 0) continue;
      if (mId > maxTrackedId) maxTrackedId = mId;
      allTrackedIds.add(mId);
      if (adminSet.has(cId)) {
        // Admin messages are never deleted and cannot belong to non-admin private chats.
        claimedIds.add(mId);
        continue;
      }
      userIds.add(cId);
      if (!trackedByUser.has(cId)) trackedByUser.set(cId, new Set());
      trackedByUser.get(cId).add(mId);
    }
  } catch {
    // Fall back cleanly if bot_messages is empty or unsupported.
  }

  for (const extra of Array.isArray(extraUserIds) ? extraUserIds : []) {
    const id = Number(extra);
    if (Number.isSafeInteger(id)) userIds.add(id);
  }

  const requestedMax = Math.max(0, Number(maxSequentialId) || 0);
  const endSeq = requestedMax > 0 ? Math.max(requestedMax, maxTrackedId) : 0;
  let startSeq = endSeq > 0 ? Math.max(1, Number(minSequentialId) || 1) : 0;

  if (endSeq > 0 && useWatermark && !fullScan) {
    try {
      const wm = await db.collection('bot_config').findOne({ key: 'chat_wipe_watermark' });
      const prevMax = Number(wm?.value?.lastMaxId) || 0;
      const updatedAtMs = wm?.value?.updatedAt ? new Date(wm.value.updatedAt).getTime() : 0;
      if (prevMax > 0 && Date.now() - updatedAtMs < MESSAGE_RETENTION_MS) {
        startSeq = Math.max(startSeq, prevMax - 60);
      }
    } catch {
      // Ignore missing bot_config in minimal mocks.
    }
  }

  const nonAdminUsers = [];
  let adminsSkipped = 0;
  for (const userId of userIds) {
    if (adminSet.has(userId)) {
      adminsSkipped += 1;
    } else {
      nonAdminUsers.push(userId);
    }
  }

  const blockedUsers = new Set();
  let batchesSent = 0;
  let messagesDeleted = 0;

  // Pass 1: Delete every user's tracked bot_messages first (<1s) before any sequential gap sweep.
  for (const userId of nonAdminUsers) {
    const trackedList = [...(trackedByUser.get(userId) || [])].sort((a, b) => b - a);
    if (!trackedList.length) continue;
    messagesDeleted += await deleteMessagesSafely(bot, userId, trackedList, {
      batchSize: 10,
      batchDelayMs: 0,
      shouldSkipId: id => claimedIds.has(id),
      onDeleted: id => claimedIds.add(id),
      onBlocked: () => blockedUsers.add(userId),
    });
    batchesSent += Math.ceil(trackedList.length / 10);
  }

  // Pass 2: Sweep remaining untracked IDs newest-first, skipping admin/tracked/claimed IDs.
  if (endSeq >= startSeq && endSeq > 0) {
    for (const userId of nonAdminUsers) {
      if (blockedUsers.has(userId)) continue;
      const scanIds = [];
      for (let i = endSeq; i >= startSeq; i -= 1) {
        if (!allTrackedIds.has(i) && !claimedIds.has(i)) scanIds.push(i);
      }
      if (!scanIds.length) continue;
      messagesDeleted += await deleteMessagesSafely(bot, userId, scanIds, {
        batchSize: 6,
        batchDelayMs,
        shouldSkipId: id => claimedIds.has(id),
        onDeleted: id => claimedIds.add(id),
        onBlocked: () => blockedUsers.add(userId),
      });
      batchesSent += Math.ceil(scanIds.length / 6);
    }
  }

  for (const userId of nonAdminUsers) {
    if (trackedByUser.has(userId) || (endSeq >= startSeq && endSeq > 0)) {
      try {
        await db.collection('bot_messages').deleteMany({ chatId: userId });
      } catch {
        // Ignore cleanup errors in minimal mocks.
      }
    }
  }

  const usersCleared = nonAdminUsers.length;

  if (useWatermark && endSeq > 0) {
    try {
      await db.collection('bot_config').updateOne(
        { key: 'chat_wipe_watermark' },
        { $set: { value: { lastMaxId: endSeq, updatedAt: new Date() }, updatedAt: new Date() } },
        { upsert: true }
      );
    } catch {
      // Non-fatal in minimal mocks.
    }
  }

  return { usersCleared, adminsSkipped, batchesSent, messagesDeleted, startSeq, endSeq };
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

function createExpiryManager({ db, bot, delayMs = AUTO_DELETE_DELAY_MS, vanishFrameDelayMs, persistenceOnly = false } = {}) {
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

    if (persistenceOnly && insertedId) {
      return true;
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
