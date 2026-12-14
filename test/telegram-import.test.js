'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveTelegramImportData } = require('../utils/telegram-import');

test('uses canonical metadata and media filename when visible text is missing', () => {
  const message = {
    id: 77, text: '',
    media: { file_name: 'Dune.Prophecy.S01E01.2160p.WEB-DL.mkv' },
    content_metadata: {
      title: 'Dune Prophecy', year: 2024, content_type: 'series', is_series: true,
      is_season_pack: false, season: 1, episode: 1,
      downloads: [{ quality: '2160p', filename: 'Dune.Prophecy.S01E01.2160p.WEB-DL.mkv',
        size: '4.2 GB', links: [{ url: 'https://unknown.example/uploads/file?id=ABC' }] }],
    },
    links: [{ url: 'https://unknown.example/uploads/file?id=ABC', purpose: 'review' }],
  };
  const { rawText, parsed, parserConfirmedUrls } = resolveTelegramImportData(message, () => null);
  assert.match(rawText, /Dune.Prophecy.S01E01/);
  assert.equal(parsed.title, 'Dune Prophecy');
  assert.equal(parsed.isSeries, true);
  assert.equal(parsed.downloads.length, 1);
  assert.equal(parsed.downloads[0].links[0].url, 'https://unknown.example/uploads/file?id=ABC');
  assert.equal(parserConfirmedUrls.has('https://unknown.example/uploads/file?id=ABC'), true);
});
