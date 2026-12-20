'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveUrl, verifyUrl, inspectUrl, getSupportedSites } = require('../resolver');
const { enrichResolvedResult, formatBytes, extractReleaseTags } = require('../resolver/core/utils/link-metadata');
const { persistableMetadata, userFacingFailure } = require('../bot/workers/resolver-worker');
const { extractSubmittedUrls } = require('../bot/commands/user');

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
  assert.match(message, /\/verify URL/);
});

test('verifyUrl rejects unsupported private or malformed URLs cleanly', async () => {
  const invalid = await verifyUrl('ftp://example.com/file.mkv');
  assert.equal(invalid.status, 'FAILED');
  assert.equal(invalid.code, 'INVALID_URL');
});

test('metadata enrichment formats size and extracts release tags cleanly', () => {
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2 GB');
  assert.deepEqual(
    extractReleaseTags('Cool.Movie.2026.2160p.HEVC.HDR10+.DDP.5.1.Atmos.Telugu.Hindi.mkv'),
    {
      quality: '2160p',
      codec: 'HEVC',
      hdr: 'HDR10+',
      audio: 'DDP 5.1 Atmos',
      languages: ['Telugu', 'Hindi'],
    }
  );
  const enriched = enrichResolvedResult({
    resolvedUrl: 'https://cdn.example/Cool.Movie.2026.1080p.x264.mkv',
    filename: 'Cool.Movie.2026.1080p.x264.mkv',
    contentLength: 1024 * 1024 * 500,
    mirrors: [{ optionLabel: 'Mirror 1', contentLength: 1024 * 1024 * 500, speedMbps: 50 }],
  });
  assert.equal(enriched.sizeLabel, '500 MB');
  assert.equal(enriched.releaseMeta.quality, '1080p');
  assert.equal(enriched.mirrors[0].sizeLabel, '500 MB');
});

test('inspectUrl previews GDFlix metadata and options without probing downloads', async () => {
  const result = await inspectUrl('https://gdflix.dev/file/preview123', {
    requestPage: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: '<div id="file-name">Sample.2026.1080p.WEB-DL.Telugu.mkv</div><span>Size: 2.1 GB</span>' +
        '<a href="https://instant.example/1">Instant DL</a>' +
        '<a href="https://gdflix.dev/wfile/1">GD Index Links</a>',
    }),
  });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.provider, 'gdflix');
  assert.equal(result.title, 'Sample.2026.1080p.WEB-DL.Telugu.mkv');
  assert.equal(result.sizeLabel, '2.1GB');
  assert.deepEqual(result.releaseMeta.languages, ['Telugu']);
  assert.deepEqual(result.options, ['Instant DL', 'GD Index Links']);
});

test('extractSubmittedUrls deduplicates and caps batch submissions at 5 URLs', () => {
  const urls = extractSubmittedUrls(
    'check https://gdflix.dev/file/a, https://gdflix.dev/file/a https://hubcloud.mov/drive/b ' +
    'https://dl1.drivenext.cfd/dl/c https://itsfriday.apexes.workers.dev/dl/d ' +
    'https://gdflix.io/file/e https://gdflix.vip/file/f'
  );
  assert.equal(urls.length, 5);
  assert.equal(urls[0], 'https://gdflix.dev/file/a');
  assert.equal(urls[4], 'https://gdflix.io/file/e');
});
