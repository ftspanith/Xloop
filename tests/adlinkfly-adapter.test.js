'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  detectInteractiveChallenge,
  extractAdlinkflyForm,
  resolveAdlinkflyForm,
} = require('../utils/adlinkfly');

test('extracts a same-origin AdLinkFly POST form and bounded countdown', () => {
  const html = `
    <div id="countdown">5</div>
    <form id="go-link" method="POST" action="/links/go">
      <input type="hidden" name="_token" value="safe-token">
      <input type="hidden" name="url" value="https://source.example/file">
    </form>`;
  const form = extractAdlinkflyForm(html, 'https://gplinks.example/abc');
  assert.ok(form);
  assert.equal(form.actionUrl, 'https://gplinks.example/links/go');
  assert.equal(form.method, 'POST');
  assert.equal(form.values._token, 'safe-token');
  assert.equal(form.countdownMs, 5000);
});

test('rejects cross-origin form actions and non-POST forms', () => {
  assert.equal(extractAdlinkflyForm(
    '<form id="go-link" method="POST" action="https://evil.example/go"><input type="hidden" name="_token" value="x"></form>',
    'https://gplinks.example/abc'
  ), null);
  assert.equal(extractAdlinkflyForm(
    '<form id="go-link" method="GET" action="/links/go"><input type="hidden" name="_token" value="x"></form>',
    'https://gplinks.example/abc'
  ), null);
});

test('detects Turnstile, hCaptcha and reCAPTCHA and does not submit forms through them', async () => {
  for (const [html, expected] of [
    ['<div class="cf-turnstile"></div>', 'turnstile'],
    ['<div class="h-captcha"></div>', 'hcaptcha'],
    ['<div class="g-recaptcha"></div>', 'recaptcha'],
  ]) {
    assert.equal(detectInteractiveChallenge(html), expected);
    let submitted = false;
    await assert.rejects(
      resolveAdlinkflyForm('https://gplinks.example/abc', {
        statusCode: 200,
        body: html + '<form id="go-link" method="POST" action="/links/go"><input type="hidden" name="_token" value="x"></form>',
      }, {
        requestPage: async () => { submitted = true; throw new Error('must not submit'); },
        verifyDownload: async () => null,
      }),
      error => error?.code === 'PROVIDER_INTERACTION_REQUIRED'
    );
    assert.equal(submitted, false);
  }
});

test('posts only the standard hidden form then verifies the final destination', async () => {
  let submitted;
  const page = {
    statusCode: 200,
    headers: { 'set-cookie': ['session=abc; Path=/; Secure', 'visitor=def; Path=/'] },
    body: '<form id="go-link" method="POST" action="/links/go"><input type="hidden" name="_token" value="safe-token"><input type="hidden" name="url" value="https://short.example/abc"></form>',
  };
  const result = await resolveAdlinkflyForm('https://gplinks.example/abc', page, {
    waitMs: 0,
    requestPage: async (url, options) => {
      submitted = { url, options };
      return {
        statusCode: 200,
        headers: {},
        body: JSON.stringify({ url: 'https://cdn.example/movie.mkv' }),
      };
    },
    verifyDownload: async url => ({
      verified: true,
      resolvedUrl: url,
      host: 'cdn.example',
      filename: 'movie.mkv',
      contentLength: 1234,
    }),
  });
  assert.equal(submitted.url, 'https://gplinks.example/links/go');
  assert.equal(submitted.options.method, 'POST');
  assert.match(submitted.options.headers.cookie, /session=abc/);
  assert.match(submitted.options.headers.cookie, /visitor=def/);
  assert.equal(result.verified, true);
  assert.equal(result.resolvedUrl, 'https://cdn.example/movie.mkv');
});
