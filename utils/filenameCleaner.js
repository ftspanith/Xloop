'use strict';

/**
 * utils/filenameCleaner.js
 * Canonical Movie Filename Cleaner + XLOOP JSON Generator.
 * Shared across /api/scrape/filename-cleaner, admin Quick Paste/Smart Add, and tests.
 */

const {
  stripEmojis,
  cleanTitleForApi,
  extractYear,
  extractSeasonEpisode,
  normalizeQuality,
  detectDetailedSource,
  detectSource,
  detectHDR,
  detectCodec,
  extractAudio,
  extractAudioBitrate,
  detectAudioChannels,
  extractVideoVariants,
  extractSize,
  detectAllLanguages,
  classifyLanguages,
  detectHost,
  classifyUrl,
  isJunkTitle,
  isGenericTitleCandidate,
  parseMessageBlock,
  splitMultiTitleMessage,
} = require('./parser');

const { normalizeReleaseFilename } = require('./filename-normalizer');

const { normalizeTelegramUrl, isJunkTelegramUrl } = require('./telegram-ingestion');

// Preserve original spacing/units for exact supplied size ("51.33 GB", "3.6 GB", "1016.47 MB")
function extractExactSize(str) {
  if (!str) return '';
  const size = extractSize(str);
  if (!size) return '';
  return size.replace(/([0-9])(TB|GB|MB|KB)$/i, '$1 $2');
}

// Map internal parser codec label -> XLOOP cleaner display label ("H.264" -> "AVC")
function toCleanerCodec(rawFn, detectedCodec) {
  const c = detectedCodec || detectCodec(rawFn);
  if (!c || c === 'Other') return '';
  if (c === 'H.264') return 'AVC';
  return c;
}

// Map internal parser audio label -> cleaner display label ("EAC3" -> "DDP", "EAC3 Atmos" -> "DDP Atmos")
function toCleanerAudioCodec(codec) {
  if (!codec) return '';
  return String(codec)
    .replace(/EAC3\s*JOC/ig, 'DDP JOC')
    .replace(/EAC3/ig, 'DDP')
    .replace(/\s+/g, ' ')
    .trim();
}

// Extract clean audio spec from a filename, handling multi-track brackets like
// "[Hindi AAC 2.0 + English DDP 5.1]" or "[English (DDP 5.1 ~ 192Kbps)]".
function buildCleanerAudioDetails(raw) {
  const bracketMatches = raw.match(/\[([^\]]+)\]/g) || [];
  const multiTrackParts = [];

  for (const bracket of bracketMatches) {
    const inner = bracket.slice(1, -1);
    if (!inner.includes('+')) continue;
    const segments = inner.split('+').map(s => s.trim()).filter(Boolean);
    const segmentSpecs = [];
    for (const seg of segments) {
      const aCodec = toCleanerAudioCodec(extractAudio(seg));
      if (!aCodec) continue;
      const aChan = detectAudioChannels(seg) || '';
      const aRate = extractAudioBitrate(seg) || '';
      const spec = [aCodec, aChan, aRate].filter(Boolean).join(' ').trim();
      if (spec) segmentSpecs.push(spec);
    }
    if (segmentSpecs.length >= 2) {
      for (const spec of [...new Set(segmentSpecs)]) {
        if (!multiTrackParts.includes(spec)) multiTrackParts.push(spec);
      }
    }
  }

  if (multiTrackParts.length >= 2) {
    return multiTrackParts.join(' + ');
  }

  const audio = toCleanerAudioCodec(extractAudio(raw));
  const channels = detectAudioChannels(raw) || '';
  const bitrate = extractAudioBitrate(raw) || '';

  if (!audio) return '';
  const parts = [audio];
  if (channels && !audio.includes(channels)) parts.push(channels);
  if (bitrate) parts.push(bitrate);
  return parts.join(' ').trim();
}

// Check if raw filename explicitly contains a quality token (avoid inventing "HD" when missing)
function detectExplicitQuality(raw) {
  const value = String(raw || '');
  // The cleaner stores resolution in `quality` and source in `source`; parser
  // metadata may have a combined BluRay/REMUX tier for catalogue aggregation.
  if (/(?:4320P|7680X4320|(?<![A-Z0-9])8K\b)/i.test(value)) return '8K';
  if (/(?:2160P|3840X2160|(?<![A-Z0-9])4K\b|\bUHD\b)/i.test(value)) return '4K';
  if (/(?:1440P|2560X1440|(?<![A-Z0-9])2K\b|\bQHD\b)/i.test(value)) return '1440p';
  if (/(?:1080P|1920X1080)/i.test(value)) return '1080p';
  if (/(?:720P|1280X720)/i.test(value)) return '720p';
  if (/(?:576P|720X576)/i.test(value)) return '576p';
  if (/(?:540P|960X540)/i.test(value)) return '540p';
  if (/(?:480P|854X480|720X480)/i.test(value)) return '480p';
  if (/(?:360P|640X360)/i.test(value)) return '360p';
  if (/(?:240P|426X240)/i.test(value)) return '240p';
  const q = normalizeQuality(value);
  if (q && q !== 'HD' && !/BluRay/i.test(q)) return q;
  if (/\bHD\b/i.test(value)) return 'HD';
  return '';
}

function normalizeCleanerHost(url) {
  const rawHost = detectHost(url) || classifyUrl(url) || 'Download';
  if (rawHost === 'GDFlix' || rawHost === 'GDLink') return 'GDFLix';
  return rawHost;
}

/**
 * Clean a single movie/series version entry and generate both cleaned filename and XLOOP JSON.
 * @param {object} entry { filename, size?, urls?, fallbackTitle?, fallbackYear?, isFast? }
 */
function cleanEntry(entry = {}) {
  const raw = normalizeReleaseFilename(stripEmojis(String(entry.filename || '').trim()));
  const rawSize = String(entry.size || '').trim();
  const urls = Array.isArray(entry.urls)
    ? [...new Set(entry.urls.map(u => String(u || '').trim()).filter(Boolean))]
    : [];

  if (!raw) return null;

  // Title + Year + Series S/E
  const year = extractYear([raw]) || (entry.fallbackYear ? Number(entry.fallbackYear) : null) || null;
  let title = cleanTitleForApi(raw, year);
  const validPrimary = title && (title.length >= 2 || (year && /^[A-Z]$/i.test(title))) && !isJunkTitle(title, year, true) && !isGenericTitleCandidate(title);
  if (!validPrimary) {
    const fb = entry.fallbackTitle ? cleanTitleForApi(entry.fallbackTitle, year) : '';
    if (fb && (fb.length >= 2 || (year && /^[A-Z]$/i.test(fb))) && !isJunkTitle(fb, year, true) && !isGenericTitleCandidate(fb)) {
      title = fb;
    } else {
      title = raw.replace(/\.(?:mkv|mp4|avi|mov|m2ts|ts|webm|iso)$/i, '').replace(/[._]+/g, ' ').trim();
    }
  }

  const { season, episode } = extractSeasonEpisode(raw);
  const seTag = season != null
    ? `S${String(season).padStart(2, '0')}${episode != null ? `E${String(episode).padStart(2, '0')}` : ''}`
    : '';

  const quality = detectExplicitQuality(raw);
  const source = detectDetailedSource(raw) || detectSource(raw) || '';
  const hdr = detectHDR(raw) || '';
  const codec = toCleanerCodec(raw);
  const audio = buildCleanerAudioDetails(raw);
  const variants = extractVideoVariants(raw);

  // Size: exact supplied size takes precedence, otherwise extract preserving whitespace
  const size = rawSize || extractExactSize(raw) || '';

  // Languages
  const langList = detectAllLanguages(raw).filter(l => l && l !== 'Multi');
  const { languageType } = classifyLanguages(langList, raw);
  const isMulti = languageType === 'Multi' || languageType === 'Dual' || langList.length >= 2;
  const jsonLanguage = isMulti ? 'MULTi' : (langList[0] || '');
  const filenameLanguage = langList.length >= 2
    ? langList.join(' + ')
    : isMulti
      ? 'MULTi'
      : (langList[0] || '');

  // Other meaningful details in spec order (only include when explicitly supplied)
  const otherDetails = [];
  if (variants.isIMAX) otherDetails.push('IMAX');
  if (variants.isOpenMatte) otherDetails.push('Open Matte');
  if (variants.isHybrid) otherDetails.push('Hybrid');
  if (variants.isRemastered) otherDetails.push('Remastered');
  if (variants.isDirectorsCut) otherDetails.push("Director's Cut");
  else if (variants.isExtended) otherDetails.push('Extended');
  if (variants.isUnrated) otherDetails.push('Unrated');
  else if (variants.isUncut) otherDetails.push('Uncut');
  if (variants.isRepack) otherDetails.push('REPACK');
  else if (variants.isProper) otherDetails.push('PROPER');
  if (variants.is3D) otherDetails.push('3D');
  if (variants.fps) otherDetails.push(variants.fps);
  if (variants.bitDepth) otherDetails.push(variants.bitDepth.replace('-', ''));

  // Reconstruct cleaned filename in exact spec order:
  // Movie Title (Year) [SxxExx] Resolution Source HDR/Other Details [Language Audio Details] ESub Video Codec.mkv
  const parts = [title];
  if (year) parts.push(`(${year})`);
  if (seTag) parts.push(seTag);
  if (quality) parts.push(quality);
  if (source) parts.push(source);
  if (hdr) parts.push(hdr);
  for (const det of otherDetails) parts.push(det);

  if (filenameLanguage && audio) {
    parts.push(`[${filenameLanguage} (${audio})]`);
  } else if (filenameLanguage) {
    parts.push(`[${filenameLanguage}]`);
  } else if (audio) {
    parts.push(`[${audio}]`);
  }

  if (variants.subtitles) parts.push(variants.subtitles);
  if (codec) parts.push(codec);

  const cleanedFilename = parts.join(' ').replace(/\s+/g, ' ').trim() + '.mkv';

  // Links
  const links = urls.map(url => ({
    host: normalizeCleanerHost(url),
    url: normalizeTelegramUrl(url) || url,
    isFast: typeof entry.isFast === 'boolean' ? entry.isFast : false,
  }));

  // Exact JSON schema — never invent missing values, omit HDR (and other absent fields) cleanly
  const jsonEntry = {};
  if (quality) jsonEntry.quality = quality;
  if (size) jsonEntry.size = size;
  if (jsonLanguage) jsonEntry.language = jsonLanguage;
  if (source) jsonEntry.source = source;
  if (hdr) jsonEntry.hdr = hdr;
  if (codec) jsonEntry.codec = codec;
  if (audio) jsonEntry.audio = audio;
  jsonEntry.links = links;

  return {
    title,
    year,
    season,
    episode,
    cleanedFilename,
    jsonEntry,
  };
}

function buildDetectedItemsFromResults(results) {
  const grouped = new Map();
  for (const r of (results || [])) {
    if (!r || !r.title) continue;
    const type = r.season != null || r.episode != null ? 'series' : 'movie';
    const key = `${r.title.toLowerCase()}|${r.year || ''}|${type}`;
    if (!grouped.has(key)) {
      grouped.set(key, { title: r.title, year: r.year || null, contentType: type, fileCount: 0 });
    }
    grouped.get(key).fileCount++;
  }
  return [...grouped.values()];
}

function buildCleanerOutput({ title = '', year = null, contentType = 'movie', results = [], detectedItems = null }) {
  const cleanedFilenames = results.map(r => r.cleanedFilename);
  const json = results.map(r => r.jsonEntry);
  const summaryItems = Array.isArray(detectedItems) && detectedItems.length
    ? detectedItems
    : buildDetectedItemsFromResults(results);
  const markdownOutput = [
    'Cleaned File Titles',
    '```text',
    ...cleanedFilenames,
    '```',
    '',
    'JSON',
    '```json',
    JSON.stringify(json, null, 2),
    '```',
  ].join('\n');

  return {
    title,
    year,
    contentType,
    isMultiTitle: summaryItems.length > 1,
    detectedItems: summaryItems,
    cleanedFilenames,
    json,
    markdownOutput,
  };
}

/**
 * Parse raw Telegram/pasted text into cleaned filenames + XLOOP JSON array.
 * Handles multi-variant messages, size lines, blockquotes, markdown links,
 * multiple URLs per file, and even filename-only lists without URLs.
 */
function cleanRawText(rawText) {
  const input = String(rawText || '').trim();
  if (!input) {
    return buildCleanerOutput({ title: '', year: null, contentType: 'movie', results: [], detectedItems: [] });
  }

  const blocks = splitMultiTitleMessage(input);
  const results = [];
  const detectedItems = [];
  let topTitle = '';
  let topYear = null;
  let contentType = 'movie';

  for (const block of blocks) {
    const parsed = parseMessageBlock(block);
    if (parsed && Array.isArray(parsed.downloads) && parsed.downloads.length) {
      if (!topTitle && parsed.title) topTitle = parsed.title;
      if (!topYear && parsed.year) topYear = parsed.year;
      if (parsed.contentType && parsed.contentType !== 'movie') contentType = parsed.contentType;
      detectedItems.push({
        title: parsed.title || '',
        year: parsed.year || null,
        contentType: parsed.contentType || 'movie',
        fileCount: parsed.downloads.length,
      });

      // Also locate original size substrings from the block so exact formatting like "3.6 GB" isn't squished if possible
      const rawLines = block.split('\n').map(l => l.trim()).filter(Boolean);

      for (const dl of parsed.downloads) {
        const rawFn = dl.filename || parsed.rawTitle || parsed.title || '';
        const urls = (dl.links || []).map(l => l.url).filter(Boolean);
        const dlSizeNorm = String(dl.size || '').replace(/\s+/g, '').toUpperCase();
        const urlIdx = urls.length ? rawLines.findIndex(l => l.includes(urls[0])) : -1;
        const nearUrlLines = urlIdx > 0 ? rawLines.slice(Math.max(0, urlIdx - 3), urlIdx).reverse() : [];
        // Match full filename (never a short prefix) and prefer exact size/adjacent URL context
        const exactLine =
          rawLines.find(l => rawFn.length >= 8 && l.includes(rawFn) && (!dlSizeNorm || extractExactSize(l).replace(/\s+/g, '').toUpperCase() === dlSizeNorm)) ||
          rawLines.find(l => rawFn.length >= 8 && l.includes(rawFn)) ||
          nearUrlLines.find(l => extractExactSize(l)) ||
          '';
        let exactSize = extractExactSize(exactLine) || extractExactSize(rawFn);
        if (!exactSize && dl.size) {
          exactSize = String(dl.size).replace(/(\d)([KMGT]B)$/i, '$1 $2');
        }

        const cleaned = cleanEntry({
          filename: rawFn,
          size: exactSize,
          urls,
          fallbackTitle: parsed.title,
          fallbackYear: parsed.year,
        });
        if (cleaned) results.push(cleaned);
      }
      continue;
    }

    // Fallback when user pastes filenames + optional URLs that parseMessageBlock couldn't pair (e.g. filenames with NO URLs)
    const lines = block.split('\n').map(l => stripEmojis(l).trim()).filter(Boolean);
    const URL_RE = /^[>\u2022•●▸►\-–—*]*\s*(https?:\/\/\S+)/i;
    const FILE_HINT_RE = /\.(?:mkv|mp4|avi|mov|m2ts|ts|webm|iso)\b|\b(?:4320p|2160p|1440p|1080p|720p|480p|4K|UHD|WEB[-.\s]?DL|BluRay|Blu-?Ray|REMUX|WEBRip|HEVC|x26[45])\b/i;

    let headingTitle = '';
    let headingYear = null;
    let curFile = '';
    let curSize = '';
    let curUrls = [];

    const flush = () => {
      if (!curFile) return;
      const cleaned = cleanEntry({
        filename: curFile,
        size: curSize,
        urls: curUrls,
        fallbackTitle: headingTitle,
        fallbackYear: headingYear,
      });
      if (cleaned) {
        if (!topTitle && cleaned.title) topTitle = cleaned.title;
        if (!topYear && cleaned.year) topYear = cleaned.year;
        results.push(cleaned);
      }
      curFile = '';
      curSize = '';
      curUrls = [];
    };

    for (const line of lines) {
      const um = line.match(URL_RE);
      if (um) {
        const u = um[1].replace(/[)>\],;'"]+$/, '');
        if (!isJunkTelegramUrl(u)) curUrls.push(u);
        continue;
      }
      const lineSize = extractExactSize(line);
      const isPureSizeLine = lineSize && line.replace(/\b(?:file\s*)?size\b/ig, '').replace(/[\[\]():\-|\s.,\dKMGTiB]/gi, '').length === 0;
      if (isPureSizeLine) {
        if (!curSize) curSize = lineSize;
        continue;
      }
      if (FILE_HINT_RE.test(line)) {
        flush();
        curFile = line;
        curSize = lineSize || '';
      } else if (!curFile && !headingTitle && !isJunkTitle(line)) {
        const ct = cleanTitleForApi(line);
        if (ct && ct.length >= 2 && !isJunkTitle(ct) && !isGenericTitleCandidate(ct)) {
          headingTitle = line;
          headingYear = extractYear([line]);
        }
      }
    }
    flush();
  }

  if (!topTitle && results[0]) topTitle = results[0].title;
  if (!topYear && results[0]) topYear = results[0].year;

  return buildCleanerOutput({
    title: topTitle,
    year: topYear,
    contentType,
    results,
    detectedItems,
  });
}

/**
 * Clean a list of structured entries ({ filename, size?, urls? }).
 */
function cleanEntries(entries = []) {
  const results = [];
  let topTitle = '';
  let topYear = null;
  let contentType = 'movie';

  for (const entry of (Array.isArray(entries) ? entries : [])) {
    const cleaned = cleanEntry(entry);
    if (!cleaned) continue;
    if (!topTitle && cleaned.title) topTitle = cleaned.title;
    if (!topYear && cleaned.year) topYear = cleaned.year;
    if (cleaned.season != null || cleaned.episode != null) contentType = 'series';
    results.push(cleaned);
  }

  return buildCleanerOutput({
    title: topTitle,
    year: topYear,
    contentType,
    results,
  });
}

module.exports = {
  cleanEntry,
  cleanEntries,
  cleanRawText,
  extractExactSize,
  toCleanerCodec,
  toCleanerAudioCodec,
  normalizeCleanerHost,
};
