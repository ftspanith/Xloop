'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const watchHtml = fs.readFileSync(path.join(root, 'public/watch.html'), 'utf8');
const watchJs = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
const playerJs = fs.readFileSync(path.join(root, 'public/js/xloop-player.js'), 'utf8');
const playerApi = require('../public/js/xloop-player');

test('watch page loads XloopPlayer before the stream picker integration', () => {
  const playerScript = watchHtml.indexOf('/js/xloop-player.js?');
  const watchScript = watchHtml.indexOf('/js/watch.js?');
  assert.ok(playerScript >= 0 && watchScript > playerScript);
  assert.match(watchHtml, /xloop-mkv-track-diagnostics-20261227-1/);
  assert.match(watchJs, /window\.XloopPlayer\.open/);
});

test('stream picker races up to three provider pages and merges their verified mirrors', () => {
  assert.match(watchJs, /fetch\("\/api\/downloads\/resolve"/);
  assert.match(watchJs, /MAX_STREAM_PROVIDER_PROBES = 3/);
  assert.match(watchJs, /Promise\.allSettled/);
  assert.match(watchJs, /normalizeResolvedSourceResults/);
  assert.match(watchJs, /window\.XloopPlayer\.open/);
  assert.match(playerJs, /entry\.rangeSupported === true \|\| statusCode === 206/);
  assert.match(playerJs, /function normalizeResolvedSourceResults/);
});

test('the fastest same-file mirror group is primary and only matching mirrors can fail over', () => {
  const file = 'Movie.2026.1080p.WEB-DL.mkv';
  const makeSource = (host, speedMbps, size = 2048) => ({
    verified: true,
    resolvedUrl: 'https://' + host + '/file/movie.mkv',
    filename: file,
    contentLength: size,
    contentType: 'application/x-matroska',
    statusCode: 206,
    rangeSupported: true,
    speedMbps
  });
  const payloads = [
    {
      ...makeSource('provider-slow.example', 80),
      mirrors: [
        makeSource('mirror-fast.example', 180),
        makeSource('wrong-variant.example', 260, 4096)
      ]
    },
    makeSource('provider-mid.example', 150)
  ];
  const sources = playerApi.normalizeResolvedSourceResults(
    payloads,
    'https://provider-slow.example/page',
    file
  );
  assert.equal(sources[0].url, 'https://mirror-fast.example/file/movie.mkv');
  assert.equal(sources[0].speedMbps, 180);
  assert.equal(sources.filter(source => source.continuityId === sources[0].continuityId).length, 3);
  const sameFileBackup = sources.find(source => source.url.includes('provider-mid.example'));
  const wrongVariant = sources.find(source => source.url.includes('wrong-variant.example'));
  assert.equal(playerApi.isCompatibleFailover(sources[0], sameFileBackup), true);
  assert.equal(playerApi.isCompatibleFailover(sources[0], wrongVariant), false);
});

test('compact player modal keeps a 16:9 dialog and exposes the active mirror status', () => {
  const css = fs.readFileSync(path.join(root, 'public/css/xloop-player.css'), 'utf8');
  assert.match(css, /#watchPlayerModal \.wp-player-wrap[\\s\\S]*aspect-ratio: 16 \/ 9/);
  assert.match(css, /\.xlp-mirror-pill/);
  assert.match(css, /@keyframes xlp-modal-in/);
  assert.match(playerJs, /preconnectBackupSources/);
  assert.match(playerJs, /scheduleWaitingRecovery/);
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
  assert.match(watchHtml, /xloop-auto-fastest-mirrors-20261228-1/);
});
