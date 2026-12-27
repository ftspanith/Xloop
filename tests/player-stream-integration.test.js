'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const watchHtml = fs.readFileSync(path.join(root, 'public/watch.html'), 'utf8');
const watchJs = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
const playerJs = fs.readFileSync(path.join(root, 'public/js/xloop-player.js'), 'utf8');
const watchCss = fs.readFileSync(path.join(root, 'public/css/watch.css'), 'utf8');

test('watch page loads XloopPlayer before the stream picker integration', () => {
  const playerScript = watchHtml.indexOf('/js/xloop-player.js?');
  const watchScript = watchHtml.indexOf('/js/watch.js?');
  assert.ok(playerScript >= 0 && watchScript > playerScript);
  assert.match(watchHtml, /xloop-fastest-mirrors-controls-20261228-1/);
  assert.match(watchJs, /window\.XloopPlayer\.open/);
});

test('stream picker marks resolver requests as stream-purpose so archives are not offered to the player', () => {
  assert.ok(watchJs.includes('body: JSON.stringify({ url: link.url, purpose: "stream" })'));
  assert.match(watchHtml, /xloop-stream-purpose-mgt-archive-20261228-1/);
});

test('stream picker resolves provider links through the verified downloads API', () => {
  assert.match(watchJs, /fetch\('\/api\/downloads\/resolve'/);
  assert.match(watchJs, /window\.XloopPlayer\.normalizeResolvedSources/);
  assert.match(watchJs, /window\.XloopPlayer\.open/);
  assert.match(playerJs, /entry\.rangeSupported === true \|\| statusCode === 206/);
});

test('MKV playback uses the experimental Shaka build and Matroska MIME path', () => {
  assert.match(playerJs, /shaka-player@5\.4\.0\/dist\/shaka-player\.experimental\.js/);
  assert.match(playerJs, /video\/x-matroska/);
  assert.match(playerJs, /getAudioTracks/);
  assert.match(playerJs, /getTextTracks/);
  assert.match(playerJs, /getChaptersAsync/);
});

test('large-file playback keeps bounded buffers and retries stalled streams', () => {
  assert.match(playerJs, /bufferingGoal: 45/);
  assert.match(playerJs, /rebufferingGoal: 8/);
  assert.match(playerJs, /bufferBehind: 30/);
  assert.match(playerJs, /startRecoveryWatchdog/);
  assert.match(playerJs, /recoverStalledStream/);
  assert.match(playerJs, /findBackup/);
});

test('MKV errors explain codec, index, byte-range and subtitle compatibility limits', () => {
  assert.match(playerJs, /Cues, byte-range access or CORS/);
  assert.match(playerJs, /DTS, DTS-HD and TrueHD/);
  assert.match(playerJs, /PGS or VobSub/);
  assert.match(playerJs, /SRT or ASS/);
});


test('stream picker passes the scraper filename when a resolved provider URL is opaque', () => {
  assert.match(watchJs, /normalizeResolvedSources\(payload, link\.url, item\.filename\)/);
  assert.match(playerJs, /function normalizeResolvedSources\(payload, originalUrl, filenameHint\)/);
  assert.match(watchHtml, /xloop-stream-purpose-mgt-archive-20261228-1/);
});


test('resolved sources expose speed labels and only compatible same-file range mirrors become failover candidates', () => {
  const player = require('../public/js/xloop-player');
  const payload = {
    verified: true,
    resolvedUrl: 'https://cdn-a.example/movie-token',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.2026.1080p.mkv',
    contentLength: 1024,
    contentType: 'application/octet-stream',
    etag: 'file-etag-1',
    speedMbps: 80,
    mirrors: [
      { resolvedUrl: 'https://cdn-b.example/movie-token', verified: true, statusCode: 206, rangeSupported: true, filename: 'Movie.2026.1080p.mkv', contentLength: 1024, contentType: 'application/octet-stream', etag: 'file-etag-1', speedMbps: 60 },
      { resolvedUrl: 'https://cdn-c.example/different-file', verified: true, statusCode: 206, rangeSupported: true, filename: 'Other.Movie.mkv', contentLength: 1024, contentType: 'application/octet-stream', etag: 'other-etag', speedMbps: 90 },
      { resolvedUrl: 'https://cdn-d.example/no-range', verified: true, statusCode: 200, rangeSupported: false, filename: 'Movie.2026.1080p.mkv', contentLength: 1024, contentType: 'application/octet-stream', etag: 'file-etag-1', speedMbps: 100 }
    ]
  };
  const sources = player.normalizeResolvedSources(payload, 'https://gdflix.dev/file/opaque', 'Movie.2026.1080p.mkv');
  assert.equal(sources.length, 2);
  assert.equal(sources[0].speedMbps, 80);
  assert.equal(sources[1].speedMbps, 60);
  assert.equal(player.isCompatibleFailover(sources[0], sources[1]), true);
});

test('opaque primary stream type uses only the scraper filename hint and does not copy it onto other mirrors', () => {
  const player = require('../public/js/xloop-player');
  const payload = {
    verified: true,
    resolvedUrl: 'https://cdn-a.example/opaque-primary',
    statusCode: 206,
    rangeSupported: true,
    contentLength: 2048,
    contentType: 'application/octet-stream',
    mirrors: [{ resolvedUrl: 'https://cdn-b.example/opaque-backup', verified: true, statusCode: 206, rangeSupported: true, contentLength: 2048, contentType: 'application/octet-stream' }]
  };
  const sources = player.normalizeResolvedSources(payload, 'https://gdflix.dev/file/id', 'Episode.S01E01.mkv');
  assert.equal(sources.length, 1);
  assert.equal(sources[0].type, 'mkv');
});

test('player controls auto-hide, retain fullscreen close control and fail over before retrying a stalled source', () => {
  assert.match(playerJs, /controls-hidden/);
  assert.match(playerJs, /xlp-close-inside/);
  assert.match(playerJs, /requestFullscreen/);
  assert.match(playerJs, />= 8000/);
  assert.match(playerJs, /Switching to the fastest verified backup/);
  assert.match(watchHtml, /xloop-fastest-mirrors-controls-20261228-1/);
});


test('stream picker shows resolver failure codes and safe probe diagnostics instead of a generic failed-source message', () => {
  assert.match(watchJs, /error\.detail/);
  assert.match(watchJs, /error\.probeReason/);
  assert.match(watchJs, /Code: /);
  assert.match(watchJs, /visibleFailure/);
  assert.equal(watchJs.includes('This source failed. Select another provider or file and retry.'), false);
});

test('mobile stream picker is a bounded modal with a scrollable list and sticky action footer', () => {
  assert.match(watchCss, /\.wp-stream-picker:not\(\[hidden\]\)/);
  assert.match(watchCss, /max-height: min\(82dvh, 860px\)/);
  assert.match(watchCss, /\.wp-stream-file-list/);
  assert.match(watchCss, /overflow: auto/);
  assert.match(watchCss, /\.wp-stream-dialog-footer/);
  assert.match(watchCss, /flex: 0 0 auto/);
  assert.match(watchCss, /@media \(max-width: 640px\)/);
  assert.match(watchHtml, /xloop-stream-picker-compact-20261228-1/);
  assert.match(watchHtml, /xloop-stream-purpose-mgt-archive-20261228-1/);
});
