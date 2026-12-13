'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDownloadUrl, comparableUrl, isJunkDownloadUrl } = require('../utils/link-normalization');

test('provider canonicalization preserves full path, case-sensitive ID and query tokens', () => {
  assert.equal(normalizeDownloadUrl('https://sub.gdflix.to/file/AbC123?token=CaseSensitive&x=1#part'),
    'https://gdflix.dev/file/AbC123?token=CaseSensitive&x=1#part');
});

test('provider upload paths and CDN file URLs are not rejected by generic path names', () => {
  const url = 'https://filepress.in/uploads/abc123?token=XYZ';
  assert.equal(isJunkDownloadUrl(url), false);
  assert.equal(normalizeDownloadUrl(url), url);
  assert.equal(isJunkDownloadUrl('https://cdn.example.com/video/film.mkv?token=x'), false);
});

test('only unambiguous image assets and stream manifests are filtered', () => {
  assert.equal(isJunkDownloadUrl('https://example.com/posters/film.jpg'), true);
  assert.equal(isJunkDownloadUrl('https://example.com/stream/master.m3u8'), true);
  assert.equal(isJunkDownloadUrl('https://example.com/files/part-001.ts?token=x'), false);
});

test('URL identity does not collapse distinct paths or query tokens', () => {
  assert.notEqual(comparableUrl('https://files.example/download/A?token=one'), comparableUrl('https://files.example/download/B?token=one'));
  assert.notEqual(comparableUrl('https://files.example/download/A?token=one'), comparableUrl('https://files.example/download/A?token=two'));
});
