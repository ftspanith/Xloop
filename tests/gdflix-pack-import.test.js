'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractTelegramLinks } = require('../utils/telegram-ingestion');
const {
  isGdflixPackUrl,
  extractEpisodeNumbers,
  collectPackAnchors,
  buildEpisodeEntries,
  expandGdflixPackLink,
} = require('../utils/gdflix-pack-import');
const { buildImportTitleCandidates } = require('../utils/import-title-metadata');

test('accepts the supplied season-pack heading and URL into the Mongo ingestion queue', () => {
  const result = extractTelegramLinks([{
    channel_id: 'xloop-pack-test',
    id: 901,
    text: [
      'UNSTOPPABLE S04 [E01 - 11] - Jani [15.77GB]',
      'https://gdflix.dev/pack/YkDRvPTGJT',
    ].join('\n'),
  }], '1');

  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].url, 'https://gdflix.dev/pack/YkDRvPTGJT');
  assert.equal(result.links[0].title, 'UNSTOPPABLE');
  assert.equal(result.links[0].isSeries, true);
});

test('recognizes only approved GDFlix pack routes', () => {
  assert.equal(isGdflixPackUrl('https://gdflix.dev/pack/YkDRvPTGJT'), true);
  assert.equal(isGdflixPackUrl('https://new5.gdflix.io/pack/abc_123'), true);
  assert.equal(isGdflixPackUrl('https://example.com/pack/abc'), false);
  assert.equal(isGdflixPackUrl('https://gdflix.dev/file/abc'), false);
});

test('extracts season and episode numbers from common pack row labels', () => {
  assert.deepEqual(extractEpisodeNumbers('UNSTOPPABLE.S04E01.1080p.WEB-DL.mkv'), { season: 4, episode: 1 });
  assert.deepEqual(extractEpisodeNumbers('Episode 11 - 1.4 GB'), { season: null, episode: 11 });
  assert.deepEqual(extractEpisodeNumbers('E02 [1.2GB]'), { season: null, episode: 2 });
});

test('extracts only GDFlix individual file URLs from pack HTML and keeps row labels', () => {
  const html = '<html><title>UNSTOPPABLE S04</title><body><table>' +
    '<tr><td>UNSTOPPABLE.S04E01.1080p.WEB-DL.1.4GB.mkv</td><td><a href="/file/episode-01">Download</a></td></tr>' +
    '<tr><td>UNSTOPPABLE.S04E02.1080p.WEB-DL.1.3GB.mkv</td><td><a href="/file/episode-02">Download</a></td></tr>' +
    '<tr><td><a href="https://example.com/file/nope">E03 Download</a></td></tr>' +
    '<tr><td><a href="/pack/nested">Nested Pack</a></td></tr>' +
    '</table></body></html>';
  const records = collectPackAnchors(html, 'https://gdflix.dev/pack/parent');
  assert.equal(records.length, 2);
  assert.match(records[0].descriptor, /S04E01/);
  assert.match(records[1].descriptor, /S04E02/);
});

test('builds episode-specific Mongo import rows using the parent season and title', () => {
  const html = '<table>' +
    '<tr><td>UNSTOPPABLE.S04E01.1080p.WEB-DL.1.4GB.mkv</td><td><a href="/file/episode-01">Download</a></td></tr>' +
    '<tr><td>UNSTOPPABLE.S04E02.1080p.WEB-DL.1.3GB.mkv</td><td><a href="/file/episode-02">Download</a></td></tr>' +
    '</table>';
  const records = collectPackAnchors(html, 'https://gdflix.dev/pack/parent');
  const entries = buildEpisodeEntries(records, {
    url: 'https://gdflix.dev/pack/parent',
    title: 'UNSTOPPABLE',
    rawTitle: 'UNSTOPPABLE S04 [E01 - 11] - Jani [15.77GB]',
    type: 'series',
    contentType: 'series',
    isSeries: true,
    year: 2024,
    messageYear: 2024,
  });
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map(row => [row.season, row.episode]), [[4, 1], [4, 2]]);
  assert.ok(entries.every(row => row.title === 'UNSTOPPABLE'));
  assert.ok(entries.every(row => row.isSeasonPack === true));
  assert.ok(entries.every(row => row.links === undefined));
  assert.equal(entries[0].size, '1.4GB');
});

test('retains explicit language arrays for each expanded pack episode', () => {
  const entries = buildEpisodeEntries([
    { url: 'https://gdflix.dev/file/episode-01', descriptor: 'Show.S01E01.1080p.WEB-DL.Telugu.Hindi.1.2GB.mkv' },
  ], {
    url: 'https://gdflix.dev/pack/parent',
    title: 'Show',
    rawTitle: 'Show S01 Complete',
    type: 'series',
    contentType: 'series',
    isSeries: true,
  });
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].languages, ['Telugu', 'Hindi']);
  assert.equal(entries[0].languageType, 'Dual');
});

test('inherits the parent season when pack rows only show Episode N labels', () => {
  const entries = buildEpisodeEntries([
    { url: 'https://gdflix.dev/file/episode-11', descriptor: 'Episode 11 - 1.4 GB 1080p WEB-DL' },
  ], {
    url: 'https://gdflix.dev/pack/parent',
    title: 'UNSTOPPABLE',
    rawTitle: 'UNSTOPPABLE S04 [E01 - 11] - Jani [15.77GB]',
    type: 'series',
    contentType: 'series',
    isSeries: true,
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].season, 4);
  assert.equal(entries[0].episode, 11);
});

test('expands the supplied Unstoppable S04 pack into all eleven episode-specific import rows', async () => {
  const rows = Array.from({ length: 11 }, (_, index) => {
    const episode = String(index + 1).padStart(2, '0');
    const size = (1.1 + index * 0.01).toFixed(2);
    return '<tr><td>Unstoppable.2023.S04E' + episode +
      '.Tirigochina.Vijayam.1080p.AHA.WEB-DL.H.264.' + size + 'GB.mkv</td>' +
      '<td><a href="/file/episode-' + episode + '">Download</a></td></tr>';
  }).join('');
  const html = '<html><head><title>UNSTOPPABLE S04 [E01 - 11] - Jani [15.77GB]</title></head>' +
    '<body><h1>UNSTOPPABLE S04 [E01 - 11] - Jani [15.77GB]</h1><table>' + rows + '</table></body></html>';

  const expanded = await expandGdflixPackLink({
    url: 'https://gdflix.dev/pack/YkDRvPTGJT',
    title: 'UNSTOPPABLE',
    rawTitle: 'UNSTOPPABLE S04 [E01 - 11] - Jani [15.77GB]',
    type: 'series',
    contentType: 'series',
    isSeries: true,
    isSeasonPack: true,
  }, {
    requestPage: async () => ({ status: 200, data: html, headers: { 'content-type': 'text/html' } }),
  });

  assert.equal(expanded.error, '');
  assert.equal(expanded.title, 'Unstoppable');
  assert.equal(expanded.season, 4);
  assert.equal(expanded.links.length, 11);
  assert.deepEqual(expanded.links.map(item => item.episode), [1,2,3,4,5,6,7,8,9,10,11]);
  assert.ok(expanded.links.every(item => item.season === 4));
  assert.ok(expanded.links.every(item => item.title === 'Unstoppable'));
  assert.ok(expanded.links.every(item => /^https:\/\/gdflix\.dev\/file\//.test(item.url)));
  assert.ok(expanded.links.every(item => !/\/pack\//.test(item.url)));

  const candidates = buildImportTitleCandidates({
    title: 'Unstoppable',
    rawTitle: 'UNSTOPPABLE S04 [E01 - 11] - Jani',
    packTitle: 'Unstoppable',
    isSeries: true,
    messageYear: 2023,
    downloads: [expanded.links[0]],
  });
  assert.deepEqual(candidates, ['Unstoppable with NBK', 'Unstoppable']);
});
