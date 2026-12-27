'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { mergeSeriesDocuments } = require('../utils/seriesGrouping');

const root = path.join(__dirname, '..');

test('series grouping preserves and de-duplicates per-episode playback sources', () => {
  const grouped = mergeSeriesDocuments([
    {
      _id: 'series-a',
      title: 'Example Show',
      type: 'series',
      tmdbId: '123',
      downloads: [{
        season: 1,
        episode: 1,
        filename: 'Example.Show.S01E01.1080p.mkv',
        links: [{ url: 'https://download.example/file-a' }],
        playbackSources: [{ url: 'https://cdn.example/episode.m3u8', type: 'hls', continuityId: 's1e1' }]
      }]
    },
    {
      _id: 'series-b',
      title: 'Example Show',
      type: 'series',
      tmdbId: '123',
      downloads: [{
        season: 1,
        episode: 1,
        filename: 'Example.Show.S01E01.1080p.mkv',
        links: [{ url: 'https://download.example/file-b' }],
        playbackSources: [
          { url: 'https://cdn.example/episode.m3u8', type: 'hls', continuityId: 's1e1' },
          { url: 'https://backup.example/episode.m3u8', type: 'hls', continuityId: 's1e1' }
        ]
      }]
    }
  ]);

  assert.equal(grouped.downloads.length, 1);
  assert.deepEqual(
    grouped.downloads[0].playbackSources.map(source => source.url).sort(),
    ['https://backup.example/episode.m3u8', 'https://cdn.example/episode.m3u8']
  );
  assert.equal(grouped.downloads[0].links.length, 2);
});

test('series grouping also preserves title-level playback sources from secondary records', () => {
  const grouped = mergeSeriesDocuments([
    { _id: 'series-a', title: 'Grouped Show', type: 'series', tmdbId: '555', downloads: [] },
    {
      _id: 'series-b', title: 'Grouped Show', type: 'series', tmdbId: '555',
      playbackSources: [
        { url: 'https://cdn.example/show.m3u8', type: 'hls' },
        { url: 'https://backup.example/show.m3u8', type: 'hls' }
      ],
      downloads: []
    }
  ]);
  assert.deepEqual(
    grouped.playbackSources.map(source => source.url).sort(),
    ['https://backup.example/show.m3u8', 'https://cdn.example/show.m3u8']
  );
});

test('Content Manager has title-level and episode-level playback source controls', () => {
  const html = fs.readFileSync(path.join(root, 'public/admin/manager.html'), 'utf8');
  assert.match(html, /Movie \/ Title Playback Sources/);
  assert.match(html, /Episode \/ File Playback Sources/);
  assert.match(html, /addPlaybackSource\('movie'\)/);
  assert.match(html, /addPlaybackSource\('download'/);
  assert.match(html, /playbackSources: editMovieData\.playbackSources/);
  assert.match(html, /data-remove-source/);

  const inlineScripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1])
    .filter(script => script.trim());
  inlineScripts.forEach((script, index) => {
    assert.doesNotThrow(() => new vm.Script(script), 'inline admin script ' + index + ' must parse');
  });
});

test('Content Manager save route validates title and nested playback sources', () => {
  const route = fs.readFileSync(path.join(root, 'routes/import.js'), 'utf8');
  assert.match(route, /update\.playbackSources = normalizePlaybackSources\(update\.playbackSources\)/);
  assert.match(route, /cleanDownload\.playbackSources = normalizePlaybackSources\(download\.playbackSources \|\| \[\]\)/);
  assert.match(route, /download\.links\.length \|\| download\.playbackSources\.length/);
  assert.match(route, /const status = e instanceof TypeError \|\| e instanceof RangeError \? 400 : 500/);
});

test('Content Manager and Movie schema support explicit MKV playback sources', () => {
  const html = fs.readFileSync(path.join(root, 'public/admin/manager.html'), 'utf8');
  const model = fs.readFileSync(path.join(root, 'models/Movie.js'), 'utf8');
  const normalizer = fs.readFileSync(path.join(root, 'utils/playbackSources.js'), 'utf8');
  assert.match(html, /option value="mkv"/);
  assert.match(html, /MKV direct play needs a Cues index/);
  assert.match(html, /'mkv'\.includes|\['mp4', 'webm', 'mkv', 'hls', 'dash'\]/);
  assert.match(model, /enum: \['mp4', 'webm', 'mkv', 'hls', 'dash'\]/);
  assert.match(normalizer, /new Set\(\['mp4', 'webm', 'mkv', 'hls', 'dash'\]\)/);
});

test('MKV player exposes all embedded chapters alongside audio, video and subtitles', () => {
  const player = fs.readFileSync(path.join(root, 'public/js/xloop-player.js'), 'utf8');
  assert.match(player, /data-chapters/);
  assert.match(player, /getChaptersTracks\(\)/);
  assert.match(player, /getChaptersAsync\(language\)/);
  assert.match(player, /chapterSelect\.addEventListener\('change'/);
  assert.match(player, /video\.currentTime = chapter\.startTime/);
  assert.match(player, /audiotrackschanged/);
  assert.match(player, /textchanged/);
  assert.doesNotThrow(() => new vm.Script(player), 'chapter-enabled player must parse');
});

test('watch page exposes one title-level Stream button and keeps file selection inside the picker', () => {
  const watch = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'public/watch.html'), 'utf8');
  assert.match(watch, /id="wpStreamOpen"/);
  assert.match(watch, /openStreamFilePicker\(streamFileItems\)/);
  assert.match(watch, /function buildStreamFileItems\(/);
  assert.match(watch, /function startSelectedStream\(/);
  assert.match(watch, /wpStreamProvider/);
  assert.ok(watch.includes('fetch("/api/downloads/resolve"'), 'Stream picker should reuse the verified resolver API');
  assert.match(watch, /normalizeResolvedSources\(payload, link\.url, item\.filename\)/);
  assert.match(watch, /window\.XloopPlayer\.open\(/);
  assert.match(html, /id="wpStreamPicker"/);
  assert.match(html, /id="wpStreamStart"/);
  assert.doesNotMatch(watch, /data-resolve-play|dl-watch-btn|ep-watch-btn|data-xlp-play-episode/);
  assert.doesNotMatch(watch, /wpPlayConfiguredSource/);
  assert.doesNotThrow(() => new vm.Script(watch), 'watch.js must parse');
});

test('watch picker includes configured movie and per-file playback sources for series', () => {
  const watch = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
  assert.match(watch, /window\.XloopPlayer\.normalizeSources\(data\.playbackSources\)/);
  assert.match(watch, /download\.playbackSources/);
  assert.match(watch, /buildStreamFileItems\(downloads, playbackSources\)/);
  assert.match(watch, /seasonNumber|episodeLabel/);
  assert.match(watch, /window\.XloopPlayer\.open\(/);
  assert.doesNotMatch(watch, /data-xlp-play-episode/);
});

test('player controls use Cinejoy-style title overlay and 10-second seek buttons', () => {
  const player = fs.readFileSync(path.join(root, 'public/js/xloop-player.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public/css/xloop-player.css'), 'utf8');
  assert.match(player, /data-player-title/);
  assert.match(player, /data-rewind/);
  assert.match(player, /data-forward/);
  assert.match(player, /video\.currentTime = Math\.max\(0, \(video\.currentTime \|\| 0\) - 10\)/);
  assert.match(player, /data-chapters/);
  assert.match(css, /\.xlp-title-overlay/);
  assert.match(css, /Cinejoy\/Plyr-inspired/);
});

test('player recovers stalled streams with position restore, backup switching and manual retry', () => {
  const player = fs.readFileSync(path.join(root, 'public/js/xloop-player.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public/css/xloop-player.css'), 'utf8');
  assert.match(player, /bufferingGoal: 45/);
  assert.match(player, /rebufferingGoal: 8/);
  assert.match(player, /bufferBehind: 30/);
  assert.match(player, /startRecoveryWatchdog/);
  assert.match(player, /recoverStalledStream/);
  assert.match(player, /resumeAt: resumeAt, automatic: true/);
  assert.match(player, /previousSource === nextSource/);
  assert.doesNotMatch(player, /if \(state\.video\.readyState >= 3\) \{\s*state\.lastProgressAt = Date\.now\(\);/);
  assert.match(player, /data-retry/);
  assert.match(player, /stopRecoveryWatchdog\(state\)/);
  assert.match(css, /\.xlp-retry/);
  assert.doesNotThrow(() => new vm.Script(player), 'xloop-player.js must parse');
});
