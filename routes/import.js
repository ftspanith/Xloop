const router = require('express').Router();
const auth = require('../middleware/auth');
const axios = require('axios');
const Movie = require('../models/Movie');
const { normalizeDownloadUrl, isBareDomainUrl, isJunkDownloadUrl } = require('../utils/link-normalization');
const {
  stripEmojis,
  normalizeReleaseFilename,
  cleanTitleForApi,
  extractSeasonEpisode,
  parseMessageBlock,
  splitMultiTitleMessage,
  detectCodec,
  detectHDR,
  extractAudio,
  extractYear,
  isMetadataLine,
  detectHost: sharedDetectHost,
  normalizeQuality: sharedNormalizeQuality,
  normalizeGdflixUrl: sharedNormalizeGdflixUrl,
} = require('../utils/parser');
const { buildImportTitleCandidates, metadataResultsAgree } = require('../utils/import-title-metadata');
const { validatePosterUrl } = require('../utils/poster-validation');
const { scrapeCloudLinkMetadata } = require('../utils/cloud-link-metadata');
const { isGdflixPackUrl, expandGdflixPackLink } = require('../utils/gdflix-pack-import');
const { searchTMDB: _sharedSearchTMDB, searchOMDB: _sharedSearchOMDB, searchIMDBSuggestion: _sharedSearchIMDBSuggestion, stringSimilarity: sharedStringSimilarity, extractAlternateTitlesFromRaw: _sharedExtractAlternateTitles } = require('../utils/tmdbSearch');
const { findBestDatabaseMatch, scoreTitleSimilarity } = require('../utils/nearTitleMatch');
const { mergeDownloadVariants } = require('../utils/import-matching');
const { resolveMissingSizes } = require('../utils/link-size-scraper');
const { normalizePlaybackSources } = require('../utils/playbackSources');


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

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Quality normalizer — delegates to shared utils/parser.js (supports 8K/4K/1440p/1080p/720p/BD50)
function normalizeQuality(str) {
  return sharedNormalizeQuality(str);
}

// Canonicalize legacy GDFlix/HubCloud mirror TLDs and delegate rotated domains / TMBCloud
// to the shared utils/parser.js normalizer.
function normalizeGdflixUrl(value) {
  if (!value) return value;
  try {
    const parsed = new URL(String(value).trim());
    let host = parsed.hostname.toLowerCase();
    if (host.endsWith('.')) host = host.slice(0, -1);
    const filepressDomains = ['filepress.', 'fpgo.', 'filebee.'];
    if (filepressDomains.some(prefix => host.includes('.' + prefix) || host.startsWith(prefix))) {
      parsed.protocol = 'https:';
      parsed.hostname = 'rt.filepress.baby';
      parsed.port = '';
      return parsed.toString();
    }
    const gdflixDomains = ['gdflix.dev', 'gdflix.to', 'gdflix.one', 'gdflix.link', 'gdflix.net', 'gdflix.dad', 'gdflix.cfd', 'gdflix.io', 'gdflix.xyz', 'gdlink.dev'];
    const hubcloudDomains = ['hubcloud.foo', 'hubcloud.one', 'hubcloud.art', 'hubcloud.cx', 'hubcloud.lol', 'hubcloud.bz', 'hubcloud.club', 'hubcloud.in', 'hubcloud.to', 'hubcloud.work', 'hubcloud.zone', 'hubcloud.dev', 'hubcloud.me', 'hubcloud.best', 'hubcloud.ist', 'hubcloud.mov', 'drivehub.dev', 'drivehub.to', 'drivehub.in', 'drivehub.online'];
    const matches = domains => domains.some(domain => host === domain || host.endsWith('.' + domain));
    if (matches(gdflixDomains)) {
      parsed.protocol = 'https:';
      parsed.hostname = 'gdflix.dev';
      parsed.port = '';
      return parsed.toString();
    }
    if (matches(hubcloudDomains)) {
      parsed.protocol = 'https:';
      parsed.hostname = 'hubcloud.one';
      parsed.port = '';
      return parsed.toString();
    }
    return sharedNormalizeGdflixUrl(parsed.toString());
  } catch (_) {
    return value;
  }
}

function hasDownloadUrl(downloads, url) {
  const target = normalizeGdflixUrl(String(url || ''));
  return (downloads || []).some(d => (d.links || []).some(l => normalizeGdflixUrl(String(l.url || '')) === target));
}

// Host detector — delegates to canonical parser while preserving normalized hostnames
function detectHost(url) {
  const normalized = normalizeGdflixUrl(url);
  return sharedDetectHost(normalized);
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

  // A show's year is its premiere year. Later season years are checked by
  // the shared TMDB matcher against the actual season air_date.
  const comparisonYear = parsed.isSeries
    ? (parsed.messageYear || null)
    : (parsed.messageYear || parsed.year || null);
  if (comparisonYear && tmdbResult.year) {
    const yearDiff = Math.abs(comparisonYear - tmdbResult.year);
    if (yearDiff === 0) { score += 30; reasons.push('Year exact match'); }
    else if (yearDiff === 1) { score += 15; reasons.push('Year off by 1'); }
    else if (yearDiff <= 2) { score += 5; reasons.push('Year off by ' + yearDiff); }
    else { score -= 10; reasons.push('Year mismatch (' + yearDiff + ' years off)'); }
  } else {
    score += 10;
    reasons.push('No parent year to compare');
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

function detectIsAnime(meta, parsed) {
  if (parsed?.contentType === 'anime' || meta?.isAnime) return true;
  const genres = (meta?.genre || []).map(g => String(g || '').toLowerCase());
  const isAnim = genres.some(g => /animation|anime/i.test(g));
  const orig = String(meta?.originalLanguage || '').toLowerCase();
  const isEastAsian = /^(japanese|korean|chinese|mandarin|cantonese|ja|ko|zh)$/.test(orig);
  return isAnim && isEastAsian;
}

async function fetchTMDB(parsed, tmdbKey, titleOverride = '') {
  const isSeries = !!parsed.isSeries || parsed.contentType === 'series' || parsed.contentType === 'anime';
  const yearHints = [...new Set([
    parsed.messageYear, parsed.year, ...(parsed.yearCandidates || []),
    ...(parsed.downloads || []).map(file => file.fileYear || extractYear([file.filename])),
  ].map(Number).filter(value => Number.isInteger(value) && value >= 1900 && value <= 2099))];
  const seasonYearHints = (parsed.downloads || [])
    .filter(file => !parsed.season || Number(file.season) === Number(parsed.season))
    .map(file => file.fileYear || extractYear([file.filename]))
    .filter(Boolean);
  const titleYearHint = isSeries ? (parsed.messageYear || null) : (parsed.messageYear || parsed.year || null);
  const searchTitle = titleOverride || parsed.rawTitle || parsed.title || '';
  const altTitles = [...new Set([
    ..._sharedExtractAlternateTitles(searchTitle),
    ..._sharedExtractAlternateTitles(parsed.rawTitle || parsed.title || ''),
    ...(parsed.downloads || []).flatMap(file => _sharedExtractAlternateTitles(file && file.filename || '')),
  ])];
  const result = await _sharedSearchTMDB(
    searchTitle,
    titleYearHint,
    isSeries,
    parsed.season || null,
    null,
    parsed.imdbId || null,
    parsed.tmdbIdHint || null,
    { tmdbKey, yearHints, seasonYearHints, messageYear: parsed.messageYear || null, alternateTitles: altTitles }
  );
  if (!result) return null;
  return {
    ...result,
    confidenceReasons: [`Matched via algorithm ${result._algo || 'A1'} (${result.confidence}pts)`],
    isAnime: detectIsAnime(result, parsed),
  };
}

// ═══════════════════════════════════════════════════════════════
//  OMDB/IMDB API  (cross-validation & fallback)
// ═══════════════════════════════════════════════════════════════

async function fetchOMDB(parsed, omdbKey, titleOverride = '') {
  const isSeries = !!parsed.isSeries || parsed.contentType === 'series' || parsed.contentType === 'anime';
  const titleYearHint = isSeries ? (parsed.messageYear || null) : (parsed.messageYear || parsed.year || null);
  const yearHints = [...new Set([
    parsed.messageYear, parsed.year, ...(parsed.yearCandidates || []),
    ...(parsed.downloads || []).map(file => file.fileYear || extractYear([file.filename])),
  ].filter(Boolean).map(Number))];
  // Use only the shared validator. A yearless direct OMDb retry can reintroduce
  // the unrelated same-name film rejected by the TMDB confidence gate.
  return _sharedSearchOMDB(
    titleOverride || parsed.rawTitle || parsed.title, titleYearHint, isSeries, omdbKey, { yearHints }
  );
}

// ═══════════════════════════════════════════════════════════════
//  IMDB SUGGESTION API (Fallback when TMDB/OMDB fail to find a poster)
// ═══════════════════════════════════════════════════════════════
async function fetchIMDB(parsed, titleOverride = '') {
  const isSeries = !!parsed.isSeries || parsed.contentType === 'series' || parsed.contentType === 'anime';
  const title = titleOverride || parsed.title || parsed.rawTitle || '';
  const year = parsed.messageYear || parsed.year || null;
  const alternateTitles = [...new Set([
    ..._sharedExtractAlternateTitles(parsed.rawTitle || title, parsed.title || ''),
    ...(parsed.downloads || []).flatMap(file =>
      _sharedExtractAlternateTitles(file && file.filename || '', parsed.title || '')
    ),
  ])];

  // Only use a poster after title/year verification, including media type. The same shared
  // fallback is used by auto-import and the manual importer.
  return _sharedSearchIMDBSuggestion(title, year, isSeries, { alternateTitles });
}

// ═══════════════════════════════════════════════════════════════
//  MASTER META FETCHER — TMDB + OMDB + IMDB cross-validation
// ═══════════════════════════════════════════════════════════════

async function fetchMeta(parsed, tmdbKey, omdbKey) {
  const titleCandidates = parsed.packTitle
    ? [cleanTitleForApi(parsed.packTitle, parsed.messageYear || parsed.year || null)].filter(Boolean)
    : buildImportTitleCandidates(parsed);
  const fallbackTitle = String(parsed.title || parsed.rawTitle || '').trim();
  if (!titleCandidates.length && fallbackTitle) titleCandidates.push(fallbackTitle);

  const isSeries = !!parsed.isSeries || parsed.contentType === 'series' || parsed.contentType === 'anime';
  let tmdb = null;
  let omdb = null;

  // Match the standalone pipeline: try the cleaned message title first, then
  // filename-derived candidates. A single noisy heading must not block a valid
  // release filename from finding the correct TMDB identity.
  if (tmdbKey) {
    for (const candidate of titleCandidates.slice(0, 4)) {
      tmdb = await fetchTMDB(parsed, tmdbKey, candidate);
      if (tmdb) break;
    }
  }

  // OMDb is a secondary metadata source. Only merge it into TMDB when both
  // providers identify the same work (IMDb ID, title, type and year checks).
  if (omdbKey) {
    for (const candidate of titleCandidates.slice(0, 2)) {
      const result = await fetchOMDB(parsed, omdbKey, candidate);
      if (!result) continue;
      if (!tmdb || metadataResultsAgree(tmdb, result, { isSeries })) {
        omdb = result;
        break;
      }
    }
  }

  const omdbAgrees = !!(tmdb && omdb && metadataResultsAgree(tmdb, omdb, { isSeries }));
  if (tmdb && omdbAgrees) {
    // Keep TMDB's premiere year authoritative; OMDb may return a series run range.
    if (!tmdb.rating && omdb.rating) tmdb.rating = omdb.rating;
    if (!tmdb.description && omdb.description) tmdb.description = omdb.description;
    if (!tmdb.duration && omdb.duration) tmdb.duration = omdb.duration;
    if (!tmdb.genre?.length && omdb.genre?.length) tmdb.genre = omdb.genre;
    if (!tmdb.imdbId && omdb.imdbId) tmdb.imdbId = omdb.imdbId;
  }

  let finalMeta = tmdb
    ? { ...tmdb }
    : (omdb ? { ...omdb, tmdbId: '' } : null);

  // Never persist a broken, non-image, or unrelated-host poster. TMDB is
  // trusted by CDN identity; IMDb/OMDb posters are checked with a bounded HEAD.
  if (finalMeta?.poster) {
    finalMeta.poster = await validatePosterUrl(finalMeta.poster) || '';
  }

  const posterSources = {
    tmdb: '',
    omdb: '',
    imdb: '',
  };
  if (finalMeta?.poster && tmdb?.poster) posterSources.tmdb = finalMeta.poster;

  let verifiedOmdbPoster = '';
  if (omdb?.poster && (!tmdb || omdbAgrees)) {
    verifiedOmdbPoster = await validatePosterUrl(omdb.poster) || '';
  }
  if (verifiedOmdbPoster && finalMeta) {
    posterSources.omdb = verifiedOmdbPoster;
    if (!finalMeta.poster) finalMeta.poster = verifiedOmdbPoster;
    else if (verifiedOmdbPoster !== finalMeta.poster && !finalMeta.posterFallback) {
      finalMeta.posterFallback = verifiedOmdbPoster;
    }
  }

  // Final fallback: IMDb results are independently checked for title, year and
  // media type by the shared search engine, then URL-validated before storage.
  if (!finalMeta?.poster) {
    for (const candidate of titleCandidates.slice(0, 3)) {
      const imdbFallback = await fetchIMDB(parsed, candidate);
      const verifiedPoster = await validatePosterUrl(imdbFallback?.poster);
      if (!imdbFallback || !verifiedPoster) continue;

      if (!finalMeta) finalMeta = { ...imdbFallback, tmdbId: '' };
      finalMeta.poster = verifiedPoster;
      posterSources.imdb = verifiedPoster;
      if (!finalMeta.imdbId && imdbFallback.imdbId) finalMeta.imdbId = imdbFallback.imdbId;
      finalMeta.confidenceReasons = [
        ...(finalMeta.confidenceReasons || []),
        'Title/year/type-verified IMDb poster fallback',
      ];
      break;
    }
  }

  if (finalMeta) finalMeta.posterSources = posterSources;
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

  // Expand GDFlix pack URLs before the normal per-message parser so Quick Paste,
  // Telegram auto-import and bulk importer all ingest each episode, not the pack URL.
  const packStats = { packs: 0, found: 0, expanded: 0, skipped: 0, errors: [] };
  const expandedMessages = [];
  for (const msgObj of messages) {
    if (!msgObj?.text) continue;
    const normText = msgObj.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!normText) continue;

    for (const block of splitMultiTitleMessage(normText)) {
      const parsedBlock = parseMessageBlock(block);
      const packContext = parsedBlock || {};
      const parsedPackLinks = (parsedBlock?.downloads || [])
        .flatMap(download => download.links || [])
        .filter(link => isGdflixPackUrl(link.url));
      // parseMessageBlock intentionally filters non-file provider routes. Pack
      // folders are control URLs, so detect them directly from message text too.
      const rawPackLinks = String(block)
        .split(String.fromCharCode(10))
        .flatMap(line => line.split(' '))
        .map(value => value.trim().replace(/[),.;]+$/, ''))
        .filter(value => value.startsWith('https://') || value.startsWith('http://'))
        .map(url => ({ url }))
        .filter(link => isGdflixPackUrl(link.url));
      const packLinks = [...new Map([...parsedPackLinks, ...rawPackLinks]
        .map(link => [normalizeGdflixUrl(link.url), { ...link, url: normalizeGdflixUrl(link.url) }])).values()];
      if (!packLinks.length) {
        expandedMessages.push({ ...msgObj, text: block.trim() });
        continue;
      }

      // Keep any ordinary file links in a mixed message, but never pass a pack
      // folder URL to the one-file parser or persist it as a download.
      const regularBlock = packLinks.reduce((value, link) => value.split(link.url).join(' '), block).trim();
      if (regularBlock) {
        const regularParsed = parseMessageBlock(regularBlock);
        const hasRegularFiles = (regularParsed?.downloads || []).some(download =>
          (download.links || []).some(link => !isGdflixPackUrl(link.url))
        );
        if (hasRegularFiles) expandedMessages.push({ ...msgObj, text: regularBlock });
      }

      for (const packLink of packLinks) {
        packStats.packs++;
        const packContentType = String(packContext.contentType || packContext.type || '').toLowerCase() === 'anime'
          ? 'anime' : 'series';
        const expanded = await expandGdflixPackLink({
          url: packLink.url,
          title: packContext.title || '',
          rawTitle: packContext.rawTitle || packContext.title || '',
          year: packContext.year || null,
          messageYear: packContext.messageYear || null,
          season: packContext.season || null,
          quality: packContext.quality || 'HD',
          language: packContext.language || '',
          type: packContentType,
          contentType: packContentType,
          isSeries: true,
          isSeasonPack: true,
        });
        packStats.found += Number(expanded.found || 0);
        packStats.expanded += expanded.links.length;
        packStats.skipped += Number(expanded.skipped || 0);
        if (expanded.error) {
          packStats.errors.push({ url: packLink.url, message: expanded.error });
          continue;
        }

        for (const entry of expanded.links) {
          const entryText = String(entry.filename || expanded.title || packContext.title || 'Episode')
            + (entry.size ? ' [' + entry.size + ']' : '')
            + '\n' + entry.url;
          expandedMessages.push({
            ...msgObj,
            text: entryText,
            _gdflixPackEntry: {
              title: entry.title || expanded.title || packContext.title,
              rawTitle: packContext.rawTitle || expanded.rawTitle || expanded.title,
              packTitle: entry.title || expanded.title || packContext.title,
              contentType: entry.contentType || entry.type || expanded.contentType || packContentType,
              year: entry.year || expanded.year || packContext.year || null,
              messageYear: entry.messageYear || expanded.year || packContext.messageYear || null,
              season: entry.season ?? expanded.season ?? packContext.season ?? null,
              episode: entry.episode,
              isSeasonPack: true,
              seasonStart: entry.seasonStart || expanded.season || null,
              seasonEnd: entry.seasonEnd || expanded.season || null,
            },
          });
        }
      }
    }
  }


  let successCount = 0, updatedCount = 0, skippedCount = 0, lowConfidence = 0, duplicateCount = 0;
  const errors = [];
  const matchedCards = [];

  // fetchMeta with 12s timeout — if TMDB hangs, fall back to empty meta
  async function fetchMetaSafe(parsed) {
    let timer;
    try {
      return await Promise.race([fetchMeta(parsed, tmdbKey, omdbKey), new Promise(resolve => { timer = setTimeout(() => resolve({}), 12000); })]);
    } catch (_) { return {}; }
    finally { clearTimeout(timer); }
  }

  // Phase 1: Parse + fetch meta in parallel
  const parseMessages = expandedMessages.flatMap(msgObj =>
    splitMultiTitleMessage(msgObj.text).map(text => ({ ...msgObj, text }))
  );
  const processedItems = await Promise.all(parseMessages.map(async (msgObj) => {
    if (!msgObj?.text) return { skip: true, reason: 'empty' };
    const parsed = parseMessageBlock(msgObj.text);
    if (!parsed || !parsed.title?.trim()) return { skip: true, reason: 'no_title' };
    const packEntry = msgObj._gdflixPackEntry;
    if (packEntry) {
      parsed.title = packEntry.title || packEntry.packTitle || parsed.title;
      parsed.rawTitle = packEntry.rawTitle || parsed.title;
      parsed.packTitle = packEntry.packTitle || parsed.title;
      parsed.year = packEntry.year || parsed.year || null;
      parsed.messageYear = packEntry.messageYear || parsed.messageYear || parsed.year || null;
      parsed.isSeries = true;
      parsed.contentType = packEntry.contentType || 'series';
      parsed.type = parsed.contentType;
      parsed.isAnime = parsed.contentType === 'anime';
      parsed.isSeasonPack = true;
      parsed.season = packEntry.season ?? null;
      parsed.seasonStart = packEntry.seasonStart ?? parsed.season;
      parsed.seasonEnd = packEntry.seasonEnd ?? parsed.season;
      parsed.downloads = (parsed.downloads || []).map(download => ({
        ...download,
        season: packEntry.season ?? download.season ?? null,
        episode: packEntry.episode ?? download.episode ?? null,
        isSeasonPack: true,
        seasonStart: packEntry.seasonStart ?? packEntry.season ?? null,
        seasonEnd: packEntry.seasonEnd ?? packEntry.season ?? null,
      }));
    }
    const meta = await fetchMetaSafe(parsed);
    return { msgObj, parsed, meta };
  }));

  // Phase 2: Sequential DB ops
  let lastAddedTitle = '';
  // Multiple parsed blocks can originate from one Telegram message ID.
  // Count a repeated source message once, not once per file variant.
  const countedDuplicateMessageIds = new Set();
  const batchDocs = [];
  const targetMovieId = String(req.body?.targetMovieId || '').trim();
  const validProcessedCount = processedItems.filter(i => !i.skip).length;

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

    // ── Smart Deduplication (TMDB ID, IMDb ID, URL/FileID, Exact + Near Title) ──
    const expectedTypes = finalType === 'anime' || finalType === 'series'
      ? { $in: ['series', 'anime'] } : 'movie';
    const incomingUrls = (downloads || [])
      .flatMap(d => (d.links || []).map(l => normalizeGdflixUrl(l.url) || l.url))
      .filter(Boolean);

    let existing = null;
    let matchReason = null;

    if (targetMovieId && typeof Movie.findById === 'function') {
      const targetDoc = await Movie.findById(targetMovieId);
      if (targetDoc) {
        const sameTypeBucket = (targetDoc.type === 'movie') === (finalType === 'movie');
        const targetSim = scoreTitleSimilarity(finalTitle, targetDoc.title, {
          year: parsed.messageYear || year,
          candidateYear: targetDoc.year,
          isSeries: finalType !== 'movie',
        });
        if (validProcessedCount === 1 || (sameTypeBucket && !targetSim.sequelConflict && !targetSim.yearConflict && targetSim.score >= 0.6)) {
          existing = targetDoc;
          matchReason = 'targetId';
        }
      }
    }

    if (!existing) {
      const dbMatch = await findBestDatabaseMatch(Movie, {
        title: finalTitle,
        altTitle: title,
        rawTitle: parsed.rawTitle,
        year,
        messageYear: parsed.messageYear,
        type: finalType,
        expectedTypes,
        tmdbId: tmdbId || '',
        imdbId: meta.imdbId || parsed.imdbId || '',
        urls: incomingUrls,
        confidence: meta.confidence || 0,
      });
      existing = dbMatch.best;
      matchReason = dbMatch.matchReason;
    }

    // Also dedup against docs newly created inside this exact /bulk request
    if (!existing && batchDocs.length) {
      const sameTypeDocs = batchDocs.filter(d =>
        finalType === 'movie' ? d.type === 'movie' : (d.type === 'series' || d.type === 'anime')
      );
      existing = sameTypeDocs.find(d => {
        if (tmdbId && d.tmdbId && String(d.tmdbId) === String(tmdbId)) return true;
        if (incomingUrls.some(u => hasDownloadUrl(d.downloads, u))) return true;
        const sim = scoreTitleSimilarity(finalTitle, d.title, {
          year: parsed.messageYear || year,
          candidateYear: d.year,
          isSeries: finalType !== 'movie',
        });
        return !sim.sequelConflict && !sim.yearConflict && sim.score >= 0.84;
      }) || null;
      if (existing) matchReason = 'batchNearTitle';
    }

    const { shouldSplitMetadataIdentity, buildTrustedMetadataUpdate } = require('../pipeline_full');
    if (existing && matchReason !== 'urlMatch' && matchReason !== 'targetId' &&
        typeof shouldSplitMetadataIdentity === 'function' &&
        shouldSplitMetadataIdentity(existing, meta, parsed.messageYear || year)) {
      existing = null;
      matchReason = null;
    }

    if (existing) {
      // A Telegram message may contain several file variants and mirrors.
      let updated = false;
      let addedLinksThisItem = 0;
      for (const newDl of downloads) {
        newDl.links = (newDl.links || []).map(link => {
          const nUrl = normalizeGdflixUrl(link.url);
          return { ...link, url: nUrl, host: detectHost(nUrl), isFast: /gdflix|hubcloud|gdlink|tmbcloud|filepress|filebee|drivenext|appdrive/i.test(nUrl) };
        });

        // Filter to only mirror URLs NOT yet present anywhere in existing.downloads
        const freshLinks = newDl.links.filter(link => link.url && !hasDownloadUrl(existing.downloads, link.url));
        if (!freshLinks.length) continue;

        const dlToMerge = { ...newDl, links: freshLinks };

        // Group with existing slot ONLY when exact filename matches, or strict technical signature matches
        const existingDl = existing.downloads.find(d => {
          const oldName = String(d.filename || '').trim().toLowerCase();
          const newName = String(newDl.filename || '').trim().toLowerCase();
          if (oldName && newName) return oldName === newName;
          if (!!d.isRepack !== !!newDl.isRepack) return false;
          return (
            d.quality === newDl.quality &&
            String(d.size || '') === String(newDl.size || '') &&
            String(d.codec || '') === String(newDl.codec || '') &&
            String(d.hdr || '') === String(newDl.hdr || '') &&
            String(d.audio || '') === String(newDl.audio || '') &&
            String(d.language || '') === String(newDl.language || '') &&
            (d.season ?? null) === (newDl.season ?? null) &&
            (d.episode ?? null) === (newDl.episode ?? null)
          );
        });

        if (existingDl) {
          for (const link of dlToMerge.links) {
            if (!hasDownloadUrl([{ links: existingDl.links }], link.url)) {
              existingDl.links.push(link);
              updated = true;
              addedLinksThisItem++;
            }
          }
        } else {
          existing.downloads.push(dlToMerge);
          updated = true;
          addedLinksThisItem += dlToMerge.links.length;
        }
      }
      if (msgObj.id && !existing.telegramMessageIds?.includes(msgObj.id)) {
        if (!existing.telegramMessageIds) existing.telegramMessageIds = [];
        existing.telegramMessageIds.push(msgObj.id);
        updated = true;
      }
      if (meta.tmdbId && Number(meta.confidence || 0) >= 65) {
        if (!existing.tmdbId) existing.tmdbId = String(meta.tmdbId);
        if (typeof buildTrustedMetadataUpdate === 'function') {
          const trustedFields = buildTrustedMetadataUpdate(existing, meta, parsed.season || downloads.find(file => file.season)?.season || null);
          for (const field of Object.keys(trustedFields)) {
            if (typeof existing.set === 'function') existing.set(field, trustedFields[field]);
            else existing[field] = trustedFields[field];
          }
          if (Object.keys(trustedFields).length) updated = true;
        }
      }
      if (updated) {
        for (const file of downloads) {
          if (file.season && file.fileYear && !existing.seasonYears?.[`s${file.season}`]) {
            if (typeof existing.set === 'function') existing.set(`seasonYears.s${file.season}`, Number(file.fileYear));
          }
        }
        const importedSeason = parsed.season || downloads.find(file => file.season)?.season;
        if (importedSeason && meta.seasonYear && typeof existing.set === 'function') {
          existing.set(`seasonYears.s${importedSeason}`, Number(meta.seasonYear));
        }
        if (meta.tmdbId && meta.releaseDate && String(existing.tmdbId || '') === String(meta.tmdbId) && meta.year) {
          existing.year = meta.year;
          existing.releaseDate = meta.releaseDate;
        }
        const { recomputeAggregates } = require('../pipeline_full');
        if (typeof recomputeAggregates === 'function') recomputeAggregates(existing);
        await existing.save();
        updatedCount++;
        lastAddedTitle = existing.title || finalTitle;
        matchedCards.push({
          _id: existing._id ? String(existing._id) : '',
          title: existing.title || finalTitle,
          year: existing.year || null,
          type: existing.type || finalType,
          action: 'updated',
          matchReason: matchReason || 'matched',
          addedLinks: addedLinksThisItem,
        });
      } else {
        const duplicateMessageId = msgObj.id != null ? String(msgObj.id) : null;
        if (!duplicateMessageId || !countedDuplicateMessageIds.has(duplicateMessageId)) {
          duplicateCount++;
        }
        if (duplicateMessageId) countedDuplicateMessageIds.add(duplicateMessageId);
        skippedCount++;
        matchedCards.push({
          _id: existing._id ? String(existing._id) : '',
          title: existing.title || finalTitle,
          year: existing.year || null,
          type: existing.type || finalType,
          action: 'duplicate',
          matchReason: matchReason || 'matched',
          addedLinks: 0,
        });
      }
      continue;
    }

    // ── Resolve final language ────────────────────────────
    const finalLanguage = language || '';

    const movieData = {
      title:              finalTitle,
      tmdbId:             meta.tmdbId   || '',
      imdbId:             meta.imdbId   || '',
      type:               finalType,
      totalSeasons:       meta.totalSeasons || 0,
      originalLanguage:    meta.originalLanguage || '',
      description:        meta.description  || '',
      poster:             meta.poster        || '',
      posterFallback:     meta.posterFallback || '',
      backdrop:           meta.backdrop      || '',
      rating:             meta.rating        || 0,
      year:               meta.year || parsed.messageYear || (isSeries ? null : (year || null)),
      releaseDate:        meta.releaseDate || '',
      seasonYears:        Object.fromEntries(downloads.filter(file => file.season && file.fileYear)
        .map(file => [`s${file.season}`, Number(file.fileYear)])),
      genre:              meta.genre   || [],
      duration:           meta.duration || '',
      quality:            quality || 'HD',
      language:           finalLanguage,
      languages:           [...new Set(downloads.flatMap(download => String(download.language || '').split(',').map(value => value.trim()).filter(Boolean)))],
      downloads,
      telegramMessageIds: msgObj.id ? [msgObj.id] : [],
      _importMeta: {
        confidence:        meta.confidence || 0,
        confidenceReasons: meta.confidenceReasons || [],
        contentType:       parsed.contentType,
      }
    };

    try {
      const { recomputeAggregates } = require('../pipeline_full');
      if (typeof recomputeAggregates === 'function') recomputeAggregates(movieData);
      const created = await Movie.create(movieData);
      if (created) batchDocs.push(created);
      successCount++;
      lastAddedTitle = finalTitle;
      matchedCards.push({
        _id: created?._id ? String(created._id) : '',
        title: finalTitle,
        year: movieData.year || null,
        type: finalType,
        action: 'created',
        matchReason: 'new',
        addedLinks: downloads.reduce((s, d) => s + (d.links?.length || 0), 0),
      });
    } catch (dbErr) {
      errors.push(`DB Error for "${title}": ${dbErr.message}`);
    }
  }

  res.json({
    message: `Added ${successCount} new | Updated ${updatedCount} existing | Skipped ${skippedCount} (${lowConfidence} low confidence)`,
    successCount, updatedCount, skippedCount, lowConfidence, duplicateCount,
    addedTitle: lastAddedTitle,
    matchedCards,
    detectedFiles: processedItems.filter(item => !item.skip && item.parsed).flatMap(item =>
      (item.parsed.downloads || []).map(file => ({
        title: item.meta?.title || item.parsed.title,
        filename: normalizeReleaseFilename(file.filename || ''),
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
    errors: [...packStats.errors.slice(0, 20).map(item => 'GDFlix pack ' + item.url + ': ' + item.message), ...errors].slice(0, 20),
    packStats,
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

    const blocks = splitMultiTitleMessage(message);
    const parsedItems = (blocks.length ? blocks : [message])
      .map(block => parseMessageBlock(block))
      .filter(Boolean);
    if (!parsedItems.length) return res.status(400).json({ error: 'Could not parse message' });
    res.json({
      ...parsedItems[0],
      isMultiTitle: parsedItems.length > 1,
      items: parsedItems,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── POST /api/import/cloud-preview ────────────────────────────────────────
// Scrape a supported cloud/provider page for its actual media filename. The
// caller then passes importText into /bulk, preserving the hardened metadata
// matching, deduplication and catalogue-save pipeline.
router.post('/cloud-preview', auth, async (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!rawUrl || rawUrl.length > 2048) {
    return res.status(400).json({ message: 'A valid cloud link is required.' });
  }

  try {
    if (isGdflixPackUrl(rawUrl)) {
      const expanded = await expandGdflixPackLink({ url: rawUrl, type: 'series', contentType: 'series', isSeries: true, isSeasonPack: true });
      if (!expanded.links.length) {
        return res.status(422).json({
          code: 'GDFLIX_PACK_EMPTY',
          message: expanded.error || 'No individual episode links were found in this GDFlix pack. Nothing was imported.',
          packStats: { found: expanded.found || 0, expanded: 0, skipped: expanded.skipped || 0 },
        });
      }
      const entries = expanded.links.map(entry => ({
        url: entry.url,
        filename: entry.filename,
        title: entry.title || expanded.title || 'Unstoppable',
        year: entry.year || expanded.year || null,
        quality: entry.quality || 'HD',
        size: entry.size || '',
        codec: entry.codec || '',
        hdr: entry.hdr || '',
        audio: entry.audio || '',
        language: entry.language || '',
        source: entry.source || '',
        host: entry.host || 'GDFlix',
        season: entry.season ?? expanded.season ?? null,
        episode: entry.episode ?? null,
        isSeasonPack: true,
        seasonStart: entry.seasonStart || expanded.season || null,
        seasonEnd: entry.seasonEnd || expanded.season || null,
      })).sort((a, b) => (a.episode ?? 9999) - (b.episode ?? 9999));
      const importText = entries.map(entry =>
        entry.filename + (entry.size ? ' [' + entry.size + ']' : '') + '\n' + entry.url
      ).join('\n\n');
      const first = entries[0];
      return res.json({
        isPack: true,
        isSeries: true,
        type: 'series',
        title: expanded.title || first.title,
        rawTitle: expanded.rawTitle || expanded.title || first.title,
        year: expanded.year || first.year || null,
        season: expanded.season || first.season || null,
        episodeCount: entries.length,
        found: expanded.found,
        skipped: expanded.skipped,
        filename: first.filename,
        quality: first.quality,
        size: '',
        codec: first.codec,
        hdr: first.hdr,
        audio: first.audio,
        language: first.language,
        host: 'GDFlix',
        source: 'gdflix-pack-page',
        entries,
        importText,
      });
    }

    const scraped = await scrapeCloudLinkMetadata(rawUrl);
    const fileLine = scraped.size
      ? scraped.filename + ' [' + scraped.size + ']'
      : scraped.filename;
    const importText = fileLine + '\n' + scraped.url;
    const parsed = parseMessageBlock(importText);
    if (!parsed || !parsed.title || !Array.isArray(parsed.downloads) || !parsed.downloads.length) {
      return res.status(422).json({
        message: 'The filename was scraped, but XLOOP could not pair it with this provider URL. Nothing was imported.',
      });
    }

    return res.json({
      filename: scraped.filename,
      title: parsed.title || scraped.title,
      year: parsed.messageYear || parsed.year || scraped.year || null,
      quality: parsed.quality || scraped.quality || 'HD',
      size: scraped.size || parsed.downloads[0]?.size || '',
      codec: parsed.downloads[0]?.codec || scraped.codec || 'Other',
      hdr: parsed.downloads[0]?.hdr || scraped.hdr || '',
      audio: parsed.downloads[0]?.audio || scraped.audio || '',
      language: parsed.downloads[0]?.language || (scraped.languages || []).join(', '),
      season: parsed.season ?? scraped.season ?? null,
      episode: parsed.episode ?? scraped.episode ?? null,
      host: scraped.host,
      source: scraped.source,
      importText,
    });
  } catch (error) {
    const code = error && error.code ? error.code : '';
    const status = code === 'UNSUPPORTED_CLOUD_LINK' ? 400
      : code === 'FILENAME_NOT_FOUND' || code === 'TITLE_NOT_IDENTIFIED' ? 422
      : 502;
    return res.status(status).json({
      code: code || 'CLOUD_SCRAPE_FAILED',
      message: error && error.message ? error.message : 'Could not scrape this cloud link.',
    });
  }
});

// ── POST /api/import/fetch-meta ──────────────────────────────
// Used by Add Content (with optional autoDetect), bulk import, and Fix Posters.
// Returns full metadata including poster, backdrop, isAnime, and detectedType.
router.post('/fetch-meta', auth, async (req, res) => {
  const { title, rawTitle, packTitle, year, messageYear, yearCandidates = [], isSeries, autoDetect, season, filename, fileYear } = req.body;
  const explicitSeries = Boolean(isSeries || season != null);
  const { tmdbKey, omdbKey } = resolveKeys(req);
  if (!title) return res.status(400).json({ message: 'Title required' });

  const makeParsed = (seriesFlag) => ({
    title,
    rawTitle: packTitle || rawTitle || title,
    packTitle: packTitle || null,
    year: year ? parseInt(year, 10) : null,
    messageYear: messageYear ? parseInt(messageYear, 10) : (seriesFlag && year ? parseInt(year, 10) : null),
    yearCandidates: [...new Set([...(yearCandidates || []), year, fileYear]
      .map(Number).filter(value => Number.isInteger(value) && value >= 1900 && value <= 2099))],
    isSeries: !!seriesFlag,
    contentType: seriesFlag ? 'series' : 'movie',
    season: season || null,
    downloads: filename ? [{ filename, fileYear: Number(fileYear || extractYear([filename])) || null, season: season || null }] : [],
  });

  let parsed = makeParsed(Boolean(isSeries));
  let meta = {};

  if (autoDetect) {
    // Keep movie and TV searches independent, but run each through the same
    // title-candidate, provider-identity and poster-validation pipeline.
    const movieParsed = makeParsed(false);
    const tvParsed = makeParsed(true);
    const [movieMeta, tvMeta] = await Promise.all([
      fetchMeta(movieParsed, tmdbKey, omdbKey),
      fetchMeta(tvParsed, tmdbKey, omdbKey),
    ]);
    const hasIdentity = value => !!(value && (value.tmdbId || value.imdbId || value.poster));
    const movieScore = hasIdentity(movieMeta) ? (Number(movieMeta.confidence) || 50) : 0;
    const tvScore = hasIdentity(tvMeta)
      ? (Number(tvMeta.confidence) || 50) + (season != null ? 15 : 0)
      : 0;
    const pickTv = explicitSeries || (!hasIdentity(movieMeta) && hasIdentity(tvMeta)) ||
      (hasIdentity(movieMeta) && hasIdentity(tvMeta) && tvScore > movieScore);
    parsed = pickTv ? tvParsed : movieParsed;
    meta = pickTv ? tvMeta : movieMeta;
  } else {
    meta = await fetchMeta(parsed, tmdbKey, omdbKey);
  }

  if (!meta || (!meta.title && !meta.poster && !meta.tmdbId && !meta.imdbId)) {
    return res.status(404).json({ message: `No results found for "${title}" on TMDB, OMDB, or IMDB` });
  }

  const baseType = meta.type || (parsed.isSeries ? 'series' : 'movie');
  const mergedGenres = meta.genre || [];
  const isAnime = detectIsAnime({ genre: mergedGenres, originalLanguage: meta.originalLanguage || '', isAnime: meta.isAnime }, parsed);
  const detectedType = isAnime ? 'anime' : (baseType === 'series' ? 'series' : 'movie');

  const result = {
    title:            (meta.title || title),
    year:             (meta.year || parsed.messageYear || (parsed.isSeries ? null : year) || null),
    releaseDate:      (meta.releaseDate || ''),
    seasonYear:       (meta.seasonYear || null),
    totalSeasons:     (meta.totalSeasons || 0),
    originalLanguage: (meta.originalLanguage || ''),
    poster:           (meta.poster || ''),
    seasonPoster:     (meta.seasonPoster || ''),
    posterFallback:   (meta.posterFallback || ''),
    backdrop:         (meta.backdrop || ''),
    rating:           (meta.rating || 0),
    description:      (meta.description || ''),
    genre:            mergedGenres,
    duration:         (meta.duration || ''),
    tmdbId:           (meta.tmdbId || ''),
    imdbId:           (meta.imdbId || ''),
    type:             baseType,
    isAnime,
    detectedType,
    confidence:       (meta.confidence || 0),
    posterSources:    meta.posterSources || { tmdb: '', omdb: '', imdb: '' },
    backdropSources:  { tmdb: meta.backdrop || '' },
  };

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
  try {
    const {
      title, year, messageYear, type, contentType, isSeries, season, episode,
      isSeasonPack, seasonStart, seasonEnd,
      tmdbId: requestedTmdbId, imdbId: requestedImdbId,
      duration, genre, rating, poster, backdrop, streamEmbed,
      isFeatured, isTrending, links, overwrite,
    } = req.body || {};
    const { tmdbKey, omdbKey } = resolveKeys(req);
    if (!title) return res.status(400).json({ message: 'Title required' });
    if (!Array.isArray(links) || !links.length) {
      return res.status(400).json({ message: 'At least one link required' });
    }

    const rawRequestedType = String(contentType || type || (isSeries ? 'series' : 'movie')).toLowerCase();
    const requestedType = ['tv', 'tvshow'].includes(rawRequestedType) ? 'series' : rawRequestedType;
    const isTv = ['series', 'anime'].includes(requestedType);
    const finalInputType = ['movie', 'series', 'anime'].includes(requestedType)
      ? requestedType : 'movie';
    const {
      extractYear: getYear, extractSeasonEpisode,
      detectCodec, detectHDR, extractAudio, extractSize, sanitizeExtractedSize, detectAllLanguages,
    } = require('../utils/parser');

    const parsedDownloads = links.map(link => {
      const filename = normalizeReleaseFilename(String(link.filename || '').trim());
      const se = filename ? extractSeasonEpisode(filename) : {};
      return {
        filename,
        fileYear: Number(link.fileYear || getYear([filename])) || null,
        season: link.season ?? se?.season ?? season ?? null,
        episode: link.episode ?? se?.episode ?? episode ?? null,
      };
    });
    const parsed = {
      title,
      rawTitle: title,
      year: year ? parseInt(year, 10) : null,
      messageYear: messageYear ? parseInt(messageYear, 10) : (isTv ? (year ? parseInt(year, 10) : null) : null),
      yearCandidates: [...new Set([year, messageYear, ...parsedDownloads.map(file => file.fileYear)]
        .map(Number).filter(value => Number.isInteger(value) && value >= 1900 && value <= 2099))],
      isSeries: isTv,
      contentType: finalInputType,
      season: season || parsedDownloads.find(file => file.season)?.season || null,
      downloads: parsedDownloads,
    };
    const meta = await fetchMeta(parsed, tmdbKey, omdbKey);
    const finalTitle = meta.title || title;
    const finalType = ['movie', 'series', 'anime'].includes(requestedType)
      ? requestedType : (['series', 'anime'].includes(meta.type) ? meta.type : 'movie');
    const expectedTypes = finalType === 'movie' ? 'movie' : { $in: ['series', 'anime'] };
    const tmdbId = meta.tmdbId || requestedTmdbId || '';
    const imdbId = meta.imdbId || requestedImdbId || '';

    // Optional size recovery for missing-size links. Keep it opt-in and bounded
    // so manual imports never trigger unrequested third-party requests.
    if (req.body?.resolveMissingSizes === true) {
      const missingSizeLinks = links.filter(link => link && link.url && !link.size);
      if (missingSizeLinks.length) {
        const recovered = await resolveMissingSizes(missingSizeLinks, { limit: 20, concurrency: 3 });
        const sizesByUrl = new Map(recovered.results.filter(row => row.size).map(row => [row.url, row.size]));
        for (const link of links) {
          if (!link || link.size || !link.url) continue;
          const normalized = normalizeDownloadUrl(link.url);
          const recoveredSize = sizesByUrl.get(normalized) || sizesByUrl.get(link.url);
          if (recoveredSize) link.size = recoveredSize;
        }
      }
    }

    const downloads = links.map((link, index) => {
      const fn = normalizeReleaseFilename(String(link.filename || '').trim());
      const file = parsedDownloads[index] || {};
      const parsedLanguages = fn ? detectAllLanguages(fn) : [];
      const language = link.language || parsedLanguages.filter(value => value !== 'Multi').join(', ') ||
        (parsedLanguages.includes('Multi') ? 'Multi' : '');
      const url = normalizeDownloadUrl(link && link.url);
      if (!url || isBareDomainUrl(url) || isJunkDownloadUrl(url)) return null;
      return {
        quality: link.quality || 'HD',
        size: sanitizeExtractedSize(link.size, fn, title) || (fn ? extractSize(fn) : '') || '',
        filename: fn,
        fileYear: file.fileYear || null,
        language,
        codec: link.codec || (fn ? detectCodec(fn) : '') || 'Other',
        hdr: link.hdr || (fn ? detectHDR(fn) : '') || null,
        audio: link.audio || (fn ? extractAudio(fn) : '') || null,
        audioTracks: Array.isArray(link.audioTracks) && link.audioTracks.length >= 2 ? link.audioTracks.slice(0, 8) : [],
        season: file.season ?? season ?? null,
        episode: file.episode ?? episode ?? null,
        isSeasonPack: !!(link.isSeasonPack || isSeasonPack),
        seasonStart: Number(link.seasonStart || seasonStart) || null,
        seasonEnd: Number(link.seasonEnd || seasonEnd) || null,
        source: link.source || '',
        container: link.container || '',
        bitDepth: link.bitDepth || '',
        audioChannels: link.audioChannels || '',
        isRepack: !!link.isRepack,
        releaseType: link.releaseType || (link.isRepack ? 'Repack' : 'Original'),
        links: url ? [{ host: detectHost(url), url, isFast: /gdflix\.dev|hubcloud|gdlink|tmbcloud|filepress|filebee|drivenext|appdrive/i.test(url) }] : [],
      };
    }).filter(download => download && download.links.length);

    if (!downloads.length) return res.status(400).json({ message: 'No valid download URLs found' });

    const manualUrls = downloads.flatMap(d => (d.links || []).map(l => l.url)).filter(Boolean);
    const dbMatch = await findBestDatabaseMatch(Movie, {
      title: finalTitle,
      altTitle: title,
      year: parsed.year,
      messageYear: parsed.messageYear,
      type: finalType,
      expectedTypes,
      tmdbId, imdbId, title: finalTitle,
      urls: manualUrls,
    });
    let existing = dbMatch.best;

    const seasonYearsFromDownloads = { ...(existing?.seasonYears || {}) };
    for (const download of downloads) {
      if (download.season && download.fileYear && !seasonYearsFromDownloads['s' + download.season]) {
        seasonYearsFromDownloads['s' + download.season] = Number(download.fileYear);
      }
    }
    const selectedSeason = season || parsed.season;
    if (selectedSeason && meta.seasonYear) {
      seasonYearsFromDownloads['s' + selectedSeason] = Number(meta.seasonYear);
    }

    if (existing && !overwrite) {
      const mergeResult = mergeDownloadVariants(existing.downloads || [], downloads);
      existing.downloads = mergeResult.downloads;
      const added = mergeResult.addedLinks;
      existing.seasonYears = seasonYearsFromDownloads;
      if (finalType === 'anime') existing.type = 'anime';
      const { buildTrustedMetadataUpdate, recomputeAggregates } = require('../pipeline_full');
      if (!existing.tmdbId && meta.tmdbId && Number(meta.confidence || 0) >= 65) existing.tmdbId = String(meta.tmdbId);
      if (meta.tmdbId && Number(meta.confidence || 0) >= 65 && typeof buildTrustedMetadataUpdate === 'function') {
        const trustedFields = buildTrustedMetadataUpdate(existing, meta, selectedSeason || null);
        for (const field of Object.keys(trustedFields)) existing.set(field, trustedFields[field]);
      }
      if (!existing.imdbId && meta.imdbId) existing.imdbId = meta.imdbId;
      if (!existing.originalLanguage && meta.originalLanguage) existing.originalLanguage = meta.originalLanguage;
      if (meta.releaseDate && meta.year && meta.tmdbId &&
          String(existing.tmdbId || '') === String(meta.tmdbId)) {
        existing.releaseDate = meta.releaseDate;
        existing.year = meta.year;
      }
      for (const field of ['poster', 'posterFallback', 'backdrop', 'description', 'rating', 'duration', 'totalSeasons']) {
        if (!existing[field] && (meta[field] || (field === 'poster' && poster) || (field === 'backdrop' && backdrop))) {
          existing[field] = meta[field] || (field === 'poster' ? poster : backdrop);
        }
      }
      if ((!existing.genre || !existing.genre.length) && (genre?.length || meta.genre?.length)) {
        existing.genre = genre?.length ? genre : meta.genre;
      }
      if (!existing.releaseDate && meta.releaseDate) existing.releaseDate = meta.releaseDate;
      recomputeAggregates(existing);
      await existing.save();
      return res.json({ message: 'Updated existing: ' + existing.title, movie: existing, added });
    }

    if (existing && overwrite) {
      Object.assign(existing, {
        title: title || meta.title || existing.title,
        tmdbId: meta.tmdbId || existing.tmdbId,
        imdbId: meta.imdbId || existing.imdbId,
        type: finalType,
        totalSeasons: meta.totalSeasons || existing.totalSeasons,
        description: meta.description || existing.description,
        poster: poster || meta.poster || existing.poster,
        backdrop: backdrop || meta.backdrop || existing.backdrop,
        posterFallback: meta.posterFallback || existing.posterFallback,
        originalLanguage: meta.originalLanguage || existing.originalLanguage || '',
        releaseDate: meta.releaseDate || existing.releaseDate,
        seasonYears: seasonYearsFromDownloads,
        rating: rating !== undefined ? rating : (meta.rating || existing.rating),
        year: meta.year || parsed.messageYear || (isTv ? existing.year : (year || existing.year)),
        genre: genre?.length ? genre : (meta.genre || existing.genre),
        duration: duration || meta.duration || existing.duration,
        streamEmbed: streamEmbed !== undefined ? streamEmbed : existing.streamEmbed,
        isFeatured: isFeatured !== undefined ? isFeatured : existing.isFeatured,
        isTrending: isTrending !== undefined ? isTrending : existing.isTrending,
      });
      existing.downloads.push(...downloads);
      const { recomputeAggregates } = require('../pipeline_full');
      recomputeAggregates(existing);
      await existing.save();
      return res.json({ message: 'Overwritten: ' + existing.title, movie: existing });
    }

    const seasonYears = Object.fromEntries(downloads
      .filter(download => download.season && download.fileYear)
      .map(download => ['s' + download.season, Number(download.fileYear)]));
    if (selectedSeason && meta.seasonYear) seasonYears['s' + selectedSeason] = Number(meta.seasonYear);
    const availableLanguages = [...new Set(downloads.flatMap(download =>
      String(download.language || '').split(',').map(value => value.trim()).filter(Boolean)
    ))];
    const movie = await Movie.create({
      title: title || finalTitle,
      tmdbId: tmdbId || '',
      imdbId: imdbId || '',
      type: finalType,
      totalSeasons: meta.totalSeasons || 0,
      originalLanguage: meta.originalLanguage || '',
      description: meta.description || '',
      poster: poster || meta.poster || '',
      posterFallback: meta.posterFallback || '',
      backdrop: backdrop || meta.backdrop || '',
      releaseDate: meta.releaseDate || '',
      seasonYears,
      rating: rating !== undefined ? rating : (meta.rating || 0),
      year: meta.year || parsed.messageYear || (isTv ? null : (year || null)),
      genre: genre?.length ? genre : (meta.genre || []),
      duration: duration || meta.duration || '',
      quality: downloads[0]?.quality || 'HD',
      language: availableLanguages.join(', '),
      languages: availableLanguages,
      streamEmbed: streamEmbed || '',
      isFeatured: !!isFeatured,
      isTrending: !!isTrending,
      downloads,
    });
    const { recomputeAggregates } = require('../pipeline_full');
    recomputeAggregates(movie);
    await movie.save();
    res.json({ message: 'Created: ' + movie.title, movie });
  } catch (error) {
    res.status(500).json({ message: 'Manual add failed: ' + error.message });
  }
});

// ── PATCH /api/import/update-movie/:id ──────────────────────
router.patch('/update-movie/:id', auth, async (req, res) => {
  try {
    const movie = await Movie.findById(req.params.id);
    if (!movie) return res.status(404).json({ message: 'Movie not found' });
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
    if (Object.prototype.hasOwnProperty.call(update, 'playbackSources')) {
      update.playbackSources = normalizePlaybackSources(update.playbackSources);
    }
    if (Array.isArray(update.downloads)) {
      update.downloads = update.downloads.map(download => {
        const cleanDownload = { ...download };
        cleanDownload.links = (Array.isArray(download.links) ? download.links : []).map(link => {
          const url = normalizeDownloadUrl(link && link.url);
          if (!url || isBareDomainUrl(url) || isJunkDownloadUrl(url)) return null;
          return { ...link, url };
        }).filter(Boolean);
        cleanDownload.playbackSources = normalizePlaybackSources(download.playbackSources || []);
        return cleanDownload;
      }).filter(download => download.links.length || download.playbackSources.length);
    }
    Object.assign(movie, update);
    const { recomputeAggregates } = require('../pipeline_full');
    recomputeAggregates(movie);
    await movie.save();
    res.json({ message: 'Updated', movie });
  } catch (e) {
    const status = e instanceof TypeError || e instanceof RangeError ? 400 : 500;
    res.status(status).json({ message: e.message });
  }
});

// ── DELETE /api/import/delete-movie/:id ─────────────────────
router.delete('/delete-movie/:id', auth, async (req, res) => {
  try {
    const deleted = await Movie.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Content not found' });
    res.json({ success: true, message: 'Deleted' });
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
      if (String(url).startsWith('https://image.tmdb.org/')) return url;
      try { const r = await axios.head(url, { timeout: 5000 }); return r.status < 400 ? url : null; }
      catch { return null; }
    }

    const { searchTMDB, searchOMDB } = require('../pipeline_full');
    const { extractYear } = require('../utils/parser');
    const isSer = movie.type === 'series' || movie.type === 'anime';
    const downloads = movie.downloads || [];
    const selectedSeason = downloads.find(download => download.season)?.season || null;
    const yearHints = [...new Set([movie.year, ...downloads.map(download =>
      download.fileYear || extractYear([download.filename])
    )].filter(Boolean).map(Number))];
    const seasonYearHints = downloads
      .filter(download => !selectedSeason || Number(download.season) === Number(selectedSeason))
      .map(download => download.fileYear || extractYear([download.filename]))
      .filter(Boolean);
    const tmdb = await searchTMDB(
      movie.title, movie.year, isSer, selectedSeason, null,
      movie.imdbId || null, movie.tmdbId || null, yearHints, seasonYearHints
    );
    let poster = '', posterFallback = '', backdrop = '', tmdbId = movie.tmdbId, imdbId = movie.imdbId;
    const seasonYears = { ...(movie.seasonYears || {}) };

    if (tmdb && movie.tmdbId && tmdb.tmdbId && String(movie.tmdbId) !== String(tmdb.tmdbId)) {
      return res.status(409).json({
        message: 'Verified TMDB identity differs from the saved record. Refusing to overwrite its poster/year; review the title identity first.',
        savedTmdbId: String(movie.tmdbId),
        verifiedTmdbId: String(tmdb.tmdbId),
      });
    }
    if (tmdb) {
      tmdbId = tmdb.tmdbId || tmdbId;
      backdrop = tmdb.backdrop || '';
      if (tmdb.releaseDate) movie.releaseDate = tmdb.releaseDate;
      if (tmdb.year && tmdb.releaseDate) movie.year = tmdb.year;
      if (selectedSeason && tmdb.seasonYear) seasonYears['s' + selectedSeason] = Number(tmdb.seasonYear);
      const valid = await validatePoster(tmdb.poster);
      poster = valid || '';
    }

    const omdb = await searchOMDB(movie.title, movie.year, isSer, yearHints);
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

    // Only TMDB's own verified image catalogue and title/year-checked OMDb supply posters.

    const updated = await Movie.findByIdAndUpdate(req.params.id, {
      $set: { poster, posterFallback, backdrop, tmdbId, imdbId, releaseDate: movie.releaseDate || '', year: movie.year, seasonYears }
    }, { new: true });
    res.json({ message: 'Poster refetched', poster, posterFallback, movie: updated });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// ── POST /api/import/manual-batch ───────────────────────────────────────────
// Accepts an array of pre-parsed manual entries and imports with full TMDB enrichment.
// Entry shape: { title, year, quality, size, codec, hdr, audio, language, season, episode, type, links: [{url}] }
router.post('/manual-batch', auth, async (req, res) => {
  try {
    const { entries = [] } = req.body || {};
    if (!Array.isArray(entries) || !entries.length) {
      return res.status(400).json({ message: 'No entries provided' });
    }

    const { searchTMDB, searchOMDB, recomputeAggregates } = require('../pipeline_full');
    const {
      detectCodec, detectHDR, extractAudio, extractSize, sanitizeExtractedSize, detectAllLanguages,
      extractYear, extractSeasonEpisode,
    } = require('../utils/parser');

    const groups = new Map();
    for (const entry of entries) {
      const title = String(entry.title || entry.rawTitle || '').trim();
      if (!title) continue;
      const isSeries = entry.type === 'series' || entry.type === 'anime' ||
        entry.isSeries === true || entry.contentType === 'series' || entry.contentType === 'anime';
      const parentYear = isSeries
        ? (entry.messageYear || entry.parentYear || '')
        : (entry.messageYear || entry.year || '');
      const key = title.toLowerCase() + '__' + (isSeries ? parentYear : parentYear) +
        '__' + (isSeries ? 'tv' : 'movie');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ ...entry, title, isSeries });
    }

    const results = [];
    for (const items of groups.values()) {
      const rep = items[0];
      const isSeries = items.some(item => item.isSeries);
      const isAnime = items.some(item => item.type === 'anime' || item.contentType === 'anime');
      const finalType = isAnime ? 'anime' : (isSeries ? 'series' : 'movie');
      const yearHints = [...new Set(items.flatMap(item => [
        item.messageYear, item.year, item.fileYear, extractYear([item.filename]),
      ]).filter(Boolean).map(Number).filter(year => Number.isInteger(year) && year >= 1900 && year <= 2099))];
      const seasonYearHints = items
        .filter(item => !rep.season || Number(item.season) === Number(rep.season))
        .map(item => item.fileYear || extractYear([item.filename]) ||
          (!item.messageYear && !item.parentYear && isSeries ? item.year : null))
        .filter(Boolean);
      const titleYearHint = isSeries ? (rep.messageYear || rep.parentYear || null) : (rep.messageYear || rep.year || null);

      let meta = {};
      const tmdb = await searchTMDB(
        rep.title, titleYearHint, isSeries, rep.season || null, null,
        rep.imdbId || null, rep.tmdbIdHint || null, yearHints, seasonYearHints
      );
      if (tmdb) Object.assign(meta, tmdb);

      const omdb = await searchOMDB(rep.title, titleYearHint, isSeries, yearHints);
      if (omdb) {
        if (!meta.title) meta.title = omdb.title;
        if (!meta.rating) meta.rating = omdb.rating;
        if (!meta.description) meta.description = omdb.description;
        if (!meta.duration) meta.duration = omdb.duration;
        if (!meta.genre?.length && omdb.genre?.length) meta.genre = omdb.genre;
        if (!meta.imdbId) meta.imdbId = omdb.imdbId;
        if (!meta.poster) meta.poster = omdb.poster;
        else if (omdb.poster && omdb.poster !== meta.poster) meta.posterFallback = omdb.poster;
        if (!meta.type) meta.type = omdb.type;
      }

      const finalTitle = meta.title || rep.title;
      const expectedTypes = isSeries ? { $in: ['series', 'anime'] } : 'movie';
      const batchUrls = items.flatMap(it => (it.links || []).map(l => normalizeGdflixUrl(l.url || ''))).filter(Boolean);
      const dbMatch = await findBestDatabaseMatch(Movie, {
        title: finalTitle,
        altTitle: rep.title,
        year: titleYearHint,
        messageYear: rep.messageYear,
        type: finalType,
        expectedTypes,
        tmdbId: String(meta.tmdbId || ''),
        imdbId: String(meta.imdbId || ''),
        urls: batchUrls,
      });
      let existing = dbMatch.best;
      const { shouldSplitMetadataIdentity, buildTrustedMetadataUpdate } = require('../pipeline_full');
      if (existing && dbMatch.matchReason !== 'urlMatch' &&
          typeof shouldSplitMetadataIdentity === 'function' &&
          shouldSplitMetadataIdentity(existing, meta, titleYearHint)) {
        existing = null;
      }

      const downloads = [];
      for (const item of items) {
        const filename = normalizeReleaseFilename(String(item.filename || '').trim());
        const parsedEpisode = filename ? extractSeasonEpisode(filename) : {};
        const season = item.season ?? parsedEpisode?.season ?? null;
        const episode = item.episode ?? parsedEpisode?.episode ?? null;
        const fileYear = Number(item.fileYear || extractYear([filename]) ||
          (!item.messageYear && !item.parentYear && isSeries ? item.year : null)) || null;
        const parsedLanguages = filename ? detectAllLanguages(filename) : [];
        const language = item.language || parsedLanguages.filter(value => value !== 'Multi').join(', ') ||
          (parsedLanguages.includes('Multi') ? 'Multi' : '');
        const size = sanitizeExtractedSize(item.size, filename, entry.rawTitle) || (filename ? extractSize(filename) : '') || '';
        const codec = item.codec || (filename ? detectCodec(filename) : '') || 'Other';
        const hdr = item.hdr || (filename ? detectHDR(filename) : '') || null;
        const audio = item.audio || (filename ? extractAudio(filename) : '') || null;
        const audioTracks = Array.isArray(item.audioTracks) && item.audioTracks.length >= 2
          ? item.audioTracks.slice(0, 8) : [];

        for (const link of (item.links || [])) {
          const url = normalizeGdflixUrl(link.url || '');
          if (!url) continue;
          downloads.push({
            quality: item.quality || 'HD',
            size,
            filename,
            fileYear,
            language,
            codec,
            hdr,
            audio,
            audioTracks,
            source: item.source || '',
            container: item.container || '',
            bitDepth: item.bitDepth || '',
            audioChannels: item.audioChannels || '',
            isRepack: !!item.isRepack,
            releaseType: item.releaseType || (item.isRepack ? 'Repack' : 'Original'),
            season,
            episode,
            links: [{ host: detectHost(url), url, isFast: /gdflix\.dev|hubcloud|gdlink|tmbcloud|filepress|filebee|drivenext|appdrive/i.test(url) }],
          });
        }
      }

      if (!downloads.length) {
        results.push({ title: finalTitle, action: 'skipped', added: 0, reason: 'No valid links' });
        continue;
      }

      if (existing) {
        const knownUrls = new Set((existing.downloads || []).flatMap(download =>
          (download.links || []).map(link => String(link.url || ''))
        ));
        let added = 0;
        for (const download of downloads) {
          const url = download.links[0]?.url;
          if (!url || knownUrls.has(url)) continue;
          existing.downloads.push(download);
          knownUrls.add(url);
          added++;
        }

        const seasonYears = { ...(existing.seasonYears || {}) };
        for (const download of downloads) {
          if (download.season && download.fileYear && !seasonYears['s' + download.season]) {
            seasonYears['s' + download.season] = download.fileYear;
          }
        }
        if (rep.season && meta.seasonYear) seasonYears['s' + rep.season] = Number(meta.seasonYear);
        existing.seasonYears = seasonYears;
        if (meta.releaseDate && meta.year && meta.tmdbId &&
            String(existing.tmdbId || '') === String(meta.tmdbId)) {
          existing.releaseDate = meta.releaseDate;
          existing.year = meta.year;
        }
        if (finalType === 'anime') existing.type = 'anime';
        if (!existing.tmdbId && meta.tmdbId) existing.tmdbId = String(meta.tmdbId);
        if (!existing.imdbId && meta.imdbId) existing.imdbId = meta.imdbId;
        if (!existing.originalLanguage && meta.originalLanguage) existing.originalLanguage = meta.originalLanguage;
        for (const field of ['poster', 'posterFallback', 'backdrop', 'description', 'rating', 'duration', 'totalSeasons']) {
          if (!existing[field] && meta[field]) existing[field] = meta[field];
        }
        if ((!existing.genre || !existing.genre.length) && meta.genre?.length) existing.genre = meta.genre;
        if (!existing.releaseDate && meta.releaseDate) existing.releaseDate = meta.releaseDate;
        if (!existing.year && meta.year && !isSeries) existing.year = meta.year;

        if (added) {
          recomputeAggregates(existing);
          await existing.save();
        } else {
          await existing.save();
        }
        results.push({ title: existing.title, action: added ? 'updated' : 'skipped', added });
      } else {
        const seasonYears = Object.fromEntries(downloads
          .filter(download => download.season && download.fileYear)
          .map(download => ['s' + download.season, download.fileYear]));
        if (rep.season && meta.seasonYear) seasonYears['s' + rep.season] = Number(meta.seasonYear);
        const document = await Movie.create({
          title: finalTitle,
          tmdbId: meta.tmdbId || '',
          imdbId: meta.imdbId || '',
          type: finalType,
          totalSeasons: meta.totalSeasons || 0,
          originalLanguage: meta.originalLanguage || '',
          description: meta.description || '',
          poster: meta.poster || '',
          posterFallback: meta.posterFallback || '',
          backdrop: meta.backdrop || '',
          releaseDate: meta.releaseDate || '',
          seasonYears,
          rating: meta.rating || 0,
          year: meta.year || rep.messageYear || (isSeries ? null : rep.year || null),
          genre: meta.genre || [],
          duration: meta.duration || '',
          quality: downloads[0].quality,
          language: rep.language || '',
          formats: [...new Set(downloads.map(download => download.quality))].filter(Boolean),
          codecs: [...new Set(downloads.map(download => download.codec))].filter(codec => codec && codec !== 'Other'),
          languages: [...new Set(downloads.map(download => download.language))].filter(Boolean),
          downloads,
        });
        recomputeAggregates(document);
        await document.save();
        results.push({ title: document.title, action: 'created', id: document._id, added: downloads.length });
      }
    }

    res.json({ message: 'Processed ' + results.length + ' title groups', results });
  } catch (error) {
    res.status(500).json({ message: 'Manual batch import failed: ' + error.message });
  }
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
          const newHost = detectHost(newUrl);
          const newIsFast = /gdflix|hubcloud|gdlink|tmbcloud|filepress|filebee|drivenext|appdrive/i.test(newUrl);
          if (newUrl !== oldUrl || newHost !== (link.host || '') || newIsFast !== !!link.isFast) {
            link.url = newUrl;
            link.host = newHost;
            link.isFast = newIsFast;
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
