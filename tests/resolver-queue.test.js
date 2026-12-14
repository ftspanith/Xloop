'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBoundedLimiter } = require('../utils/resolver-queue');

test('bounded resolver limiter accepts 50 simultaneous requests while running only 10 upstream jobs', async () => {
  const limiter = createBoundedLimiter({ maxActive: 10, maxQueued: 50 });
  let active = 0;
  let peak = 0;
  const completed = new Set();

  const results = await Promise.all(Array.from({ length: 50 }, (_, index) => limiter.run(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active -= 1;
    completed.add(index);
    return index;
  })));

  assert.equal(results.length, 50);
  assert.equal(completed.size, 50);
  assert.equal(peak, 10);
  assert.deepEqual(limiter.getStats(), {
    active: 0,
    queued: 0,
    maxActive: 10,
    maxQueued: 50,
  });
});

test('bounded resolver limiter rejects only after its active slots and waiting queue are full', async () => {
  const limiter = createBoundedLimiter({ maxActive: 1, maxQueued: 1 });
  let releaseActive;
  const activeGate = new Promise(resolve => { releaseActive = resolve; });
  const activeJob = limiter.run(() => activeGate);
  await Promise.resolve();

  const queuedJob = limiter.run(async () => 'queued');
  await Promise.resolve();
  await assert.rejects(
    limiter.run(async () => 'overflow'),
    { code: 'QUEUE_FULL' }
  );

  releaseActive('active');
  assert.equal(await activeJob, 'active');
  assert.equal(await queuedJob, 'queued');
});

test('aborted queued resolver requests are removed without consuming a worker slot', async () => {
  const limiter = createBoundedLimiter({ maxActive: 1, maxQueued: 2 });
  let releaseActive;
  const activeGate = new Promise(resolve => { releaseActive = resolve; });
  const activeJob = limiter.run(() => activeGate);
  await Promise.resolve();

  const controller = new AbortController();
  const queuedJob = limiter.run(async () => 'should-not-run', { signal: controller.signal });
  await Promise.resolve();
  controller.abort();

  await assert.rejects(queuedJob, { code: 'REQUEST_ABORTED' });
  assert.equal(limiter.getStats().queued, 0);
  releaseActive('done');
  assert.equal(await activeJob, 'done');
  assert.equal(limiter.getStats().active, 0);
});
