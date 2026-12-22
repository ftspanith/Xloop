'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  KRNL_WAIT_MS,
  getBypassCitySupportedDomains,
  isBypassCitySourceUrl,
  resolveBypassCity,
  resetRateLimitForTests,
} = require('../resolver/bypass-city');

function fakeResponse(payload, status = 200, url = 'https://api2.adbypass.org/api/bypass') {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    text: async () => typeof payload === 'string' ? payload : JSON.stringify(payload),
  };
}

test('recognizes the shortlink host families from the supplied userscript', () => {
  for (const url of [
    'https://linkvertise.com/48193/krnl',
    'https://www.linkvertise.com/1200000/name',
    'https://adshrink.it/abc123',
    'https://new.loot-links.com/s?x=abc',
    'https://lootdest.info/s?x=abc',
    'https://bst.gg/abc',
    'https://www.google.com/url?q=https%3A%2F%2Fexample.com',
    'https://justpaste.it/redirect/abc123/',
  ]) assert.equal(isBypassCitySourceUrl(url), true, url);
  assert.ok(getBypassCitySupportedDomains().includes('loot-links.com'));
});

test('rejects lookalike hosts and excluded Linkvertise routes', () => {
  for (const url of [
    'https://linkvertise.com.evil.example/48193/krnl',
    'https://publisher.linkvertise.com/abc',
    'https://link-mutation.linkvertise.com/abc',
    'https://linkvertise.com/login',
    'https://linkvertise.com/profile/user',
    'https://linkvertise.com/search?q=abc',
    'https://foo.google.com/url?q=https%3A%2F%2Fexample.com',
    'https://www.google.com/search?q=example',
    'https://foo.justpaste.it/redirect/abc123/',
    'https://justpaste.it/not-a-redirect/abc123',
    'https://example.com/file.mkv',
    'javascript:alert(1)',
  ]) assert.equal(isBypassCitySourceUrl(url), false, url);
});

test('uses Bypass.City API and returns only a separately verified direct-file URL', async () => {
  resetRateLimitForTests();
  const calls = [];
  const result = await resolveBypassCity('https://linkvertise.com/12345/movie', {
    minIntervalMs: 0,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return fakeResponse({ success: true, resolvedUrl: 'https://cdn.example/movie.mkv' });
    },
    verifyDownload: async (url) => ({
      resolvedUrl: url,
      host: 'cdn.example',
      verified: true,
      filename: 'movie.mkv',
      contentLength: 1024,
      contentType: 'video/x-matroska',
      speedMbps: 20,
    }),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api2.adbypass.org/api/bypass');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    url: 'https://linkvertise.com/12345/movie',
  });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.provider, 'Bypass.City');
  assert.equal(result.resolvedUrl, 'https://cdn.example/movie.mkv');
  assert.equal(result.verified, true);
});

test('waits 15 seconds for the KRNL Linkvertise path before verifying the result', async () => {
  resetRateLimitForTests();
  const waits = [];
  await resolveBypassCity('https://linkvertise.com/48193/krnl', {
    minIntervalMs: 0,
    fetchImpl: async () => fakeResponse({ success: true, result: 'https://cdn.example/krnl.zip' }),
    verifyDownload: async (url) => ({ resolvedUrl: url, host: 'cdn.example', verified: true }),
    sleepImpl: async (ms) => { waits.push(ms); },
  });
  assert.deepEqual(waits, [KRNL_WAIT_MS]);
  assert.equal(waits[0], 15000);
});

test('polls a long-lived Bypass.City job until a destination is published', async () => {
  resetRateLimitForTests();
  const calls = [];
  let statusCalls = 0;
  const result = await resolveBypassCity('https://adfoc.us/123456', {
    minIntervalMs: 0,
    pollIntervalMs: 0,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/bypass')) return fakeResponse({ status: 'processing', jobId: 'job_1234' }, 202);
      statusCalls += 1;
      return fakeResponse({ status: 'completed', data: { resolvedUrl: 'https://cdn.example/file.bin' } });
    },
    verifyDownload: async (url) => ({ resolvedUrl: url, host: 'cdn.example', verified: true }),
  });
  assert.equal(statusCalls, 1);
  assert.equal(calls.length, 2);
  assert.equal(result.resolvedUrl, 'https://cdn.example/file.bin');
});

test('reports Bypass.City rate limiting clearly', async () => {
  resetRateLimitForTests();
  await assert.rejects(
    resolveBypassCity('https://linkvertise.com/12345/movie', {
      minIntervalMs: 0,
      fetchImpl: async () => fakeResponse({ message: 'rate limit exceeded' }, 429),
      verifyDownload: async () => null,
    }),
    error => error && error.code === 'RATE_LIMITED'
  );
});
