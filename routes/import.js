const router = require('express').Router();
const auth = require('../middleware/auth');
const axios = require('axios');
const Movie = require('../models/Movie');
const {
  stripEmojis,
  cleanTitleForApi,
  extractSeasonEpisode,
  parseMessageBlock,
  detectCodec,
  detectHDR,
  extractAudio,
} = require('../utils/parser');
const { normalizeDownloadUrl, comparableUrl, isBareDomainUrl, isJunkDownloadUrl } = require('../utils/link-normalization');
const { mergeDownloadVariants, selectExistingMovie, sameFileVariant } = require('../utils/import-matching');
const { searchTMDB: _sharedSearchTMDB, searchOMDB: _sharedSearchOMDB } = require('../utils/tmdbSearch');


// ── Server-side API keys (fallback when client doesn't pass them) ──
const ENV_TMDB_KEY = process.env.TMDB_API_KEY || '';
const ENV_OMDB_KEY = process.env.OMDB_API_KEY || '';
function resolveKeys(req) {
  return {
    tmdbKey: req.body?.tmdbKey || ENV_TMDB_KEY,
    omdbKey: req.body?.omdbKey || ENV_OMDB_KEY,
  };
}

// ═══════════════════════════════════════════════════════════════
//  UTILITY HELPERS
// ═══════════════════════════════════════════════════════════════

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Quality normalizer
function normalizeQuality(str) {
  if (/2160p|\b4K\b|\bUHD\b/i.test(str)) return '4K';
  if (/1080p/i.test(str)) return '1080p';
  if (/720p/i.test(str))  return '720p';
  if (/480p/i.test(str))  return '480p';
  if (/360p/i.test(str))  return '360p';
  return 'HD';
}

// Canonicalize provider hostnames while preserving the full file URL.
function normalizeGdflixUrl(value) {
  return normalizeDownloadUrl(value);
}

function hasDownloadUrl(downloads, url) {
  const target = comparableUrl(String(url || ''));
  if (!target) return false;
  return (downloads || []).some(download =>
    (download.links || []).some(link => comparableUrl(String(link.url || '')) === target)
  );
}

function escapeTitleRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function findExistingContent({ tmdbId, imdbId, title, year, type }) {
  const contentType = String(type || 'movie').toLowerCase();
  const typeFilter = contentType === 'series' || contentType === 'anime' ? { $in: ['series', 'anime'] } : 'movie';

  if (tmdbId) {
    const byTmdb = await Movie.findOne({ tmdbId: String(tmdbId), type: typeFilter });
    if (byTmdb) return byTmdb;
  }
  if (imdbId) {
    const byImdb = await Movie.findOne({ imdbId: String(imdbId), type: typeFilter });
    if (byImdb) return byImdb;
  }
  if (!title) return null;

  const query = { title: { $regex: '^' + escapeTitleRegex(title) + '$', $options: 'i' }, type: typeFilter };
  const numericYear = year != null && Number.isFinite(Number(year)) ? Number(year) : null;
  if (numericYear != null) query.year = numericYear;
  const candidates = await Movie.find(query).limit(3);
  return selectExistingMovie(candidates, {
    tmdbId, imdbId, year: numericYear, type: contentType,
  });
}

// Host detector
function detectHost(url) {
  if (/^(?:https?:\/\/)?(?:[^/]+\.)?gdflix\.dev(?:[/:?#]|$)/i.test(url)) return 'GDFlix';
  if (/^(?:https?:\/\/)?(?:[^/]+\.)?hubcloud\.one(?:[/:?#]|$)/i.test(url) || /hubcloud/i.test(url)) return 'HubCloud';
  if (/gdlink/i.test(url))         return 'GDLink';
  if (/terabox/i.test(url))        return 'TeraBox';
  if (/gofile/i.test(url))         return 'GoFile';
  if (/pixeldrain/i.test(url))     return 'PixelDrain';
  if (/drive\.google/i.test(url))  return 'Google Drive';
  if (/1fichier/i.test(url))       return '1Fichier';
  if (/filepress/i.test(url))      return 'FilePress';
  if (/streamtape/i.test(url))     return 'StreamTape';
  return 'Download';
}

// Levenshtein similarity (0–1)
function stringSimilarity(a, b) {
  a = a.toLowerCase().trim();
  b = b.toLowerCase().trim();
  if (a === b) return 1;
  const longer  = a.length > b.length ? a : b;
  const shorter = a.length > b.length ? b : a;
  if (longer.length === 0) return 1;
  const editDist = levenshtein(longer, shorter);
  return (longer.length - editDist) / longer.length;
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i-1] === b[j-1]
        ? dp[i-1][j-1]
        : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]);
    }
  }
  return dp[m][n];
}

// ═══════════════════════════════════════════════════════════════
//  CONFIDENCE SCORING ENGINE
//  Ensures we matched the RIGHT movie (not same name, diff year)
// ═══════════════════════════════════════════════════════════════

function scoreMatch(parsed, tmdbResult) {
  let score = 0;
  const reasons = [];

  // 1. Title similarity
  const cleanParsed = cleanTitleForApi(parsed.title);
  const cleanTmdb   = cleanTitleForApi(tmdbResult.title || tmdbResult.name || '');
  const titleSim    = stringSimilarity(cleanParsed, cleanTmdb);
  score += titleSim * 50; // up to 50 points
  reasons.push(`Title match: ${Math.round(titleSim * 100)}%`);

  const isPerfect = titleSim >= 0.95;
  if (isPerfect) {
    score += 25;
    reasons.push('Perfect title match boost (+25)');
  } else if (titleSim >= 0.90) {
    score += 15;
    reasons.push('Near perfect title match boost (+15)');
  }

  // 2. Year match
  if (parsed.year && tmdbResult.year) {
    const yearDiff = Math.abs(parsed.year - tmdbResult.year);
    if (yearDiff === 0)      { score += 30; reasons.push('Year exact match'); }
    else if (yearDiff === 1) { score += 15; reasons.push('Year off by 1'); }
    else if (yearDiff <= 2)  { score += 5;  reasons.push(`Year off by ${yearDiff}`); }
    else                     { score -= 10; reasons.push(`Year mismatch (${yearDiff} years off)`); }
  } else {
    score += 10; // no year to compare, neutral
    reasons.push('No year to compare');
  }

  // 3. Content type match
  const parsedType = parsed.isSeries ? 'tv' : 'movie';
  const tmdbType   = tmdbResult.type === 'series' || tmdbResult.media_type === 'tv' ? 'tv' : 'movie';
  if (parsedType === tmdbType) { 
    score += 20; 
    reasons.push('Type match (movie/series)'); 
  } else if (!isPerfect) { 
    score -= 20; 
    reasons.push('Type mismatch penalty'); 
  } else {
    reasons.push('Type mismatch forgiven due to perfect title');
  }

  return { score: Math.round(score), reasons };
}

// ═══════════════════════════════════════════════════════════════
//  TMDB API  (with multi-search + detail + confidence)
// ═══════════════════════════════════════════════════════════════

const TMDB_LANG_MAP = { te: 'Telugu', ta: 'Tamil', hi: 'Hindi', ml: 'Malayalam', kn: 'Kannada', en: 'English', mr: 'Marathi', bn: 'Bengali', pa: 'Punjabi' };

// ═══════════════════════════════════════════════════════════════
//  TMDB API  ── powered by shared 14-algorithm engine
//  (same logic as pipeline_full.js auto-import)
// ═══════════════════════════════════════════════════════════════

async function fetchTMDB(parsed, tmdbKey) {
  // Delegate to the shared multi-algorithm TMDB search engine.
  // Passes parsed.imdbId + parsed.tmdbIdHint for fast-path ID resolution.
  const result = await _sharedSearchTMDB(
    parsed.title,
    parsed.year    || null,
    parsed.isSeries || false,
    parsed.season  || null,
    null,           // msgDate — not available here, year hint is sufficient
    parsed.imdbId  || null,
    parsed.tmdbIdHint || null,
    { tmdbKey }
  );
  if (!result) return null;
  // Map shared result → import.js expected shape (adds confidenceReasons + isAnime)
  return {
    ...result,
    language:          result.originalLanguage || '',
    confidenceReasons: [`Matched via algorithm ${result._algo || 'A1'} (${result.confidence}pts)`],
    isAnime:           false, // TMDB genre-based anime detection not needed here
  };
}


// ═══════════════════════════════════════════════════════════════
//  OMDB/IMDB API  (cross-validation & fallback)
// ═══════════════════════════════════════════════════════════════

async function fetchOMDB(parsed, omdbKey) {
  try {
    const cleanTitle = cleanTitleForApi(parsed.title);
    const type       = parsed.isSeries ? 'series' : 'movie';
    const params     = { t: cleanTitle, apikey: omdbKey, type, plot: 'short' };
    if (parsed.year) params.y = parsed.year;

    const res = await axios.get('http://www.omdbapi.com/', { params, timeout: 30000 });
    const d   = res.data;
    if (!d || d.Response === 'False') {
      // Try without type filter
      const res2 = await axios.get('http://www.omdbapi.com/', {
        params: { t: cleanTitle, apikey: omdbKey, plot: 'short', ...(parsed.year ? { y: parsed.year } : {}) },
        timeout: 30000
      });
      if (!res2.data || res2.data.Response === 'False') return null;
      Object.assign(d, res2.data);
    }

    const omdbYear = d.Year ? parseInt(d.Year) : parsed.year;

    // Cross-validate: year should be close
    if (parsed.year && omdbYear && Math.abs(parsed.year - omdbYear) > 2) return null;

    return {
      imdbId:      d.imdbID || '',
      title:       d.Title  || parsed.title,
      description: d.Plot && d.Plot !== 'N/A' ? d.Plot : '',
      poster:      d.Poster && d.Poster !== 'N/A' ? d.Poster : '',
      rating:      d.imdbRating && d.imdbRating !== 'N/A' ? parseFloat(d.imdbRating) : 0,
      year:        omdbYear,
      genre:       d.Genre && d.Genre !== 'N/A' ? d.Genre.split(', ') : [],
      duration:    d.Runtime && d.Runtime !== 'N/A'
        ? (() => { const m = parseInt(d.Runtime); return `${Math.floor(m/60)}h ${m%60}m`; })()
        : '',
      type:        d.Type === 'series' ? 'series' : 'movie',
    };
  } catch (_) { return null; }
}

// ═══════════════════════════════════════════════════════════════
//  IMDB SUGGESTION API (Fallback when TMDB/OMDB fail to find a poster)
// ═══════════════════════════════════════════════════════════════
async function fetchIMDB(parsed) {
  try {
    const title = cleanTitleForApi(parsed.title);
    const query = title.toLowerCase().trim().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, '+');
    const firstLet = query[0] || 'a';
    const url = `https://v2.sg.media-imdb.com/suggestion/${firstLet}/${encodeURIComponent(query)}.json`;

    const r = await axios.get(url, {
      timeout: 15000,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });

    const results = (r.data.d || [])
      .filter(item => item.qid === 'movie' || item.qid === 'tvSeries' || item.qid === 'tvMiniSeries')
      .map(item => ({
        imdbId:   item.id,
        title:    item.l,
        year:     item.y || null,
        poster:   item.i?.imageUrl ? item.i.imageUrl.replace(/\._V1_.*$/, '._V1_SX1000.jpg') : '',
        type:     item.qid === 'movie' ? 'movie' : 'series',
      }));

    if (results.length === 0) return null;

    let best = results[0];
    if (parsed.year) {
      const yearMatches = results.filter(r => r.year && Math.abs(r.year - parsed.year) <= 2);
      if (yearMatches.length > 0) best = yearMatches[0];
    }
    
    if (!best.poster) return null; // We only care if it has a poster

    return {
      imdbId: best.imdbId,
      title: best.title,
      year: best.year,
      poster: best.poster,
      type: best.type,
      confidence: 50,
      confidenceReasons: ['Fallback to IMDB Suggestion API'],
      description: '', rating: 0, genre: [], duration: ''
    };
  } catch (err) {
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════
//  MASTER META FETCHER — TMDB + OMDB + IMDB cross-validation
// ═══════════════════════════════════════════════════════════════

async function fetchMeta(parsed, tmdbKey, omdbKey) {
  let tmdb = null, omdb = null;

  if (tmdbKey) tmdb = await fetchTMDB(parsed, tmdbKey);
  if (omdbKey)  omdb = await fetchOMDB(parsed, omdbKey);

  // Both found: cross-validate poster/year consistency
  if (tmdb && omdb) {
    if (tmdb.year && omdb.year && Math.abs(tmdb.year - omdb.year) > 2) {
          }
    if (!tmdb.poster   && omdb.poster)      tmdb.poster      = omdb.poster;
    if (!tmdb.rating   && omdb.rating)      tmdb.rating      = omdb.rating;
    if (!tmdb.description && omdb.description) tmdb.description = omdb.description;
    if (!tmdb.duration && omdb.duration)    tmdb.duration    = omdb.duration;
    if (!tmdb.genre?.length && omdb.genre?.length) tmdb.genre = omdb.genre;
    if (omdb.imdbId)   tmdb.imdbId = omdb.imdbId;
  }

  let finalMeta = tmdb || (omdb ? { ...omdb, tmdbId: '' } : null);

  // 3-Tier Fallback: If we still don't have a poster, hit IMDB Suggestion API!
  if (!finalMeta || !finalMeta.poster) {
    const imdbFallback = await fetchIMDB(parsed);
    if (imdbFallback) {
      if (!finalMeta) {
        finalMeta = { ...imdbFallback, tmdbId: '' };
      } else {
        finalMeta.poster = imdbFallback.poster;
        if (!finalMeta.imdbId) finalMeta.imdbId = imdbFallback.imdbId;
        finalMeta.confidenceReasons = [...(finalMeta.confidenceReasons || []), 'Poster scraped via IMDB Fallback'];
      }
          }
  }

  return finalMeta || {};
}

// ═══════════════════════════════════════════════════════════════
//  FINAL CONTENT TYPE RESOLVER
//  Uses TMDB anime flag + parsed detection
// ═══════════════════════════════════════════════════════════════

function resolveType(parsed, meta) {
  // Anime: TMDB says it's an animation TV show OR parsed detected it
  if (meta.isAnime || parsed.contentType === 'anime') return 'anime';
  // Series from TMDB
  if (meta.type === 'series') return 'series';
  // Series from parser
  if (parsed.isSeries) return 'series';
  return 'movie';
}

// ═══════════════════════════════════════════════════════════════
//  POST /api/import/bulk
// ═══════════════════════════════════════════════════════════════

router.post('/bulk', auth, async (req, res) => {
  const { messages } = req.body;
  const { tmdbKey, omdbKey } = resolveKeys(req);
  if (!messages || !Array.isArray(messages)) {
    return res.status(400).json({ message: 'Messages array required' });
  }

  // ── Smart block segmenter ──────────────────────────────────────────────────
  // Handles all common paste formats from users:
  //  A. Blank-line separated:     filename\nURL\n\nfilename\nURL
  //  B. Dense no-blank:           filename\nURL\nfilename\nURL
  //  C. Numbered list:            1. filename\nURL\n2. filename\nURL
  //  D. Orphan URL (blank+link):  filename\n\nURL\n\nfilename
  const isUrl = (l) => /^https?:\/\//i.test((l||'').trim());
  const isFilename = (l) => {
    const t = (l||'').trim();
    return t.length > 5 && (
      /\.(mkv|mp4|avi|zip|rar|m2ts|mov)\b/i.test(t) ||
      /\b(2160p|1080p|720p|480p|4K|UHD|WEB[-\s]?DL|WEBRip|BluRay|HEVC|x265|x264)\b/i.test(t) ||
      /\b\d+(?:\.\d+)?\s*(?:GB|MB)\b/i.test(t)
    ) && !isUrl(t);
  };
  const isUrlOnlyBlock = (b) => b.split('\n').every(l => !l.trim() || isUrl(l));
  const NUMBERED_SPLIT_RE = /(?=\n\d+\.\s+.{5,})/;
  const expandedMessages = [];

  for (const msgObj of messages) {
    if (!msgObj?.text) continue;
    const normText = msgObj.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();

    // Strategy C: numbered list
    const numberedMatches = normText.match(/^\d+\.\s+/mg) || [];
    if (numberedMatches.length >= 2) {
      const chunks = normText.split(NUMBERED_SPLIT_RE)
        .map(b => b.replace(/^\n/, '').replace(/^\d+\.\s+/, '').trim())
        .filter(Boolean);
      for (const c of chunks) expandedMessages.push({ ...msgObj, text: c });
      continue;
    }

    // Strategy A/D: double-newline split
    let rawBlocks = normText.split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
    if (rawBlocks.length > 1) {
      // Merge orphan URL-only blocks back into preceding block
      const merged = [];
      for (const block of rawBlocks) {
        if (merged.length > 0 && isUrlOnlyBlock(block)) {
          merged[merged.length - 1] += '\n' + block;
        } else {
          merged.push(block);
        }
      }
      // Sub-split each merged block in case it still has multiple filename+URL pairs
      for (const block of merged) {
        const bLines = block.split('\n').map(l => l.trim()).filter(Boolean);
        const urlCount = bLines.filter(isUrl).length;
        if (urlCount <= 1) {
          expandedMessages.push({ ...msgObj, text: block });
          continue;
        }
        // Multiple URLs in one block — split on URL→filename boundary
        const subBlocks = [];
        let cur = [];
        let seenUrl = false;
        for (const line of bLines) {
          if (isUrl(line)) {
            cur.push(line);
            seenUrl = true;
          } else if (seenUrl && isFilename(line)) {
            if (cur.length) subBlocks.push(cur.join('\n'));
            cur = [line];
            seenUrl = false;
          } else {
            cur.push(line);
          }
        }
        if (cur.length) subBlocks.push(cur.join('\n'));
        for (const sb of (subBlocks.length > 1 ? subBlocks : [block])) {
          if (sb.trim()) expandedMessages.push({ ...msgObj, text: sb.trim() });
        }
      }
      continue;
    }

    // Strategy B: dense single-newline, multiple URLs → split on URL→filename boundary
    const lines = normText.split('\n').map(l => l.trim()).filter(Boolean);
    const urlCount = lines.filter(isUrl).length;
    if (urlCount >= 2) {
      const subBlocks = [];
      let cur = [];
      let seenUrl = false;
      for (const line of lines) {
        if (isUrl(line)) {
          cur.push(line);
          seenUrl = true;
        } else if (seenUrl) {
          // Any non-URL line after URL = next movie
          if (cur.length) subBlocks.push(cur.join('\n'));
          cur = [line];
          seenUrl = false;
        } else {
          cur.push(line);
        }
      }
      if (cur.length) subBlocks.push(cur.join('\n'));
      if (subBlocks.length > 1) {
        for (const sb of subBlocks) {
          if (sb.trim()) expandedMessages.push({ ...msgObj, text: sb.trim() });
        }
        continue;
      }
    }

    // Single movie — push as-is
    expandedMessages.push({ ...msgObj, text: normText });
  }


  // ── Smart block segmenter ──────────────────────────────────────────────────
  let successCount = 0, updatedCount = 0, skippedCount = 0, lowConfidence = 0, duplicateCount = 0;
  const errors = [];

  // fetchMeta with 12s timeout — if TMDB hangs, fall back to empty meta
  async function fetchMetaSafe(parsed) {
    let timer;
    try {
      return await Promise.race([fetchMeta(parsed, tmdbKey, omdbKey), new Promise(resolve => { timer = setTimeout(() => resolve({}), 12000); })]);
    } catch (_) { return {}; }
    finally { clearTimeout(timer); }
  }

  // Phase 1: Parse + fetch meta in parallel
  const processedItems = await Promise.all(expandedMessages.map(async (msgObj) => {
    if (!msgObj?.text) return { skip: true, reason: 'empty' };
    const parsed = parseMessageBlock(msgObj.text);
    if (!parsed || !parsed.title?.trim()) return { skip: true, reason: 'no_title' };
    const meta = await fetchMetaSafe(parsed);
    return { msgObj, parsed, meta };
  }));

  // Phase 2: Sequential DB ops
  let lastAddedTitle = '';
  // Multiple parsed blocks can originate from one Telegram message ID.
  // Count a repeated source message once, not once per file variant.
  const countedDuplicateMessageIds = new Set();
  for (const item of processedItems) {
    if (item.skip) {
      skippedCount++;
      continue;
    }

    const { msgObj, parsed, meta } = item;
    const { title, year, language, quality, downloads: parsedDownloads, isSeries, imdbId } = parsed;
    const downloads = (Array.isArray(parsedDownloads) ? parsedDownloads : [])
      .map(download => ({
        ...download,
        links: (Array.isArray(download.links) ? download.links : [])
          .map(link => ({ ...link, url: normalizeGdflixUrl(link && link.url) }))
          .filter(link => link.url && !isBareDomainUrl(link.url) && !isJunkDownloadUrl(link.url)),
      }))
      .filter(download => download.links.length);
    parsed.downloads = downloads;
    if (!downloads.length) {
      skippedCount++;
      continue;
    }

    // Skip very low confidence results (wrong movie entirely)
    if (meta.confidence !== undefined && meta.confidence < 35) {
      lowConfidence++;
      skippedCount++;
      continue;
    }

    const tmdbId     = meta.tmdbId || null;
    const finalTitle = meta.title  || title;
    const finalType  = resolveType(parsed, meta);

    // ── Smart Deduplication ───────────────────────────────
    let existing = await findExistingContent({
      tmdbId, imdbId, title: finalTitle, year: year || meta.year, type: finalType,
    });
    if (!existing && finalTitle !== title) {
      existing = await findExistingContent({
        tmdbId, imdbId: imdbId || meta.imdbId, title, year: year || meta.year, type: finalType,
      });
    }

    if (existing) {
      // A Telegram message may contain several file variants. Do not skip the
      // remaining variants just because this message ID was already processed.

      let updated = false;
      for (const newDl of downloads) {
        // Filter mirrors independently: an existing first URL must not hide new mirrors.
        newDl.links = (newDl.links || []).map(link => ({ ...link, url: normalizeGdflixUrl(link.url) }));
        newDl.links = newDl.links.filter(link => link.url && !hasDownloadUrl(existing.downloads, link.url));
        if (!newDl.links.length) continue;

        // Group only with a verified same-file variant (filename or strict metadata).
        // Never merge distinct file variants merely because quality/language match.
        // Prefer exact filename identity; only use a strict metadata signature when
        // one or both legacy records have no filename.
        const existingDl = existing.downloads.find(d => sameFileVariant(d, newDl));

        if (existingDl) {
          for (const link of newDl.links) {
            if (!hasDownloadUrl([{ links: existingDl.links }], link.url)) {
              existingDl.links.push(link);
              updated = true;
            }
          }
        } else {
          existing.downloads.push(newDl);
          updated = true;
        }
      }
      if (msgObj.id && !existing.telegramMessageIds?.includes(msgObj.id)) {
        if (!existing.telegramMessageIds) existing.telegramMessageIds = [];
        existing.telegramMessageIds.push(msgObj.id);
        updated = true;
      }
      if (updated) {
        // Keep movie-level aggregate fields in sync with newly added variants.
        const { recomputeAggregates } = require('../pipeline_full');
        recomputeAggregates(existing);
        await existing.save();
        updatedCount++;
      } else {
        const duplicateMessageId = msgObj.id != null ? String(msgObj.id) : null;
        if (!duplicateMessageId || !countedDuplicateMessageIds.has(duplicateMessageId)) {
          duplicateCount++;
        }
        if (duplicateMessageId) countedDuplicateMessageIds.add(duplicateMessageId);
        skippedCount++;
      }
      continue;
    }

    // ── Resolve final language ────────────────────────────
    let finalLanguage = language;
    if ((finalLanguage === 'Multi' || finalLanguage === 'Hindi' || !finalLanguage) && meta.language) {
      finalLanguage = meta.language;
    }

    const movieData = {
      title:              finalTitle,
      tmdbId:             meta.tmdbId   || '',
      imdbId:             meta.imdbId   || '',
      type:               finalType,
      totalSeasons:       meta.totalSeasons || 0,
      description:        meta.description  || '',
      poster:             meta.poster        || '',
      backdrop:           meta.backdrop      || '',
      rating:             meta.rating        || 0,
      year:               meta.year    || year    || new Date().getFullYear(),
      genre:              meta.genre   || [],
      duration:           meta.duration || '',
      quality:            quality || 'HD',
      language:           finalLanguage,
      downloads,
      telegramMessageIds: msgObj.id ? [msgObj.id] : [],
      _importMeta: {
        confidence:        meta.confidence || 100,
        confidenceReasons: meta.confidenceReasons || [],
        contentType:       parsed.contentType,
      }
    };

    try {
      await Movie.create(movieData);
      successCount++;
      lastAddedTitle = finalTitle;
    } catch (dbErr) {
      errors.push(`DB Error for "${title}": ${dbErr.message}`);
    }
  }

  res.json({
    message: `Added ${successCount} new | Updated ${updatedCount} existing | Skipped ${skippedCount} (${lowConfidence} low confidence)`,
    successCount, updatedCount, skippedCount, lowConfidence, duplicateCount,
    addedTitle: lastAddedTitle,
    detectedFiles: processedItems.filter(item => !item.skip && item.parsed).flatMap(item =>
      (item.parsed.downloads || []).map(file => ({
        title: item.meta?.title || item.parsed.title,
        filename: file.filename || '',
        quality: file.quality || 'HD',
        size: file.size || '',
        season: file.season ?? null,
        episode: file.episode ?? null,
        language: file.language || '',
        codec: file.codec || '',
        hdr: file.hdr || '',
        audio: file.audio || '',
        source: file.source || '',
        urls: (file.links || []).map(link => link.url)
      }))
    ),
    errors: errors.slice(0, 20),
  });
});

// ── POST /api/import/preview ──────────────────────────────
router.post('/preview', auth, async (req, res) => {
  try {
    const { message } = req.body;
    if (!message) return res.status(400).json({ error: 'Message required' });

    // Ensure TMDB key is available, else abort
    const tmdbKey = process.env.TMDB_API_KEY;
    if (!tmdbKey) return res.status(500).json({ error: 'TMDB_API_KEY missing in .env' });

    // Use central parser!
    const parsed = parseMessageBlock(message);
    if (!parsed) return res.status(400).json({ error: 'Could not parse message' }); 
    res.json(parsed);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── POST /api/import/fetch-meta ──────────────────────────────
// Used by both bulk import and the Fix Posters admin tool.
// Returns full metadata including poster AND backdrop from TMDB + OMDB.
router.post('/fetch-meta', auth, async (req, res) => {
  const { title, year, isSeries } = req.body;
  const { tmdbKey, omdbKey } = resolveKeys(req);
  if (!title) return res.status(400).json({ message: 'Title required' });

  const parsed = { title, year: year ? parseInt(year) : null, isSeries: !!isSeries, contentType: isSeries ? 'series' : 'movie' };

  let tmdb = null, omdb = null;

  // Run both in parallel for speed
  const [tmdbResult, omdbResult] = await Promise.all([
    tmdbKey ? fetchTMDB(parsed, tmdbKey) : Promise.resolve(null),
    omdbKey ? fetchOMDB(parsed, omdbKey) : Promise.resolve(null),
  ]);

  tmdb = tmdbResult;
  omdb = omdbResult;

  // If TMDB failed confidence check, try a relaxed TMDB search (no year constraint)
  if (!tmdb && tmdbKey) {
    tmdb = await fetchTMDB({ ...parsed, year: null }, tmdbKey);
  }

  // 3-Tier Fallback for manual poster fix
  let imdbFallback = null;
  if (!(tmdb && tmdb.poster) && !(omdb && omdb.poster)) {
    imdbFallback = await fetchIMDB(parsed);
  }

  // Build the best combined result
  if (!tmdb && !omdb && !imdbFallback) {
    return res.status(404).json({ message: `No results found for "${title}" on TMDB, OMDB, or IMDB` });
  }

  // Merge: TMDB is primary (has backdrop), OMDB fills gaps
  const result = {
    title:       (tmdb?.title || omdb?.title || title),
    year:        (tmdb?.year  || omdb?.year  || year || null),
    poster:      (tmdb?.poster    || omdb?.poster    || ''),
    backdrop:    (tmdb?.backdrop  || ''),                      // Only TMDB has backdrops
    rating:      (tmdb?.rating    || omdb?.rating    || 0),
    description: (tmdb?.description || omdb?.description || ''),
    genre:       (tmdb?.genre?.length ? tmdb.genre : (omdb?.genre || [])),
    duration:    (tmdb?.duration  || omdb?.duration  || ''),
    tmdbId:      (tmdb?.tmdbId    || ''),
    imdbId:      (omdb?.imdbId    || ''),
    type:        (tmdb?.type      || omdb?.type      || 'movie'),
    confidence:  (tmdb?.confidence || 0),
    // If TMDB has no poster, try OMDB poster as backup, then IMDB fallback
    posterSources: {
      tmdb: tmdb?.poster   || '',
      omdb: omdb?.poster   || '',
      imdb: imdbFallback?.poster || '',
    },
    backdropSources: {
      tmdb: tmdb?.backdrop || '',
    },
  };
  
  if (!result.poster) {
    result.poster = imdbFallback?.poster || '';
  }

  res.json(result);
});

// ── POST /api/import/search-imdb ──────────────────────────────
// Directly queries IMDB's suggestion API to get posters.
// Supports direct IMDB IDs, IMDB URLs, or text search.
router.post('/search-imdb', auth, async (req, res) => {
  const { title, year } = req.body;
  if (!title) return res.status(400).json({ message: 'Title required' });

  try {
    let url = '';
    // Detect if user pasted an IMDB URL or ID (e.g. tt1305797)
    const idMatch = title.match(/(tt\d{7,10})/);
    if (idMatch) {
      const imdbId = idMatch[1];
      url = `https://v2.sg.media-imdb.com/suggestion/t/${imdbId}.json`;
    } else {
      const query = title.toLowerCase().trim().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, '+');
      const firstLet = query[0] || 'a';
      url = `https://v2.sg.media-imdb.com/suggestion/${firstLet}/${encodeURIComponent(query)}.json`;
    }

    const r = await axios.get(url, {
      timeout: 30000,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });

    const results = (r.data.d || [])
      .filter(item => item.qid === 'movie' || item.qid === 'tvSeries' || item.qid === 'tvMiniSeries' || idMatch)
      .slice(0, 8)
      .map(item => ({
        imdbId:   item.id,
        title:    item.l,
        year:     item.y || null,
        cast:     item.s || '',
        poster:   item.i?.imageUrl
          ? item.i.imageUrl.replace(/\._V1_.*$/, '._V1_SX1000.jpg') // Get max quality 1000px version
          : '',
        fullPoster: item.i?.imageUrl || '',
      }));

    // Sort: exact year match first (if we didn't search by exact ID)
    if (year && !idMatch) {
      results.sort((a, b) => {
        const aDiff = a.year ? Math.abs(a.year - parseInt(year)) : 999;
        const bDiff = b.year ? Math.abs(b.year - parseInt(year)) : 999;
        return aDiff - bDiff;
      });
    }

    if (results.length === 0) {
      return res.status(404).json({ message: `No IMDB results found for "${title}"` });
    }

    res.json({ results });
  } catch (err) {
    res.status(500).json({ message: 'IMDB search failed: ' + err.message });
  }
});

// ── POST /api/import/manual-add ─────────────────────────────
router.post('/manual-add', auth, async (req, res) => {
  const { title, year, duration, genre, rating, poster, backdrop, streamEmbed, isFeatured, isTrending, links, overwrite,
    type, contentType, isSeries, season, episode, isSeasonPack, seasonStart, seasonEnd, tmdbId: requestedTmdbId, imdbId: requestedImdbId } = req.body;
  const { tmdbKey, omdbKey } = resolveKeys(req);
  if (!title)           return res.status(400).json({ message: 'Title required' });
  if (!links?.length)   return res.status(400).json({ message: 'At least one link required' });

  const rawRequestedType = String(contentType || type || (isSeries ? 'series' : 'movie')).toLowerCase();
  const requestedType = ['tv', 'tvshow'].includes(rawRequestedType) ? 'series' : rawRequestedType;
  const parsed = { title, year: year ? parseInt(year) : null,
    isSeries: !!isSeries || ['series', 'anime'].includes(requestedType),
    contentType: ['movie', 'series', 'anime'].includes(requestedType) ? requestedType : 'movie',
    season: season ?? null, episode: episode ?? null,
    isSeasonPack: !!isSeasonPack, seasonStart: seasonStart ?? null, seasonEnd: seasonEnd ?? null };
  const meta     = await fetchMeta(parsed, tmdbKey, omdbKey);
  const finalTitle = meta.title || title;

  const downloads = links.map(link => {
    if (!link || !link.url) return null;
    const normalizedUrl = normalizeGdflixUrl(link.url);
    if (isBareDomainUrl(normalizedUrl) || isJunkDownloadUrl(normalizedUrl)) return null;
    const fn = link.filename || '';
    return {
      quality:  link.quality  || 'HD',
      size:     link.size     || '',
      filename: fn,
      language: link.language || '',
      codec:    link.codec    || detectCodec(fn)    || 'Other',
      hdr:      link.hdr      || detectHDR(fn)      || null,
      audio:    link.audio    || extractAudio(fn)   || null,
      season: link.season ?? season ?? null,
      episode: link.episode ?? episode ?? null,
      isSeasonPack: !!(link.isSeasonPack ?? isSeasonPack),
      seasonStart: link.seasonStart ?? seasonStart ?? null,
      seasonEnd: link.seasonEnd ?? seasonEnd ?? null,
      container: link.container || '',
      bitDepth: link.bitDepth || null,
      audioChannels: link.audioChannels || null,
      source: link.source || '',
      links: [{ host: detectHost(normalizedUrl), url: normalizedUrl, isFast: /gdflix\.dev|hubcloud|gdlink/i.test(normalizedUrl) }],
    };
  }).filter(Boolean);

  if (!downloads.length) return res.status(422).json({ message: 'No valid full download URL provided.' });
  const tmdbId = meta.tmdbId || requestedTmdbId || '';
  const imdbId = meta.imdbId || requestedImdbId || '';
  const finalType = ['movie', 'series', 'anime'].includes(requestedType)
    ? requestedType
    : (['series', 'anime'].includes(meta.type) ? meta.type : 'movie');
  let existing = await findExistingContent({
    tmdbId, imdbId, title: finalTitle, year: year || meta.year, type: finalType,
  });

  if (existing && !overwrite) {
    const merged = mergeDownloadVariants(existing.downloads, downloads);
    if (merged.addedLinks > 0) {
      const { recomputeAggregates } = require('../pipeline_full');
      recomputeAggregates(existing);
      await existing.save();
    }
    return res.json({
      message: 'Updated existing: ' + existing.title + ' (+' + merged.addedLinks + ' links, ' + merged.addedVariants + ' new variants)',
      addedLinks: merged.addedLinks, addedVariants: merged.addedVariants, movie: existing,
    });
  }

  if (existing && overwrite) {
    Object.assign(existing, {
      title: title || meta.title || existing.title,
      tmdbId: tmdbId || existing.tmdbId,
      type: finalType,
      imdbId: imdbId || existing.imdbId,
      totalSeasons: meta.totalSeasons || existing.totalSeasons,
      description: meta.description || existing.description,
      poster: poster || meta.poster || existing.poster,
      backdrop: backdrop || meta.backdrop || existing.backdrop,
      rating: rating !== undefined ? rating : (meta.rating || existing.rating),
      year: year || meta.year || existing.year,
      genre: (genre?.length) ? genre : (meta.genre || existing.genre),
      duration: duration || meta.duration || existing.duration,
      streamEmbed: streamEmbed !== undefined ? streamEmbed : existing.streamEmbed,
      isFeatured: isFeatured !== undefined ? isFeatured : existing.isFeatured,
      isTrending: isTrending !== undefined ? isTrending : existing.isTrending,
    });
    const merged = mergeDownloadVariants(existing.downloads, downloads);
    const { recomputeAggregates } = require('../pipeline_full');
    recomputeAggregates(existing);
    await existing.save();
    return res.json({
      message: 'Updated existing: ' + existing.title + ' (+' + merged.addedLinks + ' links)',
      addedLinks: merged.addedLinks, addedVariants: merged.addedVariants, movie: existing,
    });
  }

  const movie = await Movie.create({
    title: title || finalTitle,
    tmdbId: tmdbId || '',
    imdbId: imdbId || '',
    type: finalType,
    totalSeasons: meta.totalSeasons || 0,
    description: meta.description || '',
    poster: poster || meta.poster || '',
    backdrop: backdrop || meta.backdrop || '',
    rating: rating !== undefined ? rating : (meta.rating || 0),
    year: year || meta.year || new Date().getFullYear(),
    genre: (genre?.length) ? genre : (meta.genre || []),
    duration: duration || meta.duration || '',
    quality: downloads[0]?.quality || 'HD',
    language: meta.language || 'Telugu',
    streamEmbed: streamEmbed || '',
    isFeatured: !!isFeatured,
    isTrending: !!isTrending,
    downloads,
  });

  res.json({ message: `Created: ${movie.title}`, movie });
});

// ── PATCH /api/import/update-movie/:id ──────────────────────
router.patch('/update-movie/:id', auth, async (req, res) => {
  try {
    const update = { ...(req.body || {}) };
    if (Object.prototype.hasOwnProperty.call(update, 'title')) {
      update.title = String(update.title || '').trim();
      if (!update.title) return res.status(400).json({ message: 'Title cannot be empty.' });
    }
    if (Object.prototype.hasOwnProperty.call(update, 'type')) {
      update.type = String(update.type || '').toLowerCase();
      if (!['movie', 'series', 'anime'].includes(update.type)) {
        return res.status(400).json({ message: 'Content type must be movie, series or anime.' });
      }
    }
    if (Object.prototype.hasOwnProperty.call(update, 'downloads')) {
      if (!Array.isArray(update.downloads)) {
        return res.status(400).json({ message: 'Downloads must be an array.' });
      }
      update.downloads = update.downloads.filter(download => download && typeof download === 'object').map(download => ({
        ...download,
        links: (Array.isArray(download.links) ? download.links : [])
          .map(link => {
            const url = normalizeDownloadUrl(link && link.url);
            if (!url || isBareDomainUrl(url) || isJunkDownloadUrl(url)) return null;
            return { ...link, url, host: detectHost(url) };
          })
          .filter(Boolean),
      })).filter(download => download.links.length);
    }
    const movie = await Movie.findById(req.params.id);
    if (!movie) return res.status(404).json({ message: 'Movie not found' });
    Object.assign(movie, update);
    if (Object.prototype.hasOwnProperty.call(update, 'downloads')) {
      const { recomputeAggregates } = require('../pipeline_full');
      recomputeAggregates(movie);
    }
    await movie.save();
    res.json({ message: 'Updated', movie });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// ── DELETE /api/import/delete-movie/:id ─────────────────────
router.delete('/delete-movie/:id', auth, async (req, res) => {
  try {
    await Movie.findByIdAndDelete(req.params.id);
    res.json({ message: 'Deleted' });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// ── DELETE /api/import/wipe-all ─── Wipe entire DB (fresh import) ──
router.delete('/wipe-all', auth, async (req, res) => {
  try {
    const result = await Movie.deleteMany({});
    res.json({ message: `Wiped ${result.deletedCount} records from database.`, deletedCount: result.deletedCount });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

// ── POST /api/import/refetch-poster/:id ─────────────────────────────────────
// Re-runs TMDB/OMDB search for a movie and saves best valid poster.
router.post('/refetch-poster/:id', auth, async (req, res) => {
  try {
    const movie = await Movie.findById(req.params.id);
    if (!movie) return res.status(404).json({ message: 'Not found' });
    const { tmdbKey, omdbKey } = resolveKeys(req);
    const axios = require('axios');

    async function validatePoster(url) {
      if (!url) return null;
      try { const r = await axios.head(url, { timeout: 5000 }); return r.status < 400 ? url : null; }
      catch { return null; }
    }

    const { searchTMDB, searchOMDB, searchGoogleImage } = require('../pipeline_full');
    const isSer = movie.type === 'series' || movie.type === 'anime';
    const tmdb = await searchTMDB(movie.title, movie.year, isSer, null, null, movie.imdbId || null, movie.tmdbId || null);
    let poster = '', posterFallback = '', backdrop = '', tmdbId = movie.tmdbId, imdbId = movie.imdbId;

    if (tmdb) {
      tmdbId = tmdb.tmdbId || tmdbId;
      backdrop = tmdb.backdrop || '';
      const valid = await validatePoster(tmdb.poster);
      poster = valid || '';
    }

    const omdb = await searchOMDB(movie.title, movie.year, isSer);
    if (omdb) {
      imdbId = omdb.imdbId || imdbId;
      if (omdb.poster && omdb.poster !== poster) {
        if (!poster) {
          const valid = await validatePoster(omdb.poster);
          poster = valid || '';
        } else {
          posterFallback = omdb.poster;
        }
      }
    }

    // Last resort: Google image search for shows like Jabardasth with no TMDB/OMDB poster
    if (!poster) {
      const gImg = await searchGoogleImage(movie.title, movie.year, isSer);
      if (gImg) poster = gImg;
    }

    const updated = await Movie.findByIdAndUpdate(req.params.id, {
      $set: { poster, posterFallback, backdrop, tmdbId, imdbId }
    }, { new: true });
    res.json({ message: 'Poster refetched', poster, posterFallback, movie: updated });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// ── POST /api/import/manual-batch ───────────────────────────────────────────
// Accepts an array of pre-parsed manual entries and imports with full TMDB enrichment.
// Entry shape: { title, year, quality, size, codec, hdr, audio, language, season, episode, type, links: [{url}] }
router.post('/manual-batch', auth, async (req, res) => {
  const { entries = [] } = req.body || {};
  if (!entries.length) return res.status(400).json({ message: 'No entries provided' });

  const { searchTMDB, searchOMDB, recomputeAggregates } = require('../pipeline_full');
  const { detectCodec, detectHDR, extractAudio } = require('../utils/parser');
  // Note: detectHost is defined locally in this file (line 43)

  const results = [];
  // Group by title+year to avoid duplicate TMDB calls
  const groups = {};
  for (const e of entries) {
    const rawType = String(e.contentType || e.type || (e.isSeries ? 'series' : 'movie')).toLowerCase();
    const entryType = rawType === 'tv' || rawType === 'tvshow' ? 'series' : rawType;
    const key = `${(e.title || '').toLowerCase().trim()}__${e.year || ''}__${entryType}`;
    if (!groups[key]) groups[key] = [];
    groups[key].push(e);
  }

  for (const [, items] of Object.entries(groups)) {
    const rep = items[0];
    const repType = String(rep.contentType || rep.type || (rep.isSeries ? 'series' : 'movie')).toLowerCase();
    const isSer = ['series', 'anime', 'tv', 'tvshow'].includes(repType);

    // TMDB lookup
    let meta = {};
    const tmdb = await searchTMDB(rep.title, rep.year, isSer, rep.season, null, rep.imdbId || null, rep.tmdbId || rep.tmdbIdHint || null);
    if (tmdb) {
      Object.assign(meta, tmdb);
      const omdb = await searchOMDB(rep.title, rep.year, isSer);
      if (omdb) {
        if (!meta.rating && omdb.rating)           meta.rating = omdb.rating;
        if (!meta.description && omdb.description) meta.description = omdb.description;
        if (omdb.imdbId)                           meta.imdbId = omdb.imdbId;
        if (omdb.poster && omdb.poster !== meta.poster) meta.posterFallback = omdb.poster;
      }
    } else {
      const omdb = await searchOMDB(rep.title, rep.year, isSer);
      if (omdb) Object.assign(meta, omdb, { tmdbId: '' });
    }
    if (!meta.title) meta.title = rep.title;

    const finalType = repType === 'anime' ? 'anime' : (isSer ? 'series' : 'movie');
    const titleEsc = meta.title.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
    let existing = await findExistingContent({
      tmdbId: meta.tmdbId || rep.tmdbId || rep.tmdbIdHint,
      imdbId: meta.imdbId || rep.imdbId, title: meta.title,
      year: meta.year || rep.year, type: finalType,
    });

    const downloads = [];
    for (const item of items) {
      const fn = item.filename || item.links?.[0]?.url || '';
      const parsedSize = item.size || require('../utils/parser').extractSize(fn) || '';
      const parsedLanguages = require('../utils/parser').detectAllLanguages(fn);
      const parsedLanguage = parsedLanguages.filter(l => l !== 'Multi').join(', ') || (parsedLanguages.includes('Multi') ? 'Multi' : '');
      const codec = item.codec || detectCodec(fn) || 'Other';
      const hdr   = item.hdr   || detectHDR(fn)   || null;
      const audio = item.audio || extractAudio(fn) || null;
      for (const link of (item.links || [])) {
        if (!link || !link.url) continue;
        const normalizedUrl = normalizeGdflixUrl(link.url);
        if (!normalizedUrl || isBareDomainUrl(normalizedUrl) || isJunkDownloadUrl(normalizedUrl)) continue;
        const host = detectHost(normalizedUrl);
        downloads.push({
          quality: item.quality || 'HD',
          size:    parsedSize,
          filename: item.filename || '',
          language: item.language || parsedLanguage || '',
          codec, hdr, audio,
          season: item.season ?? null,
          episode: item.episode ?? null,
          isSeasonPack: !!item.isSeasonPack,
          seasonStart: item.seasonStart ?? null,
          seasonEnd: item.seasonEnd ?? null,
          container: item.container || '',
          bitDepth: item.bitDepth || null,
          audioChannels: item.audioChannels || null,
          source: item.source || '',
          links: [{ host, url: normalizedUrl, isFast: /gdflix\.dev|hubcloud|gdlink/i.test(normalizedUrl) }],
        });
      }
    }

    if (!downloads.length) {
      results.push({ title: meta.title, action: 'skipped', added: 0, reason: 'no_valid_full_download_urls' });
      continue;
    }

    if (existing) {
      const merged = mergeDownloadVariants(existing.downloads, downloads);
      if (merged.addedLinks > 0) {
        recomputeAggregates(existing);
        await existing.save();
        results.push({ title: meta.title, action: 'updated', added: merged.addedLinks, variants: merged.addedVariants });
      } else {
        results.push({ title: meta.title, action: 'skipped', added: 0 });
      }
    } else {
      const quality = downloads[0]?.quality || 'HD';
      const newMovie = await Movie.create({
        title: meta.title, tmdbId: meta.tmdbId || '', imdbId: meta.imdbId || '',
        type: finalType, totalSeasons: meta.totalSeasons || 0,
        description: meta.description || '',
        poster: meta.poster || '', posterFallback: meta.posterFallback || '',
        backdrop: meta.backdrop || '',
        rating: meta.rating || 0, year: meta.year || rep.year || null,
        genre: meta.genre || [], duration: meta.duration || '',
        quality, language: meta.originalLanguage || rep.language || '',
        formats: [...new Set(downloads.map(d => d.quality))].filter(Boolean),
        codecs:  [...new Set(downloads.map(d => d.codec))].filter(c => c && c !== 'Other'),
        languages: [...new Set(downloads.map(d => d.language))].filter(Boolean),
        downloads,
      });
      results.push({ title: meta.title, action: 'created', id: newMovie._id });
    }
  }

  res.json({ message: `Processed ${results.length} title groups`, results });
});


// ── POST /api/import/normalize-links-batch ──────────────────────────────────
// Safely migrate existing GDFlix/HubCloud links in small resumable batches.
router.post('/normalize-links-batch', auth, async (req, res) => {
  try {
    const batchSize = Math.min(50, Math.max(1, parseInt(req.body?.batchSize, 10) || 15));
    const lastId = req.body?.lastId || null;
    const filter = { downloads: { $exists: true, $ne: [] } };
    const total = await Movie.countDocuments(filter);
    const pageFilter = lastId
      ? { ...filter, _id: { $gt: lastId } }
      : filter;
    const movies = await Movie.find(pageFilter)
      .select('_id downloads')
      .sort({ _id: 1 })
      .limit(batchSize)
      .lean();

    let changedMovies = 0;
    let changedLinks = 0;
    for (const movie of movies) {
      let movieChanged = false;
      for (const download of (movie.downloads || [])) {
        for (const link of (download.links || [])) {
          const oldUrl = String(link.url || '');
          const newUrl = normalizeGdflixUrl(oldUrl);
          let newHost = link.host || 'Download';
          if (/^https?:\/\/(?:[^/]+\.)?gdflix\.dev(?:[/:?#]|$)/i.test(newUrl)) newHost = 'GDFlix';
          else if (/^https?:\/\/(?:[^/]+\.)?hubcloud\.one(?:[/:?#]|$)/i.test(newUrl)) newHost = 'HubCloud';
          if (newUrl !== oldUrl || newHost !== (link.host || 'Download')) {
            link.url = newUrl;
            link.host = newHost;
            if (newHost === 'GDFlix' || newHost === 'HubCloud') link.isFast = true;
            changedLinks++;
            movieChanged = true;
          }
        }
      }
      if (movieChanged) {
        await Movie.updateOne(
          { _id: movie._id },
          { $set: { downloads: movie.downloads } }
        );
        changedMovies++;
      }
      // Yield between records so this migration stays gentle on the database.
      await sleep(35);
    }

    const nextCursor = movies.length ? String(movies[movies.length - 1]._id) : lastId;
    res.json({
      success: true,
      total,
      scanned: movies.length,
      changedMovies,
      changedLinks,
      nextCursor,
      done: movies.length < batchSize
    });
  } catch (err) {
    res.status(500).json({ message: 'Link normalization failed: ' + err.message });
  }
});

module.exports = router;
