'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compatibleType, selectExistingMovie } = require('../utils/import-matching');

test('series and anime can share a parent record, movies cannot', () => {
  assert.equal(compatibleType('anime', 'series'), true);
  assert.equal(compatibleType('series', 'anime'), true);
  assert.equal(compatibleType('movie', 'series'), false);
  assert.equal(compatibleType('series', 'movie'), false);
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
