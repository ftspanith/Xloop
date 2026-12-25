'use strict';

const { randomUUID } = require('node:crypto');

async function enqueueJob(db, ctx, sourceUrl, options = {}) {
  const jobId = randomUUID();
  const mode = options.mode === 'verify' ? 'verify' : 'resolve';
  const now = new Date();
  const chatId = options.chatId ?? ctx.chat?.id ?? ctx.from.id;
  const statusMessageId = options.statusMessageId ?? null;
  const rawSourceMsgId = Number(options.sourceMessageId ?? ctx?.message?.message_id);
  const sourceMessageId = Number.isSafeInteger(rawSourceMsgId) && rawSourceMsgId > 0 ? rawSourceMsgId : null;
  const batchLabel = options.batchLabel ? String(options.batchLabel).slice(0, 80) : null;

  const job = {
    jobId,
    telegramId: ctx.from.id,
    chatId,
    statusMessageId,
    sourceMessageId,
    ...(batchLabel ? { batchLabel } : {}),
    username: ctx.from.username || null,
    sourceUrl,
    mode,
    status: 'queued',
    createdAt: now,
    updatedAt: now,
  };

  await db.collection('jobs').insertOne(job);

  try {
    await db.collection('queue').insertOne({
      jobId,
      telegramId: ctx.from.id,
      chatId,
      statusMessageId,
      sourceMessageId,
      ...(batchLabel ? { batchLabel } : {}),
      sourceUrl,
      mode,
      status: 'pending',
      priority: mode === 'verify' ? 1 : 0,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    await db.collection('jobs').updateOne(
      { jobId },
      { $set: { status: 'queue_error', updatedAt: new Date() } }
    );
    throw error;
  }

  return jobId;
}

async function attachStatusMessage(db, jobId, chatId, statusMessageId) {
  if (!jobId || !chatId || !statusMessageId) return;
  const now = new Date();
  await Promise.all([
    db.collection('jobs').updateOne({ jobId }, { $set: { chatId, statusMessageId, updatedAt: now } }),
    db.collection('queue').updateOne({ jobId }, { $set: { chatId, statusMessageId, updatedAt: now } }),
  ]);
}

async function getRecentJobs(db, telegramId, limit = 10) {
  return db.collection('jobs')
    .find({ telegramId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
}

async function cancelPendingJob(db, telegramId, jobIdPrefix = '') {
  const prefix = String(jobIdPrefix || '').trim();
  const filter = { telegramId, status: 'queued' };
  if (prefix) {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.jobId = new RegExp(`^${escaped}`, 'i');
  }
  const job = await db.collection('jobs').find(filter).sort({ createdAt: -1 }).limit(1).next();
  if (!job) return null;

  const now = new Date();
  const queueUpdate = await db.collection('queue').updateOne(
    { jobId: job.jobId, telegramId, status: 'pending' },
    { $set: { status: 'cancelled', updatedAt: now, completedAt: now } }
  );
  if (!queueUpdate.modifiedCount) return null;

  await db.collection('jobs').updateOne(
    { jobId: job.jobId, telegramId },
    { $set: { status: 'cancelled', updatedAt: now, completedAt: now } }
  );
  return job.jobId;
}

module.exports = {
  enqueueJob,
  attachStatusMessage,
  getRecentJobs,
  cancelPendingJob,
};
