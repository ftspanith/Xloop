'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { stripTrailingRipperTag, normalizeReleaseFilename } = require('../utils/filename-normalizer');

test('strips a trailing ripper/release-group tag after a recognizable release name', () => {
  assert.equal(stripTrailingRipperTag('Movie.Name.2024.1080p.WEB-DL.x264-TEAMX.mkv'), 'Movie.Name.2024.1080p.WEB-DL.x264.mkv');
  assert.equal(stripTrailingRipperTag('Dune.Part.Two.2024.2160p.BluRay.REMUX.HEVC-FLUX.mkv'), 'Dune.Part.Two.2024.2160p.BluRay.REMUX.HEVC.mkv');
  assert.equal(stripTrailingRipperTag('Movie.2024.1080p.WEB-DL.HEVC-GalaxyRG.mkv'), 'Movie.2024.1080p.WEB-DL.HEVC.mkv');
  assert.equal(stripTrailingRipperTag('Movie.Name.2024.1080p.WEB-DL.x264.PAHE.mkv'), 'Movie.Name.2024.1080p.WEB-DL.x264.mkv');
});

test('does not strip title hyphens or technical suffix tokens', () => {
  assert.equal(stripTrailingRipperTag('Spider-Man.2008.1080p.WEB-DL.x264.mkv'), 'Spider-Man.2008.1080p.WEB-DL.x264.mkv');
  assert.equal(stripTrailingRipperTag('Movie.2024.1080p.WEB-DL.mkv'), 'Movie.2024.1080p.WEB-DL.mkv');
  assert.equal(stripTrailingRipperTag('Movie.2024.1080p.WEB-DL.HEVC-Atmos.mkv'), 'Movie.2024.1080p.WEB-DL.HEVC-Atmos.mkv');
  assert.equal(stripTrailingRipperTag('Movie.2024.1080p.WEB-DL.HEVC.ENG.mkv'), 'Movie.2024.1080p.WEB-DL.HEVC.ENG.mkv');
  assert.equal(stripTrailingRipperTag('Movie.2024.1080p.NF.WEB-DL.HEVC.mkv'), 'Movie.2024.1080p.NF.WEB-DL.HEVC.mkv');
});

test('converts dotted and underscored filename words to spaces and keeps extension/decimal title', () => {
  assert.equal(normalizeReleaseFilename('Movie.Name.2024.1080p.WEB-DL.x264-TEAMX.mkv'), 'Movie Name 2024 1080p WEB-DL x264.mkv');
  assert.equal(normalizeReleaseFilename('2.0.2020.1080p.WEB-DL.x265-PAHE.mkv'), '2.0 2020 1080p WEB-DL x265.mkv');
  assert.equal(normalizeReleaseFilename('Movie.Name.2024.1080p.WEB-DL.x264.PAHE.mkv'), 'Movie Name 2024 1080p WEB-DL x264.mkv');
  assert.equal(normalizeReleaseFilename('Show_Name_S01E01_1080p_WEB-DL_HEVC.mkv'), 'Show Name S01E01 1080p WEB-DL HEVC.mkv');
  assert.equal(normalizeReleaseFilename('Movie.Name.2024.1080p.WEB-DL.H.264-TEAMX.mkv'), 'Movie Name 2024 1080p WEB-DL H.264.mkv');
});