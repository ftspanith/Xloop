'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const axios = require('axios');
const { cleanTitleForApi, parseMessageBlock, isJunkTitle } = require('../utils/parser');
const { extractTelegramLinks } = require('../utils/telegram-ingestion');
const { searchTMDB } = require('../utils/tmdbSearch');

test('cleanTitleForApi preserves Matrix Reloaded while stripping stray edition suffixes & platforms', () => {
  assert.equal(cleanTitleForApi('The Matrix Reloaded (2003)', 2003), 'The Matrix Reloaded');
  assert.equal(cleanTitleForApi('Pushpa 2 The Rule Amazon Prime 1080p WEB-DL', 2024), 'Pushpa 2 The Rule');
  assert.equal(cleanTitleForApi('Movie Name : Devara Part 1 (2024)', 2024), 'Devara Part 1');
});

test('parseMessageBlock ignores Amazon Prime / Links headings and recovers title from filename or 2-char titles', () => {
  const withPlatformHeading = [
    'Amazon Prime Video',
    'Links :-',
    'Amaran.2024.1080p.AMZN.WEB-DL.DDP5.1.H.265.mkv [2.4 GB]',
    'https://gdflix.dev/file/amaran1080',
  ].join('\n');
  const parsed1 = parseMessageBlock(withPlatformHeading, 901, '2026-11-28T00:00:00.000Z');
  assert.ok(parsed1, 'valid release with junk heading should not be skipped');
  assert.equal(parsed1.title, 'Amaran');
  assert.equal(parsed1.year, 2024);

  const twoCharTitle = [
    '96 (2018)',
    '1080p Tamil WEB-DL 2.1 GB',
    'https://tmbcloud.dev/file/nine6',
  ].join('\n');
  const parsed2 = parseMessageBlock(twoCharTitle, 902, '2026-11-28T00:00:00.000Z');
  assert.ok(parsed2, 'valid 2-character movie titles like 96 should be kept');
  assert.equal(parsed2.title, '96');
  assert.equal(parsed2.downloads[0].links[0].host, 'TMBCloud');
  assert.equal(parsed2.downloads[0].links[0].isFast, true);

  assert.equal(isJunkTitle('Amazon Prime'), true);
  assert.equal(isJunkTitle('Links'), true);
});

test('extractTelegramLinks handles Telegram Desktop text_link arrays + inline_keyboard buttons cleanly', () => {
  const messages = [{
    id: 555,
    channel_id: 2121685058,
    sourceAccount: '2',
    date: '2026-11-28T01:00:00.000Z',
    text: [
      'Lucky Baskhar (2024)\n',
      'Lucky.Baskhar.2024.1080p.NF.WEB-DL.Telugu.DDP5.1.HEVC.mkv [2.8 GB]\n',
      { type: 'text_link', text: 'GDFlix', href: 'https://gdflix.io/file/lucky1080' },
    ],
    reply_markup: {
      inline_keyboard: [[{ text: 'Mirror', url: 'https://hubcloud.foo/drive/lucky1080' }]],
    },
  }];

  const out = extractTelegramLinks(messages, '2');
  assert.equal(out.links.length, 2);
  assert.equal(out.links[0].title, 'Lucky Baskhar');
  assert.equal(out.links[0].sourceAccount, '2');
  assert.deepEqual(out.links.map(l => l.host).sort(), ['GDFlix', 'HubCloud']);
});

test('searchTMDB matches Arabic sequel queries against Roman/word TMDB titles (Dune Part 2 -> Dune: Part Two)', async () => {
  const originalGet = axios.get;
  axios.get = async (url) => {
    if (url.endsWith('/search/movie')) {
      return {
        data: {
          results: [{
            id: 693134,
            title: 'Dune: Part Two',
            original_title: 'Dune: Part Two',
            release_date: '2024-02-27',
            popularity: 400,
          }],
        },
      };
    }
    if (url.endsWith('/movie/693134')) {
      return {
        data: {
          id: 693134,
          title: 'Dune: Part Two',
          original_title: 'Dune: Part Two',
          release_date: '2024-02-27',
          original_language: 'en',
          genres: [{ name: 'Science Fiction' }],
          poster_path: '/dune2.jpg',
          backdrop_path: '/dune2bg.jpg',
          vote_average: 8.3,
          runtime: 166,
        },
      };
    }
    if (url.includes('/alternative_titles')) return { data: { titles: [] } };
    if (url.includes('/search/')) return { data: { results: [] } };
    throw new Error('Unexpected URL: ' + url);
  };

  try {
    const res = await searchTMDB('Dune Part 2', 2024, false, null, null, null, null, {
      tmdbKey: 'test-key',
      messageYear: 2024,
    });
    assert.ok(res, 'Dune Part 2 must match Dune: Part Two');
    assert.equal(res.tmdbId, '693134');
    assert.equal(res.title, 'Dune: Part Two');
  } finally {
    axios.get = originalGet;
  }
});

test('real Telegram export formats: Sigma, #Cult, 96, 7Aum Arivu (> URL), Pirates pack, AUD/SNXT junk headers', () => {
  const realMessages = [
    {
      id: 9001,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: '\u2063#Cult (2026) AMZN WEB-DL 1080p HEVC.mkv - [4.8 GB]\nhttps://gdflix.dev/file/cult1080',
    },
    {
      id: 9002,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: 'Sigma (2026) TAM-HIN (DS4K 720p NF WEB-Rip HEVC).mkv - [897.84 MB]\nhttps://gdflix.dev/file/sigma720',
    },
    {
      id: 9003,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: '#GPLAY #TAMIL\n\n96.2018.1080p.GPLAY.WEB-DL.Tamil.DTS-LBR.DDP.5.1.H.264-JeRi.mkv - [7.86 GB]\n[ HUBCLOUD | GDFLIX ]\nTamil: DTS 5.1\nhttps://gdflix.dev/file/nine6jeRi',
    },
    {
      id: 9004,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: '7Aum.Arivu.2011.1080p.AMZN.WEB-DL.Tamil.DD5.1.H.264.mkv - [10.59 GB]\n> https://gdflix.dev/file/7aum1080',
    },
    {
      id: 9005,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        'Pirates Of The Caribbean The Curse of The Black Pearl (2003) 1080p BLURAY.mkv [3.08GB]',
        'https://gdflix.vip/file/potc1',
        '',
        'Pirates Of The Caribbean Dead Man\'s Chest (2006) 1080p BLURAY.mkv [3.72GB]',
        'https://gdflix.vip/file/potc2',
      ].join('\n'),
    },
    {
      id: 9006,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: 'AUD | AAC | 2.0 | 128 kb/s | te-IN\nSingle.2025.1080p.AMZN.WEB-DL.AAC2.0.H.264-Rahul4K.mkv [2.23 GB]\nhttps://gdflix.dev/file/single2025',
    },
    {
      id: 9007,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: 'SNXT\nHappy.Journey.2026.2160p.SNXT.WEB-DL.Telugu.DDP.5.1.H265.mkv - [8.54 GB]\nhttps://gdflix.dev/file/happyjourney',
    },
  ];

  const extracted = extractTelegramLinks(realMessages, '1');
  const titles = extracted.links.map(l => l.title);
  assert.ok(titles.includes('#Cult'));
  assert.ok(titles.includes('Sigma'));
  assert.ok(titles.includes('96'));
  assert.ok(titles.includes('7Aum Arivu'));
  assert.ok(titles.includes('Pirates Of The Caribbean The Curse of The Black Pearl'));
  assert.ok(titles.includes("Pirates Of The Caribbean Dead Man's Chest"));
  assert.ok(titles.includes('Single'));
  assert.ok(titles.includes('Happy Journey'));
  assert.equal(titles.includes('AUD'), false);
  assert.equal(titles.includes('SNXT'), false);
});
