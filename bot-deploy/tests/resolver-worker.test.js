'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResolverWorker } = require('../bot/workers/resolver-worker');

function makeFakeDb(queueItem, jobItem) {
  const queue = { ...queueItem };
  const job = { ...jobItem };
  return {
    queue,
    job,
    collection(name) {
      if (name === 'queue') {
        return {
          async findOneAndUpdate(_filter, update) {
            if (!['pending', 'processing'].includes(queue.status)) return null;
            if (queue.status === 'processing' && queue.lockUntil > new Date()) return null;
            Object.assign(queue, update.$set);
            queue.attempts = (queue.attempts || 0) + (update.$inc?.attempts || 0);
            return { ...queue };
          },
          async updateOne(filter, update) {
            if (filter.jobId !== queue.jobId || (filter.workerId && filter.workerId !== queue.workerId)) return;
            Object.assign(queue, update.$set || {});
            for (const key of Object.keys(update.$unset || {})) delete queue[key];
          },
        };
      }
      if (name === 'jobs') {
        return {
          async updateOne(filter, update) {
            if (filter.jobId === job.jobId) Object.assign(job, update.$set || {});
          },
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };
}

test('worker sends verified URL to the submitting user but persists metadata only', async () => {
  const db = makeFakeDb(
    { jobId: 'job-1', telegramId: 123, sourceUrl: 'https://gdflix.vip/file/abc', status: 'pending', priority: 0, createdAt: new Date() },
    { jobId: 'job-1', telegramId: 123, status: 'queued' }
  );
  const sent = [];
  const bot = { telegram: { async sendMessage(id, text) { sent.push({ id, text }); } } };
  const worker = createResolverWorker({
    db,
    bot,
    pollIntervalMs: 5,
    resolve: async () => ({
      status: 'SUCCESS',
      verified: true,
      resolvedUrl: 'https://cdn.example/video.mkv?token=temporary',
      sourceProvider: 'gdflix',
      option: 'instant',
      optionLabel: 'Instant DL',
      host: 'cdn.example',
      contentLength: 1000,
      speedMbps: 12.5,
    }),
  });

  worker.start();
  await new Promise(resolve => setTimeout(resolve, 35));
  await worker.stop();

  assert.equal(db.job.status, 'resolved');
  assert.equal(db.queue.status, 'completed');
  assert.equal(db.job.result.provider, 'gdflix');
  assert.equal(Object.hasOwn(db.job.result, 'resolvedUrl'), false);
  assert.equal(JSON.stringify(db.job).includes('temporary'), false);
  assert.ok(sent.some(item => item.id === 123 && item.text.includes('token=temporary')));
});

test('worker does not send an unverified URL', async () => {
  const db = makeFakeDb(
    { jobId: 'job-2', telegramId: 456, sourceUrl: 'https://gdflix.vip/file/xyz', status: 'pending', priority: 0, createdAt: new Date() },
    { jobId: 'job-2', telegramId: 456, status: 'queued' }
  );
  const sent = [];
  const bot = { telegram: { async sendMessage(id, text) { sent.push({ id, text }); } } };
  const worker = createResolverWorker({
    db,
    bot,
    pollIntervalMs: 5,
    resolve: async () => ({ status: 'SUCCESS', verified: false, resolvedUrl: 'https://cdn.example/not-verified' }),
  });

  worker.start();
  await new Promise(resolve => setTimeout(resolve, 35));
  await worker.stop();

  assert.equal(db.job.status, 'failed');
  assert.equal(db.queue.status, 'failed');
  assert.equal(sent.some(item => item.text.includes('cdn.example')), false);
});
