'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveUrl, getSupportedSites } = require('../resolver');
const { persistableMetadata, userFacingFailure } = require('../bot/workers/resolver-worker');

test('resolver catalog exposes the integrated provider families', () => {
  const names = getSupportedSites().map(site => site.name);
  assert.ok(names.includes('GDFlix'));
  assert.ok(names.includes('HubCloud / DriveHub'));
  assert.ok(names.includes('DriveNext'));
  assert.ok(names.includes('ItsFriday'));
});

test('unsupported hosts fail closed without scraping arbitrary pages', async () => {
  const result = await resolveUrl('https://example.com/not-a-provider');
  assert.equal(result.status, 'FAILED');
  assert.equal(result.code, 'UNSUPPORTED_SOURCE_HOST');
});

test('resolver metadata never persists a generated destination URL', () => {
  const metadata = persistableMetadata({
    resolvedUrl: 'https://cdn.example/file?token=secret',
    sourceProvider: 'hubcloud',
    option: 'cloud-r2',
    optionLabel: 'Cloudflare R2',
    host: 'cdn.example',
    verified: true,
    contentLength: 1234,
  });
  assert.equal(metadata.provider, 'hubcloud');
  assert.equal(metadata.verified, true);
  assert.equal(Object.hasOwn(metadata, 'resolvedUrl'), false);
  assert.equal(JSON.stringify(metadata).includes('secret'), false);
});

test('interaction-required result explicitly preserves provider verification', () => {
  const message = userFacingFailure({ status: 'INTERACTION_REQUIRED', code: 'PROVIDER_INTERACTION_REQUIRED' });
  assert.match(message, /does not bypass CAPTCHA/i);
});
