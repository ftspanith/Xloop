'use strict';

const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');
const crypto = require('node:crypto');
const cheerio = require('cheerio');
const {
  isDriveNextHost,
  isDriveNextLandingHost,
  isDownloadWrapperHost,
  createDriveNextAdapter,
  extractDriveNextCandidates,
  extractDriveNextScriptCandidates,
  extractDriveNextZipDiskCandidates,
  hasGatedDriveNextAction,
  collectVerifiedMirrors,
} = require('./download-adapters/drivenext');
const {
  extractGdflixPageScriptUrls,
  extractGdflixScriptCandidates,
  extractGdflixInlineScriptCandidates,
  dedupeGdflixScriptCandidates,
} = require('./download-adapters/gdflix');

const DEFAULT_BASE_DOMAINS = [
  'gdflix.vip', 'gdflix.io', 'gdflix.dev', 'gdflix.to', 'gdflix.one',
  'gdflix.link', 'gdflix.net', 'gdflix.dad', 'gdflix.cfd', 'gdflix.life',
  'gdflix.rest', 'gdflix.me', 'gdflix.xyz', 'gdflix.lol', 'gdflix.live',
  'gdflix.art', 'gdflix.click', 'gdflix.space', 'gdflix.fit', 'gdflix.cam',
  'gdlink.dev',
];
const DEFAULT_GDFLIX_ACTIVE_DOMAIN = 'new12.gdflix.io';
const HUBCLOUD_SOURCE_DOMAIN_ALIASES = Object.freeze({
  // Current official host after the .foo redirect stops resolving in some DNS environments.
  'hubcloud.foo': 'hubcloud.mov',
});
const DEFAULT_INTERMEDIATE_DOMAINS = [
  'hubcloud.foo', 'hubcloud.one', 'hubcloud.art', 'hubcloud.cx',
  'hubcloud.lol', 'hubcloud.bz', 'hubcloud.club', 'hubcloud.in',
  'hubcloud.to', 'hubcloud.work', 'hubcloud.zone', 'hubcloud.dev',
  'hubcloud.me', 'hubcloud.best', 'hubcloud.ist', 'hubcloud.mov',
  'hubcloud.dad', 'hubcloud.fit', 'hubcloud.vip', 'hubcloud.cam',
  'hubcloud.day', 'hubcloud.lat', 'hubcloud.ink',
  'drivehub.dev', 'drivehub.to', 'drivehub.in', 'drivehub.online',
  'drivehub.cfd', 'drivehub.vip',
  'tmbcloud.dev', 'tmbcloud.online', 'tmbcloud.cloud', 'tmbcloud.lol',
];
// Final destinations are intentionally not pre-populated with generic file
// hosts. GDFLIX_REDIRECT_DOMAINS may narrow the hosts used by the supported
// GDFlix options (Instant DL, Fast DL, Cloud, Worker and Server mirrors).
const DEFAULT_FINAL_DOMAINS = [];
// These broad legacy providers are intentionally not treated as valid final
// destinations for the new GDFlix option flow.
const BLOCKED_FINAL_DOMAINS = [
  'drive.google.com', 'drive.usercontent.google.com', 'docs.google.com',
  'gofile.io', 'pixeldrain.com',
];
const DEFAULT_OPTION_PREFERENCE = [
  'instant', 'cloud-r2', 'fsl-v2-r2', 'direct-server-mgt',
  'worker', 'cloud', 'fast', 'server', 'index',
];
const MAX_REDIRECTS = 8;
const MAX_HTML_BYTES = 1_500_000;
const REQUEST_TIMEOUT_MS = 18_000;
const RESOLUTION_TIMEOUT_MS = 60_000;
const DNS_LOOKUP_TIMEOUT_MS = 5_000;
const DOWNLOAD_PROBE_BYTES = 256 * 1024;
const MAX_PARALLEL_CANDIDATES = 12;
const HUBCLOUD_PARALLEL_PROBES = 4;
const hubCloudProbeQueues = new Map();

function normalizeDomain(value) {
  const domain = String(value || '').trim().toLowerCase().replace(/\.$/, '');
  if (!domain || domain.length > 253 || net.isIP(domain)) return '';
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) return '';
  return domain;
}

function parseDomainList(value, defaults = []) {
  const parsed = String(value || '').split(',').map(normalizeDomain).filter(Boolean);
  return [...new Set([...defaults.map(normalizeDomain).filter(Boolean), ...parsed])];
}

function parseDomainOptions(value, defaults = []) {
  const source = Array.isArray(value) ? value.join(',') : value;
  return parseDomainList(source, defaults);
}

function isHostWithinDomain(hostname, domain) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  const base = normalizeDomain(domain);
  return Boolean(base && (host === base || host.endsWith('.' + base)));
}

function isHostWithinAnyDomain(hostname, domains) {
  return (domains || []).some(domain => isHostWithinDomain(hostname, domain));
}

const ITSFRIDAY_WORKER_HOST = 'itsfriday.apexes.workers.dev';
const FOURXFOUR_ROOT_DOMAINS = ['4x4tools.cfd'];
const TMBCLOUD_ROOT_DOMAINS = ['tmbcloud.dev', 'tmbcloud.online', 'tmbcloud.cloud', 'tmbcloud.lol'];
const UTILITY_JUNK_HOST_RE = /(?:^|\.)(?:play\.google\.com|apps\.apple\.com|itunes\.apple\.com|win-rar\.com|rarlab\.com|7-zip\.org|gstatic\.com|bonuscaf\.com|adsboosters\.xyz|snvhost\.com|one\.one\.one\.one|t\.me|telegram\.(?:me|org)|tinyurl\.com|filesgram\.xyz|goflix\.sbs|eternalwheeled\.com|doubleclick\.net|googlesyndication\.com)$/i;
function isItsFridayHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/\.$/, '') === ITSFRIDAY_WORKER_HOST;
}
function isFourXFourHost(hostname) {
  return isHostWithinAnyDomain(hostname, FOURXFOUR_ROOT_DOMAINS);
}
function isTmbCloudHost(hostname, domains = DEFAULT_INTERMEDIATE_DOMAINS) {
  const tmbDomains = (domains || []).filter(d => /^tmbcloud\./i.test(String(d || '')));
  return isHostWithinAnyDomain(hostname, tmbDomains.length ? tmbDomains : TMBCLOUD_ROOT_DOMAINS);
}
function getHubCloudDomains(domains = DEFAULT_INTERMEDIATE_DOMAINS) {
  return (domains || []).filter(domain => /^(?:hubcloud|drivehub)\./i.test(String(domain || '')));
}
function isHubCloudHost(hostname, domains = DEFAULT_INTERMEDIATE_DOMAINS) {
  return isHostWithinAnyDomain(hostname, getHubCloudDomains(domains));
}
function classifyResolverSource(hostname, baseDomains, intermediateDomains) {
  if (isHostWithinAnyDomain(hostname, baseDomains)) return 'gdflix';
  if (isHubCloudHost(hostname, intermediateDomains)) return 'hubcloud';
  if (isTmbCloudHost(hostname, intermediateDomains)) return 'tmbcloud';
  if (isItsFridayHost(hostname)) return 'itsfriday';
  if (isFourXFourHost(hostname)) return '4x4dl';
  return '';
}

function isPublicIpAddress(address) {
  const value = String(address || '').toLowerCase().split('%')[0];
  const family = net.isIP(value);
  if (family === 4) {
    const parts = value.split('.').map(Number);
    const a = parts[0], b = parts[1], c = parts[2];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 192 && b === 0 && c === 0) return false;
    if (a === 192 && b === 0 && c === 2) return false;
    if (a === 192 && b === 88 && c === 99) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (family === 6) {
    const first = parseInt(value.split(':')[0] || '0', 16);
    const specialUse = value.startsWith('2001:db8:')
      || /^2001:0{1,4}:/i.test(value)
      || /^2002:/i.test(value)
      || /^64:ff9b:/i.test(value);
    return (first & 0xe000) === 0x2000 && !specialUse;
  }
  return false;
}

async function lookupPublicAddresses(hostname) {
  if (!hostname || net.isIP(hostname)) {
    const error = new Error('IP literal hosts are not allowed');
    error.code = 'BLOCKED_HOST';
    throw error;
  }
  let addresses;
  let lookupTimer;
  try {
    addresses = await Promise.race([
      dns.promises.lookup(hostname, { all: true, verbatim: true }),
      new Promise((_, reject) => {
        lookupTimer = setTimeout(() => {
          const error = new Error('DNS lookup timed out');
          error.code = 'REQUEST_TIMEOUT';
          reject(error);
        }, DNS_LOOKUP_TIMEOUT_MS);
      }),
    ]);
  } catch (cause) {
    if (cause && cause.code === 'REQUEST_TIMEOUT') throw cause;
    const error = new Error('Host could not be resolved');
    error.code = 'DNS_FAILED';
    throw error;
  } finally {
    clearTimeout(lookupTimer);
  }
  if (!Array.isArray(addresses) || !addresses.length
      || !addresses.every(item => isPublicIpAddress(item.address))) {
    const error = new Error('Host resolves to a non-public address');
    error.code = 'BLOCKED_HOST';
    throw error;
  }
  return addresses;
}

function normalizeHttpsUrl(rawValue, baseUrl) {
  const raw = String(rawValue || '').trim();
  if (!raw || raw.length > 4096) {
    const error = new Error('URL is empty or exceeds the length limit');
    error.code = 'INVALID_URL';
    throw error;
  }
  let parsed;
  try {
    parsed = baseUrl ? new URL(raw, baseUrl) : new URL(raw);
  } catch (_) {
    const error = new Error('Invalid URL');
    error.code = 'INVALID_URL';
    throw error;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    const error = new Error('Only credential-free HTTP(S) URLs are supported');
    error.code = 'INVALID_URL';
    throw error;
  }
  if (parsed.port && parsed.port !== '443' && !(parsed.protocol === 'http:' && parsed.port === '80')) {
    const error = new Error('Non-standard ports are not allowed');
    error.code = 'INVALID_URL';
    throw error;
  }
  parsed.protocol = 'https:';
  parsed.port = '';
  parsed.hash = '';
  return parsed;
}

// Provider share links can outlive their redirect domains. These are explicit,
// provider-published aliases only: GDFlix currently advertises new12.gdflix.io as
// its active host, while HubCloud's November 2026 notice replaced older .ist/.foo
// entry points with hubcloud.mov. Preserve the complete path and query string.
function canonicalizeKnownProviderUrl(rawValue, options = {}) {
  const parsed = normalizeHttpsUrl(rawValue);
  const sourceHost = parsed.hostname.toLowerCase();
  const baseDomains = options.baseDomains || DEFAULT_BASE_DOMAINS;
  const intermediateDomains = options.intermediateDomains || DEFAULT_INTERMEDIATE_DOMAINS;
  const activeGdflixDomain = normalizeDomain(
    options.gdflixActiveDomain || process.env.GDFLIX_ACTIVE_DOMAIN || DEFAULT_GDFLIX_ACTIVE_DOMAIN
  );

  if (options.allowGdflixAlias !== false
      && sourceHost === 'gdflix.dev'
      && activeGdflixDomain
      && isHostWithinAnyDomain(activeGdflixDomain, baseDomains)) {
    parsed.hostname = activeGdflixDomain;
    return parsed;
  }

  const hubCloudTarget = HUBCLOUD_SOURCE_DOMAIN_ALIASES[sourceHost];
  if (hubCloudTarget && isHostWithinAnyDomain(hubCloudTarget, intermediateDomains)) {
    parsed.hostname = hubCloudTarget;
  }
  return parsed;
}

function parseRetryAfterMs(headers = {}, now = Date.now()) {
  const raw = String(headers['retry-after'] || headers['Retry-After'] || '').trim();
  if (!raw) return 0;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.max(0, Math.min(15 * 60_000, Math.round(Number(raw) * 1000)));
  }
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, Math.min(15 * 60_000, at - now)) : 0;
}

function createUpstreamResponseError(message, response = {}) {
  const statusCode = Number(response.statusCode) || 0;
  const error = new Error(String(message || 'Provider returned an upstream error') + ' HTTP ' + statusCode);
  error.statusCode = statusCode;
  if (statusCode === 429) {
    error.code = 'PROVIDER_RATE_LIMITED';
    error.retryAfterMs = parseRetryAfterMs(response.headers || {});
  } else {
    error.code = 'UPSTREAM_STATUS';
  }
  return error;
}

function isFinalHost(hostname, finalDomains) {
  return isHostWithinAnyDomain(hostname, finalDomains);
}

function isIntermediateHost(hostname, intermediateDomains) {
  return isHostWithinAnyDomain(hostname, intermediateDomains);
}

function isAllowedHost(hostname, baseDomain, intermediateDomains, finalDomains) {
  return isHostWithinDomain(hostname, baseDomain)
    || isIntermediateHost(hostname, intermediateDomains)
    || isFinalHost(hostname, finalDomains);
}

function extractFilenameFromUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    const last = decodeURIComponent(parsed.pathname.split('/').pop() || '').trim();
    if (last && /\.(?:mkv|mp4|m4v|avi|mov|webm|mpg|mpeg|ts|m2ts|mp3|flac|m4a|aac|zip|7z|rar|iso)$/i.test(last)) {
      return last.slice(0, 240);
    }
  } catch (_) {}
  return '';
}

function extractPageMediaMeta(html) {
  const source = String(html || '').slice(0, 500_000);
  if (!source) return { title: '', pageSize: '' };
  const $ = cheerio.load(source);
  const stripSiteAffixes = raw => String(raw || '')
    .replace(/^\s*(?:GDFlix|HubCloud|DriveNext)\s*[-|:]\s*/i, '')
    .replace(/\s*[-|]\s*(?:GDFlix|HubCloud|DriveNext).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const listNameItem = $('li.list-group-item')
    .filter((_, el) => /^name\s*:/i.test($(el).text().trim()))
    .first()
    .text()
    .replace(/^name\s*:\s*/i, '');
  const cardHeader = $('.card-header')
    .filter((_, el) => {
      if ($(el).find('.card-body, ul, .list-group').length) return false;
      const t = $(el).text().replace(/\s+/g, ' ').trim();
      return Boolean(t && !/^(?:file\s*info(?:rmation)?|about\s*us.*)$/i.test(t));
    })
    .first()
    .text();
  const cleanHeading = $('h1, h2, h3')
    .filter((_, el) => !$(el).find('.card-body, ul, .list-group').length)
    .first()
    .text();
  const titleCandidates = [
    $('.file-name, .filename, #file-name, #filename').first().text(),
    listNameItem,
    cardHeader,
    $('meta[property="og:title"]').attr('content'),
    cleanHeading,
    $('title').first().text(),
  ].map(stripSiteAffixes);
  const rawTitle = titleCandidates.find(v =>
    v && v.length > 2 && !/^(?:gdflix|hubcloud|drivenext|download|error|302\s*found|404|just a moment|cloudflare|file\s*info(?:rmation)?|download\s*(?:file|link|links)|mirror\s*links?)/i.test(v)
  ) || '';
  const visible = $('body').text().replace(/\s+/g, ' ').trim();
  const sizeMatch = visible.match(/(?:file\s*size|total\s*size|size)\s*[:=\-]?\s*(\d+(?:[.,]\d+)?\s*(?:TB|GB|MB|KB))/i);
  return {
    title: rawTitle.slice(0, 220),
    pageSize: sizeMatch ? sizeMatch[1].replace(/\s+/g, '').toUpperCase() : '',
  };
}

const IGNORED_DOWNLOAD_CONTROL_RE = /\b(?:google\s*drive|telegram|tg\s*cloud|filesgram|gofile|goflix|pixeldrain\.com|login|sign\s*(?:in|up)|register|watch\s*online|play\s*online|stream\s*online|vpn|subscribe|dmca|report\s*abuse|tutorial)\b/i;

function isWorkerCdnHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return /(?:^|\.)workers\.dev$/i.test(host)
    || /(?:^|\.)r2\.dev$/i.test(host)
    || /(?:^|\.)r2\.cloudflarestorage\.com$/i.test(host);
}

function isHubCloudRelatedMirrorHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return isWorkerCdnHost(host)
    || /(?:^|\.)pixeldrain\.dev$/i.test(host)
    || /(?:^|\.)fuckingfast\.net$/i.test(host)
    || /(?:^|\.)buzzheavier\.com$/i.test(host)
    || /(?:^|\.)hubcdn\./i.test(host)
    || /(?:^|\.)fastdl\./i.test(host);
}

function extractInlineWorkerUrls(html, currentUrl, seenSet) {
  const out = [];
  const source = String(html || '').replace(/\\\//g, '/');
  const matches = source.match(/https:\/\/[a-z0-9.-]+\.(?:workers\.dev|r2\.dev|r2\.cloudflarestorage\.com)\/[^\s"'<>\\`)]{4,}/gi) || [];
  for (const raw of matches) {
    if (/(?:analytics|ads|turnstile|captcha|telemetry|beacon|pixel\.js|favicon)/i.test(raw)) continue;
    let target;
    try {
      target = normalizeHttpsUrl(raw, currentUrl);
    } catch (_) {
      continue;
    }
    if (UTILITY_JUNK_HOST_RE.test(target.hostname) || isHostWithinAnyDomain(target.hostname, BLOCKED_FINAL_DOMAINS)) continue;
    if (target.href === currentUrl || seenSet.has(target.href)) continue;
    seenSet.add(target.href);
    out.push(target);
  }
  return out;
}

function extractDriveNextPackLinks(html, pageUrl) {
  const $ = cheerio.load(String(html || ''));
  const files = [];
  const seen = new Set();
  $('a[href]').each((_, element) => {
    const node = $(element);
    const rawHref = node.attr('href') || '';
    if (!rawHref || /^(?:#|javascript:|data:|mailto:|tel:)/i.test(rawHref.trim())) return;
    let target;
    try { target = normalizeHttpsUrl(rawHref, pageUrl); } catch (_) { return; }
    if (!/^\/dl\/[A-Za-z0-9_-]+\/?$/i.test(target.pathname)) return;
    if (seen.has(target.href)) return;
    seen.add(target.href);
    const row = node.closest('tr, li, .list-group-item, .card').first();
    const label = [node.attr('title'), row.length ? row.find('h2,h3,h4,.title,.name,td').first().text() : '', node.text()]
      .map(v => String(v || '').replace(/\s+/g, ' ').trim())
      .find(v => v && v.length > 1) || target.pathname;
    files.push({ href: target.href, label: label.slice(0, 140) });
  });
  return files;
}

function extractTmbCloudPackLinks(html, pageUrl) {
  const $ = cheerio.load(String(html || ''));
  const files = [];
  const seen = new Set();
  $('a[href]').each((_, element) => {
    const node = $(element);
    const rawHref = node.attr('href') || '';
    if (!rawHref || /^(?:#|javascript:|data:|mailto:|tel:)/i.test(rawHref.trim())) return;
    let target;
    try { target = normalizeHttpsUrl(rawHref, pageUrl); } catch (_) { return; }
    if (!isTmbCloudHost(target.hostname)) return;
    if (!/^\/download\/[A-Za-z0-9_-]+\/?$/i.test(target.pathname) && !/^\/download\.php$/i.test(target.pathname)) return;
    if (seen.has(target.href)) return;
    seen.add(target.href);
    const label = String(node.text() || target.pathname).replace(/\s+/g, ' ').trim().slice(0, 140);
    files.push({ href: target.href, label: label || target.pathname });
  });
  return files;
}

function extractGdflixPackLinks(html, pageUrl, baseDomains = DEFAULT_BASE_DOMAINS) {
  const $ = cheerio.load(String(html || ''));
  const files = [];
  const seen = new Set();

  $('a[href], [data-href], [data-url]').each((_, element) => {
    const node = $(element);
    const rawHref = node.attr('href') || node.attr('data-href') || node.attr('data-url') || '';
    if (!rawHref || /^(?:#|javascript:|data:|mailto:|tel:)/i.test(rawHref.trim())) return;
    let target;
    try {
      target = normalizeHttpsUrl(rawHref, pageUrl);
    } catch (_) {
      return;
    }
    if (!isHostWithinAnyDomain(target.hostname, baseDomains)) return;
    if (!/^\/file\/[A-Za-z0-9_-]+\/?$/i.test(target.pathname)) return;
    if (seen.has(target.href)) return;
    seen.add(target.href);

    const row = node.closest('tr, li, .list-group-item, .card').first();
    const label = [
      node.attr('title'),
      node.attr('aria-label'),
      node.text(),
      row.length ? row.text() : '',
    ]
      .map(v => String(v || '').replace(/\s+/g, ' ').trim())
      .find(v => v && v.length > 1) || target.pathname;

    files.push({
      href: target.href,
      label: label.slice(0, 140),
    });
  });

  return files;
}

function extractFourXFourPackLinks(payload, baseUrl) {
  if (!payload || typeof payload !== 'object') return [];
  const origin = (() => {
    try { return new URL(baseUrl).origin; } catch (_) { return ''; }
  })();
  if (!origin) return [];
  const rawItems = Array.isArray(payload.items)
    ? payload.items
    : Array.isArray(payload.files)
      ? payload.files
      : Array.isArray(payload.links)
        ? payload.links
        : [];
  const files = [];
  const seen = new Set();
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const slug = String(item.slug || item.fileSlug || '').trim();
    const rawHref = item.url || item.href || (slug ? `${origin}/dl/${encodeURIComponent(slug)}` : '');
    if (!rawHref) continue;
    let target;
    try {
      target = normalizeHttpsUrl(rawHref, origin);
    } catch (_) {
      continue;
    }
    if (!isFourXFourHost(target.hostname) || seen.has(target.href)) continue;
    seen.add(target.href);
    const label = String(item.title || item.filename || item.name || slug || target.pathname)
      .replace(/\s+/g, ' ').trim().slice(0, 140);
    files.push({ href: target.href, label });
  }
  return files;
}

function classifyDownloadOption(value) {
  const label = String(value || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const mgtLabel = String(value || '').toLowerCase().replace(/[\[\](){}]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!label) return '';
  if (/\bcloud\s+download\s+r2\b/.test(label)) return 'cloud-r2';
  if (/\bfsl\s+v2\s+r2\b/.test(label)) return 'fsl-v2-r2';
  if (/\bdirect\s+server\s+mgt\b/.test(mgtLabel)) return 'direct-server-mgt';
  if (/\bdirect\s*(?:dl|download|link)\b/.test(label)) return 'direct-server-mgt';
  if (/\bindex\b/.test(label)) return 'index';
  // FAST CLOUD / ZIPDISK is the Cloud generator route, not the Fast DL option.
  if (/\b(?:quick\s+)?cloud(?:\s*(?:dl|download|server|link))?\b|\bcloud\s+resume\b/.test(label)) return 'cloud';
  if (/\b(?:fast(?:\s*(?:dl|download|server|link))?|quick\s*download)\b/.test(label)) return 'fast';
  if (/\b(?:instant|insta)(?:\s*(?:dl|download|server|link))?\b|\b(?:dl|download)\s+(?:instant|insta)\b/.test(label)) return 'instant';
  if (/\b(?:cf\s*worker|cloudflare\s*worker|worker(?:\s*link)?(?:\s*\d+)?)\b/.test(label)) return 'worker';
  if (/\b(?:fsl(?:\s*v?2|\s*server)?|s3\s*server|hubcdn|fastdl|zipdisk|pixel\s*server|pixeldrain|buzz\s*server|hubcloud|drivehub|drivenext|cdn\s*server|mirror\s*\d+|server\s*\d+)\b/.test(label)) {
    return 'server';
  }
  return '';
}

function firstPublishedHref(values) {
  return (Array.isArray(values) ? values : [])
    .map(value => String(value || '').trim())
    .find(value => value && !/^(?:#|javascript:|data:|mailto:|tel:)/i.test(value)) || '';
}

function extractDownloadOptions(html, currentUrl) {
  const $ = cheerio.load(String(html || ''));
  const candidates = [];
  const seen = new Set();
  const seenHrefs = new Set();

  // Some GDFlix themes use buttons with window.open()/location handlers instead
  // of anchors. Read their literal URL argument; never execute provider JavaScript.
  const selector = '[href], [data-href], [data-url], [data-download-url], [data-link], [onclick]';
  $(selector).each((index, element) => {
    const node = $(element);
    const onclick = String(node.attr('onclick') || '');
    const jsTarget = onclick.match(/(?:window\.)?open\s*\(\s*['"]([^'"]+)['"]/i)
      || onclick.match(/(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*['"]([^'"]+)['"]/i);
    const rawHref = firstPublishedHref([
      node.attr('href'),
      node.attr('data-download-url'),
      node.attr('data-href'),
      node.attr('data-url'),
      node.attr('data-link'),
      jsTarget && jsTarget[1],
    ]);
    if (!rawHref) return;

    const classifyText = [
      node.text(),
      node.attr('aria-label'),
      node.attr('title'),
      node.attr('class'),
      node.attr('id'),
      node.attr('data-type'),
      node.attr('data-server'),
      node.attr('data-name'),
      node.attr('data-download'),
      node.attr('value'),
    ].filter(Boolean).join(' ').trim();

    let target;
    try {
      target = normalizeHttpsUrl(rawHref, currentUrl);
    } catch (_) {
      return;
    }

    if (IGNORED_DOWNLOAD_CONTROL_RE.test(classifyText)
        || UTILITY_JUNK_HOST_RE.test(target.hostname)
        || isHostWithinAnyDomain(target.hostname, BLOCKED_FINAL_DOMAINS)) {
      return;
    }

    const cardHeading = node.closest('.card, .card-body, .list-group-item, tr')
      .find('h1, h2, h3, h4, .card-title, .server-title').first().text().trim();
    let optionType = classifyDownloadOption(classifyText);
    if (!optionType && /\b(?:download|click|link|server|mirror|get|continue)\b/i.test(classifyText)) {
      if (cardHeading && cardHeading.length <= 120 && !IGNORED_DOWNLOAD_CONTROL_RE.test(cardHeading)) {
        optionType = classifyDownloadOption(cardHeading);
      }
    }
    if (optionType === 'server' && isWorkerCdnHost(target.hostname)) {
      optionType = 'worker';
    }
    if (!optionType) {
      if (isWorkerCdnHost(target.hostname)) {
        optionType = 'worker';
      } else if (isHubCloudHost(target.hostname) || isDriveNextHost(target.hostname) || isItsFridayHost(target.hostname)) {
        optionType = 'server';
      }
    }
    if (!optionType) return;

    const cleanText = [
      node.text(),
      node.attr('aria-label'),
      node.attr('title'),
      node.attr('data-server'),
      node.attr('data-name'),
      node.attr('value'),
    ].map(v => String(v || '').replace(/\s+/g, ' ').trim()).find(Boolean)
      || (cardHeading && cardHeading.length <= 120 ? cardHeading : '')
      || (optionType === 'worker' ? `Worker (${target.hostname})` : optionType);

    if (target.href === currentUrl || seen.has(optionType + '|' + target.href)) return;
    seen.add(optionType + '|' + target.href);
    seenHrefs.add(target.href);
    candidates.push({
      href: target.href,
      optionType,
      label: String(cleanText).replace(/\s+/g, ' ').slice(0, 120),
    });
  });

  // Also capture inline script-published Cloudflare Worker / R2 CDN URLs not yet listed in anchors.
  const scriptHtml = $('script').map((_, el) => $(el).html() || '').get().join('\n');
  for (const target of extractInlineWorkerUrls(scriptHtml, currentUrl, seenHrefs)) {
    if (seen.has('worker|' + target.href)) continue;
    seen.add('worker|' + target.href);
    candidates.push({
      href: target.href,
      optionType: 'worker',
      label: 'Worker CDN (' + target.hostname + ')',
    });
  }

  return candidates;
}


function extractIndexCandidates(html, currentUrl) {
  const $ = cheerio.load(String(html || ''));
  const candidates = [];
  const seen = new Set();
  const fileExtension = /\.(?:mkv|mp4|m4v|avi|mov|webm|mpg|mpeg|ts|m2ts|mp3|flac|m4a|aac|zip|7z|rar|iso|tar|gz)(?:$|[?#])/i;

  $('[href], [data-href], [data-url], [data-download-url], [data-link], [onclick]').each((index, element) => {
    const node = $(element);
    const onclick = String(node.attr('onclick') || '');
    const jsTarget = onclick.match(/(?:window\.)?open\s*\(\s*['"]([^'"]+)['"]/i)
      || onclick.match(/(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*['"]([^'"]+)['"]/i);
    const rawHref = firstPublishedHref([
      node.attr('href'),
      node.attr('data-download-url'),
      node.attr('data-href'),
      node.attr('data-url'),
      node.attr('data-link'),
      jsTarget && jsTarget[1],
    ]);
    if (!rawHref) return;

    let target;
    try {
      target = normalizeHttpsUrl(rawHref, currentUrl);
    } catch (_) {
      return;
    }
    if (target.href === currentUrl || seen.has(target.href)) return;

    const matchText = [
      node.text(),
      node.attr('aria-label'),
      node.attr('title'),
      node.attr('class'),
      node.attr('id'),
      node.attr('download'),
      target.pathname,
    ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (UTILITY_JUNK_HOST_RE.test(target.hostname)
        || isHostWithinAnyDomain(target.hostname, BLOCKED_FINAL_DOMAINS)
        || IGNORED_DOWNLOAD_CONTROL_RE.test(matchText)) return;
    if (!fileExtension.test(target.href) && !/\b(?:download|direct|mirror|file|server|r2|worker|cf|fsl|fast|instant|index)\b/i.test(matchText)) return;

    const rawButtonLabel = [
      node.text(),
      node.attr('aria-label'),
      node.attr('title'),
      node.attr('data-server'),
      node.attr('data-name'),
    ].map(v => String(v || '').replace(/\s+/g, ' ').trim()).find(Boolean) || '';

    let cleanLabel = rawButtonLabel;
    if (!cleanLabel || /^(?:download|get\s*link|click\s*here)$/i.test(cleanLabel)) {
      if (/(?:^|\.)workers\.dev$/i.test(target.hostname)) cleanLabel = 'CF Worker';
      else if (/(?:^|\.)(?:r2\.dev|r2\.cloudflarestorage\.com)$/i.test(target.hostname)) cleanLabel = 'Cloudflare R2';
      else cleanLabel = cleanLabel || target.hostname;
    }

    seen.add(target.href);
    candidates.push({ href: target.href, label: String(cleanLabel).slice(0, 120) });
  });

  return candidates;
}


function getHubCloudServerPriority(label, href = '') {
  const value = (String(label || '') + ' ' + String(href || '')).toLowerCase();
  // Preference is only a tie-breaker after all verified mirrors have been speed-tested.
  if (/\b(?:insta(?:nt)?\s*(?:dl\s*)?10\s*gbps|10\s*gbps\s*insta(?:nt)?|10\s*gbps\s*cloud|cloud\s*10\s*gbps)\b/.test(value)) return 0;
  if (/\b(?:cloudflare|cf[\s_-]*storage|r2|s3|aws)\b/.test(value)) return 1;
  if (/\b(?:cf[\s_-]*worker|worker|googleusercontent)\b/.test(value)) return 2;
  if (/\bfsl[\s_-]*v?2\b/.test(value)) return 3;
  if (/\b(?:fast[\s_-]*(?:dl|cloud|zip)|fastdl|fastzip)\b/.test(value)) return 4;
  if (/\bfsl\b/.test(value)) return 5;
  if (/\bhubcdn\b/.test(value)) return 6;
  if (/\bbuzz[\s_-]*server\b|fuckingfast\.net/.test(value)) return 7;
  if (/\bmega\b/.test(value)) return 8;
  if (/\bdownload\s+file\b/.test(value)) return 9;
  if (/\bindex\b|\bfile\s+list\b/.test(value)) return 10;
  return 11;
}
function decodeHubCloudBase64(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 8192 || !/^[a-z0-9+/=_-]+$/i.test(raw)) return '';
  try {
    return Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8').trim();
  } catch (_) {
    return '';
  }
}

function isHubCloudGeneratorUrl(rawUrl, domains = DEFAULT_INTERMEDIATE_DOMAINS) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    const path = url.pathname.toLowerCase();
    const isGeneratorHost = host === 'gamerxyt.com'
      || host.endsWith('.gamerxyt.com')
      || isHubCloudHost(host, domains)
      || /hubcdn/i.test(host);
    return isGeneratorHost && /\/(?:hubcloud|vcloud|gamerxyt)\.php$/i.test(path);
  } catch (_) { return false; }
}

function extractHubCloudDownloadPageLink(html, currentUrl) {
  const $ = cheerio.load(String(html || ''));
  const scripts = $('script').map((_, node) => $(node).html() || '').get().join('\n');
  let rawHref = '';
  const doubleEncoded = scripts.match(/(?:var|let|const)\s+\w+\s*=\s*atob\s*\(\s*atob\s*\(\s*(['"])([^'"]{1,8192})\1\s*\)\s*\)/i);
  if (doubleEncoded && doubleEncoded[2]) {
    rawHref = decodeHubCloudBase64(decodeHubCloudBase64(doubleEncoded[2]));
  }
  if (!rawHref) {
    const plainUrl = scripts.match(/(?:var|let|const)\s+url\s*=\s*(['"])([^'"]{1,4096})\1/i);
    if (plainUrl && plainUrl[2]) {
      const encodedPart = plainUrl[2].match(/[?&]r=([^&]+)/i);
      rawHref = encodedPart ? decodeHubCloudBase64(encodedPart[1]) : plainUrl[2];
    }
  }
  if (!rawHref) {
    const singleEncoded = scripts.match(/(?:var|let|const)\s+\w+\s*=\s*atob\s*\(\s*(['"])([A-Za-z0-9+/=_-]{8,8192})\1\s*\)/i);
    if (singleEncoded && singleEncoded[2]) {
      const decoded = decodeHubCloudBase64(singleEncoded[2]);
      if (/^(?:https?:\/\/|\/)/i.test(decoded)) rawHref = decoded;
    }
  }
  if (!rawHref) {
    const icon = $('.fa-file-download.fa-lg').first();
    rawHref = icon.closest('a').attr('href') || icon.parent('a').attr('href') || '';
  }
  if (!rawHref) {
    rawHref = $('#download').first().attr('href')
      || $('a[href*="hubcloud.php"]').first().attr('href')
      || $('a[href*="vcloud.php"]').first().attr('href')
      || $('a.btn').filter((_, el) => /generate\s*direct|continue\s*to\s*download/i.test($(el).text())).first().attr('href')
      || '';
  }
  if (!rawHref) {
    const refresh = $('meta[http-equiv]').filter((_, el) =>
      String($(el).attr('http-equiv') || '').toLowerCase() === 'refresh'
    ).first().attr('content');
    const refreshMatch = String(refresh || '').match(/(?:^|;)\s*url\s*=\s*['"]?([^'";]+)['"]?/i);
    if (refreshMatch && refreshMatch[1]) rawHref = refreshMatch[1].trim();
  }
  if (!rawHref) {
    const jsRedirect = scripts.match(/(?:window\.)?(?:location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()|open\s*\()\s*(['"])([^'"]+)\1/i);
    if (jsRedirect && jsRedirect[2] && /^(?:https?:\/\/|\/)/i.test(jsRedirect[2])) {
      rawHref = jsRedirect[2];
    }
  }
  if (!rawHref || /^(?:#|javascript:|data:)/i.test(rawHref.trim())) return '';
  try { return normalizeHttpsUrl(rawHref, currentUrl).href; } catch (_) { return ''; }
}
function extractHubCloudServerLinks(html, currentUrl, domains = DEFAULT_INTERMEDIATE_DOMAINS) {
  const $ = cheerio.load(String(html || ''));
  const candidates = [];
  const seen = new Set();
  const fileExt = /\.(?:mkv|mp4|m4v|avi|mov|webm|mpg|mpeg|ts|m2ts|mp3|flac|m4a|aac|zip|7z|rar|iso|tar|gz)(?:$|[?#])/i;
  const selector = 'div.card-body h2 a.btn, .btn-success.btn-lg.h6, .btn-danger, .btn-secondary, [href], [data-href], [data-url], [data-download-url], [data-link], [onclick]';
  $(selector).each((index, element) => {
    const node = $(element);
    const onclick = String(node.attr('onclick') || '');
    const jsTarget = onclick.match(/(?:window\.)?open\s*\(\s*['"]([^'"]+)['"]/i)
      || onclick.match(/(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*['"]([^'"]+)['"]/i);
    const rawHref = [
      node.attr('href'), node.attr('data-download-url'), node.attr('data-href'),
      node.attr('data-url'), node.attr('data-link'), jsTarget && jsTarget[1],
    ].find(value => value && !/^(?:#|javascript:|data:|mailto:|tel:)/i.test(String(value).trim()));
    if (!rawHref) return;
    let target;
    try { target = normalizeHttpsUrl(rawHref, currentUrl); } catch (_) { return; }
    if (target.href === currentUrl || seen.has(target.href)) return;
    const card = node.closest('.card, .card-body, .list-group-item, li, tr').first();
    const rawCardHeading = card.find('h1, h2, h3, .card-title, .server-title').first().text()
      .replace(/\s+/g, ' ').trim();
    // Ignore oversized/malformed heading containers (some templates put
    // scripts and the entire page body inside a heading node).
    const cardHeading = rawCardHeading.length <= 160 ? rawCardHeading : '';
    // A provider page may place every mirror in one shared card. The full
    // card text is useful context for display, but must never classify each
    // sibling anchor (otherwise one "Buzz Server" label contaminates all links).
    const linkLabel = [
      node.text(), node.attr('aria-label'), node.attr('title'), node.attr('id'),
      node.attr('data-server'), node.attr('data-name'), node.attr('download'),
      node.attr('class'), target.pathname,
    ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    const label = [cardHeading, card.text(), linkLabel].filter(Boolean)
      .join(' ').replace(/\s+/g, ' ').trim();
    const text = [cardHeading, linkLabel].filter(Boolean).join(' ').toLowerCase();
    const host = target.hostname.toLowerCase();
    // Play4u stream buttons embed the direct R2 / worker URL as Base64 in ?u=...
    if (/\/play4u\//i.test(target.pathname) && target.searchParams.has('u')) {
      const decodedPlay4u = decodeHubCloudBase64(target.searchParams.get('u'));
      if (/^https:\/\//i.test(decodedPlay4u)) {
        try {
          const unwrapped = normalizeHttpsUrl(decodedPlay4u, currentUrl);
          if (!UTILITY_JUNK_HOST_RE.test(unwrapped.hostname)
              && !isHostWithinAnyDomain(unwrapped.hostname, BLOCKED_FINAL_DOMAINS)
              && !seen.has(unwrapped.href)) {
            seen.add(unwrapped.href);
            const isR2 = /r2\.dev$|cloudflarestorage\.com$/i.test(unwrapped.hostname);
            const uLabel = isR2 ? 'Cloudflare R2' : 'CF Worker';
            candidates.push({
              href: unwrapped.href,
              optionType: isR2 ? 'cf-storage' : 'cf-worker',
              label: uLabel,
              server: uLabel,
              serverType: 'direct',
              serverPriority: getHubCloudServerPriority(uLabel, unwrapped.href),
              pageCandidate: false,
            });
          }
        } catch (_) {}
      }
      return;
    }
    if (IGNORED_DOWNLOAD_CONTROL_RE.test(linkLabel)
        || UTILITY_JUNK_HOST_RE.test(host)
        || isHostWithinAnyDomain(host, BLOCKED_FINAL_DOMAINS)
        || /play4u\./i.test(host)) {
      return;
    }
    let optionType = 'other';
    let serverType = 'direct';
    if (/\b(?:insta(?:nt)?\s*(?:dl\s*)?10\s*gbps|10\s*gbps\s*insta(?:nt)?)\b/.test(text)) optionType = 'instant-10gbps';
    else if (/\b(?:10\s*gbps\s*cloud|cloud\s*10\s*gbps)\b/.test(text)) optionType = '10gbps-cloud';
    else if (/\bbuzz[\s_-]*server\b/.test(text) || /(?:^|\.)(?:fuckingfast\.net|buzzheavier\.com)$/i.test(host)) { optionType = 'buzz'; serverType = 'buzz'; }
    else if (/\bfsl[\s_-]*v?2\b/.test(text)) optionType = 'fsl-v2';
    else if (/\bfsl(?:\s+server)?\b/.test(text)) optionType = 'fsl';
    else if (/\bs3\s+server\b|\baws\s+s3\b/.test(text)) optionType = 's3';
    else if (/\bmega\s+server\b/.test(text)) optionType = 'mega';
    else if (/\bpixeldrain\b|\bpixel\s*server\b/.test(text) || /pixeldrain\.dev$/i.test(host)) optionType = 'pixeldrain';
    else if (/\b(?:cloudflare\s+storage|cf\s+storage|r2)\b/.test(text) || /cloudflarestorage|r2\.dev$/i.test(host)) optionType = 'cf-storage';
    else if (/\b(?:fast[\s_-]*zip|zip[\s_-]*fast)\b/.test(text) || /fastzip/i.test(host)) optionType = 'fastzip';
    else if (/\b(?:fastdl|fast\s*dl|zipdisk)\b/.test(text) || /fastdl/i.test(host)) optionType = 'fastdl';
    else if (/\b(?:hubcdn|pixel\.hubcdn)\b/.test(text) || /hubcdn/i.test(host)) optionType = 'hubcdn';
    else if (/(?:^|\.)workers\.dev$/i.test(host) && !target.searchParams.has('id')) optionType = 'cf-worker';
    else if (/\.dev$/i.test(host) && !target.searchParams.has('id')
      && (/\b(?:download|direct|worker|cloud|fastdl|instant|server|mirror)\b/i.test(text) || /\/(?:dl|download|file)\//i.test(target.pathname))) optionType = 'cf-worker';
    else if (/\b(?:worker(?:\s*link)?(?:\s*\d+)?|cf[\s_-]*worker)\b/.test(text)) optionType = 'cf-worker';
    else if (/\b(?:download\s+file|direct[\s_-]*(?:dl|download|link))\b/.test(text)) optionType = 'download-file';
    else if (isHubCloudHost(host, domains) && target.searchParams.has('id')) optionType = 'hubcloud-redirect';
    else if (/\bindex\b|\bfile\s+list\b|\blisting\b/.test(text) || /\/(?:index|wfile|list)\//i.test(target.pathname)) optionType = 'index';
    const isProviderPage = isHubCloudHost(host, domains) && (
      optionType === 'hubcloud-redirect' || node.attr('id') === 'download' || /\/(?:drive|video|links?|download|hubcloud\.php|vcloud)\//i.test(target.pathname)
    );
    const looksFileLike = fileExt.test(target.href)
      || isHubCloudRelatedMirrorHost(host)
      || /\b(?:download|direct|mirror|server|file|fsl|s3|buzz[\s_-]*server|mega|fastdl|fast[\s_-]*zip|fastzip|zipdisk|hubcdn|worker|storage|cf\s*worker|pixel\s*server|pixeldrain|server\s*\d+|mirror\s*\d+)\b/i.test(linkLabel)
      || /\/(?:download|dl|file|f|d)\/[a-z0-9_-]{4,}/i.test(target.pathname);
    if (optionType === 'other' && !looksFileLike && !isProviderPage) return;
    if (isProviderPage && optionType === 'other') optionType = 'hubcloud-page';
    const optionNames = {
      'instant-10gbps': 'Instant 10Gbps',
      '10gbps-cloud': '10Gbps Cloud',
      buzz: 'Buzz Server',
      'fsl-v2': 'FSL V2',
      fsl: 'FSL Server',
      s3: 'S3 Server',
      mega: 'Mega Server',
      pixeldrain: 'PixelServer',
      'cf-storage': 'Cloudflare R2',
      fastdl: 'FastDL',
      fastzip: 'FastZip',
      hubcdn: 'HubCDN',
      'cf-worker': 'CF Worker',
      'download-file': 'Download File',
      'hubcloud-redirect': 'HubCloud Redirect',
      index: 'Index',
    };
    const server = optionNames[optionType]
      || String(linkLabel || cardHeading || 'Download mirror').replace(/\s+/g, ' ').trim().slice(0, 110);
    seen.add(target.href);
    candidates.push({
      href: target.href, optionType, label: server, server, serverType,
      serverPriority: getHubCloudServerPriority(server, target.href),
      pageCandidate: isProviderPage || optionType === 'hubcloud-page',
    });
  });

  // Force-scrape inline script worker/R2 CDN links published outside buttons.
  const scriptHtml = $('script').map((_, el) => $(el).html() || '').get().join('\n');
  for (const target of extractInlineWorkerUrls(scriptHtml, currentUrl, seen)) {
    const isR2 = /r2\.dev$|cloudflarestorage\.com$/i.test(target.hostname);
    const optionType = isR2 ? 'cf-storage' : 'cf-worker';
    const server = isR2 ? 'Cloudflare R2' : 'CF Worker';
    candidates.push({
      href: target.href,
      optionType,
      label: server,
      server,
      serverType: 'direct',
      serverPriority: getHubCloudServerPriority(server, target.href),
      pageCandidate: false,
    });
  }

  return candidates;
}
function extractTaskAction(html, currentUrl, optionType) {
  if (!['cloud', 'instant'].includes(optionType)) return null;
  const $ = cheerio.load(String(html || ''));
  const scripts = $('script').map((_, node) => $(node).html() || '').get().join('\n');
  if (!/\b(?:taskaction|generate)\s*\(/i.test(scripts) || !/\.append\s*\(\s*['"]action_token['"]/i.test(scripts)) return null;

  const keyMatch = scripts.match(/\.append\s*\(\s*['"]key['"]\s*,\s*(['"])([^'"]{1,512})\1\s*\)/i);
  const tokenCall = scripts.match(/\.append\s*\(\s*['"]action_token['"]\s*,\s*(['"])([^'"]{1,4096})\1\s*\)/i)
    || scripts.match(/\.append\s*\(\s*['"]action_token['"]\s*,\s*([A-Za-z_$][\w$]*)\s*\)/i);
  if (!keyMatch || !tokenCall) return null;

  let actionToken = '';
  if (tokenCall[2]) {
    actionToken = tokenCall[2];
  } else {
    const variableName = tokenCall[1];
    const assignment = scripts.match(new RegExp("(?:\\b(?:var|let|const)\\s+|\\bwindow\\.)"
      + variableName + "\\s*=\\s*([\\x22\\x27])([\\s\\S]*?)\\1"));
    if (assignment) actionToken = assignment[2];
    if (!actionToken) {
      const field = $('input[name="' + variableName + '"], textarea[name="' + variableName
        + '"], meta[name="' + variableName + '"]').first();
      actionToken = String(field.attr('value') || field.attr('content') || field.val() || '');
    }
  }
  if (!actionToken || actionToken.length > 4096) return null;

  const current = normalizeHttpsUrl(currentUrl);
  let actionPath = current.pathname;
  if (optionType === 'instant') {
    const replace = scripts.match(/currentPath\s*\.replace\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/i);
    if (replace) actionPath = actionPath.replace(replace[1], replace[2]);
    else actionPath = actionPath.replace(/\/file(?=\/|$)/i, '/mfile');
  }

  return {
    url: new URL(actionPath + current.search, current.origin).href,
    action: optionType,
    key: keyMatch[2],
    actionToken,
  };
}

function buildMultipartForm(fields) {
  const boundary = '----XloopForm' + crypto.randomBytes(12).toString('hex');
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push('--' + boundary + '\r\n'
      + 'Content-Disposition: form-data; name="' + name + '"\r\n\r\n'
      + String(value) + '\r\n');
  }
  chunks.push('--' + boundary + '--\r\n');
  return { boundary, body: Buffer.from(chunks.join(''), 'utf8') };
}

function cookieHeaderFromResponse(headers) {
  const cookies = headers && headers['set-cookie'];
  const list = Array.isArray(cookies) ? cookies : (cookies ? [cookies] : []);
  return list.map(cookie => String(cookie).split(';')[0].trim()).filter(Boolean).join('; ');
}

function mergeCookieHeaders(previous, headers) {
  const merged = new Map();
  for (const raw of [previous, cookieHeaderFromResponse(headers)]) {
    for (const part of String(raw || '').split(';')) {
      const item = part.trim();
      const separator = item.indexOf('=');
      if (separator <= 0) continue;
      merged.set(item.slice(0, separator), item.slice(separator + 1));
    }
  }
  return [...merged.entries()].map(([name, value]) => name + '=' + value).join('; ');
}

// Retained for callers/tests that need the older generic public-anchor parser.
// GDFlix click resolution below deliberately uses extractDownloadOptions only.
function extractPageCandidate(html, currentUrl, baseDomain, intermediateDomains, finalDomains) {
  const $ = cheerio.load(String(html || ''));
  const refresh = $('meta[http-equiv]').filter((_, element) =>
    String($(element).attr('http-equiv') || '').toLowerCase() === 'refresh'
  ).first().attr('content');
  if (refresh) {
    const match = String(refresh).match(/(?:^|;)\s*url\s*=\s*['"]?([^'"]+)['"]?/i);
    if (match && match[1]) return { href: match[1].trim(), kind: 'meta-refresh', score: 100 };
  }

  const candidates = [];
  $('a[href]').each((index, element) => {
    const href = String($(element).attr('href') || '').trim();
    if (!href || /^(?:#|javascript:|data:|mailto:|tel:)/i.test(href)) return;
    let target;
    try {
      target = normalizeHttpsUrl(href, currentUrl.href || currentUrl);
    } catch (_) {
      return;
    }
    if (!isAllowedHost(target.hostname, baseDomain, intermediateDomains, finalDomains)) return;
    if (target.href === currentUrl.href) return;
    const label = [$(element).text(), $(element).attr('aria-label'), $(element).attr('title'), $(element).attr('class')]
      .join(' ').toLowerCase();
    const downloadLabel = /download|drive|mirror|server|file|continue|proceed/.test(label);
    const pathHint = /download|file|drive|redirect|go\//i.test(target.pathname);
    const finalHost = isFinalHost(target.hostname, finalDomains);
    const intermediateHost = isIntermediateHost(target.hostname, intermediateDomains);
    const score = (finalHost ? 30 : 0) + (intermediateHost ? 16 : 0) + (downloadLabel ? 10 : 0) + (pathHint ? 5 : 0);
    if (score) candidates.push({ href: target.href, kind: 'anchor', score, finalHost });
  });
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] || null;
}

async function requestHtmlPage(url, options = {}) {
  const parsed = new URL(url);
  const timeoutMs = Number(options.timeoutMs) || REQUEST_TIMEOUT_MS;
  const maxBytes = Number(options.maxBytes) || MAX_HTML_BYTES;
  const method = String(options.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
  const requestBody = options.body == null ? null
    : (Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), 'utf8'));
  if (requestBody && requestBody.length > 64 * 1024) {
    const error = new Error('Provider action payload exceeded the size limit');
    error.code = 'PAGE_TOO_LARGE';
    throw error;
  }
  const lookupAddressesFn = options.lookupAddresses || lookupPublicAddresses;
  const signal = options.signal;
  const deadline = Number(options.deadline) || Date.now() + timeoutMs;
  const remainingBeforeDns = Math.max(1, deadline - Date.now());
  let dnsTimer;
  let abortDns;
  const dnsPromises = [
    lookupAddressesFn(parsed.hostname),
    new Promise((_, reject) => {
      dnsTimer = setTimeout(() => {
        const error = new Error('Provider DNS lookup exceeded its time limit');
        error.code = 'REQUEST_TIMEOUT';
        reject(error);
      }, Math.min(DNS_LOOKUP_TIMEOUT_MS, remainingBeforeDns));
    }),
  ];
  if (signal) {
    dnsPromises.push(new Promise((_, reject) => {
      abortDns = () => {
        const error = new Error('Resolution was cancelled');
        error.code = 'REQUEST_ABORTED';
        reject(error);
      };
      if (signal.aborted) abortDns();
      else signal.addEventListener('abort', abortDns, { once: true });
    }));
  }
  let addresses;
  try {
    addresses = await Promise.race(dnsPromises);
  } finally {
    clearTimeout(dnsTimer);
    if (signal && abortDns) signal.removeEventListener('abort', abortDns);
  }
  const remainingAfterDns = deadline - Date.now();
  if (remainingAfterDns <= 0) {
    const error = new Error('Provider DNS lookup exhausted the resolution time limit');
    error.code = 'REQUEST_TIMEOUT';
    throw error;
  }
  if (signal && signal.aborted) {
    const error = new Error('Resolution was cancelled');
    error.code = 'REQUEST_ABORTED';
    throw error;
  }
  const requestTimeoutMs = Math.max(1, Math.min(timeoutMs, remainingAfterDns));
  const safeLookup = (hostname, lookupOptions, callback) => {
    if (String(hostname).toLowerCase() !== parsed.hostname.toLowerCase()) {
      const error = new Error('Unexpected hostname in DNS lookup');
      error.code = 'BLOCKED_HOST';
      callback(error);
      return;
    }
    if (lookupOptions && lookupOptions.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  };
  const agent = new https.Agent({ keepAlive: false, lookup: safeLookup });

  return new Promise((resolve, reject) => {
    let settled = false;
    let abortListener;
    let absoluteTimeout;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(absoluteTimeout);
      if (signal && abortListener) signal.removeEventListener('abort', abortListener);
      agent.destroy();
      if (error) reject(error);
      else resolve(value);
    };

    const request = https.request({
      protocol: 'https:',
      hostname: parsed.hostname,
      port: 443,
      path: parsed.pathname + parsed.search,
      method,
      agent,
      lookup: safeLookup,
      servername: parsed.hostname,
      headers: {
        'user-agent': 'XLOOP-LinkResolver/1.1 (+https://xloop.app)',
        accept: method === 'POST' ? 'application/json,text/plain,*/*' : 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        'accept-language': 'en-US,en;q=0.8',
        'cache-control': 'no-cache',
        ...(requestBody ? { 'content-length': String(requestBody.length) } : {}),
        ...(options.headers || {}),
      },
    }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          const error = new Error('Page response exceeded the size limit');
          error.code = 'PAGE_TOO_LARGE';
          response.destroy(error);
          finish(error);
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => finish(null, {
        statusCode: response.statusCode || 0,
        headers: response.headers || {},
        body: Buffer.concat(chunks).toString('utf8'),
      }));
      response.on('error', error => finish(error));
    });

    request.on('error', error => finish(error));
    abortListener = () => {
      const error = new Error('Resolution was cancelled');
      error.code = 'REQUEST_ABORTED';
      request.destroy(error);
      finish(error);
    };
    if (signal) {
      if (signal.aborted) {
        abortListener();
        return;
      }
      signal.addEventListener('abort', abortListener, { once: true });
    }
    absoluteTimeout = setTimeout(() => {
      const error = new Error('Provider request exceeded its time limit');
      error.code = 'REQUEST_TIMEOUT';
      request.destroy(error);
      finish(error);
    }, requestTimeoutMs);
    request.setTimeout(requestTimeoutMs, () => {
      const error = new Error('Provider request timed out');
      error.code = 'REQUEST_TIMEOUT';
      request.destroy(error);
      finish(error);
    });
    if (requestBody) request.write(requestBody);
    request.end();
  });
}

function filenameFromContentDisposition(header) {
  const value = String(header || '');
  const extended = value.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;]+)/i);
  if (extended && extended[1]) {
    let decoded = extended[1].trim().replace(/^['"]|['"]$/g, '');
    try { decoded = decodeURIComponent(decoded); } catch (_) {}
    return decoded.replace(/^.*[\\/]/, '').trim();
  }
  const quoted = value.match(/filename\s*=\s*"((?:\\.|[^"])*)"/i);
  const unquoted = value.match(/filename\s*=\s*([^;]+)/i);
  const raw = quoted ? quoted[1].replace(/\\(["\\])/g, '$1') : (unquoted ? unquoted[1].trim() : '');
  return raw.replace(/^.*[\\/]/, '').replace(/^['"]+|['"]+$/g, '').trim();
}

function sniffContentTypeFromSample(sample, filename = '') {
  const bytes = Buffer.isBuffer(sample) ? sample : Buffer.from(sample || '');
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45
      && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const extension = String(filename || '').toLowerCase().split('.').pop();
    return extension === 'webm' ? 'video/webm' : 'video/x-matroska';
  }
  if (bytes.length >= 8 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF') {
    if (bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (bytes.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav';
    if (bytes.toString('ascii', 8, 12) === 'AVI ') return 'video/x-msvideo';
  }
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS') return 'application/ogg';
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
      && [0x03, 0x05, 0x07].includes(bytes[2]) && [0x04, 0x06, 0x08].includes(bytes[3])) {
    return 'application/zip';
  }
  if (bytes.length >= 7 && bytes.subarray(0, 7).equals(Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]))) return 'application/vnd.rar';
  if (bytes.length >= 6 && bytes.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) {
    return 'application/x-7z-compressed';
  }
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return 'application/gzip';
  if (bytes.length >= 5 && bytes.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
  return '';
}

function responseLooksLikeDownload(statusCode, headers, body) {
  if (![200, 206].includes(Number(statusCode))) return false;
  const contentType = String(headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const disposition = String(headers['content-disposition'] || '').toLowerCase();
  const contentRange = String(headers['content-range'] || '').toLowerCase();
  const contentLength = Number(headers['content-length'] || 0);
  const bodyBytes = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(String(body || ''));
  const filename = filenameFromContentDisposition(headers['content-disposition']);
  const fileExtension = String(filename || '').toLowerCase().split('.').pop();
  const sniffedType = sniffContentTypeFromSample(body, filename);
  const mediaExtensions = new Set(['mkv', 'mp4', 'm4v', 'avi', 'mov', 'webm', 'mpg', 'mpeg', 'ts', 'm2ts', 'mp3', 'flac', 'm4a', 'aac']);
  if (mediaExtensions.has(fileExtension) && sniffedType
      && !sniffedType.startsWith('video/') && !sniffedType.startsWith('audio/')) return false;
  const prefix = Buffer.from(body || '').subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  const looksHtml = /^(?:<!doctype\s+html|<html|<head|<body|<script|<\?xml)/i.test(prefix);
  const looksJson = /^[{[]/.test(prefix) && /(?:error|message|captcha|login|not found)/i.test(prefix);
  if (looksHtml || looksJson) return false;

  const attachment = /attachment\b/.test(disposition);
  const rangedFile = /^bytes\s+\d+-\d+\/(?:\d+|\*)$/.test(contentRange);
  const mediaMime = /^(?:video|audio)\//i.test(contentType);
  // Inline media responses are valid playback candidates when the origin
  // proves byte-range support. A plain 200 media response is still rejected:
  // the player path requires a bounded 206 response with Content-Range.
  if (mediaMime && !attachment && !rangedFile) return false;

  const binaryMime = /^(?:application\/octet-stream|application\/x-[^;]+|application\/vnd\.[^;]+|application\/(?:zip|x-7z-compressed|x-rar-compressed|pdf|force-download|download))$/i.test(contentType);
  if (attachment) return bodyBytes > 0 || contentLength > 0 || rangedFile;
  // Some file hosts stream chunked binary responses without Content-Length.
  // A positive binary body is enough; requiring Content-Length rejected valid links.
  return Boolean(rangedFile || (binaryMime && (bodyBytes > 0 || contentLength > 0)));
}

async function probeFinalDownloadUrl(rawUrl, options = {}) {
  const lookupAddressesFn = options.lookupAddresses || lookupPublicAddresses;
  const allowedDomains = options.allowedDomains || [];
  const signal = options.signal;
  const deadline = Number(options.deadline) || Date.now() + 7_000;
  const maxRedirects = Number(options.maxRedirects) || 5;
  let current = normalizeHttpsUrl(rawUrl);
  const visited = new Set();

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (signal && signal.aborted) {
      const error = new Error('Resolution was cancelled');
      error.code = 'REQUEST_ABORTED';
      throw error;
    }
    if (Date.now() >= deadline) {
      const error = new Error('Download verification timed out');
      error.code = 'REQUEST_TIMEOUT';
      throw error;
    }
    if (visited.has(current.href)) return { ok: false, reason: 'redirect-loop' };
    visited.add(current.href);
    if (isHostWithinAnyDomain(current.hostname, BLOCKED_FINAL_DOMAINS)
        || UTILITY_JUNK_HOST_RE.test(current.hostname)) {
      return { ok: false, reason: 'unsupported-final-provider' };
    }

    // Landing pages publish the next URL in their "url" query parameter.
    // Unwrap only approved landing hosts; the destination is still subject
    // to the normal allowlist, public-DNS, redirect and file-response checks.
    if (isDriveNextLandingHost(current.hostname)) {
      const landingTarget = current.searchParams.get('url');
      if (!landingTarget) {
        return { ok: false, reason: 'missing-landing-target' };
      }
      try {
        const nextTarget = normalizeHttpsUrl(landingTarget);
        if (nextTarget.hostname === current.hostname) {
          return { ok: false, reason: 'invalid-landing-target' };
        }
        current = nextTarget;
        hop -= 1; // Landing-page unwrapping is not an HTTP redirect.
        continue;
      } catch (_) {
        return { ok: false, reason: 'invalid-landing-target' };
      }
    }

    if (allowedDomains.length && !isHostWithinAnyDomain(current.hostname, allowedDomains)) {
      return { ok: false, reason: 'destination-not-allowlisted' };
    }

    const addresses = await lookupAddressesFn(current.hostname);
    if (!Array.isArray(addresses) || !addresses.length
        || !addresses.every(item => isPublicIpAddress(item.address))) {
      const error = new Error('Download destination resolves to a non-public address');
      error.code = 'BLOCKED_HOST';
      throw error;
    }
    const safeLookup = (hostname, lookupOptions, callback) => {
      if (String(hostname).toLowerCase() !== current.hostname.toLowerCase()) {
        const error = new Error('Unexpected hostname in download verification');
        error.code = 'BLOCKED_HOST';
        callback(error);
        return;
      }
      if (lookupOptions && lookupOptions.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    };
    const agent = new https.Agent({ keepAlive: false, lookup: safeLookup });
    const timeoutMs = Math.max(1, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()));
    const probeStartedAt = Date.now();
    const result = await new Promise((resolve, reject) => {
      let settled = false;
      let abortListener;
      let timer;
      let responseRef;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal && abortListener) signal.removeEventListener('abort', abortListener);
        agent.destroy();
        if (error) reject(error);
        else resolve(value);
      };
      const request = https.request({
        protocol: 'https:',
        hostname: current.hostname,
        port: 443,
        path: current.pathname + current.search,
        method: 'GET',
        agent,
        lookup: safeLookup,
        servername: current.hostname,
        headers: {
          'user-agent': 'XLOOP-LinkVerifier/1.0 (+https://xloop.app)',
          accept: '*/*',
          range: 'bytes=0-' + String(DOWNLOAD_PROBE_BYTES - 1),
          'cache-control': 'no-cache',
        },
      }, response => {
        responseRef = response;
        const statusCode = response.statusCode || 0;
        const headers = response.headers || {};
        if ([301, 302, 303, 307, 308].includes(statusCode)) {
          const location = headers.location || headers.Location;
          response.resume();
          finish(null, { redirect: location || '' });
          return;
        }
        if (statusCode < 200 || statusCode >= 300) {
          const retryAfter = String(headers['retry-after'] || '').trim();
          let retryAfterMs = 0;
          if (/^\d+(?:\.\d+)?$/.test(retryAfter)) retryAfterMs = Math.max(0, Math.round(Number(retryAfter) * 1000));
          else if (retryAfter) { const retryAt = Date.parse(retryAfter); if (Number.isFinite(retryAt)) retryAfterMs = Math.max(0, retryAt - Date.now()); }
          if (statusCode === 403) {
            const errChunks = [];
            let errBytes = 0;
            response.on('data', chunk => {
              if (errBytes < 1024) {
                errChunks.push(chunk.subarray(0, 1024 - errBytes));
                errBytes += chunk.length;
              }
            });
            response.on('end', () => {
              const errText = Buffer.concat(errChunks).toString('utf8');
              const quotaExceeded = /downloadQuotaExceeded|download quota for this file has been exceeded/i.test(errText);
              finish(null, {
                ok: false,
                statusCode,
                reason: quotaExceeded ? 'download-quota-exceeded' : 'http-status',
                retryAfterMs,
              });
            });
            response.on('error', () => {
              finish(null, { ok: false, statusCode, reason: 'http-status', retryAfterMs });
            });
            return;
          }
          response.resume();
          finish(null, { ok: false, statusCode, reason: 'http-status', retryAfterMs });
          return;
        }

        const chunks = [];
        let bytes = 0;
        const contentRangeValue = String(headers['content-range'] || '');
        const contentRangeSlash = contentRangeValue.lastIndexOf('/');
        const contentRangeLength = contentRangeSlash >= 0 ? Number(contentRangeValue.slice(contentRangeSlash + 1)) : 0;
        const contentLength = contentRangeLength || Number(headers['content-length'] || 0) || 0;
        const filename = filenameFromContentDisposition(headers['content-disposition']);
        const contentType = String(headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        const responseMetadata = {
          filename,
          contentLength,
          contentType,
          ...(headers.etag ? { etag: String(headers.etag).slice(0, 256) } : {}),
          ...(headers['last-modified'] ? { lastModified: String(headers['last-modified']).slice(0, 128) } : {}),
          ...(headers['accept-ranges'] ? { acceptRanges: String(headers['accept-ranges']).slice(0, 40) } : {}),
        };
        response.on('data', chunk => {
          if (settled) return;
          const remaining = DOWNLOAD_PROBE_BYTES - bytes;
          if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
          bytes += Math.min(chunk.length, remaining);
          if (bytes >= DOWNLOAD_PROBE_BYTES) {
            const body = Buffer.concat(chunks);
            const ok = responseLooksLikeDownload(statusCode, headers, body);
            const sampleDurationMs = Math.max(1, Date.now() - probeStartedAt);
            const speedMbps = Number(((bytes * 8) / sampleDurationMs / 1000).toFixed(2));
            response.destroy();
            finish(null, { ok, statusCode, reason: ok ? '' : 'not-a-file-response', sampleBytes: bytes, sampleDurationMs, speedMbps, ...responseMetadata, contentType: sniffContentTypeFromSample(body, filename) || contentType, declaredContentType: contentType });
          }
        });
        response.on('end', () => {
          const body = Buffer.concat(chunks);
          const ok = responseLooksLikeDownload(statusCode, headers, body);
          const sampleDurationMs = Math.max(1, Date.now() - probeStartedAt);
          const speedMbps = bytes ? Number(((bytes * 8) / sampleDurationMs / 1000).toFixed(2)) : 0;
          finish(null, { ok, statusCode, reason: ok ? '' : 'not-a-file-response', sampleBytes: bytes, sampleDurationMs, speedMbps, ...responseMetadata, contentType: sniffContentTypeFromSample(body, filename) || contentType, declaredContentType: contentType });
        });
        response.on('error', error => {
          if (!settled) finish(error);
        });
      });
      request.on('error', error => {
        if (!settled) finish(error);
      });
      abortListener = () => {
        const error = new Error('Resolution was cancelled');
        error.code = 'REQUEST_ABORTED';
        request.destroy(error);
        if (responseRef) responseRef.destroy();
        finish(error);
      };
      if (signal) {
        if (signal.aborted) {
          abortListener();
          return;
        }
        signal.addEventListener('abort', abortListener, { once: true });
      }
      timer = setTimeout(() => {
        const error = new Error('Download verification timed out');
        error.code = 'REQUEST_TIMEOUT';
        request.destroy(error);
        finish(error);
      }, timeoutMs);
      request.setTimeout(timeoutMs, () => {
        const error = new Error('Download verification timed out');
        error.code = 'REQUEST_TIMEOUT';
        request.destroy(error);
        finish(error);
      });
      request.end();
    });

    if (result && result.redirect) {
      if (hop >= maxRedirects) return { ok: false, reason: 'too-many-redirects' };
      current = normalizeHttpsUrl(result.redirect, current.href);
      continue;
    }
    if (result && result.ok) {
      return {
        ok: true,
        resolvedUrl: current.href,
        host: current.hostname,
        statusCode: result.statusCode,
        redirects: hop,
        filename: result.filename || '',
        contentLength: Number(result.contentLength) || 0,
        contentType: result.contentType || '',
        sampleBytes: Number(result.sampleBytes) || 0,
        sampleDurationMs: Number(result.sampleDurationMs) || 0,
        speedMbps: Number(result.speedMbps) || 0,
        ...(result.etag ? { etag: String(result.etag).slice(0, 256) } : {}),
        ...(result.lastModified ? { lastModified: String(result.lastModified).slice(0, 128) } : {}),
        ...(result.acceptRanges ? { acceptRanges: String(result.acceptRanges).slice(0, 40) } : {}),
      };
    }
    return { ok: false, reason: result && result.reason || 'not-a-file-response', statusCode: result && result.statusCode };
  }
  return { ok: false, reason: 'too-many-redirects' };
}

async function verifyGeneratedDownloadUrl(rawUrl, options = {}) {
  const target = normalizeHttpsUrl(rawUrl);
  try {
    if (typeof options.onProgress === 'function') {
      options.onProgress({
        pct: 48,
        label: 'Checking Link',
        status: `Opening ${target.hostname} to make sure it gives a real file...`,
        quoteKey: 'verifying',
      });
    }
  } catch (_) {}
  const probeDownload = options.probeDownload || ((url, probeOptions) =>
    probeFinalDownloadUrl(url, {
      ...probeOptions,
      lookupAddresses: options.lookupAddresses || lookupPublicAddresses,
    }));
  const deadline = Number(options.deadline) || Date.now() + REQUEST_TIMEOUT_MS;
  const probe = await probeDownload(target.href, {
    signal: options.signal,
    deadline,
    timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now())),
    maxRedirects: 5,
  });
  if (!probe || !probe.ok || !probe.resolvedUrl) {
    const error = new Error('The pasted link did not pass direct-file verification. Complete any remaining provider step and paste the next generated URL.');
    error.code = 'NO_WORKING_DOWNLOAD_LINK';
    error.probeReason = String(probe && probe.reason || 'not-a-file-response').slice(0, 80);
    error.statusCode = Number(probe && probe.statusCode) || 0;
    throw error;
  }
  const resolved = normalizeHttpsUrl(probe.resolvedUrl);
  try {
    if (typeof options.onProgress === 'function') {
      options.onProgress({
        pct: 92,
        label: 'Almost Ready',
        status: 'File link verified — building your Download buttons...',
        quoteKey: 'speed_test',
      });
    }
  } catch (_) {}
  return {
    resolvedUrl: resolved.href,
    host: probe.host || resolved.hostname,
    option: 'generated-link',
    optionLabel: 'Verified generated download',
    via: 'manual-generated-link',
    redirects: Number(probe.redirects) || 0,
    statusCode: Number(probe.statusCode) || 0,
    rangeSupported: Number(probe.statusCode) === 206,
    verified: true,
    filename: String(probe.filename || '').trim() || extractFilenameFromUrl(resolved.href),
    contentLength: Number(probe.contentLength) || 0,
    contentType: String(probe.contentType || ''),
    speedMbps: Number(probe.speedMbps) || 0,
  };
}

function normalizePreference(value) {
  const allowed = new Set([
    'cloud', 'fast', 'instant', 'index', 'cloud-r2',
    'fsl-v2-r2', 'direct-server-mgt', 'worker', 'server',
  ]);
  const parsed = String(value || '').split(',').map(item => item.trim().toLowerCase()).filter(item => allowed.has(item));
  return [...new Set([...parsed, ...DEFAULT_OPTION_PREFERENCE])];
}

function fastestVerified(results) {
  return (results || [])
    .filter(Boolean)
    .sort((a, b) =>
      (Number(b.speedMbps) || 0) - (Number(a.speedMbps) || 0)
      || (Number(a.probeDurationMs) || 0) - (Number(b.probeDurationMs) || 0)
    )[0] || null;
}

function mediaFileKind(entry) {
  const mime = String(entry && entry.contentType || '').split(';')[0].trim().toLowerCase();
  const filename = String(entry && (entry.filename || entry.resolvedUrl || entry.url) || '');
  const path = (() => { try { return new URL(filename).pathname.toLowerCase(); } catch (_) { return filename.split(/[?#]/, 1)[0].toLowerCase(); } })();
  if (/matroska/.test(mime) || /\.(?:mkv|mka)$/.test(path)) return 'mkv';
  if (mime === 'video/webm' || /\.webm$/.test(path)) return 'webm';
  if (/video\/(?:mp4|quicktime)/.test(mime) || /\.(?:mp4|m4v|mov)$/.test(path)) return 'mp4';
  if (/mpegurl/.test(mime) || /\.m3u8$/.test(path)) return 'hls';
  if (/dash\+xml/.test(mime) || /\.mpd$/.test(path)) return 'dash';
  return '';
}

function isArchiveDownloadResult(entry) {
  const mime = String(entry && entry.contentType || '').split(';')[0].trim().toLowerCase();
  if (/^application\/(?:zip|x-7z-compressed|x-rar-compressed|vnd\.rar|gzip|x-tar|x-bzip2|x-xz|x-iso9660-image)$/i.test(mime)) return true;
  const raw = [entry && entry.filename, entry && entry.resolvedUrl, entry && entry.url].filter(Boolean).join(' ');
  const names = raw.split(/\s+/).map(value => {
    try { return new URL(value).pathname.toLowerCase(); } catch (_) { return value.split(/[?#]/, 1)[0].toLowerCase(); }
  });
  return names.some(value => /\.(?:zip|7z|rar|tar|tgz|gz|bz2|xz|iso)$/i.test(value));
}

function isPlayableMediaResult(entry) {
  return !isArchiveDownloadResult(entry) && Boolean(mediaFileKind(entry));
}

function sameVerifiedMediaFile(primary, candidate) {
  if (!primary || !candidate || candidate.verified !== true) return false;
  if (!(candidate.rangeSupported === true || Number(candidate.statusCode) === 206)) return false;
  if (!(primary.rangeSupported === true || Number(primary.statusCode) === 206)) return false;

  const primarySize = Number(primary.contentLength) || 0;
  const candidateSize = Number(candidate.contentLength) || 0;
  if (!primarySize || !candidateSize || primarySize !== candidateSize) return false;

  const primaryKind = mediaFileKind(primary);
  const candidateKind = mediaFileKind(candidate);
  if (!primaryKind || primaryKind !== candidateKind) return false;

  const primaryEtag = String(primary.etag || '').trim();
  const candidateEtag = String(candidate.etag || '').trim();
  if (primaryEtag && candidateEtag) return primaryEtag === candidateEtag;

  const primaryName = String(primary.filename || extractFilenameFromUrl(primary.resolvedUrl || '') || '').trim().toLowerCase();
  const candidateName = String(candidate.filename || extractFilenameFromUrl(candidate.resolvedUrl || '') || '').trim().toLowerCase();
  if (!primaryName || !candidateName || primaryName !== candidateName) return false;

  const primaryModified = String(primary.lastModified || '').trim();
  const candidateModified = String(candidate.lastModified || '').trim();
  if (primaryModified && candidateModified && primaryModified !== candidateModified) return false;
  return true;
}

function collectCompatibleMirrors(primary, items, limit = 2) {
  const seen = new Set([String(primary && primary.resolvedUrl || '')]);
  const candidates = [];
  for (const item of items || []) {
    const entry = item && item.result ? item.result : item;
    if (!entry || !entry.resolvedUrl || seen.has(entry.resolvedUrl)) continue;
    seen.add(entry.resolvedUrl);
    if (!sameVerifiedMediaFile(primary, entry)) continue;
    candidates.push(entry);
  }
  candidates.sort((a, b) =>
    (Number(b.speedMbps) || 0) - (Number(a.speedMbps) || 0)
    || (Number(a.probeDurationMs) || 0) - (Number(b.probeDurationMs) || 0)
  );
  return candidates.slice(0, Math.max(0, Math.min(2, Number(limit) || 2))).map(entry => ({
    option: String(entry.option || ''),
    optionLabel: String(entry.optionLabel || entry.server || entry.host || 'Verified backup'),
    server: String(entry.server || entry.optionLabel || ''),
    host: String(entry.host || ''),
    resolvedUrl: String(entry.resolvedUrl),
    verified: entry.verified === true,
    statusCode: Number(entry.statusCode) || 0,
    rangeSupported: entry.rangeSupported === true || Number(entry.statusCode) === 206,
    filename: String(entry.filename || ''),
    contentLength: Number(entry.contentLength) || 0,
    contentType: String(entry.contentType || ''),
    speedMbps: Number(entry.speedMbps) || 0,
    ...(entry.etag ? { etag: String(entry.etag).slice(0, 256) } : {}),
    ...(entry.lastModified ? { lastModified: String(entry.lastModified).slice(0, 128) } : {}),
  }));
}

function fastestWithCompatibleMirrors(results, limit = 2) {
  const entries = (results || []).filter(Boolean);
  if (!entries.length) return null;

  // Use the first self-identifying, range-verified file as the identity anchor.
  // Then rank only candidates which prove they are the same byte-for-byte file.
  const identityAnchor = entries.find(entry => sameVerifiedMediaFile(entry, entry));
  const comparable = identityAnchor
    ? entries.filter(entry => sameVerifiedMediaFile(identityAnchor, entry))
    : entries;
  const primary = fastestVerified(comparable);
  if (!primary) return null;

  const all = [];
  for (const item of entries) {
    all.push(item);
    if (Array.isArray(item.mirrors)) all.push(...item.mirrors);
  }
  return {
    ...primary,
    mirrors: collectCompatibleMirrors(primary, all, limit),
  };
}

function createDownloadLinkResolver(options = {}) {
  const legacyBase = normalizeDomain(options.baseDomain || process.env.GDFLIX_BASE_DOMAIN || '');
  const configuredBases = options.baseDomains || process.env.GDFLIX_BASE_DOMAINS || '';
  const baseDomains = configuredBases
    ? parseDomainOptions(configuredBases, legacyBase ? [legacyBase] : DEFAULT_BASE_DOMAINS)
    : parseDomainOptions(legacyBase ? [legacyBase] : '', DEFAULT_BASE_DOMAINS);
  if (!baseDomains.length) throw new Error('At least one GDFLIX base domain must be configured');

  const intermediateDomains = parseDomainOptions(
    options.intermediateDomains || process.env.GDFLIX_INTERMEDIATE_DOMAINS || '',
    DEFAULT_INTERMEDIATE_DOMAINS
  );
  const finalDomains = parseDomainOptions(
    options.finalDomains || process.env.GDFLIX_REDIRECT_DOMAINS || '',
    DEFAULT_FINAL_DOMAINS
  );
  const preference = normalizePreference(options.optionPreference || process.env.GDFLIX_DOWNLOAD_PREFERENCE || '');
  const lookupAddresses = options.lookupAddresses || lookupPublicAddresses;
  const requestPage = options.requestPage || ((url, requestOptions) =>
    requestHtmlPage(url, { ...requestOptions, lookupAddresses }));
  const probeDownload = options.probeDownload || ((url, probeOptions) =>
    probeFinalDownloadUrl(url, { ...probeOptions, lookupAddresses, allowedDomains: finalDomains }));
  // GDFLIX_REDIRECT_DOMAINS is a GDFlix-specific restriction. DriveNext's
  // published ZipDisk worker is verified with the same SSRF checks but not
  // accidentally rejected by that unrelated environment setting.
  const probeDriveNextDownload = options.probeDriveNextDownload || options.probeDownload || ((url, probeOptions) =>
    probeFinalDownloadUrl(url, { ...probeOptions, lookupAddresses }));

  async function collectGdflixScriptCandidates(html, pageUrl, { deadline, signal } = {}) {
    const candidates = extractGdflixInlineScriptCandidates(html, pageUrl);
    const scriptUrls = extractGdflixPageScriptUrls(html, pageUrl);
    for (const scriptUrl of scriptUrls) {
      if (signal && signal.aborted) {
        const error = new Error('Resolution was cancelled');
        error.code = 'REQUEST_ABORTED';
        throw error;
      }
      const remaining = Number(deadline) - Date.now();
      if (remaining <= 0) {
        const error = new Error('The overall resolution time limit was reached');
        error.code = 'REQUEST_TIMEOUT';
        throw error;
      }
      try {
        const scriptPage = await requestPage(scriptUrl, {
          timeoutMs: Math.min(7000, remaining),
          deadline,
          maxBytes: 250_000,
          headers: { referer: pageUrl },
          signal,
        });
        const status = Number(scriptPage && scriptPage.statusCode) || 0;
        const headers = scriptPage && scriptPage.headers || {};
        const contentType = String(headers['content-type'] || headers['Content-Type'] || '').toLowerCase();
        if (status >= 200 && status < 300
            && (!contentType || /javascript|ecmascript|text\/plain/i.test(contentType))) {
          candidates.push(...extractGdflixScriptCandidates(scriptPage.body, pageUrl));
        }
      } catch (error) {
        if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
      }
    }
    return dedupeGdflixScriptCandidates(candidates);
  }

  // DriveNext has its own page contract and is kept outside the GDFlix/HubCloud parsers.
  const resolveDriveNext = createDriveNextAdapter({
    requestPage,
    probeDownload: probeDriveNextDownload,
  });
  const resolveItsFridayPages = createDriveNextAdapter({
    requestPage,
    probeDownload: probeDriveNextDownload,
    isSourceHost: isItsFridayHost,
    sourceName: 'ItsFriday',
    viaPrefix: 'itsfriday-to-drivenext',
  });
  // Exact observed BusyCDN/FastDL/InstaVids hosts are routed through this bounded
  // redirect/page scraper; arbitrary pages.dev hosts remain unsupported.
  const resolveDownloadWrappers = createDriveNextAdapter({
    requestPage,
    probeDownload: probeDriveNextDownload,
    isSourceHost: isDownloadWrapperHost,
    sourceName: 'Download wrapper',
    viaPrefix: 'download-wrapper',
  });

  async function fetchHubCloudGeneratorPage(rawPageUrl, deadline, signal, referer = '') {
    const target = normalizeHttpsUrl(rawPageUrl);
    if (!isHubCloudGeneratorUrl(target.href, intermediateDomains)) {
      const error = new Error('Unsupported HubCloud generator URL'); error.code = 'UNSUPPORTED_GENERATOR_HOST'; throw error;
    }
    if (signal && signal.aborted) {
      const error = new Error('Resolution was cancelled'); error.code = 'REQUEST_ABORTED'; throw error;
    }
    const page = await requestPage(target.href, {
      timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now())),
      deadline, maxBytes: MAX_HTML_BYTES, headers: referer ? { referer } : {}, signal,
    });
    const status = Number(page.statusCode) || 0;
    if (status < 200 || status >= 300) {
      throw createUpstreamResponseError('HubCloud generator returned', page);
    }
    return { url: target.href, response: page, cookieHeader: '' };
  }

async function fetchHubCloudPage(rawPageUrl, deadline, signal, referer = '', initialCookies = '') {
    let target = normalizeHttpsUrl(rawPageUrl);
    let cookieHeader = String(initialCookies || '');
    if (referer) {
      try { if (new URL(referer).hostname !== target.hostname) cookieHeader = ''; } catch (_) { cookieHeader = ''; }
    }
    for (let hop = 0; hop <= 4; hop += 1) {
      if (signal && signal.aborted) {
        const error = new Error('Resolution was cancelled'); error.code = 'REQUEST_ABORTED'; throw error;
      }
      if (!isHubCloudHost(target.hostname, intermediateDomains)) {
        const error = new Error('HubCloud page redirected outside supported provider hosts');
        error.code = 'UNSUPPORTED_REDIRECT_HOST'; throw error;
      }
      const headers = {};
      if (cookieHeader) headers.cookie = cookieHeader;
      if (referer) headers.referer = referer;
      const page = await requestPage(target.href, {
        timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now())),
        deadline, maxBytes: MAX_HTML_BYTES, headers, signal,
      });
      cookieHeader = mergeCookieHeaders(cookieHeader, page.headers);
      const status = Number(page.statusCode) || 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = page.headers && (page.headers.location || page.headers.Location);
        if (!location) { const error = new Error('HubCloud redirect had no target'); error.code = 'INVALID_REDIRECT'; throw error; }
        const next = normalizeHttpsUrl(location, target.href);
        if (!isHubCloudHost(next.hostname, intermediateDomains)) {
          const error = new Error('HubCloud redirected outside supported provider hosts');
          error.code = 'UNSUPPORTED_REDIRECT_HOST'; throw error;
        }
        if (next.hostname !== target.hostname) cookieHeader = '';
        target = next; continue;
      }
      if (status < 200 || status >= 300) {
        throw createUpstreamResponseError('HubCloud returned', page);
      }
      return { url: target.href, response: page, cookieHeader };
    }
    const error = new Error('HubCloud redirect chain exceeded the safety limit'); error.code = 'TOO_MANY_REDIRECTS'; throw error;
  }

function waitForHubCloudRetry(delayMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      const error = new Error('Resolution was cancelled');
      error.code = 'REQUEST_ABORTED';
      reject(error);
      return;
    }
    let timer;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      const error = new Error('Resolution was cancelled');
      error.code = 'REQUEST_ABORTED';
      reject(error);
    };
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function withHubCloudProbeLock(rawUrl, task) {
  let hostname = '';
  try { hostname = new URL(rawUrl).hostname.toLowerCase(); } catch (_) {}
  if (!hostname) return task();

  const previous = hubCloudProbeQueues.get(hostname) || Promise.resolve();
  let release;
  const slot = new Promise(resolve => { release = resolve; });
  const queued = previous.then(() => slot, () => slot);
  hubCloudProbeQueues.set(hostname, queued);
  await previous.catch(() => {});

  try {
    return await task();
  } finally {
    release();
    if (hubCloudProbeQueues.get(hostname) === queued) hubCloudProbeQueues.delete(hostname);
  }
}

  async function resolveNestedProviderUrl(candidateUrl, { deadline, signal, allowHubCloud = true } = {}) {
    const host = candidateUrl.hostname;
    let nested = null;
    if (allowHubCloud && isHubCloudHost(host, intermediateDomains)) {
      nested = await resolveHubCloud(candidateUrl, { signal, deadline });
    } else if (isDriveNextHost(host)) {
      nested = await resolveDriveNext(candidateUrl, { signal, deadline });
    } else if (isDownloadWrapperHost(host)) {
      nested = await resolveDownloadWrappers(candidateUrl, { signal, deadline });
    } else if (isItsFridayHost(host)) {
      nested = await resolveItsFriday(candidateUrl, { signal, deadline });
    } else {
      return null;
    }
    if (!nested || !nested.resolvedUrl) return null;
    const resolved = normalizeHttpsUrl(nested.resolvedUrl);
    if (finalDomains.length && !isHostWithinAnyDomain(resolved.hostname, finalDomains)) return null;
    return nested;
  }

  async function resolveHubCloud(initial, resolveOptions = {}) {
    const signal = resolveOptions.signal;
    const deadline = Number(resolveOptions.deadline) || Date.now() + RESOLUTION_TIMEOUT_MS;
    const emitStep = payload => {
      try {
        if (typeof resolveOptions.onProgress === 'function') resolveOptions.onProgress(payload);
      } catch (_) {}
    };
    const ensureActive = () => {
      if (signal && signal.aborted) { const error = new Error('Resolution was cancelled'); error.code = 'REQUEST_ABORTED'; throw error; }
      if (Date.now() >= deadline) { const error = new Error('The overall resolution time limit was reached'); error.code = 'REQUEST_TIMEOUT'; throw error; }
    };
    emitStep({
      pct: 32,
      label: 'Opening Page',
      status: `Opening ${initial.hostname} and looking for the server page...`,
      quoteKey: 'connecting',
    });
    const initialPage = await fetchHubCloudPage(initial.href, deadline, signal);
    let linksPage = initialPage;
    const externalPublishedLinks = [];
    const downloadPageUrl = extractHubCloudDownloadPageLink(initialPage.response.body, initialPage.url);
    if (downloadPageUrl && downloadPageUrl !== initialPage.url) {
      const next = normalizeHttpsUrl(downloadPageUrl, initialPage.url);
      emitStep({
        pct: 48,
        label: 'Reading Mirrors',
        status: 'Opening HubCloud server list (R2, FSL, Worker, 10Gbps)...',
        quoteKey: 'scanning',
      });
      if (isHubCloudHost(next.hostname, intermediateDomains)) {
        linksPage = await fetchHubCloudPage(next.href, deadline, signal, initialPage.url, initialPage.cookieHeader);
      } else if (isHubCloudGeneratorUrl(next.href, intermediateDomains)) {
        linksPage = await fetchHubCloudGeneratorPage(next.href, deadline, signal, initialPage.url);
      } else {
        externalPublishedLinks.push({
          href: next.href,
          optionType: /\.dev$/i.test(next.hostname) ? 'cf-worker' : 'direct-worker',
          label: 'HubCloud published direct link',
          server: 'HubCloud published direct link',
          serverPriority: getHubCloudServerPriority('CF Worker', next.href),
          pageCandidate: false,
        });
      }
    }

    const pageMeta = extractPageMediaMeta(linksPage.response.body);
    if (!pageMeta.title || !pageMeta.pageSize) {
      const initialMeta = extractPageMediaMeta(initialPage.response.body);
      if (!pageMeta.title) pageMeta.title = initialMeta.title;
      if (!pageMeta.pageSize) pageMeta.pageSize = initialMeta.pageSize;
    }

    const candidates = [
      ...externalPublishedLinks,
      ...extractHubCloudServerLinks(linksPage.response.body, linksPage.url, intermediateDomains),
      ...(linksPage.url !== initialPage.url
        ? extractHubCloudServerLinks(initialPage.response.body, initialPage.url, intermediateDomains)
            .filter(item => item.href !== downloadPageUrl)
        : []),
    ];
    const expanded = [];
    const visited = new Set([initialPage.url, linksPage.url]);
    for (const candidate of candidates) {
      ensureActive();
      const target = normalizeHttpsUrl(candidate.href, linksPage.url);
      const nestedIndex = candidate.optionType === 'index'
        && isHubCloudHost(target.hostname, intermediateDomains);
      const nestedProvider = candidate.pageCandidate
        && isHubCloudHost(target.hostname, intermediateDomains) && !visited.has(target.href);
      if ((nestedIndex || nestedProvider) && visited.size < 6) {
        visited.add(target.href);
        try {
          const nested = await fetchHubCloudPage(target.href, deadline, signal, linksPage.url, linksPage.cookieHeader);
          const nestedHtml = String(nested.response.body || '');
          const nestedSeen = new Set([nested.url]);
          for (const item of extractHubCloudServerLinks(nestedHtml, nested.url, intermediateDomains).filter(i => !i.pageCandidate)) {
            nestedSeen.add(item.href);
            expanded.push(item);
          }
          for (const item of extractIndexCandidates(nestedHtml, nested.url)) {
            nestedSeen.add(item.href);
            expanded.push({
              ...item,
              optionType: 'index-file',
              label: item.label || 'HubCloud index file',
              server: item.label || 'HubCloud index file',
              serverPriority: getHubCloudServerPriority(item.label || 'index', item.href),
              pageCandidate: false,
            });
          }
          for (const workerUrl of extractInlineWorkerUrls(nestedHtml, nested.url, nestedSeen)) {
            const isR2 = /r2\.dev$|cloudflarestorage\.com$/i.test(workerUrl.hostname);
            const server = isR2 ? 'Cloudflare R2' : 'CF Worker';
            expanded.push({
              href: workerUrl.href,
              optionType: isR2 ? 'cf-storage' : 'cf-worker',
              label: server,
              server,
              serverType: 'direct',
              serverPriority: getHubCloudServerPriority(server, workerUrl.href),
              pageCandidate: false,
            });
          }
        } catch (error) {
          if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
        }
      } else if (!candidate.pageCandidate) {
        expanded.push(candidate);
      }
    }

    const unique = [...new Map(expanded.map(item => [item.href, item])).values()]
      .filter(item => item.optionType !== 'index' && item.optionType !== 'hubcloud-page')
      .sort((a, b) =>
        (a.serverPriority == null ? 11 : Number(a.serverPriority))
        - (b.serverPriority == null ? 11 : Number(b.serverPriority))
      )
      .slice(0, 18);

    if (unique.length) {
      emitStep({
        pct: 72,
        label: 'Testing Speed',
        status: `Testing ${unique.length} HubCloud server${unique.length === 1 ? '' : 's'} to find the fastest download...`,
        quoteKey: 'speed_test',
      });
    }

    async function probeOneWithRetry(candidateUrl) {
      return withHubCloudProbeLock(candidateUrl, async () => {
        const first = await probeDownload(candidateUrl, { signal, deadline, maxRedirects: 5 });
        if (!first || Number(first.statusCode) !== 429) return first;
        const advertisedDelay = Number(first.retryAfterMs) || 0;
        const retryDelay = advertisedDelay > 0 ? advertisedDelay : 1000;
        if (retryDelay > 3000 || Date.now() + retryDelay >= deadline) return first;
        await waitForHubCloudRetry(retryDelay, signal);
        ensureActive();
        return probeDownload(candidateUrl, { signal, deadline, maxRedirects: 5 });
      });
    }

    async function forceScrapeMirrorPage(mirrorUrl) {
      const target = normalizeHttpsUrl(mirrorUrl, linksPage.url);
      if (isHostWithinAnyDomain(target.hostname, BLOCKED_FINAL_DOMAINS) || UTILITY_JUNK_HOST_RE.test(target.hostname)) return null;
      const page = await requestPage(target.href, {
        timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now())),
        deadline,
        maxBytes: MAX_HTML_BYTES,
        headers: { referer: linksPage.url },
        signal,
      });
      if (Number(page.statusCode) < 200 || Number(page.statusCode) >= 300) return null;
      const html = String(page.body || '');
      const subLinks = [
        ...extractHubCloudServerLinks(html, target.href, intermediateDomains).filter(item => !item.pageCandidate),
        ...extractDownloadOptions(html, target.href),
        ...extractIndexCandidates(html, target.href).map(item => ({ href: item.href, label: item.label })),
        ...extractInlineWorkerUrls(html, target.href, new Set([target.href])).map(u => ({ href: u.href, label: 'CF Worker' })),
      ];
      const genNext = extractHubCloudDownloadPageLink(html, target.href);
      if (genNext && genNext !== target.href) subLinks.unshift({ href: genNext, label: 'Direct link' });
      const uniqueSub = [...new Map(subLinks.map(item => [item.href, item])).values()].slice(0, 4);
      for (const sub of uniqueSub) {
        ensureActive();
        const subProbe = await probeOneWithRetry(sub.href).catch(err => {
          if (err && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(err.code)) throw err;
          return null;
        });
        if (subProbe && subProbe.ok && subProbe.resolvedUrl) return subProbe;
      }
      return null;
    }

    // Probe across distinct mirror hosts in bounded parallel batches while
    // keeping same-host requests (e.g. R2 buckets) strictly serialized.
    const successful = [];
    const failedProbes = [];
    let nonPlayableCandidateCount = 0;
    let nextIdx = 0;
    const workerCount = Math.min(HUBCLOUD_PARALLEL_PROBES, unique.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (nextIdx < unique.length) {
        const index = nextIdx++;
        ensureActive();
        const candidate = unique[index];
        const candidateUrl = candidate.href;
        let probe;
        try {
          probe = await probeOneWithRetry(candidateUrl);
        } catch (error) {
          if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
          let host = '';
          try { host = new URL(candidateUrl).hostname; } catch (_) {}
          failedProbes.push({
            option: String(candidate.optionType || 'other').slice(0, 40),
            host,
            reason: String(error && (error.code || error.message) || 'probe-failed').slice(0, 80),
          });
          continue;
        }
        ensureActive();
        if (!probe || !probe.ok || !probe.resolvedUrl) {
          let nestedResolved = null;
          try {
            const parsedCandidate = normalizeHttpsUrl(candidateUrl, linksPage.url);
            if (isDriveNextHost(parsedCandidate.hostname)
                || isDownloadWrapperHost(parsedCandidate.hostname)
                || isItsFridayHost(parsedCandidate.hostname)) {
              nestedResolved = await resolveNestedProviderUrl(parsedCandidate, { deadline, signal, allowHubCloud: false });
            } else if (probe && Number(probe.statusCode) === 200 && probe.reason === 'not-a-file-response') {
              const forceProbed = await forceScrapeMirrorPage(candidateUrl);
              if (forceProbed && forceProbed.ok && forceProbed.resolvedUrl) {
                probe = forceProbed;
              }
            }
          } catch (error) {
            if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
          }
          if (nestedResolved) {
            const nestedResult = {
              ...nestedResolved,
              option: 'hubcloud',
              optionLabel: candidate.label || candidate.server || nestedResolved.optionLabel || 'HubCloud download mirror',
              via: 'hubcloud-' + candidate.optionType,
              server: candidate.server || candidate.label || '',
              serverPriority: candidate.serverPriority == null ? getHubCloudServerPriority(candidate.label, candidate.href) : Number(candidate.serverPriority),
            };
            if (resolveOptions.purpose === 'stream' && !isPlayableMediaResult(nestedResult)) {
              nonPlayableCandidateCount += 1;
              failedProbes.push({ option: String(candidate.optionType || 'other').slice(0, 40), host: String(nestedResult.host || '').slice(0, 120), reason: 'non-playable-media-or-archive' });
            } else {
              successful.push({ result: nestedResult, index });
            }
            continue;
          }
        }
        if (!probe || !probe.ok || !probe.resolvedUrl) {
          let host = '';
          try { host = new URL(candidateUrl).hostname; } catch (_) {}
          failedProbes.push({
            option: String(candidate.optionType || 'other').slice(0, 40),
            host,
            statusCode: Number(probe && probe.statusCode) || 0,
            reason: String(probe && probe.reason || 'not-a-file-response').slice(0, 80),
          });
          continue;
        }
        const resolved = normalizeHttpsUrl(probe.resolvedUrl);
        const candidateResult = {
          resolvedUrl: resolved.href, host: probe.host || resolved.hostname,
          option: 'hubcloud', optionLabel: candidate.label || candidate.server || 'HubCloud download mirror',
          via: 'hubcloud-' + candidate.optionType, server: candidate.server || candidate.label || '',
          serverPriority: candidate.serverPriority == null ? getHubCloudServerPriority(candidate.label, candidate.href) : Number(candidate.serverPriority),
          redirects: Number(probe.redirects) || 0,
          statusCode: Number(probe.statusCode) || 0,
          rangeSupported: Number(probe.statusCode) === 206,
          verified: true,
          filename: String(probe.filename || '').trim() || pageMeta.title || extractFilenameFromUrl(resolved.href), contentLength: Number(probe.contentLength) || 0,
          contentType: String(probe.contentType || ''), speedMbps: Number(probe.speedMbps) || 0,
          ...(probe.etag ? { etag: String(probe.etag).slice(0, 256) } : {}),
          ...(probe.lastModified ? { lastModified: String(probe.lastModified).slice(0, 128) } : {}),
        };
        if (resolveOptions.purpose === 'stream' && !isPlayableMediaResult(candidateResult)) {
          nonPlayableCandidateCount += 1;
          failedProbes.push({ option: String(candidate.optionType || 'other').slice(0, 40), host: String(candidateResult.host || '').slice(0, 120), statusCode: Number(probe.statusCode) || 0, reason: 'non-playable-media-or-archive' });
          continue;
        }
        successful.push({ result: candidateResult, index });
      }
    }));
    ensureActive();
    successful.sort((a, b) =>
      (Number(b.result.speedMbps) || 0) - (Number(a.result.speedMbps) || 0)
      || (a.result.serverPriority == null ? 11 : Number(a.result.serverPriority))
        - (b.result.serverPriority == null ? 11 : Number(b.result.serverPriority))
      || a.index - b.index
    );
    if (successful.length) {
      const { serverPriority, ...winner } = successful[0].result;
      winner.mirrors = collectCompatibleMirrors(winner, successful, 2);
      if (pageMeta.title) winner.pageTitle = pageMeta.title;
      if (pageMeta.pageSize) winner.pageSize = pageMeta.pageSize;
      return winner;
    }
    const quotaBlocked = failedProbes.some(item => item.reason === 'download-quota-exceeded');
    if (resolveOptions.purpose === 'stream' && nonPlayableCandidateCount > 0) {
      const error = new Error('HubCloud links were verified as downloadable files, but the available destination is an archive or other non-media file, not a playable stream.');
      error.code = 'NO_PLAYABLE_MEDIA_LINK';
      error.probeReason = 'archive-or-non-media-only';
      error.candidatesChecked = candidates.length;
      throw error;
    }
    const error = new Error(quotaBlocked
      ? 'HubCloud server download quota exceeded on provider backend (HTTP 403: Google Drive downloadQuotaExceeded).'
      : candidates.length
        ? 'HubCloud servers were checked, but none returned a verified direct download'
        : 'No HubCloud Download page or server links were found');
    error.code = 'NO_WORKING_DOWNLOAD_LINK';
    error.probeDiagnostics = failedProbes.slice(0, 12);
    throw error;
  }

  async function resolveItsFriday(initial, resolveOptions = {}) {
    const signal = resolveOptions.signal;
    const deadline = Number(resolveOptions.deadline) || Date.now() + RESOLUTION_TIMEOUT_MS;
    try {
      if (typeof resolveOptions.onProgress === 'function') {
        resolveOptions.onProgress({
          pct: 36,
          label: 'Checking Link',
          status: `Following ${initial.hostname} link and checking download speed...`,
          quoteKey: 'connecting',
        });
      }
    } catch (_) {}
    if (signal && signal.aborted) {
      const error = new Error('Resolution was cancelled');
      error.code = 'REQUEST_ABORTED';
      throw error;
    }

    // Keep the direct-file fast path, but hand HTML/DriveNext redirects to
    // the provider-aware multi-hop scraper instead of treating them as files.
    const probe = await probeDriveNextDownload(initial.href, {
      signal,
      deadline,
      maxRedirects: 5,
    });
    if (probe && probe.ok && probe.resolvedUrl) {
      const resolved = normalizeHttpsUrl(probe.resolvedUrl);
      const isHtml = /text\/html|application\/xhtml\+xml/i.test(String(probe.contentType || ''));
      if (!isHtml && !isDriveNextHost(resolved.hostname) && !isItsFridayHost(resolved.hostname)) {
        return {
          resolvedUrl: resolved.href,
          host: probe.host || resolved.hostname,
          option: 'itsfriday',
          optionLabel: 'ItsFriday direct download',
          via: 'itsfriday-worker',
          redirects: Number(probe.redirects) || 0,
          statusCode: Number(probe.statusCode) || 0,
          rangeSupported: Number(probe.statusCode) === 206,
          verified: true,
          filename: String(probe.filename || '').trim() || extractFilenameFromUrl(resolved.href),
          contentLength: Number(probe.contentLength) || 0,
          contentType: String(probe.contentType || ''),
          speedMbps: Number(probe.speedMbps) || 0,
          sourceProvider: 'itsfriday',
          providerChain: ['itsfriday'],
          pagesVisited: 0,
          candidatesChecked: 1,
        };
      }
    }

    return resolveItsFridayPages(initial, { ...resolveOptions, deadline });
  }

  async function resolveFourXFour(initial, resolveOptions = {}, depth = 0) {
    const signal = resolveOptions.signal;
    const deadline = Number(resolveOptions.deadline) || Date.now() + RESOLUTION_TIMEOUT_MS;
    const emitStep = payload => {
      try {
        if (typeof resolveOptions.onProgress === 'function') resolveOptions.onProgress(payload);
      } catch (_) {}
    };
    if (signal && signal.aborted) {
      const error = new Error('Resolution was cancelled');
      error.code = 'REQUEST_ABORTED';
      throw error;
    }

    const packMatch = initial.pathname.match(/^\/packs?\/([A-Za-z0-9_-]+)/i);
    if (packMatch && depth < 1) {
      emitStep({
        pct: 45,
        label: 'Reading Pack',
        status: 'Opening 4x4DL pack and reading episode links...',
        quoteKey: 'pack',
      });
      const packSlug = packMatch[1];
      const packApi = `${initial.origin}/api/packs/${encodeURIComponent(packSlug)}`;
      const packRes = await requestPage(packApi, {
        timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now())),
        deadline,
        maxBytes: 256 * 1024,
        headers: { accept: 'application/json', referer: initial.href },
        signal,
      });
      if (Number(packRes.statusCode) >= 200 && Number(packRes.statusCode) < 300) {
        let packJson = null;
        try { packJson = JSON.parse(String(packRes.body || '')); } catch (_) {}
        const files = extractFourXFourPackLinks(packJson, initial.href);
        for (const item of files.slice(0, 3)) {
          try {
            const child = await resolveFourXFour(normalizeHttpsUrl(item.href, initial.href), { signal, deadline }, depth + 1);
            if (child && child.resolvedUrl) {
              child.packFiles = files.map(f => f.href);
              return child;
            }
          } catch (err) {
            if (err && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT', 'PROVIDER_INTERACTION_REQUIRED'].includes(err.code)) throw err;
          }
        }
      }
      const error = new Error('No working download links were found in this 4x4DL pack.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }

    const dlMatch = initial.pathname.match(/^\/dl\/([A-Za-z0-9_-]+)/i);
    if (!dlMatch) {
      const error = new Error('No downloadable slug found on this 4x4DL URL.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }
    const slug = dlMatch[1];
    emitStep({
      pct: 36,
      label: 'Opening 4x4DL',
      status: 'Reading 4x4DL file details and requesting direct link...',
      quoteKey: 'connecting',
    });
    const metaApi = `${initial.origin}/api/dl/${encodeURIComponent(slug)}`;
    const metaRes = await requestPage(metaApi, {
      timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now())),
      deadline,
      maxBytes: 128 * 1024,
      headers: { accept: 'application/json', referer: initial.href },
      signal,
    });
    if (Number(metaRes.statusCode) < 200 || Number(metaRes.statusCode) >= 300) {
      throw createUpstreamResponseError('4x4DL metadata endpoint returned', metaRes);
    }

    let metaJson = null;
    try { metaJson = JSON.parse(String(metaRes.body || '')); } catch (_) {}
    if (!metaJson || typeof metaJson !== 'object') {
      const error = new Error('4x4DL returned invalid metadata payload.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }
    if (metaJson.redirect) {
      const redirected = normalizeHttpsUrl(metaJson.redirect, initial.href);
      if (isFourXFourHost(redirected.hostname) && depth < 1) {
        return resolveFourXFour(redirected, { signal, deadline }, depth + 1);
      }
    }
    if (metaJson.expired || (metaJson.downloadsRemaining !== null && metaJson.downloadsRemaining !== undefined && Number(metaJson.downloadsRemaining) <= 0)) {
      const error = new Error(metaJson.expired ? 'This 4x4DL link has expired.' : 'This 4x4DL link has reached its download limit.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }
    if (metaJson.requiresPassword) {
      const error = new Error('This 4x4DL link requires a password.');
      error.code = 'PROVIDER_INTERACTION_REQUIRED';
      throw error;
    }

    const ticketApi = `${initial.origin}/api/dl/${encodeURIComponent(slug)}/ticket`;
    const ticketRes = await requestPage(ticketApi, {
      method: 'POST',
      body: '{}',
      timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now())),
      deadline,
      maxBytes: 128 * 1024,
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        origin: initial.origin,
        referer: initial.href,
      },
      signal,
    });
    if (Number(ticketRes.statusCode) < 200 || Number(ticketRes.statusCode) >= 300) {
      const error = new Error('4x4DL ticket generation failed with HTTP ' + ticketRes.statusCode);
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      error.statusCode = Number(ticketRes.statusCode) || 0;
      throw error;
    }

    let ticketJson = null;
    try { ticketJson = JSON.parse(String(ticketRes.body || '')); } catch (_) {}
    const streamUrl = String(ticketJson?.streamUrl || '').trim();
    if (!streamUrl) {
      const error = new Error('4x4DL did not return a download stream URL.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }
    const normalizedStream = normalizeHttpsUrl(streamUrl, initial.href);
    emitStep({
      pct: 78,
      label: 'Testing Speed',
      status: 'Testing 4x4DL download speed and confirming file details...',
      quoteKey: 'speed_test',
    });
    const probe = await probeDriveNextDownload(normalizedStream.href, {
      signal,
      deadline,
      maxRedirects: 5,
    });
    if (!probe || !probe.ok || !probe.resolvedUrl) {
      const error = new Error('4x4DL stream endpoint did not pass direct-file verification.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }
    const resolved = normalizeHttpsUrl(probe.resolvedUrl);
    return {
      resolvedUrl: resolved.href,
      host: probe.host || resolved.hostname,
      option: '4x4dl',
      optionLabel: '4x4DL Direct',
      via: '4x4dl-ticket',
      redirects: Number(probe.redirects) || 0,
      statusCode: Number(probe.statusCode) || 0,
      rangeSupported: Number(probe.statusCode) === 206,
      verified: true,
      filename: String(probe.filename || metaJson.title || '').trim() || extractFilenameFromUrl(resolved.href),
      contentLength: Number(probe.contentLength) || Number(metaJson.sizeBytes) || 0,
      contentType: String(probe.contentType || metaJson.mimeType || ''),
      speedMbps: Number(probe.speedMbps) || 0,
      pageTitle: String(metaJson.title || '').trim(),
      sourceProvider: '4x4dl',
      providerChain: ['4x4dl'],
      pagesVisited: 2,
      candidatesChecked: 1,
    };
  }

  async function resolveTmbCloud(initial, resolveOptions = {}, depth = 0) {
    const signal = resolveOptions.signal;
    const deadline = Number(resolveOptions.deadline) || Date.now() + RESOLUTION_TIMEOUT_MS;
    let currentUrl = initial;
    const seen = new Set();
    let res = null;
    for (let step = 0; step <= 5; step += 1) {
      if (seen.has(currentUrl.href)) break;
      seen.add(currentUrl.href);
      res = await requestPage(currentUrl.href, {
        timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now())),
        deadline,
        maxBytes: MAX_HTML_BYTES,
        signal,
      });
      const code = Number(res?.statusCode) || 0;
      const loc = res?.headers?.location || res?.headers?.Location;
      if ([301, 302, 303, 307, 308].includes(code) && loc) {
        const next = normalizeHttpsUrl(loc, currentUrl.href);
        if (!isTmbCloudHost(next.hostname, intermediateDomains)) break;
        currentUrl = next;
        continue;
      }
      break;
    }
    const html = String(res?.body || '');
    const packLinks = depth < 1 ? extractTmbCloudPackLinks(html, currentUrl.href) : [];
    if (packLinks.length) {
      let interactionErr = null;
      for (const item of packLinks.slice(0, 3)) {
        try {
          const child = await resolveTmbCloud(normalizeHttpsUrl(item.href, currentUrl.href), { signal, deadline }, depth + 1);
          if (child && child.resolvedUrl) {
            child.packFiles = packLinks.map(f => f.href);
            return child;
          }
        } catch (err) {
          if (err && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(err.code)) throw err;
          if (err && err.code === 'PROVIDER_INTERACTION_REQUIRED' && !interactionErr) interactionErr = err;
        }
      }
      if (interactionErr) throw interactionErr;
    }
    if (/challenges\.cloudflare\.com\/turnstile|cf-turnstile|cf_turnstile_response/i.test(html)) {
      const error = new Error('This TMBCloud page requires Cloudflare Turnstile verification in your browser before generating a download link.');
      error.code = 'PROVIDER_INTERACTION_REQUIRED';
      throw error;
    }
    const error = new Error('No working download links were exposed on this TMBCloud page.');
    error.code = 'NO_WORKING_DOWNLOAD_LINK';
    throw error;
  }

  async function resolve(rawUrl, resolveOptions = {}) {
    const signal = resolveOptions.signal;
    const deadline = Date.now() + RESOLUTION_TIMEOUT_MS;
    const emitStep = payload => {
      try {
        if (typeof resolveOptions.onProgress === 'function') resolveOptions.onProgress(payload);
      } catch (_) {}
    };
    const ensureActive = () => {
      if (signal && signal.aborted) {
        const error = new Error('Resolution was cancelled');
        error.code = 'REQUEST_ABORTED';
        throw error;
      }
      if (Date.now() >= deadline) {
        const error = new Error('The overall resolution time limit was reached');
        error.code = 'REQUEST_TIMEOUT';
        throw error;
      }
    };
    const initial = canonicalizeKnownProviderUrl(rawUrl, {
      baseDomains,
      intermediateDomains,
      allowGdflixAlias: false,
    });
    const sourceProvider = isDriveNextHost(initial.hostname)
      ? 'drivenext'
      : isDownloadWrapperHost(initial.hostname)
        ? 'download-wrapper'
        : classifyResolverSource(initial.hostname, baseDomains, intermediateDomains);
    if (!sourceProvider) {
      const error = new Error('This URL is not on a configured download provider domain');
      error.code = 'UNSUPPORTED_SOURCE_HOST'; throw error;
    }
    if (sourceProvider === 'drivenext') return resolveDriveNext(initial, { ...resolveOptions, deadline });
    if (sourceProvider === 'download-wrapper') return resolveDownloadWrappers(initial, { ...resolveOptions, deadline });
    if (sourceProvider === 'hubcloud') return resolveHubCloud(initial, resolveOptions);
    if (sourceProvider === 'tmbcloud') return resolveTmbCloud(initial, { ...resolveOptions, deadline });
    if (sourceProvider === 'itsfriday') return resolveItsFriday(initial, resolveOptions);
    if (sourceProvider === '4x4dl') return resolveFourXFour(initial, { ...resolveOptions, deadline });

    let current = initial;
    const visited = new Set();
    let pageRedirects = 0;
    let candidateCount = 0;
    let activeGdflixDomainFallbackAttempted = false;
    emitStep({
      pct: 24,
      label: 'Opening Page',
      status: `Opening ${initial.hostname} and reading file name & size...`,
      quoteKey: 'connecting',
    });

    for (let step = 0; step <= MAX_REDIRECTS; step += 1) {
      ensureActive();
      if (visited.has(current.href)) {
        const error = new Error('A provider redirect loop was detected');
        error.code = 'REDIRECT_LOOP';
        throw error;
      }
      visited.add(current.href);

      const remaining = Math.max(1, deadline - Date.now());
      const response = await requestPage(current.href, {
        timeoutMs: Math.min(REQUEST_TIMEOUT_MS, remaining),
        deadline,
        maxBytes: MAX_HTML_BYTES,
        signal,
      });
      ensureActive();
      const status = Number(response.statusCode) || 0;
      const headers = response.headers || {};

      if (status === 403 && current.hostname === 'gdflix.dev' && !activeGdflixDomainFallbackAttempted) {
        const activeDomain = canonicalizeKnownProviderUrl(current, {
          baseDomains,
          intermediateDomains,
        });
        if (activeDomain.hostname !== current.hostname && !visited.has(activeDomain.href)) {
          activeGdflixDomainFallbackAttempted = true;
          current = activeDomain;
          pageRedirects += 1;
          continue;
        }
      }

      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = headers.location || headers.Location;
        if (!location) {
          const error = new Error('Provider returned a redirect without a destination');
          error.code = 'INVALID_REDIRECT';
          throw error;
        }
        const next = normalizeHttpsUrl(location, current.href);
        if (!isHostWithinAnyDomain(next.hostname, baseDomains)
            && !isIntermediateHost(next.hostname, intermediateDomains)) {
          const error = new Error('GDFlix page redirected outside the configured provider domains');
          error.code = 'UNSUPPORTED_REDIRECT_HOST';
          throw error;
        }
        pageRedirects += 1;
        current = next;
        if (isHubCloudHost(current.hostname, intermediateDomains)) {
          return resolveHubCloud(current, { ...resolveOptions, deadline });
        }
        continue;
      }

      if (status < 200 || status >= 300) {
        throw createUpstreamResponseError('Provider returned', response);
      }

      const contentType = String(headers['content-type'] || headers['Content-Type'] || '').toLowerCase();
      if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
        const error = new Error('GDFlix source did not return an HTML page with download options');
        error.code = 'UNSUPPORTED_CONTENT_TYPE';
        throw error;
      }

      const pageMeta = extractPageMediaMeta(response.body);
      const scriptCandidates = await collectGdflixScriptCandidates(response.body, current.href, { deadline, signal });
      const candidateMap = new Map();
      for (const candidate of [
        ...extractDownloadOptions(response.body, current.href),
        ...scriptCandidates,
      ]) {
        if (candidate && candidate.href && !candidateMap.has(candidate.href)) {
          candidateMap.set(candidate.href, candidate);
        }
      }
      const candidates = [...candidateMap.values()].slice(0, MAX_PARALLEL_CANDIDATES);
      candidateCount += candidates.length;
      if (candidates.length) {
        emitStep({
          pct: 52,
          label: 'Checking Servers',
          status: `Found ${candidates.length} download options on ${current.hostname} — testing speed & links...`,
          quoteKey: 'scanning',
        });
      }
      const byType = new Map();
      for (const candidate of candidates) {
        if (!byType.has(candidate.optionType)) byType.set(candidate.optionType, []);
        byType.get(candidate.optionType).push(candidate);
      }
      let nestedInteractionError = null;
      let nonPlayableCandidateCount = 0;

      async function fetchProviderPage(rawPageUrl) {
        let target = normalizeHttpsUrl(rawPageUrl, current.href);
        const sourceHost = new URL(current.href).hostname;
        let cookieHeader = target.hostname === sourceHost
          ? cookieHeaderFromResponse(response.headers)
          : '';
        for (let hop = 0; hop <= 4; hop += 1) {
          ensureActive();
          if (!isHostWithinAnyDomain(target.hostname, baseDomains)
              && !isIntermediateHost(target.hostname, intermediateDomains)) {
            const error = new Error('Provider page redirected outside configured source domains');
            error.code = 'UNSUPPORTED_REDIRECT_HOST';
            throw error;
          }
          const remainingPageTime = Math.max(1, deadline - Date.now());
          const pageHeaders = cookieHeader ? { cookie: cookieHeader } : {};
          const page = await requestPage(target.href, {
            timeoutMs: Math.min(REQUEST_TIMEOUT_MS, remainingPageTime),
            deadline,
            maxBytes: MAX_HTML_BYTES,
            headers: pageHeaders,
            signal,
          });
          ensureActive();
          cookieHeader = mergeCookieHeaders(cookieHeader, page.headers);
          const pageStatus = Number(page.statusCode) || 0;
          if ([301, 302, 303, 307, 308].includes(pageStatus)) {
            const location = page.headers && (page.headers.location || page.headers.Location);
            if (!location) {
              const error = new Error('Provider page returned a redirect without a destination');
              error.code = 'INVALID_REDIRECT';
              throw error;
            }
            const next = normalizeHttpsUrl(location, target.href);
            if (next.hostname !== target.hostname) cookieHeader = '';
            target = next;
            continue;
          }
          if (pageStatus < 200 || pageStatus >= 300) {
            throw createUpstreamResponseError('Provider page returned', page);
          }
          return { url: target.href, response: page, cookieHeader };
        }
        const error = new Error('Provider page redirect chain exceeded the safety limit');
        error.code = 'TOO_MANY_REDIRECTS';
        throw error;
      }

      async function submitProviderAction(page, optionType) {
        const action = extractTaskAction(page.response.body, page.url, optionType);
        if (!action) return '';
        const form = buildMultipartForm({
          action: action.action,
          key: action.key,
          action_token: action.actionToken,
        });
        const pageOrigin = new URL(page.url).origin;
        const headers = {
          'content-type': 'multipart/form-data; boundary=' + form.boundary,
          'x-token': new URL(page.url).hostname,
          origin: pageOrigin,
          referer: page.url,
        };
        const cookie = page.cookieHeader || cookieHeaderFromResponse(page.response.headers);
        if (cookie) headers.cookie = cookie;
        const remainingActionTime = Math.max(1, deadline - Date.now());
        const actionResponse = await requestPage(action.url, {
          method: 'POST',
          headers,
          body: form.body,
          timeoutMs: Math.min(REQUEST_TIMEOUT_MS, remainingActionTime),
          deadline,
          maxBytes: 128 * 1024,
          signal,
        });
        ensureActive();
        if (Number(actionResponse.statusCode) < 200 || Number(actionResponse.statusCode) >= 300) return '';
        let payload;
        try {
          payload = JSON.parse(String(actionResponse.body || ''));
        } catch (_) {
          return '';
        }
        if (!payload || typeof payload !== 'object') return '';
        const generated = payload.visit_url || payload.url || payload.Quick_url || payload.download_url || payload.link || '';
        if (!generated || typeof generated !== 'string') return '';
        try {
          return normalizeHttpsUrl(generated, action.url).href;
        } catch (_) {
          return '';
        }
      }

      async function probeCandidate(rawCandidateUrl, optionType, optionLabel) {
        ensureActive();
        const candidateUrl = normalizeHttpsUrl(rawCandidateUrl, current.href);
        if (finalDomains.length
            && !isHostWithinAnyDomain(candidateUrl.hostname, finalDomains)
            && !isHostWithinAnyDomain(candidateUrl.hostname, baseDomains)
            && !isIntermediateHost(candidateUrl.hostname, intermediateDomains)) {
          return null;
        }
        const optionPriority = Math.max(0, preference.indexOf(optionType))
          || (preference.includes(optionType) ? 0 : preference.length);
        const probeStartedAt = Date.now();
        if (isHubCloudHost(candidateUrl.hostname, intermediateDomains) || isDriveNextHost(candidateUrl.hostname)) {
          try {
            const nested = await resolveNestedProviderUrl(candidateUrl, { deadline, signal });
            if (nested && nested.resolvedUrl) {
              const resolved = normalizeHttpsUrl(nested.resolvedUrl);
              const nestedResult = {
                ...nested,
                resolvedUrl: resolved.href,
                option: optionType,
                optionLabel: nested.optionLabel || optionLabel,
                via: nested.via || ('gdflix-' + optionType),
                redirects: pageRedirects + (Number(nested.redirects) || 0),
                verified: true,
                filename: String(nested.filename || '').trim() || pageMeta.title || extractFilenameFromUrl(resolved.href),
                optionPriority,
                probeDurationMs: Math.max(0, Date.now() - probeStartedAt),
              };
              if (resolveOptions.purpose === 'stream' && !isPlayableMediaResult(nestedResult)) {
                nonPlayableCandidateCount += 1;
                return null;
              }
              return nestedResult;
            }
          } catch (error) {
            if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
            if (error && error.code === 'PROVIDER_INTERACTION_REQUIRED' && !nestedInteractionError) {
              nestedInteractionError = error;
            }
          }
          return null;
        }

        const probe = await probeDownload(candidateUrl.href, {
          signal,
          deadline,
          maxRedirects: 5,
        });
        const probeDurationMs = Math.max(0, Date.now() - probeStartedAt);
        ensureActive();
        if (!probe || !probe.ok || !probe.resolvedUrl) {
          if (optionType === 'direct-server-mgt'
              && /^(?:www\.)?transfer\.it$/i.test(candidateUrl.hostname)
              && probe && Number(probe.statusCode) === 200
              && probe.reason === 'not-a-file-response'
              && !nestedInteractionError) {
            const interaction = new Error('The published MGT destination opens a Transfer.it page that requires its normal browser interaction. Complete that step in your browser, then paste the generated file link.');
            interaction.code = 'PROVIDER_INTERACTION_REQUIRED';
            nestedInteractionError = interaction;
          }
          if (isDownloadWrapperHost(candidateUrl.hostname) || isItsFridayHost(candidateUrl.hostname)) {
            try {
              const nested = await resolveNestedProviderUrl(candidateUrl, { deadline, signal, allowHubCloud: false });
              if (nested && nested.resolvedUrl) {
                const resolved = normalizeHttpsUrl(nested.resolvedUrl);
                const nestedResult = {
                  ...nested,
                  resolvedUrl: resolved.href,
                  option: optionType,
                  optionLabel: nested.optionLabel || optionLabel,
                  via: nested.via || ('gdflix-' + optionType),
                  redirects: pageRedirects + (Number(nested.redirects) || 0),
                  verified: true,
                  filename: String(nested.filename || '').trim() || extractFilenameFromUrl(resolved.href),
                  optionPriority,
                  probeDurationMs: Math.max(0, Date.now() - probeStartedAt),
                };
                if (resolveOptions.purpose === 'stream' && !isPlayableMediaResult(nestedResult)) {
                  nonPlayableCandidateCount += 1;
                  return null;
                }
                return nestedResult;
              }
            } catch (error) {
              if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
              if (error && error.code === 'PROVIDER_INTERACTION_REQUIRED' && !nestedInteractionError) {
                nestedInteractionError = error;
              }
            }
          }
          return null;
        }
        const resolved = normalizeHttpsUrl(probe.resolvedUrl);
        const candidateResult = {
          resolvedUrl: resolved.href,
          host: probe.host || resolved.hostname,
          option: optionType,
          optionLabel,
          via: 'gdflix-' + optionType,
          redirects: pageRedirects + (Number(probe.redirects) || 0),
          statusCode: Number(probe.statusCode) || 0,
          rangeSupported: Number(probe.statusCode) === 206,
          verified: true,
          filename: String(probe.filename || '').trim() || pageMeta.title || extractFilenameFromUrl(resolved.href),
          contentLength: Number(probe.contentLength) || 0,
          contentType: String(probe.contentType || ''),
          speedMbps: Number(probe.speedMbps) || 0,
          ...(probe.etag ? { etag: String(probe.etag).slice(0, 256) } : {}),
          ...(probe.lastModified ? { lastModified: String(probe.lastModified).slice(0, 128) } : {}),
          optionPriority,
          probeDurationMs,
        };
        if (resolveOptions.purpose === 'stream' && !isPlayableMediaResult(candidateResult)) {
          nonPlayableCandidateCount += 1;
          return null;
        }
        return candidateResult;
      }

      // Freshly follow the provider's own Cloud action when the Cloud anchor is
      // an internal /cloud/ page. Its key/action token are parsed from this page
      // response and used only for this click; no token or generated URL is saved.
      async function tryCloudCandidate(candidate) {
        const parsed = new URL(candidate.href);
        if (isHostWithinAnyDomain(parsed.hostname, baseDomains) && /\/cloud\//i.test(parsed.pathname)) {
          try {
            const cloudPage = await fetchProviderPage(candidate.href);

            // Some live Cloud pages publish a ready-to-probe Cloud Resume Download
            // worker anchor instead of relying on the interactive generate() action.
            // Inspect labelled provider links only; never execute page scripts.
            const publishedLinks = extractDownloadOptions(cloudPage.response.body, cloudPage.url)
              .filter(item => item.href !== candidate.href);
            const publishedResults = await Promise.all(publishedLinks.slice(0, MAX_PARALLEL_CANDIDATES).map(async item => {
              try {
                return await probeCandidate(item.href, 'cloud', item.label || candidate.label);
              } catch (error) {
                if (error && error.code === 'REQUEST_ABORTED') throw error;
                return null;
              }
            }));
            const fastestPublished = fastestWithCompatibleMirrors(publishedResults, 2);
            if (fastestPublished) return fastestPublished;

            // Fall back to the provider POST only when a fresh non-empty action
            // token is present. Interactive Turnstile tokens are never synthesized.
            const generated = await submitProviderAction(cloudPage, 'cloud');
            if (generated) {
              const result = await probeCandidate(generated, 'cloud', candidate.label);
              if (result) return result;
            }
            const cloudHtml = String(cloudPage.response.body || '');
            if (/challenges\.cloudflare\.com\/turnstile|cf-turnstile/i.test(cloudHtml)
                && /cf_token\s*=\s*['"]\s*['"]|cf-turnstile/i.test(cloudHtml)
                && !nestedInteractionError) {
              const gateErr = new Error('This GDFlix Cloud page requires Cloudflare Turnstile verification in your browser before generating a link.');
              gateErr.code = 'PROVIDER_INTERACTION_REQUIRED';
              nestedInteractionError = gateErr;
            }
          } catch (error) {
            if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
          }
        }
        return probeCandidate(candidate.href, 'cloud', candidate.label);
      }

      // Index links (/wfile/, /zfile/, ?type=1, ...) are listing pages, not files.
      // Expand nested tabs cleanly and probe discovered worker/server/file links.
      async function tryIndexCandidate(candidate) {
        const parsed = new URL(candidate.href);
        if (isHostWithinAnyDomain(parsed.hostname, baseDomains)
            && /\/(?:wfile|zfile|index|list)\//i.test(parsed.pathname)) {
          try {
            const indexQueue = [candidate.href];
            const visitedIndexPages = new Set();
            const mergedMap = new Map();

            const collectIndexTab = async tabUrl => {
              visitedIndexPages.add(tabUrl);
              const indexPage = await fetchProviderPage(tabUrl);
              const collected = [
                ...extractIndexCandidates(indexPage.response.body, indexPage.url).map(item => ({ ...item, optionType: 'index' })),
                ...extractDownloadOptions(indexPage.response.body, indexPage.url),
              ];
              for (const item of collected) {
                let itemUrl;
                try { itemUrl = new URL(item.href); } catch (_) { continue; }
                const isNestedIndexPage = isHostWithinAnyDomain(itemUrl.hostname, baseDomains)
                  && /\/(?:wfile|zfile|index|list)\//i.test(itemUrl.pathname);
                if (isNestedIndexPage) {
                  if (!visitedIndexPages.has(item.href) && indexQueue.length < 4) {
                    indexQueue.push(item.href);
                  }
                  continue;
                }
                if (!mergedMap.has(item.href)) mergedMap.set(item.href, item);
              }
            };

            while (indexQueue.length && visitedIndexPages.size < 3) {
              const nextIndexUrl = indexQueue.shift();
              if (!visitedIndexPages.has(nextIndexUrl)) {
                await collectIndexTab(nextIndexUrl);
              }
            }

            let indexCandidates = [...mergedMap.values()];
            let indexResults = await Promise.all(indexCandidates.slice(0, MAX_PARALLEL_CANDIDATES).map(async item => {
              try {
                return await probeCandidate(item.href, item.optionType || 'index', item.label || candidate.label);
              } catch (error) {
                if (error && error.code === 'REQUEST_ABORTED') throw error;
                return null;
              }
            }));
            const verifiedIndexResults = indexResults.filter(Boolean);

            // Live GDFlix /wfile/ rotates fresh CF workers on ?type=2 and ?type=3
            // even when only ?type=1 is linked in the markup.
            if (/\/wfile\//i.test(parsed.pathname) && (mergedMap.size > 0 || visitedIndexPages.size > 1)) {
              emitStep({
                pct: 68,
                label: 'Checking Index',
                status: 'Checking extra Index server tabs for faster backup mirrors...',
                quoteKey: 'scanning',
              });
              for (const extraType of ['2', '3']) {
                if (visitedIndexPages.size >= 5) break;
                const extraUrl = new URL(parsed.href);
                extraUrl.searchParams.set('type', extraType);
                if (visitedIndexPages.has(extraUrl.href)) continue;
                const prevSize = mergedMap.size;
                try {
                  await collectIndexTab(extraUrl.href);
                } catch (error) {
                  if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
                  // Some rotating Index tabs are absent on a given file. Keep any
                  // verified results from the tabs already read.
                  continue;
                }
                if (mergedMap.size > prevSize) {
                  const newItems = [...mergedMap.values()].slice(prevSize, prevSize + 6);
                  const extraResults = await Promise.all(newItems.map(async item => {
                    try {
                      return await probeCandidate(item.href, item.optionType || 'index', item.label || candidate.label);
                    } catch (error) {
                      if (error && error.code === 'REQUEST_ABORTED') throw error;
                      return null;
                    }
                  }));
                  verifiedIndexResults.push(...extraResults.filter(Boolean));
                }
              }
            }
            if (verifiedIndexResults.length) {
              return fastestWithCompatibleMirrors(verifiedIndexResults, 2);
            }
          } catch (error) {
            if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
          }
        }
        return probeCandidate(candidate.href, 'index', candidate.label);
      }

      async function tryPublishedOptionPage(candidate) {
        const target = normalizeHttpsUrl(candidate.href, current.href);
        const isProviderPage = isHostWithinAnyDomain(target.hostname, baseDomains)
          && /\/(?:cloud|fsl|direct|server|mgt|download|dl|resume|r2)(?:\/|$)/i.test(target.pathname);
        if (!isProviderPage || target.href === current.href) {
          return probeCandidate(candidate.href, candidate.optionType, candidate.label);
        }

        try {
          const optionPage = await fetchProviderPage(target.href);
          const nestedCandidates = await collectGdflixScriptCandidates(
            optionPage.response.body,
            optionPage.url,
            { deadline, signal }
          );
          const byHref = new Map();
          for (const item of [
            ...extractDownloadOptions(optionPage.response.body, optionPage.url),
            ...nestedCandidates,
          ]) {
            if (item && item.href && item.href !== target.href && !byHref.has(item.href)) {
              byHref.set(item.href, item);
            }
          }

          const published = [...byHref.values()].slice(0, 8);
          if (published.length) {
            const results = await Promise.all(published.map(async item => {
              try {
                return await probeCandidate(
                  item.href,
                  item.optionType || candidate.optionType,
                  item.label || candidate.label
                );
              } catch (error) {
                if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
                return null;
              }
            }));
            const fastest = fastestWithCompatibleMirrors(results, 2);
            if (fastest) return fastest;
          }
        } catch (error) {
          if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
        }

        return probeCandidate(candidate.href, candidate.optionType, candidate.label);
      }

      // Check all discovered direct options concurrently. Each check requests only
      // a bounded 64 KiB range. If an Index option exists, a verified Instant DL
      // result is preferred; otherwise the fastest successful file response wins.
      const optionJobs = [];
      for (const optionType of preference) {
        for (const candidate of (byType.get(optionType) || [])) {
          if (optionJobs.length >= MAX_PARALLEL_CANDIDATES) break;
          optionJobs.push(async () => {
            ensureActive();
            if (optionType === 'cloud') return tryCloudCandidate(candidate);
            if (optionType === 'index') return tryIndexCandidate(candidate);
            if (['cloud-r2', 'fsl-v2-r2', 'direct-server-mgt'].includes(optionType)) {
              return tryPublishedOptionPage(candidate);
            }
            return probeCandidate(candidate.href, optionType, candidate.label);
          });
        }
      }

      // Use a fresh provider-generated Instant link only when a slot remains.
      if (optionJobs.length < MAX_PARALLEL_CANDIDATES) {
        optionJobs.push(async () => {
          const generated = await submitProviderAction({
            url: current.href,
            response,
          }, 'instant');
          if (!generated) return null;
          return probeCandidate(generated, 'instant', 'Instant DL (fresh action)');
        });
      }

      const attempts = await Promise.allSettled(optionJobs.map(async run => {
        const optionStartedAt = Date.now();
        try {
          const result = await run();
          return result ? {
            ...result,
            optionDurationMs: Math.max(0, Date.now() - optionStartedAt),
          } : null;
        } catch (error) {
          if (error && error.code === 'REQUEST_ABORTED') throw error;
          return null;
        }
      }));
      ensureActive();

      const successful = attempts
        .map((attempt, index) => attempt.status === 'fulfilled' && attempt.value
          ? { result: attempt.value, index }
          : null)
        .filter(Boolean)
        .sort((a, b) =>
          // Compare measured download throughput first. The configured order
          // (Instant DL, Cloud R2, FSL V2, ...) is a tie-breaker only.
          (Number(b.result.speedMbps) || 0) - (Number(a.result.speedMbps) || 0)
          || (Number(a.result.optionPriority) || 0) - (Number(b.result.optionPriority) || 0)
          || (Number(a.result.optionDurationMs) || 0) - (Number(b.result.optionDurationMs) || 0)
          || a.index - b.index
        );

      if (successful.length) {
        const { probeDurationMs, optionDurationMs, optionPriority, ...winner } = successful[0].result;
        const flatMirrors = [];
        for (const item of successful) {
          flatMirrors.push(item.result);
          if (Array.isArray(item.result.mirrors)) flatMirrors.push(...item.result.mirrors);
        }
        winner.mirrors = collectCompatibleMirrors(winner, flatMirrors, 2);
        if (pageMeta.title && !winner.pageTitle) winner.pageTitle = pageMeta.title;
        if (pageMeta.pageSize && !winner.pageSize) winner.pageSize = pageMeta.pageSize;
        return winner;
      }

      if (/^\/pack\/[A-Za-z0-9_-]+/i.test(current.pathname) && !resolveOptions._packChild) {
        emitStep({
          pct: 60,
          label: 'Reading Pack',
          status: 'Opening season pack and checking episode links inside...',
          quoteKey: 'pack',
        });
        const packFiles = extractGdflixPackLinks(response.body, current.href, baseDomains);
        for (const packItem of packFiles.slice(0, 3)) {
          ensureActive();
          try {
            const epResult = await resolve(packItem.href, {
              ...resolveOptions,
              _packChild: true,
            });
            if (epResult && epResult.resolvedUrl) {
              epResult.packFiles = packFiles.map(f => f.href);
              return epResult;
            }
          } catch (packError) {
            if (packError && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(packError.code)) throw packError;
            if (packError && packError.code === 'PROVIDER_INTERACTION_REQUIRED' && !nestedInteractionError) {
              nestedInteractionError = packError;
            }
          }
        }
      }

      if (nestedInteractionError) throw nestedInteractionError;
      if (resolveOptions.purpose === 'stream' && nonPlayableCandidateCount > 0) {
        const error = new Error('GDFlix published links resolved to archives or non-media files, not a playable MKV/MP4/WebM destination.');
        error.code = 'NO_PLAYABLE_MEDIA_LINK';
        error.probeReason = 'archive-or-non-media-only';
        error.candidatesChecked = candidateCount;
        throw error;
      }

      const error = new Error(candidateCount
        ? 'GDFlix Cloud, Fast DL, Instant DL and Index destinations were checked, but none passed download verification'
        : 'No Cloud, Fast DL, Instant DL or Index option was found on the GDFlix page');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }

    const error = new Error('The GDFlix page redirect chain exceeded the safety limit');
    error.code = 'TOO_MANY_REDIRECTS';
    throw error;
  }

  return {
    resolve,
    baseDomain: baseDomains[0],
    baseDomains,
    intermediateDomains,
    finalDomains,
    preference,
  };
}

const defaultResolver = createDownloadLinkResolver();

module.exports = {
  createDownloadLinkResolver,
  isAllowedHost,
  isFinalHost,
  isIntermediateHost,
  resolveDownloadLink: (url, options) => defaultResolver.resolve(url, options),
  parseRetryAfterMs,
  createUpstreamResponseError,
  isPublicIpAddress,
  isHostWithinDomain,
  isHostWithinAnyDomain,
  normalizeHttpsUrl,
  canonicalizeKnownProviderUrl,
  extractPageCandidate,
  extractDownloadOptions,
  extractIndexCandidates,
  classifyDownloadOption,
  extractFilenameFromUrl,
  extractPageMediaMeta,
  collectVerifiedMirrors,
  sameVerifiedMediaFile,
  collectCompatibleMirrors,
  fastestWithCompatibleMirrors,
  isArchiveDownloadResult,
  isPlayableMediaResult,
  extractHubCloudDownloadPageLink,
  extractHubCloudServerLinks,
  getHubCloudServerPriority,
  isHubCloudHost,
  isTmbCloudHost,
  UTILITY_JUNK_HOST_RE,
  isItsFridayHost,
  isFourXFourHost,
  isDriveNextHost,
  isDriveNextLandingHost,
  isDownloadWrapperHost,
  extractGdflixPackLinks,
  extractFourXFourPackLinks,
  extractDriveNextPackLinks,
  extractTmbCloudPackLinks,
  extractDriveNextCandidates,
  extractDriveNextScriptCandidates,
  extractDriveNextZipDiskCandidates,
  hasGatedDriveNextAction,
  classifyResolverSource,
  responseLooksLikeDownload,
  sniffContentTypeFromSample,
  verifyGeneratedDownloadUrl,
  probeFinalDownloadUrl,
  requestHtmlPage,
  lookupPublicAddresses,
};