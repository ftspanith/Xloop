'use strict';

function compatibleType(candidateType, incomingType) {
  const candidate = String(candidateType || 'movie').toLowerCase();
  const incoming = String(incomingType || 'movie').toLowerCase();
  if (incoming === 'series' || incoming === 'anime') return candidate === 'series' || candidate === 'anime';
  return candidate === 'movie';
}

/**
 * Select an existing catalogue record only when the identity is unambiguous.
 * A missing year is not permission to merge different remakes/franchises.
 */
function selectExistingMovie(candidates, options = {}) {
  const rows = Array.isArray(candidates) ? candidates : [];
  const tmdbId = options.tmdbId == null ? '' : String(options.tmdbId).trim();
  if (tmdbId) {
    const byId = rows.find(row => String(row && row.tmdbId || '') === tmdbId && compatibleType(row.type, options.type));
    if (byId) return byId;
  }

  const incomingType = options.type || 'movie';
  const typed = rows.filter(row => row && compatibleType(row.type, incomingType));
  if (options.year != null && Number.isFinite(Number(options.year))) {
    const year = Number(options.year);
    const exactYear = typed.filter(row => Number(row.year) === year);
    return exactYear.length === 1 ? exactYear[0] : null;
  }

  // A title without a source year cannot distinguish remakes. Require a verified
  // TMDB identity (handled above) rather than guessing from a lone title candidate.
  return null;
}

module.exports = { compatibleType, selectExistingMovie };
