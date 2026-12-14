'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const downloadsRouter = require('../routes/downloads');

const isSameOriginRequest = downloadsRouter.isSameOriginRequest;

test('resolver accepts browser requests originating from the same HTTP or HTTPS origin', () => {
  assert.equal(isSameOriginRequest({
    headers: { origin: 'https://xloop-rose.vercel.app', host: 'xloop-rose.vercel.app' },
    protocol: 'https',
  }), true);
  assert.equal(isSameOriginRequest({
    headers: { origin: 'http://localhost:3000', host: 'localhost:3000' },
    protocol: 'http',
  }), true);
});

test('resolver rejects cross-origin and malformed Origin headers', () => {
  assert.equal(isSameOriginRequest({
    headers: { origin: 'https://attacker.example', host: 'xloop-rose.vercel.app' },
    protocol: 'https',
  }), false);
  assert.equal(isSameOriginRequest({
    headers: { origin: 'null', host: 'xloop-rose.vercel.app' },
    protocol: 'https',
  }), false);
  assert.equal(isSameOriginRequest({
    headers: { origin: 'https://xloop-rose.vercel.app', host: 'xloop-rose.vercel.app' },
    protocol: 'http',
  }), false);
});

test('resolver permits non-browser requests without an Origin header', () => {
  assert.equal(isSameOriginRequest({
    headers: { host: 'xloop-rose.vercel.app' },
    protocol: 'https',
  }), true);
});


test('download resolver has a bounded 10-active / 50-waiting queue for member bursts', () => {
  assert.deepEqual(downloadsRouter.getResolverQueueStats(), {
    active: 0,
    queued: 0,
    maxActive: 10,
    maxQueued: 50,
  });
});
