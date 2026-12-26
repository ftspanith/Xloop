'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const watchSource = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
const helperStart = watchSource.indexOf('function formatDownloadLanguageLabel(');
const helperEnd = watchSource.indexOf('// ── Flat-list download section', helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'download metadata helpers should exist');

const helpers = vm.runInNewContext(
  watchSource.slice(helperStart, helperEnd) +
  '\n({ formatDownloadLanguageLabel, normalizeAudioDisplayLabel, detectAudioChannelsForDisplay, buildAudioDisplayTag, formatAudioCardLabel, buildTechnicalMetadataTags });'
);

test('EAC3 and Dolby Digital Plus display as DDP; AC3 and Dolby Digital display as DD', () => {
  assert.equal(helpers.normalizeAudioDisplayLabel('EAC3'), 'DDP');
  assert.equal(helpers.normalizeAudioDisplayLabel('EAC3 Atmos'), 'DDP Atmos');
  assert.equal(helpers.normalizeAudioDisplayLabel('DDP+'), 'DDP');
  assert.equal(helpers.normalizeAudioDisplayLabel('DD+'), 'DDP');
  assert.equal(helpers.normalizeAudioDisplayLabel('Dolby Digital Plus Atmos'), 'DDP Atmos');
  assert.equal(helpers.normalizeAudioDisplayLabel('AC-3'), 'DD');
  assert.equal(helpers.normalizeAudioDisplayLabel('Dolby Digital'), 'DD');
  assert.equal(helpers.normalizeAudioDisplayLabel('DTS-HD MA'), 'DTS-HD MA');
  assert.equal(helpers.normalizeAudioDisplayLabel('AAC'), 'AAC');
});

test('audio channel layout is joined to its codec instead of shown as a standalone tag', () => {
  assert.equal(helpers.buildAudioDisplayTag({ audioChannels: '5.1' }, 'DDP'), 'DDP + 5.1');
  assert.equal(helpers.buildAudioDisplayTag({ audioChannels: '2.0' }, 'DD'), 'DD + 2.0');
  assert.equal(helpers.buildAudioDisplayTag({ filename: 'Movie.DDP7.1.mkv' }, 'DDP'), 'DDP + 7.1');
  assert.equal(helpers.buildAudioDisplayTag({ filename: 'Movie.AAC.Stereo.mkv' }, 'AAC'), 'AAC + 2.0');
  assert.equal(helpers.buildAudioDisplayTag({ audioChannels: '5.1' }, ''), '');
});

test('two or more explicit audio tracks display their codec, channel layout and language', () => {
  assert.equal(
    helpers.buildAudioDisplayTag({
      audioTracks: [
        { codec: 'EAC3', channels: '5.1', language: 'Telugu' },
        { codec: 'AAC', channels: '2.0', language: 'Hindi' },
      ],
      audio: 'EAC3',
      audioChannels: '5.1',
    }, 'EAC3'),
    'DDP + 5.1 (Telugu) / AAC + 2.0 (Hindi)'
  );
});

test('one stored track does not imply multi-audio; the normal single audio label remains', () => {
  assert.equal(
    helpers.buildAudioDisplayTag({
      audioTracks: [{ codec: 'EAC3', channels: '5.1', language: 'Telugu' }],
      audio: 'EAC3',
      audioChannels: '5.1',
    }, 'EAC3'),
    'DDP + 5.1'
  );
});

test('audio display normalizes newer codec variants without losing their subtype', () => {
  assert.equal(helpers.normalizeAudioDisplayLabel('EAC3 JOC'), 'DDP JOC');
  assert.equal(helpers.normalizeAudioDisplayLabel('DTS-ES'), 'DTS-ES');
  assert.equal(helpers.normalizeAudioDisplayLabel('HE-AAC'), 'HE-AAC');
  assert.equal(helpers.normalizeAudioDisplayLabel('AAC-LC'), 'AAC-LC');
  assert.equal(helpers.normalizeAudioDisplayLabel('WMA Lossless'), 'WMA Lossless');
});

test('available language labels spell Multi as MULTi consistently', () => {
  assert.ok(watchSource.includes("labels.add('MULTi')"));
  assert.ok(watchSource.includes("languageType === 'Multi' ? 'MULTi'"));
  assert.equal(watchSource.includes("labels.add('MULTI')"), false);
});

test('Multi download badge displays the exact MULTi label once', () => {
  assert.equal(helpers.formatDownloadLanguageLabel('Multi', 'MULTi'), 'MULTi');
  assert.equal(helpers.formatDownloadLanguageLabel('Multi', 'MULTI'), 'MULTi');
  assert.equal(helpers.formatDownloadLanguageLabel('Multi', ''), 'MULTi');
  assert.equal(helpers.formatDownloadLanguageLabel('Dual', 'DUAL'), 'DUAL');
  assert.equal(helpers.formatDownloadLanguageLabel('Single', 'Telugu'), 'Telugu');
});

test('video metadata remains visible without audio metadata', () => {
  assert.equal(
    helpers.buildTechnicalMetadataTags(
      { hdr: 'SDR', source: 'WEB-DL', codec: 'HEVC', platform: 'AHA' },
      {}
    ),
    'SDR · WEB-DL · HEVC · AHA'
  );
});

test('empty technical metadata hides the metadata row instead of showing empty audio or platform tags', () => {
  assert.equal(
    helpers.buildTechnicalMetadataTags({ platform: 'AHA' }, { audioChannels: '5.1' }),
    ''
  );
  assert.equal(
    helpers.buildTechnicalMetadataTags({}, {}),
    ''
  );
});

test('audio metadata is shown with channel count and video metadata when both exist', () => {
  assert.equal(
    helpers.buildTechnicalMetadataTags(
      { hdr: 'SDR', source: 'WEB-DL', codec: 'HEVC', audio: 'EAC3', platform: 'AHA' },
      { audioChannels: '5.1' }
    ),
    'SDR · WEB-DL · HEVC · DDP + 5.1 · AHA'
  );
});

test('Telegram posted date is not rendered as a download badge; source date remains available for sorting', () => {
  assert.equal(watchSource.includes('postedBadge'), false);
  assert.equal(watchSource.includes('postedDate'), false);
  assert.equal(watchSource.includes('Posted '), false);
  assert.match(watchSource, /sourceDate:\s+dl\.sourceDate \|\| dl\.date \|\| ''/, 'source date should remain for repack sorting');
  // Timestamp conversion is precomputed once per row before sorting; this
  // preserves newest-first ordering without reparsing values in each comparator.
  assert.ok(watchSource.includes('row._sortSourceDate = telegramDateToMs(row.sourceDate)'), 'source date sort key should be precomputed');
  assert.ok(watchSource.includes('return b._sortSourceDate - a._sortSourceDate'), 'newer repacks should continue to sort first');
});

test('language and file size remain part of the common download headline', () => {
  assert.ok(watchSource.includes('langBadge'));
  assert.ok(watchSource.includes('row.size ?'));
});


test('download cards use readable audio labels without dropping channel metadata', () => {
  assert.equal(helpers.formatAudioCardLabel('DDP + 5.1'), 'Dolby Digital Plus 5.1');
  assert.equal(helpers.formatAudioCardLabel('DDP Atmos + 7.1'), 'Dolby Atmos 7.1');
  assert.equal(helpers.formatAudioCardLabel('TrueHD Atmos + 7.1'), 'Dolby Atmos 7.1');
  assert.equal(helpers.formatAudioCardLabel('DTS-HD MA + 5.1'), 'DTS-HD Master Audio 5.1');
  assert.equal(helpers.formatAudioCardLabel('AAC + 2.0'), 'AAC 2.0');
});

test('download renderer keeps source, HDR, codec, language and grouped quality hooks', () => {
  assert.ok(watchSource.includes('dl-quality-group'));
  assert.ok(watchSource.includes('dl-row-primary'));
  assert.ok(watchSource.includes('dl-row-secondary'));
  assert.ok(watchSource.includes('languages:   info.languages'));
  assert.ok(watchSource.includes('codec:       info.codec'));
  assert.ok(watchSource.includes('audioTag:    buildAudioDisplayTag(dl, info.audio)'));
});
