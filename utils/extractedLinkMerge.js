'use strict';

const { sanitizeExtractedSize } = require('./parser');
const { normalizeReleaseFilename } = require('./filename-normalizer');

const MEDIA_FILE_EXTENSION_RE = /\.(?:mkv|mp4|m4v|avi|mov|m2ts|ts|webm|wmv|flv|mpg|mpeg|3gp|iso|zip|rar|7z)$/i;

function isBlank(value) {
  return value == null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0);
}

function buildMissingMetadataUpdate(existing = {}, incoming = {}) {
  const set = {};
  const fillOnlyWhenBlank = [
    'title', 'rawTitle', 'messageId', 'messageYear', 'fileYear', 'year',
    'size', 'language', 'season', 'episode', 'seasonStart', 'seasonEnd', 'filename', 'codec', 'hdr',
    'audio', 'source', 'container', 'bitDepth', 'audioChannels',
    'runtimeMinutes', 'duration', 'certification', 'aspectRatio',
    'bypassedUrl', 'contentType', 'imdbId', 'tmdbIdHint', 'date',
  ];

  for (const field of fillOnlyWhenBlank) {
    if (isBlank(existing[field]) && !isBlank(incoming[field])) {
      set[field] = incoming[field];
    }
  }

  // Re-normalize only actual media filenames on re-import. Provider labels and
  // opaque filenames without a media extension are not safe to rewrite.
  if (!isBlank(existing.filename) && MEDIA_FILE_EXTENSION_RE.test(String(existing.filename).trim())) {
    const normalizedFilename = normalizeReleaseFilename(existing.filename);
    if (normalizedFilename && normalizedFilename !== existing.filename) {
      set.filename = normalizedFilename;
    }
  }

  // Repair previously scraped corrupt bitrate/URL-hash sizes (e.g. "7395KB", "6.10Mb", "1.192KB")
  if (!isBlank(existing.size)) {
    const fnCtx = existing.filename || incoming.filename || '';
    const titleCtx = existing.rawTitle || incoming.rawTitle || '';
    const cleanedExistingSize = sanitizeExtractedSize(existing.size, fnCtx, titleCtx);
    const cleanedIncomingSize = incoming.size ? sanitizeExtractedSize(incoming.size, fnCtx, titleCtx) : '';
    if (cleanedExistingSize !== String(existing.size || '').trim() && !cleanedExistingSize) {
      set.size = cleanedIncomingSize || '';
    } else if (!cleanedExistingSize && cleanedIncomingSize) {
      set.size = cleanedIncomingSize;
    } else if (/KB$/i.test(String(existing.size).trim()) && cleanedIncomingSize && !/KB$/i.test(cleanedIncomingSize)) {
      set.size = cleanedIncomingSize;
    }
  }

  // A generic HD value is a parser fallback; a concrete resolution is richer.
  if ((!existing.quality || existing.quality === 'HD') &&
      incoming.quality && incoming.quality !== 'HD') {
    set.quality = incoming.quality;
  }

  // Positive, explicit flags can enrich an earlier parse that lacked the marker.
  if (incoming.isRepack === true && existing.isRepack !== true) set.isRepack = true;
  if (incoming.isIMAX === true && existing.isIMAX !== true) set.isIMAX = true;
  if (incoming.isSeries === true && existing.isSeries !== true) set.isSeries = true;
  if (incoming.isSeasonPack === true && existing.isSeasonPack !== true) set.isSeasonPack = true;

  if (incoming.releaseType === 'Repack' && existing.releaseType !== 'Repack') {
    set.releaseType = 'Repack';
  } else if (isBlank(existing.releaseType) && !isBlank(incoming.releaseType)) {
    set.releaseType = incoming.releaseType;
  }

  const oldLanguageType = String(existing.languageType || '').toLowerCase();
  const newLanguageType = String(incoming.languageType || '').toLowerCase();
  if (!newLanguageType || oldLanguageType === newLanguageType) {
    // No change.
  } else if (!oldLanguageType || (oldLanguageType === 'single' && ['dual', 'multi'].includes(newLanguageType))) {
    set.languageType = incoming.languageType;
  }

  if (Number(incoming.languageCount) > Number(existing.languageCount || 0)) {
    set.languageCount = Number(incoming.languageCount);
  }

  if ((!Array.isArray(existing.audioTracks) || existing.audioTracks.length < 2) &&
      Array.isArray(incoming.audioTracks) && incoming.audioTracks.length >= 2) {
    set.audioTracks = incoming.audioTracks.slice(0, 8);
  }

  if ((!Array.isArray(existing.yearCandidates) || existing.yearCandidates.length === 0) &&
      Array.isArray(incoming.yearCandidates) && incoming.yearCandidates.length) {
    set.yearCandidates = incoming.yearCandidates;
  }

  return set;
}

module.exports = { isBlank, buildMissingMetadataUpdate };
