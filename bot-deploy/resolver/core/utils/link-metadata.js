'use strict';

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let num = bytes;
  while (num >= 1024 && idx < units.length - 1) {
    num /= 1024;
    idx += 1;
  }
  const formatted = idx === 0 ? String(Math.round(num)) : Number(num.toFixed(2)).toString();
  return `${formatted} ${units[idx]}`;
}

function extractReleaseTags(input) {
  const text = String(input || '').trim();
  if (!text) return { quality: '', codec: '', hdr: '', audio: '', languages: [] };

  const qualityMatch = text.match(/\b(2160p|4K|UHD|1440p|1080p|720p|576p|480p|360p)\b/i);
  const quality = qualityMatch
    ? (qualityMatch[1].toUpperCase() === '4K' || qualityMatch[1].toUpperCase() === 'UHD' ? '2160p' : qualityMatch[1].toLowerCase())
    : '';

  let codec = '';
  if (/\b(?:x265|h\.?265|hevc)\b/i.test(text)) codec = 'HEVC';
  else if (/\b(?:x264|h\.?264|avc)\b/i.test(text)) codec = 'x264';
  else if (/\bav1\b/i.test(text)) codec = 'AV1';

  let hdr = '';
  if (/\b(?:dolby[\s._-]*vision|dovi|dv)\b/i.test(text)) hdr = 'Dolby Vision';
  else if (/\bhdr10\+/i.test(text)) hdr = 'HDR10+';
  else if (/\bhdr10\b/i.test(text)) hdr = 'HDR10';
  else if (/\bhdr\b/i.test(text)) hdr = 'HDR';

  let audio = '';
  if (/\b(?:atmos|ddp\s*5\.1|dd\+\s*5\.1|eac3)\b/i.test(text)) {
    audio = /\batmos\b/i.test(text) ? 'DDP 5.1 Atmos' : 'DDP 5.1';
  } else if (/\b(?:dts[\s._-]*(?:hd|ma|x)?|truehd)\b/i.test(text)) {
    audio = /\btruehd\b/i.test(text) ? 'TrueHD' : 'DTS';
  } else if (/\b(?:ac3|dd\s*5\.1)\b/i.test(text)) audio = 'DD 5.1';
  else if (/\baac\b/i.test(text)) audio = 'AAC';
  else if (/\bflac\b/i.test(text)) audio = 'FLAC';

  const langRules = [
    ['Telugu', /\b(?:telugu|tel)\b/i],
    ['Tamil', /\b(?:tamil|tam)\b/i],
    ['Hindi', /\b(?:hindi|hin)\b/i],
    ['Malayalam', /\b(?:malayalam|mal)\b/i],
    ['Kannada', /\b(?:kannada|kan)\b/i],
    ['English', /\b(?:english|eng)\b/i],
    ['Japanese', /\b(?:japanese|jap|jpn)\b/i],
    ['Korean', /\b(?:korean|kor)\b/i],
    ['Bengali', /\b(?:bengali|ben)\b/i],
    ['Dual Audio', /\bdual[\s._-]*audio\b/i],
    ['Multi Audio', /\bmulti[\s._-]*audio\b/i],
  ];
  const languages = [];
  for (const [label, pattern] of langRules) {
    if (pattern.test(text) && !languages.includes(label)) languages.push(label);
  }

  return { quality, codec, hdr, audio, languages };
}

function enrichResolvedResult(result) {
  if (!result || typeof result !== 'object') return result;
  const labelSource = result.filename || result.pageTitle || '';
  const sizeLabel = formatBytes(result.contentLength) || String(result.pageSize || '').trim();
  const releaseMeta = extractReleaseTags(labelSource);
  const mirrors = Array.isArray(result.mirrors)
    ? result.mirrors.map(mirror => ({
        ...mirror,
        sizeLabel: formatBytes(mirror.contentLength) || '',
      }))
    : [];

  return {
    ...result,
    sizeLabel,
    releaseMeta,
    mirrors,
  };
}

module.exports = {
  formatBytes,
  extractReleaseTags,
  enrichResolvedResult,
};
