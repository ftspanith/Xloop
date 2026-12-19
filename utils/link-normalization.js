'use strict';
const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|avif|svg|bmp|ico)(?:$|[?#])/i;
const NON_FILE_STREAM_RE = /\.(?:m3u8|mpd|m4s)(?:$|[?#])/i;

function normalizeDownloadUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) return raw;
    if (parsed.protocol === 'http:') parsed.protocol = 'https:';
    const host = parsed.hostname.toLowerCase();
    if (/^(?:[a-z0-9-]+\.)*gdflix\.(?:dev|to|one|link|net|dad|cfd|io|xyz)$/i.test(host) || host === 'gdlink.dev') {
      parsed.hostname = 'gdflix.dev';
    } else if (/^(?:[a-z0-9-]+\.)*hubcloud\.(?:foo|one|art|cx|lol|bz|club|in|to|work|zone|dev|me|best|ist|mov)$/i.test(host)
      || /^(?:[a-z0-9-]+\.)*drivehub\.(?:dev|to|in|online)$/i.test(host)) {
      parsed.hostname = 'hubcloud.one';
    } else {
      parsed.hostname = host;
    }
    // Retain the full file path, case-sensitive ID, query token and fragment.
    return parsed.toString();
  } catch (_) {
    return raw;
  }
}

function comparableUrl(value) {
  return normalizeDownloadUrl(value);
}

function isBareDomainUrl(value) {
  const normalized = normalizeDownloadUrl(value);
  if (!normalized) return true;
  try {
    const parsed = new URL(normalized);
    return parsed.pathname === '/' && !parsed.search && !parsed.hash;
  } catch (_) {
    return true;
  }
}

function isJunkDownloadUrl(value) {
  const normalized = normalizeDownloadUrl(value);
  if (!normalized) return true;
  try {
    const parsed = new URL(normalized);
    // Do not reject generic /uploads, /static, /assets or CDN file paths.
    return IMAGE_EXT_RE.test(parsed.pathname) || NON_FILE_STREAM_RE.test(parsed.pathname);
  } catch (_) {
    return false;
  }
}

module.exports = { normalizeDownloadUrl, comparableUrl, isBareDomainUrl, isJunkDownloadUrl };
