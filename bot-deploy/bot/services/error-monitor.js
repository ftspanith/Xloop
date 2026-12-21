const crypto = require('node:crypto');
const { ADMIN_IDS } = require('../../config/env');
const { FOOTER } = require('./branding');

const WINDOW_MS = 10 * 60 * 1000;
const ALERT_COOLDOWN_MS = 30 * 60 * 1000;
const THRESHOLD = 4;

function clean(value, max = 1800) {
  return String(value || 'Unknown error')
    .replace(/(\d{5,}:[A-Za-z0-9_-]{20,})/g, '[REDACTED_TOKEN]')
    .replace(/(mongodb(?:\+srv)?:\/\/)[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*([^\s,;]+)/gi, '$1=[REDACTED]')
    .slice(0, max);
}

function fingerprint(error, context) {
  const name = error?.name || 'Error';
  const message = clean(error?.message || error, 500).replace(/\b\d+\b/g, '#');
  const stage = context?.stage || 'telegram';
  return crypto.createHash('sha256').update(`${name}|${message}|${stage}`).digest('hex').slice(0, 24);
}

function isCritical(error) {
  const text = `${error?.name || ''} ${error?.message || error || ''}`.toLowerCase();
  return /uncaught|out of memory|econnrefused|authentication failed|not authorized|mongo.*closed|polling_error|409 conflict/.test(text);
}

async function adminIds(db) {
  const ids = new Set(ADMIN_IDS);
  const admins = await db.collection('admins')
    .find({ active: { $ne: false } }, { projection: { telegramId: 1 } })
    .toArray();
  for (const admin of admins) {
    const id = Number(admin.telegramId);
    if (Number.isSafeInteger(id)) ids.add(id);
  }
  return [...ids];
}

async function reportError({ db, bot, error, context = {} }) {
  try {
    const now = new Date();
    const fp = fingerprint(error, context);
    const stateCollection = db.collection('error_alert_state');
    const eventsCollection = db.collection('error_events');

    await eventsCollection.insertOne({
      fingerprint: fp,
      name: clean(error?.name || 'Error', 120),
      message: clean(error?.message || error, 1800),
      stack: clean(error?.stack || '', 3000),
      stage: clean(context.stage || 'telegram', 100),
      updateType: clean(context.updateType || '', 100),
      telegramId: context.telegramId || null,
      createdAt: now
    });

    const since = new Date(now.getTime() - WINDOW_MS);
    const count = await eventsCollection.countDocuments({
      fingerprint: fp,
      createdAt: { $gte: since }
    });
    const previous = await stateCollection.findOne({ _id: fp });
    const critical = isCritical(error) || ['uncaught-exception', 'startup'].includes(context.stage);
    const alreadyAlerted = previous?.lastAlertAt &&
      now.getTime() - new Date(previous.lastAlertAt).getTime() < ALERT_COOLDOWN_MS;

    await stateCollection.updateOne(
      { _id: fp },
      {
        $set: {
          fingerprint: fp,
          lastSeenAt: now,
          lastMessage: clean(error?.message || error, 1200),
          lastStage: clean(context.stage || 'telegram', 100),
          count10m: count
        },
        $setOnInsert: { firstSeenAt: now }
      },
      { upsert: true }
    );

    if ((!critical && count < THRESHOLD) || alreadyAlerted) return;

    const ids = await adminIds(db);
    if (!ids.length) {
      console.error('Error monitor: no active admin IDs configured.');
      return;
    }

    const text =
      'XLOOP ADMIN ALERT\n\n' +
      (critical ? 'Critical error detected.' : 'Repeated error detected.') + '\n' +
      `Occurrences in 10 minutes: ${count}\n` +
      `Stage: ${clean(context.stage || 'telegram', 100)}\n` +
      `Error: ${clean(error?.name || 'Error', 120)}\n` +
      `Details: ${clean(error?.message || error, 1100)}\n` +
      `Fingerprint: ${fp}\n\n` +
      'Admin, please check this.\n\n' + FOOTER;

    let sent = 0;
    for (const id of ids) {
      try {
        await bot.telegram.sendMessage(id, text);
        sent++;
      } catch (sendError) {
        console.error('Admin alert delivery failed:', clean(sendError?.message, 300));
      }
    }

    if (sent) {
      await stateCollection.updateOne(
        { _id: fp },
        { $set: { lastAlertAt: now, lastAlertCount: count } }
      );
    }
  } catch (monitorError) {
    console.error('Error monitor failure:', clean(monitorError?.message, 500));
  }
}

module.exports = { reportError };
