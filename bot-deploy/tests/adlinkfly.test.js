'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  detectInteractiveChallenge,
  extractAdlinkflyForm,
  extractResponseCandidates,
  resolveAdlinkflyForm,
} = require('../resolver/adlinkfly');

const SOURCE = 'https://gplinks.co/test123';
const HTML = `
<!doctype html>
<html><body>
<form id="go-link" method="POST" action="/links/go">
  <input type="hidden" name="_token" value="session-token">
  <input type="hidden" name="link" value="encoded-link">
  <button type="submit">Get Link</button>
</form>
<script>var time = 3;</script>
</body></html>`;

test('detects only a same-origin AdLinkFly go form and captures its hidden fields', () => {
  const form = extractAdlinkflyForm(HTML, SOURCE);
  assert.ok(form);
  assert.equal(form.actionUrl, 'https://gplinks.co/links/go');
  assert.equal(form.method, 'POST');
  assert.deepEqual(form.values, { _token: 'session-token', link: 'encoded-link' });
  assert.equal(form.countdownMs, 3000);
});

test('rejects unrelated forms and cross-origin form actions', () => {
  assert.equal(extractAdlinkflyForm(
    '<form id="search" method="post" action="/search"><input type="hidden" name="q" value="movie"></form>',
    SOURCE
  ), null);
  assert.equal(extractAdlinkflyForm(
    '<form id="go-link" method="post" action="https://evil.example/links/go"><input type="hidden" name="_token" value="x"><input type="hidden" name="link" value="y"></form>',
    SOURCE
  ), null);
});

test('classifies CAPTCHA / Turnstile pages as interaction-required rather than submitting them', async () => {
  const html = '<html><body><form id="go-link" method="post" action="/links/go"><input type="hidden" name="_token" value="x"><input type="hidden" name="link" value="y"></form><div class="cf-turnstile"></div></body></html>';
  assert.equal(detectInteractiveChallenge(html), 'turnstile');
  let postCount = 0;
  await assert.rejects(
    resolveAdlinkflyForm(SOURCE, { statusCode: 200, body: html }, {
      waitMs: 0,
      requestPage: async () => { postCount += 1; return { statusCode: 200, body: '{}' }; },
    }),
    error => error.code === 'PROVIDER_INTERACTION_REQUIRED' && error.challenge === 'turnstile'
  );
  assert.equal(postCount, 0);
});

test('submits the provider-published go form with same-origin headers and verifies the returned file', async () => {
  let request = null;
  let verifiedUrl = '';
  const result = await resolveAdlinkflyForm(SOURCE, {
    statusCode: 200,
    headers: { 'set-cookie': ['sid=abc123; Path=/; Secure', 'lang=en; Path=/'] },
    body: HTML,
  }, {
    waitMs: 0,
    requestPage: async (url, options) => {
      request = { url, ...options };
      return {
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'success', url: 'https://files.example/download/movie.mkv' }),
      };
    },
    verifyDownload: async url => {
      verifiedUrl = url;
      return {
        verified: true,
        resolvedUrl: url,
        host: 'files.example',
        filename: 'movie.mkv',
        contentType: 'video/x-matroska',
        contentLength: 2048,
      };
    },
  });

  assert.ok(result);
  assert.equal(result.verified, true);
  assert.equal(verifiedUrl, 'https://files.example/download/movie.mkv');
  assert.equal(request.url, 'https://gplinks.co/links/go');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.referer, SOURCE);
  assert.equal(request.headers.origin, 'https://gplinks.co');
  assert.equal(request.headers.cookie, 'sid=abc123; lang=en');
  assert.match(request.headers['content-type'], /application\/x-www-form-urlencoded/);
  assert.equal(new URLSearchParams(request.body).get('_token'), 'session-token');
  assert.equal(new URLSearchParams(request.body).get('link'), 'encoded-link');
});

test('extracts JSON destinations and redirect Location values without accepting plain HTML noise', () => {
  assert.deepEqual(
    extractResponseCandidates({
      headers: { location: 'https://files.example/archive.zip' },
      body: JSON.stringify({ data: { destination: 'https://cdn.example/movie.mp4' } }),
    }),
    ['https://files.example/archive.zip', 'https://cdn.example/movie.mp4']
  );
  assert.deepEqual(
    extractResponseCandidates({ body: '<a href="https://cdn.example/ad.html">continue</a>' }),
    []
  );
});

test('does not accept an unverified endpoint result as a successful download', async () => {
  const result = await resolveAdlinkflyForm(SOURCE, {
    statusCode: 200,
    body: HTML,
  }, {
    waitMs: 0,
    requestPage: async () => ({
      statusCode: 200,
      body: JSON.stringify({ url: 'https://files.example/download/movie.mkv' }),
    }),
    verifyDownload: async () => ({ verified: false }),
  });
  assert.equal(result, null);
});
