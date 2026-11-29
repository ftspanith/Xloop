'use strict';

/**
 * utils/nearTitleMatch.js
 * Shared near-title normalization, fuzzy scoring, sequel protection,
 * URL/ID deduplication, and MongoDB candidate lookup across XLOOP.
 */

const { cleanTitleForApi, normalizeGdflixUrl, stripEmojis } = require('./parser');

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'by', 'and', 'or', 'vs', 'with',
]);

const LEADING_ARTICLE_RE = /^(?:the|a|an)\s+/i;

const NUMBER_WORDS = new Map([
  ['one', '1'], ['two', '2'], ['three', '3'], ['four', '4'], ['five', '5'],
  ['six', '6'], ['seven', '7'], ['eight', '8'], ['nine', '9'], ['ten', '10'],
  ['eleven', '11'], ['twelve', '12'], ['i', '1'], ['ii', '2'], ['iii', '3'],
  ['iv', '4'], ['v', '5'], ['vi', '6'], ['vii', '7'], ['viii', '8'], ['ix', '9'], ['x', '10'],
]);

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function levenshtein(a, b, maxDist = 64) {
  const L = Array.from(String(a || ''));
  const R = Array.from(String(b || ''));
  if (a === b) return 0;
  if (!L.length) return R.length;
  if (!R.length) return L.length;
  if (Math.abs(L.length - R.length) > maxDist) return maxDist + 1;
  let prev = Array.from({ length: R.length + 1 }, (_, i) => i);
  for (let i = 1; i <= L.length; i++) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= R.length; j++) {
      curr[j] = Math.min(
        curr[j - 1] + 1,
        prev[j] + 1,
        prev[j - 1] + (L[i - 1] === R[j - 1] ? 0 : 1)
      );
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    prev = curr;
  }
  return prev[R.length];
}

/**
 * Normalize a movie/series title for fuzzy & punctuation-insensitive matching.
 * Converts Roman/word sequel markers after Part/Chapter/Vol/trailing position to digits,
 * preserves meaningful Unicode letters/numbers, and strips punctuation noise.
 */
function normalizeTitleForMatch(rawTitle) {
  const cleaned = cleanTitleForApi(stripEmojis(String(rawTitle || ''))) || String(rawTitle || '');
  let base = cleaned
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Canonicalize sequel Roman numerals & number words when they follow Part/Chapter/Vol
  // or appear as a standalone trailing sequel marker (avoid converting standalone "I" / "V" titles).
  const rawTokens = base.split(' ').filter(Boolean);
  const canonicalTokens = rawTokens.map((tok, idx) => {
    const prev = idx > 0 ? rawTokens[idx - 1] : '';
    const isAfterDesignator = /^(part|pt|chapter|ch|vol|volume|book|phase|season)$/i.test(prev);
    const isTrailingRoman = idx > 0 && idx === rawTokens.length - 1 && /^(ii|iii|iv|vi|vii|viii|ix)$/i.test(tok);
    const isTrailingWord = idx > 0 && idx === rawTokens.length - 1 && /^(two|three|four|five)$/i.test(tok);
    if ((isAfterDesignator || isTrailingRoman || isTrailingWord) && NUMBER_WORDS.has(tok)) {
      return NUMBER_WORDS.get(tok);
    }
    return tok;
  });

  const spaced = canonicalTokens.join(' ');
  const compact = spaced.replace(/\s+/g, '');
  const coreSpaced = spaced.replace(LEADING_ARTICLE_RE, '').trim() || spaced;
  const coreCompact = coreSpaced.replace(/\s+/g, '');
  const sigTokens = canonicalTokens.filter(t => t.length >= 2 && !STOPWORDS.has(t));

  return {
    cleaned,
    spaced,
    compact,
    coreSpaced,
    coreCompact,
    tokens: canonicalTokens,
    sigTokens: sigTokens.length ? sigTokens : canonicalTokens,
  };
}

/**
 * Extract explicit sequel marker 1..20 if present (e.g., "Part 2", "Chapter 3", "Pushpa 2").
 * Avoids mistaking release years (e.g. "1917", "2012", "2898") for sequel numbers.
 */
function extractSequelMarker(title) {
  const n = normalizeTitleForMatch(title);
  const tokens = n.tokens;
  if (!tokens.length) return '';

  // Look for explicit designator + small integer
  for (let i = 0; i < tokens.length - 1; i++) {
    if (/^(part|pt|chapter|ch|vol|volume|book)$/.test(tokens[i])) {
      const next = tokens[i + 1];
      if (/^\d{1,2}$/.test(next) && Number(next) >= 1 && Number(next) <= 20) {
        return String(Number(next));
      }
    }
  }

  // Trailing or 2nd-to-last small number after an alphabetic title word (e.g. "Pushpa 2" or "Pushpa 2 The Rule")
  for (let i = 1; i < tokens.length; i++) {
    if (/^\d{1,2}$/.test(tokens[i])) {
      const num = Number(tokens[i]);
      if (num >= 2 && num <= 15 && /[a-z]/i.test(tokens[i - 1])) {
        return String(num);
      }
    }
  }
  return '';
}

function sequelMarkersConflict(titleA, titleB) {
  const seqA = extractSequelMarker(titleA);
  const seqB = extractSequelMarker(titleB);
  if (!seqA && !seqB) return false;
  if (seqA && seqB) return seqA !== seqB;
  // One has explicit sequel >= 2 and the other has no sequel marker at all -> conflict!
  const nonEmpty = seqA || seqB;
  return Number(nonEmpty) >= 2;
}

/**
 * Score title + optional year/type similarity between a query title and candidate doc.
 * Returns { score (0..1.1), reason, sequelConflict, yearConflict }.
 */
function scoreTitleSimilarity(queryTitle, candidateTitle, options = {}) {
  const qNorm = normalizeTitleForMatch(queryTitle);
  const cNorm = normalizeTitleForMatch(candidateTitle);
  if (!qNorm.compact || !cNorm.compact) {
    return { score: 0, reason: 'empty', sequelConflict: false, yearConflict: false };
  }

  // Also compare raw lowercased compacted strings in case cleanTitleForApi stripped a subtitle
  const qRawCompact = String(queryTitle || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const cRawCompact = String(candidateTitle || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

  const sequelConflict = sequelMarkersConflict(queryTitle, candidateTitle);

  let score = 0;
  let reason = 'fuzzy';

  if (qNorm.compact === cNorm.compact || (qRawCompact && qRawCompact === cRawCompact)) {
    score = 1.0;
    reason = 'exact';
  } else if (qNorm.coreCompact === cNorm.coreCompact && qNorm.coreCompact.length >= 4) {
    score = 0.96;
    reason = 'article-normalized';
  } else {
    const minLen = Math.min(qNorm.compact.length, cNorm.compact.length);
    const maxLen = Math.max(qNorm.compact.length, cNorm.compact.length);

    // Protect very short titles ("V", "I", "96", "RRR", "KGF") from accidental loose fuzzy merges
    if (maxLen <= 4) {
      return {
        score: qNorm.compact === cNorm.compact ? 1.0 : 0,
        reason: qNorm.compact === cNorm.compact ? 'exact' : 'short-mismatch',
        sequelConflict,
        yearConflict: false,
      };
    }

    // Compact Levenshtein similarity
    const dist = levenshtein(qNorm.compact, cNorm.compact, Math.ceil(maxLen * 0.45));
    const levSim = Math.max(0, (maxLen - dist) / maxLen);

    // Token Jaccard similarity on significant words (aligning fuzzy 1-edit pairs so union isn't double-counted)
    const qSet = new Set(qNorm.sigTokens);
    const cSet = new Set(cNorm.sigTokens);
    const matchedC = new Set();
    let exactTokenHits = 0;
    let fuzzyTokenHits = 0;
    let pairedCount = 0;
    for (const qt of qSet) {
      if (cSet.has(qt) && !matchedC.has(qt)) {
        matchedC.add(qt);
        exactTokenHits++;
        fuzzyTokenHits++;
        pairedCount++;
      } else {
        const fuzzyTarget = qt.length >= 4 && [...cSet].find(ct => !matchedC.has(ct) && levenshtein(qt, ct, 1) <= 1);
        if (fuzzyTarget) {
          matchedC.add(fuzzyTarget);
          fuzzyTokenHits += 0.88;
          pairedCount++;
        }
      }
    }
    const unionSize = Math.max(1, qSet.size + cSet.size - pairedCount);
    const tokenJaccard = fuzzyTokenHits / unionSize;
    const tokenCoverageMin = Math.min(qSet.size, cSet.size) > 0
      ? exactTokenHits / Math.min(qSet.size, cSet.size)
      : 0;

    // Prefix/containment boost ONLY when no sequel conflict AND overlap covers most tokens
    let containScore = 0;
    if (!sequelConflict && minLen >= 5 && (qNorm.coreCompact.includes(cNorm.coreCompact) || cNorm.coreCompact.includes(qNorm.coreCompact))) {
      const lenRatio = minLen / maxLen;
      if (lenRatio >= 0.65 || (tokenCoverageMin >= 0.99 && Math.min(qSet.size, cSet.size) >= 2)) {
        containScore = 0.72 + lenRatio * 0.22;
      }
    }

    score = Math.max(levSim * 0.6 + tokenJaccard * 0.4, tokenJaccard * 0.96, containScore);
    if (levSim >= 0.85 && tokenJaccard >= 0.65) {
      score = Math.max(score, (levSim + tokenJaccard) / 2);
      reason = 'near-title';
    } else if (containScore > 0 && containScore === score) {
      reason = 'subtitle-match';
    } else if (tokenJaccard >= 0.75) {
      reason = 'token-match';
    }
  }

  // Year compatibility check
  const qYear = Number(options.year || 0) || null;
  const cYear = Number(options.candidateYear || 0) || null;
  const isSeries = Boolean(options.isSeries);
  let yearConflict = false;
  if (qYear && cYear) {
    const diff = Math.abs(qYear - cYear);
    if (diff === 0) {
      score += 0.05;
    } else if (diff === 1) {
      score += 0.01;
    } else if (!isSeries && diff > 2) {
      yearConflict = true;
      score -= 0.35;
    }
  }

  if (sequelConflict) {
    score -= 0.4;
    reason = 'sequel-conflict';
  }

  return {
    score: Number(Math.max(0, Math.min(1.05, score)).toFixed(3)),
    reason,
    sequelConflict,
    yearConflict,
  };
}

/**
 * Extract canonical URL variants + provider file IDs so rotated domains
 * (e.g. gdflix.io/file/XYZ vs gdflix.dev/file/XYZ) still match existing DB cards.
 */
function buildUrlMatchSignals(urls = []) {
  const normalizedUrls = [];
  const fileIdRegexes = [];
  const providerFamilies = new Map();

  const detectFamily = (url) => {
    const u = String(url || '').toLowerCase();
    if (/gdflix|gdlink/.test(u)) return 'gdflix';
    if (/hubcloud|drivehub/.test(u)) return 'hubcloud';
    if (/filepress|fpgo|filebee/.test(u)) return 'filepress';
    if (/tmbcloud/.test(u)) return 'tmbcloud';
    if (/drivenext/.test(u)) return 'drivenext';
    if (/appdrive/.test(u)) return 'appdrive';
    return '';
  };

  for (const raw of urls) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const norm = normalizeGdflixUrl(trimmed) || trimmed;
    normalizedUrls.push(norm);
    if (trimmed !== norm) normalizedUrls.push(trimmed);

    const fam = detectFamily(norm);
    try {
      const parsed = new URL(norm);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const lastSeg = segments[segments.length - 1] || '';
      if (lastSeg.length >= 6 && /^[a-z0-9_-]+$/i.test(lastSeg) && fam) {
        providerFamilies.set(lastSeg, fam);
        if (fileIdRegexes.length < 10) {
          fileIdRegexes.push(new RegExp(escapeRegex(lastSeg), 'i'));
        }
      }
    } catch (_) {}
  }

  return {
    normalizedUrls: [...new Set(normalizedUrls)],
    fileIdRegexes,
    providerFamilies,
    detectFamily,
  };
}

/**
 * Build MongoDB filter patterns capable of fetching near-title candidates
 * despite punctuation, spaces, hyphens, or minor spelling differences.
 */
function buildMongoCandidateOrClauses(titleVariants = []) {
  const clauses = [];
  const seenPattern = new Set();

  const addClause = (regex) => {
    const key = regex.source + '/' + regex.flags;
    if (seenPattern.has(key)) return;
    seenPattern.add(key);
    clauses.push({ title: regex });
  };

  for (const raw of titleVariants) {
    const norm = normalizeTitleForMatch(raw);
    if (!norm.spaced) continue;

    // Exact/cleaned regex
    if (norm.cleaned.length >= 2) {
      addClause(new RegExp('^' + escapeRegex(norm.cleaned) + '$', 'i'));
    }

    // Punctuation-tolerant anchored regex (matches "Spider-Man" for "Spiderman", etc.)
    const chars = Array.from(norm.compact).slice(0, 12);
    if (chars.length >= 4 && chars.length <= 12) {
      addClause(new RegExp(chars.map(c => escapeRegex(c)).join('[\\s.:_\\-]*'), 'i'));
    }

    // Significant tokens (>= 3 chars) so "Pushpa 2" matches "Pushpa 2: The Rule"
    for (const tok of norm.sigTokens.slice(0, 4)) {
      if (tok.length >= 3) {
        addClause(new RegExp(escapeRegex(tok), 'i'));
        // Typo tolerance: 4-char prefix of longer token
        if (tok.length >= 6) {
          addClause(new RegExp(escapeRegex(tok.slice(0, 4)), 'i'));
        }
      }
    }
  }

  return clauses.slice(0, 18);
}

async function execFind(MovieModel, filter, options = {}) {
  if (typeof MovieModel.find !== 'function') return [];
  let q = MovieModel.find(filter);
  if (q && typeof q.select === 'function' && options.select) q = q.select(options.select);
  if (q && typeof q.sort === 'function' && options.sort) q = q.sort(options.sort);
  if (q && typeof q.limit === 'function' && options.limit) q = q.limit(options.limit);
  return (await q) || [];
}

/**
 * Find the best matching existing DB record and ranked near-match candidates.
 * Safe when MovieModel is a partial unit-test mock (only findOne defined).
 */
async function findBestDatabaseMatch(MovieModel, params = {}) {
  const {
    title = '',
    rawTitle = '',
    altTitle = '',
    year = null,
    messageYear = null,
    type = null,
    expectedTypes = null,
    tmdbId = '',
    imdbId = '',
    urls = [],
    minAutoScore = 0.82,
    allowCrossTypeOnUrlMatch = true,
    includeAllCandidates = false,
  } = params;

  const isSeries = type === 'series' || type === 'anime' ||
    (expectedTypes && typeof expectedTypes === 'object' && Array.isArray(expectedTypes.$in) && expectedTypes.$in.includes('series'));
  const targetYear = Number(messageYear || year) || null;
  const typeFilter = expectedTypes ? { type: expectedTypes } : {};
  const urlSignals = buildUrlMatchSignals(urls);

  const selectFields = '_id title year type poster posterFallback backdrop tmdbId imdbId downloads genre rating duration totalSeasons seasonYears description releaseDate originalLanguage language languages formats codecs telegramMessageIds';

  // Fast path 1: TMDB ID
  if (tmdbId && typeof MovieModel.findOne === 'function') {
    const byTmdb = await MovieModel.findOne({ tmdbId: String(tmdbId), ...typeFilter });
    if (byTmdb) {
      return {
        best: byTmdb,
        matchReason: 'tmdbId',
        score: 1.0,
        candidates: [formatCandidate(byTmdb, 1.0, 'TMDB ID Match')],
      };
    }
  }

  // Fast path 2: IMDb ID
  if (imdbId && typeof MovieModel.findOne === 'function') {
    const byImdb = await MovieModel.findOne({ imdbId: String(imdbId), ...typeFilter });
    if (byImdb) {
      return {
        best: byImdb,
        matchReason: 'imdbId',
        score: 0.99,
        candidates: [formatCandidate(byImdb, 0.99, 'IMDb ID Match')],
      };
    }
  }

  // Fast path 3: Existing Download URL match in DB (prevents re-creating cards when pasting Telegram links!)
  if (urlSignals.normalizedUrls.length && typeof MovieModel.find === 'function') {
    const urlOr = [{ 'downloads.links.url': { $in: urlSignals.normalizedUrls } }];
    for (const re of urlSignals.fileIdRegexes) {
      urlOr.push({ 'downloads.links.url': re });
    }
    const urlQuery = allowCrossTypeOnUrlMatch ? { $or: urlOr } : { ...typeFilter, $or: urlOr };
    const urlHits = await execFind(MovieModel, urlQuery, { select: selectFields, limit: 10 });
    if (Array.isArray(urlHits) && urlHits.length) {
      for (const hit of urlHits) {
        const hitUrls = (hit.downloads || []).flatMap(d => (d.links || []).map(l => String(l.url || '')));
        const hitUrlSet = new Set(hitUrls.map(u => normalizeGdflixUrl(u) || u));
        const exactUrlMatched = urlSignals.normalizedUrls.some(u => hitUrlSet.has(u));
        const familyIdMatched = hitUrls.some(hu => {
          const nh = normalizeGdflixUrl(hu) || hu;
          const fam = urlSignals.detectFamily(nh);
          for (const [fid, expectedFam] of urlSignals.providerFamilies.entries()) {
            if (fam === expectedFam && nh.includes(fid)) return true;
          }
          return false;
        });
        if (exactUrlMatched || familyIdMatched) {
          return {
            best: hit,
            matchReason: 'urlMatch',
            score: 1.0,
            candidates: [formatCandidate(hit, 1.0, 'Existing Download Link')],
          };
        }
      }
    }
  }

  // Fast path 4: Exact case-insensitive title match (preserves compatibility with mocked findOne tests)
  const titleVariants = [...new Set([title, altTitle, rawTitle].map(v => String(v || '').trim()).filter(Boolean))];
  if (typeof MovieModel.findOne === 'function' && (!includeAllCandidates || typeof MovieModel.find !== 'function')) {
    for (const tv of titleVariants) {
      const cleaned = cleanTitleForApi(tv) || tv;
      for (const variant of [...new Set([tv, cleaned].filter(Boolean))]) {
        const exactDoc = await MovieModel.findOne({
          title: new RegExp('^' + escapeRegex(variant) + '$', 'i'),
          ...typeFilter,
        });
        if (exactDoc) {
          const sim = scoreTitleSimilarity(variant, exactDoc.title, {
            year: targetYear,
            candidateYear: exactDoc.year,
            isSeries,
          });
          if (!sim.yearConflict) {
            return {
              best: exactDoc,
              matchReason: 'exactTitle',
              score: sim.score,
              candidates: [formatCandidate(exactDoc, Math.min(1, sim.score), 'Exact Title Match')],
            };
          }
        }
      }
    }
  }

  // Fast path 5: Broad token/punctuation near-title search via Movie.find
  if (typeof MovieModel.find !== 'function') {
    return { best: null, matchReason: null, score: 0, candidates: [] };
  }

  const orClauses = buildMongoCandidateOrClauses(titleVariants);
  if (!orClauses.length) {
    return { best: null, matchReason: null, score: 0, candidates: [] };
  }

  const query = { ...typeFilter, $or: orClauses };
  let candidateDocs = await execFind(MovieModel, query, { sort: { createdAt: -1 }, limit: 40 });

  // If zero hits within typeFilter (e.g. user mis-toggled Movie vs Series), check across all types as suggestions
  let crossTypeFallback = false;
  if ((!candidateDocs || !candidateDocs.length) && expectedTypes) {
    candidateDocs = await execFind(MovieModel, { $or: orClauses }, { sort: { createdAt: -1 }, limit: 25 });
    crossTypeFallback = true;
  }

  const primaryQueryTitle = title || altTitle || rawTitle;
  const ranked = (candidateDocs || [])
    .map(doc => {
      const bestTitleSim = [title, altTitle, rawTitle]
        .filter(Boolean)
        .map(tv => scoreTitleSimilarity(tv, doc.title, {
          year: targetYear,
          candidateYear: doc.year,
          isSeries: isSeries || doc.type === 'series' || doc.type === 'anime',
        }))
        .sort((a, b) => b.score - a.score)[0] || { score: 0, reason: 'none', sequelConflict: false, yearConflict: false };

      return { doc, ...bestTitleSim, primaryQueryTitle };
    })
    .filter(item => item.score >= 0.55 && !item.sequelConflict)
    .sort((a, b) => b.score - a.score || (b.doc.downloads?.length || 0) - (a.doc.downloads?.length || 0));

  const candidates = ranked.slice(0, 6).map(r =>
    formatCandidate(
      r.doc,
      Math.min(1, r.score),
      crossTypeFallback ? `Near Title (${r.doc.type})` : humanReason(r.reason, r.score)
    )
  );

  // Pick auto-merge winner if threshold reached & not a cross-type fallback with year conflict
  const top = ranked[0];
  let best = null;
  let matchReason = null;
  if (top && !top.yearConflict && !top.sequelConflict) {
    const threshold = (targetYear && top.doc.year && Math.abs(targetYear - top.doc.year) <= 1)
      ? Math.min(minAutoScore, 0.78)
      : minAutoScore;
    if (top.score >= threshold) {
      // If cross-type fallback found same title & same year/high similarity, only auto-merge when type is unknown/compatible
      if (!crossTypeFallback || top.score >= 0.94) {
        best = top.doc;
        matchReason = top.reason;
      }
    }
  }

  return {
    best,
    matchReason,
    score: top ? Math.min(1, top.score) : 0,
    candidates,
  };
}

function humanReason(reason, score) {
  const pct = Math.round(Math.min(1, score) * 100);
  if (reason === 'exact') return 'Exact Match';
  if (reason === 'article-normalized') return `Near Match (${pct}%)`;
  if (reason === 'subtitle-match') return `Title Variant (${pct}%)`;
  return `Near Title (${pct}%)`;
}

function formatCandidate(doc, score, reason) {
  const linkCount = (doc.downloads || []).reduce(
    (sum, d) => sum + ((d.links && d.links.length) || 1),
    0
  );
  return {
    _id: String(doc._id),
    title: doc.title,
    year: doc.year || null,
    type: doc.type || 'movie',
    poster: doc.poster || '',
    tmdbId: doc.tmdbId || '',
    imdbId: doc.imdbId || '',
    linkCount,
    variantCount: (doc.downloads || []).length,
    score: Number(Math.min(1, score).toFixed(2)),
    reason,
  };
}

module.exports = {
  normalizeTitleForMatch,
  extractSequelMarker,
  sequelMarkersConflict,
  scoreTitleSimilarity,
  buildUrlMatchSignals,
  buildMongoCandidateOrClauses,
  findBestDatabaseMatch,
  levenshtein,
};
