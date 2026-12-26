'use strict';

const router = require('express').Router();
const Movie  = require('../models/Movie');
const { dedupeSeriesDocuments } = require('../utils/seriesGrouping');

// ─── Text helpers ─────────────────────────────────────────────────────────────

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * normalize — strip accents, lowercase, collapse spaces.
 * Preserves Unicode letters (Telugu, Hindi, Korean …) so non-Latin scripts
 * still match without being stripped to empty strings.
 */
function normalize(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Bounded Levenshtein — returns early when distance exceeds the given limit.
 * Uses grapheme-safe Array.from so Telugu/Hindi characters count as 1.
 */
function levenshtein(a, b, maxDist = 3) {
  const L = Array.from(a);
  const R = Array.from(b);
  if (a === b) return 0;
  if (!L.length) return R.length;
  if (!R.length) return L.length;
  if (Math.abs(L.length - R.length) > maxDist) return maxDist + 1;
  let prev = Array.from({ length: R.length + 1 }, (_, i) => i);
  for (let i = 1; i <= L.length; i++) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= R.length; j++) {
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + (L[i - 1] === R[j - 1] ? 0 : 1));
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    prev = curr;
  }
  return prev[R.length];
}

// ─── Synonym / alias map ──────────────────────────────────────────────────────
// Maps a canonical form → array of synonyms (all lowercase, normalized).
// Bidirectional: when a query matches any alias, the canonical is also tried.
const SYNONYMS = new Map([
  ['telugu',    ['tollywood', 'andhra', 'telangana']],
  ['hindi',     ['bollywood', 'hindi dubbed']],
  ['tamil',     ['kollywood', 'tamil dubbed']],
  ['kannada',   ['sandalwood']],
  ['malayalam', ['mollywood']],
  ['english',   ['hollywood', 'english dubbed']],
  ['action',    ['action thriller', 'fight']],
  ['comedy',    ['comic', 'humour', 'humor', 'funny']],
  ['thriller',  ['suspense', 'mystery thriller']],
  ['romance',   ['romantic', 'love story']],
  ['horror',    ['scary', 'terror']],
  ['sci-fi',    ['science fiction', 'scifi', 'sci fi']],
  ['animation', ['animated', 'cartoon', 'anime film']],
  ['drama',     ['melodrama']],
  ['4k',        ['2160p', 'uhd', 'ultra hd']],
  ['1080p',     ['full hd', 'fhd']],
  ['720p',      ['hd']],
]);

/** Returns all normalized query expansions (canonical + synonyms that match). */
function expandQuery(normalizedQuery) {
  const expansions = new Set([normalizedQuery]);
  for (const [canonical, aliases] of SYNONYMS) {
    const all = [canonical, ...aliases];
    if (all.some(term => normalizedQuery.includes(term))) {
      all.forEach(t => expansions.add(t));
    }
  }
  return [...expansions];
}

// ─── Relevance scoring ───────────────────────────────────────────────────────

const CURRENT_YEAR = new Date().getFullYear();

/**
 * relevanceScore — multi-signal ranking:
 *  • Exact / prefix / substring title match (highest weight)
 *  • Per-token word match (exact > prefix > fuzzy-1)
 *  • Full-token coverage bonus
 *  • Compact-title match for single-word queries (DJTillu ↔ "DJ Tillu")
 *  • Genre / language / description token coverage
 *  • Recency boost (newer releases rank slightly higher, capped)
 *  • Popularity (rating + views)
 *  • Year match bonus when query contains a 4-digit year
 *  • Original-language boost when query language matches
 */
function relevanceScore(movie, normalizedQuery, tokens, queryYear, expansions = [normalizedQuery]) {
  const title = normalize(movie.title);
  const titleWords = title.split(' ').filter(Boolean);
  const description = normalize(movie.description || '');
  const genres = normalize((movie.genre || []).join(' '));
  const languages = normalize([
    movie.language, movie.originalLanguage, ...(movie.languages || [])
  ].filter(Boolean).join(' '));
  const formats = normalize([
    movie.quality, ...(movie.formats || []), ...(movie.codecs || [])
  ].filter(Boolean).join(' '));
  const has = (field, term) => Boolean(term) && field.includes(normalize(term));

  let score = 0;
  let matchedTitleTokens = 0;
  let strongSignal = false;
  if (title === normalizedQuery) { score += 260; strongSignal = true; }
  else if (title.startsWith(normalizedQuery)) { score += 195; strongSignal = true; }
  else if (title.includes(normalizedQuery)) { score += 170; strongSignal = true; }
  if (description.includes(normalizedQuery)) strongSignal = true;

  if (!/\s/.test(normalizedQuery) && normalizedQuery.length >= 4) {
    const compact = title.replace(/\s+/g, '');
    const queryLength = Array.from(normalizedQuery).length;
    const comparison = compact.slice(0, queryLength);
    const sharedPrefix = comparison.slice(0, 3) === normalizedQuery.slice(0, 3);
    if (sharedPrefix && levenshtein(comparison, normalizedQuery, 1) <= 1) {
      score += 52;
      strongSignal = true;
    }
  }

  for (const token of tokens) {
    if (!token || token.length < 2) continue;
    const exact = titleWords.some(word => word === token);
    const prefix = !exact && titleWords.some(word => word.startsWith(token));
    const fuzzy = !exact && !prefix && token.length >= 4 &&
      titleWords.some(word =>
        word.length >= 3 &&
        word.slice(0, 3) === token.slice(0, 3) &&
        levenshtein(word, token, 1) <= 1
      );
    if (exact) { score += 42; matchedTitleTokens++; strongSignal = true; }
    else if (prefix) { score += 29; matchedTitleTokens++; strongSignal = true; }
    else if (fuzzy) { score += 19; matchedTitleTokens++; strongSignal = true; }
    if (has(genres, token)) { score += 11; strongSignal = true; }
    if (has(languages, token)) { score += 10; strongSignal = true; }
    if (has(formats, token)) { score += 17; strongSignal = true; }
    if (has(description, token)) score += 3;
  }
  if (tokens.length > 1 && matchedTitleTokens === tokens.length) score += 28;
  if (tokens.length > 0) score += (matchedTitleTokens / tokens.length) * 14;

  const aliases = [...new Set((expansions || []).filter(term => term && term !== normalizedQuery))];
  let aliasHits = 0;
  for (const alias of aliases) {
    let aliasScore = 0;
    if (has(title, alias)) { aliasScore = Math.max(aliasScore, 23); strongSignal = true; }
    if (has(genres, alias)) { aliasScore = Math.max(aliasScore, 24); strongSignal = true; }
    if (has(languages, alias)) { aliasScore = Math.max(aliasScore, 27); strongSignal = true; }
    if (has(formats, alias)) { aliasScore = Math.max(aliasScore, 29); strongSignal = true; }
    if (has(description, alias)) aliasScore = Math.max(aliasScore, 7);
    if (aliasScore) { score += aliasScore; aliasHits++; }
  }
  if (aliasHits > 1) score += Math.min(12, (aliasHits - 1) * 3);
  if (queryYear && Number(movie.year) === queryYear) { score += 38; strongSignal = true; }

  // Candidate retrieval is deliberately broad; only rank documents with an
  // actual title, genre, language, format, full-description or year signal.
  if (!strongSignal) return 0;

  const age = CURRENT_YEAR - (Number(movie.year) || CURRENT_YEAR);
  score += Math.max(0, 8 - age * 0.3);
  score += Math.min(Number(movie.rating) || 0, 10) * 0.45;
  score += Math.min(Number(movie.views) || 0, 50000) / 50000 * 2;
  return score;
}

// ─── Main search endpoint ─────────────────────────────────────────────────────

// GET /api/search?q=&genre=&year=&quality=&type=&language=&page=&limit=
router.get('/', async (req, res) => {
  try {
    let { q = '', genre, year, quality, type, language, page = 1, limit = 24 } = req.query;
    q     = String(q).slice(0, 200).replace(/\s+/g, ' ').trim();
    page  = Math.max(1, parseInt(page, 10)  || 1);
    limit = Math.min(100, Math.max(1, parseInt(limit, 10) || 24));

    // ── Filters ─────────────────────────────────────────────────────────────
    const filter = {};
    if (type === 'movie' || type === 'series' || type === 'anime') filter.type = type;
    if (genre)    filter.genre    = { $in: [String(genre).slice(0, 60)] };
    if (year && /^\d{4}$/.test(String(year))) filter.year = Number(year);
    if (quality)  filter.formats  = String(quality).slice(0, 30);
    if (language) filter.language = { $regex: escapeRegex(String(language).slice(0, 50)), $options: 'i' };

    let results = [], total = 0, matchedTotal = null, truncated = false;

    if (q) {
      const normalizedQuery = normalize(q);
      const expansions      = expandQuery(normalizedQuery);

      // Extract a 4-digit year from the query if present (e.g. "Robo 2010")
      const yearMatch = q.match(/\b(19\d{2}|20\d{2})\b/);
      const queryYear = yearMatch ? Number(yearMatch[1]) : null;

      // Tokens: use the first expansion (the query itself) for per-token scoring
      const tokens = normalizedQuery.split(' ')
        .filter(t => t.length > 1 && !/^(?:19|20)\d{2}$/.test(t))
        .slice(0, 10);

      // Prefer the Mongo text index when available, but always retain live regex/title
      // fallbacks because newly imported and manually edited catalogue records can be
      // absent from a stale or differently-tokenized text index.
      const clean = normalizedQuery;
      const textFilter = { ...filter, $text: { $search: clean } };
      try {
        results = await Movie.find(textFilter)
          .sort({ score: { $meta: 'textScore' }, rating: -1, createdAt: -1 })
          .limit(1500)
          .select('-__v -downloads')
          .lean();
        total = results.length;
      } catch (_) {
        results = [];
      }
      if (!results.length) {
        const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regexFilter = {
          ...filter,
          $or: [
            { title: { $regex: escaped, $options: 'i' } },
            { description: { $regex: escaped, $options: 'i' } },
            { genre: { $regex: escaped, $options: 'i' } },
            { language: { $regex: escaped, $options: 'i' } },
            { originalLanguage: { $regex: escaped, $options: 'i' } },
            { languages: { $regex: escaped, $options: 'i' } },
            { formats: { $regex: escaped, $options: 'i' } },
            { quality: { $regex: escaped, $options: 'i' } },
          ],
        };
        const [regexDocs, regexCount] = await Promise.all([
          Movie.find(regexFilter).sort({ rating: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).select('-__v -downloads'),
          Movie.countDocuments(regexFilter),
        ]);
        results = regexDocs; total = regexCount;
      }
      const escapedTitle = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const titleFilter = { ...filter, title: { $regex: '^' + escapedTitle, $options: 'i' } };
      const [titleDocs, titleCount] = await Promise.all([
        Movie.find(titleFilter).sort({ rating: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).select('-__v -downloads'),
        Movie.countDocuments(titleFilter),
      ]);
      const merged = new Map(results.map(doc => [String(doc._id), doc]));
      for (const doc of titleDocs) merged.set(String(doc._id), doc);
      const textAndTitleDocs = [...merged.values()];
      total = Math.max(total, titleCount);

      // Build $or patterns from all expansions for maximum recall
      const orPatterns = [];
      for (const expansion of expansions.slice(0, 4)) { // cap expansions
        const escaped = escapeRegex(expansion);
        orPatterns.push(
          { title: { $regex: escaped, $options: 'i' } },
          { description: { $regex: escaped, $options: 'i' } },
          { language: { $regex: escaped, $options: 'i' } },
          { originalLanguage: { $regex: escaped, $options: 'i' } },
          { languages: { $regex: escaped, $options: 'i' } },
          { genre: { $regex: escaped, $options: 'i' } },
          { formats: { $regex: escaped, $options: 'i' } },
          { quality: { $regex: escaped, $options: 'i' } }
        );
      }

      // Token prefix patterns for fuzzy recall (3-char prefix minimum)
      const tokenPatterns = [];
      tokens.filter(t => t.length >= 3).slice(0, 6).forEach(token => {
        const prefix = Array.from(token).slice(0, 4);
        const variants = new Set([prefix.join('')]);
        if (prefix.length === 4) {
          for (let index = 0; index < prefix.length; index++) {
            variants.add(prefix.filter((_, i) => i !== index).join(''));
          }
        }
        variants.forEach(value => {
          if (value.length >= 3) tokenPatterns.push(new RegExp(escapeRegex(value), 'i'));
        });
      });
      for (const pat of tokenPatterns) {
        orPatterns.push({ title: pat }, { language: pat }, { originalLanguage: pat },
          { languages: pat }, { genre: pat }, { formats: pat }, { quality: pat });
      }
      if (queryYear) orPatterns.push({ year: queryYear });

      const searchFilter = { ...filter, $or: orPatterns };

      const [regexCandidates, count] = await Promise.all([
        Movie.find(searchFilter)
          .sort({ createdAt: -1 })
          .limit(1500)                             // wider candidate pool
          .select('-__v -downloads')
          .lean(),
        Movie.countDocuments(searchFilter),
      ]);
      const candidateMap = new Map();
      for (const doc of [...regexCandidates, ...textAndTitleDocs]) candidateMap.set(String(doc._id), doc);
      const candidates = [...candidateMap.values()];

      matchedTotal = Math.max(count, total);
      truncated    = count > candidates.length;

      // Dedupe series before scoring
      const movieCandidates  = candidates.filter(m => m.type === 'movie');
      const seriesCandidates = dedupeSeriesDocuments(
        candidates.filter(m => m.type === 'series' || m.type === 'anime')
      );
      const uniqueCandidates = [...movieCandidates, ...seriesCandidates];
      total = uniqueCandidates.length;

      const rankedResults = uniqueCandidates
        .map(m => ({ m, score: relevanceScore(m, normalizedQuery, tokens, queryYear, expansions) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) =>
          b.score - a.score ||
          (Number(b.m.rating) || 0) - (Number(a.m.rating) || 0) ||
          new Date(b.m.createdAt) - new Date(a.m.createdAt)
        );
      total = rankedResults.length;
      matchedTotal = total;
      results = rankedResults.slice((page - 1) * limit, page * limit).map(({ m }) => m);

    } else {
      // No query — browse mode: return newest content
      const [docs, count] = await Promise.all([
        Movie.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .select('-__v -downloads')
          .lean(),
        Movie.countDocuments(filter),
      ]);
      results = docs;
      total   = count;
    }

    res.json({
      results,
      total,
      matchedTotal,
      truncated,
      page,
      pages: Math.ceil(total / limit),
      movies: results.filter(r => r.type === 'movie'),
      series: results.filter(r => r.type === 'series' || r.type === 'anime'),
    });

  } catch (err) {
    console.error('[search] Error:', err.message);
    res.status(500).json({ message: 'Search failed. Please try again.' });
  }
});

module.exports = router;
