'use strict';

const { randomUUID } = require('node:crypto');

async function enqueueJob(db, ctx, sourceUrl, options = {}) {
  const jobId = randomUUID();
  const mode = options.mode === 'verify' ? 'verify' : 'resolve';
  const now = new Date();

  const job = {
    jobId,
    telegramId: ctx.from.id,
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
    { jobId: job.jobId, status: 'pending' },
    { $set: { status: 'cancelled', updatedAt: now, completedAt: now } }
  );
  if (!queueUpdate.modifiedCount) return null;

  await db.collection('jobs').updateOne(
    { jobId: job.jobId },
    { $set: { status: 'cancelled', updatedAt: now, completedAt: now } }
  );
  return job.jobId;
}

module.exports = { enqueueJob, getRecentJobs, cancelPendingJob };
