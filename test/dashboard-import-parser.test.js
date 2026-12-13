'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../public/admin/dashboard.html'), 'utf8');
const start = html.indexOf('  // ── Client-side URL classifier');
const end = html.indexOf('  // ── Per-account Source Selector', start);
assert.ok(start >= 0 && end > start, 'expected the dashboard import parser block');

const parserSource = html.slice(start, end);
const sandbox = {
  URL,
  Set,
  Map,
  String,
  Number,
  Array,
  Object,
  _classifyUrl(url) {
    if (/t\.me/i.test(url)) return 'Ignore';
    if (/bit\.ly/i.test(url)) return 'Shortlink';
    if (/gdflix/i.test(url)) return 'GDFlix';
    if (/hubcloud/i.test(url)) return 'HubCloud';
    if (/dtflix\.ink|dotflix\.wtf/i.test(url)) return 'DTFlix';
    if (/drive\.google\.com|gofile\.io/i.test(url)) return 'Download';
    if (/cdn\.example\/(?:uploads|assets)\//i.test(url)) return 'Download';
    return 'Direct';
  },
  _isJunkUrl() { return false; },
  _extractYear(value) {
    const match = String(value || '').match(/\b(19\d{2}|20\d{2})\b/);
    return match ? Number(match[1]) : null;
  },
  _extractSeasonEpisode(value) {
    const match = String(value || '').match(/\bS(\d{1,2})E(\d{1,3})\b/i);
    return match ? { season: Number(match[1]), episode: Number(match[2]) } : { season: null, episode: null };
  },
  _extractSize(value) {
    const match = String(value || '').match(/\d+(?:\.\d+)?\s*(?:GB|MB)/i);
    return match ? match[0].replace(/\s+/g, '') : '';
  },
  _normalizeQuality(value) {
    const text = String(value || '');
    if (/2160p|4k|uhd/i.test(text)) return '4K';
    if (/1080p/i.test(text)) return '1080p';
    if (/720p/i.test(text)) return '720p';
    return 'HD';
  },
  _detectLanguage(value) {
    const text = String(value || '');
    return /telugu/i.test(text) ? 'Telugu' : /multi/i.test(text) ? 'Multi' : '';
  },
  _detectContentType(value) {
    return /S\d{1,2}E\d{1,3}|season\s*\d/i.test(String(value || '')) ? 'series' : 'movie';
  },
};
vm.runInNewContext(parserSource + '\nthis.parseImportMessages = _parseMessages;', sandbox);
const parseImportMessages = sandbox.parseImportMessages;

test('manual import prefers scraper metadata and imports only links marked download', () => {
  const result = parseImportMessages([{
    id: 41,
    channel_id: '-1001234567890',
    channel_name: 'Dune Prophecy Updates',
    classification: { is_download: true },
    links: [
      { url: 'https://gdflix.dev/file/good', purpose: 'download' },
      { url: 'https://unknown.example/promo', purpose: 'review' },
    ],
    content_metadata: {
      title: 'Dune Prophecy',
      year: 2024,
      content_type: 'series',
      is_series: true,
      is_season_pack: true,
      season_start: 1,
      season_end: 1,
      downloads: [{
        quality: '2160p',
        filename: 'Dune.Prophecy.S01.2160p.WEB-DL.mkv',
        links: [{ url: 'https://gdflix.dev/file/good' }],
      }],
    },
  }], '2');

  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].title, 'Dune Prophecy');
  assert.equal(result.links[0].year, 2024);
  assert.equal(result.links[0].contentType, 'series');
  assert.equal(result.links[0].isSeasonPack, true);
  assert.equal(result.links[0].seasonStart, 1);
  assert.equal(result.links[0].filename, 'Dune.Prophecy.S01.2160p.WEB-DL.mkv');
  assert.equal(result.links[0].sourceAccount, '2');
  assert.equal(result.links[0].contactName, 'Dune Prophecy Updates');
  assert.equal(result.links[0].contactId, '-1001234567890');
  assert.equal(result.links[0].size, '', 'missing file size must not cause the valid link to be discarded');
});

test('promotion-only and review-only scraper messages are not imported', () => {
  const result = parseImportMessages([
    {
      id: 42,
      classification: { is_download: false, is_promotion: true },
      links: [{ url: 'https://gdflix.dev/file/not-a-download', purpose: 'promotion' }],
      text: 'Join our Telegram channel',
    },
    {
      id: 43,
      classification: { is_download: true },
      links: [{ url: 'https://unknown.example/review', purpose: 'review' }],
      content_metadata: { downloads: [] },
      text: 'Example Film 1080p',
    },
  ], '1');

  assert.equal(result.links.length, 0);
  assert.equal(result.skipped, 2);
});

test('legacy export skips a release header and derives the series title from the filename', () => {
  const result = parseImportMessages([{
    id: 44,
    text: [
      '🌟2160p.JIO.WEB-DL.Multi.x264',
      'Dune.Prophecy.S01E01.The.Hidden.Hand.2160p.JIO.WEB-DL.mkv [5.91 GB]',
      'https://gdflix.dev/file/episode-1',
    ].join('\n'),
  }], '1');

  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].title, 'Dune Prophecy');
  assert.equal(result.links[0].isSeries, true);
  assert.equal(result.links[0].season, 1);
  assert.equal(result.links[0].episode, 1);
  assert.equal(result.links[0].filename.startsWith('Dune.Prophecy.S01E01'), true);
});

test('manual import keeps valid Drive, DTFlix, GoFile and file URLs under generic asset paths', () => {
  const result = parseImportMessages([{
    id: 45,
    text: [
      'Example Film 2024 1080p WEB-DL',
      'Example.Film.2024.1080p.WEB-DL.mkv',
      'https://drive.google.com/file/d/drive-id/view',
      'https://dtflix.ink/file/dtflix-id',
      'https://gofile.io/d/gofile-id',
      'https://cdn.example/uploads/Example.Film.2024.1080p.WEB-DL.mkv?token=abc',
      'https://cdn.example/assets/Example.Film.2024.1080p.WEB-DL.mp4',
      'https://xloop-download.workers.dev/api/download?id=opaque-token',
    ].join('\n'),
  }], '1');

  assert.equal(result.links.length, 6, JSON.stringify(result.links.map(({ url, host }) => ({ url, host })), null, 2));
  assert.equal(
    Array.from(result.links, link => link.host).sort().join(','),
    ['DTFlix', 'Direct', 'Direct', 'Direct', 'Direct', 'Download'].sort().join(',')
  );
});

test('dashboard URL normalization preserves signed tokens and canonicalizes provider aliases', () => {
  const urlA = 'https://gdflix.to/file/AbC?token=Secret#fragment';
  const urlB = 'https://gdflix.dev/file/AbC?token=Secret#fragment';
  const result = parseImportMessages([{
    id: 46,
    classification: { is_download: true },
    links: [
      { url: urlA, purpose: 'download' },
      { url: urlB, purpose: 'download' },
    ],
    content_metadata: {
      title: 'Example Film',
      year: 2024,
      content_type: 'movie',
      downloads: [{ links: [{ url: urlA }, { url: urlB }] }],
    },
  }], '1');

  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].url, urlB);
});

test('dashboard renders per-contact copy controls for clean links', () => {
  assert.match(html, /dashRenderContactPreview/);
  assert.match(html, /dashCopyContactGroup/);
  assert.match(html, /Copy All\\s*\\(/);
  assert.match(html, /dashContactPreview1/);
  assert.match(html, /dashContactPreview2/);
});
