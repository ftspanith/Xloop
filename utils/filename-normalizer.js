'use strict';

// Shared filename normalization for all XLOOP import paths.
const MEDIA_EXTENSION_RE = /\.(?:mkv|mp4|m4v|avi|mov|m2ts|ts|webm|wmv|flv|mpg|mpeg|3gp|iso|zip|rar|7z)$/i;

const PROTECTED_SUFFIXES = new Set([
  'dl', 'web', 'webdl', 'webrip', 'rip', 'ray', 'bluray', 'brrip', 'bdrip',
  'hdr', 'hdr10', 'hdr10p', 'sdr', 'hlg', 'dv', 'dovi', 'vision', 'plus',
  'hevc', 'x264', 'x265', 'x266', 'avc', 'av1', 'vvc', 'vp8', 'vp9', 'h264', 'h265', 'h266',
  'ddp', 'ddpa', 'eac3', 'ac3', 'aac', 'dts', 'dtsx', 'truehd', 'atmos', 'flac', 'opus', 'lpcm', 'pcm',
  '240p', '360p', '480p', '540p', '576p', '720p', '1080p', '1440p', '2160p', '4320p', '2k', '4k', '8k', 'uhd',
  '8bit', '10bit', '12bit', '14bit', '16bit', '60fps', '120fps', '144fps', '240fps',
  'esub', 'esubs', 'msub', 'msubs', 'multi', 'dual',
  'telugu', 'tamil', 'hindi', 'malayalam', 'kannada', 'english', 'japanese', 'korean',
  'eng', 'hin', 'tam', 'tel', 'mal', 'kan', 'ben', 'pun', 'jpn', 'kor', 'ara', 'spa', 'fra', 'ger', 'ita', 'rus', 'chi',
  'amzn', 'nf', 'dsnp', 'zee5', 'sunnxt', 'snxt', 'jiohs', 'jhs', 'aha', 'sony', 'etvwin', 'hotstar', 'dplus', 'hmax', 'pcok', 'mgmplus', 'appletv',
  'extended', 'uncut', 'unrated', 'repack', 'proper', 'imax', 'hybrid', 'internal',
  'final', 'part', 'two', 'one', 'edition', 'cut', 'version', 'movie', 'film', 'series'
]);

const KNOWN_RELEASE_GROUPS = new Set([
  'pahe', 'pahein', 'yts', 'ytslt', 'yify', 'rarbg', 'psa', 'fgt', 'ntg',
  'evo', 'ion10', 'cmrg', 'flux', 'tepes', 'sigma', 'roccat', 'sparks',
  'vext', 'ultrahdclub', 'smurf', 'oft', 'mkvcage', 'agat', 'mzabi',
  'mrtrj', 'mrn', 'tommy', 'galaxytv', 'hone', 'qxr', 'r4rbg', 'teamx',
  'spidey', 'mkv4u', 'mkv4k', 'dhd', 'dudu', 'de3pm', 'tgx', 'galaxyrg',
  'telly', 'tigole', 'ctrlhd', 'playweb', 'ripper'
]);

function splitExtension(filename) {
  // Telegram/Drive listings commonly append size after the media extension:
  // "Movie.2024.1080p.mkv [12.68 GB]". Keep the extension visible to the
  // release-group stripper while leaving size extraction to the caller.
  const value = String(filename || '')
    .replace(/(\\.(?:mkv|mp4|m4v|avi|mov|m2ts|ts|webm|wmv|flv|mpg|mpeg|3gp|iso|zip|rar|7z))\\s*\\[\\s*\\d+(?:[.,]\\d+)?\\s*(?:TB|TiB|GB|GiB|MB|MiB|KB|KiB)\\s*\\]\\s*$/i, '$1')
    .trim();
  const match = value.match(MEDIA_EXTENSION_RE);
  return match
    ? { stem: value.slice(0, -match[0].length), extension: match[0] }
    : { stem: value, extension: '' };
}

function stripTrailingRipperTag(filename) {
  const input = String(filename || '').trim();
  if (!input) return '';

  const { stem, extension } = splitExtension(input);
  // Only inspect the final separator. A greedy suffix regex can mistake the
  // hyphen in WEB-DL for a release-group separator and delete the real metadata.
  const separatorIndex = Math.max(stem.lastIndexOf('-'), stem.lastIndexOf('.'), stem.lastIndexOf('_'));
  if (separatorIndex < 0) return input;

  const tag = stem.slice(separatorIndex + 1);
  if (!/^[A-Za-z0-9][A-Za-z0-9._+]{1,31}$/.test(tag)) return input;

  const tagKey = tag.toLowerCase().replace(/[._+]/g, '');
  if (PROTECTED_SUFFIXES.has(tagKey)) return input;

  // Numeric suffixes (for example the ".264" in H.264) are never group tags.
  if (!/[A-Za-z]/.test(tag)) return input;

  const prefix = stem.slice(0, separatorIndex).trimEnd();
  if (!prefix) return input;

  const hasReleaseMetadata = /\b(?:19|20)\d{2}\b|\b(?:4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|8k|4k|uhd|web[\s._-]*dl|web[\s._-]*rip|blu[\s._-]*ray|bd-?rip|brrip|remux|hdr(?:10\+?)?|dovi|hevc|x26[456]|h\.?26[456]|avc|av1|vvc|ddp|eac3|truehd|dts|aac)\b/i.test(prefix);
  const hasReleaseGroupShape =
    /^[A-Z0-9][A-Z0-9._+]{2,}$/.test(tag) ||
    /[a-z][A-Z]|\d[A-Z]|[A-Z].*[A-Z]/.test(tag) ||
    KNOWN_RELEASE_GROUPS.has(tagKey);

  if (!hasReleaseMetadata || !hasReleaseGroupShape) return input;
  return prefix + extension;
}

function normalizeReleaseFilename(filename) {
  const input = String(filename || '').trim();
  if (!input) return '';

  const withoutRipper = stripTrailingRipperTag(input);
  const parts = splitExtension(withoutRipper);
  const decimalMarker = '\uE000';
  const codecDotMarker = '\uE001';
  let stem = parts.stem.replace(/\bH\.(264|265|266)\b/gi,
    (_match, codec) => 'H' + codecDotMarker + codec);
  stem = stem.replace(/(^|[^\d])(\d{1,2})\.(\d{1,2})(?!\d)/g,
    (_match, prefix, left, right) => prefix + left + decimalMarker + right);
  stem = stem.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  stem = stem.split(decimalMarker).join('.').split(codecDotMarker).join('.');

  // Drop a duplicated dotted/space-separated initialism only when the next
  // title words prove it is an expansion (O.M.Operation... -> Operation...).
  const tokens = stem.split(/\s+/).filter(Boolean);
  let initials = [];
  let prefixCount = 0;
  while (prefixCount < 5 && /^[A-Za-z]$/.test(tokens[prefixCount] || '')) {
    initials.push(tokens[prefixCount].toUpperCase());
    prefixCount++;
  }
  if (initials.length < 2 && /^[A-Z]{2,5}$/.test(tokens[0] || '')) {
    initials = tokens[0].split('');
    prefixCount = 1;
  }
  if (initials.length >= 2 && initials.length <= 5) {
    const expanded = tokens.slice(prefixCount, prefixCount + initials.length);
    const matches = expanded.length === initials.length && expanded.every((word, index) =>
      word.length >= 3 && word[0].toUpperCase() === initials[index]
    );
    if (matches && tokens.slice(prefixCount).join(' ').length >= 4) {
      stem = tokens.slice(prefixCount).join(' ');
    }
  }

  return stem ? stem + parts.extension : parts.extension;
}

module.exports = { stripTrailingRipperTag, normalizeReleaseFilename };
