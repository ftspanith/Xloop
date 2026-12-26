const router = require('express').Router();
const Movie  = require('../models/Movie');
const auth   = require('../middleware/auth');

const axios  = require('axios');
const { findBestDatabaseMatch } = require('../utils/nearTitleMatch');
const { isSafeMetadataRefresh } = require('../utils/import-matching');
const { normalizePlaybackSources } = require('../utils/playbackSources');
const {
  cleanTitleForApi,
  normalizeGdflixUrl,
  detectHost: parserDetectHost,
  parseManualInput,
  extractYear,
} = require('../utils/parser');

// TMDB Memory Cache
const tmdbCache = {
  featured: { data: null, expires: 0 },
  trending: { data: null, expires: 0 },
  topRated: { data: null, expires: 0 }
};

const TMDB_KEY = process.env.TMDB_API_KEY;
const IS_PROD = process.env.NODE_ENV === 'production';

// ── Safely escape a string for use in a RegExp ──────────────────────────────
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ── Clamp pagination params to safe bounds ───────────────────────────────────
function safeLimit(raw, isAdmin = false) {
  const n = parseInt(raw) || 20;
  return Math.min(Math.max(1, n), isAdmin ? 500 : 100);
}

async function getTmdbIds(endpoint, cacheKey) {
  if (tmdbCache[cacheKey].data && Date.now() < tmdbCache[cacheKey].expires) {
    return tmdbCache[cacheKey].data;
  }
  try {
    const res = await axios.get(`https://api.themoviedb.org/3/${endpoint}`, {
      params: { api_key: TMDB_KEY, language: 'en-US', page: 1 }
    });
    const res2 = await axios.get(`https://api.themoviedb.org/3/${endpoint}`, {
      params: { api_key: TMDB_KEY, language: 'en-US', page: 2 }
    });
    const ids = [...res.data.results, ...res2.data.results].map(m => m.id.toString());
    tmdbCache[cacheKey] = { data: ids, expires: Date.now() + 1000 * 60 * 15 }; // cache 15 min
    return ids;
  } catch (err) {
    return [];
  }
}

// Helper to preserve TMDB array order when fetching from MongoDB
function sortMoviesByTmdbOrder(movies, tmdbIds) {
  const idMap = new Map();
  tmdbIds.forEach((id, index) => idMap.set(id, index));
  return movies.sort((a, b) => {
    const idxA = idMap.has(a.tmdbId) ? idMap.get(a.tmdbId) : 999;
    const idxB = idMap.has(b.tmdbId) ? idMap.get(b.tmdbId) : 999;
    return idxA - idxB;
  });
}

// Helper to prevent duplicates on the homepage (same tmdbId or title)
function isDuplicate(m, arr) {
  return arr.some(existing => 
    (existing.tmdbId && m.tmdbId && existing.tmdbId === m.tmdbId) || 
    (existing.title && m.title && existing.title.toLowerCase() === m.title.toLowerCase())
  );
}

// Helper to filter out duplicates from a raw mongoose array
function uniqueMovies(movies) {
  const uniq = [];
  for (const m of movies) {
    if (!isDuplicate(m, uniq)) uniq.push(m);
  }
  return uniq;
}

// ── GET /api/movies/featured ──────────────────────────────────────────────────
router.get('/featured', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    let rawMovies = await Movie.find({ type: 'movie', isFeatured: true, backdrop: { $ne: '' } })
      .sort({ createdAt: -1 }).limit(15).select('-__v -downloads');
    let movies = uniqueMovies(rawMovies).slice(0, 6);
    
    // First: fall back to newest movies with backdrops (fast, no TMDB needed)
    if (movies.length < 6) {
      const recent = await Movie.find({ type: 'movie', backdrop: { $ne: '' } })
        .sort({ createdAt: -1 }).limit(20).select('-__v -downloads');
      for (const m of uniqueMovies(recent)) {
        if (!isDuplicate(m, movies)) movies.push(m);
        if (movies.length >= 6) break;
      }
    }

    // Second: cross-reference with TMDB Popular if still not enough
    if (movies.length < 6) {
      const popularIds = await getTmdbIds('movie/popular', 'featured');
      if (popularIds.length > 0) {
        const tmdbMovies = await Movie.find({ tmdbId: { $in: popularIds }, backdrop: { $ne: '' } })
          .select('-__v -downloads');
        const sortedTmdb = uniqueMovies(sortMoviesByTmdbOrder(tmdbMovies, popularIds));
        
        for (const m of sortedTmdb) {
          if (!isDuplicate(m, movies)) movies.push(m);
          if (movies.length >= 6) break;
        }
      }
    }

    if (movies.length < 6) {
      const fallback = await Movie.find({ type: 'movie' })
        .sort({ views: -1, createdAt: -1 }).limit(20).select('-__v -downloads');
      for (const f of fallback) {
        if (!isDuplicate(f, movies)) movies.push(f);
        if (movies.length >= 6) break;
      }
    }
    res.json(movies);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

// ── GET /api/movies/trending ──────────────────────────────────────────────────
router.get('/trending', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    let rawMovies = await Movie.find({ type: 'movie', isTrending: true, poster: { $ne: '' } })
      .sort({ views: -1 }).limit(30).select('-__v -downloads');
    let movies = uniqueMovies(rawMovies).slice(0, 15);
    
    if (movies.length < 15) {
      const trendingIds = await getTmdbIds('trending/movie/week', 'trending');
      if (trendingIds.length > 0) {
        const tmdbMovies = await Movie.find({ tmdbId: { $in: trendingIds }, poster: { $ne: '' } })
          .select('-__v -downloads');
        const sortedTmdb = uniqueMovies(sortMoviesByTmdbOrder(tmdbMovies, trendingIds));
        
        for (const m of sortedTmdb) {
          if (!isDuplicate(m, movies)) movies.push(m);
          if (movies.length >= 15) break;
        }
      }
    }

    if (movies.length < 15) {
      const fallback = await Movie.find({ type: 'movie', poster: { $ne: '' }, rating: { $gte: 6.5 } })
        .sort({ views: -1, rating: -1 }).limit(30).select('-__v -downloads');
      for (const f of fallback) {
        if (!isDuplicate(f, movies)) movies.push(f);
        if (movies.length >= 15) break;
      }
    }
    res.json(movies);
  } catch (err) {
    if (!IS_PROD) console.error('[movies/trending]', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// ── GET /api/movies/latest ────────────────────────────────────────────────────
router.get('/latest', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    let rawMovies = await Movie.find({ type: 'movie' })
      .sort({ createdAt: -1 }).limit(30).select('-__v -downloads');
    let movies = uniqueMovies(rawMovies).slice(0, 15);
    
    if (movies.length < 15) {
      let fallback = await Movie.find({ type: 'movie' })
        .sort({ createdAt: -1 }).limit(30).select('-__v -downloads');
      for (const f of fallback) {
        if (!isDuplicate(f, movies)) movies.push(f);
        if (movies.length >= 15) break;
      }
    }
    res.json(movies);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

// ── GET /api/movies/top-rated ─────────────────────────────────────────────────
router.get('/top-rated', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    let movies = [];
    const topRatedIds = await getTmdbIds('movie/top_rated', 'topRated');
    if (topRatedIds.length > 0) {
      const tmdbMovies = await Movie.find({ tmdbId: { $in: topRatedIds }, poster: { $ne: '' } })
        .select('-__v -downloads');
      movies = uniqueMovies(sortMoviesByTmdbOrder(tmdbMovies, topRatedIds)).slice(0, 15);
    }
    
    if (movies.length < 15) {
      const fallback = await Movie.find({ type: 'movie' })
        .sort({ views: -1, rating: -1 }).limit(30).select('-__v -downloads');
      for (const f of fallback) {
        if (!isDuplicate(f, movies)) movies.push(f);
        if (movies.length >= 15) break;
      }
    }
    res.json(movies);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

// ── GET /api/movies/this-year ─────────────────────────────────────────────────
router.get('/this-year', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const currentYear = new Date().getFullYear();
    let rawMovies = await Movie.find({ type: 'movie', year: currentYear })
      .sort({ rating: -1, createdAt: -1 }).limit(30).select('-__v -downloads');
    let movies = uniqueMovies(rawMovies).slice(0, 15);
    
    if (movies.length < 15) {
      let fallback = await Movie.find({ type: 'movie', year: currentYear })
        .sort({ createdAt: -1 }).limit(30).select('-__v -downloads');
      for (const f of fallback) {
        if (!isDuplicate(f, movies)) movies.push(f);
        if (movies.length >= 15) break;
      }
    }
    
    if (movies.length < 15) {
      let fallback = await Movie.find({ type: 'movie', year: { $gte: currentYear - 1 } })
        .sort({ rating: -1, createdAt: -1 }).limit(30).select('-__v -downloads');
      for (const f of fallback) {
        if (!isDuplicate(f, movies)) movies.push(f);
        if (movies.length >= 15) break;
      }
    }
    res.json(movies);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

// ── GET /api/movies/by-genre/:genre ──────────────────────────────────────────
router.get('/by-genre/:genre', async (req, res) => {
  try {
    const rawMovies = await Movie.find({ genre: { $in: [req.params.genre] }, poster: { $ne: '' } })
      .sort({ rating: -1, createdAt: -1 }).limit(30).select('-__v -downloads');
    const movies = uniqueMovies(rawMovies).slice(0, 15);
    res.json(movies);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

// ── GET /api/movies/by-language/:lang ────────────────────────────────────────
router.get('/by-language/:lang', async (req, res) => {
  try {
    // Escape user input before using in RegExp to prevent ReDoS
    const safe = escapeRegex(req.params.lang.slice(0, 50));
    const langRegex = new RegExp(safe, 'i');
    const rawMovies = await Movie.find({
      $or: [
        { originalLanguage: langRegex },
        { language: langRegex },
        { languages: langRegex },
        { 'downloads.language': langRegex },
      ],
      poster: { $ne: '' },
    }).sort({ createdAt: -1 }).limit(30).select('-__v -downloads');
    const movies = uniqueMovies(rawMovies).slice(0, 15);
    res.json(movies);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

// ── GET /api/movies/scan-all  (MUST be before /:id) ──────────────────────────
router.get('/scan-all', auth, async (req, res) => {
  try {
    const requestedLimit = Number.parseInt(req.query.limit || '20000', 10);
    const limit = Number.isInteger(requestedLimit) ? Math.min(25000, Math.max(100, requestedLimit)) : 20000;
    const missingOnly = req.query.missingOnly === 'true';
    const filter = missingOnly
      ? { $or: [{ poster: { $exists: false } }, { poster: null }, { poster: '' }] }
      : {};
    const projection = '_id title year poster posterFallback backdrop type tmdbId imdbId';
    const [movies, total] = await Promise.all([
      Movie.find(filter, projection).sort({ createdAt: -1 }).limit(limit).lean(),
      Movie.countDocuments(filter),
    ]);
    res.json({ movies, total, returned: movies.length, limit, hasMore: total > movies.length, missingOnly });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ── GET /api/movies  (list + filters + pagination) ───────────────────────────
router.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const { genre, year, quality, type, language, search, provider, sort = 'createdAt', page = 1, limit = 20 } = req.query;
    const isAdmin = !!req.headers['authorization'];
    const filter = {};

    // Provider discovery uses platform tokens already present in release filenames.
    // Keep this allow-listed; never accept an arbitrary user-supplied Mongo regex.
    const providerFilenamePatterns = {
      netflix: '(?:^|[\\s._-])(?:NF|NETFLIX)(?=$|[\\s._-])',
      'prime-video': '(?:^|[\\s._-])(?:AMZN|AMAZON|PRIME[._ -]?VIDEO)(?=$|[\\s._-])',
      'disney-plus': '(?:^|[\\s._-])(?:DSNP|DISNEY[._ -]?(?:PLUS|\\+)?|HOTSTAR|JIOHOTSTAR)(?=$|[\\s._-])',
      'apple-tv': '(?:^|[\\s._-])(?:ATV|APPLE[._ -]?TV\\+?)(?=$|[\\s._-])',
      max: '(?:^|[\\s._-])(?:MAX|HMAX|HBO[._ -]?MAX)(?=$|[\\s._-])',
      jiohotstar: '(?:^|[\\s._-])(?:JIOHOTSTAR|HOTSTAR|DSNP)(?=$|[\\s._-])',
      aha: '(?:^|[\\s._-])AHA(?=$|[\\s._-])',
      zee5: '(?:^|[\\s._-])ZEE5?(?=$|[\\s._-])',
      'sony-liv': '(?:^|[\\s._-])(?:SNY|SONYLIV|SONY[._ -]?LIV)(?=$|[\\s._-])'
    };
    if (provider) {
      const providerKey = String(provider).toLowerCase().slice(0, 32);
      const providerPattern = providerFilenamePatterns[providerKey];
      if (!providerPattern) return res.status(400).json({ message: 'Unsupported provider filter' });
      filter['downloads.filename'] = { $regex: providerPattern, $options: 'i' };
    }

    // type filter: 'all' returns everything, otherwise default to 'movie'
    if (type === 'all') { /* no type filter */ }
    else filter.type = type || 'movie';

    if (genre)    filter.genre    = { $in: [genre] };
    if (year)     filter.year     = parseInt(year);
    if (quality)  filter.quality  = quality;
    if (language) filter.language = { $regex: escapeRegex(language.slice(0, 50)), $options: 'i' };

    if (search) {
      const s = escapeRegex(search.slice(0, 200)); // clamp + escape for safety
      const textMatches = [
        { title:           { $regex: s, $options: 'i' } },
        { language:        { $regex: s, $options: 'i' } },
        { originalLanguage:{ $regex: s, $options: 'i' } },
        { languages:       { $regex: s, $options: 'i' } },
        { genre:           { $regex: s, $options: 'i' } },
        { 'downloads.language': { $regex: s, $options: 'i' } }
      ];
      if (/^\d{4}$/.test(search.trim())) textMatches.push({ year: Number(search.trim()) });
      filter.$or = textMatches;
    }

    const sortObj = sort === 'updatedAt'  ? { updatedAt: -1 }
                  : sort === 'rating'     ? { rating: -1 }
                  : sort === 'views'      ? { views: -1 }
                  : sort === 'title'      ? { title: 1 }
                  :                         { createdAt: -1 };

    const lim  = safeLimit(limit, isAdmin);
    const skip = (Math.max(1, parseInt(page)) - 1) * lim;
    const [movies, total] = await Promise.all([
      Movie.find(filter)
        .sort(sortObj)
        .skip(skip)
        .limit(lim)
        // Public catalogue cards never use download variants. Keep this large
        // nested payload for authenticated/admin callers only; watch detail
        // still reads the full document through GET /api/movies/:id.
        .select(isAdmin ? '-__v' : '-__v -downloads')
        .lean(),
      Movie.countDocuments(filter),
    ]);

    res.json({ movies, total, page: parseInt(page), pages: Math.ceil(total / lim) });
  } catch (err) {
    if (!IS_PROD) console.error('[movies/list]', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

// ── GET / POST /api/movies/near-match  (MUST be before /:id) ─────────────────
// Detects matching/near-matching DB cards by title, year, tmdbId, imdbId, and URLs,
// plus cleans a raw filename string into structured title/year/type metadata.
async function handleNearMatch(req, res) {
  try {
    const src = req.method === 'POST' ? (req.body || {}) : (req.query || {});
    const rawTitle = String(src.title || '').trim();
    const year = src.year ? (parseInt(src.year, 10) || null) : extractYear([rawTitle]);
    const type = String(src.type || '').trim().toLowerCase();
    const tmdbId = String(src.tmdbId || '').trim();
    const imdbId = String(src.imdbId || '').trim();
    const urls = Array.isArray(src.urls)
      ? src.urls
      : (typeof src.urls === 'string' && src.urls.trim() ? src.urls.split(',') : []);

    const parsedManual = rawTitle ? parseManualInput(rawTitle) : null;
    const cleanedTitle = cleanTitleForApi(rawTitle, year) || parsedManual?.title || rawTitle;
    const detectedType = parsedManual?.type || (type === 'series' || type === 'anime' ? type : 'movie');

    const expectedTypes = (type === 'movie')
      ? 'movie'
      : (type === 'series' || type === 'anime')
        ? { $in: ['series', 'anime'] }
        : null; // 'all' or 'auto' searches across movies + series + anime

    const match = (rawTitle || tmdbId || imdbId || urls.length)
      ? await findBestDatabaseMatch(Movie, {
          title: cleanedTitle || rawTitle,
          rawTitle,
          year,
          type: detectedType,
          expectedTypes,
          tmdbId,
          imdbId,
          urls,
          includeAllCandidates: true,
        })
      : { best: null, matchReason: null, score: 0, candidates: [] };

    res.json({
      cleaned: {
        title: cleanedTitle,
        year: year || parsedManual?.year || null,
        detectedType,
        season: parsedManual?.season ?? null,
        episode: parsedManual?.episode ?? null,
      },
      bestMatchId: match.best ? String(match.best._id) : null,
      matchReason: match.matchReason || null,
      score: match.score || 0,
      candidates: match.candidates || [],
    });
  } catch (err) {
    res.status(500).json({ message: 'Near-match lookup failed: ' + err.message, candidates: [] });
  }
}

router.get('/near-match', auth, handleNearMatch);
router.post('/near-match', auth, handleNearMatch);

// ── GET /api/movies/:id ───────────────────────────────────────────────────────
router.get('/:id', async (req, res) => {
  try {
    const movie = await Movie.findById(req.params.id);
    if (!movie) return res.status(404).json({ message: 'Not found' });
    // Fire-and-forget views increment — catch errors to prevent unhandled rejections
    Movie.findByIdAndUpdate(req.params.id, { $inc: { views: 1 } })
      .exec()
      ;
    res.json(movie);
  } catch (err) {
    if (err.name === 'CastError') return res.status(404).json({ message: 'Not found' });
    res.status(500).json({ message: 'Server error' });
  }
});

// ── Download normalization & merge helpers ────────────────────────────────────
function normalizeIncomingDownloads(downloads = []) {
  return (Array.isArray(downloads) ? downloads : [])
    .map(dl => {
      const playbackSources = normalizePlaybackSources(dl.playbackSources || []);
      const links = (Array.isArray(dl.links) ? dl.links : [])
        .map(l => {
          const url = normalizeGdflixUrl(String(l?.url || '').trim()) || String(l?.url || '').trim();
          if (!url) return null;
          const host = l?.host && l.host !== 'Host' && l.host !== 'Download' ? l.host : parserDetectHost(url);
          return {
            host,
            url,
            isFast: typeof l?.isFast === 'boolean'
              ? l.isFast
              : /gdflix|hubcloud|gdlink|tmbcloud|filepress|fpgo|filebee|drivenext|appdrive/i.test(url),
          };
        })
        .filter(Boolean);
      if (!links.length && !playbackSources.length) return null;
      return {
        ...dl,
        quality: dl.quality || '1080p',
        size: String(dl.size || '').trim(),
        filename: String(dl.filename || '').trim(),
        language: String(dl.language || '').trim(),
        playbackSources,
        codec: dl.codec || undefined,
        hdr: dl.hdr || undefined,
        audio: dl.audio || undefined,
        source: dl.source || undefined,
        season: dl.season != null && dl.season !== '' ? Number(dl.season) : undefined,
        episode: dl.episode != null && dl.episode !== '' ? Number(dl.episode) : undefined,
        links,
      };
    })
    .filter(Boolean);
}

/** Merge new download variants into an existing doc; never duplicate URLs or collapse distinct encodes/episodes. */
async function mergeDownloadsInto(existingId, newDownloads, metaPatch = {}) {
  const doc = await Movie.findById(existingId);
  if (!doc) return null;
  const existing = Array.isArray(doc.downloads) ? doc.downloads : [];
  const existingUrls = new Set(
    existing.flatMap(d => (d.links || []).map(l => normalizeGdflixUrl(String(l?.url || '')) || String(l?.url || ''))).filter(Boolean)
  );

  const normalizedIncoming = normalizeIncomingDownloads(newDownloads);
  let addedLinks = 0;

  for (const nd of normalizedIncoming) {
    const freshLinks = nd.links.filter(l => !existingUrls.has(l.url));

    // Match the same release slot even when this update only adds playback
    // sources (for example, a TV episode with no download-host link).
    const slot = existing.find(d => {
      const oldName = String(d.filename || '').trim().toLowerCase();
      const newName = String(nd.filename || '').trim().toLowerCase();
      if (oldName && newName) return oldName === newName;
      if (!!d.isRepack !== !!nd.isRepack) return false;
      return (
        d.quality === nd.quality &&
        String(d.size || '') === String(nd.size || '') &&
        String(d.codec || '') === String(nd.codec || '') &&
        String(d.hdr || '') === String(nd.hdr || '') &&
        String(d.audio || '') === String(nd.audio || '') &&
        String(d.language || '') === String(nd.language || '') &&
        (d.season ?? null) === (nd.season ?? null) &&
        (d.episode ?? null) === (nd.episode ?? null)
      );
    });

    const incomingSources = Array.isArray(nd.playbackSources) ? nd.playbackSources : [];
    const target = slot || ((freshLinks.length || incomingSources.length)
      ? { ...nd, links: [] }
      : null);
    if (!target) continue;

    if (freshLinks.length) {
      target.links = [...(target.links || []), ...freshLinks];
      freshLinks.forEach(link => existingUrls.add(link.url));
      addedLinks += freshLinks.length;
    }

    if (incomingSources.length) {
      const existingSources = Array.isArray(target.playbackSources) ? target.playbackSources : [];
      const sourceUrls = new Set(existingSources.map(source => String(source?.url || '')).filter(Boolean));
      for (const source of incomingSources) {
        if (source.url && !sourceUrls.has(source.url)) {
          existingSources.push(source);
          sourceUrls.add(source.url);
        }
      }
      target.playbackSources = existingSources;
    }

    if (!slot) existing.push(target);
  }

  doc.downloads = existing;
  doc.markModified('downloads');
  if (Object.prototype.hasOwnProperty.call(metaPatch, 'playbackSources')) {
    doc.playbackSources = normalizePlaybackSources(metaPatch.playbackSources);
  }

  // A metadata match reviewed in Add-from-Cloud is a deliberate identity refresh,
  // not an untrusted scrape backfill. Only apply it when title, year and media type
  // still agree with the existing card; this lets stale IDs/posters be corrected
  // without allowing a same-name movie to overwrite a series (or vice versa).
  const incomingType = String(metaPatch.type || doc.type || 'movie').toLowerCase();
  const incomingYear = parseInt(metaPatch.year, 10) || null;
  const refreshReviewedMetadata = isSafeMetadataRefresh(doc, metaPatch);

  if (refreshReviewedMetadata) {
    if (metaPatch.tmdbId) doc.tmdbId = String(metaPatch.tmdbId);
    if (metaPatch.imdbId) doc.imdbId = String(metaPatch.imdbId);
    for (const field of ['title', 'poster', 'posterFallback', 'backdrop', 'description', 'duration', 'originalLanguage', 'releaseDate', 'totalSeasons']) {
      if (metaPatch[field] !== undefined && metaPatch[field] !== null && metaPatch[field] !== '') {
        doc[field] = metaPatch[field];
      }
    }
    if (Array.isArray(metaPatch.genre) && metaPatch.genre.length) doc.genre = metaPatch.genre;
    if (Number(metaPatch.rating) > 0) doc.rating = Number(metaPatch.rating);
    if (incomingYear) doc.year = incomingYear;
    if (incomingType === 'anime' || incomingType === 'series') doc.type = incomingType;

    const seasonNumber = parseInt(metaPatch.seasonNumber, 10) || null;
    const seasonPoster = String(metaPatch.seasonPoster || '').trim();
    const seasonYear = parseInt(metaPatch.seasonYear, 10) || null;
    if (seasonNumber && seasonPoster) {
      doc.seasonPosters = { ...(doc.seasonPosters || {}), ['s' + seasonNumber]: seasonPoster };
      doc.markModified('seasonPosters');
    }
    if (seasonNumber && seasonYear) {
      doc.seasonYears = { ...(doc.seasonYears || {}), ['s' + seasonNumber]: seasonYear };
      doc.markModified('seasonYears');
    }
  } else {
    // Existing manual/automatic paths remain conservative: backfill only missing metadata.
    if (!doc.tmdbId && metaPatch.tmdbId) doc.tmdbId = String(metaPatch.tmdbId);
    if (!doc.imdbId && metaPatch.imdbId) doc.imdbId = String(metaPatch.imdbId);
    for (const field of ['poster', 'backdrop', 'description', 'duration', 'originalLanguage', 'releaseDate', 'totalSeasons']) {
      if (!doc[field] && metaPatch[field]) doc[field] = metaPatch[field];
    }
    if ((!doc.genre || !doc.genre.length) && Array.isArray(metaPatch.genre) && metaPatch.genre.length) {
      doc.genre = metaPatch.genre;
    }
    if (!doc.rating && Number(metaPatch.rating) > 0) doc.rating = Number(metaPatch.rating);
    if (!doc.year && metaPatch.year) doc.year = Number(metaPatch.year);
    if (metaPatch.type === 'anime' && doc.type !== 'anime') doc.type = 'anime';
  }

  try {
    const { recomputeAggregates } = require('../pipeline_full');
    if (typeof recomputeAggregates === 'function') recomputeAggregates(doc);
  } catch (_) {}

  await doc.save();
  return { doc, addedLinks };
}

// ── POST /api/movies ──────────────────────────────────────────────────────────
// Checks for existing entry by tmdbId, imdbId, download URLs, or near-title+year before creating.
router.post('/', auth, async (req, res) => {
  try {
    const rawPayload = { ...(req.body || {}) };
    const forceNew = Boolean(rawPayload.forceNew);
    const refreshMetadata = rawPayload.refreshMetadata === true;
    const seasonNumber = parseInt(rawPayload.seasonNumber, 10) || null;
    const seasonPoster = String(rawPayload.seasonPoster || '').trim();
    const seasonYear = parseInt(rawPayload.seasonYear, 10) || null;
    delete rawPayload.forceNew;
    delete rawPayload.refreshMetadata;
    delete rawPayload.seasonNumber;
    delete rawPayload.seasonPoster;
    delete rawPayload.seasonYear;

    const payload = {
      ...rawPayload,
      downloads: normalizeIncomingDownloads(rawPayload.downloads || []),
    };
    if (Object.prototype.hasOwnProperty.call(rawPayload, 'playbackSources')) {
      payload.playbackSources = normalizePlaybackSources(rawPayload.playbackSources);
    }
    if (seasonNumber && seasonPoster) {
      payload.seasonPosters = { ...(payload.seasonPosters || {}), ['s' + seasonNumber]: seasonPoster };
    }
    if (seasonNumber && seasonYear) {
      payload.seasonYears = { ...(payload.seasonYears || {}), ['s' + seasonNumber]: seasonYear };
    }
    const title = String(payload.title || '').trim();
    const year  = parseInt(payload.year, 10) || null;
    const urls  = payload.downloads.flatMap(d => (d.links || []).map(l => l.url)).filter(Boolean);
    const expectedTypes = payload.type === 'series' || payload.type === 'anime'
      ? { $in: ['series', 'anime'] }
      : (payload.type === 'movie' ? 'movie' : null);

    if (!forceNew && (title || payload.tmdbId || payload.imdbId || urls.length)) {
      const match = await findBestDatabaseMatch(Movie, {
        title,
        year,
        type: payload.type || 'movie',
        expectedTypes,
        tmdbId: payload.tmdbId || '',
        imdbId: payload.imdbId || '',
        urls,
      });
      if (match.best) {
        const { doc, addedLinks } = await mergeDownloadsInto(match.best._id, payload.downloads, {
          ...payload,
          refreshMetadata,
          seasonNumber,
          seasonPoster,
          seasonYear,
        });
        return res.status(200).json({ updated: true, matchReason: match.matchReason, addedLinks, movie: doc });
      }
    }

    if (Array.isArray(payload.downloads) && payload.downloads.length) {
      try {
        const { recomputeAggregates } = require('../pipeline_full');
        if (typeof recomputeAggregates === 'function') recomputeAggregates(payload);
      } catch (_) {}
    }
    const movie = await Movie.create(payload);
    res.status(201).json(movie);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// ── POST /api/movies/:id/merge-links ─────────────────────────────────────────
// Merge download links (and optional missing metadata) into an existing movie by _id.
router.post('/:id/merge-links', auth, async (req, res) => {
  try {
    const resMerge = await mergeDownloadsInto(req.params.id, req.body.downloads || [], req.body.meta || {});
    if (!resMerge || !resMerge.doc) return res.status(404).json({ message: 'Not found' });
    res.json({ message: 'Links merged', addedLinks: resMerge.addedLinks, movie: resMerge.doc });
  } catch (err) {
    if (err.name === 'CastError') return res.status(404).json({ message: 'Not found' });
    res.status(500).json({ message: err.message });
  }
});

// ── PUT /api/movies/:id (full replace — protected) ───────────────────────
router.put('/:id', auth, async (req, res) => {
  try {
    // Use $set to avoid wiping fields not included in the request body
    const movie = await Movie.findByIdAndUpdate(
      req.params.id,
      { $set: req.body },
      { new: true, runValidators: true }
    );
    if (!movie) return res.status(404).json({ message: 'Not found' });
    res.json(movie);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// ── PATCH /api/movies/:id ─────────────────────────────────────────────────────
router.patch('/:id', auth, async (req, res) => {
  try {
    const movie = await Movie.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true, runValidators: true });
    if (!movie) return res.status(404).json({ message: 'Not found' });
    res.json({ message: 'Updated', movie });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// ── DELETE /api/movies/:id ────────────────────────────────────────────────────
router.delete('/:id', auth, async (req, res) => {
  try {
    const movie = await Movie.findByIdAndDelete(req.params.id);
    if (!movie) return res.status(404).json({ message: 'Not found' });
    res.json({ message: 'Deleted' });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
