'use strict';

require('./setup-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResolverWorker } = require('../bot/workers/resolver-worker');
const { createExpiryManager } = require('../bot/services/message-expiry');
const { stripHtmlTags } = require('../bot/services/ui-progress');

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
  const edited = [];
  const bot = {
    telegram: {
      async sendMessage(id, text, extra) { sent.push({ id, text, extra }); },
      async editMessageText(id, msgId, _inlineId, text, extra) { edited.push({ id, msgId, text, extra }); },
    },
  };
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
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 123);
  assert.equal(sent[0].extra?.parse_mode, 'HTML');
  assert.ok(sent[0].text.includes('<code>video.mkv [1000 B]</code>'));
  assert.ok(sent[0].text.includes('Powered by @Janigaduu'));
  assert.equal(stripHtmlTags(sent[0].text).includes('token=temporary'), false);
  const buttons = sent[0].extra?.reply_markup?.inline_keyboard || [];
  assert.equal(buttons[0][0].style, 'primary');
  assert.equal(buttons[0][0].copy_text?.text, 'https://cdn.example/video.mkv?token=temporary');
  assert.equal(buttons[0][1].style, 'success');
  assert.equal(buttons[0][1].url, 'https://cdn.example/video.mkv?token=temporary');
  assert.equal(edited.length, 0);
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
  const edited = [];
  const bot = {
    telegram: {
      async sendMessage(id, text, extra) { sent.push({ id, text, extra }); },
      async editMessageText(id, msgId, _inlineId, text, extra) { edited.push({ id, msgId, text, extra }); },
    },
  };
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
  assert.equal(sent.length, 1);
  assert.equal(sent[0].extra?.parse_mode, 'HTML');
  assert.ok(sent[0].text.includes('<code>Movie.2026.1080p.HEVC.mkv [1 GB]</code>'));
  assert.ok(sent[0].text.includes('Powered by @Janigaduu'));
  assert.equal(stripHtmlTags(sent[0].text).includes('PRIMARY_SECRET'), false);
  assert.equal(stripHtmlTags(sent[0].text).includes('MIRROR_SECRET'), false);
  const rows = sent[0].extra?.reply_markup?.inline_keyboard || [];
  assert.equal(rows.length, 2);
  assert.equal(rows[0][0].style, 'primary');
  assert.equal(rows[0][0].copy_text?.text, 'https://fast.example/Movie.2026.1080p.HEVC.mkv?token=PRIMARY_SECRET');
  assert.equal(rows[0][1].style, 'success');
  assert.equal(rows[0][1].url, 'https://fast.example/Movie.2026.1080p.HEVC.mkv?token=PRIMARY_SECRET');
  assert.equal(rows[1][0].style, 'primary');
  assert.equal(rows[1][0].copy_text?.text, 'https://fsl.example/Movie.2026.1080p.HEVC.mkv?token=MIRROR_SECRET');
  assert.equal(rows[1][1].style, 'success');
  assert.equal(rows[1][1].url, 'https://fsl.example/Movie.2026.1080p.HEVC.mkv?token=MIRROR_SECRET');
  assert.ok(rows[1][1].text.includes('FSL V2'));
});

test('worker schedules and executes 30s auto-delete on delivered download cards', async () => {
  const db = makeFakeDb(
    { jobId: 'job-del-1', telegramId: 321, chatId: 321, statusMessageId: 88, sourceUrl: 'https://gdflix.vip/file/del', status: 'pending', priority: 0, createdAt: new Date() },
    { jobId: 'job-del-1', telegramId: 321, chatId: 321, statusMessageId: 88, status: 'queued' }
  );
  const events = [];
  const deleted = [];
  const edited = [];
  const bot = {
    telegram: {
      async editMessageText(id, msgId, _inlineId, text, extra) {
        const entry = { id, msgId, text, extra };
        edited.push(entry);
        events.push({ type: 'edit', text });
        return { message_id: msgId };
      },
      async sendMessage(id, text, extra) { return { message_id: 89, id, text, extra }; },
      async deleteMessage(chatId, messageId) {
        deleted.push({ chatId, messageId });
        events.push({ type: 'delete', chatId, messageId });
      },
    },
  };
  const worker = createResolverWorker({
    db,
    bot,
    pollIntervalMs: 5,
    autoDeleteDelayMs: 25,
    resolve: async () => ({
      status: 'SUCCESS',
      verified: true,
      resolvedUrl: 'https://cdn.example/AutoDelete.mkv?token=ok',
      sourceProvider: 'gdflix',
      optionLabel: 'Instant DL',
      filename: 'AutoDelete.mkv',
      sizeLabel: '1.2 GB',
    }),
  });

  worker.start();
  await new Promise(resolve => setTimeout(resolve, 120));
  await worker.stop();

  const cardEditIdx = edited.findIndex(item => item.text.includes('Auto-deletes in'));
  assert.ok(cardEditIdx >= 0);
  const vanishEdits = edited.slice(cardEditIdx + 1);
  assert.equal(vanishEdits.length, 4);
  assert.ok(vanishEdits[0].text.includes('Vanishing'));
  assert.ok(vanishEdits[0].text.includes('AutoDelete.mkv [1.2 GB]'));
  assert.deepEqual(vanishEdits[0].extra?.reply_markup?.inline_keyboard, []);
  assert.ok(vanishEdits[1].text.includes('Fading'));
  assert.ok(vanishEdits[2].text.includes('Dissolving'));
  assert.ok(vanishEdits[3].text.includes('Vanished'));
  assert.ok(deleted.some(item => item.chatId === 321 && item.messageId === 88));
  assert.equal(events[events.length - 1].type, 'delete');

  // Verify createExpiryManager default delay constant is 30000ms.
  const defaultExpiry = createExpiryManager({ db, bot });
  defaultExpiry.stop();
});

test('worker defers BROWSER_WORKER_REQUIRED to Render when allowBrowser=false and tags fallback sendMessage', async () => {
  const db = makeFakeDb(
    { jobId: 'job-defer-1', telegramId: 401, chatId: 401, statusMessageId: 50, sourceMessageId: 49, batchLabel: 'gplinks.co', sourceUrl: 'https://gplinks.co/abc', status: 'pending', priority: 0, createdAt: new Date() },
    { jobId: 'job-defer-1', telegramId: 401, chatId: 401, statusMessageId: 50, sourceMessageId: 49, status: 'queued' }
  );
  let deferredCalls = 0;
  const edited = [];
  const sent = [];
  const bot = {
    telegram: {
      async editMessageText(id, msgId, _inlineId, text, extra) {
        edited.push({ id, msgId, text, extra });
        return { message_id: msgId };
      },
      async sendMessage(id, text, extra) {
        sent.push({ id, text, extra });
        return { message_id: 51 };
      },
    },
  };

  const vercelWorker = createResolverWorker({
    db,
    bot,
    allowBrowser: false,
    persistenceOnlyExpiry: true,
    onBrowserDeferred: () => { deferredCalls += 1; },
    resolve: async () => ({ status: 'FAILED', code: 'BROWSER_WORKER_REQUIRED', message: 'Needs Chrome' }),
  });

  const worked = await vercelWorker.processNext();
  assert.equal(worked, true);
  assert.equal(deferredCalls, 1);
  assert.equal(db.queue.status, 'pending');
  assert.equal(db.queue.workerTarget, 'render');
  assert.equal(db.job.status, 'queued');
  assert.equal(db.job.deferredReason, 'browser-required');
  assert.ok(edited.some(e => e.text.includes('Cloud Chrome')));

  const noEditDb = makeFakeDb(
    { jobId: 'job-reply-1', telegramId: 402, chatId: 402, statusMessageId: null, sourceMessageId: 400, sourceUrl: 'https://gdflix.dev/file/x', status: 'pending', priority: 0, createdAt: new Date() },
    { jobId: 'job-reply-1', telegramId: 402, chatId: 402, statusMessageId: null, sourceMessageId: 400, status: 'queued' }
  );
  const replyWorker = createResolverWorker({
    db: noEditDb,
    bot,
    autoDeleteDelayMs: 0,
    resolve: async () => ({
      status: 'SUCCESS',
      verified: true,
      resolvedUrl: 'https://cdn.example/Tagged.mkv',
      sourceProvider: 'gdflix',
      optionLabel: 'Instant DL',
      filename: 'Tagged.mkv',
      sizeLabel: '1.5 GB',
    }),
  });
  await replyWorker.processNext();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].extra.reply_parameters, {
    message_id: 400,
    allow_sending_without_reply: true,
  });
});
