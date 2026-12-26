'use strict';

const axios = require('axios');
const cheerio = require('cheerio');
const {
  classifyUrl,
  cleanTitleForApi,
  isGenericTitleCandidate,
  normalizeReleaseFilename,
  normalizeQuality,
  extractSize,
  sanitizeExtractedSize,
  detectCodec,
  detectHDR,
  extractAudio,
  detectAllLanguages,
  classifyLanguages,
  detectSource,
  detectContainer,
  detectBitDepth,
  detectAudioChannels,
  detectReleaseMetadata,
  extractMediaMetadata,
  extractSeasonEpisode,
  detectSeasonPack,
  extractYear,
  isKnownProviderHost,
} = require('./parser');
const { normalizeTelegramUrl, isAllowedTelegramDownloadUrl } = require('./telegram-ingestion');

const PACK_PATH_RE = /^\/pack\/[A-Za-z0-9_-]+\/?$/i;
const FILE_PATH_RE = /^\/file\/[A-Za-z0-9_-]+\/?$/i;
const ROW_SELECTOR = 'tr, li, article, .file-item, .episode-item, .download-item, .pack-item, .list-group-item, .card';

function asSafeProviderUrl(value, baseUrl = '') {
  let url;
  try { url = new URL(String(value || '').trim(), baseUrl || undefined); }
  catch (_) { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!isKnownProviderHost(url.hostname) || classifyUrl(url.toString()) !== 'GDFlix') return null;
  return url;
}

function isGdflixPackUrl(value) {
  const url = asSafeProviderUrl(normalizeTelegramUrl(value));
  return !!(url && PACK_PATH_RE.test(url.pathname));
}

function extractEpisodeNumbers(value) {
  const text = String(value || '');
  const combo = text.match(/\bS\s*0*(\d{1,2})[\s._-]*E(?:P(?:ISODE)?)?[\s._-]*0*(\d{1,4})\b/i);
  if (combo) return { season: Number(combo[1]), episode: Number(combo[2]) };

  const parsed = extractSeasonEpisode(text);
  const explicitSeason = text.match(/\bseason\s*0*(\d{1,2})\b/i)
    || text.match(/\bS\s*0*(\d{1,2})(?!\d)/i)
    || text.match(/\b(\d{1,2})x\d{1,4}\b/i);
  const episodeWord = text.match(/\b(?:EP(?:ISODE)?)\s*[:._-]*0*(\d{1,4})\b/i);
  const standalone = text.match(/(?:^|[\s._(\[])(?:E|EP)[\s._-]*0*(\d{1,4})(?=$|[\s._)\]-])/i);
  const episode = parsed.episode ?? (episodeWord ? Number(episodeWord[1]) : standalone ? Number(standalone[1]) : null);
  return {
    // The generic parser maps "Episode 11" to season 1 for standalone listings.
    // For pack children, season must come from an explicit Sxx / Season xx tag;
    // otherwise buildEpisodeEntries inherits the parent pack's season.
    season: explicitSeason ? Number(explicitSeason[1]) : null,
    episode: Number.isInteger(episode) ? episode : null,
  };
}

function cleanDescriptor(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\b(?:download|download now|direct download|click here|watch online|view file|open file)\b/gi, ' ')
    .replace(/^\s*(?:#?\d{1,3}\s*[).:-]\s*)/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function candidateFileUrls(value, baseUrl) {
  const safe = asSafeProviderUrl(value, baseUrl);
  if (!safe || !FILE_PATH_RE.test(safe.pathname)) return null;
  const normalized = normalizeTelegramUrl(safe.toString());
  if (!isAllowedTelegramDownloadUrl(normalized)) return null;
  return normalized;
}

function collectPackAnchors(html, pageUrl) {
  const $ = cheerio.load(String(html || ''));
  const records = [];
  const seen = new Set();

  const add = (value, descriptor, fallbackText = '') => {
    const url = candidateFileUrls(value, pageUrl);
    if (!url || seen.has(url)) return;
    seen.add(url);
    records.push({ url, descriptor: cleanDescriptor([descriptor, fallbackText].filter(Boolean).join(' ')) });
  };

  $('a[href], [data-href], [data-url], [data-download-url], [data-link]').each((_, element) => {
    const node = $(element);
    const attrs = element.attribs || {};
    const row = node.closest(ROW_SELECTOR);
    const fallbackRowText = row.length ? row.text() : '';
    const ownText = node.text();
    const dataName = attrs['data-filename'] || attrs['data-file-name'] || attrs['data-name'] || attrs['data-title'] || '';
    const label = attrs.title || attrs['aria-label'] || dataName || ownText;

    // Prefer the nearest DOM ancestor that describes exactly one episode.
    // A whole card can contain every episode, so blindly using its text would
    // assign the first episode number to every child link.
    let episodeContext = '';
    let probe = node;
    for (let depth = 0; depth < 8 && probe && probe.length; depth++) {
      const probeText = probe.text();
      const markers = probeText.match(/(?:\bS\s*\d{1,2}[\s._-]*E\s*\d{1,4}\b|\b(?:EP|EPISODE)\s*0*\d{1,4}\b|(?:^|[\s._(\[])E\s*0*\d{1,4}(?=$|[\s._)\]-]))/gi) || [];
      if (markers.length === 1) {
        episodeContext = probeText;
        break;
      }
      probe = probe.parent();
    }
    const labelHasEpisode = extractEpisodeNumbers(label).episode != null;
    const context = labelHasEpisode
      ? label
      : [dataName, episodeContext || fallbackRowText, ownText, attrs.title, attrs['aria-label']]
        .filter(Boolean).join(' ');
    for (const key of ['href', 'data-href', 'data-url', 'data-download-url', 'data-link']) {
      if (attrs[key]) add(attrs[key], context, context);
    }
  });

  // Some pack pages serialize file rows in inline JSON/JavaScript rather than anchors.
  const raw = String(html || '').replace(/\\\//g, '/').replace(/&amp;/gi, '&');
  const embedded = raw.match(/(?:https?:\/\/[^"'\\\s<>]+|\/file\/[A-Za-z0-9_-]+(?:\?[^"'\\\s<>]*)?)/gi) || [];
  for (const url of embedded) add(url, '', '');

  return records;
}

function buildEpisodeEntries(records, packEntry = {}, pageTitle = '') {
  const rawTitle = String(packEntry.rawTitle || packEntry.title || pageTitle || '').trim();
  const title = cleanTitleForApi(String(packEntry.title || rawTitle || pageTitle), packEntry.messageYear || packEntry.year || null);
  if (!title || !records.length) return [];

  const parentSignals = extractEpisodeNumbers(rawTitle + ' ' + pageTitle);
  const detectedPack = detectSeasonPack(rawTitle + ' ' + pageTitle);
  const parentSeason = Number(packEntry.season || parentSignals.season || detectedPack.seasonStart) || null;
  const parentYear = Number(packEntry.messageYear || packEntry.year || extractYear([rawTitle, pageTitle])) || null;
  const parsedParentQuality = normalizeQuality(rawTitle);
  const parentQuality = parsedParentQuality !== 'HD' ? parsedParentQuality : (packEntry.quality || 'HD');
  const parentType = String(packEntry.contentType || packEntry.type || '').toLowerCase();
  const isAnime = parentType === 'anime' || /\banime\b/i.test(rawTitle + ' ' + pageTitle);

  const entries = [];
  for (const record of records) {
    const descriptor = cleanDescriptor(record.descriptor);
    const signals = extractEpisodeNumbers(descriptor);
    const season = signals.season || parentSeason;
    const episode = signals.episode;
    // A pack URL is not an episode URL. Only import a child when its own row
    // identifies an episode number, rather than guessing from page order.
    if (!Number.isInteger(episode) || episode < 0 || !Number.isInteger(season) || season < 0) continue;

    const technicalText = descriptor;
    const parsedFileMeta = extractMediaMetadata(technicalText);
    const releaseMeta = detectReleaseMetadata(technicalText);
    const parsedChildQuality = normalizeQuality(technicalText);
    const quality = parsedChildQuality !== 'HD' ? parsedChildQuality : (parentQuality || 'HD');
    const size = sanitizeExtractedSize(extractSize(technicalText), '', title) || extractSize(technicalText) || '';
    const languageValues = detectAllLanguages(technicalText).filter(value => value && value !== 'Multi');
    const languageInfo = classifyLanguages(languageValues, technicalText);
    const filenameHasUsefulMetadata = /\.(?:mkv|mp4|avi|m2ts|mov|webm)\b|\b(?:2160p|1440p|1080p|720p|480p|WEB-DL|WEBRip|BluRay)\b/i.test(technicalText);
    const filename = filenameHasUsefulMetadata
      ? normalizeReleaseFilename(technicalText)
      : normalizeReleaseFilename(title + '.S' + String(season).padStart(2, '0') + 'E' + String(episode).padStart(2, '0') + '.' + quality);
    const media = [technicalText, filename].filter(Boolean).join(' ');
    const fileYear = extractYear([technicalText]) || null;
    const isRepack = !!releaseMeta.isRepack || !!parsedFileMeta.isRepack;

    entries.push({
      ...packEntry,
      url: record.url,
      host: 'GDFlix',
      title,
      rawTitle,
      year: parentYear,
      messageYear: Number(packEntry.messageYear) || parentYear,
      yearCandidates: Array.isArray(packEntry.yearCandidates) ? packEntry.yearCandidates : (parentYear ? [parentYear] : []),
      type: isAnime ? 'anime' : 'series',
      contentType: isAnime ? 'anime' : 'series',
      isSeries: true,
      isSeasonPack: true,
      season,
      episode,
      seasonStart: detectedPack.seasonStart || season,
      seasonEnd: detectedPack.seasonEnd || season,
      filename,
      fileYear,
      quality,
      size,
      language: languageValues.join(', ') || packEntry.language || '',
      languages: languageValues,
      languageType: languageInfo.languageType || packEntry.languageType || '',
      languageCount: languageInfo.languageCount || packEntry.languageCount || 0,
      codec: detectCodec(media) || '',
      hdr: detectHDR(media) || '',
      audio: extractAudio(media) || '',
      source: detectSource(media) || '',
      container: detectContainer(media) || '',
      bitDepth: detectBitDepth(media) || '',
      audioChannels: detectAudioChannels(media) || '',
      isRepack,
      releaseType: isRepack ? 'Repack' : (releaseMeta.releaseType || 'Original'),
      isIMAX: !!parsedFileMeta.isIMAX,
      aspectRatio: parsedFileMeta.aspectRatio || '',
      links: undefined,
    });
  }
  return entries;
}

async function fetchPackHtml(packUrl, options = {}) {
  const timeout = Math.max(1000, Number(options.timeoutMs) || 18000);
  let current = asSafeProviderUrl(normalizeTelegramUrl(packUrl));
  if (!current || !PACK_PATH_RE.test(current.pathname)) throw new Error('Invalid GDFlix pack URL.');

  for (let redirects = 0; redirects <= 4; redirects++) {
    const requestPage = options.requestPage || axios.get;
    const response = await requestPage(current.toString(), {
      timeout,
      maxRedirects: 0,
      maxContentLength: 3 * 1024 * 1024,
      responseType: 'text',
      validateStatus: status => (status >= 200 && status < 400),
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': 'Mozilla/5.0 (compatible; XloopPackImporter/1.0)',
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers && response.headers.location;
      if (!location || redirects === 4) throw new Error('GDFlix pack redirect could not be followed safely.');
      const next = asSafeProviderUrl(location, current.toString());
      if (!next || !PACK_PATH_RE.test(next.pathname)) throw new Error('GDFlix pack redirected outside its approved pack page.');
      current = next;
      continue;
    }

    const html = String(response.data || '');
    if (response.status !== 200) throw new Error('GDFlix pack returned HTTP ' + response.status + '.');
    if (/cf-chl-|challenge-platform|just a moment|cloudflare ray id/i.test(html.slice(0, 12000))) {
      throw new Error('GDFlix pack page requires an interactive verification step; no bypass was attempted.');
    }
    return { html, finalUrl: current.toString() };
  }
  throw new Error('GDFlix pack redirect limit exceeded.');
}

function derivePackTitle(value, fallback = '') {
  const source = String(value || fallback || '').replace(/\s+/g, ' ').trim();
  if (!source) return '';
  // Aha's catalogue title is simply "Unstoppable"; TMDB's matching series is
  // "Unstoppable with NBK". Keep the provider-facing title for XLOOP.
  if (/\bunstoppable\b/i.test(source)) return 'Unstoppable';

  const marker = source.search(/\b(?:S\s*\d{1,2}|Season\s*\d{1,2}|E(?:P(?:ISODE)?)?\s*\d{1,4})\b/i);
  const prefix = marker > 0 ? source.slice(0, marker) : source;
  const cleaned = cleanTitleForApi(prefix) || cleanTitleForApi(source);
  return cleaned && !isGenericTitleCandidate(cleaned) ? cleaned : '';
}

async function expandGdflixPackLink(packEntry, options = {}) {
  const packUrl = normalizeTelegramUrl(packEntry && packEntry.url);
  if (!isGdflixPackUrl(packUrl)) return { links: [], found: 0, skipped: 0, error: 'Not a GDFlix pack URL.' };

  try {
    const { html, finalUrl } = await fetchPackHtml(packUrl, options);
    const $ = cheerio.load(html);
    const records = collectPackAnchors(html, finalUrl);
    const pageTitle = $('title').first().text().trim();
    const pageCandidates = [
      $('meta[property="og:title"]').attr('content'),
      $('meta[name="twitter:title"]').attr('content'),
      $('h1').first().text(),
      $('h2').first().text(),
      pageTitle,
    ].map(value => String(value || '').trim()).filter(Boolean);
    const firstDescriptor = records[0]?.descriptor || '';
    const context = [...pageCandidates, firstDescriptor].join(' ');
    const inferredSignals = extractEpisodeNumbers(context);
    const inferredPack = detectSeasonPack(context);
    const season = Number(packEntry.season || inferredSignals.season || inferredPack.seasonStart) || null;
    const titleContext = [...pageCandidates, firstDescriptor].find(value => /\bunstoppable\b/i.test(value)) || '';
    const titleSource = titleContext
      || pageCandidates.find(value => /\b(?:S\s*\d{1,2}|Season\s*\d{1,2}|E(?:P(?:ISODE)?)?\s*\d{1,4})\b/i.test(value))
      || pageCandidates.find(value => /\b[a-z]{3,}\b/i.test(value))
      || firstDescriptor
      || packEntry.rawTitle
      || packEntry.title;
    const title = String(
      derivePackTitle(titleSource, packEntry.rawTitle || packEntry.title || firstDescriptor)
      || cleanTitleForApi(packEntry.title || '')
      || packEntry.title
      || ''
    ).trim();
    const rawTitle = String(packEntry.rawTitle || titleSource || (title && season ? title + ' S' + String(season).padStart(2, '0') : title)).trim();
    const inferredYear = Number(packEntry.messageYear || packEntry.year || extractYear([rawTitle, pageTitle, firstDescriptor])) || null;
    const parentType = String(packEntry.contentType || packEntry.type || '').toLowerCase();
    const packContentType = parentType === 'anime' ? 'anime' : 'series';
    const normalizedPackEntry = {
      ...packEntry,
      title,
      rawTitle,
      year: inferredYear,
      messageYear: Number(packEntry.messageYear) || inferredYear,
      season,
      type: packContentType,
      contentType: packContentType,
      isSeries: true,
      isSeasonPack: true,
    };
    const links = buildEpisodeEntries(records, normalizedPackEntry, pageTitle);
    return {
      links,
      title,
      rawTitle,
      year: inferredYear,
      season,
      type: packContentType,
      contentType: packContentType,
      found: records.length,
      skipped: Math.max(0, records.length - links.length),
      finalUrl,
      error: links.length ? '' : 'No individually identifiable episode file links were found in the pack page HTML.',
    };
  } catch (error) {
    return { links: [], found: 0, skipped: 0, error: error.message || 'GDFlix pack extraction failed.' };
  }
}

module.exports = {
  isGdflixPackUrl,
  extractEpisodeNumbers,
  collectPackAnchors,
  buildEpisodeEntries,
  fetchPackHtml,
  expandGdflixPackLink,
};
