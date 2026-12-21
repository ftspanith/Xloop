'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const importRoute = fs.readFileSync(path.join(__dirname, '../routes/import.js'), 'utf8');
const { compatibleType, isSafeMetadataRefresh, selectExistingMovie, mergeDownloadVariants, sameFileVariant } = require('../utils/import-matching');

test('series and anime can share a parent record, movies cannot', () => {
  assert.equal(compatibleType('anime', 'series'), true);
  assert.equal(compatibleType('series', 'anime'), true);
  assert.equal(compatibleType('movie', 'series'), false);
  assert.equal(compatibleType('series', 'movie'), false);
});

test('reviewed Cloud Link metadata can refresh a stale same-series identity', () => {
  const existing = { title: 'Unstoppable', type: 'series', year: 2020, tmdbId: '99385' };
  const incoming = {
    title: 'Unstoppable',
    type: 'series',
    year: 2021,
    tmdbId: '154823',
    refreshMetadata: true,
  };
  assert.equal(isSafeMetadataRefresh(existing, incoming), true);
});

test('reviewed metadata refresh rejects title, media-type, year and unreviewed mismatches', () => {
  const existing = { title: 'Unstoppable', type: 'series', year: 2020 };
  assert.equal(isSafeMetadataRefresh(existing, { title: 'Unstoppable', type: 'movie', year: 2021, refreshMetadata: true }), false);
  assert.equal(isSafeMetadataRefresh(existing, { title: 'Unstoppable 2', type: 'series', year: 2021, refreshMetadata: true }), false);
  assert.equal(isSafeMetadataRefresh(existing, { title: 'Unstoppable', type: 'series', year: 2010, refreshMetadata: true }), false);
  assert.equal(isSafeMetadataRefresh(existing, { title: 'Unstoppable', type: 'series', year: 2021 }), false);
});

test('TMDB identity takes priority over title ambiguity', () => {
  const first = { tmdbId: '100', title: 'Dune', year: 1984, type: 'movie' };
  const second = { tmdbId: '200', title: 'Dune', year: 2021, type: 'movie' };
  assert.equal(selectExistingMovie([first, second], { tmdbId: '200', year: 2021, type: 'movie' }), second);
});

test('known year only matches the exact year and compatible type', () => {
  const oldFilm = { title: 'Dune', year: 1984, type: 'movie' };
  const newFilm = { title: 'Dune', year: 2021, type: 'movie' };
  assert.equal(selectExistingMovie([oldFilm, newFilm], { year: 2021, type: 'movie' }), newFilm);
  assert.equal(selectExistingMovie([oldFilm, newFilm], { year: 2024, type: 'movie' }), null);
  assert.equal(selectExistingMovie([oldFilm], { year: 1984, type: 'series' }), null);
});

test('unknown year refuses ambiguous same-title remakes', () => {
  const candidates = [
    { title: 'Dune', year: 1984, type: 'movie' },
    { title: 'Dune', year: 2021, type: 'movie' },
  ];
  assert.equal(selectExistingMovie(candidates, { type: 'movie' }), null);
});

test('unknown year requires a verified TMDB identity even when only one title candidate exists', () => {
  const only = { title: 'Arrival', year: 2016, type: 'movie', tmdbId: '329865' };
  assert.equal(selectExistingMovie([only], { type: 'movie' }), null);
  assert.equal(selectExistingMovie([only], { type: 'series' }), null);
  assert.equal(selectExistingMovie([only], { type: 'movie', tmdbId: '329865' }), only);
});


test('IMDb identity is accepted only for a compatible content type', () => {
  const series = { title: 'Example', imdbId: 'tt1234567', type: 'series' };
  assert.equal(selectExistingMovie([series], { imdbId: 'tt1234567', type: 'series' }), series);
  assert.equal(selectExistingMovie([series], { imdbId: 'tt1234567', type: 'movie' }), null);
});

test('mergeDownloadVariants adds a new mirror even when an earlier mirror already exists', () => {
  const existing = [{ quality: '1080p', size: '1.5 GB', filename: 'Film.2024.1080p.WEB-DL.mkv',
    links: [{ host: 'GDFlix', url: 'https://gdflix.dev/file/ABC?token=one' }] }];
  const result = mergeDownloadVariants(existing, [{
    quality: '1080p', size: '1.5 GB', filename: 'Film.2024.1080p.WEB-DL.mkv',
    links: [
      { host: 'GDFlix', url: 'https://gdflix.to/file/ABC?token=one' },
      { host: 'HubCloud', url: 'https://hubcloud.foo/file/XYZ?token=two' },
    ],
  }]);
  assert.equal(result.addedLinks, 1);
  assert.equal(result.addedVariants, 0);
  assert.equal(existing[0].links.length, 2);
  assert.equal(existing[0].links[1].url, 'https://hubcloud.one/file/XYZ?token=two');
});

test('mergeDownloadVariants does not merge different filenames or episodes', () => {
  const existing = [{ quality: '1080p', size: '1 GB', filename: 'Film.S01E01.mkv',
    season: 1, episode: 1, links: [{ url: 'https://files.example/one' }] }];
  const result = mergeDownloadVariants(existing, [{
    quality: '1080p', size: '1 GB', filename: 'Film.S01E02.mkv',
    season: 1, episode: 2, links: [{ url: 'https://files.example/two' }],
  }]);
  assert.equal(result.addedVariants, 1);
  assert.equal(existing.length, 2);
});


test('variant matcher refuses one-sided filenames and weak size-only matches', () => {
  assert.equal(sameFileVariant(
    { quality: '1080p', size: '1.5 GB', filename: 'Film.1080p.mkv', codec: 'x265' },
    { quality: '1080p', size: '1.5 GB', filename: '', codec: 'x265' }
  ), false);
  assert.equal(sameFileVariant(
    { quality: '1080p', size: '1.5 GB', filename: '', codec: '', hdr: '', audio: '', language: '' },
    { quality: '1080p', size: '1.5 GB', filename: '', codec: '', hdr: '', audio: '', language: '' }
  ), false);
});

test('manual add uses operator-supplied TMDB and IMDb IDs for matching and creation', () => {
  assert.ok(importRoute.includes("const tmdbId = meta.tmdbId || requestedTmdbId || ''"));
  assert.ok(importRoute.includes("const imdbId = meta.imdbId || requestedImdbId || ''"));
  assert.ok(importRoute.includes('tmdbId, imdbId, title: finalTitle'));
  assert.ok(importRoute.includes("tmdbId: tmdbId || ''"));
  assert.ok(importRoute.includes("imdbId: imdbId || ''"));
});

test('content-manager updates normalize and filter download URLs before saving', () => {
  assert.ok(importRoute.includes('normalizeDownloadUrl(link && link.url)'));
  assert.ok(importRoute.includes('isBareDomainUrl(url) || isJunkDownloadUrl(url)'));
  assert.ok(importRoute.includes('await movie.save()'));
  assert.ok(importRoute.includes('recomputeAggregates(movie)'));
});

test('manual import honors the selected movie, series or anime type over metadata guesses', () => {
  assert.ok(importRoute.includes("const rawRequestedType = String(contentType || type || (isSeries ? 'series' : 'movie')).toLowerCase()"));
  assert.ok(importRoute.includes("const requestedType = ['tv', 'tvshow'].includes(rawRequestedType) ? 'series' : rawRequestedType"));
  assert.ok(importRoute.includes("const finalType = ['movie', 'series', 'anime'].includes(requestedType)"));
  assert.ok(importRoute.includes("['series', 'anime'].includes(meta.type) ? meta.type : 'movie'"));
});
