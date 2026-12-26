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

test('Content Manager, schema, and source normalizer accept MKV playback sources', () => {
  const html = fs.readFileSync(path.join(root, 'public/admin/manager.html'), 'utf8');
  const model = fs.readFileSync(path.join(root, 'models/Movie.js'), 'utf8');
  const normalizer = fs.readFileSync(path.join(root, 'utils/playbackSources.js'), 'utf8');
  assert.match(html, /option value="mkv"/);
  assert.match(html, /pathname\.endsWith\('\.mkv'\)/);
  assert.match(html, /'mkv'\.includes|\['mp4', 'webm', 'mkv', 'hls', 'dash'\]/);
  assert.match(model, /enum: \['mp4', 'webm', 'mkv', 'hls', 'dash'\]/);
  assert.match(normalizer, /new Set\(\['mp4', 'webm', 'mkv', 'hls', 'dash'\]\)/);
});

test('MKV player uses Shaka experimental parser and provides multi-track controls', () => {
  const player = fs.readFileSync(path.join(root, 'public/js/xloop-player.js'), 'utf8');
  assert.match(player, /shaka-player@5\.4\.0\/dist\/shaka-player\.experimental\.js/);
  assert.match(player, /source\.type === 'mkv' \? 'video\/x-matroska'/);
  for (const marker of ['data-audio', 'data-video', 'data-subtitles', 'data-chapters']) {
    assert.ok(player.includes(marker), 'missing player control ' + marker);
  }
  assert.match(player, /getAudioTracks\(\)/);
  assert.match(player, /selectAudioTrack\(track\)/);
  assert.match(player, /getVideoTracks\(\)/);
  assert.match(player, /selectVideoTrack\(track, true\)/);
  assert.match(player, /getTextTracks\(\)/);
  assert.match(player, /selectTextTrack\(choice\.track\)/);
  assert.match(player, /selectTextTrack\(null\)/);
  assert.match(player, /getChaptersTracks\(\)/);
  assert.match(player, /getChaptersAsync\(language\)/);
  assert.doesNotThrow(() => new vm.Script(player), 'MKV player must parse');
});

test('watch download rows expose resolver-backed Play only for eligible file links and use the resolver endpoint', () => {
  const watch = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
  assert.match(watch, /data-resolve-play/);
  assert.ok(watch.includes("fetch('/api/downloads/resolve'"), 'Play should reuse the existing resolver API');
  assert.match(watch, /normalizeResolvedSources\(payload, originalUrl\)/);
  assert.match(watch, /!row\.isSeasonPack/);
  assert.match(watch, /isSeriesDownloadList \|\| Number\(row\.episode\) > 0/);
  assert.match(watch, /range-enabled MP4\/WebM\/MKV stream/);
  assert.match(watch, /data-play-audio-info/);
  assert.match(watch, /source\.audioInfo = button\.dataset\.playAudioInfo/);
  assert.match(watch, /Matroska cues and browser-supported codecs/);
  assert.match(watch, /window\.XloopPlayer\.open\(/);
  assert.doesNotThrow(() => new vm.Script(watch), 'watch.js must parse');
});

test('watch page opens configured movie and episode sources, never download-host links', () => {
  const watch = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
  assert.match(watch, /window\.XloopPlayer\.normalizeSources\(data\.playbackSources\)/);
  assert.match(watch, /record\.playbackSources/);
  assert.match(watch, /window\.XloopPlayer\.open\(/);
  assert.match(watch, /data-xlp-play-episode/);
});
