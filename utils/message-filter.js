'use strict';

const { comparableUrl } = require('./link-normalization');

function getLinkPurposeMap(message) {
  const msg = message || {};
  const purposes = new Map();
  const add = (value, purpose) => {
    if (!value) return;
    const key = comparableUrl(value);
    if (key) purposes.set(key, String(purpose || 'unknown').toLowerCase());
  };

  for (const link of (Array.isArray(msg.links) ? msg.links : [])) {
    if (link) add(link.url || link.href, link.purpose);
  }
  for (const entity of (Array.isArray(msg.entities) ? msg.entities : [])) {
    if (entity) add(entity.url || entity.href, entity.purpose);
  }
  for (const button of (Array.isArray(msg.buttons) ? msg.buttons : [])) {
    if (button) add(button.url || button.href, button.purpose);
  }

  const markup = msg.reply_markup || {};
  const rows = markup.inline_keyboard || markup.rows || [];
  for (const row of (Array.isArray(rows) ? rows : [])) {
    for (const button of (Array.isArray(row) ? row : [])) {
      if (button) add(button.url || button.href, button.purpose);
    }
  }

  const metadata = msg.content_metadata || {};
  for (const download of (Array.isArray(metadata.downloads) ? metadata.downloads : [])) {
    if (!download) continue;
    add(download.url, download.purpose);
    for (const link of (Array.isArray(download.links) ? download.links : [])) {
      add(typeof link === 'string' ? link : link && (link.url || link.href),
        typeof link === 'object' && link ? link.purpose || download.purpose : download.purpose);
    }
  }
  for (const part of (Array.isArray(msg.text) ? msg.text : [])) {
    if (part && typeof part === 'object') add(part.href || part.url, part.purpose);
  }
  return purposes;
}

function collectPotentialLinks(message) {
  const msg = message || {};
  const candidates = [];
  const add = (value, purpose) => {
    const url = String(value || '').trim().replace(/[),;.!?]+$/, '');
    if (!url || String(purpose || '').toLowerCase() === 'promotion') return;
    candidates.push(url);
  };

  for (const link of (Array.isArray(msg.links) ? msg.links : [])) {
    if (link) add(link.url || link.href, link.purpose);
  }
  for (const entity of (Array.isArray(msg.entities) ? msg.entities : [])) {
    if (entity) add(entity.url || entity.href, entity.purpose);
  }
  for (const button of (Array.isArray(msg.buttons) ? msg.buttons : [])) {
    if (button) add(button.url || button.href, button.purpose);
  }
  const markup = msg.reply_markup || {};
  const rows = markup.inline_keyboard || markup.rows || [];
  for (const row of (Array.isArray(rows) ? rows : [])) {
    for (const button of (Array.isArray(row) ? row : [])) {
      if (button) add(button.url || button.href, button.purpose);
    }
  }

  const metadata = msg.content_metadata || {};
  for (const download of (Array.isArray(metadata.downloads) ? metadata.downloads : [])) {
    if (!download) continue;
    add(download.url, download.purpose);
    for (const link of (Array.isArray(download.links) ? download.links : [])) {
      add(typeof link === 'string' ? link : link && (link.url || link.href),
        typeof link === 'object' && link ? link.purpose : download.purpose);
    }
  }

  const textParts = [];
  if (typeof msg.text === 'string') textParts.push(msg.text);
  if (typeof msg.raw_text === 'string') textParts.push(msg.raw_text);
  if (Array.isArray(msg.text)) {
    for (const part of msg.text) {
      if (typeof part === 'string') textParts.push(part);
      else if (part) {
        textParts.push(String(part.text || ''));
        add(part.href || part.url, part.purpose);
      }
    }
  }
  for (const text of textParts) {
    const matches = String(text).match(/https?:\/\/[^\s<>"']+/gi) || [];
    for (const url of matches) add(url);
  }
  return [...new Set(candidates)];
}

function isTelegramOnlyOrSocialUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/^www\./, '');
    return host === 't.me' || host.endsWith('.t.me')
      || host === 'telegram.me' || host.endsWith('.telegram.me')
      || host === 'telegram.dog' || host.endsWith('.telegram.dog')
      || host === 'instagram.com' || host.endsWith('.instagram.com')
      || host === 'facebook.com' || host.endsWith('.facebook.com')
      || host === 'x.com' || host.endsWith('.x.com')
      || host === 'twitter.com' || host.endsWith('.twitter.com');
  } catch (_) {
    return true;
  }
}

function shouldSkipMessageForImport(message) {
  const msg = message || {};
  const classification = msg.classification;
  if (!classification || classification.is_download) return false;

  const media = msg.media || {};
  const metadataFile = msg.content_metadata && msg.content_metadata.file;
  const hasFileMedia = ['document', 'video', 'audio'].includes(String(media.media_type || '').toLowerCase())
    || !!(media.file_name || media.filename || (metadataFile && metadataFile.filename));

  const hasPotentialDownloadLink = collectPotentialLinks(msg)
    .some(url => !isTelegramOnlyOrSocialUrl(url));

  // Only discard posts confidently classified as promotion-only and lacking
  // every known source of a possible file URL or attached file.
  return !!(classification.is_promotion && !hasPotentialDownloadLink && !hasFileMedia);
}
function hasExplicitFileEvidence(value) {
  try {
    const parsed = new URL(String(value || ''));
    const host = parsed.hostname.toLowerCase();
    if (/(^|\.)(gdflix|gdlink|hubcloud|drivehub|filepress|fpgo|dtflix|dotflix|tmbcloud|filebee|gofile|pixeldrain|1fichier)(\.|$)/i.test(host)
      || /(^|\.)(drive\.google|dropbox|mediafire|mega\.nz|onedrive)(\.|$)/i.test(host)) return true;
    if (/\.(mkv|mp4|avi|mov|m2ts|ts|zip|rar|7z|iso)(?:$|[?#])/i.test(parsed.pathname)) return true;
    return /\/(?:file|files|download|downloads|uploads?|d|dl|f)\/[a-z0-9_-]{3,}(?:\/|$)/i.test(parsed.pathname);
  } catch (_) {
    return false;
  }
}
function isImportableLink(url, purposes, options = {}) {
  if (!(purposes instanceof Map) || purposes.size === 0) return true;
  const purpose = purposes.get(comparableUrl(url));
  if (purpose === 'promotion') return false;
  if (purpose === 'download') return true;
  // Parser confirmation alone is not enough for links whose classifier
  // purpose is unknown; shorteners and promotion redirects can parse as URLs too.
  return !!(options && options.parserConfirmed && hasExplicitFileEvidence(url));
}

module.exports = { comparableUrl, getLinkPurposeMap, shouldSkipMessageForImport, isImportableLink };
