'use strict';

function comparableUrl(value) {
  const raw = String(value || '').trim().replace(/^http:\/\//i, 'https://');
  try {
    const parsed = new URL(raw);
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.toString().replace(/\/$/, '');
  } catch (_) {
    return raw;
  }
}

function getLinkPurposeMap(message) {
  const purposes = new Map();
  for (const link of (message && Array.isArray(message.links) ? message.links : [])) {
    if (link && link.url) purposes.set(comparableUrl(link.url), link.purpose || 'unknown');
  }
  return purposes;
}

function shouldSkipMessageForImport(message) {
  const classification = message && message.classification;
  if (!classification) return false; // legacy exports are parsed conservatively downstream
  // Mixed download/promotion posts are kept: promotion text must never hide valid files.
  if (classification.is_download) return false;
  return !!(classification.is_promotion || classification.needs_review || !classification.is_download);
}

function isImportableLink(url, purposes) {
  if (!(purposes instanceof Map) || purposes.size === 0) return true; // legacy exports without link annotations
  const purpose = purposes.get(comparableUrl(url));
  return purpose === 'download';
}

module.exports = { comparableUrl, getLinkPurposeMap, shouldSkipMessageForImport, isImportableLink };
