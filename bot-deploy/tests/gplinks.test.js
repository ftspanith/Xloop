'use strict';

require('./setup-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isGplinksHost,
  isGplinksSourceUrl,
  normalizeGplinksEntryUrl,
  safeStepCount,
  resolveGplinks,
} = require('../resolver/gplinks');
const { resolveUrl, verifyUrl, inspectUrl, getSupportedSites } = require('../resolver');
const { userFacingFailure } = require('../bot/workers/resolver-worker');

test('recognizes only the GPLinks, FakePE, and RAJCET hosts with safe URL boundaries', () => {
  for (const url of [
    'https://gplinks.co/rxWhD',
    'https://www.gplinks.co/rxWhD',
    'https://fakepe.com/step',
    'https://sub.fakepe.com/step',
    'https://rajcet.com/step',
  ]) assert.equal(isGplinksSourceUrl(url), true, url);

  for (const url of [
    'https://notgplinks.co/rxWhD',
    'https://gplinks.co.evil.example/rxWhD',
    'https://gplinks.co@evil.example/rxWhD',
    'javascript:alert(1)',
    'https://gplinks.co:8443/rxWhD',
  ]) assert.equal(isGplinksSourceUrl(url), false, url);

  assert.equal(isGplinksHost('x.fakepe.com'), true);
  assert.equal(isGplinksHost('fakepe.com.evil.test'), false);
});

test('adds skip_sub=1 while preserving existing query parameters and never overwrites pid links', () => {
  const basic = normalizeGplinksEntryUrl('https://gplinks.co/rxWhD?ref=lab');
  assert.equal(basic.searchParams.get('skip_sub'), '1');
  assert.equal(basic.searchParams.get('ref'), 'lab');

  const pid = normalizeGplinksEntryUrl('https://gplinks.co/rxWhD?pid=123&vid=456');
  assert.equal(pid.searchParams.has('skip_sub'), false);
  assert.equal(pid.searchParams.get('pid'), '123');

  const existing = normalizeGplinksEntryUrl('https://gplinks.co/rxWhD?skip_sub=0');
  assert.equal(existing.searchParams.get('skip_sub'), '0');
});

test('extracts a bounded GPLinks step count without reading or exposing nonce values', () => {
  assert.equal(safeStepCount('<script>window.gpfConfig = { nonce: "PRIVATE_NONCE", steps: 3 };</script>'), 3);
  assert.equal(safeStepCount('<script>window.gpfConfig = { steps: 999 };</script>'), 20);
  assert.equal(safeStepCount('<script>window.gpfConfig = { steps: 0 };</script>'), 0);
});

test('FakePE progress step returns interaction diagnostics without posting, waiting, or exposing secrets', async () => {
  const calls = [];
  const html = [
    '<script>',
    'window.gpfConfig = { nonce: "PRIVATE_NONCE_123", steps: 2 };',
    'const cookie = "PRIVATE_COOKIE_456";',
    'fetch("/wp-json/gpf/v1/advance", { method: "POST" });',
    '</script>',
  ].join('');
  const result = await resolveUrl('https://gplinks.co/rxWhD?ref=lab', {
    requestPage: async (url, options) => {
      calls.push({ url, options });
      if (url.startsWith('https://gplinks.co/')) {
        return { statusCode: 302, headers: { location: 'https://fakepe.com/landing' }, body: '' };
      }
      return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: html };
    },
  });

  assert.equal(result.status, 'INTERACTION_REQUIRED');
  assert.equal(result.code, 'PROVIDER_INTERACTION_REQUIRED');
  assert.equal(result.diagnostics.provider, 'GPLinks');
  assert.equal(result.diagnostics.stage, 'fakepe-progress');
  assert.equal(result.diagnostics.requiredSteps, 2);
  assert.equal(result.diagnostics.secondsPerStep, 30);
  assert.equal(result.diagnostics.requiredWaitSeconds, 60);
  assert.equal(result.diagnostics.automatedTimerAdvance, false);
  assert.equal(result.diagnostics.sensitiveValuesOmitted, true);
  assert.equal(JSON.stringify(result).includes('PRIVATE_NONCE_123'), false);
  assert.equal(JSON.stringify(result).includes('PRIVATE_COOKIE_456'), false);
  assert.equal(JSON.stringify(result).includes('wp-json/gpf/v1/advance'), false);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.options.method !== 'POST'));
  assert.equal(calls[0].url, 'https://gplinks.co/rxWhD?ref=lab&skip_sub=1');
});

test('FakePE direct links also require browser interaction and redact all nonce/cookie values', async () => {
  const result = await resolveGplinks('https://fakepe.com/landing', {
    requestPage: async () => ({
      statusCode: 200,
      body: '<script>window.gpfConfig={nonce:"DO_NOT_RETURN",steps:1}; document.cookie="DO_NOT_RETURN_COOKIE";</script>',
    }),
  });
  await assert.rejects(
    () => Promise.resolve(result),
    error => error.code === 'PROVIDER_INTERACTION_REQUIRED'
      && error.diagnostics.requiredWaitSeconds === 30
      && !JSON.stringify(error.diagnostics).includes('DO_NOT_RETURN')
  );
});

test('verified published GPLinks redirect is accepted only after direct-file verification', async () => {
  const signedUrl = 'https://cdn.example/movie.mkv?signature=PRIVATE_SIGNED_URL';
  const result = await resolveGplinks('https://gplinks.co/final', {
    requestPage: async () => ({
      statusCode: 302,
      headers: { location: signedUrl },
      body: '',
    }),
    verifyDownload: async url => ({
      verified: true,
      resolvedUrl: url,
      host: 'cdn.example',
      filename: 'movie.mkv',
      contentLength: 4096,
      contentType: 'video/x-matroska',
      statusCode: 206,
    }),
  });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.verified, true);
  assert.equal(result.optionLabel, 'GPLinks published destination');
  assert.equal(result.via, 'gplinks-verified-redirect');
});

test('unverified external GPLinks redirects return a safe handoff without exposing signed URL values', async () => {
  const result = await resolveUrl('https://gplinks.co/external', {
    requestPage: async () => ({
      statusCode: 302,
      headers: { location: 'https://other.example/step?nonce=SECRET_VALUE' },
      body: '',
    }),
    verifyDownloadImpl: async () => null,
  });
  assert.equal(result.status, 'INTERACTION_REQUIRED');
  assert.equal(result.code, 'PROVIDER_INTERACTION_REQUIRED');
  assert.equal(result.diagnostics.sourceHost, 'other.example');
  assert.equal(JSON.stringify(result).includes('SECRET_VALUE'), false);
  assert.equal(JSON.stringify(result).includes('nonce='), false);
});

test('GPLinks inspect, resolve, and verify routes are dedicated to the adapter', async () => {
  const inspected = await inspectUrl('https://gplinks.co/rxWhD');
  assert.equal(inspected.status, 'SUCCESS');
  assert.equal(inspected.provider, 'GPLinks');
  assert.ok(getSupportedSites().some(site => site.name === 'GPLinks'));

  const resolveResult = await resolveUrl('https://gplinks.co/rxWhD', {
    requestPage: async () => ({ statusCode: 200, body: '<script>window.gpfConfig={steps:1,nonce:"secret"};</script>' }),
  });
  const verifyResult = await verifyUrl('https://gplinks.co/rxWhD', {
    requestPage: async () => ({ statusCode: 200, body: '<script>window.gpfConfig={steps:1,nonce:"secret"};</script>' }),
  });
  assert.equal(resolveResult.code, 'PROVIDER_INTERACTION_REQUIRED');
  assert.equal(verifyResult.code, 'PROVIDER_INTERACTION_REQUIRED');
});

test('Telegram interaction message shows only safe GPLinks step diagnostics', async () => {
  const text = userFacingFailure({
    status: 'INTERACTION_REQUIRED',
    code: 'PROVIDER_INTERACTION_REQUIRED',
    diagnostics: {
      provider: 'GPLinks',
      stage: 'fakepe-progress',
      sourceHost: 'fakepe.com',
      requiredSteps: 2,
      secondsPerStep: 30,
      requiredWaitSeconds: 60,
      nonce: 'NEVER_SHOW_THIS',
      cookie: 'NEVER_SHOW_THIS_EITHER',
    },
  });
  assert.match(text, /GPLinks/i);
  assert.match(text, /FakePE/i);
  assert.match(text, /2 steps/i);
  assert.match(text, /60 seconds/i);
  assert.equal(text.includes('NEVER_SHOW_THIS'), false);
});
