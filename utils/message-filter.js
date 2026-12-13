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

function isImportableLink(url, purposes, options = {}) {
  if (!(purposes instanceof Map) || purposes.size === 0) return true;
  const purpose = purposes.get(comparableUrl(url));
  if (purpose === 'promotion') return false;
  if (purpose === 'download') return true;
  return !!(options && options.parserConfirmed);
}

module.exports = { comparableUrl, getLinkPurposeMap, shouldSkipMessageForImport, isImportableLink };
