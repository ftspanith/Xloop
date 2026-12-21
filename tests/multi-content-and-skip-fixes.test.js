'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const {
  splitMultiTitleMessage,
  parseMessageBlock,
  cleanTitleForApi,
} = require('../utils/parser');
const { extractTelegramLinks } = require('../utils/telegram-ingestion');
const { cleanRawText } = require('../utils/filenameCleaner');

test('recovers previously skipped titles & formats (@Kbps, Anniversary, Soundtrack #1, 1923, Video, 8K ~mkv, glued URLs)', () => {
  const cases = [
    {
      name: '@224Kbps bitrate inside filename (Jeepers Creepers II)',
      text: [
        'Jeepers Creepers II (2003) 1080p 10Bit BluRay x265 HEVC [Hindi VCD DD 2.0 @224Kbps - Hindi AMZN DDP 2.0 @224Kbps + English AAC 5.1] ESub ~ (H.K.S) RARBG.mkv [1.95 GB]',
        'https://gdflix.dev/file/iy5FaCJCWCZVX3Z',
      ].join('\n'),
      title: 'Jeepers Creepers II',
      year: 2003,
      size: '1.95GB',
      links: 1,
    },
    {
      name: 'Anniversary standalone title',
      text: [
        '🎟 ANNIVERSARY.2025.1080p.AMZN.WEB-DL.DDP5.1.HEVC - Saon [3.8 GB]',
        'https://hubcloud.foo/drive/snhvsehjhwtwhut',
      ].join('\n'),
      title: 'ANNIVERSARY',
      year: 2025,
      size: '3.8GB',
      links: 1,
    },
    {
      name: 'Soundtrack #1 numeric-marker title',
      text: [
        '‣  Soundtrack #1 (2022) S01 1080p DSNP WEB-DL Hindi + Korean DDP 5.1 H.264 (HDCTV-lvY) [7.4 GB]',
        'https://gdflix.dev/pack/fsahZ6V39E',
        'https://hubcloud.foo/drive/packs/px9dlmfbwopop16',
      ].join('\n'),
      title: 'Soundtrack #1',
      year: 2022,
      contentType: 'series',
      links: 2,
    },
    {
      name: '1923 year-titled TV series',
      text: [
        '🎟 1923.S01.1080p.NF.WEB-DL.DDP5.1.HEVC - Saon [12.68 GB]',
        'https://hubcloud.foo/drive/i9vno9pnix1onld',
      ].join('\n'),
      title: '1923',
      year: null,
      contentType: 'series',
      links: 1,
    },
    {
      name: 'Video (2026) Kannada release film',
      text: [
        '#AMZN #Kannada',
        'Video.2026.1080p.AMZN.WEB-DL.Kannada.DDP2.0.H.264-JeRi.mkv - [7.53 GB]',
        'https://gdflix.dev/file/jlupFcRebbS81gy',
      ].join('\n'),
      title: 'Video',
      year: 2026,
      links: 1,
    },
    {
      name: 'Titanic 8K with ~mkv suffix',
      text: [
        'Titanic.1997.8K.SPECIAL.REMAKE.DV.HDR10P.Hindi.BD.DD.5.1.English.TrueHD.7.1.Atmos~mkv',
        'https://gdflix.vip/file/zlE9C5oOWDUCbzS',
      ].join('\n'),
      title: 'Titanic',
      year: 1997,
      quality: '8K',
      links: 1,
    },
    {
      name: 'Glued ZIP apostrophe & bracket-glued URLs',
      text: [
        '📥Undekhi.S02.720p.SONY.WEB-DL.Multi.Audio.DDP.5.1.H265-CMZy-NAPA [6.34 GB]',
        'ZIP:https://gdflix.dev/file/YurxqQspBahXhW8',
        "ZIP'https://hubcloud.foo/drive/abc123backup",
        'Avatar.The.Way.of.Water.2022.1080p.iTUNES.WEB-DL.HEVC.mkv',
        '[5.27 GB]https://gdlink.dev/file/OSWMxBUXmO',
      ].join('\n'),
      customCheck(parsedList) {
        assert.equal(parsedList.length, 2);
        assert.equal(parsedList[0].title, 'Undekhi');
        assert.equal(parsedList[0].downloads[0].links.length, 2);
        assert.equal(parsedList[1].title, 'Avatar The Way of Water');
        assert.equal(parsedList[1].downloads[0].size, '5.27GB');
        assert.equal(parsedList[1].downloads[0].links.length, 1);
      },
    },
  ];

  for (const c of cases) {
    const blocks = splitMultiTitleMessage(c.text);
    const parsed = blocks.map((b, i) => parseMessageBlock(b, 500 + i)).filter(Boolean);
    if (c.customCheck) {
      c.customCheck(parsed);
      continue;
    }
    assert.equal(parsed.length, 1, c.name);
    assert.equal(parsed[0].title, c.title, c.name);
    if ('year' in c) assert.equal(parsed[0].year, c.year, c.name);
    if (c.contentType) assert.equal(parsed[0].contentType, c.contentType, c.name);
    if (c.quality) assert.equal(parsed[0].downloads[0].quality, c.quality, c.name);
    if (c.size) assert.equal(parsed[0].downloads[0].size, c.size, c.name);
    assert.equal(parsed[0].downloads[0].links.length, c.links, c.name);
  }
});

test('pairs batched multi-file-before-URLs posts accurately without dropping first qualities or mirrors', () => {
  const batchedMsg = [
    '#JHS #Hindi',
    '',
    'The.Narmada.Story.2026.1080p.JioHotStar.WEB-DL.Hindi.DDP5.1.H.264-JeRi.mkv - [3.32 GB]',
    'Hindi : DD+ 5.1 @ 192Kbps',
    '[ HUBCLOUD | GDFLIX ]',
    '',
    'The.Narmada.Story.2026.1080p.JioHotStar.WEB-DL.Hindi.DDP5.1.H.265-JeRi.mkv - [2.52 GB]',
    'Hindi : DD+ 5.1 @ 192Kbps',
    '[ HUBCLOUD | GDFLIX ]',
    '',
    'The.Narmada.Story.2026.720p.JioHotStar.WEB-DL.Hindi.AAC2.0.H.264-JeRi.mkv - [1.31 GB]',
    'Hindi : AAC 2.0 @ 128Kbps',
    '[ HUBCLOUD | GDFLIX ]',
    '',
    'The.Narmada.Story.2026.720p.JioHotStar.WEB-DL.Hindi.AAC2.0.H.265-JeRi.mkv - [770.90 MB]',
    'Hindi : AAC 2.0 @ 128Kbps',
    '[ HUBCLOUD | GDFLIX ]',
    '',
    '@JeRiRipZ',
    'https://hubcloud.mov/video/ezlu44us41d1144',
    'https://gdflix.dev/file/3trIijp7bM6eIGG',
    'https://hubcloud.mov/video/hzrvn8di6zhvvsw',
    'https://gdflix.dev/file/V8JD7bhjfPkLqy1',
    'https://hubcloud.mov/video/pbqghepv1lv5qrw',
    'https://gdflix.dev/file/YJCfkT3OpOATjPp',
    'https://hubcloud.mov/video/ijw1ojvk9kajvvq',
    'https://gdflix.dev/file/VOAp5hzjzGPu8jr',
  ].join('\n');

  const parsed = parseMessageBlock(batchedMsg, 2239);
  assert.ok(parsed);
  assert.equal(parsed.title, 'The Narmada Story');
  assert.equal(parsed.downloads.length, 4);
  assert.deepEqual(
    parsed.downloads.map(d => ({ q: d.quality, sz: d.size, links: d.links.length })),
    [
      { q: '1080p', sz: '3.32GB', links: 2 },
      { q: '1080p', sz: '2.52GB', links: 2 },
      { q: '720p', sz: '1.31GB', links: 2 },
      { q: '720p', sz: '770.90MB', links: 2 },
    ]
  );

  // Also test host-grouped batched layout (F GDFlix links followed by F HubCloud links)
  const hostGroupedMsg = [
    'Secret.Untold.Melody.2025.1080p.WEB-DL.mkv [3.5 GB]',
    'Secret.Untold.Melody.2025.720p.WEB-DL.mkv [1.4 GB]',
    'https://gdflix.dev/file/sec1080',
    'https://gdflix.dev/file/sec720',
    'https://hubcloud.one/video/sec1080',
    'https://hubcloud.one/video/sec720',
  ].join('\n');

  const parsedGrouped = parseMessageBlock(hostGroupedMsg, 2633);
  assert.ok(parsedGrouped);
  assert.equal(parsedGrouped.downloads.length, 2);
  assert.deepEqual(parsedGrouped.downloads[0].links.map(l => l.url), [
    'https://gdflix.dev/file/sec1080',
    'https://hubcloud.one/video/sec1080',
  ]);
  assert.deepEqual(parsedGrouped.downloads[1].links.map(l => l.url), [
    'https://gdflix.dev/file/sec720',
    'https://hubcloud.one/video/sec720',
  ]);
});

test('splits multi-movie messages without extensions/descriptors, next-line sizes, inline/bulleted URLs, and mixed content types', () => {
  const numberedNoExt = [
    '1. MARK ANTHONY (2023) TAMIL DTS MASTER 5.1 FULL MOVIE 14.5 GB ESUB',
    'https://gdflix.dev/file/mark2023',
    '',
    '2. JAILER (2023) TAMIL DTS MASTER 5.1 FULL MOVIE 8.74GB ESUB',
    'https://gdflix.dev/file/jailer2023',
    '',
    '3. RRR (2022) TAMIL DTS-MASTER 5.1 FULL MOVIE 11.5GB',
    'https://gdflix.dev/file/rrr2022',
  ].join('\n');

  const extNoExt = extractTelegramLinks([{ channel_id: '1', id: 9162, text: numberedNoExt }], '1');
  assert.deepEqual(extNoExt.links.map(l => [l.title, l.year, l.size]), [
    ['MARK ANTHONY', 2023, '14.5GB'],
    ['JAILER', 2023, '8.74GB'],
    ['RRR', 2022, '11.5GB'],
  ]);

  const noYearSeries = [
    'The.Lord.of.the.Rings.The.Rings.of.Power.S01.2160p.AMZN.WEB-DL.H.265.mkv [87.6GB]',
    'https://gdflix.dev/pack/rop1',
    'The.Lord.of.the.Rings.The.Rings.of.Power.S02.2160p.AMZN.WEB-DL.H.265.mkv [84.85GB]',
    'https://gdflix.dev/pack/rop2',
    'The.Wheel.of.Time.S01.2160p.AMZN.WEB-DL.H.265 [76.77GB]',
    'https://gdflix.dev/pack/wot1',
  ].join('\n');
  const extSeries = extractTelegramLinks([{ channel_id: '1', id: 2450, text: noYearSeries }], '1');
  assert.equal(extSeries.links.length, 3);
  assert.deepEqual(
    extSeries.links.map(l => l.title),
    ['The Lord of the Rings The Rings of Power', 'The Lord of the Rings The Rings of Power', 'The Wheel of Time']
  );

  // Mixed content types in one single message: Movie + Series + Anime!
  const mixedTypesMsg = [
    'Pushpa 2 The Rule (2024) 1080p WEB-DL.mkv [4.2 GB]',
    '• https://gdflix.dev/file/pushpa2',
    '',
    'Fallout (2024) S01 1080p AMZN WEB-DL.tar [12.8 GB]',
    '• https://gdflix.dev/file/fallout1',
    '',
    '🌟1080p BluRay REMUX x264 AVC',
    'Attack On Titan (2013) S01 1080p BluRay REMUX x264 AVC',
    '[170.75 GB]',
    'https://gdflix.vip/pack/61usJue0vq',
  ].join('\n');

  const mixedExt = extractTelegramLinks([{ channel_id: '1', id: 7777, text: mixedTypesMsg }], '1');
  assert.equal(mixedExt.links.length, 3);
  assert.deepEqual(
    mixedExt.links.map(l => ({ title: l.title, type: l.contentType, size: l.size })),
    [
      { title: 'Pushpa 2 The Rule', type: 'movie', size: '4.2GB' },
      { title: 'Fallout', type: 'series', size: '12.8GB' },
      { title: 'Attack On Titan', type: 'anime', size: '170.75GB' },
    ]
  );

  const cleanerResult = cleanRawText(mixedTypesMsg);
  assert.equal(cleanerResult.isMultiTitle, true);
  assert.deepEqual(cleanerResult.detectedItems.map(i => i.contentType), ['movie', 'series', 'anime']);
});

test('/api/import/bulk splits mixed movie/series/anime paste into separate typed DB docs without targetMovieId hijacking', async () => {
  const createdDocs = [];
  const existingDoc = {
    _id: 'existing-pushpa-movie',
    title: 'Pushpa 2: The Rule',
    year: 2024,
    type: 'movie',
    tmdbId: '',
    downloads: [],
    telegramMessageIds: [],
    set(k, v) { this[k] = v; },
    async save() { return this; },
  };
  const mockMovieModel = {
    async findOne() { return null; },
    async findById(id) { return id === existingDoc._id ? existingDoc : null; },
    find() {
      return {
        select() { return this; },
        sort() { return this; },
        limit() { return this; },
        then(resolve) { resolve([existingDoc]); },
      };
    },
    async create(doc) {
      const saved = { ...doc, _id: `doc-${createdDocs.length + 1}` };
      createdDocs.push(saved);
      return saved;
    },
  };

  const routes = {};
  const router = new Proxy({}, {
    get(_target, method) {
      return (route, ...handlers) => {
        if (method === 'post') routes[route] = handlers[handlers.length - 1];
      };
    },
  });

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'express') return { Router: () => router };
    if (request === '../middleware/auth') return (_req, _res, next) => next();
    if (request === 'axios') return {
      get: async (url) => {
        if (String(url).includes('/pack/vinlandmix')) {
          return {
            status: 200,
            headers: { 'content-type': 'text/html' },
            data: '<html><head><title>Vinland Saga S01</title></head><body>' +
              '<h1>Vinland Saga S01</h1><table><tr><td>Vinland.Saga.S01E01.2019.1080p.BluRay.REMUX.mkv [150.12GB]</td>' +
              '<td><a href="/file/vinland-episode-01">Download</a></td></tr></table></body></html>',
          };
        }
        throw new Error('unexpected external request in offline test: ' + url);
      },
    };
    if (request === '../models/Movie') return mockMovieModel;
    if (request === '../utils/tmdbSearch') return { searchTMDB: async () => null, searchOMDB: async () => null, stringSimilarity: () => 1 };
    if (request === '../pipeline_full') {
      return {
        recomputeAggregates(doc) { doc.formats = [...new Set((doc.downloads || []).map(d => d.quality))]; },
        shouldSplitMetadataIdentity: () => false,
        buildTrustedMetadataUpdate: () => ({}),
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  let bulkHandler;
  try {
    const p = require.resolve('../routes/import');
    delete require.cache[p];
    require('../routes/import');
    bulkHandler = routes['/bulk'];
  } finally {
    Module._load = originalLoad;
  }

  const mixedPaste = [
    'Pushpa 2 The Rule (2024) 1080p WEB-DL.mkv [4.2 GB]',
    'https://gdflix.dev/file/pushpa2mix',
    '',
    'Dark (2017) S01 1080p NF WEB-DL.tar [9.1 GB]',
    'https://gdflix.dev/file/darks01mix',
    '',
    'Vinland Saga (2019) S01 1080p BluRay REMUX.mkv [150.12 GB]',
    'https://gdflix.dev/pack/vinlandmix',
  ].join('\n');

  let statusCode = 200;
  let body;
  await bulkHandler(
    { body: { targetMovieId: existingDoc._id, messages: [{ id: 901, text: mixedPaste }] } },
    { status(c) { statusCode = c; return this; }, json(b) { body = b; return this; } }
  );

  assert.equal(statusCode, 200);
  assert.equal(existingDoc.downloads.length, 1, 'targetMovieId updates ONLY matching movie item');
  console.log('[gdflix-bulk-debug]', JSON.stringify({
    created: createdDocs.map(doc => ({ title: doc.title, type: doc.type, downloads: doc.downloads?.length })),
    packStats: body?.packStats,
    errors: body?.errors,
    successCount: body?.successCount,
    updatedCount: body?.updatedCount,
    skippedCount: body?.skippedCount,
  }));
  assert.equal(createdDocs.length, 2, 'remaining series & anime items become separate typed docs');
  assert.deepEqual(
    createdDocs.map(d => ({ title: d.title, type: d.type })),
    [
      { title: 'Dark', type: 'series' },
      { title: 'Vinland Saga', type: 'anime' },
    ]
  );
  const animePackDoc = createdDocs.find(doc => doc.title === 'Vinland Saga');
  assert.equal(animePackDoc.downloads.length, 1);
  assert.equal(animePackDoc.downloads[0].season, 1);
  assert.equal(animePackDoc.downloads[0].episode, 1);
  assert.equal(animePackDoc.downloads[0].links[0].url, 'https://gdflix.dev/file/vinland-episode-01');
  assert.equal(body.updatedCount, 1);
  assert.equal(body.successCount, 2);
});

test('prevents badge/filmography/download header hijacks and recovers Videosongs, SA RE GA MA PA, and dual-year candidates', () => {
  const { cleanTitleForApi, extractYearCandidates, isJunkTitle } = require('../utils/parser');

  // 1. PFLIX WEB-DL ~ Shubham encoder badge must not outrank real filename
  const pflixMsg = [
    '💠 PFLIX WEB-DL ~ Shubham 💠',
    '',
    'Stalker.(Hindi).2021.2160p.PFLIX.WEB-DL.AAC.2.0.SDR.H264-Shubham.mkv [1.34 GB]',
    'https://gdflix.dev/file/q6ctg0dKxEomgfO',
  ].join('\n');
  assert.equal(parseMessageBlock(pflixMsg)?.title, 'Stalker');

  // 2. Hero Filmography headers must not hijack multi-movie posts
  const filmMsg = [
    'SUPER STAR KRISHNA FILMOGRAPHY SUNXT',
    'Ooriki.Monagadu.480p.SNXT.WEB-DL.mkv',
    'https://filebee.xyz/file/abc1',
    'Shanthi.Sandesham.480p.SNXT.WEB-DL.mkv',
    'https://filebee.xyz/file/abc2',
  ].join('\n');
  assert.deepEqual(
    splitMultiTitleMessage(filmMsg).map(b => parseMessageBlock(b)?.title),
    ['Ooriki Monagadu', 'Shanthi Sandesham']
  );

  // 3. Direct Download 1 rejected as junk; Videosongs & SA RE GA MA PA cleaned accurately
  assert.equal(isJunkTitle('Direct Download 1'), true);
  assert.equal(isJunkTitle('VICTORY VENKATESH FILMOGRAPHY', 1990), true);
  assert.equal(cleanTitleForApi('Videosongs - Dubai Seenu (2007)', 2007), 'Dubai Seenu');
  assert.equal(cleanTitleForApi('SA.RE.GA.MA.PA.India.s.Next.Singing.Sensation.S01.1080p.ZEE5.WEB-DL.mkv'), 'SA RE GA MA PA India s Next Singing Sensation');

  // 4. Overlapping years ".2021.2026." extract both candidate years
  assert.deepEqual(
    extractYearCandidates(['Delhi.2021.2026.2160p.ZEE5.WEB-DL.Hindi.DDP5.1.H.265-JeRi.mkv']),
    [2026, 2021]
  );
});

test('rejects taglines/generic captions/release codes, keeps future title years, handles S49E4822 soaps, and keeps S3 as a movie', () => {
  const { cleanTitleForApi, pickBestTitleFromSources, isGenericTitleCandidate } = require('../utils/parser');

  // 1. Tagline sentences and 2-char source tags never outrank crisp filenames
  assert.equal(
    parseMessageBlock("He's back from the shadows!\nDarkman II The Return of Durant (1995) BluRay 1080p.mkv\nhttps://gdflix.dev/file/darkman2")?.title,
    'Darkman II The Return of Durant'
  );
  assert.equal(
    parseMessageBlock('Something is lurking beneath the water and its hungry\nFrankenfish (2004) 1080p WEB-DL.mkv\nhttps://gdflix.dev/file/ffish')?.title,
    'Frankenfish'
  );
  assert.equal(
    parseMessageBlock('A Movie\nWar Machine (2026) 1080p NF WEBRip.mkv\nhttps://gdflix.dev/file/warmach')?.title,
    'War Machine'
  );
  assert.equal(
    pickBestTitleFromSources(['BD', 'Tiyaan.2017.1080p.IND.Blu-ray.iso'], 2017)?.clean,
    'Tiyaan'
  );
  assert.equal(
    pickBestTitleFromSources(['SA RE GA PA India s Next Singing Sensation', 'SA.RE.GA.MA.PA.India.s.Next.Singing.Sensation.S01.1080p.ZEE5.WEB-DL.mkv'])?.clean,
    'SA RE GA MA PA India s Next Singing Sensation'
  );

  // 2. Future year in title (2099), 4-digit soap episode tags, Restored edition tag, and S3 (2017) movie classification
  const brParsed = parseMessageBlock('Blade.Runner.2099.S01.1080p.AMZN.WEB-DL.mkv\nhttps://gdflix.dev/file/br2099');
  assert.equal(brParsed?.title, 'Blade Runner 2099');
  assert.equal(brParsed?.isSeries, true);

  assert.equal(
    cleanTitleForApi('Taarak.Mehta.Ka.Ooltah.Chashmah.S49E4822.Fear.Of.A.Ghost.Shakes.Gokuldham.540p.SONY.WEB-DL.mkv'),
    'Taarak Mehta Ka Ooltah Chashmah'
  );
  assert.equal(
    cleanTitleForApi('Lawrence.of.Arabia.Restored.Version.1962.2160p.NF.WEB-DL.mkv', 1962),
    'Lawrence of Arabia'
  );
  const s3Parsed = parseMessageBlock('S3 (2017) Tamil Complete BLU-RAY AVC.iso\nhttps://gdflix.dev/file/s3tam');
  assert.equal(s3Parsed?.title, 'S3');
  assert.equal(s3Parsed?.isSeries, false);
  assert.equal(isGenericTitleCandidate('A Movie'), true);
});

test('strips non-standard p resolutions, rejects muxed/promo/remove-link notices, and supports near-title token indexing', async () => {
  const { cleanTitleForApi, isJunkTitle, pickBestTitleFromSources, parseMessageBlock } = require('../utils/parser');
  const { normalizeTitleForMatch, scoreTitleSimilarity, findBestDatabaseMatch } = require('../utils/nearTitleMatch');
  const { toPhoneticKey } = require('../utils/tmdbSearch');

  // 1. Non-standard height tags (234p, 396p, 404p) stripped cleanly
  assert.equal(cleanTitleForApi('Gowri.234p.WEB-DL.mkv'), 'Gowri');
  assert.equal(cleanTitleForApi('Sample.Title.396p.HDRip.mp4'), 'Sample Title');
  assert.equal(cleanTitleForApi('Another.Film.404p.WEB-DL.mkv'), 'Another Film');

  // 2. Muxed By / Subbed By, Remove H from the link, ####### banner, and tagline sentences rejected
  assert.equal(isJunkTitle('Muxed By Shubham'), true);
  assert.equal(isJunkTitle('Remove H from the link'), true);
  assert.equal(isJunkTitle('########ZORVIANVERSE'), true);
  assert.equal(
    pickBestTitleFromSources(['An Underrated Comedy Movie Highly Recommended', 'Kangaroo.Jack.2003.1080p.WEB-DL.mkv'], 2003)?.clean,
    'Kangaroo Jack'
  );

  assert.equal(
    parseMessageBlock('Muxed By Shubham\nSuzume (2022) 1080p BluRay.mkv\nhttps://gdflix.dev/file/suzume')?.title,
    'Suzume'
  );
  assert.equal(
    parseMessageBlock('########ZORVIANVERSE\nTerminator 3 Rise of the Machines (2003) 1080p BluRay.mkv\nhttps://gdflix.dev/file/t3')?.title,
    'Terminator 3 Rise of the Machines'
  );
  assert.equal(
    parseMessageBlock('An Underrated Comedy Movie Highly Recommended\nKangaroo Jack (2003) 1080p WEB-DL.mkv\nhttps://gdflix.dev/file/kj')?.title,
    'Kangaroo Jack'
  );
  assert.equal(
    parseMessageBlock('Remove H from the link\nhttps://gdflix.dev/file/remh'),
    null
  );

  // 3. normalizeTitleForMatch exposes .tokens (not .words) and matches Aadarsha Kutumbam variants
  const norm = normalizeTitleForMatch('Adarsha Kutumbam House No 47 AK 47');
  assert.ok(Array.isArray(norm.tokens) && norm.tokens.length >= 4);
  assert.equal(toPhoneticKey('Adarsha'), toPhoneticKey('Aadarsha'));
  const sim = scoreTitleSimilarity('Adarsha Kutumbam House No 47 AK 47', 'Aadarsha Kutumbam House No 47', {
    year: 2026,
    candidateYear: 2026,
    isSeries: false,
  });
  assert.ok(sim.score >= 0.84, `expected near-title similarity >= 0.84, got ${sim.score}`);
  const mockModel = {
    find: async () => [{ _id: '1', title: 'Aadarsha Kutumbam House No 47', year: 2026, type: 'movie', downloads: [] }],
  };
  const nearHit = await findBestDatabaseMatch(mockModel, {
    title: 'Adarsha Kutumbam House No 47 AK 47',
    year: 2026,
    type: 'movie',
  });
  assert.equal(nearHit.best?.title, 'Aadarsha Kutumbam House No 47');
});

test('accurately distinguishes series, anime movies, guarded titles, Unicode releases, and junk spam', () => {
  const {
    detectContentType,
    extractSeasonEpisode,
    cleanTitleForApi,
    isJunkTitle,
    pickBestTitleFromSources,
    parseMessageBlock,
  } = require('../utils/parser');

  // 1. Season delimiters, standalone uppercase episode tags, TV show prefixes & mini-series
  for (const sample of [
    'Money.Heist.SEASON:1.1080p.NF.WEB-DL.mkv',
    'Bhairavi.Season.2.1080p.WEB-DL.mkv',
    'Daredevil.Born.Again.Season-01.1080p.DSNP.WEB-DL.mkv',
    'La.Brea.[Season - 1+2+3].1080p.WEB-DL.mkv',
    'Top.Telugu.Influencer.E04.1080p.WEB-DL.mkv',
    'Shinchan.E046.E044.[27-12-2025].1080p.SONY.WEB-DL.mkv',
    'Tom.and.Jerry.S1940.480p.WEB-DL.mkv',
    'Show:- Grizzy And The Lemmings (2016) 720p WEB-DL.mkv',
    'Chhota Bheem Mini Series All Episodes 576p JIO TV-DL.mkv',
  ]) {
    assert.equal(detectContentType(sample), 'series', `expected series for ${sample}`);
  }
  assert.deepEqual(
    extractSeasonEpisode('Shinchan.E046.E044.[27-12-2025].1080p.SONY.WEB-DL.mkv'),
    { season: 1, episode: 46 }
  );

  // 2. Guarded movie titles & UUID strings must remain movies
  const open2 = parseMessageBlock('Open.Season.2.2008.1080p.BluRay.mp4\nhttps://gdflix.dev/file/openseason2');
  assert.equal(open2?.title, 'Open Season 2');
  assert.equal(open2?.contentType, 'movie');
  assert.equal(open2?.isSeries, false);
  const open3 = parseMessageBlock('Open.Season.3.2010.1080p.BluRay.mp4\nhttps://gdflix.dev/file/openseason3');
  assert.equal(open3?.title, 'Open Season 3');
  assert.equal(open3?.isSeries, false);
  assert.equal(detectContentType('Butcher Crossing (2024) [amzn1.dv.gti.c42d1979-e745-47a9-99f].mkv'), 'movie');

  // 3. Anime movies vs anime series vs non-anime Western live-action titles
  const yourName = parseMessageBlock('Your Name (2016) 1080p BluRay.mkv\nhttps://gdflix.dev/file/yourname');
  assert.equal(yourName?.contentType, 'anime');
  assert.equal(yourName?.isSeries, false);
  assert.equal(detectContentType('Call Me by Your Name (2017) 1080p BluRay.mkv'), 'movie');
  assert.equal(detectContentType('The Hit List (1993) 1080p WEB-DL.mkv'), 'movie');
  const aotEp = parseMessageBlock('Shingeki no Kyojin : The Final Season Part 2 - E02 [1080p].mkv\nhttps://gdflix.dev/file/aot02');
  assert.equal(aotEp?.contentType, 'anime');
  assert.equal(aotEp?.isSeries, true);

  // 4. Real movie/series titles previously dropped (Opus, Video, TEST, 3, Torrente, Hoichoi Unlimited, 1923, Japanese NFC)
  assert.equal(parseMessageBlock('Opus.2025.2160p.NF.WEB-DL.DDP5.1.HEVC.mkv\nhttps://hubcloud.cx/drive/opus123')?.title, 'Opus');
  assert.equal(cleanTitleForApi('Opus.2025.2160p.NF.WEB-DL.DDP5.1.HEVC.mkv', 2025), 'Opus');
  assert.equal(parseMessageBlock('Video (2026) 1080p WEB-DL.mkv\nhttps://gdflix.dev/file/vid2026')?.title, 'Video');
  assert.equal(parseMessageBlock('TEST (2025) 1080p WEB-DL.mkv\nhttps://gdlink.dev/file/test2025')?.title, 'TEST');
  assert.equal(parseMessageBlock('3 (2012) 1080p BluRay.mkv\nhttps://hubcloud.art/drive/three2012')?.title, '3');
  assert.equal(parseMessageBlock('Torrente (1998) 1080p BluRay.mkv\nhttps://gdflix.dev/file/torrente98')?.title, 'Torrente');
  assert.equal(parseMessageBlock('Hoichoi Unlimited (2018) 1080p WEB-DL.mkv\nhttps://gdflix.dev/file/hoichoi18')?.title, 'Hoichoi Unlimited');
  const s1923 = parseMessageBlock('🎟 1923.S01.1080p.NF.WEB-DL.DDP5.1.HEVC\nhttps://hubcloud.foo/drive/s192301');
  assert.equal(s1923?.title, '1923');
  assert.equal(s1923?.isSeries, true);
  assert.equal(s1923?.season, 1);

  const jpTitle = parseMessageBlock('マッスル.踊る稲妻（字幕版）.2015.1080p.AMZN.WEB-DL.mkv\nhttps://gdflix.dev/file/ijp2015');
  assert.equal(jpTitle?.title, 'マッスル 踊る稲妻'.normalize('NFC'));
  assert.equal(isJunkTitle('踊稲妻', 2015, true), true);

  // 5. Junk banners, non-video dumps, PC games & taglines rejected cleanly
  for (const junk of [
    'GD PACK',
    'MA WEBRIP',
    'HUBCLOUD UPLINKS',
    '#REQUESTED -DL',
    'Season-06 Added',
    'Introducing 4x4 Poster Scraper',
    '[Pre-Installed] Forza-Horizon-6',
    "Crunchyroll premium 51x Account's 26.09.2025.txt",
  ]) {
    assert.equal(isJunkTitle(junk), true, `expected junk for ${junk}`);
  }
  assert.equal(
    parseMessageBlock("Malli4U_Official x Crunchyroll premium 51x Account's 26.09.2025.txt\nhttps://gdflix.dev/file/acctdump"),
    null
  );
  assert.equal(
    pickBestTitleFromSources(
      ['1.43 IMAX VERSION!!', 'Sinners.2025.2160p.MA.WEB-DL.mkv'],
      2025
    )?.clean,
    'Sinners'
  );
  assert.equal(
    pickBestTitleFromSources(
      ['One of those rare films that stays with you long after the credits roll', 'Your.Name.2016.1080p.BluRay.mkv'],
      2016
    )?.clean,
    'Your Name'
  );
});

test('ignores bitrates and URL hashes during size extraction while recovering real GB/MB sizes across MediaInfo boxes', () => {
  const { extractSize, sanitizeExtractedSize, parseMessageBlock } = require('../utils/parser');
  const { extractExactSize } = require('../utils/filenameCleaner');

  // 1. Bitrates and channel-glued abbreviations are ignored in favor of true GB/MB sizes
  assert.equal(extractSize('┌ Video : 2160p H.264 ~7395Kb/s'), '');
  assert.equal(extractSize('34.5 Mbps'), '');
  assert.equal(extractSize('DD5.1 448 kb-s - DTS 5.1 1 510 kb-s'), '');
  assert.equal(extractSize('Avatar.The.Way.of.Water.2022.1080p.DDP.5.1.192Kb.H.264.mkv'), '');
  assert.equal(extractSize('Avatar.The.Way.of.Water.2022.1080p.DDP.5.1.192Kb.H.264.mkv [40.35GB]'), '40.35GB');
  assert.equal(
    extractSize('Scam 1992 S01 2160p (Hindi 448 kb/s) + (Tamil 256 kb/s) [42.81GB]'),
    '42.81GB'
  );
  assert.equal(extractExactSize('Movie.2160p.7395Kb/s.mkv - [7.08 GB]'), '7.08 GB');
  assert.equal(extractSize('https://gdflix.dev/pack/9MBoJQsY9M'), '');
  assert.equal(extractSize('Missing.2.2017.WEB-DL.en [76.33 KB]'), '76.33KB');

  // 2. Gargi (2022) & JeRiRipZ MediaInfo box with interleaved t.me links and ~Mb/s bitrates
  const gargi = parseMessageBlock([
    '📁 Gargi.2022.Tamil.2160p.SS.WEB-DL.DD+5.1.Atmos.H.264-JeRi.mkv',
    '┌ Video : 2160p H.264 ~7395Kb/s',
    '├ Audio : தமிழ் ATMOS 448Kb/s',
    '├ Duration : 02h 17m 04s',
    '├ Size : 7.08  GB',
    '└ User : Nasreen',
    'https://gdflix.dev/file/SjkKiO4UGgJta3T',
  ].join('\n'));
  assert.equal(gargi?.downloads?.[0]?.size, '7.08GB');

  const bkw = parseMessageBlock([
    '📁 Boy.Kills.World.2024.1080p.AMZN.WEB-DL.Tamil.DD+2.0.H.264-JeRi.mkv',
    '┌ Video : 1080p H.264 ~6.10 Mb/s',
    'https://t.me/JeRiRipZ',
    '├ Audio : Tamil DD+2.0 224Kb/s',
    'https://t.me/JeRiRipZ',
    '├ Duration : 01h 50m 35s',
    'https://t.me/JeRiRipZ',
    '├ Size : 4.71  GB',
    'https://t.me/JeRiRipZ',
    '└ User : ŦĦΔŁΔƤΔŦĦ¥',
    'https://t.me/JeRiRipZ',
    'https://gdflix.dev/file/HXACVZ4f65H1sg4',
    'https://katb.in/izesibafovo',
  ].join('\n'));
  assert.equal(bkw?.downloads?.length, 1);
  assert.equal(bkw?.downloads?.[0]?.size, '4.71GB');

  const iNobody = parseMessageBlock([
    '📁 I.Nobody.2026.1080p.JioHotStar.WEB-DL.Malayalam.DD+5.1.H.265-JeRi.mkv',
    '',
    '┌ Video : 1080p H.265 ~3.39 Mb/s',
    'https://t.me/JeRiRipZ',
    '├ Audio : Malayalam DD+5.1 192Kb/s',
    'https://t.me/JeRiRipZ',
    '├ Duration : 02h 46m 12s',
    'https://t.me/JeRiRipZ',
    '├ Size : 3.94  GB',
    'https://t.me/JeRiRipZ',
    '└ User : Slender',
    'https://gdflix.dev/file/GCnVt6PpzsIg3h3',
    'https://katb.in/otemuqifepa',
  ].join('\n'));
  assert.equal(iNobody?.downloads?.length, 1);
  assert.equal(iNobody?.downloads?.[0]?.size, '3.94GB');

  const lassie = parseMessageBlock('Lassie.(1954).S16.480p.AMZN.WEB-DL.AAC.H.264-LioN\nhttps://gdflix.dev/pack/9MBoJQsY9M');
  assert.equal(lassie?.downloads?.[0]?.size, '');

  // 3. sanitizeExtractedSize repairs stale MongoDB ExtractedLink values
  assert.equal(
    sanitizeExtractedSize('1.192KB', 'Avatar.2022.1080p.DDP.5.1.192Kb.mkv [40.35GB]'),
    '40.35GB'
  );
  assert.equal(
    sanitizeExtractedSize('7395KB', 'Gargi.2022.Tamil.2160p.SS.WEB-DL.DD+5.1.Atmos.H.264-JeRi.mkv'),
    ''
  );
  assert.equal(
    sanitizeExtractedSize('6.10Mb', 'Boy.Kills.World.2024.1080p.mkv'),
    ''
  );
  assert.equal(
    sanitizeExtractedSize('9MB', 'Lassie.S16.480p.WEB-DL.mkv'),
    ''
  );
  assert.equal(
    sanitizeExtractedSize('76.33KB', 'Missing.2.2017.WEB-DL.en [76.33 KB]'),
    '76.33KB'
  );
});
