'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const watch = fs.readFileSync(path.join(root, 'public', 'js', 'watch.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public', 'watch.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'watch-performance.css'), 'utf8');

const helperStart = watch.indexOf('function inferSeasonPackEpisodeCount(');
const helperEnd = watch.indexOf("document.addEventListener('DOMContentLoaded'", helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'season pack helpers are defined before page initialization');
const helpers = vm.runInNewContext(
  watch.slice(helperStart, helperEnd) +
  '\n({ inferSeasonPackEpisodeCount, getSeasonEpisodeAvailability });'
);

test('season pack filenames expose their actual episode range', () => {
  assert.equal(helpers.inferSeasonPackEpisodeCount({
    filename: 'Unstoppable.S01.E01-E11.1080p.AHA.WEB-DL.Telugu.mkv'
  }), 11);
  assert.equal(helpers.inferSeasonPackEpisodeCount({
    filename: 'Unstoppable.S02.E01-E13.1080p.AHA.WEB-DL.Telugu.mkv'
  }), 13);
  assert.equal(helpers.inferSeasonPackEpisodeCount({
    filename: 'Unstoppable.S03.E01-E03.1080p.AHA.WEB-DL.Telugu.mkv'
  }), 3);
  assert.equal(helpers.inferSeasonPackEpisodeCount({
    filename: 'Unstoppable.S04.E01-E09.1080p.AHA.WEB-DL.Telugu.mkv'
  }), 9);
});

test('season availability counts pack-only episodes without presenting them as individual links', () => {
  const s1 = helpers.getSeasonEpisodeAvailability({
    tmdbCount: 10,
    eps: {},
    packs: [{ filename: 'Unstoppable.S01.E01-E11.mkv' }]
  });
  assert.equal(s1.individualCount, 0);
  assert.equal(s1.packEpisodeCount, 11);
  assert.equal(s1.availableCount, 11);
  assert.equal(s1.totalCount, 11);
  assert.equal(s1.hasPack, true);

  const s4 = helpers.getSeasonEpisodeAvailability({
    tmdbCount: 10,
    eps: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [i + 1, {}])),
    packs: [{ filename: 'Unstoppable.S04.E01-E09.mkv' }]
  });
  assert.equal(s4.individualCount, 11);
  assert.equal(s4.packEpisodeCount, 9);
  assert.equal(s4.availableCount, 11);
  assert.equal(s4.totalCount, 11);
});

test('watch page defaults to the newest season with individual episode links', () => {
  const start = watch.indexOf('let currentSeason = sortedSeasons[sortedSeasons.length - 1]');
  const end = watch.indexOf('let activeEpKey', start);
  assert.ok(start >= 0 && end > start);
  const selection = watch.slice(start, end);
  assert.ok(selection.includes('[...sortedSeasons].reverse()'));
  assert.ok(selection.includes('Object.keys(seasons[s].eps).length > 0'));
  assert.ok(selection.includes('seasons[s].packs.length > 0'));
});

test('mobile watch layout has separated episode header actions, compact season grid and bottom safe area', () => {
  assert.ok(html.includes('wp-episodes-heading'));
  assert.ok(html.includes('wp-episodes-actions'));
  assert.ok(html.includes('wp-season-episode-status'));
  assert.ok(css.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'));
  assert.ok(css.includes('padding-bottom: calc(118px + env(safe-area-inset-bottom))'));
  assert.ok(css.includes('min-height: 0'));
  assert.ok(css.includes('season-pack-badge'));
});
