'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const watchHtml = fs.readFileSync(path.join(root, 'public/watch.html'), 'utf8');
const watchJs = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
const playerJs = fs.readFileSync(path.join(root, 'public/js/xloop-player.js'), 'utf8');

test('watch page loads XloopPlayer before the stream picker integration', () => {
  const playerScript = watchHtml.indexOf('/js/xloop-player.js?');
  const watchScript = watchHtml.indexOf('/js/watch.js?');
  assert.ok(playerScript >= 0 && watchScript > playerScript);
  assert.match(watchHtml, /xloop-mkv-track-diagnostics-20261227-1/);
  assert.match(watchJs, /window\.XloopPlayer\.open/);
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
  assert.match(watchHtml, /xloop-stream-file-hints-20261228-1/);
});
