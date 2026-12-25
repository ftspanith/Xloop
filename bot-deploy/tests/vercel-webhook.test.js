'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTelegramWebhookHandler, drainPendingQueue } = require('../api/telegram');
const { createHealthHandler } = require('../api/health');

function makeRes() {
  const headers = {};
  return {
    statusCode: 0,
    body: '',
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(payload) { this.body = String(payload || ''); },
  };
}

test('vercel webhook accepts valid update, verifies optional secret, and drains queue + wakes Render via waitUntil', async () => {
  const handled = [];
  const bgPromises = [];
  let processCalls = 0;
  let wakeCalls = 0;

  const handler = createTelegramWebhookHandler({
    webhookSecret: 'super-secret-token',
    scheduleBackground: p => bgPromises.push(p),
    wakeWorker: async () => { wakeCalls += 1; return true; },
    getRuntime: async () => ({
      db: {},
      bot: { async handleUpdate(u) { handled.push(u); } },
      worker: {
        async processNext() {
          processCalls += 1;
          return processCalls === 1;
        },
      },
    }),
  });

  const deniedRes = makeRes();
  await handler({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'wrong' }, body: { update_id: 1 } }, deniedRes);
  assert.equal(deniedRes.statusCode, 401);

  const okRes = makeRes();
  await handler({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'super-secret-token' }, body: { update_id: 2 } }, okRes);
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body, 'OK');
  assert.deepEqual(handled, [{ update_id: 2 }]);

  await Promise.all(bgPromises);
  assert.equal(processCalls, 2);
  assert.equal(wakeCalls, 1);
});

test('wakeRenderWorker posts wake secret when RENDER_WORKER_WAKE_URL is set', async () => {
  const { wakeRenderWorker } = require('../api/telegram');
  const prevUrl = process.env.RENDER_WORKER_WAKE_URL;
  const prevSec = process.env.TELEGRAM_WEBHOOK_SECRET;
  process.env.RENDER_WORKER_WAKE_URL = 'https://xloop-telegrambot-live.onrender.com/worker/wake';
  process.env.TELEGRAM_WEBHOOK_SECRET = 'a'.repeat(32);
  try {
    let seenUrl = '';
    let seenOpts = null;
    const ok = await wakeRenderWorker(async (url, opts) => {
      seenUrl = url;
      seenOpts = opts;
      return { ok: true, status: 200 };
    });
    assert.equal(ok, true);
    assert.equal(seenUrl, 'https://xloop-telegrambot-live.onrender.com/worker/wake');
    assert.equal(seenOpts.method, 'POST');
    assert.equal(seenOpts.headers['x-xloop-wake-secret'], 'a'.repeat(32));
  } finally {
    if (prevUrl === undefined) delete process.env.RENDER_WORKER_WAKE_URL;
    else process.env.RENDER_WORKER_WAKE_URL = prevUrl;
    if (prevSec === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = prevSec;
  }
});

test('drainPendingQueue caps drained items per invocation', async () => {
  let count = 0;
  const processed = await drainPendingQueue({
    async processNext() {
      count += 1;
      return true;
    },
  }, 3);
  assert.equal(processed, 3);
  assert.equal(count, 3);
});

test('vercel health handler reports ok with queue counts and degraded on error', async () => {
  const okRes = makeRes();
  const okHandler = createHealthHandler({
    getDb: async () => ({
      async command() { return { ok: 1 }; },
      collection() {
        return { async countDocuments(filter) { return filter.status === 'pending' ? 2 : 1; } };
      },
    }),
  });
  await okHandler({}, okRes);
  assert.equal(okRes.statusCode, 200);
  assert.deepEqual(JSON.parse(okRes.body).queue, { pending: 2, processing: 1 });

  const failRes = makeRes();
  const failHandler = createHealthHandler({
    getDb: async () => { throw new Error('cluster unreachable'); },
  });
  await failHandler({}, failRes);
  assert.equal(failRes.statusCode, 503);
});

test('bot-deploy public landing page exists for Vercel root route', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /Xloop Telegram Bot/);
  assert.match(html, /\/api\/health/);
});
