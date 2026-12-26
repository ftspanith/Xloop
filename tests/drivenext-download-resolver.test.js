'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createDownloadLinkResolver,
  isDriveNextHost,
  extractDriveNextCandidates,
  extractDriveNextZipDiskCandidates,
  hasGatedDriveNextAction,
} = require('../utils/download-link-resolver');

function htmlPage(body) {
  return {
    statusCode: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body,
  };
}

test('DriveNext host matching accepts observed roots and rejects lookalikes', () => {
  assert.equal(isDriveNextHost('drivenext.cfd'), true);
  assert.equal(isDriveNextHost('dl1.drivenext.cfd'), true);
  assert.equal(isDriveNextHost('drivenext.store'), true);
  assert.equal(isDriveNextHost('dl1.drivenext.cfd.evil.example'), false);
  assert.equal(isDriveNextHost('notdrivenext.cfd'), false);
});

test('DriveNext propagates HTTP 429 Retry-After without probing around the provider limit', async () => {
  const resolver = createDownloadLinkResolver({
    requestPage: async () => ({
      statusCode: 429,
      headers: { 'retry-after': '11', 'content-type': 'text/html' },
      body: 'Rate limited',
    }),
    probeDownload: async () => {
      throw new Error('A rate-limited page must not start candidate probes.');
    },
  });
  await assert.rejects(
    () => resolver.resolve('https://dl1.drivenext.cfd/dl/rate-limited'),
    error => error.code === 'PROVIDER_RATE_LIMITED'
      && error.statusCode === 429
      && error.retryAfterMs === 11_000
  );
});

test('DriveNext parser extracts only published ZipDisk anchors and deliberately ignores TG Cloud', () => {
  const html = [
    '<div class="card"><h3>ZipDisk</h3><a href="https://test.god-loki.workers.dev/dl/file-123">Download</a></div>',
    '<div class="card"><h3>InstantDL v3</h3><a href="https://instant.example/landing/abc">Instant DL</a></div>',
    '<div class="card"><h3>TG Cloud</h3><a href="https://tg.example/file/abc">TG Cloud</a></div>',
  ].join('');
  const all = extractDriveNextCandidates(html, 'https://dl1.drivenext.cfd/dl/sample');
  assert.deepEqual(all.map(item => item.option), ['instantdl-v3', 'zipdisk']);
  assert.equal(all[0].priority, 0);
  assert.equal(all[0].href, 'https://instant.example/landing/abc');
  const found = extractDriveNextZipDiskCandidates(html, 'https://dl1.drivenext.cfd/dl/sample');
  assert.equal(found.length, 1);
  assert.equal(found[0].option, 'zipdisk');
  assert.equal(found[0].href, 'https://test.god-loki.workers.dev/dl/file-123');
});

test('DriveNext falls back to a verified ZipDisk when the preferred InstantDL v3 landing URL is not a file', async () => {
  const source = 'https://dl1.drivenext.cfd/dl/sample-token';
  const candidate = 'https://test.god-loki.workers.dev/dl/file-123';
  let requestedUrl = '';
  let probedUrl = '';
  const resolver = createDownloadLinkResolver({
    baseDomains: ['gdflix.vip'],
    intermediateDomains: ['hubcloud.ist'],
    requestPage: async url => {
      requestedUrl = url;
      return htmlPage('<div class="card"><h3>ZipDisk</h3><a href="' + candidate + '">Download</a></div>');
    },
    probeDownload: async url => {
      probedUrl = url;
      return {
        ok: true,
        resolvedUrl: candidate,
        host: 'test.god-loki.workers.dev',
        redirects: 1,
        filename: 'Example.Movie.2026.mkv',
        contentLength: 4_103_620_064,
        contentType: 'application/octet-stream',
        speedMbps: 24,
      };
    },
  });

  const result = await resolver.resolve(source);
  assert.equal(requestedUrl, source);
  assert.equal(probedUrl, candidate);
  assert.equal(result.verified, true);
  assert.equal(result.option, 'drivenext-zipdisk');
  assert.equal(result.resolvedUrl, candidate);
  assert.equal(result.filename, 'Example.Movie.2026.mkv');
  assert.equal(result.contentLength, 4_103_620_064);
});



test('DriveNext uses the fastest verified route; InstantDL v3 wins only on a speed tie', async () => {
  const source = 'https://dl1.drivenext.cfd/dl/sample-token';
  const instant = 'https://instant.example/movie.mkv';
  const zipdisk = 'https://test.god-loki.workers.dev/dl/file-123';
  const resolver = createDownloadLinkResolver({
    baseDomains: ['gdflix.vip'],
    intermediateDomains: ['hubcloud.ist'],
    requestPage: async () => htmlPage([
      '<div class="card"><h3>InstantDL v3</h3><a href="' + instant + '">Download</a></div>',
      '<div class="card"><h3>ZipDisk</h3><a href="' + zipdisk + '">Download</a></div>',
    ].join('')),
    probeDownload: async url => ({
      ok: true,
      resolvedUrl: url,
      host: new URL(url).hostname,
      redirects: 0,
      speedMbps: url === instant ? 40 : 180,
      filename: 'Example.Movie.2026.mkv',
    }),
  });
  const result = await resolver.resolve(source);
  assert.equal(result.resolvedUrl, zipdisk);
  assert.equal(result.option, 'drivenext-zipdisk');
  assert.equal(result.speedMbps, 180);
});

test('DriveNext InstantDL v3 wins when live download speeds are tied', async () => {
  const source = 'https://dl1.drivenext.cfd/dl/instant-tie';
  const instant = 'https://instant.example/movie.mkv';
  const zipdisk = 'https://test.god-loki.workers.dev/dl/file-tie';
  const resolver = createDownloadLinkResolver({
    baseDomains: ['gdflix.vip'],
    intermediateDomains: ['hubcloud.ist'],
    requestPage: async () => htmlPage([
      '<div class="card"><h3>InstantDL v3</h3><a href="' + instant + '">Download</a></div>',
      '<div class="card"><h3>ZipDisk</h3><a href="' + zipdisk + '">Download</a></div>',
    ].join('')),
    probeDownload: async url => ({
      ok: true,
      resolvedUrl: url,
      host: new URL(url).hostname,
      redirects: 0,
      speedMbps: 64,
    }),
  });
  const result = await resolver.resolve(source);
  assert.equal(result.resolvedUrl, instant);
  assert.equal(result.option, 'drivenext-instantdl-v3');
});

test('DriveNext AdsGate controls require provider-side interaction and are never submitted or bypassed', async () => {
  const source = 'https://dl1.drivenext.cfd/dl/sample-token';
  const gated = '<button onclick="AdsGate.gateClick(event, this)">Generate Link</button><button>ZipDisk</button>';
  assert.equal(hasGatedDriveNextAction(gated), true);
  let probeCalls = 0;
  const resolver = createDownloadLinkResolver({
    baseDomains: ['gdflix.vip'],
    intermediateDomains: ['hubcloud.ist'],
    requestPage: async () => htmlPage(gated),
    probeDownload: async () => { probeCalls += 1; return { ok: false }; },
  });

  await assert.rejects(
    resolver.resolve(source),
    error => error && error.code === 'PROVIDER_INTERACTION_REQUIRED'
  );
  assert.equal(hasGatedDriveNextAction(gated), true);
  assert.equal(probeCalls, 0);
});

test('DriveNext InstantDL-only pages do not trigger guessed POST endpoints', async () => {
  const source = 'https://dl1.drivenext.cfd/dl/sample-token';
  let probeCalls = 0;
  const resolver = createDownloadLinkResolver({
    baseDomains: ['gdflix.vip'],
    intermediateDomains: ['hubcloud.ist'],
    requestPage: async () => htmlPage(
      '<div class="card"><h3>InstantDL v3</h3><button data-action="instant">Instant DL</button></div>'
    ),
    probeDownload: async () => { probeCalls += 1; return { ok: false }; },
  });

  await assert.rejects(
    resolver.resolve(source),
    error => error && error.code === 'NO_WORKING_DOWNLOAD_LINK'
  );
  assert.equal(probeCalls, 0);
});
