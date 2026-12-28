'use strict';

const {
  createDownloadLinkResolver,
  verifyGeneratedDownloadUrl,
  requestHtmlPage,
  normalizeHttpsUrl,
  classifyResolverSource,
  extractPageMediaMeta,
  extractDownloadOptions,
  extractHubCloudServerLinks,
  extractFilenameFromUrl,
  isFourXFourHost,
  extractGdflixPackLinks,
  extractFourXFourPackLinks,
  extractDriveNextPackLinks,
  extractTmbCloudPackLinks,
  isTmbCloudHost,
  UTILITY_JUNK_HOST_RE,
} = require('./core/utils/download-link-resolver');
const {
  DRIVENEXT_ROOT_DOMAINS,
  DRIVE_NEXT_LANDING_HOSTS,
  DOWNLOAD_WRAPPER_SOURCE_HOSTS,
  isDriveNextHost,
  isDownloadWrapperHost,
  extractDriveNextCandidates,
} = require('./core/utils/download-adapters/drivenext');
const { enrichResolvedResult, extractReleaseTags } = require('./core/utils/link-metadata');
const { getBypassCitySupportedDomains, isBypassCitySourceUrl, resolveBypassCity } = require('./bypass-city');
const { getBypassVipSupportedDomains, isBypassVipSourceUrl, resolveBypassVip } = require('./bypass-vip');
const { getIndianShortlinkSupportedDomains, isIndianShortlinkSourceUrl, resolveIndianShortlink } = require('./indian-shortlinks');
const { isGplinksSourceUrl, resolveGplinks } = require('./gplinks');
const { isAdmin } = require('../bot/services/access');

// The website is the source of truth for link resolution. Running the same
// request through its production API keeps the bot on the exact site resolver
// runtime, config, and provider flow instead of maintaining a second copy.
const SITE_RESOLVER_URL = String(
  process.env.XLOOP_SITE_RESOLVER_URL || 'https://xloop-rose.vercel.app/api/downloads/resolve'
).trim();
const SITE_RESOLVER_TIMEOUT_MS = Math.max(
  5000,
  Math.min(75000, Number(process.env.XLOOP_SITE_RESOLVER_TIMEOUT_MS) || 70000)
);

// Kept as a local fallback for temporary site-API/network outages and for
// metadata inspection. The underlying code is synced from the website utils.
const resolver = createDownloadLinkResolver();

const ERROR_MESSAGES = Object.freeze({
  UNSUPPORTED_SOURCE_HOST: 'This host does not have a configured Xloop resolver adapter yet.',
  PROVIDER_INTERACTION_REQUIRED: 'The provider requires a normal on-site interaction or verification. Xloop will not bypass that step.',
  NO_WORKING_DOWNLOAD_LINK: 'The provider page was checked, but no verified direct download link was available.',
  UPSTREAM_STATUS: 'The provider returned an error response while the website resolver was checking this link.',
  REQUEST_TIMEOUT: 'Link checking timed out. Please try again later.',
  REQUEST_ABORTED: 'The link check was cancelled.',
  REDIRECT_LOOP: 'The provider returned a redirect loop.',
  TOO_MANY_REDIRECTS: 'The provider exceeded the safe redirect limit.',
  BLOCKED_HOST: 'The destination host was blocked by the resolver safety checks.',
  UNSUPPORTED_GENERATOR_HOST: 'The generator host is not supported.',
  RATE_LIMITED: 'Bypass.City is receiving too many requests. Please try again shortly.',
  BYPASS_CITY_UNAVAILABLE: 'Bypass.City could not be reached. Please try again later.',
  BYPASS_CITY_UPSTREAM_ERROR: 'Bypass.City returned an upstream error while resolving this shortlink.',
  BYPASS_CITY_UNSUPPORTED_URL: 'Bypass.City does not support this shortlink or rejected the URL.',
  BYPASS_CITY_CONFIG_ERROR: 'The Bypass.City adapter is not configured correctly.',
  BYPASS_VIP_ADMIN_ONLY: 'The Bypass.VIP fallback is currently restricted to Xloop administrators.',
  BYPASS_VIP_UNAVAILABLE: 'Bypass.VIP could not be reached. Please try again later.',
  BYPASS_VIP_RATE_LIMITED: 'Bypass.VIP is rate-limiting requests. Please try again later.',
  BYPASS_VIP_UPSTREAM_ERROR: 'Bypass.VIP could not resolve this link.',
  BYPASS_VIP_UNSUPPORTED_URL: 'This URL is not supported by Bypass.VIP.',
  BYPASS_VIP_CONFIG_ERROR: 'The Bypass.VIP adapter is not configured correctly.',
  INDIAN_SHORTLINK_BROWSER_UNAVAILABLE: 'Chrome for Puppeteer is not installed on this worker. Redeploy after installing the pinned browser and configuring the shared Puppeteer cache directory.',
  INDIAN_SHORTLINK_BROWSER_ERROR: 'The browser could not complete this shortlink page.',
  INDIAN_SHORTLINK_UNSUPPORTED_URL: 'This shortlink host is not supported by the Indian shortlink adapter.',
  BROWSER_WORKER_REQUIRED: 'This shortlink requires headless Chrome and is queued for the Render background worker.',
});

function parseHttpUrl(input) {
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    return null;
  }
  return parsed;
}

function formatResolverError(error) {
  const code = String(error?.code || 'RESOLVER_ERROR');
  const status = code === 'PROVIDER_INTERACTION_REQUIRED' ? 'INTERACTION_REQUIRED' : 'FAILED';
  const httpStatus = Number(error?.statusCode) || 0;
  const specificQuota = code === 'NO_WORKING_DOWNLOAD_LINK' && /quota exceeded/i.test(String(error?.message || ''))
    ? String(error.message)
    : '';
  const baseMessage = specificQuota || ERROR_MESSAGES[code] || String(error?.message || 'The resolver could not verify a download link for this request.');
  return {
    status,
    code,
    message: httpStatus ? `${baseMessage} (Website API HTTP ${httpStatus})` : baseMessage,
    pagesVisited: Number(error?.pagesVisited) || 0,
    candidatesChecked: Number(error?.candidatesChecked) || 0,
    ...(error?.diagnostics && typeof error.diagnostics === 'object' ? { diagnostics: error.diagnostics } : {}),
  };
}

function isConfiguredSource(parsed) {
  return Boolean(
    isBypassCitySourceUrl(parsed.href)
      || isBypassVipSourceUrl(parsed.href)
      || isGplinksSourceUrl(parsed.href)
      || isIndianShortlinkSourceUrl(parsed.href)
      || isFourXFourHost(parsed.hostname)
      || isTmbCloudHost(parsed.hostname, resolver.intermediateDomains)
      || isDriveNextHost(parsed.hostname)
      || isDownloadWrapperHost(parsed.hostname)
      || classifyResolverSource(parsed.hostname, resolver.baseDomains, resolver.intermediateDomains)
  );
}

function attachAbortSignal(controller, signal) {
  if (!signal) return () => {};
  const abort = () => controller.abort(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  return () => signal.removeEventListener('abort', abort);
}

async function resolveThroughWebsite(input, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    const error = new Error('The production website resolver API is not reachable from this Node runtime.');
    error.code = 'SITE_RESOLVER_UNAVAILABLE';
    throw error;
  }

  const controller = new AbortController();
  const removeAbortListener = attachAbortSignal(controller, options.signal);
  let timedOut = false;
  let host = 'provider page';
  try { host = new URL(input).hostname; } catch (_) {}
  const emitStep = payload => {
    try {
      if (typeof options.onProgress === 'function') options.onProgress(payload);
    } catch (_) {}
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, SITE_RESOLVER_TIMEOUT_MS);

  const stageTimers = [];
  if (typeof options.onProgress === 'function') {
    if (options.mode === 'generated') {
      emitStep({
        pct: 36,
        label: 'Checking Link',
        status: `Opening ${host} to verify it gives a real download file...`,
        quoteKey: 'verifying',
      });
      stageTimers.push(setTimeout(() => {
        emitStep({
          pct: 76,
          label: 'Testing Speed',
          status: `Checking file name, file size, and download speed on ${host}...`,
          quoteKey: 'speed_test',
        });
      }, 2200));
    } else {
      emitStep({
        pct: 28,
        label: 'Opening Page',
        status: `Opening ${host} and reading file details & servers...`,
        quoteKey: 'connecting',
      });
      stageTimers.push(setTimeout(() => {
        emitStep({
          pct: 54,
          label: 'Checking Servers',
          status: `Looking through download servers on ${host} (Instant, Cloud, R2, Index)...`,
          quoteKey: 'scanning',
        });
      }, 2200));
      stageTimers.push(setTimeout(() => {
        emitStep({
          pct: 78,
          label: 'Testing Speed',
          status: `Testing working mirrors on ${host} to pick the fastest link...`,
          quoteKey: 'speed_test',
        });
      }, 4800));
    }
  }

  try {
    if (controller.signal.aborted) {
      const error = new Error('Resolution was cancelled');
      error.code = 'REQUEST_ABORTED';
      throw error;
    }

    const body = { url: input };
    if (options.mode === 'generated') body.mode = 'generated';

    let response;
    try {
      response = await fetchImpl(SITE_RESOLVER_URL, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (cause) {
      const error = new Error(timedOut
        ? 'The production website resolver API timed out.'
        : 'The production website resolver API could not be reached.');
      error.code = timedOut ? 'REQUEST_TIMEOUT' : (options.signal?.aborted ? 'REQUEST_ABORTED' : 'SITE_RESOLVER_UNAVAILABLE');
      error.cause = cause;
      throw error;
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const error = new Error(String(payload?.message || `Website resolver returned HTTP ${response.status}.`));
      error.code = String(payload?.code || 'SITE_RESOLVER_HTTP_ERROR');
      error.statusCode = Number(response.status) || 0;
      error.pagesVisited = Number(payload?.pagesVisited) || 0;
      error.candidatesChecked = Number(payload?.candidatesChecked) || 0;
      throw error;
    }

    const resolvedUrl = String(payload?.resolvedUrl || '').trim();
    if (!resolvedUrl || !/^https:\/\//i.test(resolvedUrl)) {
      const error = new Error('The website resolver did not return a verified HTTPS download URL.');
      error.code = String(payload?.code || 'NO_WORKING_DOWNLOAD_LINK');
      throw error;
    }

    return enrichResolvedResult({
      status: 'SUCCESS',
      ...payload,
      resolvedUrl,
      verified: payload.verified === true,
    });
  } finally {
    for (const timer of stageTimers) clearTimeout(timer);
    clearTimeout(timeout);
    removeAbortListener();
  }
}

async function resolveLocally(input, options = {}, mode = 'resolve') {
  try {
    const activeResolver = (options.requestPage || options.probeDownload || options.lookupAddresses)
      ? createDownloadLinkResolver({
        ...(options.requestPage ? { requestPage: options.requestPage } : {}),
        ...(options.probeDownload ? { probeDownload: options.probeDownload } : {}),
        ...(options.lookupAddresses ? { lookupAddresses: options.lookupAddresses } : {}),
      })
      : resolver;
    let result;
    if (mode === 'generated') {
      try {
        result = await activeResolver.resolve(input, { signal: options.signal, onProgress: options.onProgress });
      } catch (error) {
        if (!error || error.code !== 'UNSUPPORTED_SOURCE_HOST') throw error;
        result = await verifyGeneratedDownloadUrl(input, { signal: options.signal, onProgress: options.onProgress });
      }
    } else {
      result = await activeResolver.resolve(input, { signal: options.signal, onProgress: options.onProgress });
    }
    if (!result || !result.resolvedUrl) {
      return { status: 'FAILED', code: 'NO_WORKING_DOWNLOAD_LINK', message: ERROR_MESSAGES.NO_WORKING_DOWNLOAD_LINK };
    }
    return enrichResolvedResult({ status: 'SUCCESS', ...result });
  } catch (error) {
    return formatResolverError(error);
  }
}

function isHardBlockedSiteFailure(result) {
  return Boolean(result && (
    result.code === 'PROVIDER_INTERACTION_REQUIRED'
      || result.code === 'UNSUPPORTED_SOURCE_HOST'
      || result.code === 'BLOCKED_HOST'
      || result.code === 'UNSUPPORTED_REDIRECT_HOST'
      || result.code === 'BYPASS_VIP_ADMIN_ONLY'
  ));
}

async function canUseBypassVip(options = {}) {
  const telegramId = Number(options.telegramId);
  if (!Number.isSafeInteger(telegramId) || !options.db) return false;
  try {
    return await isAdmin({ from: { id: telegramId } }, options.db);
  } catch {
    return false;
  }
}

async function resolveBypassVipForAdmin(sourceUrl, options = {}) {
  if (!await canUseBypassVip(options)) {
    return formatResolverError({ code: 'BYPASS_VIP_ADMIN_ONLY', message: ERROR_MESSAGES.BYPASS_VIP_ADMIN_ONLY });
  }
  try {
    const result = await resolveBypassVip(sourceUrl, {
      ...options,
      verifyDownload: options.verifyDownloadImpl || verifyGeneratedDownloadUrl,
    });
    return enrichResolvedResult(result);
  } catch (error) {
    return formatResolverError(error);
  }
}

async function resolveUrl(input, options = {}) {
  const parsed = parseHttpUrl(input);
  if (!parsed) {
    return { status: 'FAILED', code: 'INVALID_URL', message: 'Please submit a valid HTTP or HTTPS URL.' };
  }

  if (isBypassCitySourceUrl(parsed.href)) {
    try {
      const result = await resolveBypassCity(parsed.href, {
        ...options,
        verifyDownload: options.verifyDownloadImpl || verifyGeneratedDownloadUrl,
      });
      return enrichResolvedResult(result);
    } catch (error) {
      if (options.signal?.aborted || error?.code === 'REQUEST_ABORTED') return formatResolverError(error);
      // Bypass.VIP fallback is admin-only until the provider permits public redistribution.
      if (isBypassVipSourceUrl(parsed.href) && await canUseBypassVip(options)) {
        return resolveBypassVipForAdmin(parsed.href, options);
      }
      return formatResolverError(error);
    }
  }

  if (isBypassVipSourceUrl(parsed.href)) {
    return resolveBypassVipForAdmin(parsed.href, options);
  }

  if (isGplinksSourceUrl(parsed.href)) {
    try {
      const result = await resolveGplinks(parsed.href, {
        ...options,
        requestPage: options.requestPage || requestHtmlPage,
        verifyDownload: options.verifyDownloadImpl || verifyGeneratedDownloadUrl,
      });
      return result && result.status === 'SUCCESS' ? enrichResolvedResult(result) : result;
    } catch (error) {
      return formatResolverError(error);
    }
  }

  if (isIndianShortlinkSourceUrl(parsed.href)) {
    const allowBrowser = options.allowBrowser !== undefined
      ? Boolean(options.allowBrowser)
      : process.env.VERCEL !== '1';
    try {
      const result = await resolveIndianShortlink(parsed.href, {
        ...options,
        allowBrowser,
        verifyDownload: options.verifyDownloadImpl || verifyGeneratedDownloadUrl,
      });
      return enrichResolvedResult(result);
    } catch (error) {
      return formatResolverError(error);
    }
  }

  if (isFourXFourHost(parsed.hostname) || isTmbCloudHost(parsed.hostname, resolver.intermediateDomains)) {
    return resolveLocally(parsed.href, options, 'resolve');
  }

  // Unsupported arbitrary hosts stay local and fail closed without asking the
  // website to fetch an unconfigured page.
  if (!isConfiguredSource(parsed)) {
    return resolveLocally(parsed.href, options, 'resolve');
  }

  try {
    const siteResult = await resolveThroughWebsite(parsed.href, options);
    const isJunkSiteResult = siteResult && (
      UTILITY_JUNK_HOST_RE.test(String(siteResult.host || ''))
      || /\b(?:android\s*[·.-]*\s*rar|winrar|iphone\s*\/\s*mac|google\s*play)\b/i.test(String(siteResult.optionLabel || ''))
    );
    if (isJunkSiteResult) {
      const local = await resolveLocally(parsed.href, options, 'resolve');
      if (local.status === 'SUCCESS') return local;
    }
    return siteResult;
  } catch (error) {
    if (options.signal?.aborted || error?.code === 'REQUEST_ABORTED') return formatResolverError(error);
    if (error?.code === 'UNSUPPORTED_SOURCE_HOST') {
      return resolveLocally(parsed.href, options, 'resolve');
    }
    if (isHardBlockedSiteFailure({ code: error?.code })) return formatResolverError(error);
    // Fall back to the local synced resolver if the remote site API is unavailable,
    // timed out, rate-limited, or failed to scrape a rotated/worker host so local
    // HubCloud and GDFlix upgrades take effect immediately.
    if (error?.code === 'SITE_RESOLVER_UNAVAILABLE'
        || error?.code === 'SITE_RESOLVER_HTTP_ERROR'
        || error?.code === 'RATE_LIMITED'
        || error?.code === 'REQUEST_TIMEOUT'
        || error?.code === 'NO_WORKING_DOWNLOAD_LINK'
        || error?.code === 'UPSTREAM_STATUS') {
      try {
        if (typeof options.onProgress === 'function') {
          options.onProgress({
            pct: 44,
            label: 'Backup Scan',
            status: `Running deep direct check on ${parsed.hostname} for extra mirrors...`,
            quoteKey: 'scanning',
          });
        }
      } catch (_) {}
      const local = await resolveLocally(parsed.href, options, 'resolve');
      // The website API can reach the provider from a different egress IP or
      // hit a stale upstream hostname. Always return the local resolver result
      // after this fallback attempt, even when it also fails: its provider
      // status (403/DNS/429/interaction) is more useful than a generic
      // "Website API HTTP 502" message from the remote wrapper.
      return local;
    }
    return formatResolverError(error);
  }
}

async function verifyUrl(input, options = {}) {
  const parsed = parseHttpUrl(input);
  if (!parsed) {
    return { status: 'FAILED', code: 'INVALID_URL', message: 'Please submit a valid HTTP or HTTPS URL.' };
  }

  if (isGplinksSourceUrl(parsed.href)) {
    try {
      const result = await resolveGplinks(parsed.href, {
        ...options,
        requestPage: options.requestPage || requestHtmlPage,
        verifyDownload: options.verifyDownloadImpl || verifyGeneratedDownloadUrl,
      });
      return result && result.status === 'SUCCESS' ? enrichResolvedResult(result) : result;
    } catch (error) {
      return formatResolverError(error);
    }
  }

  try {
    return await resolveThroughWebsite(parsed.href, { ...options, mode: 'generated' });
  } catch (error) {
    if (options.signal?.aborted || error?.code === 'REQUEST_ABORTED') return formatResolverError(error);
    if (isHardBlockedSiteFailure({ code: error?.code })) return formatResolverError(error);
    if (error?.code === 'SITE_RESOLVER_UNAVAILABLE'
        || error?.code === 'SITE_RESOLVER_HTTP_ERROR'
        || error?.code === 'RATE_LIMITED'
        || error?.code === 'REQUEST_TIMEOUT'
        || error?.code === 'NO_WORKING_DOWNLOAD_LINK'
        || error?.code === 'UPSTREAM_STATUS') {
      return resolveLocally(parsed.href, options, 'generated');
    }
    return formatResolverError(error);
  }
}

async function inspectUrl(input, options = {}) {
  const parsed = parseHttpUrl(input);
  if (!parsed) {
    return { status: 'FAILED', code: 'INVALID_URL', message: 'Please submit a valid HTTP or HTTPS URL.' };
  }

  let normalized;
  try {
    normalized = normalizeHttpsUrl(parsed.href);
  } catch (error) {
    return formatResolverError(error);
  }

  if (isGplinksSourceUrl(normalized.href)) {
    return {
      status: 'SUCCESS',
      provider: 'GPLinks',
      host: normalized.hostname,
      title: 'GPLinks shortlink',
      options: ['GPLinks skip_sub entry URL handling', 'FakePE / RAJCET step diagnostics', 'Manual browser handoff when required', 'No countdown fast-forward or synthetic ad-progress requests'],
    };
  }

  if (isBypassVipSourceUrl(normalized.href)) {
    return {
      status: 'SUCCESS',
      provider: 'Bypass.VIP',
      host: normalized.hostname,
      title: 'Supported ad-link (admin-only)',
      options: ['Bypass.VIP API', 'Direct-file verification required'],
      adminOnly: true,
    };
  }

  if (isIndianShortlinkSourceUrl(normalized.href)) {
    return {
      status: 'SUCCESS',
      provider: 'Indian Shortlinks',
      host: normalized.hostname,
      title: 'Supported shortlink / file-host page',
      options: ['Site-specific extraction', 'Browser timer and adblock test hooks', 'Math CAPTCHA support', 'Direct-file verification required'],
    };
  }

  if (isBypassCitySourceUrl(normalized.href)) {
    return {
      status: 'SUCCESS',
      provider: 'Bypass.City',
      host: normalized.hostname,
      title: 'Supported shortlink',
      options: ['Bypass.City API', 'KRNL 15-second wait where applicable'],
    };
  }

  const provider = isFourXFourHost(normalized.hostname)
    ? '4x4dl'
    : isTmbCloudHost(normalized.hostname, resolver.intermediateDomains)
      ? 'tmbcloud'
      : isDriveNextHost(normalized.hostname)
        ? 'drivenext'
        : isDownloadWrapperHost(normalized.hostname)
          ? 'download-wrapper'
          : classifyResolverSource(normalized.hostname, resolver.baseDomains, resolver.intermediateDomains);

  if (!provider) {
    return { status: 'FAILED', code: 'UNSUPPORTED_SOURCE_HOST', message: ERROR_MESSAGES.UNSUPPORTED_SOURCE_HOST };
  }

  const requestPage = options.requestPage || requestHtmlPage;
  try {
    if (provider === '4x4dl') {
      const packMatch = normalized.pathname.match(/^\/packs?\/([A-Za-z0-9_-]+)/i);
      if (packMatch) {
        const res = await requestPage(`${normalized.origin}/api/packs/${encodeURIComponent(packMatch[1])}`, {
          timeoutMs: 12000,
          maxBytes: 256 * 1024,
          headers: { accept: 'application/json' },
          signal: options.signal,
        });
        let json = null;
        try { json = JSON.parse(String(res?.body || '')); } catch (_) {}
        const files = extractFourXFourPackLinks(json, normalized.href);
        const title = String(json?.title || json?.name || '4x4DL Pack').trim();
        return {
          status: 'SUCCESS',
          provider: '4x4dl-pack',
          host: normalized.hostname,
          httpStatus: Number(res?.statusCode) || 200,
          title,
          sizeLabel: '',
          releaseMeta: extractReleaseTags(title),
          options: files.map(f => f.label).slice(0, 12),
          files: files.map(f => f.href),
        };
      }
      const dlMatch = normalized.pathname.match(/^\/dl\/([A-Za-z0-9_-]+)/i);
      if (dlMatch) {
        const res = await requestPage(`${normalized.origin}/api/dl/${encodeURIComponent(dlMatch[1])}`, {
          timeoutMs: 12000,
          maxBytes: 128 * 1024,
          headers: { accept: 'application/json' },
          signal: options.signal,
        });
        let json = null;
        try { json = JSON.parse(String(res?.body || '')); } catch (_) {}
        const title = String(json?.title || '').trim();
        return {
          status: 'SUCCESS',
          provider: '4x4dl',
          host: normalized.hostname,
          httpStatus: Number(res?.statusCode) || 200,
          title,
          sizeLabel: Number(json?.sizeBytes) > 0 ? enrichResolvedResult({ resolvedUrl: 'https://example.com', contentLength: Number(json.sizeBytes) }).sizeLabel : '',
          releaseMeta: extractReleaseTags(title),
          options: json?.expired ? ['Link Expired'] : json?.requiresPassword ? ['Password Protected'] : ['4x4DL Direct Stream'],
        };
      }
    }
    let current = normalized;
    const visited = new Set();
    let response = null;
    for (let step = 0; step <= 5; step += 1) {
      if (visited.has(current.href)) break;
      visited.add(current.href);
      response = await requestPage(current.href, {
        timeoutMs: 12000,
        maxBytes: 1_500_000,
        signal: options.signal,
      });
      const code = Number(response?.statusCode) || 0;
      const loc = response?.headers?.location || response?.headers?.Location;
      if ([301, 302, 303, 307, 308].includes(code) && loc) {
        const next = normalizeHttpsUrl(loc, current.href);
        if (!isConfiguredSource(next)) break;
        current = next;
        continue;
      }
      break;
    }
    const statusCode = Number(response?.statusCode) || 0;
    const body = String(response?.body || '');
    const pageMeta = extractPageMediaMeta(body);
    const filename = pageMeta.title || extractFilenameFromUrl(current.href);
    if (provider === 'gdflix' && /^\/pack\/[A-Za-z0-9_-]+/i.test(current.pathname)) {
      const packFiles = extractGdflixPackLinks(body, current.href, resolver.baseDomains);
      return {
        status: 'SUCCESS',
        provider: 'gdflix-pack',
        host: current.hostname,
        httpStatus: statusCode,
        title: filename,
        sizeLabel: pageMeta.pageSize || '',
        releaseMeta: extractReleaseTags(filename),
        options: packFiles.map(f => f.label).slice(0, 12),
        files: packFiles.map(f => f.href),
      };
    }
    if (provider === 'drivenext' && /^\/pack\/[A-Za-z0-9_-]+/i.test(current.pathname)) {
      const packFiles = extractDriveNextPackLinks(body, current.href);
      return {
        status: 'SUCCESS',
        provider: 'drivenext-pack',
        host: current.hostname,
        httpStatus: statusCode,
        title: filename,
        sizeLabel: pageMeta.pageSize || '',
        releaseMeta: extractReleaseTags(filename),
        options: packFiles.map(f => f.label).slice(0, 12),
        files: packFiles.map(f => f.href),
      };
    }
    if (provider === 'tmbcloud') {
      const packFiles = extractTmbCloudPackLinks(body, current.href);
      if (packFiles.length) {
        return {
          status: 'SUCCESS',
          provider: 'tmbcloud-pack',
          host: current.hostname,
          httpStatus: statusCode,
          title: filename,
          sizeLabel: pageMeta.pageSize || '',
          releaseMeta: extractReleaseTags(filename),
          options: packFiles.map(f => f.label).slice(0, 12),
          files: packFiles.map(f => f.href),
        };
      }
      const hasTurnstile = /challenges\.cloudflare\.com\/turnstile|cf-turnstile|cf_turnstile_response/i.test(body);
      return {
        status: 'SUCCESS',
        provider: 'tmbcloud',
        host: current.hostname,
        httpStatus: statusCode,
        title: filename,
        sizeLabel: pageMeta.pageSize || '',
        releaseMeta: extractReleaseTags(filename),
        options: hasTurnstile ? ['Turnstile-protected mirror page (complete in browser)'] : ['TMBCloud page'],
      };
    }
    let optionsList = [];
    if (provider === 'gdflix') {
      optionsList = extractDownloadOptions(body, current.href).map(item => item.label || item.optionType);
    } else if (provider === 'hubcloud') {
      optionsList = extractHubCloudServerLinks(body, current.href, resolver.intermediateDomains)
        .map(item => item.server || item.label);
    } else {
      optionsList = extractDriveNextCandidates(body, current.href).map(item => item.label || item.option);
    }
    const uniqueOptions = [...new Set(optionsList.map(v => String(v || '').trim()).filter(Boolean))].slice(0, 12);
    return {
      status: 'SUCCESS',
      provider,
      host: current.hostname,
      httpStatus: statusCode,
      title: filename,
      sizeLabel: pageMeta.pageSize || '',
      releaseMeta: extractReleaseTags(filename),
      options: uniqueOptions,
    };
  } catch (error) {
    return formatResolverError(error);
  }
}

function getSupportedSites() {
  return [
    { name: 'GDFlix', category: 'Download source', domains: [...resolver.baseDomains] },
    {
      name: 'Bypass.VIP ad-links (admin-only)',
      category: 'Shortlink resolver',
      domains: getBypassVipSupportedDomains(),
      adminOnly: true,
      options: ['Official Bypass.VIP API', '500ms request spacing', 'Direct-file verification required'],
    },
    {
      name: 'GPLinks',
      category: 'Shortlink resolver',
      domains: ['gplinks.co', 'fakepe.com', 'rajcet.com'],
      options: ['skip_sub entry URL handling', 'FakePE / RAJCET step diagnostics', 'Manual browser handoff when required', 'Countdowns are not fast-forwarded', 'No synthetic ad-progress requests'],
    },
    {
      name: 'Indian + global shortlinks',
      category: 'Shortlink resolver',
      domains: getIndianShortlinkSupportedDomains().filter(domain => !/^(?:gplinks\.co|fakepe\.com|rajcet\.com)$/i.test(domain)),
      options: ['OUO / LinkSpy / 1short / Surl / ShareUs', 'Droplink / ShrinkMe', 'RockLinks / VPLink / LKSFY', 'Math CAPTCHA and authorized timer/adblock test hooks', 'Verified direct-file output only'],
    },
    {
      name: 'Bypass.City shortlinks',
      category: 'Shortlink resolver',
      domains: getBypassCitySupportedDomains(),
      options: ['Linkvertise / KRNL', 'Loot-link families', 'AdShrink / AdFoc.us', 'Boost.ink', 'Rekonise', 'Social unlocks', 'other supplied userscript hosts'],
    },
    {
      name: 'HubCloud / DriveHub',
      category: 'Cloud mirror resolver',
      domains: resolver.intermediateDomains.filter(domain => /^(?:hubcloud|drivehub)\./i.test(domain)),
      options: ['Instant 10Gbps', 'Cloudflare / R2 / S3', 'CF Worker', 'FSL V2', 'FastDL', 'HubCDN', 'other published mirrors'],
    },
    { name: 'DriveNext', category: 'Download source', domains: [...DRIVENEXT_ROOT_DOMAINS] },
    { name: '4x4DL', category: 'Download source', domains: ['4x4tools.cfd'] },
    { name: 'ItsFriday', category: 'Worker redirect', domains: ['itsfriday.apexes.workers.dev'] },
    { name: 'Known download wrappers', category: 'Wrapper handoff', domains: [...DOWNLOAD_WRAPPER_SOURCE_HOSTS] },
    { name: 'DriveNext landing pages', category: 'Wrapper handoff', domains: [...DRIVE_NEXT_LANDING_HOSTS] },
  ];
}

function isConfiguredSourceUrl(rawUrl) {
  const parsed = parseHttpUrl(rawUrl);
  return parsed ? isConfiguredSource(parsed) : false;
}

module.exports = { resolveUrl, verifyUrl, inspectUrl, getSupportedSites, resolveThroughWebsite, isConfiguredSourceUrl, isBypassVipSourceUrl, isGplinksSourceUrl };
