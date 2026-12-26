'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  inferType,
  normalizeSources,
  normalizeResolvedSources,
  isCompatibleFailover,
  formatTime
} = require('../public/js/xloop-player');

test('infers supported media types from file extensions', () => {
  assert.equal(inferType('https://cdn.example/video.mp4?token=x'), 'mp4');
  assert.equal(inferType('https://cdn.example/list.m3u8'), 'hls');
  assert.equal(inferType('https://cdn.example/manifest.mpd'), 'dash');
  assert.equal(inferType('https://cdn.example/video.webm'), 'webm');
  assert.equal(inferType('https://cdn.example/video.mkv?token=x'), 'mkv');
  assert.equal(inferType('https://cdn.example/audio.mka'), 'mkv');
  assert.equal(inferType('https://cdn.example/video.bin', 'mkv'), 'mkv');
  assert.equal(inferType('https://cdn.example/unknown.bin'), '');
});

test('normalizes only valid HTTPS media sources and safe subtitle URLs', () => {
  const result = normalizeSources([
    { url: 'https://cdn.example/movie.mp4', label: '1080p', continuityId: 'movie-a' },
    { url: 'http://untrusted.example/movie.mp4' },
    { url: 'javascript:alert(1)', type: 'mp4' },
    { url: 'https://user:pass@cdn.example/movie.mp4', type: 'mp4' },
    { url: 'https://cdn.example/movie.mp4', subtitles: [
      { url: 'https://cdn.example/subs/en.vtt', language: 'en', label: 'English' },
      { url: 'http://untrusted.example/subs.vtt', language: 'en' }
    ] }
  ], 'https://xloop.example/watch.html');

  assert.equal(result.length, 2);
  assert.equal(result[0].type, 'mp4');
  assert.equal(result[1].subtitles.length, 1);
});

test('automatic failover requires an explicit continuity ID and matching duration', () => {
  const first = { type: 'hls', continuityId: 'content-v1', durationSeconds: 7200 };
  assert.equal(isCompatibleFailover(first, { type: 'hls', continuityId: 'content-v1', durationSeconds: 7200.8 }), true);
  assert.equal(isCompatibleFailover(first, { type: 'hls', continuityId: 'content-v1', durationSeconds: 7204 }), false);
  assert.equal(isCompatibleFailover(first, { type: 'hls', continuityId: 'other-content', durationSeconds: 7200 }), false);
  assert.equal(isCompatibleFailover(first, { type: 'hls', durationSeconds: 7200 }), false);
  assert.equal(isCompatibleFailover(first, { type: 'mp4', continuityId: 'content-v1', durationSeconds: 7200 }), false);
});

test('resolver output opens only verified range-enabled MP4 and WebM mirrors', () => {
  const primary = {
    verified: true,
    resolvedUrl: 'https://edge-a.example/movie.mp4',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.2026.1080p.mp4',
    contentLength: 1200000,
    contentType: 'video/mp4',
    optionLabel: 'Instant DL'
  };
  const payload = {
    ...primary,
    mirrors: [{
      verified: true,
      resolvedUrl: 'https://edge-b.example/movie.mp4',
      statusCode: 206,
      rangeSupported: true,
      filename: 'Movie.2026.1080p.mp4',
      contentLength: 1200000,
      contentType: 'video/mp4',
      optionLabel: 'Fast DL'
    }]
  };

  const sources = normalizeResolvedSources(payload, 'https://gdflix.example/file/abc');
  assert.equal(sources.length, 2);
  assert.equal(sources[0].type, 'mp4');
  assert.equal(sources[0].label, 'Instant DL');
  assert.equal(sources[1].label, 'Fast DL');
  assert.ok(sources[0].continuityId);
  assert.equal(sources[0].continuityId, sources[1].continuityId);
  assert.equal(isCompatibleFailover(sources[0], sources[1]), true);
});

test('resolver output accepts range-verified MKV while rejecting non-range or unverified files', () => {
  const mkv = normalizeResolvedSources({
    verified: true,
    resolvedUrl: 'https://edge.example/movie.mkv?token=abc',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.2026.mkv',
    contentLength: 9000000,
    contentType: 'video/x-matroska'
  }, 'https://gdflix.example/file/mkv');
  const octetStreamMkv = normalizeResolvedSources({
    verified: true,
    resolvedUrl: 'https://edge.example/download?id=movie',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.2026.mkv',
    contentLength: 9000000,
    contentType: 'application/octet-stream'
  }, 'https://gdflix.example/file/mkv-octet');
  const nonRange = normalizeResolvedSources({
    verified: true,
    resolvedUrl: 'https://edge.example/movie.mkv',
    statusCode: 200,
    rangeSupported: false,
    filename: 'Movie.2026.mkv',
    contentLength: 9000000,
    contentType: 'video/x-matroska'
  }, 'https://gdflix.example/file/mp4');
  const unverified = normalizeResolvedSources({
    verified: false,
    resolvedUrl: 'https://edge.example/movie.mkv',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.2026.mkv',
    contentLength: 9000000,
    contentType: 'video/x-matroska'
  }, 'https://gdflix.example/file/unverified');
  assert.equal(mkv.length, 1);
  assert.equal(mkv[0].type, 'mkv');
  assert.equal(octetStreamMkv.length, 1);
  assert.equal(octetStreamMkv[0].type, 'mkv');
  assert.deepEqual(nonRange, []);
  assert.deepEqual(unverified, []);
});

test('MKV backup sources resume only when the verified file identity matches', () => {
  const primary = { type: 'mkv', continuityId: 'same-file', durationSeconds: 7200 };
  assert.equal(isCompatibleFailover(primary, { type: 'mkv', continuityId: 'same-file', durationSeconds: 7200.6 }), true);
  assert.equal(isCompatibleFailover(primary, { type: 'mkv', continuityId: 'different-file', durationSeconds: 7200 }), false);
  assert.equal(isCompatibleFailover(primary, { type: 'mp4', continuityId: 'same-file', durationSeconds: 7200 }), false);
});

test('resolver media output rejects insecure URLs and recognizes WebM plus Matroska MIME aliases', () => {
  const insecure = normalizeResolvedSources({
    verified: true,
    resolvedUrl: 'http://edge.example/movie.mp4',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.mp4',
    contentLength: 1000,
    contentType: 'video/mp4'
  }, 'https://gdflix.example/file/abc');
  const webm = normalizeResolvedSources({
    verified: true,
    resolvedUrl: 'https://edge.example/movie.webm',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.webm',
    contentLength: 1000,
    contentType: 'video/webm'
  }, 'https://gdflix.example/file/webm');
  const matroskaVideo = normalizeResolvedSources({
    verified: true,
    resolvedUrl: 'https://edge.example/video?id=1',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.mkv',
    contentLength: 2000,
    contentType: 'video/matroska'
  }, 'https://gdflix.example/file/mkv');
  const matroskaAudio = normalizeResolvedSources({
    verified: true,
    resolvedUrl: 'https://edge.example/audio?id=1',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Audio.mka',
    contentLength: 2000,
    contentType: 'audio/x-matroska'
  }, 'https://gdflix.example/file/mka');
  assert.deepEqual(insecure, []);
  assert.equal(webm.length, 1);
  assert.equal(webm[0].type, 'webm');
  assert.equal(matroskaVideo.length, 1);
  assert.equal(matroskaVideo[0].type, 'mkv');
  assert.equal(matroskaAudio.length, 1);
  assert.equal(matroskaAudio[0].type, 'mkv');
});

test('formats time consistently for short and long media', () => {
  assert.equal(formatTime(65), '1:05');
  assert.equal(formatTime(3661), '1:01:01');
  assert.equal(formatTime(NaN), '0:00');
});
