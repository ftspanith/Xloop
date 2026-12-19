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


test('rejects host-only root URLs instead of storing a base domain as a file link', () => {
  const { isBareDomainUrl } = require('../utils/link-normalization');
  assert.equal(isBareDomainUrl('https://gdflix.dev/'), true);
  assert.equal(isBareDomainUrl('https://gdflix.dev/file/AbC?token=x'), false);
});


test('generic CDN and legitimate file-share hosts remain importable parser URL types', () => {
  const { classifyUrl } = require('../utils/parser');
  assert.equal(classifyUrl('https://d123.cloudfront.net/assets/film.mkv?token=a'), 'Direct');
  assert.equal(classifyUrl('https://cdn.example.net/uploads/file?id=ABC'), 'Download');
  assert.equal(classifyUrl('https://gofile.io/d/AbCd1234'), 'Download');
  assert.equal(classifyUrl('https://drive.google.com/uc?id=AbCd1234'), 'Download');
  assert.equal(classifyUrl('https://dtflix.ink/drive/AbCd1234'), 'DTFlix');
  assert.equal(classifyUrl('https://dotflix.wtf/file/AbCd1234'), 'DTFlix');
});


test('GDFlix .io subdomains canonicalize and bare Telegram links are parsed', () => {
  const url = 'https://new11.gdflix.io/file/x7kboyeIj1uR3WE?token=CaseSensitive';
  assert.equal(normalizeDownloadUrl(url),
    'https://gdflix.dev/file/x7kboyeIj1uR3WE?token=CaseSensitive');

  const { parseMessageBlock } = require('../utils/parser');
  const parsed = parseMessageBlock([
    'Example Film (2021)',
    'Example.Film.2021.1080p.WEB-DL.mkv [2.19 GB]',
    'new11.gdflix.io/file/x7kboyeIj1uR3WE'
  ].join('\n'), 1);

  assert.ok(parsed, 'bare GDFlix subdomain URL should be recognized');
  assert.equal(parsed.downloads[0].links[0].host, 'GDFlix');
  // Keep the original rotating domain as the manual fallback used by the #50 resolver.
  assert.equal(parsed.downloads[0].links[0].url, 'https://new11.gdflix.io/file/x7kboyeIj1uR3WE');
  assert.equal(parsed.downloads[0].links[0].isFast, true);
});


test('HubCloud .ist and ItsFriday worker URLs are recognized as importable download providers', () => {
  const { classifyUrl, detectHost, normalizeGdflixUrl, parseMessageBlock } = require('../utils/parser');
  const hub = 'https://hubcloud.ist/drive/Qulfiz41zzz0gq1';
  const hubMov = 'https://hubcloud.mov/drive/iwakigzxbftx2it?token=sample';
  const friday = 'https://itsfriday.apexes.workers.dev/dl/161j0ia';
  assert.equal(classifyUrl(hub), 'HubCloud');
  assert.equal(detectHost(hub), 'HubCloud');
  assert.equal(classifyUrl(hubMov), 'HubCloud');
  assert.equal(detectHost(hubMov), 'HubCloud');
  assert.equal(normalizeGdflixUrl(hubMov), 'https://hubcloud.one/drive/iwakigzxbftx2it?token=sample');
  assert.equal(classifyUrl(friday), 'ItsFriday');
  assert.equal(detectHost(friday), 'ItsFriday');
  assert.equal(normalizeGdflixUrl(friday), friday);
  const parsed = parseMessageBlock([
    'Example Film (2026)',
    'Example.Film.2026.1080p.WEB-DL.TELUGU.mkv [2.40 GB]',
    'ItsFriday: ' + friday,
  ].join('\n'), 1);
  assert.ok(parsed, 'ItsFriday worker links should be parsed from Telegram messages');
  assert.equal(parsed.downloads[0].links[0].host, 'ItsFriday');
  assert.equal(parsed.downloads[0].links[0].url, friday);
  assert.equal(parsed.downloads[0].links[0].isFast, true);
});
