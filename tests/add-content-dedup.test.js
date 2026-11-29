'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const root = path.join(__dirname, '..');
const {
  normalizeTitleForMatch,
  scoreTitleSimilarity,
  sequelMarkersConflict,
  buildUrlMatchSignals,
  findBestDatabaseMatch,
} = require('../utils/nearTitleMatch');

test('nearTitleMatch matches punctuation, Roman numeral, article & compact spacing differences', () => {
  assert.ok(scoreTitleSimilarity('Dune Part 2', 'Dune: Part Two', { year: 2024, candidateYear: 2024 }).score >= 0.95);
  assert.ok(scoreTitleSimilarity('Spiderman No Way Home', 'Spider-Man: No Way Home', { year: 2021, candidateYear: 2021 }).score >= 0.95);
  assert.ok(scoreTitleSimilarity('Pushpa 2 The Rule', 'Pushpa 2: The Rule', { year: 2024, candidateYear: 2024 }).score >= 0.95);
  assert.ok(scoreTitleSimilarity('The Dark Knight', 'Dark Knight', { year: 2008, candidateYear: 2008 }).score >= 0.95);
  assert.ok(scoreTitleSimilarity('Lokah Chapter 1 Chandra', 'Lokah Chapter 1 : Chandra').score >= 0.95);
});

test('nearTitleMatch blocks false sequel and remake merges', () => {
  assert.equal(sequelMarkersConflict('Pushpa', 'Pushpa 2: The Rule'), true);
  assert.equal(sequelMarkersConflict('Pushpa 2', 'Pushpa 2: The Rule'), false);
  const s1 = scoreTitleSimilarity('Pushpa: The Rise', 'Pushpa 2: The Rule', { year: 2021, candidateYear: 2024 });
  assert.ok(s1.score < 0.7);
  const remake = scoreTitleSimilarity('Vikram', 'Vikram', { year: 2022, candidateYear: 1986 });
  assert.equal(remake.yearConflict, true);
  assert.ok(remake.score < 0.75);
});

test('nearTitleMatch detects existing DB card by rotated download URL or near title', async () => {
  const docs = [
    {
      _id: 'doc-dune2',
      title: 'Dune: Part Two',
      year: 2024,
      type: 'movie',
      tmdbId: '693134',
      downloads: [
        {
          quality: '1080p',
          size: '2.5GB',
          links: [{ host: 'GDFlix', url: 'https://gdflix.dev/file/AbCdEfGhIj1234' }],
        },
      ],
    },
  ];
  const mockModel = {
    async findOne() { return null; },
    find(filter) {
      return {
        select() { return this; },
        sort() { return this; },
        limit() { return this; },
        then(resolve) {
          const json = JSON.stringify(filter, (_k, v) => v instanceof RegExp ? v.source : v);
          const matched = json.includes('downloads.links.url') || /dune/i.test(json) ? docs : [];
          resolve(matched);
        },
      };
    },
  };

  // Rotated TLD URL matches existing card regardless of title text
  const byUrl = await findBestDatabaseMatch(mockModel, {
    title: 'Completely Different Uploader Alias',
    urls: ['https://new9.gdflix.cfd/file/AbCdEfGhIj1234'],
  });
  assert.equal(byUrl.best?._id, 'doc-dune2');
  assert.equal(byUrl.matchReason, 'urlMatch');

  // Near-title lookup finds existing card despite colon / Part 2 vs Part Two
  const byTitle = await findBestDatabaseMatch(mockModel, {
    title: 'Dune Part 2',
    year: 2024,
    type: 'movie',
    expectedTypes: 'movie',
  });
  assert.equal(byTitle.best?._id, 'doc-dune2');
  assert.ok(byTitle.score >= 0.95);
});

test('/api/import/bulk updates existing near-title DB card and preserves multi-variant Telegram paste without duplicating', async () => {
  const existingDoc = {
    _id: 'existing-pushpa-2',
    title: 'Pushpa 2: The Rule',
    year: 2024,
    type: 'movie',
    tmdbId: '',
    downloads: [
      {
        quality: '1080p',
        size: '2.31GB',
        codec: 'H.264',
        filename: 'Pushpa 2 The Rule (2024) 1080p x264.mkv',
        links: [{ host: 'GDFlix', url: 'https://gdflix.dev/file/OldVariant111', isFast: true }],
      },
    ],
    telegramMessageIds: [],
    set(key, val) { this[key] = val; },
    async save() { this._savedCount = (this._savedCount || 0) + 1; return this; },
  };

  let createdCount = 0;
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
    async create() { createdCount++; return { _id: 'unexpected-new' }; },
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
    if (request === 'axios') return { get: async () => { throw new Error('offline test'); } };
    if (request === '../models/Movie') return mockMovieModel;
    if (request === '../utils/tmdbSearch') return { searchTMDB: async () => null, searchOMDB: async () => null, stringSimilarity: () => 1 };
    if (request === '../pipeline_full') return {
      recomputeAggregates(doc) { doc.formats = [...new Set((doc.downloads || []).map(d => d.quality))]; },
      shouldSplitMetadataIdentity: () => false,
      buildTrustedMetadataUpdate: () => ({}),
    };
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

  const telegramPaste = [
    'Pushpa 2 The Rule (2024)',
    '',
    'Pushpa.2.The.Rule.2024.2160p.WEB-DL.HEVC.mkv - [12.4 GB]',
    'GDFlix:',
    'https://gdflix.dev/file/New4KLink999',
    'HubCloud:',
    'https://hubcloud.one/file/New4KMirror888',
    '',
    'Pushpa.2.The.Rule.2024.720p.WEB-DL.x264.mkv - [1.2 GB]',
    'https://gdflix.dev/file/New720Link777',
  ].join('\n');

  let statusCode = 200;
  let body;
  await bulkHandler(
    { body: { messages: [{ id: 505, text: telegramPaste }] } },
    { status(c) { statusCode = c; return this; }, json(b) { body = b; return this; } }
  );

  assert.equal(statusCode, 200);
  assert.equal(createdCount, 0, 'Must NOT create duplicate card for existing near-title DB entry');
  assert.ok(body.updatedCount >= 1, 'Existing card must be updated');
  assert.equal(body.successCount, 0);
  const allUrls = existingDoc.downloads.flatMap(d => (d.links || []).map(l => l.url));
  assert.ok(allUrls.includes('https://gdflix.dev/file/OldVariant111'));
  assert.ok(allUrls.includes('https://gdflix.dev/file/New4KLink999'));
  assert.ok(allUrls.includes('https://hubcloud.one/file/New4KMirror888'));
  assert.ok(allUrls.includes('https://gdflix.dev/file/New720Link777'));
});

test('Unified Add Content UI and cleaner-autopaste remove JSON format and separate Add Movie / Series links', () => {
  const addHtml = fs.readFileSync(path.join(root, 'public/admin/add-movie.html'), 'utf8');
  const addSeriesHtml = fs.readFileSync(path.join(root, 'public/admin/add-series.html'), 'utf8');
  const autopasteJs = fs.readFileSync(path.join(root, 'public/js/cleaner-autopaste.js'), 'utf8');

  // Unified page has Auto-Detect, Movie, Series, Anime modes and zero JSON textarea
  assert.match(addHtml, /data-type="auto"/);
  assert.match(addHtml, /data-type="series"/);
  assert.match(addHtml, /data-type="anime"/);
  assert.doesNotMatch(addHtml, /downloadsJson|JSON Format/i);
  assert.match(addHtml, /cleanManualBoxToRows|cleanManualTitleAndCheck/);

  // Redirect page keeps working without full old duplicate form
  assert.match(addSeriesHtml, /add-movie\.html\?type=series/);

  // Auto-paste removes all JSON UI prompts and distracting emoji icons
  assert.doesNotMatch(autopasteJs, /Clean & Preview JSON|Copy JSON|Fill Form & JSON|View XLOOP JSON Array|JSON ready!/i);
  assert.doesNotMatch(addHtml, /[⚡📋✦🎬📺🌸✏✨]/);
  assert.doesNotMatch(autopasteJs, /[⚡📋✦🎬📺🌸✏✨]/);
  assert.match(autopasteJs, /checkNearMatches/);
  assert.match(autopasteJs, /Clean & Check/);

  // Sidebars use unified "+ Add Content" instead of separate "+ Add Movie" / "+ Add Series"
  const adminPages = [
    'add-manual.html', 'add-movie.html', 'bulk-import.html', 'cleaner.html',
    'collection.html', 'dashboard.html', 'fix-posters.html', 'localhost.html',
    'orchestrator.html', 'scraper.html',
  ];
  for (const page of adminPages) {
    const html = fs.readFileSync(path.join(root, 'public/admin', page), 'utf8');
    assert.ok(html.includes('+ Add Content'), `${page} sidebar should link to unified + Add Content`);
    assert.equal(html.includes('+ Add Series'), false, `${page} sidebar should not split + Add Series`);
  }
});
