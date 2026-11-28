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

test('parser preserves decimal/single-char/title-word films, strips MediaInfo headers & recovers Hhttps/mirror URLs', () => {
  assert.equal(cleanTitleForApi('2.0 (2018) Tamil 1080p.mkv', 2018), '2.0');
  assert.equal(cleanTitleForApi('418.2026.2160p.NF.WEB-DL.H.265.mkv', 2026), '418');
  assert.equal(cleanTitleForApi('12.12.12.2026.S01.E01-E02.2160p.ATV.WEB-DL.mkv', 2026), '12 12 12');
  assert.equal(cleanTitleForApi('It.Follows.2014.1080p.BluRay.mkv', 2014), 'It Follows');
  assert.equal(cleanTitleForApi('Jennifer.IN.2026.1080p.AMZN.WEB-DL.Malayalam.mkv', 2026), 'Jennifer IN');
  assert.equal(cleanTitleForApi('www.telugumv.sbs - Aadi Shambhala (2025) 2160p.mkv', 2025), 'Aadi Shambhala');
  assert.equal(cleanTitleForApi('Ma.Raineys.Black.Bottom.2020.1080p.NF.WEB-DL.mkv', 2020), 'Ma Raineys Black Bottom');
  assert.equal(cleanTitleForApi('Aha Naa Pellanta! (2011) Telugu', 2011), 'Aha Naa Pellanta');

  const msgs = [
    {
      id: 9101,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        'Overall Bitrate: 25.0 Mb/s',
        'HDR Profile: BT.2020 - HDR10+',
        'Street Fighter (2026) IMAX 2160p WEB-DL H.265.mkv [22.00 GB]',
        'Hhttps://gdflix.dev/file/sf2026',
      ].join('\n'),
    },
    {
      id: 9102,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        '💎 Lokah Chapter 1 : Chandra — Premium Direct Links 💎',
        'Lokah Chapter 1 : Chandra (2025) 1080p JIOHS WEB-DL.mkv [2.63 GB]',
        'GF https://gdflix.dev/file/lokah1080',
      ].join('\n'),
    },
    {
      id: 9103,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        'AHA Version',
        'Most.Eligible.Bachelor.2021.1080p.AHA.WEB-DL.Telugu.H264.mkv [2.49 GB]',
        '➣ :- https://appdrive.fit/file/meb1080',
      ].join('\n'),
    },
    {
      id: 9104,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        'I.2015.1080p.WEB-DL.Tamil.H.264.mkv - https://filebee.xyz/file/i2015',
      ].join('\n'),
    },
    {
      id: 9105,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        '💚 House Of The Dragon Season 03 Episode 03 Now Available',
        'House.Of.The.Dragon.S03E03.2160p.WEB-DL.mkv [4.2 GB]',
        'https://gdflix.dev/file/hotd303',
      ].join('\n'),
    },
    {
      id: 9106,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        'Hungama.2003.1080p.WEB-DL.Hindi.H.264.mkv [2.1 GB]',
        'https://drivenext.store/dl/hungama2003',
      ].join('\n'),
    },
  ];

  const out = extractTelegramLinks(msgs, '1');
  const byId = new Map(out.links.map(l => [l.messageId, l]));
  assert.equal(byId.get(9101)?.title, 'Street Fighter');
  assert.equal(byId.get(9102)?.title, 'Lokah Chapter 1 Chandra');
  assert.equal(byId.get(9103)?.title, 'Most Eligible Bachelor');
  assert.equal(byId.get(9103)?.host, 'AppDrive');
  assert.equal(byId.get(9104)?.title, 'I');
  assert.equal(byId.get(9104)?.url, 'https://rt.filepress.baby/file/i2015');
  assert.equal(byId.get(9105)?.title, 'House Of The Dragon');
  assert.equal(byId.get(9106)?.title, 'Hungama');
  assert.equal(byId.get(9106)?.host, 'DriveNext');
});

test('parser v8 preserves ALL-CAPS/CamelCase/identical-word/numbered titles, heals wrapped filenames & ignores tech/resolution traps', () => {
  assert.equal(cleanTitleForApi('NOVAK.DJOKOVIC.THE.WOLF.IN.WINTER.2026.1080p.AMZN.WEB-DL.mkv', 2026), 'NOVAK DJOKOVIC THE WOLF IN WINTER');
  assert.equal(cleanTitleForApi('Lizzie.McGuire.2001.S01.1080p.DSNP.WEB-DL.mkv', 2001), 'Lizzie McGuire');
  assert.equal(cleanTitleForApi('Bang.Bang.2014.1080p.AMZN.WEB-DL.DDP5.1.H.264-DE3PM.mkv', 2014), 'Bang Bang');
  assert.equal(cleanTitleForApi('11-11.2025.1080p.AHA.WEB-DL.mkv', 2025), '11-11');
  assert.equal(cleanTitleForApi('3.BHK.2025.1080p.AMZN.WEB-DL.mkv', 2025), '3 BHK');
  assert.equal(isJunkTitle('AV1 HDR 10+'), true);
  assert.equal(isJunkTitle('AMZN VERSIONS'), true);
  assert.equal(isJunkTitle('OPEN IN CHROME'), true);
  assert.equal(isJunkTitle('S01 EP (01-03)'), true);
  assert.equal(isJunkTitle('踊稲妻', 2015, true), true);

  const msgs = [
    {
      id: 9201,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        '🎬 THE PARADISE (2026)',
        'https://gdflix.dev/file/paradise1080',
      ].join('\n'),
    },
    {
      id: 9202,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        '🔰 iT WEB-DL [4K] 🔰',
        'Mercy (2026) 2160p DV HDR10+ iT WEB-DL HEVC.mkv [18.91 GB]',
        'https://hubcloud.foo/video/mercy4k',
      ].join('\n'),
    },
    {
      id: 9203,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        'Maa.Oori.Polimera.2021.2160p.JIOHS.WEB-DL.DDP.5.1.H265.mkv [13.8 GB]',
        'https://gdflix.dev/file/polimera4k',
        'Maa.Oori.Polimera.2021.720p.JIOH',
        'S.WEB-DL.DDP.5.1.H264.mkv [1.02 GB]',
        'https://gdflix.dev/file/polimera720',
      ].join('\n'),
    },
    {
      id: 9204,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        '🎬 KGF | BLURAY COLLECTION | KANNADA',
        'AVC | 1920×1080 | 23.976 FPS',
        'KGF CHAPTER 1.mkv [35.75 GB]',
        'https://gdflix.dev/file/kgfbd',
      ].join('\n'),
    },
    {
      id: 9205,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        '18+',
        'The.Land.of.Cards.2012.1080p.NF.WEB-DL.mkv [2.51 GB]',
        'https://gdflix.dev/file/landofcards',
        'Ludo.2015.1080p.NF.WEB-DL.mkv [2.82 GB]',
        'https://gdflix.dev/file/ludo2015',
      ].join('\n'),
    },
    {
      id: 9206,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        '31.PANCHANTANTRAM (2002) TAMIL WEBDL.mkv [12.4 GB]',
        'https://gdflix.dev/file/panch31',
        '32.RED (2002) TAMIL WEBDL.mkv [16.6 GB]',
        'https://gdflix.dev/file/red32',
      ].join('\n'),
    },
    {
      id: 9207,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        'AV1 HDR 10+',
        'Mandaadi.2026.2160p.NF.WEB-DL.AV1.mkv [16.37 GB]',
        'https://gdflix.dev/file/mandaadi',
      ].join('\n'),
    },
    {
      id: 9208,
      channel_id: 1,
      date: '2026-11-28T00:00:00.000Z',
      text: [
        '♥ Those Who Watch Untouched Version',
        '⭐Telly Exclusive⭐',
        'Brahmastra.Part.One.Shiva.2022.1080p.DSNP.WEB-DL.mkv [11.01 GB]',
        'https://gdflix.dev/file/brahmastra',
      ].join('\n'),
    },
  ];

  const out = extractTelegramLinks(msgs, '1');
  const titlesFor = id => [...new Set(out.links.filter(l => l.messageId === id).map(l => l.title))];
  assert.deepEqual(titlesFor(9201), ['THE PARADISE']);
  assert.deepEqual(titlesFor(9202), ['Mercy']);
  assert.deepEqual(titlesFor(9203), ['Maa Oori Polimera']);
  assert.equal(out.links.filter(l => l.messageId === 9203).length, 2);
  assert.equal(out.links.find(l => l.messageId === 9204)?.title, 'KGF');
  assert.equal(out.links.find(l => l.messageId === 9204)?.year, null);
  assert.deepEqual(titlesFor(9205), ['The Land of Cards', 'Ludo']);
  assert.deepEqual(titlesFor(9206), ['PANCHANTANTRAM', 'RED']);
  assert.deepEqual(titlesFor(9207), ['Mandaadi']);
  assert.deepEqual(titlesFor(9208), ['Brahmastra Part One Shiva']);
});
