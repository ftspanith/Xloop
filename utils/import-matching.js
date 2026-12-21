'use strict';

const { comparableUrl, normalizeDownloadUrl } = require('./link-normalization');

function compatibleType(candidateType, incomingType) {
  const candidate = String(candidateType || 'movie').toLowerCase();
  const incoming = String(incomingType || 'movie').toLowerCase();
  if (incoming === 'series' || incoming === 'anime') return candidate === 'series' || candidate === 'anime';
  return candidate === 'movie';
}

function normalizeIdentityTitle(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\\u0300-\\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

// Only a user-reviewed Cloud Link metadata match may replace a populated
// identity. Require the same normalized title, compatible media type and a
// plausible year so same-name films cannot hijack series metadata.
function isSafeMetadataRefresh(existing, incoming = {}) {
  if (!existing || incoming.refreshMetadata !== true) return false;
  const currentTitle = normalizeIdentityTitle(existing.title);
  const incomingTitle = normalizeIdentityTitle(incoming.title);
  if (!currentTitle || currentTitle !== incomingTitle) return false;
  if (!compatibleType(existing.type, incoming.type)) return false;

  const currentYear = Number(existing.year) || null;
  const incomingYear = Number(incoming.year) || null;
  if (currentYear && incomingYear && Math.abs(currentYear - incomingYear) > 3) return false;
  return true;
}

function selectExistingMovie(candidates, options = {}) {
  const rows = Array.isArray(candidates) ? candidates : [];
  const tmdbId = options.tmdbId == null ? '' : String(options.tmdbId).trim();
  const imdbId = options.imdbId == null ? '' : String(options.imdbId).trim();
  const type = options.type || 'movie';

  if (tmdbId) {
    const byId = rows.find(row => String(row && row.tmdbId || '') === tmdbId && compatibleType(row.type, type));
    if (byId) return byId;
  }
  if (imdbId) {
    const byId = rows.find(row => String(row && row.imdbId || '') === imdbId && compatibleType(row.type, type));
    if (byId) return byId;
  }

  const typed = rows.filter(row => row && compatibleType(row.type, type));
  if (options.year != null && Number.isFinite(Number(options.year))) {
    const exactYear = typed.filter(row => Number(row.year) === Number(options.year));
    return exactYear.length === 1 ? exactYear[0] : null;
  }
  return null;
}

function cleanFilename(value) {
  return String(value || '').trim().replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\s+/g, ' ');
}

function sameEpisodeSlot(a, b) {
  return (a.season ?? null) === (b.season ?? null)
    && (a.episode ?? null) === (b.episode ?? null)
    && !!a.isSeasonPack === !!b.isSeasonPack
    && (a.seasonStart ?? null) === (b.seasonStart ?? null)
    && (a.seasonEnd ?? null) === (b.seasonEnd ?? null);
}

function sameFileVariant(existing, incoming) {
  if (!sameEpisodeSlot(existing, incoming)) return false;
  const oldName = cleanFilename(existing.filename);
  const newName = cleanFilename(incoming.filename);
  if (oldName || newName) return !!oldName && !!newName && oldName === newName;

  const quality = String(incoming.quality || '').toLowerCase();
  if (!quality || quality !== String(existing.quality || '').toLowerCase()) return false;
  const oldSize = String(existing.size || '').replace(/\s/g, '').toLowerCase();
  const newSize = String(incoming.size || '').replace(/\s/g, '').toLowerCase();
  const signals = ['codec', 'hdr', 'audio', 'language'];
  const known = signals.filter(key => existing[key] || incoming[key]);
  // Equal file sizes alone do not prove two rows are the same encode.
  // Require at least two matching technical signals before merging.
  if (known.length < 2) return false;
  if (oldSize && newSize && oldSize !== newSize) return false;
  return known.every(key =>
    String(existing[key] || '').toLowerCase() === String(incoming[key] || '').toLowerCase()
  );
}

function mergeDownloadVariants(existingDownloads, incomingDownloads) {
  const target = Array.isArray(existingDownloads) ? existingDownloads : [];
  let addedLinks = 0;
  let addedVariants = 0;
  let duplicateLinks = 0;

  for (const rawIncoming of (Array.isArray(incomingDownloads) ? incomingDownloads : [])) {
    if (!rawIncoming || typeof rawIncoming !== 'object') continue;
    const incoming = { ...rawIncoming };
    const links = (Array.isArray(incoming.links) ? incoming.links : [])
      .filter(link => link && link.url)
      .map(link => ({ ...link, url: normalizeDownloadUrl(link.url) }));
    if (!links.length) continue;

    const knownUrls = new Set();
    for (const download of target) {
      for (const link of (download.links || [])) {
        if (link && link.url) knownUrls.add(comparableUrl(link.url));
      }
    }

    const newLinks = [];
    for (const link of links) {
      const key = comparableUrl(link.url);
      if (!key || knownUrls.has(key)) { duplicateLinks++; continue; }
      knownUrls.add(key);
      newLinks.push(link);
    }
    if (!newLinks.length) continue;

    const match = target.find(download => sameFileVariant(download, incoming));
    if (match) {
      if (!Array.isArray(match.links)) match.links = [];
      const rowUrls = new Set(match.links.filter(link => link && link.url).map(link => comparableUrl(link.url)));
      for (const link of newLinks) {
        const key = comparableUrl(link.url);
        if (rowUrls.has(key)) { duplicateLinks++; continue; }
        match.links.push(link);
        rowUrls.add(key);
        addedLinks++;
      }
    } else {
      target.push({ ...incoming, links: newLinks });
      addedVariants++;
      addedLinks += newLinks.length;
    }
  }

  return { downloads: target, addedLinks, addedVariants, duplicateLinks };
}

module.exports = { compatibleType, isSafeMetadataRefresh, normalizeIdentityTitle, selectExistingMovie, cleanFilename, sameFileVariant, mergeDownloadVariants };
