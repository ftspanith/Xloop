/**
 * tests/filename-cleaner.test.js
 * Direct unit tests for utils/filenameCleaner.js, upgraded utils/parser.js variants,
 * and utils/variant-intelligence.js scoring.
 *
 * Run: node --test tests/filename-cleaner.test.js
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  cleanEntry,
  cleanEntries,
  cleanRawText,
  extractExactSize,
  toCleanerCodec,
  toCleanerAudioCodec,
  normalizeCleanerHost,
} = require('../utils/filenameCleaner');

const {
  detectCodec,
  detectHDR,
  detectSource,
  detectDetailedSource,
  extractAudio,
  extractAudioBitrate,
  detectAudioChannels,
  detectContainer,
  extractVideoVariants,
} = require('../utils/parser');

const {
  hdrScore,
  audioScore,
  codecScore,
  sourceScore,
} = require('../utils/variant-intelligence');

describe('Filename Cleaner — quality & source detection', () => {
  it('detects 4K / 2160p and BluRay REMUX without inventing HDR', () => {
    const r = cleanEntry({
      filename: 'Dune.Part.Two.2024.2160p.BluRay.REMUX.HDR10.HEVC.TrueHD.7.1.Atmos.mkv',
      size: '51.33 GB',
    });
    assert.equal(r.jsonEntry.quality, '4K');
    assert.equal(r.jsonEntry.source, 'BluRay REMUX');
    assert.equal(r.jsonEntry.hdr, 'HDR10');
    assert.equal(r.jsonEntry.codec, 'HEVC');
    assert.match(r.jsonEntry.audio, /TrueHD.*7\.1.*Atmos|TrueHD Atmos 7\.1/i);
    assert.ok(r.cleanedFilename.endsWith('HEVC.mkv'));
  });

  it('keeps parser detectSource backwards-compatible while detectDetailedSource returns BluRay REMUX', () => {
    const fn = 'Avengers.Endgame.2019.2160p.BluRay.REMUX.HDR10.HEVC.mkv';
    assert.equal(detectSource(fn), 'REMUX');
    assert.equal(detectDetailedSource(fn), 'BluRay REMUX');
  });

  it('detects 1080p WEB-DL and converts x264/H.264 to AVC for cleaner', () => {
    const fn = 'The.Dark.Knight.2008.1080p.WEB-DL.x264.mkv';
    assert.equal(detectCodec(fn), 'H.264');
    const r = cleanEntry({ filename: fn });
    assert.equal(r.jsonEntry.quality, '1080p');
    assert.equal(r.jsonEntry.source, 'WEB-DL');
    assert.equal(r.jsonEntry.codec, 'AVC');
    assert.ok(r.cleanedFilename.endsWith('AVC.mkv'));
  });

  it('does not confuse trailing .ts container extension with TeleSync (TS) source', () => {
    const fn = 'Live.Event.2024.1080p.WEB-DL.x264.ts';
    assert.equal(detectSource(fn), 'WEB-DL');
    assert.equal(detectDetailedSource(fn), 'WEB-DL');
  });
});

describe('Filename Cleaner — upgraded video codecs, containers & variants', () => {
  it('detects modern and legacy video codecs accurately', () => {
    assert.equal(detectCodec('Movie.2025.2160p.WEB-DL.VVC.mkv'), 'VVC');
    assert.equal(detectCodec('Movie.2025.2160p.WEB-DL.H.266.mkv'), 'VVC');
    assert.equal(detectCodec('Movie.2025.1080p.WEB-DL.AV1.10bit.mkv'), 'AV1');
    assert.equal(detectCodec('Movie.2025.1080p.WEB-DL.VP9.mkv'), 'VP9');
    assert.equal(detectCodec('Movie.2025.720p.WEBRip.VP8.mkv'), 'VP8');
    assert.equal(detectCodec('Movie.2025.1080p.BluRay.ProRes.mov'), 'ProRes');
    assert.equal(detectCodec('Movie.2009.1080p.BluRay.VC-1.m2ts'), 'VC-1');
    assert.equal(detectCodec('Movie.2004.480p.DVDRip.Xvid.avi'), 'Xvid');
    assert.equal(toCleanerCodec('Movie.2025.2160p.WEB-DL.VVC.mkv'), 'VVC');
  });

  it('detects ISO container and rich video release flags', () => {
    assert.equal(detectContainer('Avatar.2009.2160p.BluRay.BD50.iso'), 'ISO');
    const v = extractVideoVariants('Dune.2021.2160p.IMAX.Hybrid.REPACK.10bit.60fps.HDR10+.HEVC.MSub.mkv');
    assert.equal(v.isIMAX, true);
    assert.equal(v.isHybrid, true);
    assert.equal(v.isRepack, true);
    assert.equal(v.bitDepth, '10-bit');
    assert.equal(v.fps, '60FPS');
    assert.equal(v.subtitles, 'MSub');
  });

  it('places video codec immediately before .mkv and strips release groups', () => {
    const r = cleanEntry({
      filename: 'Dune.2021.2160p.IMAX.WEB-DL.DV.HDR10+.HEVC.DDP5.1.ESub-FLUX.mkv',
      size: '24.50 GB',
      urls: ['https://gdflix.dev/file/dune123'],
    });
    assert.ok(r.cleanedFilename.startsWith('Dune (2021) 4K WEB-DL Dolby Vision + HDR10+ IMAX'));
    assert.ok(r.cleanedFilename.endsWith('ESub HEVC.mkv'));
    assert.ok(!r.cleanedFilename.includes('FLUX'));
  });
});

describe('Filename Cleaner — upgraded HDR, Audio & Telegram variants', () => {
  it('detects hybrid Dolby Vision + HDR10+ (DV HDR10P) and HDR10 combinations', () => {
    assert.equal(detectHDR('Movie.2024.2160p.WEB-DL.DV.HDR10P.HEVC.mkv'), 'Dolby Vision + HDR10+');
    assert.equal(detectHDR('Movie.2024.2160p.WEB-DL.DoVi.HDR10+.HEVC.mkv'), 'Dolby Vision + HDR10+');
    assert.equal(detectHDR('Movie.2024.2160p.BluRay.DV.HDR10.HEVC.mkv'), 'Dolby Vision + HDR10');
    assert.equal(detectHDR('Movie.2024.2160p.WEB-DL.HLG.HEVC.mkv'), 'HLG');
    const r = cleanEntry({ filename: 'The.Dark.Knight.2008.1080p.WEB-DL.x264.mkv' });
    assert.equal(Object.prototype.hasOwnProperty.call(r.jsonEntry, 'hdr'), false);
  });

  it('detects Telegram DDPA5.1, DTS:X, 5.0 layouts, underscore channels, and bitrates', () => {
    assert.equal(extractAudio('Movie.2024.1080p.WEB-DL.DDPA5.1.HEVC.mkv'), 'EAC3 Atmos');
    assert.equal(extractAudio('Movie.2024.2160p.BluRay.DTS:X.7.1.HEVC.mkv'), 'DTS:X');
    assert.equal(detectAudioChannels('Movie.2024.1080p.BluRay.TrueHD.5.0.HEVC.mkv'), '5.0');
    assert.equal(detectAudioChannels('Movie.2024.1080p.WEB-DL.DD+5_1_192Kbps.mkv'), '5.1');
    assert.equal(extractAudioBitrate('For.Love.of.the.Game.1999.1080p.WEB-DL.[English (DDP 5.1 ~ 192Kbps)].mkv'), '192Kbps');
    assert.equal(extractAudioBitrate('Movie.2024.1080p.WEB-DL.DDP5.1.640k.HEVC.mkv'), '640Kbps');
    assert.equal(toCleanerAudioCodec('EAC3 Atmos'), 'DDP Atmos');
  });

  it('reflects upgraded HDR/audio/codec scores in variant-intelligence', () => {
    assert.ok(hdrScore('Dolby Vision + HDR10+') > hdrScore('Dolby Vision'));
    assert.ok(audioScore('DDPA 7.1') > audioScore('DDP 5.1'));
    assert.ok(audioScore('DTS:X 7.1') > audioScore('DTS 5.1'));
    assert.ok(codecScore('VVC') >= codecScore('HEVC'));
    assert.ok(sourceScore('BluRay REMUX') > sourceScore('BluRay'));
    assert.ok(sourceScore('BluRay') > sourceScore('WEB-DL'));
    assert.equal(sourceScore('BluRay REMUX'), 40);
  });
});

describe('Filename Cleaner — languages, hosts, zero invented metadata & schema', () => {
  it('uses MULTi when multiple languages or Dual/Multi present, single name when one, omits when none', () => {
    const multi = cleanEntry({ filename: 'Parasite.2019.1080p.BluRay.REMUX.MULTi.Korean.English.HEVC.mkv' });
    assert.equal(multi.jsonEntry.language, 'MULTi');

    const single = cleanEntry({ filename: 'For.Love.of.the.Game.1999.1080p.WEB-DL.x264.English.DDP.5.1.mkv' });
    assert.equal(single.jsonEntry.language, 'English');

    const noLang = cleanEntry({ filename: 'Dune.2021.1080p.WEB-DL.HEVC.mkv' });
    assert.equal(Object.prototype.hasOwnProperty.call(noLang.jsonEntry, 'language'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(noLang.jsonEntry, 'size'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(noLang.jsonEntry, 'audio'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(noLang.jsonEntry, 'hdr'), false);
  });

  it('normalizes hosts accurately and treats gdtot/extralink/neolinks/gtlinks as Shortlink while normalizing FilePress/FileBee to rt.filepress.baby', () => {
    assert.equal(normalizeCleanerHost('https://gdflix.dev/file/abc'), 'GDFLix');
    assert.equal(normalizeCleanerHost('https://hubcloud.one/file/xyz'), 'HubCloud');
    assert.equal(normalizeCleanerHost('https://rt.filepress.baby/file/abc'), 'FilePress');
    assert.equal(normalizeCleanerHost('https://filebee.xyz/file/abc'), 'FileBee');
    assert.equal(normalizeCleanerHost('https://drivenext.store/dl/abc'), 'DriveNext');
    assert.equal(normalizeCleanerHost('https://appdrive.info/file/abc'), 'AppDrive');
    assert.equal(normalizeCleanerHost('https://gdtot.dad/file/9221563668'), 'Shortlink');
    assert.equal(normalizeCleanerHost('https://extralink.cfd/file/n8VrWpHCCyHJmQi'), 'Shortlink');
    assert.equal(normalizeCleanerHost('https://neolinks.sbs/file/27974897'), 'Shortlink');
    assert.equal(normalizeCleanerHost('https://gtlinks.me/IN7yg'), 'Shortlink');
    const r = cleanEntry({
      filename: 'Dune.2021.1080p.WEB-DL.HEVC.mkv',
      urls: [
        'https://gdflix.dev/file/abc',
        'https://hubcloud.one/file/xyz',
        'https://new3.filepress.wiki/file/fp1',
        'https://filebee.xyz/file/fb1',
        'https://drivenext.store/dl/dn1',
        'https://appdrive.info/file/ad1',
      ],
    });
    assert.deepEqual(r.jsonEntry.links, [
      { host: 'GDFLix', url: 'https://gdflix.dev/file/abc', isFast: false },
      { host: 'HubCloud', url: 'https://hubcloud.one/file/xyz', isFast: false },
      { host: 'FilePress', url: 'https://rt.filepress.baby/file/fp1', isFast: false },
      { host: 'FileBee', url: 'https://rt.filepress.baby/file/fb1', isFast: false },
      { host: 'DriveNext', url: 'https://drivenext.store/dl/dn1', isFast: false },
      { host: 'AppDrive', url: 'https://appdrive.info/file/ad1', isFast: false },
    ]);
  });

  it('preserves exact spacing on extractExactSize and enforces exact allowed JSON keys', () => {
    assert.equal(extractExactSize('Movie.mkv - [51.33 GB]'), '51.33 GB');
    assert.equal(extractExactSize('Movie.mkv - [1016.47 MB]'), '1016.47 MB');

    const res = cleanEntries([
      {
        filename: 'Dune.2021.2160p.BluRay.REMUX.HDR10.HEVC.TrueHD.7.1.Atmos.MULTi.Hindi.English.ESub.mkv',
        size: '51.33 GB',
        urls: ['https://gdflix.dev/file/test'],
      },
    ]);
    const allowed = new Set(['quality', 'size', 'language', 'source', 'hdr', 'codec', 'audio', 'links']);
    for (const key of Object.keys(res.json[0])) {
      assert.ok(allowed.has(key), `Unexpected JSON key: ${key}`);
    }
    assert.ok(res.markdownOutput.includes('Cleaned File Titles'));
    assert.ok(res.markdownOutput.includes('JSON'));
  });
});

describe('Filename Cleaner — full cleanRawText Telegram message integration', () => {
  it('cleans all 4 For Love of the Game (1999) versions, preserves exact sizes/links, and ignores Hotstar poster URL', () => {
    const telegramText = [
      'For Love of the Game (1999) 1080p JHS WEB-DL 8bit x264 [English (DDP 5.1 ~ 192Kbps)] ESub.mkv - [3.6 GB]',
      'https://gdflix.dev/file/uVmxUsprFNbvlrk',
      '',
      'For Love of the Game (1999) 1080p JHS WEB-DL HEVC [English (DDP 5.1 ~ 192Kbps)] ESub.mkv - [3.02 GB]',
      'https://gdflix.dev/file/mhQesZ8j6pv3Qox',
      '',
      'For Love of the Game (1999) 720p JHS WEB-DL 8bit x264 [English (DDP 5.1 ~ 192Kbps)] ESub.mkv - [1.53 GB]',
      'https://gdflix.dev/file/1XZju8P1JbqlYws',
      '',
      'For Love of the Game (1999) 720p JHS WEB-DL HEVC [English (DDP 5.1 ~ 192Kbps)] ESub.mkv - [1016.47 MB]',
      'https://gdflix.dev/file/KbAvlMgzC3YBL4S',
      'https://img.hotstar.com/image/upload/sources/r1/cms/prod/5118/1795512805118-h',
    ].join('\n');

    const out = cleanRawText(telegramText);
    assert.equal(out.title, 'For Love of the Game');
    assert.equal(out.year, 1999);
    assert.equal(out.cleanedFilenames.length, 4);
    assert.equal(out.json.length, 4);

    assert.equal(out.cleanedFilenames[0], 'For Love of the Game (1999) 1080p WEB-DL 8bit [English (DDP 5.1 192Kbps)] ESub AVC.mkv');
    assert.equal(out.cleanedFilenames[1], 'For Love of the Game (1999) 1080p WEB-DL [English (DDP 5.1 192Kbps)] ESub HEVC.mkv');
    assert.equal(out.cleanedFilenames[2], 'For Love of the Game (1999) 720p WEB-DL 8bit [English (DDP 5.1 192Kbps)] ESub AVC.mkv');
    assert.equal(out.cleanedFilenames[3], 'For Love of the Game (1999) 720p WEB-DL [English (DDP 5.1 192Kbps)] ESub HEVC.mkv');

    assert.deepEqual(out.json[0], {
      quality: '1080p',
      size: '3.6 GB',
      language: 'English',
      source: 'WEB-DL',
      codec: 'AVC',
      audio: 'DDP 5.1 192Kbps',
      links: [{ host: 'GDFLix', url: 'https://gdflix.dev/file/uVmxUsprFNbvlrk', isFast: false }],
    });
    assert.equal(out.json[1].size, '3.02 GB');
    assert.equal(out.json[1].codec, 'HEVC');
    assert.equal(out.json[2].quality, '720p');
    assert.equal(out.json[2].size, '1.53 GB');
    assert.equal(out.json[3].quality, '720p');
    assert.equal(out.json[3].size, '1016.47 MB');
    assert.equal(out.json[3].links.length, 1);
    assert.equal(out.json[3].links[0].url, 'https://gdflix.dev/file/KbAvlMgzC3YBL4S');
  });

  it('cleans multi-track audio and series episode tags properly', () => {
    const out = cleanRawText(
      'Stranger.Things.S04E01.2160p.NF.WEB-DL.DV.HEVC.[Hindi AAC 2.0 + English DDP 5.1 ~ 640Kbps].ESub.mkv - [8.42 GB]\nhttps://hubcloud.one/file/st401'
    );
    assert.equal(out.cleanedFilenames.length, 1);
    assert.ok(out.cleanedFilenames[0].startsWith('Stranger Things S04E01 4K WEB-DL Dolby Vision'));
    assert.equal(out.json[0].language, 'MULTi');
    assert.equal(out.json[0].hdr, 'Dolby Vision');
    assert.equal(out.json[0].audio, 'AAC 2.0 + DDP 5.1 640Kbps');
    assert.equal(out.json[0].links[0].host, 'HubCloud');
  });
});
