'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  buildImportTitleCandidates,
  metadataResultsAgree,
} = require('../utils/import-title-metadata');
const { validatePosterUrl } = require('../utils/poster-validation');
const { parseMessageBlock } = require('../utils/parser');


test('series pack shorthand searches the Unstoppable with NBK catalogue title first', () => {
  const candidates = buildImportTitleCandidates({
    title: 'Unstoppable',
    rawTitle: 'UNSTOPPABLE S04 [E01 - 11] - Jani',
    packTitle: 'Unstoppable',
    isSeries: true,
    contentType: 'series',
    downloads: [{ filename: 'Unstoppable.2023.S04E01.1080p.WEB-DL.mkv' }],
  });

  assert.deepEqual(candidates, ['Unstoppable with NBK', 'Unstoppable']);
});

test('the Unstoppable with NBK alias is not applied to movie imports', () => {
  const candidates = buildImportTitleCandidates({
    title: 'Unstoppable',
    contentType: 'movie',
  });

  assert.deepEqual(candidates, ['Unstoppable']);
});

test('filename fallback cleans a noisy Operation Mole release into a searchable title', () => {
  const filename = 'O.M.Operation.Mole.Udhiram.The.Blood.Wood.2026.1080p.NF.WEB-DL.TEL-HIN-TAM-KAN-MAL.DDP5.1.H.264-ALiEN.mkv';
  const candidates = buildImportTitleCandidates({
    title: 'Video',
    rawTitle: filename,
    year: 2026,
    messageYear: 2026,
    downloads: [{ filename }],
  });

  assert.ok(candidates.length > 0);
  assert.equal(candidates[0], 'Operation Mole Udhiram The Blood Wood');
  assert.doesNotMatch(candidates.join(' '), /ALiEN|1080p|WEB-DL|DDP5\.1|H\.264/i);
});

test('best filename title outranks generic Telegram headings but preserves real title text', () => {
  const filename = 'The.Real.Film.2024.1080p.NF.WEB-DL.HEVC.mkv';
  const candidates = buildImportTitleCandidates({
    title: 'A Movie',
    rawTitle: filename,
    year: 2024,
    messageYear: 2024,
    downloads: [{ filename }],
  });

  assert.equal(candidates[0], 'The Real Film');
});

test('cross-provider metadata merge rejects conflicting IMDb identities', () => {
  assert.equal(metadataResultsAgree(
    { imdbId: 'tt0000001', title: 'Same Title', year: 2024, type: 'movie' },
    { imdbId: 'tt0000002', title: 'Same Title', year: 2024, type: 'movie' }
  ), false);
});

test('cross-provider metadata merge rejects remake-year and media-type conflicts', () => {
  assert.equal(metadataResultsAgree(
    { title: 'The Remake', year: 2024, type: 'movie' },
    { title: 'The Remake', year: 2010, type: 'movie' }
  ), false);
  assert.equal(metadataResultsAgree(
    { title: 'The Same Name', year: 2024, type: 'movie' },
    { title: 'The Same Name', year: 2024, type: 'series' }
  ), false);
});

test('matching cross-provider identities can enrich one another', () => {
  assert.equal(metadataResultsAgree(
    { imdbId: 'tt1234567', title: 'Example Film', year: 2024, type: 'movie' },
    { imdbId: 'tt1234567', title: 'Example Film', year: 2024, type: 'movie' }
  ), true);
  assert.equal(metadataResultsAgree(
    { title: 'Example Film', year: 2024, type: 'movie' },
    { title: 'Example Film', year: 2025, type: 'movie' }
  ), true);
});

test('poster validator trusts TMDB poster paths and rejects unrelated hosts', async () => {
  assert.equal(
    await validatePosterUrl('https://image.tmdb.org/t/p/w500/example.jpg'),
    'https://image.tmdb.org/t/p/w500/example.jpg'
  );
  assert.equal(
    await validatePosterUrl('https://unrelated.example/poster.jpg', async () => ({ status: 200, headers: { 'content-type': 'image/jpeg' } })),
    null
  );
});

test('poster validator upgrades approved Amazon poster URLs and rejects HTML responses', async () => {
  const poster = 'http://m.media-amazon.com/images/M/example.jpg';
  const valid = await validatePosterUrl(poster, async (url, options) => {
    assert.equal(url, 'https://m.media-amazon.com/images/M/example.jpg');
    assert.equal(options.timeout, 6000);
    return { status: 200, headers: { 'content-type': 'image/jpeg' } };
  });
  assert.equal(valid, 'https://m.media-amazon.com/images/M/example.jpg');

  const invalid = await validatePosterUrl(
    'https://m.media-amazon.com/images/M/not-an-image',
    async () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
  );
  assert.equal(invalid, null);
});

test('bulk importer uses multi-candidate title matching and guarded poster selection', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'import.js'), 'utf8');
  assert.match(source, /buildImportTitleCandidates\(parsed\)/);
  assert.match(source, /titleCandidates\.slice\(0, 4\)/);
  assert.match(source, /metadataResultsAgree\(tmdb, result, \{ isSeries \}\)/);
  assert.match(source, /validatePosterUrl\(finalMeta\.poster\)/);
  assert.match(source, /confidence:\s*meta\.confidence\s*\|\|\s*0/);
});


test('Telegram auto-import rejects conflicting OMDb identity before merging poster metadata', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'pipeline_full.js'), 'utf8');
  assert.match(source, /metadataResultsAgree\(tmdb, omdb, \{ isSeries: isSer \}\)/);
  assert.match(source, /omdb = null/);
  assert.match(source, /return validatePosterUrl\(url\)/);
  assert.match(source, /validatePosterUrl/);
});


test('real Operation Mole Telegram filename parses to a clean parent title and readable release filename', () => {
  const filename = 'O.M.Operation.Mole.Udhiram.The.Blood.Wood.2026.1080p.NF.WEB-DL.TEL-HIN-TAM-KAN-MAL.DDP5.1.H.264-ALiEN.mkv';
  const parsed = parseMessageBlock([
    filename + ' [12.68 GB]',
    'https://gdflix.dev/file/operation-mole-sample',
  ].join('\n'), 902, '2026-12-18');

  assert.ok(parsed);
  assert.equal(parsed.title, 'Operation Mole Udhiram The Blood Wood');
  assert.equal(parsed.downloads.length, 1);
  assert.equal(parsed.downloads[0].quality, '1080p');
  assert.equal(parsed.downloads[0].size, '12.68GB');
  assert.equal(parsed.downloads[0].filename, 'Operation Mole Udhiram The Blood Wood 2026 1080p NF WEB-DL TEL-HIN-TAM-KAN-MAL DDP5.1 H.264.mkv');
});


test('fetch-meta endpoint shares the bulk identity and poster-validation path', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'import.js'), 'utf8');
  const fetchMetaRoute = source.slice(
    source.indexOf("router.post('/fetch-meta'"),
    source.indexOf("router.post('/search-imdb'")
  );
  assert.match(fetchMetaRoute, /meta = await fetchMeta\(parsed, tmdbKey, omdbKey\)/);
  assert.match(fetchMetaRoute, /fetchMeta\(movieParsed, tmdbKey, omdbKey\)/);
  assert.match(fetchMetaRoute, /fetchMeta\(tvParsed, tmdbKey, omdbKey\)/);
  assert.match(fetchMetaRoute, /posterSources:\s+meta\.posterSources/);
  assert.match(source, /posterSources\.tmdb = finalMeta\.poster/);
  assert.match(source, /posterSources\.omdb = verifiedOmdbPoster/);
  assert.match(source, /posterSources\.imdb = verifiedPoster/);
  const posterSourcesDeclaration = source.indexOf('const posterSources = {');
  const omdbPosterAssignment = source.indexOf('posterSources.omdb = verifiedOmdbPoster');
  assert.ok(posterSourcesDeclaration >= 0 && posterSourcesDeclaration < omdbPosterAssignment,
    'poster source tracking must be initialized before the OMDb fallback can write to it');
});
