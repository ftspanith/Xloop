'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateSourceUrl,
  validateNavigatedUrl,
  buildLaunchOptions,
} = require('../scripts/gdflix-manual-browser');

test('manual browser accepts a rotating HTTPS GDFlix subdomain', () => {
  assert.equal(
    validateSourceUrl('https://new11.gdflix.io/file/abc#download', ['gdflix.io']),
    'https://new11.gdflix.io/file/abc'
  );
});

test('manual browser rejects non-HTTPS, credentialed and lookalike source URLs', () => {
  assert.throws(() => validateSourceUrl('http://gdflix.io/file/abc', ['gdflix.io']), /HTTPS/);
  assert.throws(() => validateSourceUrl('https://user:pass@gdflix.io/file/abc', ['gdflix.io']), /HTTPS/);
  assert.throws(() => validateSourceUrl('https://gdflix.io.evil.example/file/abc', ['gdflix.io']), /not in GDFLIX_BASE_DOMAINS/);
});

test('manual browser allows only configured GDFlix/provider destinations after navigation', () => {
  assert.equal(
    validateNavigatedUrl('https://hubcloud.foo/file/abc', ['gdflix.io'], ['hubcloud.foo']),
    'https://hubcloud.foo/file/abc'
  );
  assert.throws(
    () => validateNavigatedUrl('https://unrelated.example/file/abc', ['gdflix.io'], ['hubcloud.foo']),
    /outside the configured/
  );
});

test('Puppeteer launches visibly and reuses an optional installed browser without stealth flags', () => {
  const defaults = buildLaunchOptions({});
  assert.equal(defaults.headless, false);
  assert.equal(defaults.defaultViewport, null);
  assert.equal('executablePath' in defaults, false);
  assert.equal('args' in defaults, false);

  const configured = buildLaunchOptions({
    PUPPETEER_EXECUTABLE_PATH: '/usr/bin/chromium',
    PUPPETEER_NO_SANDBOX: '1',
  });
  assert.equal(configured.executablePath, '/usr/bin/chromium');
  assert.deepEqual(configured.args, ['--no-sandbox']);
});

test('browser reuse endpoint is restricted to loopback debugging URLs', () => {
  const { validateBrowserUrl } = require('../scripts/gdflix-manual-browser');
  assert.equal(validateBrowserUrl('http://127.0.0.1:9222'), 'http://127.0.0.1:9222');
  assert.equal(validateBrowserUrl('http://localhost:9222/json/version'), 'http://localhost:9222');
  assert.throws(() => validateBrowserUrl('https://remote.example:9222'), /local HTTP debugging endpoint/);
  assert.throws(() => validateBrowserUrl('http://192.168.1.10:9222'), /local HTTP debugging endpoint/);
});
