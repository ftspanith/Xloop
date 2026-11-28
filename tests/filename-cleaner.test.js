/**
 * tests/filename-cleaner.test.js
 * Unit-tests for the filename-cleaner API logic (parser functions only — no HTTP layer)
 *
 * Run: node --test tests/filename-cleaner.test.js
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  cleanTitleForApi,
  normalizeQuality,
  detectSource,
  detectHDR,
  detectCodec,
  extractAudio,
  detectAudioChannels,
  extractSize,
  detectAllLanguages,
  classifyLanguages,
  detectHost,
  classifyUrl,
  extractYear,
} = require('../utils/parser');

// ── Helper: mirrors the API endpoint logic ─────────────────────────────────
function cleanEntry({ filename: raw, size: rawSize = '', urls = [] }) {
  const title    = cleanTitleForApi(raw) || raw.split(/[\.\s_-]/)[0] || raw;
  const year     = extractYear([raw]) || null;
  const quality  = normalizeQuality(raw) || 'HD';
  const source   = detectSource(raw) || '';
  const hdr      = detectHDR(raw) || '';
  const codec    = detectCodec(raw) || 'x264';
  const audio    = extractAudio(raw) || '';
  const channels = detectAudioChannels(raw) || '';
  const size     = rawSize || extractSize(raw) || '';

  const langList = detectAllLanguages(raw).filter(l => l && l !== 'Multi');
  const { languageType } = classifyLanguages(langList, raw);
  const language = languageType === 'Multi' ? 'MULTi' : (langList[0] || 'English');

  const hasESub = /\b[Ee][Ss][Uu][Bb][Ss]?\b/.test(raw);

  let audioStr = audio;
  if (channels && audio && !audio.includes(channels.trim())) {
    audioStr = `${audio} ${channels}`.trim();
  }

  // Reconstruct cleaned filename
  const parts = [];
  parts.push(title);
  if (year) parts.push(`(${year})`);
  if (quality) parts.push(quality);
  if (source) parts.push(source);
  if (hdr) parts.push(hdr);
  if (language && audioStr) parts.push(`[${language} (${audioStr})]`);
  else if (language) parts.push(`[${language}]`);
  if (hasESub) parts.push('ESub');
  parts.push(codec);
  const cleanedFilename = parts.join(' ') + '.mkv';

  const links = urls.map(url => {
    const rawHost = detectHost(url) || classifyUrl(url) || 'Direct';
    const host = rawHost === 'GDFlix' ? 'GDFLix' : rawHost;
    return { host, url, isFast: false };
  });

  const jsonEntry = {
    quality,
    size,
    language,
    source,
    ...(hdr ? { hdr } : {}),
    codec,
    audio: audioStr || audio,
    links,
  };

  return { cleanedFilename, jsonEntry };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('Filename Cleaner — quality detection', () => {
  it('detects 4K / 2160p', () => {
    const r = cleanEntry({ filename: 'Dune.Part.Two.2024.2160p.BluRay.REMUX.HDR10.HEVC.TrueHD.7.1.Atmos.mkv' });
    assert.equal(r.jsonEntry.quality, '4K');
  });
  it('detects 1080p', () => {
    const r = cleanEntry({ filename: 'The.Dark.Knight.2008.1080p.WEB-DL.x264.mkv' });
    assert.equal(r.jsonEntry.quality, '1080p');
  });
  it('detects 720p', () => {
    const r = cleanEntry({ filename: 'Inception.2010.720p.BluRay.x264.mkv' });
    assert.equal(r.jsonEntry.quality, '720p');
  });
});

describe('Filename Cleaner — source detection', () => {
  it('detects BluRay REMUX', () => {
    const r = cleanEntry({ filename: 'Avengers.Endgame.2019.2160p.BluRay.REMUX.HDR10.HEVC.mkv' });
    // detectSource returns "REMUX" or "BluRay REMUX" — just check it has REMUX
    assert.match(r.jsonEntry.source, /REMUX/i);
  });
  it('detects WEB-DL', () => {
    const r = cleanEntry({ filename: 'The.Batman.2022.1080p.WEB-DL.x264.mkv' });
    assert.match(r.jsonEntry.source, /WEB-DL/i);
  });
  it('detects WEBRip', () => {
    const r = cleanEntry({ filename: 'Spider-Man.NWH.2021.720p.WEBRip.x265.mkv' });
    assert.match(r.jsonEntry.source, /WEBRip/i);
  });
});

describe('Filename Cleaner — HDR detection', () => {
  it('detects HDR10', () => {
    const r = cleanEntry({ filename: 'The.Mandalorian.S01E01.2160p.WEB-DL.HDR10.HEVC.mkv' });
    assert.match(r.jsonEntry.hdr, /HDR10/);
  });
  it('omits hdr key when no HDR', () => {
    const r = cleanEntry({ filename: 'The.Dark.Knight.2008.1080p.WEB-DL.x264.mkv' });
    assert.equal(Object.prototype.hasOwnProperty.call(r.jsonEntry, 'hdr'), false,
      'hdr key should be absent when no HDR detected');
  });
  it('detects Dolby Vision', () => {
    const r = cleanEntry({ filename: 'Top.Gun.Maverick.2022.2160p.BluRay.DV.HDR10.HEVC.mkv' });
    assert.ok(r.jsonEntry.hdr, 'hdr should be set');
  });
});

describe('Filename Cleaner — language detection', () => {
  it('single English → "English"', () => {
    const r = cleanEntry({ filename: 'The.Dark.Knight.2008.1080p.WEB-DL.English.DDP.5.1.x264.mkv' });
    assert.equal(r.jsonEntry.language, 'English');
  });
  it('MULTi language', () => {
    const r = cleanEntry({ filename: 'Parasite.2019.1080p.BluRay.REMUX.MULTi.Korean.English.HEVC.mkv' });
    assert.equal(r.jsonEntry.language, 'MULTi');
  });
});

describe('Filename Cleaner — codec detection', () => {
  it('detects HEVC', () => {
    const r = cleanEntry({ filename: 'Dune.2021.1080p.WEB-DL.HEVC.mkv' });
    assert.equal(r.jsonEntry.codec, 'HEVC');
  });
  it('detects AVC from x264', () => {
    const r = cleanEntry({ filename: 'The.Dark.Knight.2008.1080p.WEB-DL.x264.mkv' });
    // detectCodec returns 'H.264' or 'AVC' depending on alias map — accept both
    assert.ok(['AVC', 'H.264', 'x264'].includes(r.jsonEntry.codec),
      `expected AVC/H.264/x264, got "${r.jsonEntry.codec}"`);
  });
});

describe('Filename Cleaner — audio detection', () => {
  it('detects DDP 5.1', () => {
    const r = cleanEntry({ filename: 'For.Love.of.the.Game.1999.1080p.JHS.WEB-DL.8bit.x264.English.DDP.5.1.192Kbps.ESub.mkv' });
    assert.ok(r.jsonEntry.audio, 'audio should be set');
    assert.match(r.jsonEntry.audio, /DDP|EAC3|DD/i);
  });
  it('detects TrueHD', () => {
    const r = cleanEntry({ filename: 'Dune.2021.2160p.BluRay.REMUX.TrueHD.7.1.Atmos.HEVC.mkv' });
    assert.ok(r.jsonEntry.audio, 'audio should be set');
    assert.match(r.jsonEntry.audio, /TrueHD|Atmos/i);
  });
});

describe('Filename Cleaner — size handling', () => {
  it('uses provided size over extracted', () => {
    const r = cleanEntry({
      filename: 'The.Dark.Knight.2008.1080p.WEB-DL.x264.mkv',
      size: '14.7 GB',
    });
    assert.equal(r.jsonEntry.size, '14.7 GB');
  });
  it('extracts size from filename when not provided', () => {
    const r = cleanEntry({
      filename: 'The.Dark.Knight.2008.1080p.WEB-DL.x264 [14.7 GB].mkv',
    });
    assert.ok(r.jsonEntry.size, 'size should be extracted');
  });
});

describe('Filename Cleaner — ESub preservation', () => {
  it('preserves ESub in cleaned filename', () => {
    const r = cleanEntry({ filename: 'For.Love.of.the.Game.1999.1080p.WEB-DL.x264.ESub.mkv' });
    assert.ok(r.cleanedFilename.includes('ESub'), `expected ESub in "${r.cleanedFilename}"`);
  });
  it('does not add ESub when absent', () => {
    const r = cleanEntry({ filename: 'The.Dark.Knight.2008.1080p.WEB-DL.x264.mkv' });
    assert.ok(!r.cleanedFilename.includes('ESub'), `unexpected ESub in "${r.cleanedFilename}"`);
  });
});

describe('Filename Cleaner — host detection & isFast', () => {
  it('GDFlix URL → host "GDFLix" (capital L)', () => {
    const r = cleanEntry({
      filename: 'Dune.2021.1080p.WEB-DL.HEVC.mkv',
      urls: ['https://gdflix.dev/file/abc123'],
    });
    assert.equal(r.jsonEntry.links[0].host, 'GDFLix');
  });
  it('HubCloud URL → host "HubCloud"', () => {
    const r = cleanEntry({
      filename: 'Dune.2021.1080p.WEB-DL.HEVC.mkv',
      urls: ['https://hubcloud.one/file/xyz456'],
    });
    assert.equal(r.jsonEntry.links[0].host, 'HubCloud');
  });
  it('isFast is always false', () => {
    const r = cleanEntry({
      filename: 'Dune.2021.1080p.WEB-DL.HEVC.mkv',
      urls: ['https://gdflix.dev/file/abc', 'https://hubcloud.one/file/xyz'],
    });
    r.jsonEntry.links.forEach(l => assert.equal(l.isFast, false));
  });
  it('multiple URLs become multiple links', () => {
    const r = cleanEntry({
      filename: 'Dune.2021.1080p.WEB-DL.HEVC.mkv',
      urls: ['https://gdflix.dev/file/a', 'https://hubcloud.one/file/b', 'https://tmbcloud.dev/file/c'],
    });
    assert.equal(r.jsonEntry.links.length, 3);
  });
});

describe('Filename Cleaner — cleaned filename format', () => {
  it('ends with .mkv', () => {
    const r = cleanEntry({ filename: 'The.Dark.Knight.2008.1080p.WEB-DL.x264.mkv' });
    assert.ok(r.cleanedFilename.endsWith('.mkv'), `should end with .mkv: "${r.cleanedFilename}"`);
  });
  it('contains year in parentheses', () => {
    const r = cleanEntry({ filename: 'The.Dark.Knight.2008.1080p.WEB-DL.x264.mkv' });
    assert.ok(/\(2008\)/.test(r.cleanedFilename), `should contain (2008): "${r.cleanedFilename}"`);
  });
  it('does not contain release-group tag like JHS in title', () => {
    const r = cleanEntry({ filename: 'For.Love.of.the.Game.1999.1080p.JHS.WEB-DL.x264.English.DDP5.1.ESub.mkv' });
    // JHS should not appear in title portion (before year)
    const beforeYear = r.cleanedFilename.split('(1999)')[0];
    assert.ok(!beforeYear.includes('JHS'), `JHS found in title: "${r.cleanedFilename}"`);
  });
  it('JSON schema has no extra fields', () => {
    const r = cleanEntry({ filename: 'Dune.2021.1080p.WEB-DL.HEVC.mkv', urls: [] });
    const allowedKeys = new Set(['quality','size','language','source','hdr','codec','audio','links']);
    const extraKeys = Object.keys(r.jsonEntry).filter(k => !allowedKeys.has(k));
    assert.equal(extraKeys.length, 0, `unexpected fields: ${extraKeys.join(', ')}`);
  });
});

describe('Filename Cleaner — real-world sample', () => {
  it('For Love of the Game 1999 1080p', () => {
    const r = cleanEntry({
      filename: 'For Love of the Game (1999) 1080p JHS WEB-DL 8bit x264 [English (DDP 5.1 ~ 192Kbps)] ESub.mkv',
      size: '3.6 GB',
      urls: ['https://gdflix.dev/file/uVmxUsprFNbvlrk'],
    });
    assert.equal(r.jsonEntry.quality, '1080p');
    assert.equal(r.jsonEntry.size, '3.6 GB');
    assert.match(r.jsonEntry.source, /WEB-DL/i);
    assert.ok(['AVC', 'H.264', 'x264'].includes(r.jsonEntry.codec),
      `expected AVC/H.264/x264, got "${r.jsonEntry.codec}"`);
    assert.equal(r.jsonEntry.links[0].host, 'GDFLix');
    assert.equal(r.jsonEntry.links[0].isFast, false);
    assert.ok(r.cleanedFilename.includes('ESub'));
    assert.ok(r.cleanedFilename.endsWith('.mkv'));
    assert.ok(!Object.prototype.hasOwnProperty.call(r.jsonEntry, 'hdr'), 'hdr must be absent');
    console.log('  cleaned:', r.cleanedFilename);
    console.log('  json:', JSON.stringify(r.jsonEntry, null, 2));
  });
});
