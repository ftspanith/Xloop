#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// pipeline_full.js  ─  UNIFIED BYPASS + IMPORT PIPELINE
//
// This replaces the disconnected bypass → import two-step process.
// It integrates:
//   1. Reads links_for_bypasser.json + shortlinks_report.json
//   2. Shortlinks are bypassed INLINE (same bypassSofturl logic as bypass_bot)
//   3. All entries (direct + newly bypassed) imported to MongoDB with TMDB
//   4. Heal DB for any remaining gaps
//
// Usage:
//   node pipeline_full.js                  — full pipeline
//   node pipeline_full.js --no-wipe        — skip DB wipe
//   node pipeline_full.js --no-heal        — skip healer
//   node pipeline_full.js --no-bypass      — skip bypass (import direct only)
//   node pipeline_full.js --from-mongodb --clean-catalogue
//                                          — clear Movie catalogue, then re-import from
//                                            MongoDB ExtractedLink (source links are preserved)
//   node pipeline_full.js --concurrency=4  — bypass concurrency (default 3)
//   node pipeline_full.js --import-source=./bypassed_links.json
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

require('dotenv').config();

const mongoose = require('mongoose');
const fs       = require('fs');
const path     = require('path');
const axios    = require('axios');
// axios-cookiejar-support is ESM-only ("type": "module") — lazy-loaded below
// to prevent Vercel's ncc bundler from crashing on it at build time
const { CookieJar } = require('tough-cookie');
const { spawn }     = require('child_process');
const Movie         = require('./models/Movie');
const {
  cleanTitleForApi, detectHost, detectCodec, detectHDR, extractAudio,
  detectBitDepth, detectAudioChannels, detectSource, detectContainer,
  normalizeQuality, extractSize, sanitizeExtractedSize, detectAllLanguages, extractSeasonEpisode, detectContentType,
  classifyLanguages, extractMediaMetadata, extractYear, extractYearCandidates, normalizeGdflixUrl, isJunkTitle,
  isGenericTitleCandidate, pickBestTitleFromSources,
} = require('./utils/parser');
const { scoreTitleSimilarity, normalizeTitleForMatch } = require('./utils/nearTitleMatch');
const sharedMetadataSearch = require('./utils/tmdbSearch');
const { metadataResultsAgree } = require('./utils/import-title-metadata');
const { validatePosterUrl } = require('./utils/poster-validation');
const { analyzeVariantSet, rankVariantsForDisplay } = require('./utils/variant-intelligence');
const { filterEntriesByScope } = require('./utils/pipelineScope');

// ─── CLI args (only used when run directly, not when require()'d) ─────────────
const IS_MAIN = require.main === module;
const _argv        = IS_MAIN ? process.argv.slice(2) : [];

const ROOT             = __dirname;
const IS_VERCEL        = !!process.env.VERCEL;
const TMP              = IS_VERCEL ? '/tmp' : ROOT;
const EXPORT_FILE      = path.join(TMP, 'telegram_export.json');
const LINKS_FILE       = path.join(TMP, 'links_for_bypasser.json');
const SHORTLINKS_FILE  = path.join(TMP, 'shortlinks_report.json');
const BYPASSED_FILE    = path.join(TMP, 'bypassed_links.json');
const CHECKPOINT_FILE  = path.join(TMP, 'import_checkpoint.json');
const TMDB_KEY         = process.env.TMDB_API_KEY  || '';
const OMDB_KEY         = process.env.OMDB_API_KEY  || '';
const GOOGLE_API_KEY   = process.env.GOOGLE_API_KEY || '';
const GOOGLE_CSE_ID    = process.env.GOOGLE_CSE_ID  || '';

// ─── Terminal colors ──────────────────────────────────────────────────────────
const C = {
  reset: '\x1b[0m', bold: '\x1b[1m',
  green: '\x1b[32m', yellow: '\x1b[33m',
  red: '\x1b[31m', cyan: '\x1b[36m', gray: '\x1b[90m',
};
// emitter: function(line:string) — injected by orchestrator route for SSE streaming
// When running as CLI, emitter simply prints to stdout
let _emitter = line => process.stdout.write(line + '\n');
const log  = msg => _emitter(`[LOG] ${msg}`);
const ok   = msg => _emitter(`[OK] ${msg}`);
const warn = msg => _emitter(`[WARN]  ${msg}`);
const fail = msg => _emitter(`[ERR] ${msg}`);
const sep  = ()  => _emitter('─'.repeat(64));

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ── Shared provider URL normalizer ──────────────────────────────────────────
// Use the same provider resolver as Telegram ingestion so TLD rotations,
// subdomains and aliases are handled consistently in both stages.
function normalizeUrl(url) {
  return normalizeGdflixUrl(url);
}

// Only accept these as valid bypassed direct URLs (reliable cloud hosts only)
const DIRECT_HOST_RE = /gdflix|hubcloud|tmbcloud|filepress|filebee|drivenext|appdrive|1fichier|filemoon|streamtape|pixeldrain|krakenfiles|buzzheavier|doodstream|mixdrop/i;

// ═══════════════════════════════════════════════════════════════════════════
// BYPASS ENGINE  (ported from bypass_bot.js — bypassSofturl)
// ═══════════════════════════════════════════════════════════════════════════
async function bypassSofturl(url) {
  const jar    = new CookieJar();
  const { wrapper } = await import('axios-cookiejar-support');
  const client = wrapper(axios.create({ jar, withCredentials: true }));
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
  const hdrs = {
    'User-Agent': ua,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.5',
    'Accept-Encoding': 'gzip, deflate, br',
    'Connection': 'keep-alive',
    'Upgrade-Insecure-Requests': '1',
  };
  const post = (u, body, ref) => client.post(u, body, {
    headers: { ...hdrs, 'Content-Type': 'application/x-www-form-urlencoded', 'Referer': ref || u },
    timeout: 25000, maxRedirects: 3,
  });
  const get = (u, ref) => client.get(u, {
    headers: { ...hdrs, 'Referer': ref || u },
    timeout: 25000, maxRedirects: 5,
  });
  const ex = (html, re) => html.match(re)?.[1] || null;

  const r1 = await get(url);
  const go1 = ex(r1.data, /name="go"\s+value="([^"]+)"/);
  const a1  = ex(r1.data, /action="([^"]+)"/);
  if (!go1 || !a1) throw new Error('Step 1: no go/action');

  const r2  = await post(a1, `go=${encodeURIComponent(go1)}`, url);
  const wp2 = ex(r2.data, /name="newwpsafelink"\s+value="([^"]+)"/);
  const a2  = ex(r2.data, /id="landing"[^>]*action="([^"]+)"/) || a1;
  if (!wp2) throw new Error('Step 2: no newwpsafelink');

  const r3  = await post(a2, `humanverification=1&newwpsafelink=${encodeURIComponent(wp2)}`, a1);
  const wp3 = ex(r3.data, /name="newwpsafelink"\s+value="([^"]+)"/) || wp2;
  const j3  = JSON.parse(Buffer.from(wp3, 'base64').toString());
  if (!j3.linkr) throw new Error('Step 3: no linkr');

  const r4  = await get(j3.linkr, a2);
  const go4 = ex(r4.data, /name="go"\s+value="([^"]+)"/);
  const a4  = ex(r4.data, /action="([^"]+)"/);
  if (!go4 || !a4) throw new Error('Step 4: no go/action');

  const r5  = await post(a4, `go=${encodeURIComponent(go4)}`, j3.linkr);
  const wp5 = ex(r5.data, /name="newwpsafelink"\s+value="([^"]+)"/);
  const a5  = ex(r5.data, /id="landing"[^>]*action="([^"]+)"/) || a4;
  if (!wp5) throw new Error('Step 5: no newwpsafelink');

  const r6  = await post(a5, `humanverification=1&newwpsafelink=${encodeURIComponent(wp5)}`, a4);
  const wp6 = ex(r6.data, /name="newwpsafelink"\s+value="([^"]+)"/) || wp5;
  const j6  = JSON.parse(Buffer.from(wp6, 'base64').toString());
  const delay = parseInt(j6.delay || '25', 10);
  if (!j6.linkr) throw new Error('Step 6: no linkr');

  await sleep((delay + 3) * 1000);  // Server-enforced ad timer

  const r7 = await get(j6.linkr, a5);
  let ad, csrf, tf, ga, refForFinal;
  ad   = ex(r7.data, /name="ad_form_data"\s+value="([^"]+)"/);
  csrf = ex(r7.data, /name="_csrfToken"[^>]+value="([^"]+)"/);
  tf   = ex(r7.data, /name="_Token\[fields\]"[^>]*value="([^"]+)"/);
  ga   = ex(r7.data, /id="go-link"[^>]*action="([^"]+)"/) || '/links/go';
  refForFinal = j6.linkr;

  if (!ad) {
    const go7 = ex(r7.data, /name="go"\s+value="([^"]+)"/);
    const a7  = ex(r7.data, /action="([^"]+)"/);
    if (!go7 || !a7) throw new Error('Step 7: no go/action and no ad_form_data');
    const r8 = await post(a7, `go=${encodeURIComponent(go7)}`, j6.linkr);
    ad   = ex(r8.data, /name="ad_form_data"\s+value="([^"]+)"/);
    csrf = ex(r8.data, /name="_csrfToken"[^>]+value="([^"]+)"/);
    tf   = ex(r8.data, /name="_Token\[fields\]"[^>]*value="([^"]+)"/);
    ga   = ex(r8.data, /id="go-link"[^>]*action="([^"]+)"/) || '/links/go';
    refForFinal = a7;
    if (!ad) throw new Error('Step 8: no ad_form_data');
  }

  const base        = new URL(url).origin;
  const finalAction = ga.startsWith('http') ? ga : base + ga;
  const parts       = ['_method=POST'];
  if (csrf) parts.push(`_csrfToken=${encodeURIComponent(csrf)}`);
  parts.push(`ad_form_data=${encodeURIComponent(ad)}`);
  if (tf) parts.push(`_Token[fields]=${encodeURIComponent(decodeURIComponent(tf))}`);

  const rFinal = await client.post(finalAction, parts.join('&'), {
    headers: { ...hdrs, 'Content-Type': 'application/x-www-form-urlencoded', 'Referer': refForFinal, 'X-Requested-With': 'XMLHttpRequest' },
    timeout: 25000, maxRedirects: 5, validateStatus: s => s < 500,
  });

  const loc      = rFinal.headers?.location || rFinal.request?.res?.responseUrl;
  if (loc && DIRECT_HOST_RE.test(loc)) return loc;
  const finalUrl = rFinal.request?.res?.responseUrl;
  if (finalUrl && DIRECT_HOST_RE.test(finalUrl)) return finalUrl;
  const allHrefs = [...(rFinal.data?.matchAll?.(/href="(https?:\/\/[^"]+)"/g) || [])].map(m => m[1]);
  const direct   = allHrefs.find(u => DIRECT_HOST_RE.test(u));
  if (direct) return direct;
  try {
    const json = typeof rFinal.data === 'string' ? JSON.parse(rFinal.data) : rFinal.data;
    if (json?.url  && DIRECT_HOST_RE.test(json.url))  return json.url;
    if (json?.link && DIRECT_HOST_RE.test(json.link)) return json.link;
  } catch {}
  throw new Error(`No download link. Status=${rFinal.status}`);
}

async function bypassGeneric(url) {
  const r = await axios.get(url, { maxRedirects: 15, timeout: 15000, headers: { 'User-Agent': 'Mozilla/5.0' } });
  return r.request?.res?.responseUrl || url;
}

async function bypassUrl(url) {
  const host = new URL(url).hostname;
  if (host.includes('softurl.in')) return bypassSofturl(url);
  return bypassGeneric(url);
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 1: BYPASS ALL SHORTLINKS
// ═══════════════════════════════════════════════════════════════════════════
async function phaseBypass(allEntries, existingBypassed, CONCURRENCY = 3, isStopRequested = () => false) {
  const alreadyBypassed = new Map(existingBypassed.map(e => [e.url, e.bypassedUrl]));
  const pending = allEntries.filter(e => e.host === 'Shortlink' && !alreadyBypassed.has(e.url));

  console.log(`\n  Direct links    : ${C.green}${allEntries.filter(e => e.host !== 'Shortlink').length}${C.reset}`);
  console.log(`  Pending bypass  : ${C.yellow}${pending.length}${C.reset}`);
  console.log(`  Already bypassed: ${alreadyBypassed.size}`);

  // Restore cached bypassed URLs first
  for (const e of allEntries) {
    if (!e.bypassedUrl && alreadyBypassed.has(e.url)) e.bypassedUrl = alreadyBypassed.get(e.url);
  }

  if (pending.length === 0) { log('No new shortlinks — bypass phase skipped.'); return; }

  let done = 0, succeeded = 0, failed = 0;
  const queue = [...pending];
  const active = new Set();

  async function processOne(item) {
    try {
      const bypassed = await bypassUrl(item.url);
      if (bypassed && bypassed !== item.url && DIRECT_HOST_RE.test(bypassed)) {
        item.bypassedUrl = bypassed;
        item.host        = detectHost(bypassed);
        succeeded++;
        process.stdout.write(`\r  ${C.green}[OK]${C.reset} [${item.title || '?'}] → ${bypassed.slice(0, 50)}\n`);
      } else {
        item.bypassedUrl = null; failed++;
        process.stdout.write(`\r  ${C.yellow}[WARN]${C.reset} No direct URL: ${item.url.slice(0, 55)}\n`);
      }
    } catch (err) {
      item.bypassedUrl = null; failed++;
      process.stdout.write(`\r  ${C.red}[ERR]${C.reset} ${item.url.slice(0, 50)}: ${err.message.slice(0, 35)}\n`);
    }
    done++;
    process.stdout.write(`\r  Progress: ${done}/${pending.length} | [OK] ${succeeded} | [ERR] ${failed}  `);
  }

  while (queue.length > 0 || active.size > 0) {
    if (isStopRequested()) { _emitter('\n  [WARN] Bypass aborted by user stop request.'); break; }
    while (active.size < CONCURRENCY && queue.length > 0) {
      const item = queue.shift();
      const p = processOne(item).finally(() => active.delete(p));
      active.add(p);
    }
    if (active.size > 0) await Promise.race(active);
  }
  process.stdout.write('\n');

  // Checkpoint save
  const toSave = allEntries.filter(e => e.host !== 'Shortlink' || e.bypassedUrl);
  fs.writeFileSync(BYPASSED_FILE, JSON.stringify(toSave, null, 2));
  console.log(`\n  [SAVE] Checkpoint saved → ${path.basename(BYPASSED_FILE)}`);
  console.log(`  [OK] ${succeeded} bypassed | [ERR] ${failed} failed`);
}

// ═══════════════════════════════════════════════════════════════════════════
// API HELPERS
// ═══════════════════════════════════════════════════════════════════════════
let _lastApiCall = 0;
async function apiThrottle() {
  const wait = 500 - (Date.now() - _lastApiCall);
  if (wait > 0) await sleep(wait);
  _lastApiCall = Date.now();
}
async function fetchWithRetry(fn, retries = 3) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try { await apiThrottle(); return await fn(); }
    catch (err) {
      const status = err?.response?.status;
      if (status === 429) {
        const ra = parseInt(err.response?.headers?.['retry-after'] || '10', 10);
        console.log(`\n... TMDB rate limit. Waiting ${ra}s...`);
        await sleep(ra * 1000); continue;
      }
      if (attempt < retries && (!status || status >= 500)) { await sleep(1000 * (attempt + 1)); continue; }
      return null;
    }
  }
  return null;
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) dp[i][j] = a[i-1] === b[j-1] ? dp[i-1][j-1] : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]);
  return dp[m][n];
}
function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^$()|[\\]{}]/g, '\\$&');
}
function metadataYear(value) {
  const year = Number(value);
  return Number.isInteger(year) && year >= 1900 && year <= 2099 ? year : null;
}
function shouldSplitMetadataIdentity(existing, incoming, expectedYear = null) {
  if (!existing || !incoming || !incoming.tmdbId || Number(incoming.confidence || 0) < 65) return false;
  const oldId = String(existing.tmdbId || '').trim();
  const newId = String(incoming.tmdbId || '').trim();
  const oldYear = metadataYear(existing.year);
  const newYear = metadataYear(incoming.year) || metadataYear(expectedYear);
  const yearConflict = !!(oldYear && newYear && Math.abs(oldYear - newYear) > 2 && (!oldId || !newId || oldId !== newId));
  const idConflict = !!(oldId && newId && oldId !== newId);
  return idConflict || yearConflict;
}
function removeExactDownloadUrlFromRecord(record, url) {
  if (!record || !url || !Array.isArray(record.downloads)) return false;
  let changed = false;
  const keptDownloads = [];
  for (const download of record.downloads) {
    const links = Array.isArray(download.links) ? download.links : [];
    const remainingLinks = links.filter(link => String(link && link.url || '') !== String(url));
    if (remainingLinks.length !== links.length) {
      download.links = remainingLinks;
      changed = true;
    }
    if (remainingLinks.length || links.length === 0) keptDownloads.push(download);
  }
  if (changed) record.downloads = keptDownloads;
  return changed;
}

function buildTrustedMetadataUpdate(existing, incoming, season = null) {
  if (!existing || !incoming || !incoming.tmdbId || !existing.tmdbId ||
      String(existing.tmdbId) !== String(incoming.tmdbId) || Number(incoming.confidence || 0) < 65) return {};
  const set = {};
  const isTmdbImage = value => String(value || '').startsWith('https://image.tmdb.org/t/p/');
  const isVerifiedExternalPoster = value => /^https:\/\/(?:m\.media-amazon\.com\/images\/|images-na\.ssl-images-amazon\.com\/images\/)/i.test(String(value || ''));
  if (incoming.poster && isTmdbImage(incoming.poster) && incoming.poster !== existing.poster) {
    if (existing.poster && !existing.posterFallback) set.posterFallback = existing.poster;
    set.poster = incoming.poster;
  }
  // Preserve a title/year-verified OMDb/IMDb image as a fallback, but never let
  // an arbitrary external URL replace the canonical TMDB poster.
  if (!existing.posterFallback && incoming.posterFallback &&
      isVerifiedExternalPoster(incoming.posterFallback) &&
      incoming.posterFallback !== incoming.poster) {
    set.posterFallback = incoming.posterFallback;
  }
  if (incoming.backdrop && isTmdbImage(incoming.backdrop) && incoming.backdrop !== existing.backdrop) set.backdrop = incoming.backdrop;
  if (incoming.year && incoming.releaseDate && Number(existing.year || 0) !== Number(incoming.year)) {
    set.year = Number(incoming.year);
    set.releaseDate = incoming.releaseDate;
  }
  if (incoming.description && String(incoming.description).length > String(existing.description || '').length) set.description = incoming.description;
  if (Number(incoming.rating) > 0 && Number(incoming.rating) !== Number(existing.rating || 0)) set.rating = Number(incoming.rating);
  if ((!existing.genre || !existing.genre.length) && incoming.genre && incoming.genre.length) set.genre = incoming.genre;
  if (!existing.duration && incoming.duration) set.duration = incoming.duration;
  if (!existing.totalSeasons && incoming.totalSeasons) set.totalSeasons = incoming.totalSeasons;
  if (!existing.originalLanguage && incoming.originalLanguage) set.originalLanguage = incoming.originalLanguage;
  if (!existing.imdbId && incoming.imdbId) set.imdbId = incoming.imdbId;
  const oldClean = cleanTitleForApi(existing.title || '');
  const newClean = cleanTitleForApi(incoming.title || '');
  const cleanTitleIsBetter = newClean && !isJunkTitle(newClean) && !isGenericTitleCandidate(newClean) &&
    (isJunkTitle(existing.title) || isGenericTitleCandidate(existing.title) ||
      (oldClean && newClean.length < oldClean.length && stringSimilarity(oldClean, newClean) >= 0.90));
  if (cleanTitleIsBetter && newClean !== existing.title) set.title = newClean;
  const seasonNumber = Number(season);
  if (seasonNumber > 0 && incoming.seasonPoster &&
      (!existing.seasonPosters || existing.seasonPosters['s' + seasonNumber] !== incoming.seasonPoster)) {
    set['seasonPosters.s' + seasonNumber] = incoming.seasonPoster;
  }
  if (seasonNumber > 0 && incoming.seasonYear &&
      Number((existing.seasonYears || {})['s' + seasonNumber] || 0) !== Number(incoming.seasonYear)) {
    set['seasonYears.s' + seasonNumber] = Number(incoming.seasonYear);
  }
  return set;
}

function stringSimilarity(a, b) {
  a = (a||'').toLowerCase().trim(); b = (b||'').toLowerCase().trim();
  if (a === b) return 1;
  const lo = a.length > b.length ? a : b, sh = a.length > b.length ? b : a;
  if (!lo.length) return 1;
  return (lo.length - levenshtein(lo, sh)) / lo.length;
}
function toMB(s) { if (!s) return 0; const n = parseFloat(s); return /GB/i.test(s) ? n * 1024 : (n || 0); }
function detectCodecLocal(fn) {
  return detectCodec(fn || '') || 'Other';
}
function seasonFromFilename(fn) {
  if (!fn) return null;
  const m = fn.match(/[._\s-]S(\d{1,2})[._\s\[\.-]/i) || fn.match(/\bS(\d{1,2})\b(?!\d)/i) || fn.match(/Season[\s._]?(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

async function searchOMDB(title, year, isSeries, yearHints = []) {
  return sharedMetadataSearch.searchOMDB(title, year, isSeries, OMDB_KEY, { yearHints });
}

// ─────────────────────────────────────────────────────────────────────────
// GOOGLE IMAGE SEARCH
// ─────────────────────────────────────────────────────────────────────────
// Falls back to Google Custom Search API when TMDB + OMDB both return no poster.
// Requires GOOGLE_API_KEY and GOOGLE_CSE_ID in env.
// Returns a direct image URL string or null.
async function searchGoogleImage(title, year, isSeries) {
  if (!GOOGLE_API_KEY || !GOOGLE_CSE_ID) return null;
  const cleanT = cleanTitleForApi(title) || title;
  const type   = isSeries ? 'TV show' : 'movie';
  const q = year ? `"${cleanT}" ${year} ${type} official poster` : `"${cleanT}" ${type} official poster`;
  try {
    const res = await axios.get('https://www.googleapis.com/customsearch/v1', {
      params: {
        key: GOOGLE_API_KEY, cx: GOOGLE_CSE_ID,
        q, searchType: 'image',
        imgType: 'photo', imgSize: 'large',
        num: 5, safe: 'off',
      },
      timeout: 8000,
    });
    const items = res.data?.items || [];
    // Prefer portrait-ratio images (poster shape) over landscape
    for (const item of items) {
      const w = item.image?.width  || 0;
      const h = item.image?.height || 0;
      const url = item.link || '';
      if (!url) continue;
      // Accept portrait (h > w) or near-square — skip wide banners
      if (h >= w * 0.9) return url;
    }
    // Fallback: just return first image URL
    return items[0]?.link || null;
  } catch { return null; }
}

// ─────────────────────────────────────────────────────────────────────────
// POSTER VALIDATION
// ─────────────────────────────────────────────────────────────────────────
// HEAD request to confirm a poster URL is reachable (returns 200).
// Returns the url if valid, null otherwise.
async function validatePoster(url) {
  return validatePosterUrl(url);
}

function recomputeAggregates(doc) {
  const dls = doc.downloads || [];
  const QUALITY_ORDER = ['8K', 'BluRay REMUX', '4K BluRay REMUX', '4K BluRay', '4K', 'BluRay', '1440p', '1080p', '720p', '576p', '540p', '480p', '360p', '240p', 'SD', 'HD'];

  // Preserve the catalogue's quality-first order. Inside each quality group,
  // use cross-account variant intelligence to rank close-size encodes by
  // source, codec, HDR, audio and metadata completeness. No link is removed.
  const qualityKeys = [...new Set(dls.map(download => download.quality || ''))]
    .sort((a, b) => {
      const ai = QUALITY_ORDER.indexOf(a);
      const bi = QUALITY_ORDER.indexOf(b);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
  const sortedDownloads = [];
  for (const quality of qualityKeys) {
    const group = dls.filter(download => (download.quality || '') === quality);
    const ranked = rankVariantsForDisplay(group.map((download, index) => ({
      ...(typeof download.toObject === 'function' ? download.toObject() : download),
      title: doc.title || '',
      year: doc.year || null,
      _rankIndex: index,
    })), { sizeTolerance: 0.08 });
    sortedDownloads.push(...ranked.map(item => group[item._rankIndex]).filter(Boolean));
  }
  // Keep original Mongoose subdocuments; only change their display order.
  dls.splice(0, dls.length, ...sortedDownloads);

  doc.formats = [...new Set(dls.map(d => d.quality))].filter(Boolean);
  // Root codecs are video codecs only. Older records may have audio formats
  // mistakenly copied into this aggregate; keep audio on each download row.
  doc.codecs  = [...new Set(dls.map(d => d.codec || detectCodecLocal(d.filename)))].filter(c =>
    c && c !== 'Other' && !/^(?:E-?AC-?3|DDP|DD\+?|AC-?3|DTS|TRUEHD|ATMOS|AAC|FLAC|MP3|OPUS|ALAC|L?PCM|VORBIS|AC4|WMA|DOLBY)/i.test(String(c).trim())
  );
  const allLangs = [];
  dls.forEach(d => {
    const languageValues = [
      ...(Array.isArray(d.languages) ? d.languages : []),
      ...(d.language ? String(d.language).split(',') : []),
    ];
    languageValues.forEach(l => {
      const c = l.trim();
      if (c && !/^(?:single|dual|multi)(?:\s+audio)?$/i.test(c)) {
        allLangs.push(c.charAt(0).toUpperCase() + c.slice(1).toLowerCase());
      }
    });
  });
  doc.languages = [...new Set(allLangs)].filter(Boolean);
  // Root language is derived from stored downloads, never TMDB/OMDb original language.
  doc.language = doc.languages.join(', ');
  const primaryDownload = dls.find(download =>
    (download.language && !/^(?:single|dual|multi)(?:\s+audio)?$/i.test(String(download.language).trim()))
    || Number(download.languageCount) > 0
  ) || dls.find(download => download.languageType || download.language);
  const primaryLanguageInfo = primaryDownload
    ? classifyLanguages(primaryDownload.language || '', primaryDownload.filename || '')
    : classifyLanguages(doc.languages || [], '');
  doc.languageType = primaryDownload?.languageType || primaryLanguageInfo.languageType || '';
  const best = QUALITY_ORDER.find(q => doc.formats.includes(q));
  if (best) doc.quality = best;
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 2: IMPORT TO MONGODB
// ═══════════════════════════════════════════════════════════════════════════
async function phaseImport(allEntries, RESUME = false, isStopRequested = () => false) {
  // Normalize and validate direct links and successfully bypassed shortlinks.
  // Missing size remains valid; only host-only, image and stream-manifest URLs are rejected.
  const normalizedEntries = (Array.isArray(allEntries) ? allEntries : []).map(entry => ({
    ...entry,
    url: normalizeDownloadUrl(entry && entry.url),
    bypassedUrl: entry && entry.bypassedUrl ? normalizeDownloadUrl(entry.bypassedUrl) : '',
  }));
  const valid = normalizedEntries.filter(e => {
    const finalUrl = e.bypassedUrl || e.url;
    if (!finalUrl || isBareDomainUrl(finalUrl) || isJunkDownloadUrl(finalUrl)) return false;
    if (e.host !== 'Shortlink') return true;
    return !!(e.bypassedUrl && DIRECT_HOST_RE.test(e.bypassedUrl));
  });
  const stillShort = allEntries.length - valid.length;

  // PRE-DEDUP: collapse entries that resolve to the same final URL.
  // This catches the case where a direct GDFlix entry AND a shortlink-bypassed-to-GDFlix
  // entry both exist in the list — they'd produce identical finalUrls and cause duplicates.
  const seenFinalUrls = new Set();
  const deduped = valid.filter(e => {
    const resolved = normalizeDownloadUrl(e.bypassedUrl || e.url || '');
    if (!resolved || seenFinalUrls.has(resolved)) return false;
    seenFinalUrls.add(resolved);
    return true;
  });
  const preDedupRemoved = valid.length - deduped.length;

  _emitter(`\n  Importable entries : ${C.green}${valid.length}${C.reset}`);
  if (preDedupRemoved > 0) _emitter(`  Pre-dedup removed  : ${C.yellow}${preDedupRemoved}${C.reset} (same URL from direct+bypass)`);
  if (stillShort > 0)      _emitter(`  Skipped (no bypass): ${C.yellow}${stillShort}${C.reset}`);

  let added = 0, updated = 0, skipped = 0, noMeta = 0;

  // ── Group by canonical normalized title+year+contentType so punctuation/tag variants merge & movie/series/anime stay separate ─
  const groups = {};
  for (const item of deduped) {
    const detectCtx = [item.rawTitle, item.filename, item.title].filter(Boolean).join(' ');
    const freshType = detectContentType(detectCtx);
    const freshSe = extractSeasonEpisode(detectCtx);
    const isEpisodic = freshType === 'series' || freshSe.season != null || freshSe.episode != null || item.season != null || item.episode != null;
    const resolvedContentType = freshType === 'anime' ? 'anime'
      : isEpisodic ? 'series'
      : (item.contentType === 'anime' && freshType === 'movie' ? 'movie' : (freshType || 'movie'));
    const seriesEntry = resolvedContentType === 'series' || isEpisodic;
    const typeBucket = resolvedContentType === 'anime' ? 'anime' : (seriesEntry ? 'series' : 'movie');
    const groupYear = seriesEntry ? (item.messageYear || '') : (item.messageYear || item.year || '');
    const titlePick = pickBestTitleFromSources([item.title, item.rawTitle, item.filename], item.year);
    if (!titlePick) { skipped++; continue; }
    item.title = titlePick.clean;
    item._resolvedIsSeries = seriesEntry;
    item._resolvedContentType = resolvedContentType;
    const normCompact = normalizeTitleForMatch(titlePick.clean).coreCompact;
    const groupTitleKey = (normCompact && normCompact.length >= 3) ? normCompact : titlePick.clean.toLowerCase().trim();
    const key = `${groupTitleKey}__${groupYear}__${typeBucket}`;
    if (!groups[key]) groups[key] = { items: [], msgDate: item.date || null, isSeries: seriesEntry, typeBucket };
    if (seriesEntry) groups[key].isSeries = true;
    if (item.date && (!groups[key].msgDate || item.date < groups[key].msgDate)) groups[key].msgDate = item.date;
    groups[key].items.push(item);
  }
  _emitter(`  Unique title groups: ${Object.keys(groups).length}`);

  // ── Checkpoint: load already-processed groups for --resume ────────────────────────
  let processedKeys = new Set();
  if (RESUME) {
    if (fs.existsSync(CHECKPOINT_FILE)) {
      try {
        processedKeys = new Set(JSON.parse(fs.readFileSync(CHECKPOINT_FILE, 'utf8')));
      } catch(_) {}
    }
    if (processedKeys.size === 0) {
      try {
        const PipelineCache = require('./models/PipelineCache');
        const cpDoc = await PipelineCache.findOne({ key: '_import_checkpoint' }).lean();
        if (cpDoc && Array.isArray(cpDoc.data)) {
          processedKeys = new Set(cpDoc.data);
        }
      } catch(_) {}
    }
    if (processedKeys.size > 0) {
      _emitter(`  [SKIP]  Resuming: ${processedKeys.size} groups already done — skipping them`);
    }
  } else {
    // Clean checkpoint on fresh run
    try { if (fs.existsSync(CHECKPOINT_FILE)) fs.unlinkSync(CHECKPOINT_FILE); } catch(_) {}
    try {
      const PipelineCache = require('./models/PipelineCache');
      PipelineCache.deleteOne({ key: '_import_checkpoint' }).exec().catch(() => {});
    } catch(_) {}
  }

  const groupEntries = Object.entries(groups).filter(([key]) => !processedKeys.has(key));
  _emitter(`  Processing: ${groupEntries.length} groups\n`);

  // Save checkpoint every N groups so crashes can resume from near where they stopped
  const CHECKPOINT_EVERY = 200;
  function saveCheckpoint(processedSoFar) {
    const allDone = [...processedKeys, ...processedSoFar];
    try { fs.writeFileSync(CHECKPOINT_FILE, JSON.stringify(allDone)); }
    catch(_) {}
    try {
      const PipelineCache = require('./models/PipelineCache');
      PipelineCache.findOneAndUpdate(
        { key: '_import_checkpoint' },
        { $set: { data: allDone, count: allDone.length, updatedAt: new Date() } },
        { upsert: true }
      ).exec().catch(() => {});
    } catch(_) {}
  }

  // Load existing catalogue once into memory to eliminate per-item MongoDB COLLSCAN queries
  // while keeping exact tmdbId, title+year, and URL lookups in sync across concurrent workers.
  const existingCatalogue = await Movie.find({}).lean();
  const docsById = new Map();
  const docsByTmdb = new Map();
  const docsByTitle = new Map();
  const docsByUrl = new Map();
  const docsByWord = new Map();
  const inFlightLocks = new Map();

  function getIndexWords(title) {
    const norm = normalizeTitleForMatch(title);
    const keys = [];
    for (const rawTok of (norm.tokens || [])) {
      const w = rawTok.trim();
      if (w.length >= 3) {
        keys.push(w);
        const pk = sharedMetadataSearch.toPhoneticKey(w);
        if (pk && pk.length >= 3) keys.push('p:' + pk);
      }
    }
    const compactPhon = sharedMetadataSearch.toPhoneticKey(norm.coreCompact || norm.compact || title).replace(/\s+/g, '');
    if (compactPhon && compactPhon.length >= 4) keys.push('c:' + compactPhon);
    return [...new Set(keys)];
  }

  function addDocToMapBucket(map, key, doc) {
    if (!key) return;
    let bucket = map.get(key);
    if (!bucket) { bucket = []; map.set(key, bucket); }
    const docIdStr = String(doc._id);
    const existingIdx = bucket.findIndex(d => String(d._id) === docIdStr);
    if (existingIdx >= 0) bucket[existingIdx] = doc;
    else bucket.push(doc);
  }

  function removeDocFromMapBucket(map, key, docIdStr) {
    if (!key) return;
    const bucket = map.get(key);
    if (!bucket) return;
    const next = bucket.filter(d => String(d._id) !== docIdStr);
    if (next.length) map.set(key, next);
    else map.delete(key);
  }

  function indexMovieUrl(url, docIdStr) {
    if (!url || !docIdStr) return;
    let set = docsByUrl.get(url);
    if (!set) { set = new Set(); docsByUrl.set(url, set); }
    set.add(docIdStr);
  }

  function unindexMovieUrl(url, docIdStr) {
    if (!url || !docIdStr) return;
    const set = docsByUrl.get(url);
    if (!set) return;
    set.delete(docIdStr);
    if (set.size === 0) docsByUrl.delete(url);
  }

  function indexMovieDoc(doc) {
    if (!doc || !doc._id) return doc;
    const docIdStr = String(doc._id);
    const prev = docsById.get(docIdStr);
    if (prev) {
      for (const dl of (prev.downloads || [])) {
        for (const l of (dl.links || [])) unindexMovieUrl(l && l.url, docIdStr);
      }
      if (prev.tmdbId && String(prev.tmdbId) !== String(doc.tmdbId || '')) {
        removeDocFromMapBucket(docsByTmdb, String(prev.tmdbId), docIdStr);
      }
      const prevTitleKey = String(prev.title || '').toLowerCase();
      const nextTitleKey = String(doc.title || '').toLowerCase();
      if (prevTitleKey && prevTitleKey !== nextTitleKey) {
        removeDocFromMapBucket(docsByTitle, prevTitleKey, docIdStr);
        for (const w of getIndexWords(prev.title)) {
          const s = docsByWord.get(w);
          if (s) s.delete(docIdStr);
        }
      }
    }
    docsById.set(docIdStr, doc);
    if (doc.tmdbId) addDocToMapBucket(docsByTmdb, String(doc.tmdbId), doc);
    const titleKey = String(doc.title || '').toLowerCase();
    if (titleKey) addDocToMapBucket(docsByTitle, titleKey, doc);
    for (const w of getIndexWords(doc.title)) {
      let s = docsByWord.get(w);
      if (!s) { s = new Set(); docsByWord.set(w, s); }
      s.add(docIdStr);
    }
    for (const dl of (doc.downloads || [])) {
      for (const l of (dl.links || [])) indexMovieUrl(l && l.url, docIdStr);
    }
    return doc;
  }

  function matchesExpectedType(doc, isSer) {
    return isSer ? (doc.type === 'series' || doc.type === 'anime') : doc.type === 'movie';
  }

  function findCachedMovie({ tmdbId = null, title = '', year = null, isSer = false }) {
    if (tmdbId) {
      const bucket = docsByTmdb.get(String(tmdbId)) || [];
      const hit = bucket.find(d => matchesExpectedType(d, isSer));
      if (hit) return hit;
    }
    if (title) {
      const bucket = docsByTitle.get(String(title).toLowerCase()) || [];
      const typed = bucket.filter(d => matchesExpectedType(d, isSer));
      if (year != null) {
        const yearHit = typed.find(d => Number(d.year) === Number(year));
        if (yearHit) return yearHit;
      } else if (typed.length) {
        return typed[0];
      }
      // Near-title in-memory match fallback so minor spelling variants (e.g. "Adarsha" vs "Aadarsha",
      // "Dongala Muta" vs "Dongala Mutha") merge cleanly instead of creating split duplicate cards.
      const qWords = getIndexWords(title);
      if (qWords.length) {
        const candidateIds = new Set();
        for (const w of qWords) {
          const bucketSet = docsByWord.get(w);
          if (bucketSet) {
            for (const id of bucketSet) candidateIds.add(id);
          }
        }
        let bestNear = null;
        let bestScore = 0;
        const qPhon = sharedMetadataSearch.toPhoneticKey(title);
        for (const docId of candidateIds) {
          const candidate = docsById.get(docId);
          if (!candidate || !matchesExpectedType(candidate, isSer)) continue;
          const sim = scoreTitleSimilarity(title, candidate.title, {
            year,
            candidateYear: candidate.year,
            isSeries: isSer,
          });
          const candPhon = sharedMetadataSearch.toPhoneticKey(candidate.title);
          const phonExact = qPhon.length >= 5 && qPhon === candPhon;
          const effScore = phonExact ? Math.max(sim.score, 0.94) : sim.score;
          if (!sim.yearConflict && !sim.sequelConflict && effScore >= 0.84 && effScore > bestScore) {
            bestScore = effScore;
            bestNear = candidate;
          }
        }
        if (bestNear) return bestNear;
      }
    }
    return null;
  }

  function cloneMovieDoc(doc) {
    if (!doc) return null;
    return {
      ...doc,
      genre: Array.isArray(doc.genre) ? [...doc.genre] : [],
      formats: Array.isArray(doc.formats) ? [...doc.formats] : [],
      codecs: Array.isArray(doc.codecs) ? [...doc.codecs] : [],
      languages: Array.isArray(doc.languages) ? [...doc.languages] : [],
      seasonPosters: doc.seasonPosters ? { ...doc.seasonPosters } : {},
      seasonYears: doc.seasonYears ? { ...doc.seasonYears } : {},
      downloads: Array.isArray(doc.downloads)
        ? doc.downloads.map(dl => ({
            ...dl,
            audioTracks: Array.isArray(dl.audioTracks) ? [...dl.audioTracks] : [],
            links: Array.isArray(dl.links) ? dl.links.map(l => ({ ...l })) : [],
          }))
        : [],
    };
  }

  function applyFieldSet(doc, fieldSet) {
    let changed = false;
    for (const [pathKey, val] of Object.entries(fieldSet || {})) {
      const parts = pathKey.split('.');
      if (parts.length === 1) {
        doc[parts[0]] = val;
        changed = true;
      } else if (parts[0] === 'seasonPosters' && parts.length === 2) {
        doc.seasonPosters = doc.seasonPosters || {};
        doc.seasonPosters[parts[1]] = val;
        changed = true;
      } else if (parts[0] === 'seasonYears' && parts.length === 2) {
        doc.seasonYears = doc.seasonYears || {};
        doc.seasonYears[parts[1]] = val;
        changed = true;
      } else if (parts[0] === 'downloads' && parts.length === 3) {
        const idx = Number(parts[1]);
        if (doc.downloads && doc.downloads[idx]) {
          doc.downloads[idx][parts[2]] = val;
          changed = true;
        }
      }
    }
    return changed;
  }

  function sizesWithinFivePercent(a, b) {
    if (a <= 0 || b <= 0) return false;
    return Math.abs(a - b) / Math.max(a, b) < 0.05;
  }

  // Acquire exclusive in-memory + DB commit access per candidate movie identity so
  // different movies import in parallel while same-title/TMDB groups never collide.
  async function withIdentityLock(getLockKeys, fn) {
    while (true) {
      const keys = [...new Set(getLockKeys().filter(Boolean))];
      const busy = keys.map(k => inFlightLocks.get(k)).filter(Boolean);
      if (!busy.length) {
        let release;
        const p = new Promise(resolve => { release = resolve; });
        for (const k of keys) inFlightLocks.set(k, p);
        try {
          return await fn();
        } finally {
          for (const k of keys) {
            if (inFlightLocks.get(k) === p) inFlightLocks.delete(k);
          }
          release();
        }
      }
      await Promise.all(busy);
    }
  }

  for (const doc of existingCatalogue) indexMovieDoc(doc);

  async function processGroup([, group]) {
    const rep   = group.items[0];
    const isSer = !!(group.isSeries || rep._resolvedIsSeries || (!group.typeBucket && (rep.isSeries || rep.contentType === 'series')));
    const yearHints = [...new Set([
      rep.messageYear, rep.year, ...(rep.yearCandidates || []),
      ...extractYearCandidates([rep.rawTitle, ...group.items.map(item => item && item.filename)]),
      ...group.items.map(item => item && (item.fileYear || extractYear([item.filename]))),
    ].map(value => Number(value)).filter(value => Number.isInteger(value) && value >= 1900 && value <= 2099))];

    // Advisory cross-account variant analysis: reports close-size/metadata
    // candidates but never drops a link or treats size as proof of identity.
    const variantAnalysis = analyzeVariantSet(group.items, { sizeTolerance: 0.01 });
    if (variantAnalysis.nearDuplicates.length) {
      _emitter(`[VARIANT] "${rep.title}": ${variantAnalysis.nearDuplicates.length} possible near-duplicate group(s) flagged for review; no variants removed.`);
    }

    const titleSources = [
      rep.title,
      rep.rawTitle,
      ...group.items.map(item => item.filename),
    ].filter(Boolean);
    const bestPick = pickBestTitleFromSources(titleSources, rep.year);
    const cleanTitle = bestPick ? bestPick.clean : '';
    let searchTitle = bestPick ? bestPick.raw : (rep.rawTitle || rep.title || '');
    const normalizedSearchTitle = cleanTitleForApi(searchTitle, rep.year);
    if (cleanTitle && (!searchTitle || isJunkTitle(normalizedSearchTitle) ||
        isGenericTitleCandidate(normalizedSearchTitle))) {
      searchTitle = cleanTitle;
    }

    function lookupExistingDoc(tmdbHint) {
      let found = null;
      // IDs are authoritative. A series season year must never create a second
      // catalogue card for the same TMDB record.
      if (tmdbHint) found = findCachedMovie({ tmdbId: String(tmdbHint), isSer });
      if (!found && cleanTitle && rep.messageYear) {
        found = findCachedMovie({ title: cleanTitle, year: rep.messageYear, isSer });
      }
      if (!found && cleanTitle && rep.year && !isSer) {
        found = findCachedMovie({ title: cleanTitle, year: rep.year, isSer });
      }
      // For series/anime, only the message/show year describes the parent title.
      // Season filename years are stored per download and do not split the parent.
      if (!found && cleanTitle) found = findCachedMovie({ title: cleanTitle, isSer });
      return found;
    }
    let existing = lookupExistingDoc(rep.tmdbIdHint);

    let meta = existing ? {
      tmdbId: existing.tmdbId || '', imdbId: existing.imdbId || '',
      title: existing.title || cleanTitle, type: existing.type || (isSer ? 'series' : 'movie'),
      totalSeasons: existing.totalSeasons || 0,
      description: existing.description || '', poster: existing.poster || '',
      posterFallback: existing.posterFallback || '', backdrop: existing.backdrop || '',
      rating: existing.rating || 0, year: existing.year || rep.messageYear || (isSer ? null : rep.year) || null,
      releaseDate: existing.releaseDate || '',
      genre: existing.genre || [], duration: existing.duration || '',
      runtimeMinutes: existing.runtimeMinutes ?? rep.runtimeMinutes ?? null,
      certification: existing.certification || rep.certification || '',
      isIMAX: !!existing.isIMAX || !!rep.isIMAX,
      aspectRatio: existing.aspectRatio || rep.aspectRatio || '',
      languageType: existing.languageType || rep.languageType || '',
      seasonPosters: existing.seasonPosters || {},
      seasonPoster: rep.season && existing.seasonPosters?.[`s${rep.season}`]
        ? existing.seasonPosters[`s${rep.season}`] : '',
    } : {};

    const parentYearHint = isSer ? (rep.messageYear || null) : (rep.messageYear || rep.year || null);
    const parentYearMismatch = !!(existing && parentYearHint && existing.year &&
      Math.abs(Number(existing.year) - Number(parentYearHint)) > 2);
    let verifiedTmdbMeta = null;
    let splitExistingIdentity = false;
    const needsMetadata = !existing || !existing.tmdbId || !existing.imdbId ||
      !existing.poster || !existing.backdrop || !existing.description ||
      !existing.rating || !existing.genre?.length || !existing.year ||
      !existing.duration || (isSer && !existing.totalSeasons) ||
      (rep.season && !existing.seasonPosters?.[`s${rep.season}`]) ||
      (existing && existing.poster && !String(existing.poster).includes('image.tmdb.org')) ||
      (existing && (isJunkTitle(existing.title) || isGenericTitleCandidate(existing.title))) ||
      parentYearMismatch;

    if (cleanTitle && needsMetadata) {
      // Search distinct normalized candidates + extract parenthesized alternates + series-embedded-year titles (e.g. "Reply 1997")
      const tmdbSearchCandidates = [];
      const seenTmdbSearchTitles = new Set();
      const parenAltCandidates = [];
      const addAltCandidate = (val) => {
        const s = String(val || '').replace(/\s+/g, ' ').trim();
        if (s && s.length >= 2 && s.toLowerCase() !== cleanTitle.toLowerCase() &&
            !isJunkTitle(s) && !isGenericTitleCandidate(s) &&
            !parenAltCandidates.some(x => x.toLowerCase() === s.toLowerCase())) {
          parenAltCandidates.push(s);
        }
      };
      for (const candidate of [
        cleanTitle, rep.title, searchTitle, rep.rawTitle,
        ...group.items.map(item => item && item.filename),
      ]) {
        const value = String(candidate || '').trim();
        if (!value) continue;
        for (const inner of sharedMetadataSearch.extractAlternateTitlesFromRaw(value, cleanTitle)) {
          addAltCandidate(inner);
        }
        if (isSer) {
          const spacedVal = value.replace(/[._]+/g, ' ');
          const sy = spacedVal.match(/^([A-Za-z][A-Za-z0-9'\- ]{1,45}?)\s+((?:19|20)\d{2})\s+(?:S[O0]?\d{1,2}|Season\s*\d+)\b/i);
          if (sy) {
            const embeddedWithYear = `${cleanTitleForApi(sy[1])} ${sy[2]}`.replace(/\s+/g, ' ').trim();
            addAltCandidate(embeddedWithYear);
          }
        }
        const cleaned = cleanTitleForApi(value, rep.year);
        const normKey = String(cleaned || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        if (!cleaned || normKey.length < 2 || isJunkTitle(normKey) ||
            isGenericTitleCandidate(normKey) || seenTmdbSearchTitles.has(normKey)) continue;
        seenTmdbSearchTitles.add(normKey);
        tmdbSearchCandidates.push(cleaned);
      }
      if (parenAltCandidates.length) {
        const prioritized = [tmdbSearchCandidates[0]].filter(Boolean);
        for (const alt of parenAltCandidates) {
          const normAlt = alt.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          if (normAlt.length >= 3) {
            seenTmdbSearchTitles.add(normAlt);
            if (!prioritized.some(x => x.toLowerCase() === alt.toLowerCase())) prioritized.push(alt);
          }
        }
        for (const c of tmdbSearchCandidates.slice(1)) {
          if (!prioritized.some(x => x.toLowerCase() === c.toLowerCase())) prioritized.push(c);
        }
        tmdbSearchCandidates.splice(0, tmdbSearchCandidates.length, ...prioritized);
      }

      const seasonYearHintsList = group.items
        .filter(file => !rep.season || Number(file.season) === Number(rep.season))
        .map(file => file.fileYear || extractYear([file.filename]) || (!rep.messageYear ? file.year : null))
        .filter(Boolean);
      const tmdbTitleYear = isSer ? (rep.messageYear || null) : (rep.messageYear || rep.year);
      let tmdb = null;
      const maxTmdbCandidates = Math.min(tmdbSearchCandidates.length, 4);
      for (let candidateIndex = 0; candidateIndex < maxTmdbCandidates; candidateIndex++) {
        const candidate = tmdbSearchCandidates[candidateIndex];
        tmdb = await searchTMDB(
          candidate, tmdbTitleYear, isSer, rep.season, group.msgDate,
          rep.imdbId || null, rep.tmdbIdHint || null, yearHints, seasonYearHintsList,
          { messageYear: rep.messageYear ?? null, alternateTitles: candidateIndex === 0 ? parenAltCandidates : [] }
        );
        if (tmdb) {
          if (candidateIndex > 0) {
            _emitter(`[TMDB] Filename/title fallback matched: "${candidate}" → ${tmdb.title}`);
          }
          break;
        }
      }

      // OMDb fallback; if OMDb supplies an IMDb ID while TMDB missed, recover TMDB via /find/imdb_id.
      let omdb = null;
      let omdbAttempts = 0;
      const needOmdbFields = !tmdb || !tmdb.imdbId || !tmdb.poster || !tmdb.description || !tmdb.rating;
      for (const candidate of tmdbSearchCandidates.slice(0, 4)) {
        if (!OMDB_KEY || !needOmdbFields || omdbAttempts >= 2) break;
        omdbAttempts++;
        omdb = await searchOMDB(candidate, tmdbTitleYear, isSer, yearHints);
        if (omdb) break;
      }
      // A second provider can enrich metadata only when it identifies the same
      // work. Same-name remakes and movie/series collisions must never donate
      // their poster or descriptive fields to the selected TMDB identity.
      if (tmdb && omdb && !metadataResultsAgree(tmdb, omdb, { isSeries: isSer })) {
        _emitter('[META] OMDb result rejected: title/year/type/IMDb identity differs from the selected TMDB result.');
        omdb = null;
      }

      if (!tmdb && omdb && omdb.imdbId) {
        const tmdbByImdb = await searchTMDB(
          cleanTitle, tmdbTitleYear, isSer, rep.season, group.msgDate,
          omdb.imdbId, null, yearHints, seasonYearHintsList,
          { messageYear: rep.messageYear ?? null, alternateTitles: parenAltCandidates }
        );
        if (tmdbByImdb) tmdb = tmdbByImdb;
      }

      if (tmdb) {
        verifiedTmdbMeta = tmdb;
        if (existing && shouldSplitMetadataIdentity(existing, tmdb, parentYearHint)) {
          splitExistingIdentity = true;
          _emitter('[IDENTITY] ' + existing.title + ' (' + (existing.year || '?') + ', TMDB ' + (existing.tmdbId || 'none') + ') differs from verified ' + tmdb.title + ' (' + (tmdb.year || '?') + ', TMDB ' + tmdb.tmdbId + '); creating a separate catalogue record.');
          existing = null;
          meta = Object.assign({}, tmdb);
        } else {
          for (const [key, value] of Object.entries(tmdb)) {
            const current = meta[key];
            const missing = current == null || current === '' || current === 0 ||
              (Array.isArray(current) && current.length === 0);
            if (missing && value != null && value !== '') meta[key] = value;
          }
        }
      }

      if (omdb) {
        for (const key of ['imdbId', 'description', 'duration', 'rating', 'year', 'title', 'type']) {
          if (!meta[key] && omdb[key]) meta[key] = omdb[key];
        }
        if ((!meta.genre || !meta.genre.length) && omdb.genre?.length) meta.genre = omdb.genre;
        if (omdb.poster && omdb.poster !== meta.poster && !meta.posterFallback) {
          meta.posterFallback = omdb.poster;
        }
        if (!meta.tmdbId) meta.tmdbId = '';
      }

      // Validate primary poster; then try OMDb and Google Images as fallbacks.
      if (meta.poster) {
        const validPoster = await validatePoster(meta.poster);
        if (!validPoster) meta.poster = '';
      }
      if (!meta.poster && meta.posterFallback) {
        const validFallback = await validatePoster(meta.posterFallback);
        if (validFallback) {
          meta.poster = validFallback;
          meta.posterFallback = '';
        } else {
          meta.posterFallback = '';
        }
      }
      if (!meta.poster) {
        const imdbPosterMeta = await sharedMetadataSearch.searchIMDBSuggestion(
          cleanTitle, tmdbTitleYear, isSer,
          { alternateTitles: [...tmdbSearchCandidates, ...parenAltCandidates] }
        );
        const verifiedImdbPoster = await validatePoster(imdbPosterMeta && imdbPosterMeta.poster);
        if (verifiedImdbPoster) {
          meta.poster = verifiedImdbPoster;
          if (!meta.imdbId && imdbPosterMeta.imdbId) meta.imdbId = imdbPosterMeta.imdbId;
          _emitter('[IMG] Recovered title/year-verified IMDb poster for "' + cleanTitle + '".');
        } else {
          _emitter('[IMG] No verified TMDB/OMDb/IMDb poster for "' + rep.title + '" — leaving poster empty rather than attaching an unverified image.');
        }
      }
    }

    if (!meta.title) {
      if (!cleanTitle) { noMeta += group.items.length; return; }
      meta = { title: cleanTitle, year: rep.year || null, type: isSer ? 'series' : 'movie', tmdbId: '', imdbId: '', poster: '', backdrop: '', rating: 0, description: '', genre: [], duration: '' };
      _emitter(`[WARN]  No TMDB — raw title: "${meta.title}"`);
    }

    // Carry Telegram-extracted CBFC/runtime/IMAX data even when TMDB/OMDb omit it.
    if (!meta.certification && rep.certification) meta.certification = rep.certification;
    if (!meta.runtimeMinutes && rep.runtimeMinutes) meta.runtimeMinutes = rep.runtimeMinutes;
    if (!meta.duration && rep.duration) meta.duration = rep.duration;
    if (!meta.aspectRatio && rep.aspectRatio) meta.aspectRatio = rep.aspectRatio;
    if (!meta.isIMAX && rep.isIMAX) meta.isIMAX = true;
    if (!meta.languageType && rep.languageType) meta.languageType = rep.languageType;

    // Preserve an IMDb ID explicitly parsed from Telegram even when OMDb is not configured.
    if (!meta.imdbId && rep.imdbId) meta.imdbId = rep.imdbId;

    const tmdbGenres  = (meta.genre || []).map(g => (g||'').toLowerCase());
    const isAnimation = tmdbGenres.some(g => /animation|anime/i.test(g));
    const origLang    = (meta.originalLanguage || '').toLowerCase();
    const isEastAsian = /^(japanese|korean|chinese|mandarin|cantonese|ja|ko|zh)$/.test(origLang);
    const parserAnime = (rep._resolvedContentType || rep.contentType) === 'anime';
    const hasTmdbVerify = !!(verifiedTmdbMeta && verifiedTmdbMeta.tmdbId);
    let finalType;
    if ((isAnimation && isEastAsian) || (parserAnime && (!hasTmdbVerify || isAnimation || isEastAsian))) finalType = 'anime';
    else if (meta.type === 'series' || isSer) finalType = 'series';
    else finalType = 'movie';

    const resolvedUrls = group.items.map(item => {
      let url = item.bypassedUrl || item.url;
      url = url.replace(/^http:\/\//i, 'https://').replace(/\/$/, '');
      return normalizeUrl(url);
    });
    const typeScopeKey = isSer ? 's' : 'm';
    const verifiedIdentity = verifiedTmdbMeta && verifiedTmdbMeta.tmdbId &&
      Number(verifiedTmdbMeta.confidence || meta.confidence || 0) >= 65
      ? String(verifiedTmdbMeta.tmdbId) : '';

    await withIdentityLock(() => {
      const keys = [];
      if (meta.tmdbId) keys.push(`tmdb:${typeScopeKey}:${String(meta.tmdbId)}`);
      if (rep.tmdbIdHint) keys.push(`tmdb:${typeScopeKey}:${String(rep.tmdbIdHint)}`);
      if (cleanTitle && !splitExistingIdentity) keys.push(`title:${typeScopeKey}:${cleanTitle.toLowerCase()}`);
      if (meta.title) keys.push(`title:${typeScopeKey}:${String(meta.title).toLowerCase()}`);
      const currentTarget = !splitExistingIdentity
        ? lookupExistingDoc(meta.tmdbId || rep.tmdbIdHint)
        : (meta.tmdbId ? findCachedMovie({ tmdbId: String(meta.tmdbId), isSer }) : null);
      if (currentTarget && currentTarget._id) keys.push(`id:${String(currentTarget._id)}`);
      if (verifiedIdentity) {
        for (const u of resolvedUrls) {
          const urlDocIds = docsByUrl.get(u);
          if (urlDocIds) {
            for (const docId of urlDocIds) keys.push(`id:${docId}`);
          }
        }
      }
      return keys;
    }, async () => {
      let workingDoc = null;
      if (!splitExistingIdentity) {
        workingDoc = cloneMovieDoc(lookupExistingDoc(meta.tmdbId || rep.tmdbIdHint));
      } else if (meta.tmdbId) {
        workingDoc = cloneMovieDoc(findCachedMovie({ tmdbId: String(meta.tmdbId), isSer }));
      }
      let workingIsNew = false;
      let workingDirty = false;
      const misplacedDirty = new Map();
      const pendingLogs = [];
      let localAdded = 0, localUpdated = 0, localSkipped = 0;

      for (const item of group.items) {
        // KEY FIX: use bypassedUrl for shortlinks, direct url otherwise.
        // DEDUP FIX: if bypass produced a *different* URL, only store the bypassed URL —
        // never store both the shortlink AND the direct URL as separate entries.
        let finalUrl = item.bypassedUrl || item.url;
        finalUrl = finalUrl.replace(/^http:\/\//i, 'https://').replace(/\/$/, '');
        finalUrl = normalizeUrl(finalUrl);  // Canonicalize GDFlix → gdflix.dev, HubCloud → hubcloud.one
        const host = detectHost(finalUrl);

        // If we skipped the bypasser, do NOT insert unresolved shortlinks!
        if (host === 'Shortlink' && !item.bypassedUrl) {
          localSkipped++;
          continue;
        }
        const filename = item.filename || '';
        const fileTags = extractSeasonEpisode(filename);
        const quality  = item.quality || normalizeQuality(filename) || 'HD';
        const size     = sanitizeExtractedSize(item.size, filename, item.rawTitle) || extractSize(filename) || '';
        const languageContext = [filename, item.rawTitle || '', item.title || ''].filter(Boolean).join(' ');
        const languageInfo = classifyLanguages(
          Array.isArray(item.languages) && item.languages.length ? item.languages : (item.language || detectAllLanguages(languageContext)),
          languageContext
        );
        const languages = languageInfo.languages;
        const language = languages.length ? languages.join(', ') : (item.language || languageInfo.languageType || '');
        const codec    = item.codec || detectCodec(filename) || 'Other';
        const hdr      = item.hdr || detectHDR(filename) || null;
        const audio    = item.audio || extractAudio(filename) || null;
        const source   = detectSource(filename) || detectSource(item.source) || item.source || null;
        const container = item.container || detectContainer(filename) || null;
        const bitDepth = item.bitDepth || detectBitDepth(filename) || null;
        const audioChannels = item.audioChannels || detectAudioChannels(filename) || null;
        const audioTracks = Array.isArray(item.audioTracks) && item.audioTracks.length >= 2 ? item.audioTracks.slice(0, 8) : [];
        const parsedFileMetadata = extractMediaMetadata([filename, item.rawTitle || ''].filter(Boolean).join(' '));
        const isRepack = !!item.isRepack || /repack|rerip/i.test(String(item.releaseType || '')) || parsedFileMetadata.isRepack;
        const releaseType = isRepack ? 'Repack' : (item.releaseType || parsedFileMetadata.releaseType || 'Original');
        const isIMAX = !!item.isIMAX || parsedFileMetadata.isIMAX;
        const aspectRatio = item.aspectRatio || parsedFileMetadata.aspectRatio || rep.aspectRatio || '';
        const languageType = item.languageType || languageInfo.languageType;
        const languageCount = item.languageCount ?? languageInfo.languageCount;
        const correctSeason = seasonFromFilename(filename) ?? item.season ?? fileTags.season ?? null;
        const correctEpisode = item.episode ?? fileTags.episode ?? null;

        let dbRec = workingDoc;
        // Re-check by tmdbId in case meta search found a different record than initial lookup
        if (!dbRec && meta.tmdbId) {
          const tmdbCandidate = findCachedMovie({ tmdbId: String(meta.tmdbId), isSer });
          if (tmdbCandidate) { workingDoc = cloneMovieDoc(tmdbCandidate); dbRec = workingDoc; }
        }
        // Last resort: same-type title match. Do not key TV records by a later season year,
        // and never merge across conflicting parent years when TMDB metadata is absent.
        if (!dbRec && cleanTitle && !splitExistingIdentity) {
          const titleCandidate = findCachedMovie({ title: cleanTitle, isSer });
          if (titleCandidate && (!parentYearHint || !titleCandidate.year || Math.abs(Number(titleCandidate.year) - Number(parentYearHint)) <= 2)) {
            workingDoc = cloneMovieDoc(titleCandidate);
            dbRec = workingDoc;
          }
        }

        // A multi-title message may already have been imported before the splitter existed.
        // Move the exact URL off any wrong TMDB record once its intended identity is verified.
        if (verifiedIdentity) {
          const matchingDocIds = [...(docsByUrl.get(finalUrl) || [])];
          for (const docId of matchingDocIds) {
            if (dbRec && docId === String(dbRec._id)) continue;
            const origDoc = misplacedDirty.get(docId) || docsById.get(docId);
            if (!origDoc || String(origDoc.tmdbId || '') === verifiedIdentity) continue;
            const misplacedRecord = misplacedDirty.has(docId) ? origDoc : cloneMovieDoc(origDoc);
            if (!removeExactDownloadUrlFromRecord(misplacedRecord, finalUrl)) continue;
            recomputeAggregates(misplacedRecord);
            unindexMovieUrl(finalUrl, docId);
            misplacedDirty.set(docId, misplacedRecord);
            pendingLogs.push('[MOVE] Removed misassigned source URL from "' + misplacedRecord.title +
              '" (TMDB ' + (misplacedRecord.tmdbId || 'none') + ') for verified "' +
              (meta.title || cleanTitle) + '" (TMDB ' + verifiedIdentity + ').');
          }
        }

        const newDl = {
          quality, size, filename, language, codec, hdr, audio, source, container, bitDepth, audioChannels, audioTracks,
          sourceChannelId: item.sourceChannelId || null,
          sourceChannelIds: Array.isArray(item.sourceChannelIds) && item.sourceChannelIds.length
            ? item.sourceChannelIds.slice(0, 20) : (item.sourceChannelId ? [Number(item.sourceChannelId)] : []),
          sourceChannelTitle: item.sourceChannelTitle || '',
          sourceMessageIds: Array.isArray(item.sourceMessageIds) && item.sourceMessageIds.length
            ? item.sourceMessageIds.slice(0, 20) : (item.messageId ? [Number(item.messageId)] : []),
          sourceAccounts: Array.isArray(item.sourceAccounts) && item.sourceAccounts.length
            ? item.sourceAccounts.slice(0, 2) : (item.sourceAccount ? [String(item.sourceAccount)] : []),
          sourceGroupedId: item.sourceGroupedId || '',
          sourceGroupedIds: Array.isArray(item.sourceGroupedIds) && item.sourceGroupedIds.length
            ? item.sourceGroupedIds.slice(0, 20) : (item.sourceGroupedId ? [String(item.sourceGroupedId)] : []),
          mediaFileName: item.mediaFileName || '',
          mediaMimeType: item.mediaMimeType || '',
          mediaType: item.mediaType || '',
          mediaSizeBytes: Number(item.mediaSizeBytes) || null,
          mediaSizeLabel: item.mediaSizeLabel || '',
          mediaDurationSeconds: Number(item.mediaDurationSeconds) || null,
          mediaWidth: Number(item.mediaWidth) || null,
          mediaHeight: Number(item.mediaHeight) || null,
          isRepack, releaseType, isIMAX, aspectRatio, languageType, languageCount, languages,
          sourceDate: item.date || '',
          fileYear: item.fileYear || extractYear([filename]) || null,
          season: correctSeason, episode: correctEpisode,
          isSeasonPack: !!(item.isSeasonPack || rep.isSeasonPack),
          seasonStart: item.seasonStart ?? rep.seasonStart ?? null,
          seasonEnd: item.seasonEnd ?? rep.seasonEnd ?? null,
          links: [{ host, url: finalUrl, isFast: /gdflix|hubcloud|gdlink|tmbcloud|filepress|filebee|drivenext|appdrive/i.test(finalUrl) }],
        };

        if (dbRec) {
          const sameResourceUrl = (u1, u2) => {
            const a = String(u1 || '').trim().replace(/^http:\/\//i, 'https://').replace(/\/$/, '').toLowerCase();
            const b = String(u2 || '').trim().replace(/^http:\/\//i, 'https://').replace(/\/$/, '').toLowerCase();
            if (!a || !b) return false;
            if (a === b) return true;
            try {
              const pa = new URL(a);
              const pb = new URL(b);
              const ha = detectHost(a);
              const hb = detectHost(b);
              return ha !== 'Download' && ha === hb && pa.pathname === pb.pathname && pa.search === pb.search;
            } catch (_) {
              return false;
            }
          };
          const langSig = (langStr, fnStr) => classifyLanguages(langStr || '', fnStr || '')
            .languages.slice().sort().join('|');
          const newLangSig = langSig(language, filename);

          const duplicateDownloadIndex = dbRec.downloads?.findIndex(d => d.links?.some(l => sameResourceUrl(l.url, finalUrl))) ?? -1;
          if (duplicateDownloadIndex >= 0) {
            const trustedSet = buildTrustedMetadataUpdate(dbRec, Object.assign({}, verifiedTmdbMeta, { imdbId: (verifiedTmdbMeta && verifiedTmdbMeta.imdbId) || meta.imdbId || '' }), correctSeason || rep.season || null);
            if (Object.keys(trustedSet).length && applyFieldSet(dbRec, trustedSet)) {
              recomputeAggregates(dbRec);
              workingDirty = true;
            }
            const duplicateLanguages = [...new Set([...(dbRec.downloads[duplicateDownloadIndex]?.languages || []), ...(item.languages || [])])].slice(0, 12);
            if (JSON.stringify(duplicateLanguages) !== JSON.stringify(dbRec.downloads[duplicateDownloadIndex]?.languages || [])) {
              dbRec.downloads[duplicateDownloadIndex].languages = duplicateLanguages;
              workingDirty = true;
            }
            const savedTracks = dbRec.downloads[duplicateDownloadIndex]?.audioTracks;
            if (audioTracks.length >= 2 && (!Array.isArray(savedTracks) || savedTracks.length < 2)) {
              dbRec.downloads[duplicateDownloadIndex].audioTracks = audioTracks;
              workingDirty = true;
            }
            const duplicateDownload = dbRec.downloads[duplicateDownloadIndex] || {};
            for (const field of ['sourceChannelId', 'sourceChannelTitle', 'sourceGroupedId', 'mediaFileName', 'mediaMimeType', 'mediaType', 'mediaSizeBytes', 'mediaSizeLabel', 'mediaDurationSeconds', 'mediaWidth', 'mediaHeight']) {
              if ((duplicateDownload[field] == null || duplicateDownload[field] === '') && newDl[field] != null && newDl[field] !== '') {
                duplicateDownload[field] = newDl[field];
                workingDirty = true;
              }
            }
            for (const field of ['sourceMessageIds', 'sourceChannelIds', 'sourceAccounts', 'sourceGroupedIds']) {
              const mergedValues = [...new Set([
                ...(Array.isArray(duplicateDownload[field]) ? duplicateDownload[field] : []),
                ...(Array.isArray(newDl[field]) ? newDl[field] : []),
              ])].slice(0, 20);
              if (JSON.stringify(mergedValues) !== JSON.stringify(duplicateDownload[field] || [])) {
                duplicateDownload[field] = mergedValues;
                workingDirty = true;
              }
            }
            const savedPackDownload = dbRec.downloads[duplicateDownloadIndex] || {};
            for (const field of ['isSeasonPack', 'seasonStart', 'seasonEnd']) {
              if (newDl[field] != null && newDl[field] !== false && !savedPackDownload[field]) {
                savedPackDownload[field] = newDl[field];
                workingDirty = true;
              }
            }
            localSkipped++;
            continue;
          }
          const newMB = toMB(size);
          let matchedIdx = -1;
          for (let j = 0; j < dbRec.downloads.length; j++) {
            const ex = dbRec.downloads[j];

            // Series/anime: season+episode must match
            const seasOk = (finalType === 'series' || finalType === 'anime')
              ? (ex.season == correctSeason && ex.episode == correctEpisode)
              : true;
            if (!seasOk) continue;

            // Never merge distinct repacks, HDR formats, IMAX flags, or explicit language tracks.
            if (!!ex.isRepack !== !!newDl.isRepack) continue;
            if (String(ex.hdr || '') !== String(newDl.hdr || '')) continue;
            if (!!ex.isIMAX !== !!newDl.isIMAX) continue;
            const exLangSig = langSig(ex.language, ex.filename);
            if (exLangSig && newLangSig && exLangSig !== newLangSig) continue;

            // TIER 1 — Filename match: same .mkv/.mp4 name = definitely same file
            const exFn  = (ex.filename  || '').trim().toLowerCase();
            const newFn = filename.trim().toLowerCase();
            if (exFn && newFn && exFn === newFn) {
              matchedIdx = j; break;
            }

            const qualOk  = ex.quality === quality;
            const exMB    = toMB(ex.size);
            const bothKnown = newMB > 0 && exMB > 0;
            const pct       = bothKnown ? Math.abs(newMB - exMB) / Math.max(newMB, exMB) : 1;
            const sizeClose = bothKnown && pct < 0.05;
            const exCodec   = (ex.codec || '').toLowerCase().trim();
            const newCodec  = (codec    || '').toLowerCase().trim();
            const codecOk   = !exCodec || !newCodec || exCodec === newCodec;
            const exHostsInGroup = (ex.links || []).map(l => detectHost(l.url));
            const sameHostInEx = exHostsInGroup.includes(host);

            // TIER 2 — Quality + size + codec (+ compatible language, only merge same host when filename isn't a distinct encode)
            if (qualOk && sizeClose && codecOk && (!sameHostInEx || !exFn || !newFn)) {
              matchedIdx = j;
              if (language && language !== 'Multi' && (!ex.language || ex.language === 'Multi')) {
                ex.language = language;
              }
              break;
            }

            // TIER 3 — Quality + language + both sizes unknown + filename prefix matches
            const langNorm    = (s) => (s||'').toLowerCase().replace(/\s+/g,'');
            const langOk      = langNorm(ex.language) === langNorm(language);
            const bothUnknown = !size && !ex.size;
            const fnPrefixOk  = (() => {
              if (!exFn || !newFn) return false;
              const shorter = Math.min(exFn.length, newFn.length);
              if (shorter < 6) return false;
              let common = 0;
              while (common < shorter && exFn[common] === newFn[common]) common++;
              return common / shorter >= 0.6;
            })();
            if (qualOk && langOk && bothUnknown && fnPrefixOk) {
              matchedIdx = j; break;
            }

            // TIER 4 — Cross-host mirror merge only: add a new mirror host onto matching quality + size + codec slot
            const hostMatchNewMirror = qualOk && codecOk && !sameHostInEx;
            const sizeBracketOk = bothKnown ? sizeClose : (!size && !ex.size);
            if (hostMatchNewMirror && sizeBracketOk && (!exFn || !newFn || fnPrefixOk)) {
              matchedIdx = j; break;
            }
          }
          const metaSet = {};
          Object.assign(metaSet, buildTrustedMetadataUpdate(dbRec, Object.assign({}, verifiedTmdbMeta, { imdbId: (verifiedTmdbMeta && verifiedTmdbMeta.imdbId) || meta.imdbId || '' }), correctSeason || rep.season || null));
          if (!dbRec.backdrop       && meta.backdrop)       metaSet.backdrop       = meta.backdrop;
          if (!dbRec.releaseDate    && meta.releaseDate)    metaSet.releaseDate    = meta.releaseDate;
          if (!dbRec.poster         && meta.poster)         metaSet.poster         = meta.poster;
          if (!dbRec.posterFallback && meta.posterFallback) metaSet.posterFallback = meta.posterFallback;
          if (!dbRec.tmdbId         && meta.tmdbId)         metaSet.tmdbId         = meta.tmdbId;
          if (!dbRec.imdbId         && meta.imdbId)         metaSet.imdbId         = meta.imdbId;
          if (!dbRec.rating         && meta.rating)         metaSet.rating         = meta.rating;
          if (!dbRec.description    && meta.description)    metaSet.description    = meta.description;
          if (!dbRec.originalLanguage && meta.originalLanguage) metaSet.originalLanguage = meta.originalLanguage;
          if (meta.year && meta.releaseDate &&
              (!dbRec.tmdbId || !meta.tmdbId || String(dbRec.tmdbId) === String(meta.tmdbId)) &&
              Number(dbRec.year || 0) !== Number(meta.year)) metaSet.year = meta.year;
          if (!dbRec.duration && (meta.duration || item.duration || rep.duration)) metaSet.duration = meta.duration || item.duration || rep.duration;
          if (!dbRec.runtimeMinutes && (meta.runtimeMinutes || item.runtimeMinutes || rep.runtimeMinutes)) metaSet.runtimeMinutes = meta.runtimeMinutes || item.runtimeMinutes || rep.runtimeMinutes;
          if (!dbRec.certification && (meta.certification || item.certification || rep.certification)) metaSet.certification = meta.certification || item.certification || rep.certification;
          if (!dbRec.isIMAX && (meta.isIMAX || item.isIMAX)) metaSet.isIMAX = true;
          if (!dbRec.aspectRatio && (meta.aspectRatio || item.aspectRatio || rep.aspectRatio)) metaSet.aspectRatio = meta.aspectRatio || item.aspectRatio || rep.aspectRatio;
          if (!dbRec.languageType && (meta.languageType || item.languageType || rep.languageType)) metaSet.languageType = meta.languageType || item.languageType || rep.languageType;
          if (!dbRec.totalSeasons && meta.totalSeasons) metaSet.totalSeasons = meta.totalSeasons;
          if ((!dbRec.genre || !dbRec.genre.length) && meta.genre?.length) metaSet.genre = meta.genre;
          if (dbRec.type !== finalType) metaSet.type = finalType;
          if (rep.season && meta.seasonPoster && !dbRec.seasonPosters?.[`s${rep.season}`]) {
            metaSet[`seasonPosters.s${rep.season}`] = meta.seasonPoster;
          }
          const seasonNumberForYear = correctSeason || item.season || null;
          const seasonYear = (seasonNumberForYear === rep.season && meta.seasonYear) || newDl.fileYear;
          if (seasonNumberForYear && seasonYear &&
              Number(dbRec.seasonYears?.[`s${seasonNumberForYear}`] || 0) !== Number(seasonYear)) {
            metaSet[`seasonYears.s${seasonNumberForYear}`] = Number(seasonYear);
          }

          if (matchedIdx >= 0) {
            const matchedDownload = dbRec.downloads[matchedIdx] || {};
            for (const field of ['source', 'container', 'bitDepth', 'audioChannels', 'codec', 'hdr', 'audio', 'filename', 'fileYear', 'isIMAX', 'aspectRatio', 'languageType', 'languageCount', 'releaseType', 'sourceDate', 'isSeasonPack', 'seasonStart', 'seasonEnd', 'sourceChannelId', 'sourceChannelTitle', 'sourceGroupedId', 'mediaFileName', 'mediaMimeType', 'mediaType', 'mediaSizeBytes', 'mediaSizeLabel', 'mediaDurationSeconds', 'mediaWidth', 'mediaHeight']) {
              if (!matchedDownload[field] && newDl[field]) {
                metaSet[`downloads.${matchedIdx}.${field}`] = newDl[field];
              }
            }
            for (const field of ['sourceMessageIds', 'sourceChannelIds', 'sourceAccounts', 'sourceGroupedIds']) {
              const existingValues = Array.isArray(matchedDownload[field]) ? matchedDownload[field] : [];
              const mergedValues = [...new Set([...existingValues, ...(newDl[field] || [])])].slice(0, 20);
              if (JSON.stringify(mergedValues) !== JSON.stringify(existingValues)) {
                metaSet[`downloads.${matchedIdx}.${field}`] = mergedValues;
              }
            }
            const mergedLanguages = [...new Set([...(matchedDownload.languages || []), ...(newDl.languages || [])])].slice(0, 12);
            if (JSON.stringify(mergedLanguages) !== JSON.stringify(matchedDownload.languages || [])) {
              metaSet[`downloads.${matchedIdx}.languages`] = mergedLanguages;
            }
            if (newDl.audioTracks.length >= 2 && (!Array.isArray(matchedDownload.audioTracks) || matchedDownload.audioTracks.length < 2)) {
              metaSet[`downloads.${matchedIdx}.audioTracks`] = newDl.audioTracks;
            }
            if (dbRec.downloads[matchedIdx].language) {
              metaSet[`downloads.${matchedIdx}.language`] = dbRec.downloads[matchedIdx].language;
            }
            const contentLinkCap = (finalType === 'series' || finalType === 'anime') ? 250 : 60;
            const existLinks = dbRec.downloads[matchedIdx]?.links || [];
            // Skip only if the exact URL or exact provider file resource is already stored
            if (existLinks.some(l => sameResourceUrl(l.url, finalUrl))) { localSkipped++; continue; }
            const sameHostCount = existLinks.filter(l => detectHost(l.url) === host).length;
            const exFnMatched = (matchedDownload.filename || '').trim().toLowerCase();
            const newFnMatched = filename.trim().toLowerCase();
            // Keep up to 2 mirrors per host if URLs genuinely differ (e.g. rotated backup file IDs)
            if (sameHostCount >= 2 || (sameHostCount >= 1 && exFnMatched && exFnMatched === newFnMatched && sizesWithinFivePercent(newMB, toMB(matchedDownload.size)))) {
              // Still allow if same filename lacks another link ID? No, identical file & host backup capped at 2
              if (sameHostCount >= 2) { localSkipped++; continue; }
            }
            if (existLinks.length >= 10) { localSkipped++; continue; }
            const totalLinksInContent = dbRec.downloads.reduce((sum, d) => sum + (d.links?.length || 0), 0);
            if (totalLinksInContent >= contentLinkCap) { localSkipped++; continue; }

            applyFieldSet(dbRec, metaSet);
            if (!Array.isArray(dbRec.downloads[matchedIdx].links)) dbRec.downloads[matchedIdx].links = [];
            dbRec.downloads[matchedIdx].links.push(newDl.links[0]);
            recomputeAggregates(dbRec);
            workingDirty = true;
            pendingLogs.push(`[MERGED] ${dbRec.title} | ${quality} -> ${host}`);
            localUpdated++;
          } else {
            const contentLinkCap = (finalType === 'series' || finalType === 'anime') ? 250 : 60;
            const totalLinksInContent2 = dbRec.downloads.reduce((sum, d) => sum + (d.links?.length || 0), 0);
            if (totalLinksInContent2 >= contentLinkCap) { localSkipped++; continue; }
            applyFieldSet(dbRec, metaSet);
            dbRec.downloads.push(newDl);
            recomputeAggregates(dbRec);
            workingDirty = true;
            pendingLogs.push(`[UPDATED] ${dbRec.title} | ${quality} -> ${host}`);
            localUpdated++;
          }
          continue;
        }

        // Only languages actually present in our Telegram download records belong here.
        // Do not add TMDB/OMDb original_language: it may not be available in any download.
        const allLangsSet = [...new Set(
          String(language || '').split(',')
            .map(l => l.trim())
            .filter(l => l && !/^(?:single|dual|multi)(?:\s+audio)?$/i.test(l))
        )];
        const displayLang = allLangsSet.join(', ');
        const newMovieData = {
          title: meta.title, tmdbId: meta.tmdbId || '', imdbId: meta.imdbId || '',
          type: finalType, totalSeasons: meta.totalSeasons || 0,
          originalLanguage: meta.originalLanguage || '',
          description: meta.description || '',
          poster: meta.poster || '', posterFallback: meta.posterFallback || '',
          backdrop: meta.backdrop || '',
          seasonPosters: rep.season && meta.seasonPoster
            ? { [`s${rep.season}`]: meta.seasonPoster } : {},
          seasonYears: Object.fromEntries(group.items
            .filter(file => file.season && file.fileYear)
            .map(file => [`s${file.season}`, Number(file.fileYear)])),
          rating: meta.rating || 0, year: meta.year || rep.messageYear || (isSer ? null : (rep.year || item.year || null)),
          releaseDate: meta.releaseDate || '',
          genre: meta.genre || [], duration: meta.duration || item.duration || rep.duration || '',
          runtimeMinutes: meta.runtimeMinutes || item.runtimeMinutes || rep.runtimeMinutes || null,
          certification: meta.certification || item.certification || rep.certification || '',
          isIMAX: !!(meta.isIMAX || item.isIMAX), aspectRatio: meta.aspectRatio || item.aspectRatio || rep.aspectRatio || '',
          languageType: languageType || meta.languageType || '',
          quality, language: displayLang,
          formats: [quality].filter(Boolean),
          codecs: [],
          languages: allLangsSet,
          telegramMessageIds: [...new Set(
            (Array.isArray(item.sourceMessageIds) ? item.sourceMessageIds : [item.messageId])
              .map(Number).filter(Number.isSafeInteger)
          )],
          downloads: [newDl],
        };
        recomputeAggregates(newMovieData);
        workingDoc = newMovieData;
        workingIsNew = true;
        workingDirty = true;
        existing = newMovieData;
        localAdded++;
        pendingLogs.push(`[NEW] ${meta.title} (${meta.year || '?'}) | ${quality}${audio ? ' · '+audio : ''}${hdr ? ' · '+hdr : ''} -> ${host}`);
      }

      for (const [, misplacedDoc] of misplacedDirty) {
        await Movie.findByIdAndUpdate(misplacedDoc._id, {
          $set: {
            downloads: misplacedDoc.downloads,
            formats: misplacedDoc.formats,
            quality: misplacedDoc.quality,
            languages: misplacedDoc.languages,
            language: misplacedDoc.language,
            codecs: misplacedDoc.codecs,
            languageType: misplacedDoc.languageType,
          },
        });
        indexMovieDoc(misplacedDoc);
      }

      if (workingDoc && workingDirty) {
        if (workingIsNew) {
          try {
            const created = await Movie.create(workingDoc);
            const plainCreated = created && typeof created.toObject === 'function' ? created.toObject() : created;
            indexMovieDoc(plainCreated);
            added += localAdded;
            updated += localUpdated;
            skipped += localSkipped;
            for (const msg of pendingLogs) _emitter(msg);
          } catch (e) {
            _emitter(`[ERR] DB error "${meta.title}": ${e.message}`);
            skipped += localAdded + localUpdated + localSkipped;
          }
        } else {
          try {
            const setPayload = {
              title: workingDoc.title,
              tmdbId: workingDoc.tmdbId,
              imdbId: workingDoc.imdbId,
              type: workingDoc.type,
              totalSeasons: workingDoc.totalSeasons,
              originalLanguage: workingDoc.originalLanguage,
              description: workingDoc.description,
              poster: workingDoc.poster,
              posterFallback: workingDoc.posterFallback,
              backdrop: workingDoc.backdrop,
              seasonPosters: workingDoc.seasonPosters,
              seasonYears: workingDoc.seasonYears,
              rating: workingDoc.rating,
              year: workingDoc.year,
              releaseDate: workingDoc.releaseDate,
              genre: workingDoc.genre,
              duration: workingDoc.duration,
              runtimeMinutes: workingDoc.runtimeMinutes,
              certification: workingDoc.certification,
              isIMAX: workingDoc.isIMAX,
              aspectRatio: workingDoc.aspectRatio,
              languageType: workingDoc.languageType,
              quality: workingDoc.quality,
              language: workingDoc.language,
              formats: workingDoc.formats,
              codecs: workingDoc.codecs,
              languages: workingDoc.languages,
              telegramMessageIds: workingDoc.telegramMessageIds || [],
              downloads: workingDoc.downloads,
            };
            const saved = await Movie.findByIdAndUpdate(workingDoc._id, { $set: setPayload }, { new: true }).lean();
            indexMovieDoc(saved || workingDoc);
            added += localAdded;
            updated += localUpdated;
            skipped += localSkipped;
            for (const msg of pendingLogs) _emitter(msg);
          } catch (e) {
            _emitter(`[ERR] DB error "${meta.title}": ${e.message}`);
            skipped += localAdded + localUpdated + localSkipped;
          }
        }
      } else {
        skipped += localSkipped;
        for (const msg of pendingLogs) _emitter(msg);
      }
    });
  }

  const IMPORT_CONCURRENCY = Math.max(2, parseInt(process.env.IMPORT_CONCURRENCY || '10', 10) || 10);
  let gi = 0;
  const active2 = [];
  const batchDoneKeys = [];
  for (const entry of groupEntries) {
    if (isStopRequested()) { _emitter('\n[WARN] Import aborted by user stop request.'); break; }
    if (active2.length >= IMPORT_CONCURRENCY) await Promise.race(active2);
    const p = processGroup(entry).finally(() => {
      active2.splice(active2.indexOf(p), 1);
      batchDoneKeys.push(entry[0]);
      // Checkpoint: save every CHECKPOINT_EVERY groups
      if (batchDoneKeys.length % CHECKPOINT_EVERY === 0) saveCheckpoint(batchDoneKeys);
    });
    active2.push(p); gi++;
    // Emit [PROGRESS] every 25 groups so orchestrator UI can track
    if (gi % 25 === 0) _emitter(`[PROGRESS] ${gi}/${groupEntries.length}`);
  }
  await Promise.all(active2);
  saveCheckpoint(batchDoneKeys); // final checkpoint save
  _emitter(`   Importing: ${groupEntries.length}/${groupEntries.length} — Done!`);

  _emitter(`\n  ${C.green}[+] Added   : ${added}${C.reset}`);
  _emitter(`  ${C.cyan}[~] Updated : ${updated}${C.reset}`);
  _emitter(`  ${C.gray}[-] Skipped : ${skipped}${C.reset}`);
  if (noMeta) _emitter(`  ${C.yellow}[?] No meta : ${noMeta}${C.reset}`);
  // Clean checkpoint on full success
  try { if (fs.existsSync(CHECKPOINT_FILE)) fs.unlinkSync(CHECKPOINT_FILE); } catch(_) {}
  try {
    const PipelineCache = require('./models/PipelineCache');
    PipelineCache.deleteOne({ key: '_import_checkpoint' }).exec().catch(() => {});
  } catch(_) {}
}

// ─── Spawn child script — pipe output through _emitter for SSE streaming ──────
function runScript(scriptPath, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],  // pipe stdout+stderr → _emitter
    });

    const rl_out = require('readline').createInterface({ input: child.stdout });
    const rl_err = require('readline').createInterface({ input: child.stderr });
    rl_out.on('line', line => { if (line.trim()) _emitter(line); });
    rl_err.on('line', line => { if (line.trim()) _emitter(`ERROR: ${line}`); });

    child.on('close', code => code === 0 ? resolve() : reject(new Error(`Exit ${code}: ${path.basename(scriptPath)}`)));
    child.on('error', reject);
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN
// ═══════════════════════════════════════════════════════════════════════════
async function main(opts = {}) {
  // Support both CLI and require() usage
  // opts.noWipe, opts.noHeal, opts.noBypass, opts.resume, opts.concurrency, opts.importSrc, opts.emitter
  if (opts.emitter) _emitter = opts.emitter;
  const scope = String(opts.scope || (_argv.find(a => a.startsWith('--scope=')) || '').replace('--scope=', '') || 'all').trim().toLowerCase();
  const titleFilter = String(opts.titleFilter || (_argv.find(a => a.startsWith('--title-filter=')) || '').replace('--title-filter=', '') || '').trim().slice(0, 200);
  if (!['all', 'daily', 'title'].includes(scope)) throw new Error('Invalid scope. Use all, daily, or title.');
  if (scope === 'title' && titleFilter.length < 3) throw new Error('Title scope requires a title filter of at least 3 characters.');

  const FROM_MONGODB = opts.fromMongoDB !== undefined ? !!opts.fromMongoDB : _argv.includes('--from-mongodb');
  // MongoDB stays the source of truth. By default this importer preserves the
  // catalogue; --clean-catalogue explicitly clears Movie documents before
  // rebuilding them, while never deleting the ExtractedLink source collection.
  const CLEAN_CATALOGUE = FROM_MONGODB &&
    (opts.cleanCatalogue !== undefined ? !!opts.cleanCatalogue : _argv.includes('--clean-catalogue'));
  const RESUME      = opts.resume !== undefined ? !!opts.resume : _argv.includes('--resume');
  const requestedNoWipe = FROM_MONGODB ? !CLEAN_CATALOGUE : (opts.noWipe !== undefined ? !!opts.noWipe : _argv.includes('--no-wipe'));
  // Scoped imports and resume runs must never delete the existing catalogue.
  const NO_WIPE = requestedNoWipe || scope !== 'all' || RESUME;
  const NO_HEAL     = FROM_MONGODB ? true : (opts.noHeal !== undefined ? opts.noHeal : _argv.includes('--no-heal'));
  const NO_BYPASS   = FROM_MONGODB ? true : (opts.noBypass !== undefined ? opts.noBypass : _argv.includes('--no-bypass'));

  const CONCURRENCY = opts.concurrency || parseInt((_argv.find(a => a.startsWith('--concurrency=')) || '').replace('--concurrency=', '') || '3', 10);
  const IMPORT_SRC  = opts.importSrc  || (_argv.find(a => a.startsWith('--import-source=')) || '').replace('--import-source=', '') || null;
  const IS_STOP_REQUESTED = opts.isStopRequested || (() => false);

  if (FROM_MONGODB && IMPORT_SRC) {
    throw new Error('--from-mongodb cannot be combined with --import-source; choose one source.');
  }

  const t0 = Date.now();
  log(FROM_MONGODB ? 'XLOOP ─ DIRECT MONGODB IMPORT' : 'XLOOP ─ UNIFIED BYPASS + IMPORT PIPELINE');

  if (!TMDB_KEY) warn('TMDB_API_KEY not set — posters will be blank!');
  if (!process.env.MONGODB_URI) warn('MONGODB_URI not set — defaulting to localhost');

  // STEP 0.5: MongoDB connect (must happen BEFORE Wipe and Extract)
  sep();
  log('Connecting to MongoDB...');
  const MONGO_OPTS = {
    serverSelectionTimeoutMS: 15_000,
    connectTimeoutMS:         15_000,
    socketTimeoutMS:          60_000,
    heartbeatFrequencyMS:     10_000,
    family:                   4,
    maxPoolSize:              Math.max(12, (parseInt(process.env.IMPORT_CONCURRENCY || '10', 10) || 10) + 2),
    minPoolSize:              2,
    retryWrites:              true,
  };
  let mongoConnected = false;
  let intentionalDisconnect = false;
  if (mongoose.connection.readyState === 1) {
    mongoConnected = true;
    ok('MongoDB already connected');
  } else {
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/xloop', MONGO_OPTS);
        mongoConnected = true;
        break;
      } catch (err) {
        warn(`MongoDB connect attempt ${attempt}/5 failed: ${err.message}`);
        if (attempt < 5) { log(`Retrying in ${attempt * 5}s...`); await sleep(attempt * 5000); }
      }
    }
    if (!mongoConnected) { fail('Could not connect to MongoDB after 5 attempts. Aborting.'); throw new Error('MongoDB connection failed'); }
    mongoose.connection.on('disconnected', async () => {
      if (intentionalDisconnect) return;
      warn('MongoDB disconnected mid-run — attempting reconnect...');
      for (let i = 1; i <= 5; i++) {
        if (intentionalDisconnect) return;
        try { await sleep(i * 3000); if (intentionalDisconnect) return; await mongoose.connect(process.env.MONGODB_URI, MONGO_OPTS); log('MongoDB reconnected.'); break; }
        catch(_) { warn(`Reconnect attempt ${i}/5 failed`); }
      }
    });
    ok('MongoDB connected');
  }

  // Preflight before a destructive catalogue reset. Reuse the fetched rows
  // later so the source is verified before any Movie documents are removed.
  let preloadedMongoSourceLinks = null;
  if (FROM_MONGODB && CLEAN_CATALOGUE) {
    const ExtractedLink = require('./models/ExtractedLink');
    const { isAllowedTelegramDownloadUrl } = require('./utils/telegram-ingestion');
    preloadedMongoSourceLinks = await ExtractedLink.find({}).lean();
    const approvedSourceCount = preloadedMongoSourceLinks.filter(entry =>
      isAllowedTelegramDownloadUrl(entry && entry.url)
    ).length;
    if (!approvedSourceCount) {
      fail('Catalogue reset aborted: no approved GDFlix, HubCloud or TMBCloud source links were found. Existing catalogue was not changed.');
      throw new Error('No approved provider links found in MongoDB; catalogue reset aborted');
    }
    ok(`Preflight passed — ${approvedSourceCount} approved source links available; safe to rebuild catalogue.`);
  }

  // STEP 0: Defer full catalogue reset until source, scope and provider checks pass.
  sep();
  if (NO_WIPE) warn('STEP 0 — Preserving existing catalogue (no-wipe, scoped update, or resume).');
  else log('STEP 0 — Catalogue reset deferred until source preflight succeeds.');
  // STEP 1: Extract / load existing source
  sep();
  if (FROM_MONGODB) {
    log('STEP 1 — Reading existing approved links directly from MongoDB ExtractedLink...');
    try {
      const ExtractedLink = require('./models/ExtractedLink');
      const PipelineCache = require('./models/PipelineCache');
      const { isAllowedTelegramDownloadUrl } = require('./utils/telegram-ingestion');
      const storedLinks = preloadedMongoSourceLinks || await ExtractedLink.find({}).lean();
      if (!storedLinks.length) {
        fail('MongoDB ExtractedLink collection is empty. Nothing to import.');
        throw new Error('No extracted links found in MongoDB');
      }

      const approvedLinks = storedLinks.filter((entry) =>
        isAllowedTelegramDownloadUrl(entry && entry.url)
      );
      const rejectedCount = storedLinks.length - approvedLinks.length;
      if (!approvedLinks.length) {
        fail('No approved GDFlix, HubCloud or TMBCloud links found in MongoDB. Existing catalogue was preserved.');
        throw new Error('No approved provider links found in MongoDB');
      }

      const clean = approvedLinks.map(({ _id, __v, uploadBatch, createdAt, updatedAt, ...rest }) => rest);
      // Force-refresh the local working file from MongoDB; never trust an older
      // links_for_bypasser.json, telegram_export.json, or shortlinks report.
      fs.writeFileSync(LINKS_FILE, JSON.stringify(clean));
      ok(`Loaded ${clean.length} approved links directly from MongoDB (rejected ${rejectedCount} unsupported links).`);
      await PipelineCache.findOneAndUpdate(
        { key: 'extracted_links' },
        { $set: { count: storedLinks.length, 'data.count': storedLinks.length } },
        { upsert: false }
      );
    } catch (err) {
      if (/No extracted links found|No approved provider links/.test(err.message)) throw err;
      fail(`MongoDB import source read failed: ${err.message}`);
      throw err;
    }
  } else if (!IMPORT_SRC) {
    // Check if already-extracted links are in /tmp (same Lambda invocation as upload)
    if (fs.existsSync(LINKS_FILE)) {
      warn('STEP 1 — Using pre-extracted links_for_bypasser.json from /tmp');
    } else {
      log('STEP 1 — Checking MongoDB for pre-extracted links...');
      try {
        const ExtractedLink = require('./models/ExtractedLink');
        const PipelineCache = require('./models/PipelineCache');
        const linkCount = await ExtractedLink.countDocuments({});
        if (linkCount > 0) {
          // Load all links from ExtractedLink collection (saved by scrape-and-upload.js)
          const links = await ExtractedLink.find({}).lean();
          const clean = links.map(({ _id, __v, uploadBatch, createdAt, updatedAt, ...rest }) => rest);
          fs.writeFileSync(LINKS_FILE, JSON.stringify(clean));
          ok(`Loaded ${clean.length} pre-extracted links from MongoDB — skipping extraction step.`);
          // Re-sync the PipelineCache count in case it was reset by wipe
          await PipelineCache.findOneAndUpdate(
            { key: 'extracted_links' },
            { $set: { count: clean.length, 'data.count': clean.length } },
            { upsert: false }
          );
        } else if (fs.existsSync(EXPORT_FILE)) {
          // No DB links — parse raw export via the canonical telegram-ingestion engine
          // so array text_link entities, inline_keyboard URLs, title recovery, and provider
          // allowlists match scrape-and-upload.js and /api/scrape/save-extracted identically.
          log('STEP 1 — Parsing telegram_export.json via unified extraction engine...');
          const { extractTelegramLinks } = require('./utils/telegram-ingestion');
          const rawExport = JSON.parse(fs.readFileSync(EXPORT_FILE, 'utf8'));
          const messages  = Array.isArray(rawExport) ? rawExport
            : (rawExport.messages || rawExport.data || []);
          const account   = String(rawExport.sourceAccount || rawExport.account || '1');
          const result    = extractTelegramLinks(messages, account);
          const extracted = result.links.map(dl => ({ ...dl, isRepack: !!dl.isRepack }));
          fs.writeFileSync(LINKS_FILE, JSON.stringify(extracted));
          ok(`Extraction done — ${extracted.length} approved links from ${result.messages.length} unique messages → links_for_bypasser.json`);
        } else {
          // Try loading raw export from MongoDB PipelineCache
          const cached = await PipelineCache.findOne({ key: 'telegram_export' }).lean();
          if (cached && cached.data) {
            fs.writeFileSync(EXPORT_FILE, JSON.stringify(cached.data));
            log('STEP 1 — Loaded telegram_export.json from MongoDB cache. Re-run to parse.');
            fail('telegram_export.json restored from cache but no pre-extracted links found. Upload your export via scrape-and-upload.js first.');
            throw new Error('No export data found');
          } else {
            fail('No extracted links or telegram_export.json found. Run scrape-and-upload.js first.');
            throw new Error('No export data found');
          }
        }
      } catch (err) {
        if (err.message === 'No export data found') throw err;
        fail(`Pipeline step 1 failed: ${err.message}`);
        throw err;
      }
    }

  } else {
    warn(`STEP 1 — Using existing file: ${IMPORT_SRC}`);
  }
  // Merge all entries (direct + shortlinks from separate file)
  const sourceFile = IMPORT_SRC || LINKS_FILE;
  if (!fs.existsSync(sourceFile)) { fail(`Source file not found: ${sourceFile}`); throw new Error(`Source file not found: ${sourceFile}`); }
  let allEntries = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));

  // Pull in shortlinks from shortlinks_report.json
  if (!IMPORT_SRC && !FROM_MONGODB && fs.existsSync(SHORTLINKS_FILE)) {
    const shortlinkData = JSON.parse(fs.readFileSync(SHORTLINKS_FILE, 'utf8'));
    if (shortlinkData.length > 0) {
      log(`Merging ${shortlinkData.length} shortlinks from shortlinks_report.json`);
      const existingUrls = new Set(allEntries.map(e => e.url));
      allEntries = [...allEntries, ...shortlinkData.filter(e => !existingUrls.has(e.url))];
    }
  }

  const scopeResult = filterEntriesByScope(allEntries, { scope, titleFilter, timezone: 'Asia/Kolkata' });
  allEntries = scopeResult.entries;
  log(`[SCOPE] ${scope}: ${scopeResult.matched}/${scopeResult.total} entries selected` +
    (scopeResult.missingDate ? `; ${scopeResult.missingDate} entries skipped because Telegram message date was missing` : ''));
  if (!allEntries.length) throw new Error(`No entries matched scope "${scope}". Existing catalogue was not changed.`);

  const existingBypassed = !FROM_MONGODB && fs.existsSync(BYPASSED_FILE) ? JSON.parse(fs.readFileSync(BYPASSED_FILE, 'utf8')) : [];

  log(`Total entries: ${allEntries.length} | Direct: ${allEntries.filter(e => e.host !== 'Shortlink').length} | Shortlinks: ${allEntries.filter(e => e.host === 'Shortlink').length} | Prev bypassed: ${existingBypassed.length}`);

  // STEP 2: Bypass
  sep();
  if (FROM_MONGODB) log('MongoDB-only import mode: scraper, uploader, bypasser, and healer are disabled.');
  if (!NO_BYPASS) {
    log(`STEP 2 — Bypassing shortlinks (concurrency=${CONCURRENCY})...`);
    await phaseBypass(allEntries, existingBypassed, CONCURRENCY, IS_STOP_REQUESTED);
    ok('Bypass phase complete');
  } else {
    warn('STEP 2 — Bypass skipped (--no-bypass)');
    const bmap = new Map(existingBypassed.map(e => [e.url, e.bypassedUrl]));
    for (const e of allEntries) { if (!e.bypassedUrl && bmap.has(e.url)) e.bypassedUrl = bmap.get(e.url); }
  }

  const { isAllowedTelegramDownloadUrl } = require('./utils/telegram-ingestion');
  const beforeProviderFilter = allEntries.length;
  allEntries = allEntries.filter(entry => isAllowedTelegramDownloadUrl(entry?.bypassedUrl || entry?.url));
  if (!allEntries.length) throw new Error('No usable GDFlix, HubCloud or TMBCloud links remain after bypass/validation. Existing catalogue was not changed.');
  if (allEntries.length < beforeProviderFilter) warn(`[PREFLIGHT] Excluded ${beforeProviderFilter - allEntries.length} unresolved or unsupported links.`);
  if (IS_STOP_REQUESTED()) throw new Error('Pipeline stopped before catalogue import; existing catalogue was not changed.');

  // STEP 3: Legacy DB Connection Step (Moved to top)
  sep();
  log('STEP 3 — MongoDB connection verified.');

  // STEP 4: Import
  sep();
  if (!NO_WIPE) {
    log('STEP 0 — Source preflight passed. Replacing the Movie catalogue now...');
    const r = await Movie.deleteMany({});
    ok(`Catalogue reset complete — removed ${r.deletedCount} Movie records; ExtractedLink source preserved.`);
  }
  log(`STEP 4 — Importing ${allEntries.length} approved entries → MongoDB...`);

  // Save metadata to PipelineCache so Skip Scraper knows data is available.
  // NOTE: do NOT save data:allEntries — 47k+ entries would exceed MongoDB's 16MB doc limit.
  // The actual links are stored in the ExtractedLink collection (one doc per link).
  try {
    const PipelineCache = require('./models/PipelineCache');
    await PipelineCache.findOneAndUpdate(
      { key: 'bypassed_links' },
      { key: 'bypassed_links', data: { count: allEntries.length }, count: allEntries.length, savedAt: new Date() },
      { upsert: true, new: true }
    );
    log(`[SAVE] Saved ${allEntries.length} entries metadata to MongoDB cache (for Skip Scraper)`);
  } catch (cacheErr) {
    warn(`Cache save failed (non-fatal): ${cacheErr.message}`);
  }

  await phaseImport(allEntries, RESUME, IS_STOP_REQUESTED);
  ok('Import complete');
  intentionalDisconnect = true;
  try { await mongoose.disconnect(); } catch(_) {}

  // STEP 5: Heal
  sep();
  if (!NO_HEAL && !IS_STOP_REQUESTED()) {
    log('STEP 5 — Healing remaining metadata gaps...');
    await runScript(path.join(ROOT, 'heal_db.js'));
    ok('Healing complete');
  } else {
    warn('STEP 5 — Skipping healer (--no-heal)');
  }

  sep();
  const s = Math.round((Date.now() - t0) / 1000);
  ok(`[DONE] Pipeline complete in ${Math.floor(s/60)}m ${s%60}s`);
}

// ── When run directly from CLI ────────────────────────────────────────────────
if (IS_MAIN) {
  main()
    .then(() => process.exit(0))
    .catch(e => { fail(`Pipeline failed: ${e.message}`); process.exit(1); });
}

// ── When require()'d by orchestrator route ────────────────────────────────────
module.exports = { runPipeline: main, searchTMDB, searchOMDB, searchGoogleImage, fetchWithRetry, toMB, detectCodecLocal, seasonFromFilename, recomputeAggregates, shouldSplitMetadataIdentity, buildTrustedMetadataUpdate, removeExactDownloadUrlFromRecord };
// TMDB SEARCH  —  Multi-Algorithm Title-Candidate Cascade
// ═════════════════════════════════════════════════════════════════════════
// Each of the 12 algorithms produces a different title variant.
// TMDB is tried with each variant in order until a confident match is found.
// Phase 1 = strict thresholds. Phase 2 = relaxed thresholds (same candidates).
// ═════════════════════════════════════════════════════════════════════════
// ─────────────────────────────────────────────────────────────────────────
// Shared 14-algorithm metadata engine. Includes TMDB/IMDb ID fast paths,
// confidence scoring, relaxed title candidates, and season poster lookup.
// ─────────────────────────────────────────────────────────────────────────
async function searchTMDB(title, year, isSeries, season, msgDate, imdbId, tmdbIdHint, yearHints = [], seasonYearHints = [], extraOptions = {}) {
  if (!TMDB_KEY) return null;
  const searchOpts = {
    tmdbKey: TMDB_KEY,
    emitter: _emitter,
    yearHints,
    seasonYearHints,
    messageYear: extraOptions && Object.prototype.hasOwnProperty.call(extraOptions, 'messageYear')
      ? extraOptions.messageYear
      : null,
    ...(extraOptions && Array.isArray(extraOptions.alternateTitles) ? { alternateTitles: extraOptions.alternateTitles } : {}),
  };
  return sharedMetadataSearch.searchTMDB(
    title, year, isSeries, season, msgDate, imdbId, tmdbIdHint,
    searchOpts
  );
}
