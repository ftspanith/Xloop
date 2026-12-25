'use strict';

const DEFAULT_API_BASE_URL = 'https://api2.adbypass.org/api';
const API_TIMEOUT_MS = 55_000;
const LONG_LIVED_TIMEOUT_MS = 65_000;
const LONG_LIVED_POLL_INTERVAL_MS = 1_250;
const DEFAULT_MIN_INTERVAL_MS = 1_250;
const KRNL_WAIT_MS = 15_000;

const LOOT_PREFIXES = ['loot-link', 'loot-links', 'lootlinks', 'lootdest', 'links-loot', 'linksloot', 'lootlink'];
const LOOT_TLDS = ['com', 'co', 'org', 'net', 'info'];
const LINKVERTISE_DOMAINS = [
  'linkvertise.com', 'linkvertise.download', 'linkvertise.net',
  'link-center.net', 'link-target.net', 'link-hub.net', 'link-to.net',
  'direct-link.net', 'file-link.net',
];
const STATIC_DOMAINS = [
  'adshnk.com', 'adshrink.it', 'shrink-service.it', 'adfoc.us',
  'boost.ink', 'bst.gg', 'bst.wtf', 'booo.st', 'boost.fusedgt.com',
  'thedragonslayer2.github.io', 'empebau.eu', 'is.gd',
  'leasurepartment.xyz', 'letsboost.net', 'mboost.me',
  'rekonise.com', 'rkns.link', 'shorte.st', 'sh.st',
  'gestyy.com', 'destyy.com', 'social-unlock.com', 'socialwolvez.com',
  'sub1s.com', 'sub2get.com', 'subtolink.com', 'sub2unlock.com',
  'unlocknow.net', 'v.gd', 'justpaste.it', 'google.com',
];
const SUPPORTED_DOMAINS = Object.freeze([
  ...new Set([...STATIC_DOMAINS, ...LINKVERTISE_DOMAINS,
    ...LOOT_PREFIXES.flatMap(prefix => LOOT_TLDS.map(tld => prefix + '.' + tld))]),
]);

let rateLimitTail = Promise.resolve();
let lastRequestStartedAt = 0;

function isHostWithinDomain(hostname, domain) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  const root = String(domain || '').toLowerCase().replace(/\.$/, '');
  return Boolean(root && (host === root || host.endsWith('.' + root)));
}

function isLinkvertiseHost(hostname) {
  return LINKVERTISE_DOMAINS.some(domain => isHostWithinDomain(hostname, domain));
}

function isExcludedLinkvertiseUrl(url) {
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  if (host === 'publisher.linkvertise.com' || host === 'link-mutation.linkvertise.com') return true;
  return path === '/search' || path.startsWith('/search/')
    || path === '/login' || path.startsWith('/login/')
    || path === '/profile' || path.startsWith('/profile/')
    || path.startsWith('/assets/vendor/')
    || path.startsWith('/assets/external/thinksuggest');
}

function isBypassCitySourceUrl(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl || '').trim()); } catch (_) { return false; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  if (url.port && url.port !== '80' && url.port !== '443') return false;

  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (isLinkvertiseHost(host)) return !isExcludedLinkvertiseUrl(url) && url.pathname !== '/';

  const staticDomain = STATIC_DOMAINS.find(domain => isHostWithinDomain(host, domain));
  if (staticDomain) {
    if (staticDomain === 'google.com') {
      return host === 'www.google.com'
        && url.pathname === '/url'
        && Boolean(url.searchParams.get('url') || url.searchParams.get('q'));
    }
    if (staticDomain === 'justpaste.it') {
      return host === 'justpaste.it' && /^\/redirect\/[a-z0-9]+\/?/i.test(url.pathname);
    }
    if (staticDomain === 'socialwolvez.com') {
      return host === 'socialwolvez.com' && url.pathname.startsWith('/app/l/');
    }
    return true;
  }

  if (SUPPORTED_DOMAINS.some(domain => isHostWithinDomain(host, domain))) {
    return /^\/s(?:\/|$)/i.test(url.pathname) && url.search.length > 1;
  }
  return false;
}

function getBypassCitySupportedDomains() {
  return [...SUPPORTED_DOMAINS];
}

function abortError() {
  const error = new Error('Resolution was cancelled');
  error.code = 'REQUEST_ABORTED';
  return error;
}

function sleep(ms, signal) {
  if (signal && signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, Math.max(0, Number(ms) || 0));
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function acquireRateLimitSlot(signal, minIntervalMs = DEFAULT_MIN_INTERVAL_MS) {
  const previous = rateLimitTail;
  let release;
  rateLimitTail = new Promise(resolve => { release = resolve; });
  await previous.catch(() => {});
  try {
    const delay = Math.max(0, Number(minIntervalMs) - (Date.now() - lastRequestStartedAt));
    if (delay > 0) await sleep(delay, signal);
    if (signal && signal.aborted) throw abortError();
    lastRequestStartedAt = Date.now();
  } finally {
    release();
  }
}

function getApiBaseUrl(value) {
  const raw = String(value || process.env.BYPASS_CITY_API_BASE_URL || DEFAULT_API_BASE_URL).trim();
  let parsed;
  try { parsed = new URL(raw); } catch (_) {
    const error = new Error('BYPASS_CITY_API_BASE_URL is not a valid URL.');
    error.code = 'BYPASS_CITY_CONFIG_ERROR';
    throw error;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    const error = new Error('Bypass.City API must use a credential-free HTTPS URL.');
    error.code = 'BYPASS_CITY_CONFIG_ERROR';
    throw error;
  }
  return parsed.href.replace(/\/+$/, '');
}

async function requestJson(url, { method = 'GET', body, signal, fetchImpl, timeoutMs = API_TIMEOUT_MS } = {}) {
  const fetcher = fetchImpl || globalThis.fetch;
  if (typeof fetcher !== 'function') {
    const error = new Error('This Node runtime does not provide fetch().');
    error.code = 'BYPASS_CITY_UNAVAILABLE';
    throw error;
  }
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) throw abortError();
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));

  try {
    let response;
    try {
      response = await fetcher(url, {
        method,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          'user-agent': 'XLOOP-BypassCity-Adapter/1.0',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
        redirect: 'follow',
      });
    } catch (cause) {
      if (signal && signal.aborted) throw abortError();
      const error = new Error(timedOut
        ? 'Bypass.City API request timed out.'
        : 'Could not reach the Bypass.City API.');
      error.code = timedOut ? 'REQUEST_TIMEOUT' : 'BYPASS_CITY_UNAVAILABLE';
      error.cause = cause;
      throw error;
    }

    let text = '';
    try { text = await response.text(); } catch (_) {}
    let payload = null;
    if (text) {
      try { payload = JSON.parse(text); } catch (_) { payload = text; }
    }
    return { response, payload, text };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function getMessage(payload, fallback = '') {
  if (typeof payload === 'string') return payload.slice(0, 500);
  if (!payload || typeof payload !== 'object') return fallback;
  const value = payload.message || payload.errorDescription || payload.error || payload.detail;
  if (typeof value === 'string') return value.slice(0, 500);
  if (value && typeof value.message === 'string') return value.message.slice(0, 500);
  return fallback;
}

function throwApiError(response, payload, text = '') {
  const status = Number(response && response.status) || 0;
  const message = getMessage(payload, text || ('Bypass.City returned HTTP ' + status + '.'));
  const error = new Error(message);
  error.statusCode = status;
  if (status === 429) error.code = 'RATE_LIMITED';
  else if ([400, 404, 422].includes(status)) error.code = 'BYPASS_CITY_UNSUPPORTED_URL';
  else error.code = 'BYPASS_CITY_UPSTREAM_ERROR';
  throw error;
}

const URL_FIELD_PRIORITY = [
  'resolvedUrl', 'resolved_url', 'destinationUrl', 'destination_url',
  'targetUrl', 'target_url', 'directUrl', 'direct_url',
  'finalUrl', 'final_url', 'bypassData', 'destination',
  'target', 'result', 'link', 'url', 'data', 'resolved',
];

function isHttpDestination(value, sourceUrl) {
  if (typeof value !== 'string' || value.length > 8192) return '';
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw)) return '';
  let target;
  let source;
  try {
    target = new URL(raw);
    source = new URL(sourceUrl);
  } catch (_) { return ''; }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return '';
  if (target.href === source.href || target.hostname.toLowerCase() === source.hostname.toLowerCase()) return '';
  if (['bypass.city', 'www.bypass.city', 'adbypass.org', 'www.adbypass.org', 'api2.adbypass.org'].some(domain => isHostWithinDomain(target.hostname, domain))) return '';
  if (isBypassCitySourceUrl(target.href)) return '';
  return target.href;
}

function extractDestination(payload, sourceUrl) {
  const candidates = [];
  const visited = new Set();
  function walk(value, depth = 0) {
    if (depth > 7 || value == null) return;
    if (typeof value === 'string') {
      const direct = isHttpDestination(value, sourceUrl);
      if (direct && !visited.has(direct)) {
        visited.add(direct);
        candidates.push(direct);
      }
      const matches = value.match(/https?:\/\/[^\s<>"')\]}]+/gi) || [];
      for (const match of matches) {
        const url = isHttpDestination(match.replace(/[.,;!?]+$/, ''), sourceUrl);
        if (url && !visited.has(url)) {
          visited.add(url);
          candidates.push(url);
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry, depth + 1);
      return;
    }
    if (typeof value !== 'object') return;

    const keys = Object.keys(value);
    for (const key of URL_FIELD_PRIORITY) {
      if (Object.prototype.hasOwnProperty.call(value, key)) walk(value[key], depth + 1);
    }
    for (const key of keys) {
      if (!URL_FIELD_PRIORITY.includes(key)) walk(value[key], depth + 1);
    }
  }
  walk(payload);
  return candidates[0] || '';
}

function extractJobId(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const keys = ['longLivedId', 'longlivedId', 'jobId', 'job_id', 'taskId', 'id'];
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && /^[a-z0-9_-]{4,128}$/i.test(value)) return value;
  }
  for (const key of ['data', 'result', 'job', 'longLived']) {
    const nested = extractJobId(payload[key]);
    if (nested) return nested;
  }
  return '';
}

function hasPendingStatus(payload) {
  const status = String(payload && (payload.status || payload.state) || '').toLowerCase();
  return ['queued', 'pending', 'processing', 'running', 'in_progress', 'in-progress'].includes(status);
}

function isExplicitFailure(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.success === false || payload.ok === false) return true;
  return ['failed', 'error', 'rejected', 'unsupported'].includes(String(payload.status || payload.state || '').toLowerCase());
}

async function pollLongLivedJob(jobId, { apiBaseUrl, fetchImpl, signal, timeoutMs = LONG_LIVED_TIMEOUT_MS, pollIntervalMs = LONG_LIVED_POLL_INTERVAL_MS, minIntervalMs = DEFAULT_MIN_INTERVAL_MS } = {}) {
  const deadline = Date.now() + timeoutMs;
  let latest = null;
  while (Date.now() < deadline) {
    if (signal && signal.aborted) throw abortError();
    await acquireRateLimitSlot(signal, minIntervalMs);
    const result = await requestJson(
      apiBaseUrl + '/long-lived/' + encodeURIComponent(jobId) + '/status',
      { fetchImpl, signal, timeoutMs: Math.min(API_TIMEOUT_MS, Math.max(1, deadline - Date.now())) }
    );
    if (!result.response.ok) throwApiError(result.response, result.payload, result.text);
    latest = result.payload;
    if (isExplicitFailure(latest)) {
      const error = new Error(getMessage(latest, 'Bypass.City could not resolve this shortlink.'));
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }
    if (extractDestination(latest, 'https://source.invalid/') || !hasPendingStatus(latest)) return latest;
    await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())), signal);
  }
  const error = new Error('Bypass.City is still processing this link. Please retry it shortly.');
  error.code = 'REQUEST_TIMEOUT';
  throw error;
}

function isKrnlLink(url) {
  try {
    const parsed = new URL(url);
    return isHostWithinDomain(parsed.hostname, 'linkvertise.com')
      && /^\/48193(?:\/|$)/.test(parsed.pathname);
  } catch (_) { return false; }
}

async function resolveBypassCity(rawUrl, options = {}) {
  if (!isBypassCitySourceUrl(rawUrl)) {
    const error = new Error('This link is not on a supported Bypass.City shortlink host.');
    error.code = 'UNSUPPORTED_SOURCE_HOST';
    throw error;
  }

  const source = new URL(rawUrl).href;
  const sourceHost = new URL(rawUrl).hostname;
  const apiBaseUrl = getApiBaseUrl(options.apiBaseUrl);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const signal = options.signal;
  const minIntervalMs = options.minIntervalMs == null ? DEFAULT_MIN_INTERVAL_MS : options.minIntervalMs;
  const emitStep = payload => {
    try {
      if (typeof options.onProgress === 'function') options.onProgress(payload);
    } catch (_) {}
  };

  emitStep({
    pct: 24,
    label: 'Opening Shortlink',
    status: `Checking ${sourceHost} ad-link and looking for destination...`,
    quoteKey: 'shortlink',
  });
  await acquireRateLimitSlot(signal, minIntervalMs);
  let result = await requestJson(apiBaseUrl + '/bypass', {
    method: 'POST',
    body: { url: source },
    fetchImpl,
    signal,
    timeoutMs: options.timeoutMs || API_TIMEOUT_MS,
  });

  // Retry with the alternate field name only when the API reports that url is missing.
  if (!result.response.ok && [400, 422].includes(Number(result.response.status))
      && /(?:url|property)\s+.*(?:missing|required|should not be empty)|(?:missing|required).*\burl\b/i.test(getMessage(result.payload, result.text))) {
    await acquireRateLimitSlot(signal, minIntervalMs);
    result = await requestJson(apiBaseUrl + '/bypass', {
      method: 'POST',
      body: { bypass: source },
      fetchImpl,
      signal,
      timeoutMs: options.timeoutMs || API_TIMEOUT_MS,
    });
  }
  if (!result.response.ok) throwApiError(result.response, result.payload, result.text);
  if (isExplicitFailure(result.payload)) {
    const error = new Error(getMessage(result.payload, 'Bypass.City could not resolve this shortlink.'));
    error.code = 'NO_WORKING_DOWNLOAD_LINK';
    throw error;
  }

  const initialDestination = extractDestination(result.payload, source);
  let payload = result.payload;
  if (!initialDestination && hasPendingStatus(payload)) {
    const jobId = extractJobId(payload);
    if (jobId) {
      emitStep({
        pct: 52,
        label: 'Unlocking Link',
        status: `Waiting for ${sourceHost} to finish unlocking final destination...`,
        quoteKey: 'shortlink',
      });
      payload = await pollLongLivedJob(jobId, {
        apiBaseUrl,
        fetchImpl,
        signal,
        timeoutMs: options.longLivedTimeoutMs || LONG_LIVED_TIMEOUT_MS,
        pollIntervalMs: options.pollIntervalMs || LONG_LIVED_POLL_INTERVAL_MS,
        minIntervalMs,
      });
    }
  }

  const destination = initialDestination || extractDestination(payload, source)
    || (result.response && isHttpDestination(result.response.url, source) ? result.response.url : '');
  if (!destination) {
    const error = new Error(getMessage(payload, 'Bypass.City returned no final destination URL for this link.'));
    error.code = 'NO_WORKING_DOWNLOAD_LINK';
    throw error;
  }

  if (isKrnlLink(source)) {
    emitStep({
      pct: 64,
      label: 'Waiting (15s)',
      status: 'Waiting 15 seconds for Linkvertise / KRNL unlock step...',
      quoteKey: 'shortlink',
    });
    await (options.sleepImpl || sleep)(KRNL_WAIT_MS, signal);
  }

  emitStep({
    pct: 84,
    label: 'Testing Link',
    status: 'Found destination link — checking real file & download speed...',
    quoteKey: 'speed_test',
  });
  const verifyDownload = options.verifyDownload;
  if (typeof verifyDownload !== 'function') {
    const error = new Error('A direct-download verifier is required before returning a Bypass.City result.');
    error.code = 'BYPASS_CITY_CONFIG_ERROR';
    throw error;
  }
  const verified = await verifyDownload(destination, {
    signal,
    deadline: Date.now() + (Number(options.verifyTimeoutMs) || 25_000),
    maxRedirects: 5,
    onProgress: options.onProgress,
  });
  if (!verified || verified.verified !== true || !verified.resolvedUrl) {
    const error = new Error('Bypass.City returned a destination, but it did not pass direct-file verification.');
    error.code = 'NO_WORKING_DOWNLOAD_LINK';
    throw error;
  }

  return {
    ...verified,
    status: 'SUCCESS',
    sourceProvider: 'bypass-city',
    provider: 'Bypass.City',
    providerChain: ['bypass-city'],
    option: 'bypass-city',
    optionLabel: 'Bypass.City resolved download',
    via: 'bypass-city-api',
    verified: true,
    host: verified.host || new URL(verified.resolvedUrl).hostname,
  };
}

function resetRateLimitForTests() {
  rateLimitTail = Promise.resolve();
  lastRequestStartedAt = 0;
}

module.exports = {
  API_TIMEOUT_MS,
  KRNL_WAIT_MS,
  SUPPORTED_DOMAINS,
  getBypassCitySupportedDomains,
  isBypassCitySourceUrl,
  resolveBypassCity,
  resetRateLimitForTests,
};
