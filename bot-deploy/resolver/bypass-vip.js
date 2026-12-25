'use strict';

// Bypass.VIP API adapter. Provider credit: https://bypass.vip and
// https://github.com/bypass-vip/bypass.vip (official API documentation).
// Admin-only until Bypass.VIP grants permission for public redistribution.

const DEFAULT_API_URL = 'https://api.bypass.vip/bypass';
const API_TIMEOUT_MS = 35_000;
const DEFAULT_MIN_INTERVAL_MS = 500; // 20 requests / 10 seconds, below the published 25 / 10 seconds limit.

const LOOT_PREFIXES = ['loot-link', 'loot-links', 'lootlinks', 'lootdest', 'links-loot', 'linksloot', 'lootlink'];
const LOOT_TLDS = ['com', 'co', 'org', 'net', 'info'];
const STATIC_DOMAINS = [
  'adfoc.us', 'boost.ink', 'cuty.io', 'cety.io',
  'linkvertise.com', 'linkvertise.download', 'linkvertise.net',
  'link-center.net', 'link-target.net', 'link-hub.net', 'link-to.net',
  'direct-link.net', 'file-link.net', 'mboost.me', 'bst.gg', 'booo.st',
  'mendationforc.info', 'paster.so', 'paster.gg', 'rekonise.com',
  'social-unlock.com', 'socialwolvez.com', 'sub2get.com',
  'sub2unlock.com', 'sub2unlock.net', 'sub4unlock.io', 'subfinal.com',
  'unlocknow.net', 'v.gd', 'work.ink', 'ytsubme.com',
  'links.lootlabs.gg', 'lootlabs.com',
];
const SUPPORTED_DOMAINS = Object.freeze([
  ...new Set([...STATIC_DOMAINS, ...LOOT_PREFIXES.flatMap(prefix => LOOT_TLDS.map(tld => prefix + '.' + tld))]),
]);

let rateLimitTail = Promise.resolve();
let lastRequestStartedAt = 0;

function isHostWithinDomain(hostname, domain) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  const root = String(domain || '').toLowerCase().replace(/\.$/, '');
  return Boolean(root && (host === root || host.endsWith('.' + root)));
}

function isBypassVipSourceUrl(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl || '').trim()); } catch { return false; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  if (url.port && url.port !== '80' && url.port !== '443') return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!SUPPORTED_DOMAINS.some(domain => isHostWithinDomain(host, domain))) return false;
  if (url.pathname === '/') return false;
  if (host === 'publisher.linkvertise.com' || host === 'link-mutation.linkvertise.com') return false;
  const path = url.pathname.toLowerCase();
  if (path === '/login' || path.startsWith('/login/')
      || path === '/profile' || path.startsWith('/profile/')
      || path === '/search' || path.startsWith('/search/')
      || path.startsWith('/assets/')) return false;
  return true;
}

function abortError() {
  const error = new Error('Resolution was cancelled');
  error.code = 'REQUEST_ABORTED';
  return error;
}

function sleep(ms, signal) {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => { cleanup(); reject(abortError()); };
    timer = setTimeout(() => { cleanup(); resolve(); }, Math.max(0, Number(ms) || 0));
    signal?.addEventListener('abort', onAbort, { once: true });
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
    if (signal?.aborted) throw abortError();
    lastRequestStartedAt = Date.now();
  } finally {
    release();
  }
}

function attachAbortSignal(controller, signal) {
  if (!signal) return () => {};
  const abort = () => controller.abort(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  return () => signal.removeEventListener('abort', abort);
}

function getSafeDestination(raw) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch { return ''; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
  if (url.port && url.port !== '80' && url.port !== '443') return '';
  return url.href;
}

async function resolveBypassVip(sourceUrl, options = {}) {
  if (!isBypassVipSourceUrl(sourceUrl)) {
    const error = new Error('This source URL is not in the Bypass.VIP allowlist.');
    error.code = 'BYPASS_VIP_UNSUPPORTED_URL';
    throw error;
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    const error = new Error('The Bypass.VIP API is unavailable in this runtime.');
    error.code = 'BYPASS_VIP_UNAVAILABLE';
    throw error;
  }

  const controller = new AbortController();
  const removeAbortListener = attachAbortSignal(controller, options.signal);
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); },
    Math.max(1000, Number(options.timeoutMs) || API_TIMEOUT_MS));

  try {
    if (controller.signal.aborted) throw abortError();
    try {
      if (typeof options.onProgress === 'function') {
        const host = new URL(sourceUrl).hostname;
        options.onProgress({
          pct: 32,
          label: 'Opening Ad-Link',
          status: `Checking ${host} route to unlock destination link...`,
          quoteKey: 'shortlink',
        });
      }
    } catch (_) {}
    await acquireRateLimitSlot(controller.signal, options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);

    const apiUrl = new URL(options.apiUrl || process.env.BYPASS_VIP_API_URL || DEFAULT_API_URL);
    if (apiUrl.protocol !== 'https:' || apiUrl.hostname !== 'api.bypass.vip'
        || apiUrl.username || apiUrl.password) {
      const error = new Error('BYPASS_VIP_API_URL must use the official HTTPS API host.');
      error.code = 'BYPASS_VIP_CONFIG_ERROR';
      throw error;
    }
    apiUrl.searchParams.set('url', sourceUrl);

    let response;
    try {
      response = await fetchImpl(apiUrl.href, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
    } catch (cause) {
      if (options.signal?.aborted) throw abortError();
      const error = new Error(timedOut ? 'The Bypass.VIP API request timed out.' : 'The Bypass.VIP API could not be reached.');
      error.code = timedOut ? 'REQUEST_TIMEOUT' : 'BYPASS_VIP_UNAVAILABLE';
      error.cause = cause;
      throw error;
    }

    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    if (response.status === 429) {
      const error = new Error('Bypass.VIP rate limit reached. Please retry later.');
      error.code = 'BYPASS_VIP_RATE_LIMITED';
      error.statusCode = 429;
      throw error;
    }
    if (!response.ok) {
      const error = new Error(String(payload?.message || ('Bypass.VIP returned HTTP ' + response.status + '.')));
      error.code = 'BYPASS_VIP_UPSTREAM_ERROR';
      error.statusCode = Number(response.status) || 0;
      throw error;
    }
    if (String(payload?.status || '').toLowerCase() !== 'success') {
      const error = new Error(String(payload?.message || 'Bypass.VIP did not resolve this URL.'));
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }

    const destination = getSafeDestination(payload?.result);
    if (!destination) {
      const error = new Error('Bypass.VIP returned an invalid or non-HTTP destination URL.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }
    if (typeof options.verifyDownload !== 'function') {
      const error = new Error('A direct-download verifier is required before returning a Bypass.VIP result.');
      error.code = 'BYPASS_VIP_CONFIG_ERROR';
      throw error;
    }

    try {
      if (typeof options.onProgress === 'function') {
        options.onProgress({
          pct: 82,
          label: 'Testing Link',
          status: 'Checking unlocked link to verify real file & speed...',
          quoteKey: 'speed_test',
        });
      }
    } catch (_) {}
    const verified = await options.verifyDownload(destination, {
      signal: options.signal,
      deadline: Date.now() + (Number(options.verifyTimeoutMs) || 25_000),
      maxRedirects: 5,
      onProgress: options.onProgress,
    });
    if (!verified || verified.verified !== true || !verified.resolvedUrl) {
      const error = new Error('Bypass.VIP returned a destination, but it did not pass XLOOP direct-file verification.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }

    return {
      ...verified,
      status: 'SUCCESS',
      sourceProvider: 'bypass-vip',
      provider: 'Bypass.VIP',
      providerChain: ['bypass-vip'],
      option: 'bypass-vip',
      optionLabel: 'Bypass.VIP verified download',
      via: 'bypass-vip-api',
      verified: true,
      host: verified.host || new URL(verified.resolvedUrl).hostname,
    };
  } finally {
    clearTimeout(timeout);
    removeAbortListener();
  }
}

function resetRateLimitForTests() {
  rateLimitTail = Promise.resolve();
  lastRequestStartedAt = 0;
}

function getBypassVipSupportedDomains() {
  return [...SUPPORTED_DOMAINS];
}

module.exports = {
  API_TIMEOUT_MS,
  DEFAULT_MIN_INTERVAL_MS,
  SUPPORTED_DOMAINS,
  getBypassVipSupportedDomains,
  isBypassVipSourceUrl,
  resolveBypassVip,
  resetRateLimitForTests,
};
