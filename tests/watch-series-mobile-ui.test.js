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

test('watch page shows seasons first and only renders episode buttons after a season tap', () => {
  assert.ok(watch.includes('let currentSeason = null'));
  const initialStart = watch.indexOf('// Initial page load intentionally shows seasons only');
  const tmdbRefreshStart = watch.indexOf('fetch(`/api/series/${id}/tmdb-data`', initialStart);
  assert.ok(initialStart >= 0 && tmdbRefreshStart > initialStart);
  const initialRender = watch.slice(initialStart, tmdbRefreshStart);
  assert.ok(initialRender.includes('renderSeasons()'));
  assert.ok(initialRender.includes('episodeGrid.innerHTML ='));
  assert.equal(initialRender.includes('renderEpisodes()'), false);
  // A background count refresh may re-render only when the user has already
  // selected a season; the initial no-selection state remains episode-free.
  assert.match(watch, /if \(currentSeason != null\) renderEpisodes\(\)/);

  const selectStart = watch.indexOf('window.selectSeason = (s)');
  const selectEnd = watch.indexOf('window.selectSeasonPack', selectStart);
  const selectSeason = watch.slice(selectStart, selectEnd);
  assert.ok(selectSeason.includes("classList.add('season-selected')"));
  assert.ok(selectSeason.includes('renderEpisodes()'));
});

test('episode heading, pack and episode buttons stay hidden before season selection', () => {
  assert.ok(css.includes('#episodeSection:not(.season-selected) .wp-episodes-header'));
  assert.ok(css.includes('#episodeSection:not(.season-selected) #episodeGrid'));
  assert.ok(css.includes('episodeSection.season-selected'));
});

test('mobile cinematic hero retains its original height and metadata area', () => {
  assert.ok(css.includes('min-height: 82svh'));
  assert.equal(css.includes('min-height: 0;'), false);
  assert.ok(css.includes('padding: 0 18px 30px !important'));
});

test('mobile watch layout has separated episode header actions, compact season grid and bottom safe area', () => {
  assert.ok(html.includes('wp-episodes-heading'));
  assert.ok(html.includes('wp-episodes-actions'));
  assert.ok(html.includes('wp-season-episode-status'));
  assert.ok(css.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'));
  assert.ok(css.includes('padding-bottom: calc(118px + env(safe-area-inset-bottom))'));
  assert.ok(css.includes('min-height: 82svh'));
  assert.ok(css.includes('season-pack-badge'));
});
