'use strict';

const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');
const cheerio = require('cheerio');

const DEFAULT_BASE_DOMAIN = 'gdflix.io';
const DEFAULT_INTERMEDIATE_DOMAINS = ['hubcloud.foo'];
const DEFAULT_FINAL_DOMAINS = [
  'drive.google.com',
  'drive.usercontent.google.com',
  'docs.google.com',
  'gofile.io',
  'pixeldrain.com',
];
const MAX_REDIRECTS = 8;
const MAX_HTML_BYTES = 1_500_000;
const REQUEST_TIMEOUT_MS = 8_000;
const RESOLUTION_TIMEOUT_MS = 10_000;
const DNS_LOOKUP_TIMEOUT_MS = 2_500;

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

function isHostWithinDomain(hostname, domain) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  const base = normalizeDomain(domain);
  return Boolean(base && (host === base || host.endsWith('.' + base)));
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
    // Accept only global-unicast IPv6. Also reject translation/tunnelling
    // prefixes that can encapsulate private IPv4 destinations.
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
  if (!Array.isArray(addresses) || !addresses.length || !addresses.every(item => isPublicIpAddress(item.address))) {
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
  return finalDomains.some(domain => isHostWithinDomain(hostname, domain));
}

function isIntermediateHost(hostname, intermediateDomains) {
  return intermediateDomains.some(domain => isHostWithinDomain(hostname, domain));
}

function isAllowedHost(hostname, baseDomain, intermediateDomains, finalDomains) {
  return isHostWithinDomain(hostname, baseDomain)
    || isIntermediateHost(hostname, intermediateDomains)
    || isFinalHost(hostname, finalDomains);
}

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
      target = normalizeHttpsUrl(href, currentUrl.href);
    } catch (_) {
      return;
    }
    if (!isAllowedHost(target.hostname, baseDomain, intermediateDomains, finalDomains)) return;
    if (target.href === currentUrl.href) return;

    const label = [
      $(element).text(),
      $(element).attr('aria-label'),
      $(element).attr('title'),
      $(element).attr('class'),
    ].join(' ').toLowerCase();
    const downloadLabel = /download|drive|mirror|server|file|continue|proceed/.test(label);
    const pathHint = /download|file|drive|redirect|go\//i.test(target.pathname);
    const finalHost = isFinalHost(target.hostname, finalDomains);
    const intermediateHost = isIntermediateHost(target.hostname, intermediateDomains);
    const score = (finalHost ? 30 : 0) + (intermediateHost ? 16 : 0) + (downloadLabel ? 10 : 0) + (pathHint ? 5 : 0);
    if (!score) return;
    candidates.push({ href: target.href, kind: 'anchor', score, finalHost });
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
    if (lookupOptions && lookupOptions.all) {
      callback(null, addresses);
      return;
    }
    const chosen = addresses[0];
    callback(null, chosen.address, chosen.family);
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
        'user-agent': 'XLOOP-LinkResolver/1.0 (+https://xloop.app)',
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

function createDownloadLinkResolver(options = {}) {
  const baseDomain = normalizeDomain(options.baseDomain || process.env.GDFLIX_BASE_DOMAIN || DEFAULT_BASE_DOMAIN);
  if (!baseDomain) throw new Error('GDFLIX_BASE_DOMAIN must be a valid hostname');
  const intermediateDomains = parseDomainList(
    options.intermediateDomains ? options.intermediateDomains.join(',') : process.env.GDFLIX_INTERMEDIATE_DOMAINS,
    DEFAULT_INTERMEDIATE_DOMAINS
  );
  const finalDomains = parseDomainList(
    options.finalDomains ? options.finalDomains.join(',') : process.env.GDFLIX_REDIRECT_DOMAINS,
    DEFAULT_FINAL_DOMAINS
  );
  const lookupAddresses = options.lookupAddresses || lookupPublicAddresses;
  const requestPage = options.requestPage || ((url, requestOptions) =>
    requestHtmlPage(url, { ...requestOptions, lookupAddresses }));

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
    const lookupWithDeadline = async hostname => {
      ensureActive();
      const remaining = Math.max(1, deadline - Date.now());
      let timer;
      let abortLookup;
      const pending = [
        lookupAddresses(hostname),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const error = new Error('Destination DNS lookup timed out');
            error.code = 'REQUEST_TIMEOUT';
            reject(error);
          }, remaining);
        }),
      ];
      if (signal) {
        pending.push(new Promise((_, reject) => {
          abortLookup = () => {
            const error = new Error('Resolution was cancelled');
            error.code = 'REQUEST_ABORTED';
            reject(error);
          };
          if (signal.aborted) abortLookup();
          else signal.addEventListener('abort', abortLookup, { once: true });
        }));
      }
      try {
        const result = await Promise.race(pending);
        ensureActive();
        return result;
      } finally {
        clearTimeout(timer);
        if (signal && abortLookup) signal.removeEventListener('abort', abortLookup);
      }
    };

    ensureActive();
    const initial = normalizeHttpsUrl(rawUrl);
    if (!isHostWithinDomain(initial.hostname, baseDomain)) {
      const error = new Error('This URL is not on the configured GDFlix domain');
      error.code = 'UNSUPPORTED_SOURCE_HOST';
      throw error;
    }

    let current = initial;
    const visited = new Set();
    let redirectCount = 0;

    for (let step = 0; step <= MAX_REDIRECTS; step += 1) {
      ensureActive();
      if (visited.has(current.href)) {
        const error = new Error('A redirect loop was detected');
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
        if (!isAllowedHost(next.hostname, baseDomain, intermediateDomains, finalDomains)) {
          const error = new Error('Provider redirected to an unapproved host');
          error.code = 'UNSUPPORTED_REDIRECT_HOST';
          throw error;
        }
        redirectCount += 1;
        if (isFinalHost(next.hostname, finalDomains)) {
          await lookupWithDeadline(next.hostname);
          return {
            resolvedUrl: next.href,
            host: next.hostname,
            via: 'http-redirect',
            redirects: redirectCount,
          };
        }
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
        if (isFinalHost(current.hostname, finalDomains)) {
          return { resolvedUrl: current.href, host: current.hostname, via: 'direct-response', redirects: redirectCount };
        }
        const error = new Error('Provider page is not HTML and did not expose a redirect');
        error.code = 'UNSUPPORTED_CONTENT_TYPE';
        throw error;
      }

      const candidate = extractPageCandidate(response.body, current, baseDomain, intermediateDomains, finalDomains);
      if (!candidate) {
        const error = new Error('No supported download destination was found on the public page');
        error.code = 'NO_DOWNLOAD_LINK';
        throw error;
      }

      const next = normalizeHttpsUrl(candidate.href, current.href);
      if (!isAllowedHost(next.hostname, baseDomain, intermediateDomains, finalDomains)) {
        const error = new Error('Page contains an unapproved destination');
        error.code = 'UNSUPPORTED_REDIRECT_HOST';
        throw error;
      }
      redirectCount += 1;

      if (isFinalHost(next.hostname, finalDomains)) {
        await lookupWithDeadline(next.hostname);
        return {
          resolvedUrl: next.href,
          host: next.hostname,
          via: candidate.kind,
          redirects: redirectCount,
        };
      }
      current = next;
    }

    const error = new Error('The provider redirect chain exceeded the safety limit');
    error.code = 'TOO_MANY_REDIRECTS';
    throw error;
  }

  return { resolve, baseDomain, intermediateDomains, finalDomains };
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
  normalizeHttpsUrl,
  extractPageCandidate,
  lookupPublicAddresses,
};
