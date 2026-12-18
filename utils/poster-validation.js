'use strict';

const axios = require('axios');

const TRUSTED_POSTER_HOSTS = new Set([
  'image.tmdb.org',
  'm.media-amazon.com',
  'images-na.ssl-images-amazon.com',
]);

async function validatePosterUrl(value, head = axios.head) {
  const raw = String(value || '').trim();
  if (!raw) return null;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch (_) {
    return null;
  }

  if (parsed.protocol === 'http:') parsed.protocol = 'https:';
  if (parsed.protocol !== 'https:' || !TRUSTED_POSTER_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }

  const url = parsed.toString();
  if (parsed.hostname.toLowerCase() === 'image.tmdb.org') {
    return /^\/t\/p\/(?:w\d+|original)\//i.test(parsed.pathname) && parsed.pathname.length > 12
      ? url : null;
  }

  try {
    const response = await head(url, { timeout: 6000, maxRedirects: 3 });
    const status = Number(response && response.status);
    if (!(status >= 200 && status < 400)) return null;

    const headers = response && response.headers ? response.headers : {};
    const contentType = String(headers['content-type'] || headers['Content-Type'] || '').toLowerCase();
    if (contentType && !contentType.startsWith('image/')) return null;
    return url;
  } catch (_) {
    return null;
  }
}

module.exports = { validatePosterUrl };
