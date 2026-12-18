'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMissingMetadataUpdate } = require('../utils/extractedLinkMerge');

test('fills missing extraction metadata without replacing complete values', () => {
  const existing = {
    title: 'Robo',
    year: 2010,
    size: '',
    quality: 'HD',
    codec: '',
    language: 'Telugu',
    releaseType: 'Original',
    isRepack: false,
    audioTracks: [],
  };
  const incoming = {
    title: 'Robot (2019)',
    year: 2019,
    size: '2.4GB',
    quality: '1080p',
    codec: 'HEVC',
    language: 'Hindi',
    releaseType: 'Repack',
    isRepack: true,
    audioTracks: [{ codec: 'AAC', channels: '2.0', language: 'Hindi' }, { codec: 'DDP', channels: '5.1', language: 'English' }],
  };
  const update = buildMissingMetadataUpdate(existing, incoming);
  assert.deepEqual(update, {
    size: '2.4GB',
    quality: '1080p',
    codec: 'HEVC',
    isRepack: true,
    releaseType: 'Repack',
    audioTracks: incoming.audioTracks,
  });
});

test('does not downgrade multi-audio, quality, language, or populated media fields', () => {
  const existing = {
    title: 'Example',
    rawTitle: 'Example 2022',
    year: 2022,
    size: '4.8GB',
    quality: '1080p',
    codec: 'HEVC',
    language: 'Telugu, English',
    languageType: 'Dual',
    languageCount: 2,
    isRepack: true,
    isIMAX: true,
    releaseType: 'Repack',
    audioTracks: [{ codec: 'AAC', channels: '2.0', language: 'Telugu' }, { codec: 'DDP', channels: '5.1', language: 'English' }],
  };
  const incoming = {
    title: 'Example',
    rawTitle: 'Example 2022',
    year: 2021,
    size: '3GB',
    quality: '720p',
    codec: 'H.264',
    language: 'Hindi',
    languageType: 'Single',
    languageCount: 1,
    isRepack: false,
    isIMAX: false,
    releaseType: 'Original',
    audioTracks: [{ codec: 'AAC', channels: '2.0', language: 'Hindi' }],
  };
  assert.deepEqual(buildMissingMetadataUpdate(existing, incoming), {});
});

test('promotes Single to Dual/Multi and fills the original date only when it is missing', () => {
  const update = buildMissingMetadataUpdate(
    { languageType: 'Single', languageCount: 1, date: '', isSeries: false },
    { languageType: 'Dual', languageCount: 2, date: '2026-11-24T08:00:00Z', isSeries: true }
  );
  assert.deepEqual(update, {
    date: '2026-11-24T08:00:00Z',
    isSeries: true,
    languageType: 'Dual',
    languageCount: 2,
  });
});

test('replaces stale corrupted bitrate/URL-hash sizes without touching valid file sizes', () => {
  assert.deepEqual(
    buildMissingMetadataUpdate(
      { size: '7395KB', filename: 'Gargi.2022.Tamil.2160p.SS.WEB-DL.DD+5.1.Atmos.H.264-JeRi.mkv' },
      { size: '7.08GB', filename: 'Gargi.2022.Tamil.2160p.SS.WEB-DL.DD+5.1.Atmos.H.264-JeRi.mkv' }
    ),
    { filename: 'Gargi 2022 Tamil 2160p SS WEB-DL DD+5 1 Atmos H.264.mkv', size: '7.08GB' }
  );
  assert.deepEqual(
    buildMissingMetadataUpdate(
      { size: '6.10Mb', filename: 'Boy.Kills.World.2024.1080p.AMZN.WEB-DL.Tamil.DD+2.0.H.264-JeRi.mkv' },
      { size: '4.71GB', filename: 'Boy.Kills.World.2024.1080p.AMZN.WEB-DL.Tamil.DD+2.0.H.264-JeRi.mkv' }
    ),
    { filename: 'Boy Kills World 2024 1080p AMZN WEB-DL Tamil DD+2 0 H.264.mkv', size: '4.71GB' }
  );
  assert.deepEqual(
    buildMissingMetadataUpdate(
      { size: '448KB', filename: 'Patriot.2026.MULTi.2160p.Z5.WEB-DL.DD+5.1.Atmos.H.265-JeRi.mkv' },
      { size: '', filename: 'Patriot.2026.MULTi.2160p.Z5.WEB-DL.DD+5.1.Atmos.H.265-JeRi.mkv' }
    ),
    { filename: 'Patriot 2026 MULTi 2160p Z5 WEB-DL DD+5 1 Atmos H.265.mkv', size: '' }
  );
  assert.deepEqual(
    buildMissingMetadataUpdate(
      { size: '76.33KB', filename: 'Missing.2.2017.TUBI.WEB-DL-4kHdHub.Com.en [76.33 KB]' },
      { size: '', filename: 'Missing.2.2017.TUBI.WEB-DL-4kHdHub.Com.en [76.33 KB]' }
    ),
    {}
  );
});

test('re-import cleans an existing dotted filename and trailing ripper tag without downgrading it', () => {
  const update = buildMissingMetadataUpdate(
    { filename: 'Movie.Name.2024.1080p.WEB-DL.HEVC-TEAMX.mkv', title: 'Movie Name', quality: '1080p' },
    { filename: 'Movie Name 2024 1080p WEB-DL HEVC.mkv', title: 'Other Title', quality: 'HD' }
  );
  assert.deepEqual(update, { filename: 'Movie Name 2024 1080p WEB-DL HEVC.mkv' });
});
