'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateShareId, safeUrl, requestPolicy, summarizeJson, validateDebugUrl } = require('../scripts/drivenext-browser-audit');

test('accepts safe share IDs and rejects path-like values', () => {
  assert.equal(validateShareId('w0n9xx6'), 'w0n9xx6');
  assert.throws(() => validateShareId('../admin'), /share ID/i);
});

test('redacts share IDs and query values', () => {
  const s = safeUrl('https://dl1.drivenext.cfd/dl/w0n9xx6?token=private&sig=signed');
  assert.deepEqual(s, { host: 'dl1.drivenext.cfd', path: '/dl/[share-id]', queryKeys: ['sig', 'token'] });
  assert.equal(JSON.stringify(s).includes('private'), false);
  assert.equal(JSON.stringify(s).includes('w0n9xx6'), false);
});

test('allows same-origin GET but blocks ads, protected POST, off-origin and challenge requests', () => {
  assert.equal(requestPolicy('https://dl1.drivenext.cfd/dl/zipdisk_request.php?token=x', 'GET').allow, true);
  assert.equal(requestPolicy('https://dl1.drivenext.cfd/dl/generate_link.php?token=x', 'POST').reason, 'generate-action-blocked');
  assert.equal(requestPolicy('https://dl1.drivenext.cfd/resource/ads.js', 'GET').reason, 'ads-script-excluded');
  assert.equal(requestPolicy('https://elsewhere.example/script.js', 'GET').allow, false);
  assert.equal(requestPolicy('https://dl1.drivenext.cfd/anything', 'POST').reason, 'non-read-only-method-blocked');
  assert.equal(requestPolicy('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x', 'GET').allow, false);
});

test('summarizes JSON keys without exposing destination values', () => {
  const x = summarizeJson(JSON.stringify({ status: 'success', url: 'https://files.example/dl?token=private' }));
  assert.deepEqual(x, { json: true, keys: ['status', 'url'], status: 'success', success: undefined, destinationFields: ['url'], destinationValuesOmitted: true });
  assert.equal(JSON.stringify(x).includes('files.example'), false);
});

test('accepts only loopback HTTP browser debugging endpoints', () => {
  assert.equal(validateDebugUrl('http://127.0.0.1:9222'), 'http://127.0.0.1:9222');
  assert.throws(() => validateDebugUrl('https://external.example:9222'), /loopback/i);
  assert.throws(() => validateDebugUrl('http://192.168.1.2:9222'), /loopback/i);
});
