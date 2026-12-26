'use strict';

const router = require('express').Router();
const axios = require('axios');
const Movie = require('../models/Movie');
const { dedupeSeriesDocuments } = require('../utils/seriesGrouping');

const TMDB_KEY = process.env.TMDB_API_KEY;
const TV_TYPES = ['series', 'anime'];
const tmdbCache = new Map();
const TMDB_CACHE_MS = 15 * 60 * 1000;
const CARD_FIELDS = 'title type tmdbId poster posterFallback backdrop year rating genre language originalLanguage languages views createdAt updatedAt';

function normalize(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}
function safeName(value) { return String(value || '').trim().slice(0, 48); }
function typeFilter(type) { return type === 'movie' ? { type: 'movie' } : { type: { $in: TV_TYPES } }; }

function readTasteCookie(header) {
  try {
    const part = String(header || '').split(';').map(value => value.trim())
      .find(value => value.startsWith('xloop_taste_v1='));
    if (!part) return { genres: [], languages: [], recent: [] };
    const raw = decodeURIComponent(part.slice('xloop_taste_v1='.length));
    if (raw.length > 3500) return { genres: [], languages: [], recent: [] };
    const profile = JSON.parse(raw);
    const weights = source => Object.entries(source && typeof source === 'object' ? source : {})
      .map(([name, weight]) => [safeName(name), Math.max(0, Math.min(50, Number(weight) || 0))])
      .filter(([name, weight]) => name && weight > 0)
      .sort((a, b) => b[1] - a[1]).slice(0, 10);
    return {
      genres: weights(profile.g),
      languages: weights(profile.l),
      recent: Array.isArray(profile.r)
        ? profile.r.map(String).filter(value => /^[a-f\d]{24}$/i.test(value)).slice(0, 18)
        : [],
    };
  } catch (_) {
    return { genres: [], languages: [], recent: [] };
  }
}

function genresOf(item) {
  return [...new Set((Array.isArray(item?.genre) ? item.genre : []).map(safeName).filter(Boolean))];
}
function languagesOf(item) {
  return [...new Set([
    item?.originalLanguage, item?.language,
    ...(Array.isArray(item?.languages) ? item.languages : []),
  ].flatMap(value => String(value || '').split(/[,|/·]+/)).map(normalize).filter(Boolean))];
}
function grouped(items, type) {
  const seen = new Set();
  const unique = (items || []).filter(item => {
    const key = String(item?._id || '');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const rows = type === 'movie' ? unique : dedupeSeriesDocuments(unique);
  return rows.filter(item => item && item.title && (item.poster || item.posterFallback));
}
function sharedCount(left, right) {
  const set = new Set(right || []);
  return (left || []).filter(value => set.has(value)).length;
}

async function getTmdbRecommendationIds(seed) {
  if (!TMDB_KEY || !seed?.tmdbId || !/^\d+$/.test(String(seed.tmdbId))) return [];
  const media = seed.type === 'movie' ? 'movie' : 'tv';
  const key = media + ':' + seed.tmdbId;
  const cached = tmdbCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.ids;
  try {
    const response = await axios.get(
      `https://api.themoviedb.org/3/${media}/${encodeURIComponent(seed.tmdbId)}/recommendations`,
      { params: { api_key: TMDB_KEY, language: 'en-US', page: 1 }, timeout: 4200 }
    );
    const ids = (Array.isArray(response.data?.results) ? response.data.results : [])
      .map(item => String(item.id || '')).filter(id => /^\d+$/.test(id)).slice(0, 30);
    if (tmdbCache.size > 250) tmdbCache.delete(tmdbCache.keys().next().value);
    tmdbCache.set(key, { ids, expires: Date.now() + TMDB_CACHE_MS });
    return ids;
  } catch (error) {
    if (process.env.NODE_ENV !== 'production') console.warn('[recommendations] TMDB unavailable:', error.message);
    return [];
  }
}

async function loadCataloguePool(kinds, selectedGenres) {
  const filter = { ...kinds, poster: { $nin: ['', null] } };
  if (selectedGenres.length) filter.genre = { $in: selectedGenres };
  else filter.rating = { $gte: 5 };
  return Movie.find(filter)
    .sort({ rating: -1, views: -1, updatedAt: -1, createdAt: -1 })
    .limit(650).select(CARD_FIELDS).lean();
}

// Anonymous first-party profile cookie; it contains only genre/language weights and recent catalogue IDs.
router.get('/:id', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  try {
    if (!/^[a-f\d]{24}$/i.test(String(req.params.id || ''))) {
      return res.status(400).json({ message: 'Invalid content id' });
    }
    const seed = await Movie.findById(req.params.id).select(CARD_FIELDS).lean();
    if (!seed) return res.status(404).json({ message: 'Content not found' });

    const kinds = typeFilter(seed.type);
    const seedGenres = genresOf(seed);
    const seedGenreKeys = new Set(seedGenres.map(normalize));
    const taste = readTasteCookie(req.headers.cookie);
    const personalGenres = taste.genres.length
      ? taste.genres
      : seedGenres.map((name, index) => [name, Math.max(1, 8 - index)]);
    const personalGenreNames = personalGenres.map(([name]) => name);

    const [tmdbIds, similarRaw, personalRaw] = await Promise.all([
      getTmdbRecommendationIds(seed),
      loadCataloguePool(kinds, seedGenres),
      loadCataloguePool(kinds, personalGenreNames.length ? personalGenreNames : seedGenres),
    ]);

    let similarCandidates = similarRaw;
    if (tmdbIds.length) {
      const externalMatches = await Movie.find({
        ...kinds, tmdbId: { $in: tmdbIds }, poster: { $nin: ['', null] },
      }).select(CARD_FIELDS).lean();
      similarCandidates = similarCandidates.concat(externalMatches);
    }
    const similar = grouped(similarCandidates, seed.type)
      .filter(item => String(item._id) !== String(seed._id))
      .map(item => {
        const sharedGenres = genresOf(item).filter(genre => seedGenreKeys.has(normalize(genre)));
        const tmdbIndex = tmdbIds.indexOf(String(item.tmdbId || ''));
        const languageHits = sharedCount(languagesOf(seed), languagesOf(item));
        if (!sharedGenres.length && tmdbIndex < 0) return null;
        const score = sharedGenres.length * 18
          + (sharedGenres.some(genre => normalize(genre) === normalize(seedGenres[0])) ? 9 : 0)
          + (tmdbIndex >= 0 ? Math.max(8, 34 - tmdbIndex) : 0)
          + languageHits * 5
          + Math.min(10, Number(item.rating) || 0) * 0.35
          + Math.min(50000, Number(item.views) || 0) / 50000;
        return { item, score, tmdbIndex: tmdbIndex < 0 ? 999 : tmdbIndex };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score || a.tmdbIndex - b.tmdbIndex)
      .slice(0, 14).map(entry => entry.item);

    const genreWeights = new Map(personalGenres.map(([name, weight]) => [normalize(name), weight]));
    const languageWeights = new Map(taste.languages.map(([name, weight]) => [normalize(name), weight]));
    if (!languageWeights.size) {
      languagesOf(seed).forEach(language => languageWeights.set(language, 2));
    }
    const recent = new Set([...taste.recent, String(seed._id)]);
    const similarIds = new Set(similar.map(item => String(item._id)));

    const personalRanked = grouped(personalRaw, seed.type)
      .filter(item => !recent.has(String(item._id)) && !similarIds.has(String(item._id)))
      .map(item => {
        const matchedWeights = genresOf(item)
          .map(genre => genreWeights.get(normalize(genre)) || 0).filter(weight => weight > 0);
        const languageScore = languagesOf(item)
          .reduce((sum, language) => sum + (languageWeights.get(language) || 0), 0);
        const genreScore = matchedWeights.reduce((sum, weight) => sum + 10 + weight * 1.8, 0);
        const qualityScore = Math.min(10, Number(item.rating) || 0) * 0.45
          + Math.min(50000, Number(item.views) || 0) / 50000;
        return { item, score: genreScore + languageScore * 3.5 + qualityScore, genre: normalize(genresOf(item)[0] || '') };
      })
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score || (Number(b.item.rating) || 0) - (Number(a.item.rating) || 0));

    // Light diversity cap: don't let one primary genre occupy the whole personal rail.
    const personalized = [];
    const genreCounts = new Map();
    for (const entry of personalRanked) {
      const key = entry.genre || 'other';
      if ((genreCounts.get(key) || 0) >= 4) continue;
      personalized.push(entry.item);
      genreCounts.set(key, (genreCounts.get(key) || 0) + 1);
      if (personalized.length === 14) break;
    }

    res.json({
      similar,
      personalized,
      basedOn: {
        genres: seedGenres.slice(0, 3),
        personalGenres: personalGenres.slice(0, 4).map(([name]) => name),
        source: tmdbIds.length ? 'TMDB + XLOOP catalogue' : 'XLOOP catalogue',
      },
    });
  } catch (error) {
    console.error('[recommendations] Failed:', error.message);
    res.status(500).json({ message: 'Recommendations are temporarily unavailable.' });
  }
});

module.exports = router;
