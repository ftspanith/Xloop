'use strict';

const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');
const cheerio = require('cheerio');

const DEFAULT_BASE_DOMAINS = [
  'gdflix.vip', 'gdflix.io', 'gdflix.dev', 'gdflix.to', 'gdflix.one',
  'gdflix.link', 'gdflix.net', 'gdflix.dad', 'gdflix.cfd', 'gdflix.life',
  'gdflix.rest', 'gdflix.me', 'gdlink.dev',
];
const DEFAULT_INTERMEDIATE_DOMAINS = [
  'hubcloud.foo', 'hubcloud.one', 'hubcloud.art', 'hubcloud.cx',
  'hubcloud.lol', 'hubcloud.bz', 'hubcloud.club', 'hubcloud.in',
  'hubcloud.to', 'hubcloud.work', 'hubcloud.zone', 'hubcloud.dev',
  'hubcloud.me', 'hubcloud.best', 'drivehub.dev', 'drivehub.to',
  'drivehub.in', 'drivehub.online', 'tmbcloud.dev', 'tmbcloud.online', 'tmbcloud.cloud',
  'tmbcloud.lol',
];
// Final destinations are intentionally not pre-populated with generic file
// hosts. GDFLIX_REDIRECT_DOMAINS may narrow the hosts used by the three
// supported GDFlix options (Instant DL, Fast DL and Cloud).
const DEFAULT_FINAL_DOMAINS = [];
// These broad legacy providers are intentionally not treated as valid final
// destinations for the new GDFlix option flow.
const BLOCKED_FINAL_DOMAINS = [
  'drive.google.com', 'drive.usercontent.google.com', 'docs.google.com',
  'gofile.io', 'pixeldrain.com',
];
const DEFAULT_OPTION_PREFERENCE = ['cloud', 'fast', 'instant'];
const MAX_REDIRECTS = 8;
const MAX_HTML_BYTES = 1_500_000;
const REQUEST_TIMEOUT_MS = 8_000;
const RESOLUTION_TIMEOUT_MS = 12_000;
const DNS_LOOKUP_TIMEOUT_MS = 2_500;
const DOWNLOAD_PROBE_BYTES = 1024;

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

function classifyDownloadOption(value) {
  const label = String(value || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!label || /\bindex\b/.test(label)) return '';
  // FAST CLOUD / ZIPDISK is the Cloud generator route, not the Fast DL option.
  if (/\b(?:quick\s+)?cloud(?:\s*(?:dl|download|server|link))?\b|\bcloud\s+resume\b/.test(label)) return 'cloud';
  if (/\b(?:fast(?:\s*(?:dl|download|server|link))?|quick\s*download)\b/.test(label)) return 'fast';
  if (/\b(?:instant|insta)(?:\s*(?:dl|download|server|link))?\b|\b(?:dl|download)\s+(?:instant|insta)\b/.test(label)) return 'instant';
  return '';
}

function extractDownloadOptions(html, currentUrl) {
  const $ = cheerio.load(String(html || ''));
  const candidates = [];
  const seen = new Set();

  // Some GDFlix themes use buttons with window.open()/location handlers instead
  // of anchors. Read their literal URL argument; never execute provider JavaScript.
  const selector = '[href], [data-href], [data-url], [data-download-url], [data-link], [onclick]';
  $(selector).each((index, element) => {
    const node = $(element);
    const onclick = String(node.attr('onclick') || '');
    const jsTarget = onclick.match(/(?:window\.)?open\s*\(\s*['"]([^'"]+)['"]/i)
      || onclick.match(/(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*['"]([^'"]+)['"]/i);
    const rawHref = node.attr('href')
      || node.attr('data-download-url')
      || node.attr('data-href')
      || node.attr('data-url')
      || node.attr('data-link')
      || (jsTarget && jsTarget[1])
      || '';
    if (!rawHref || /^(?:#|javascript:|data:|mailto:|tel:)/i.test(rawHref.trim())) return;

    const label = [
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
    const optionType = classifyDownloadOption(label);
    if (!optionType) return;

    let target;
    try {
      target = normalizeHttpsUrl(rawHref, currentUrl);
    } catch (_) {
      return;
    }
    if (target.href === currentUrl || seen.has(optionType + '|' + target.href)) return;
    seen.add(optionType + '|' + target.href);
    candidates.push({
      href: target.href,
      optionType,
      label: String(label).replace(/\s+/g, ' ').slice(0, 120),
    });
  });

  return candidates;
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
      method: 'GET',
      agent,
      lookup: safeLookup,
      servername: parsed.hostname,
      headers: {
        'user-agent': 'XLOOP-LinkResolver/1.1 (+https://xloop.app)',
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        'accept-language': 'en-US,en;q=0.8',
        'cache-control': 'no-cache',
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
    request.end();
  });
}

function responseLooksLikeDownload(statusCode, headers, body) {
  if (![200, 206].includes(Number(statusCode))) return false;
  const contentType = String(headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const disposition = String(headers['content-disposition'] || '').toLowerCase();
  const contentRange = String(headers['content-range'] || '').toLowerCase();
  const contentLength = Number(headers['content-length'] || 0);
  const bodyBytes = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(String(body || ''));
  const prefix = Buffer.from(body || '').subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  const looksHtml = /^(?:<!doctype\s+html|<html|<head|<body|<script|<\?xml)/i.test(prefix);
  const looksJson = /^[{[]/.test(prefix) && /(?:error|message|captcha|login|not found)/i.test(prefix);
  if (looksHtml || looksJson) return false;

  const attachment = /attachment\b/.test(disposition);
  const rangedFile = /^bytes\s+\d+-\d+\/(?:\d+|\*)$/.test(contentRange);
  const mediaMime = /^(?:video|audio)\//i.test(contentType);
  // Inline media responses open a player instead of downloading. Only accept
  // video/audio when the origin explicitly marks the response as an attachment.
  if (mediaMime && !attachment) return false;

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
    if (isHostWithinAnyDomain(current.hostname, BLOCKED_FINAL_DOMAINS)) {
      return { ok: false, reason: 'unsupported-final-provider' };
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
    const timeoutMs = Math.max(1, Math.min(3_500, deadline - Date.now()));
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
          response.resume();
          finish(null, { ok: false, statusCode, reason: 'http-status' });
          return;
        }

        const chunks = [];
        let bytes = 0;
        response.on('data', chunk => {
          if (settled) return;
          const remaining = DOWNLOAD_PROBE_BYTES - bytes;
          if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
          bytes += Math.min(chunk.length, remaining);
          if (bytes >= DOWNLOAD_PROBE_BYTES) {
            const body = Buffer.concat(chunks);
            const ok = responseLooksLikeDownload(statusCode, headers, body);
            response.destroy();
            finish(null, { ok, statusCode, reason: ok ? '' : 'not-a-file-response' });
          }
        });
        response.on('end', () => {
          const body = Buffer.concat(chunks);
          const ok = responseLooksLikeDownload(statusCode, headers, body);
          finish(null, { ok, statusCode, reason: ok ? '' : 'not-a-file-response' });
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
      };
    }
    return { ok: false, reason: result && result.reason || 'not-a-file-response', statusCode: result && result.statusCode };
  }
  return { ok: false, reason: 'too-many-redirects' };
}

function normalizePreference(value) {
  const allowed = new Set(['cloud', 'fast', 'instant']);
  const parsed = String(value || '').split(',').map(item => item.trim().toLowerCase()).filter(item => allowed.has(item));
  return [...new Set(parsed.length ? parsed : DEFAULT_OPTION_PREFERENCE)];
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

  async function resolve(rawUrl, resolveOptions = {}) {
    const signal = resolveOptions.signal;
    const deadline = Date.now() + RESOLUTION_TIMEOUT_MS;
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
    const initial = normalizeHttpsUrl(rawUrl);
    if (!isHostWithinAnyDomain(initial.hostname, baseDomains)) {
      const error = new Error('This URL is not on a configured GDFlix domain');
      error.code = 'UNSUPPORTED_SOURCE_HOST';
      throw error;
    }

    let current = initial;
    const visited = new Set();
    let pageRedirects = 0;
    let candidateCount = 0;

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
        continue;
      }

      if (status < 200 || status >= 300) {
        const error = new Error('Provider returned HTTP ' + status);
        error.code = 'UPSTREAM_STATUS';
        error.statusCode = status;
        throw error;
      }

      const contentType = String(headers['content-type'] || headers['Content-Type'] || '').toLowerCase();
      if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
        const error = new Error('GDFlix source did not return an HTML page with download options');
        error.code = 'UNSUPPORTED_CONTENT_TYPE';
        throw error;
      }

      const candidates = extractDownloadOptions(response.body, current.href);
      candidateCount += candidates.length;
      const byType = new Map();
      for (const candidate of candidates) {
        if (!byType.has(candidate.optionType)) byType.set(candidate.optionType, []);
        byType.get(candidate.optionType).push(candidate);
      }

      // Try only the three supported GDFlix choices, one file at a time.
      // Candidates are verified on demand and never persisted.
      for (const optionType of preference) {
        for (const candidate of (byType.get(optionType) || [])) {
          ensureActive();
          if (finalDomains.length
              && !isHostWithinAnyDomain(new URL(candidate.href).hostname, finalDomains)) {
            continue;
          }
          const probe = await probeDownload(candidate.href, {
            signal,
            deadline,
            maxRedirects: 5,
          });
          ensureActive();
          if (!probe || !probe.ok || !probe.resolvedUrl) continue;
          const resolved = normalizeHttpsUrl(probe.resolvedUrl);
          return {
            resolvedUrl: resolved.href,
            host: probe.host || resolved.hostname,
            option: optionType,
            optionLabel: candidate.label,
            via: 'gdflix-' + optionType,
            redirects: pageRedirects + (Number(probe.redirects) || 0),
            verified: true,
          };
        }
      }

      const error = new Error(candidateCount
        ? 'GDFlix listed the supported download options, but none passed the download verification check'
        : 'No Instant DL, Fast DL or Cloud option was found on the GDFlix page');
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
  isPublicIpAddress,
  isHostWithinDomain,
  isHostWithinAnyDomain,
  normalizeHttpsUrl,
  extractPageCandidate,
  extractDownloadOptions,
  classifyDownloadOption,
  responseLooksLikeDownload,
  probeFinalDownloadUrl,
  lookupPublicAddresses,
};