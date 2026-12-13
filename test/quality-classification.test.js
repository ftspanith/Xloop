'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeQuality } = require('../utils/parser');
const { recomputeAggregates } = require('../pipeline_full');

test('BluRay source overrides a generic 1080p quality label', () => {
  assert.equal(normalizeQuality('Film.2024.1080p.BluRay.x264'), 'BluRay');
  assert.equal(normalizeQuality('Film.BD50'), 'BluRay');
  assert.equal(normalizeQuality('Film.BD25'), 'BluRay');
});

test('Remux and 4K BluRay retain their higher source/resolution labels', () => {
  assert.equal(normalizeQuality('Film.1080p.BluRay.REMUX'), 'BluRay REMUX');
  assert.equal(normalizeQuality('Film.2160p.BluRay.REMUX'), '4K BluRay REMUX');
  assert.equal(normalizeQuality('Film.2160p.BluRay'), '4K BluRay');
  assert.equal(normalizeQuality('Film.2160p.WEB-DL'), '4K');
  assert.equal(normalizeQuality('Film.1080p.WEB-DL'), '1080p');
});

test('database aggregate ordering recognizes Remux and BluRay quality tiers', () => {
  const movie = {
    downloads: [
      { quality: '1080p', size: '2 GB' },
      { quality: '4K', size: '8 GB' },
      { quality: 'BluRay', size: '12 GB' },
      { quality: 'BluRay REMUX', size: '28 GB' },
    ],
  };
  recomputeAggregates(movie);
  assert.deepEqual(movie.downloads.map(item => item.quality), [
    'BluRay REMUX', '4K', 'BluRay', '1080p',
  ]);
  assert.equal(movie.quality, 'BluRay REMUX');
  assert.deepEqual(movie.formats, ['BluRay REMUX', '4K', 'BluRay', '1080p']);
});
