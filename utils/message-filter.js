'use strict';

const { comparableUrl } = require('./link-normalization');

function getLinkPurposeMap(message) {
  const purposes = new Map();
  for (const link of (message && Array.isArray(message.links) ? message.links : [])) {
    if (link && link.url) purposes.set(comparableUrl(link.url), link.purpose || 'unknown');
  }
  return purposes;
}

function shouldSkipMessageForImport(message) {
  const classification = message && message.classification;
  if (!classification) return false;
  if (classification.is_download) return false;

  const links = message && Array.isArray(message.links) ? message.links : [];
  const hasFileMedia = !!(message && message.media && ['document', 'video', 'audio'].includes(message.media.media_type));
  const hasPotentialDownloadLink = links.some(link => link && link.url &&
    link.purpose !== 'promotion' &&
    !/(^|\.)((t\.me)|(telegram\.me)|(telegram\.dog))$/i.test(String(link.host || '')));

  if (classification.is_promotion && !hasPotentialDownloadLink && !hasFileMedia) return true;
  // Review/unknown messages are not discarded here; the parser gets to inspect them.
  return false;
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
