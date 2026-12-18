'use strict';

const cheerio = require('cheerio');
const {
  parseTargetUrl,
  requestPage,
  extractFileSize,
  formatContentLength,
  normalizeSizeToken,
} = require('./link-size-scraper');
const { normalizeReleaseFilename } = require('./filename-normalizer');
const {
  cleanTitleForApi,
  extractYear,
  extractSize,
  sanitizeExtractedSize,
  normalizeQuality,
  detectCodec,
  detectHDR,
  extractAudio,
  detectAllLanguages,
  extractSeasonEpisode,
  isGenericTitleCandidate,
  isJunkTitle,
  detectHost,
} = require('./parser');
const { resolveDownloadLink } = require('./download-link-resolver');

const MEDIA_EXTENSION_RE = /\.(?:mkv|mp4|m4v|avi|mov|m2ts|ts|webm|wmv|flv|mpg|mpeg|3gp|iso|zip|rar|7z)(?:\s*\[[^\]]+\])?$/i;
const GDFLIX_DOMAINS = [
  'gdflix.vip', 'gdflix.io', 'gdflix.dev', 'gdflix.to', 'gdflix.one',
  'gdflix.link', 'gdflix.net', 'gdflix.dad', 'gdflix.cfd', 'gdflix.life',
  'gdflix.rest', 'gdflix.me', 'gdflix.xyz', 'gdlink.dev',
];

function decodeCandidate(value) {
  let text = String(value || '').trim();
  if (!text) return '';
  text = text.replace(/&amp;/gi, '&').replace(/&#x2f;|&#47;/gi, '/');
  try { text = decodeURIComponent(text); } catch (_) {}
  return text.replace(/\s+/g, ' ').trim();
}

function filenameFromContentDisposition(header) {
  const value = String(header || '');
  if (!value) return '';

  const extended = value.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;]+)/i);
  if (extended && extended[1]) {
    const decoded = decodeCandidate(extended[1].trim().replace(/^['"]|['"]$/g, ''));
    const candidate = extractFilenameCandidate(decoded);
    if (candidate) return candidate;
  }

  const quoted = value.match(/filename\s*=\s*"((?:\\.|[^"])*)"/i);
  const unquoted = value.match(/filename\s*=\s*([^;]+)/i);
  const raw = quoted ? quoted[1].replace(/\\(["\\])/g, '$1') : (unquoted ? unquoted[1].trim() : '');
  return extractFilenameCandidate(raw);
}

function extractFilenameCandidate(value) {
  let text = decodeCandidate(value);
  if (!text) return '';

  text = text.replace(/^['"]+|['"]+$/g, '').trim();
  text = text.replace(/[?#].*$/, '');
  text = text.split(/[\\/]/).pop().trim();
  text = text.replace(/^(?:file(?:\s*name)?|download(?:\s*file)?|name)\s*[:=\-]\s*/i, '').trim();

  const match = text.match(/([^<>:"|?*\\/]{2,220}\.(?:mkv|mp4|m4v|avi|mov|m2ts|ts|webm|wmv|flv|mpg|mpeg|3gp|iso|zip|rar|7z)(?:\s*\[[^\]]+\])?)/i);
  if (!match) return '';
  const candidate = match[1].trim().replace(/[),;]+$/, '');
  return MEDIA_EXTENSION_RE.test(candidate) ? candidate : '';
}

function extractFilenameCandidatesFromHtml(html) {
  const source = String(html || '').slice(0, 2 * 1024 * 1024);
  if (!source) return [];
  const $ = cheerio.load(source);
  const candidates = [];
  const push = value => {
    const candidate = extractFilenameCandidate(value);
    if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
  };

  push($('meta[property="og:title"]').attr('content'));
  push($('meta[name="twitter:title"]').attr('content'));
  push($('meta[name="title"]').attr('content'));
  push($('title').first().text());

  $('[data-filename], [data-file-name], [download], .file-name, .filename, #file-name, #filename, [class*="filename"], [id*="filename"]').each((_, node) => {
    const element = $(node);
    push(element.attr('data-filename'));
    push(element.attr('data-file-name'));
    push(element.attr('download'));
    push(element.attr('title'));
    push(element.text());
  });

  $('h1, h2, h3, a[href]').each((_, node) => {
    const element = $(node);
    push(element.attr('download'));
    push(element.attr('title'));
    push(element.text());
    const href = element.attr('href') || '';
    if (href) {
      try { push(new URL(href, 'https://metadata.invalid/').pathname); } catch (_) {}
    }
  });

  const visibleText = $('body').text().replace(/\s+/g, ' ').trim();
  const extensionPattern = /[^<>:"|?*\\/]{2,220}\.(?:mkv|mp4|m4v|avi|mov|m2ts|ts|webm|wmv|flv|mpg|mpeg|3gp|iso|zip|rar|7z)(?:\s*\[[^\]]+\])?/gi;
  for (const match of visibleText.matchAll(extensionPattern)) push(match[0]);
  for (const match of source.matchAll(extensionPattern)) push(match[0]);

  return candidates;
}

function isGdflixHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return GDFLIX_DOMAINS.some(domain => host === domain || host.endsWith('.' + domain));
}

function buildReleaseMetadata(filename, size, url, source) {
  const normalizedFilename = normalizeReleaseFilename(filename);
  if (!normalizedFilename || !MEDIA_EXTENSION_RE.test(normalizedFilename)) {
    const error = new Error('The provider page did not expose a supported media filename.');
    error.code = 'FILENAME_NOT_FOUND';
    throw error;
  }

  const year = extractYear([normalizedFilename]) || null;
  const title = cleanTitleForApi(normalizedFilename, year);
  if (!title || isGenericTitleCandidate(title) || isJunkTitle(title, year, true)) {
    const error = new Error('A filename was found, but its title could not be identified safely.');
    error.code = 'TITLE_NOT_IDENTIFIED';
    throw error;
  }

  const seasonEpisode = extractSeasonEpisode(normalizedFilename) || {};
  // A page's explicit file-size field or a verified HTTP Content-Length /
  // Content-Range is stronger evidence than the legacy filename sanitizer.
  // Preserve small but real files (<40MB) instead of treating them as stale URL noise.
  const trustedPageSize = normalizeSizeToken(size);
  const cleanedSize = trustedPageSize
    || sanitizeExtractedSize(size, normalizedFilename, title)
    || (normalizedFilename ? extractSize(normalizedFilename) : '')
    || '';

  return {
    filename: normalizedFilename,
    title,
    year,
    fileYear: year,
    quality: normalizeQuality(normalizedFilename) || 'HD',
    size: cleanedSize,
    codec: detectCodec(normalizedFilename) || 'Other',
    hdr: detectHDR(normalizedFilename) || '',
    audio: extractAudio(normalizedFilename) || '',
    languages: detectAllLanguages(normalizedFilename) || [],
    season: seasonEpisode.season ?? null,
    episode: seasonEpisode.episode ?? null,
    host: detectHost(url),
    source: source || 'provider-page',
  };
}

async function scrapeCloudLinkMetadata(rawUrl, options = {}) {
  const parsed = parseTargetUrl(rawUrl);
  if (!parsed) {
    const error = new Error('Use an HTTPS file or cloud link from a supported provider.');
    error.code = 'UNSUPPORTED_CLOUD_LINK';
    throw error;
  }

  const fetchPage = options.requestPage || requestPage;
  let head = null;
  try {
    head = await fetchPage(parsed.toString(), 'HEAD', 0);
  } catch (_) {
    // Some cloud providers reject HEAD; the bounded GET fallback handles those.
  }

  const headHeaders = head && head.headers ? head.headers : {};
  let filename = filenameFromContentDisposition(headHeaders['content-disposition'] || headHeaders['Content-Disposition']);
  let size = '';
  const headType = String(headHeaders['content-type'] || headHeaders['Content-Type'] || '').toLowerCase();
  if (head && head.status >= 200 && head.status < 300 && headHeaders['content-length'] &&
      !/(?:text\/html|application\/json|javascript|xml)/i.test(headType)) {
    size = formatContentLength(headHeaders['content-length']);
  }

  let page = null;
  let source = filename ? 'content-disposition' : '';
  if (!filename || !size) {
    try {
      page = await fetchPage(parsed.toString(), 'GET', 0);
    } catch (error) {
      if (!filename) throw error;
    }
  }

  if (page && page.status >= 200 && page.status < 300) {
    const headers = page.headers || {};
    const pageFilename = filenameFromContentDisposition(headers['content-disposition'] || headers['Content-Disposition']);
    if (!filename && pageFilename) {
      filename = pageFilename;
      source = 'content-disposition';
    }

    const contentType = String(headers['content-type'] || headers['Content-Type'] || '').toLowerCase();
    const isHtml = !contentType || /text\/html|application\/xhtml\+xml/i.test(contentType);
    if (isHtml) {
      const candidates = extractFilenameCandidatesFromHtml(page.data || page.body || '');
      if (!filename && candidates.length) {
        filename = candidates[0];
        source = 'provider-page';
      }
      if (!size) size = extractFileSize(page.data || page.body || '');
    } else if (!size && headers['content-length']) {
      size = formatContentLength(headers['content-length']);
    }
  }

  // GDFlix landing pages sometimes hide the real filename behind their Cloud
  // option. Resolve through the existing SSRF-safe verifier only as a fallback;
  // the original source URL remains the one stored in the catalogue.
  if (!filename && isGdflixHost(parsed.hostname)) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(35_000, Number(options.resolutionTimeoutMs) || 30_000)));
    try {
      const resolved = await (options.resolveDownloadLink || resolveDownloadLink)(parsed.toString(), { signal: controller.signal });
      filename = extractFilenameCandidate(resolved && resolved.filename);
      if (!size && resolved && resolved.contentLength) size = formatContentLength(resolved.contentLength);
      if (filename) source = 'verified-download-response';
      if (!filename && resolved && resolved.resolvedUrl) {
        try {
          filename = extractFilenameCandidate(new URL(resolved.resolvedUrl).pathname);
          if (filename) source = 'verified-download-url';
        } catch (_) {}
      }
    } catch (_) {
      // Resolver failures should not fabricate a name. The caller gets a clean
      // FILENAME_NOT_FOUND response after the safe page scrape attempts.
    } finally {
      clearTimeout(timeout);
    }
  }

  if (!filename) {
    const error = new Error('Could not find a filename on this cloud page. Paste a direct file link or a provider page that exposes its file details.');
    error.code = 'FILENAME_NOT_FOUND';
    throw error;
  }

  return {
    ...buildReleaseMetadata(filename, size, parsed.toString(), source),
    url: parsed.toString(),
  };
}

module.exports = {
  filenameFromContentDisposition,
  extractFilenameCandidate,
  extractFilenameCandidatesFromHtml,
  isGdflixHost,
  buildReleaseMetadata,
  scrapeCloudLinkMetadata,
};
