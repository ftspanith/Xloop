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

test('worker supports verify mode and sends alternate mirrors without persisting mirror URLs', async () => {
  const db = makeFakeDb(
    { jobId: 'job-3', telegramId: 789, mode: 'verify', sourceUrl: 'https://cdn.example/generated?id=1', status: 'pending', priority: 1, createdAt: new Date() },
    { jobId: 'job-3', telegramId: 789, mode: 'verify', status: 'queued' }
  );
  const sent = [];
  const bot = { telegram: { async sendMessage(id, text) { sent.push({ id, text }); } } };
  const worker = createResolverWorker({
    db,
    bot,
    pollIntervalMs: 5,
    verify: async () => ({
      status: 'SUCCESS',
      verified: true,
      resolvedUrl: 'https://fast.example/Movie.2026.1080p.HEVC.mkv?token=PRIMARY_SECRET',
      sourceProvider: 'hubcloud',
      option: 'hubcloud',
      optionLabel: 'Cloudflare R2',
      host: 'fast.example',
      filename: 'Movie.2026.1080p.HEVC.mkv',
      contentLength: 1024 * 1024 * 1024,
      sizeLabel: '1 GB',
      speedMbps: 88.5,
      releaseMeta: { quality: '1080p', codec: 'HEVC', hdr: '', audio: '', languages: ['Telugu'] },
      mirrors: [
        {
          optionLabel: 'Cloudflare R2',
          host: 'fast.example',
          resolvedUrl: 'https://fast.example/Movie.2026.1080p.HEVC.mkv?token=PRIMARY_SECRET',
          contentLength: 1024 * 1024 * 1024,
          sizeLabel: '1 GB',
          speedMbps: 88.5,
        },
        {
          optionLabel: 'FSL V2',
          host: 'fsl.example',
          resolvedUrl: 'https://fsl.example/Movie.2026.1080p.HEVC.mkv?token=MIRROR_SECRET',
          contentLength: 1024 * 1024 * 1024,
          sizeLabel: '1 GB',
          speedMbps: 41.2,
        },
      ],
    }),
  });

  worker.start();
  await new Promise(resolve => setTimeout(resolve, 35));
  await worker.stop();

  assert.equal(db.job.status, 'resolved');
  assert.equal(db.queue.status, 'completed');
  assert.equal(db.job.result.mirrorCount, 2);
  assert.equal(JSON.stringify(db.job).includes('PRIMARY_SECRET'), false);
  assert.equal(JSON.stringify(db.job).includes('MIRROR_SECRET'), false);
  assert.equal(JSON.stringify(db.job).includes('resolvedUrl'), false);
  assert.ok(sent.some(item => item.text.includes('PRIMARY_SECRET')));
  assert.ok(sent.some(item => item.text.includes('MIRROR_SECRET') && item.text.includes('FSL V2')));
});
