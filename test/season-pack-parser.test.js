'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detectSeasonPack, parseMessageBlock, parseManualInput, detectContentType, cleanTitleForApi, normalizeQuality } = require('../utils/parser');

test('detects explicit season ranges in Season and Sxx-Syy forms', () => {
  assert.deepEqual(detectSeasonPack('Show Name Season 1-5 Complete'), {
    isSeasonPack: true, seasonStart: 1, seasonEnd: 5,
  });
  assert.deepEqual(detectSeasonPack('Show.Name.S01-S05.1080p.WEB-DL'), {
    isSeasonPack: true, seasonStart: 1, seasonEnd: 5,
  });
  assert.deepEqual(detectSeasonPack('Show S01 to S05 Complete'), {
    isSeasonPack: true, seasonStart: 1, seasonEnd: 5,
  });
});

test('detects a single-season episode-range pack such as S04 [E01 - 11]', () => {
  assert.deepEqual(detectSeasonPack('UNSTOPPABLE S04 [E01 - 11] - Jani [15.77GB]'), {
    isSeasonPack: true, seasonStart: 4, seasonEnd: 4,
  });
});

test('detects complete series and explicit season packs without inventing a range', () => {
  assert.deepEqual(detectSeasonPack('The Complete Series 1080p'), {
    isSeasonPack: true, seasonStart: null, seasonEnd: null,
  });
  assert.equal(detectSeasonPack('Show S02E03 1080p').isSeasonPack, false);
});

test('parseMessageBlock carries season-pack identity into its download entries', () => {
  const parsed = parseMessageBlock(
    'The Last Kingdom Complete Series\n1080p WEB-DL\nhttps://gdflix.dev/file/season-pack-123',
    901
  );
  assert.ok(parsed);
  assert.equal(parsed.contentType, 'series');
  assert.equal(parsed.isSeasonPack, true);
  assert.equal(parsed.downloads[0].isSeasonPack, true);
});

test('manual filename parsing retains season-pack identity', () => {
  const parsed = parseManualInput('The Last Kingdom S01-S05 Complete 1080p WEB-DL');
  assert.equal(parsed.type, 'series');
  assert.equal(parsed.isSeasonPack, true);
  assert.equal(parsed.seasonStart, 1);
  assert.equal(parsed.seasonEnd, 5);
});

test('classifies TV shows and television series as series content', () => {
  assert.equal(detectContentType('The Bear TV Show'), 'series');
  assert.equal(detectContentType('Example Television Series'), 'series');
});

test('poster API title cleaning removes pack and TV-show descriptors', () => {
  assert.equal(cleanTitleForApi('Stranger.Things.Complete.Series.S01-S05.1080p.WEB-DL'), 'Stranger Things');
  assert.equal(cleanTitleForApi('The Bear TV Show 2022 1080p WEB-DL', 2022), 'The Bear');
});

test('BluRay and Remux releases use source tiers instead of being mislabeled as generic HD resolutions', () => {
  assert.equal(normalizeQuality('Film.2024.1080p.BluRay.x264'), 'BluRay');
  assert.equal(normalizeQuality('Film.BD50'), 'BluRay');
  assert.equal(normalizeQuality('Film.BD25'), 'BluRay');
  assert.equal(normalizeQuality('Film.1080p.BluRay.REMUX'), 'BluRay REMUX');
  assert.equal(normalizeQuality('Film.2160p.BluRay.REMUX'), '4K BluRay REMUX');
  assert.equal(normalizeQuality('Film.2160p.WEB-DL'), '4K');
  assert.equal(normalizeQuality('Film.1080p.WEB-DL'), '1080p');
});
