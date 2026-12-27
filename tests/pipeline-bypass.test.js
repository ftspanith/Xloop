'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { phaseBypass } = require('../pipeline_full');

test('batch bypass imports only verified direct-file URLs on approved providers', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xloop-bypass-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const checkpointFile = path.join(dir, 'bypassed_links.json');
  const entries = [
    { url: 'https://gplinks.co/good', host: 'Shortlink', title: 'Good File' },
    { url: 'https://gplinks.co/not-file', host: 'Shortlink', title: 'HTML Page' },
    { url: 'https://gplinks.co/wrong-provider', host: 'Shortlink', title: 'Unsupported Host' },
  ];
  const result = await phaseBypass(entries, [], 2, () => false, {
    checkpointFile,
    resolveLink: async url => {
      if (url.endsWith('/good')) {
        return {
          verified: true,
          resolvedUrl: 'https://new12.gdflix.io/file/good',
          statusCode: 206,
        };
      }
      if (url.endsWith('/not-file')) {
        return {
          verified: false,
          resolvedUrl: 'https://new12.gdflix.io/file/not-file',
        };
      }
      return {
        verified: true,
        resolvedUrl: 'https://unapproved.example/movie.mkv',
        statusCode: 206,
      };
    },
  });

  assert.deepEqual(result, { done: 3, succeeded: 1, failed: 2 });
  assert.equal(entries[0].bypassedUrl, 'https://new12.gdflix.io/file/good');
  assert.equal(entries[1].bypassedUrl, null);
  assert.equal(entries[2].bypassedUrl, null);
  const checkpoint = JSON.parse(fs.readFileSync(checkpointFile, 'utf8'));
  assert.equal(checkpoint.length, 1);
  assert.equal(checkpoint[0].bypassedUrl, 'https://new12.gdflix.io/file/good');
});

test('cached generated links are re-verified and expired cache falls back to the original shortlink', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xloop-bypass-cache-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const checkpointFile = path.join(dir, 'bypassed_links.json');
  const sourceUrl = 'https://gplinks.co/retry';
  const entries = [{ url: sourceUrl, host: 'Shortlink', title: 'Retry Cached Link' }];
  const resolveCalls = [];
  const result = await phaseBypass(entries, [{
    url: sourceUrl,
    bypassedUrl: 'https://old.gdflix.io/file/expired',
  }], 1, () => false, {
    checkpointFile,
    verifyCached: async () => ({ verified: false, resolvedUrl: '' }),
    resolveLink: async url => {
      resolveCalls.push(url);
      return {
        verified: true,
        resolvedUrl: 'https://new12.gdflix.io/file/refreshed',
        statusCode: 206,
      };
    },
  });

  assert.deepEqual(result, { done: 1, succeeded: 1, failed: 0 });
  assert.deepEqual(resolveCalls, [sourceUrl]);
  assert.equal(entries[0].bypassedUrl, 'https://new12.gdflix.io/file/refreshed');
});

test('cached direct-file links are reused only after successful verification', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xloop-bypass-valid-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const checkpointFile = path.join(dir, 'bypassed_links.json');
  const sourceUrl = 'https://gplinks.co/cached';
  const entries = [{ url: sourceUrl, host: 'Shortlink', title: 'Cached File' }];
  let resolveCalls = 0;
  const result = await phaseBypass(entries, [{
    url: sourceUrl,
    bypassedUrl: 'https://new12.gdflix.io/file/cached',
  }], 1, () => false, {
    checkpointFile,
    verifyCached: async () => ({
      verified: true,
      resolvedUrl: 'https://new12.gdflix.io/file/cached',
      statusCode: 206,
    }),
    resolveLink: async () => {
      resolveCalls++;
      throw new Error('A verified cache should not need to resolve the source again.');
    },
  });

  assert.deepEqual(result, { done: 1, succeeded: 1, failed: 0 });
  assert.equal(resolveCalls, 0);
  assert.equal(entries[0].bypassedUrl, 'https://new12.gdflix.io/file/cached');
});
