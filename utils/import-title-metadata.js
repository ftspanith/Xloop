'use strict';

const {
  cleanTitleForApi,
  isJunkTitle,
  isGenericTitleCandidate,
  pickBestTitleFromSources,
} = require('./parser');
const { stringSimilarity, normalizeMatchTitle } = require('./tmdbSearch');

const MEDIA_EXTENSION_RE = /\.(?:mkv|mp4|m4v|avi|mov|m2ts|ts|webm|wmv|flv|mpg|mpeg|3gp|iso|zip|rar|7z)$/i;

function addKnownSeriesSearchAliases(candidates, parsed = {}) {
  const isSeries = !!parsed.isSeries || parsed.contentType === 'series' || parsed.contentType === 'anime';
  if (!isSeries) return candidates;

  const compact = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const hasUnstoppable = candidates.some(value => compact(value) === 'unstoppable');
  if (!hasUnstoppable) return candidates;

  // GDFlix/Aha headings shorten this show to "Unstoppable", while the TV
  // catalogue identity is "Unstoppable with NBK". Search the catalogue name
  // first, then retain the provider title as a fallback/display input.
  const alias = 'Unstoppable with NBK';
  return [alias, ...candidates.filter(value => compact(value) !== compact(alias))];
}

function buildImportTitleCandidates(parsed = {}) {
  // Pack imports carry a canonical parent title separately from each child
  // filename. Do not let episode subtitles replace the series identity.
  if (parsed.packTitle) {
    const packTitle = cleanTitleForApi(parsed.packTitle, parsed.messageYear || parsed.year || null);
    if (packTitle && packTitle.length >= 2 && !isGenericTitleCandidate(packTitle) &&
        !isJunkTitle(packTitle, parsed.messageYear || parsed.year || null, false)) {
      return addKnownSeriesSearchAliases([packTitle], parsed);
    }
  }

  const downloads = Array.isArray(parsed.downloads) ? parsed.downloads : [];
  const sources = [
    parsed.title,
    parsed.rawTitle,
    ...downloads.map(file => file && file.filename),
  ].map(value => String(value || '').trim()).filter(Boolean);

  const isSeries = !!parsed.isSeries || parsed.contentType === 'series' || parsed.contentType === 'anime';
  const yearHint = isSeries
    ? (parsed.messageYear || null)
    : (parsed.messageYear || parsed.year || null);
  const best = pickBestTitleFromSources(sources, yearHint);
  const orderedSources = [best && best.clean, ...sources];
  const candidates = [];
  const seen = new Set();

  for (const source of orderedSources) {
    const clean = cleanTitleForApi(source, yearHint);
    if (!clean || clean.length < 2 || isGenericTitleCandidate(clean)) continue;
    const hasMediaContext = MEDIA_EXTENSION_RE.test(source);
    if (isJunkTitle(clean, yearHint, hasMediaContext)) continue;

    const key = normalizeMatchTitle(clean);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    candidates.push(clean);
    if (candidates.length >= 4) break;
  }

  return addKnownSeriesSearchAliases(candidates, parsed);
}

function metadataResultsAgree(primary, secondary, options = {}) {
  if (!primary || !secondary) return false;

  const primaryId = String(primary.imdbId || '').trim().toLowerCase();
  const secondaryId = String(secondary.imdbId || '').trim().toLowerCase();
  const hasBothIds = !!(primaryId && secondaryId);
  if (hasBothIds && primaryId !== secondaryId) return false;

  const normalizeType = value => {
    const type = String(value || '').toLowerCase();
    if (type === 'movie' || type === 'film') return 'movie';
    if (type === 'series' || type === 'tv' || type === 'anime') return 'series';
    return '';
  };
  const primaryType = normalizeType(primary.type || primary.media_type);
  const secondaryType = normalizeType(secondary.type || secondary.media_type);
  if (primaryType && secondaryType && primaryType !== secondaryType) return false;

  // A shared IMDb ID is the strongest cross-provider identity signal.
  if (hasBothIds && primaryId === secondaryId) return true;

  const primaryTitle = String(primary.title || primary.name || '').trim();
  const secondaryTitle = String(secondary.title || secondary.name || '').trim();
  if (!primaryTitle || !secondaryTitle || stringSimilarity(primaryTitle, secondaryTitle) < 0.86) {
    return false;
  }

  const firstYear = Number(primary.year) || null;
  const secondYear = Number(secondary.year) || null;
  if (firstYear && secondYear) {
    const yearLimit = options.isSeries || primaryType === 'series' ? 5 : 2;
    if (Math.abs(firstYear - secondYear) > yearLimit) return false;
  }

  return true;
}

module.exports = { buildImportTitleCandidates, metadataResultsAgree };
