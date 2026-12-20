const { randomUUID } = require('node:crypto');

async function enqueueJob(db, ctx, sourceUrl) {
  const jobId = randomUUID();
  const now = new Date();

  const job = {
    jobId,
    telegramId: ctx.from.id,
    username: ctx.from.username || null,
    sourceUrl,
    status: 'queued',
    createdAt: now,
    updatedAt: now
  };

  await db.collection('jobs').insertOne(job);

  try {
    await db.collection('queue').insertOne({
      jobId,
      telegramId: ctx.from.id,
      sourceUrl,
      status: 'pending',
      priority: 0,
      createdAt: now,
      updatedAt: now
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

module.exports = { enqueueJob, getRecentJobs };
