'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inferPlaybackType, normalizePlaybackSources } = require('../utils/playbackSources');

test('infers HLS, DASH, WebM, MKV/MKA and MP4 types from HTTPS media URLs', () => {
  assert.equal(inferPlaybackType('https://cdn.example/master.m3u8'), 'hls');
  assert.equal(inferPlaybackType('https://cdn.example/manifest.mpd'), 'dash');
  assert.equal(inferPlaybackType('https://cdn.example/movie.webm'), 'webm');
  assert.equal(inferPlaybackType('https://cdn.example/movie.mkv?token=abc'), 'mkv');
  assert.equal(inferPlaybackType('https://cdn.example/audio.mka'), 'mkv');
  assert.equal(inferPlaybackType('https://cdn.example/movie.mp4?token=ok'), 'mp4');
  assert.equal(inferPlaybackType('https://cdn.example/watch/page'), '');
});

test('normalizes direct source data and preserves explicit stream metadata', () => {
  const [source] = normalizePlaybackSources([{
    url: 'https://cdn.example/manifest.m3u8?token=abc',
    label: 'Primary HLS',
    quality: '1080p',
    language: 'Telugu',
    continuityId: 'movie-cut-1',
    durationSeconds: '7200',
    subtitles: [{ url: 'https://cdn.example/subs/en.vtt', language: 'en', label: 'English', default: true }]
  }]);
  assert.equal(source.type, 'hls');
  assert.equal(source.label, 'Primary HLS');
  assert.equal(source.continuityId, 'movie-cut-1');
  assert.equal(source.durationSeconds, 7200);
  assert.deepEqual(source.subtitles[0], {
    label: 'English', language: 'en', url: 'https://cdn.example/subs/en.vtt', default: true
  });
});

test('normalizes explicit MKV and Matroska playback source types', () => {
  const items = normalizePlaybackSources([
    { url: 'https://cdn.example/original.mkv', label: 'Original MKV' },
    { url: 'https://cdn.example/opaque?file=1', type: 'matroska', label: 'Matroska' }
  ]);
  assert.deepEqual(items.map(item => item.type), ['mkv', 'mkv']);
  assert.equal(items[0].label, 'Original MKV');
});

test('accepts explicit media type when a CDN hides the file extension', () => {
  const [source] = normalizePlaybackSources([{ url: 'https://cdn.example/play?id=123', type: 'dash' }]);
  assert.equal(source.type, 'dash');
});

test('omits empty rows and aliases m3u8/mpd to HLS/DASH', () => {
  const result = normalizePlaybackSources([
    { url: '' },
    { url: 'https://cdn.example/list.m3u8', type: 'm3u8' },
    { url: 'https://cdn.example/manifest.mpd', type: 'mpd' }
  ]);
  assert.deepEqual(result.map(source => source.type), ['hls', 'dash']);
});

test('rejects insecure, credential-bearing and unsupported media URLs', () => {
  assert.throws(() => normalizePlaybackSources([{ url: 'http://cdn.example/video.mp4' }]), /HTTPS/);
  assert.throws(() => normalizePlaybackSources([{ url: 'https://user:pass@cdn.example/video.mp4' }]), /HTTPS/);
  assert.throws(() => normalizePlaybackSources([{ url: 'https://cdn.example/watch/page' }]), /type MP4/);
  assert.throws(() => normalizePlaybackSources([{ url: 'https://cdn.example/video.mp4', type: 'unknown' }]), /type MP4/);
});

test('limits source count and validates duration and subtitle URLs', () => {
  assert.throws(() => normalizePlaybackSources(Array.from({ length: 13 }, (_, i) => ({
    url: 'https://cdn.example/' + i + '.mp4'
  }))), /maximum of 12/);
  assert.throws(() => normalizePlaybackSources([{
    url: 'https://cdn.example/video.mp4', durationSeconds: -1
  }]), /positive number/);
  assert.throws(() => normalizePlaybackSources([{
    url: 'https://cdn.example/video.mp4',
    subtitles: [{ url: 'http://cdn.example/subs.vtt' }]
  }]), /Subtitle URLs must be/);
});
