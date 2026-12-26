'use strict';

const express = require('express');
const router = express.Router();
const {
  resolveDownloadLink,
  verifyGeneratedDownloadUrl,
  requestHtmlPage,
} = require('../utils/download-link-resolver');
const { isBypassCitySourceUrl, resolveBypassCity } = require('../utils/bypass-city');
const { resolveAdlinkflyForm } = require('../utils/adlinkfly');
const { createBoundedLimiter } = require('../utils/resolver-queue');

const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 60;
const resolverLimiter = createBoundedLimiter({ maxActive: 10, maxQueued: 50 });
const rateBuckets = new Map();
const ADLINKFLY_HOSTS = new Set([
  'gplinks.co', 'gplinks.in', 'gplinks.io', 'gplinks.pro', 'gplinks.com',
  'shrinkme.io', 'shrinkme.us', 'shrinkme.site', 'shrinkme.cc',
  'shrinkme.vip', 'shrinkme.dev', 'shrinkme.ink', 'shrinkme.click',
  'droplink.co', 'rocklinks.in', 'lksfy.in', 'lksfy.com',
  'linkshortify.in', 'linkshortify.com', 'vplink.in', 'arolinks.com',
  'ouo.io', 'ouo.press', 'linkspy.cc', '1shortlink.com', '1short.io',
]);

function isAdlinkflySourceUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || '').trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
    if (url.port && url.port !== '80' && url.port !== '443') return false;
    const host = url.hostname.toLowerCase().replace(/\\.$/, '');
    return [...ADLINKFLY_HOSTS].some(domain => host === domain || host.endsWith('.' + domain))
      && url.pathname !== '/';
  } catch (_) {
    return false;
  }
}


function isSameOriginRequest(req) {
  const rawOrigin = req && req.headers && req.headers.origin;
  if (!rawOrigin) return true;

  try {
    const origin = new URL(rawOrigin);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) return false;
    if (origin.pathname !== '/' || origin.search || origin.hash) return false;
    const host = String((req.get && req.get('host')) || (req.headers && req.headers.host) || '').trim().toLowerCase();
    const protocol = String(req.protocol || '').toLowerCase();
    if (!host || !['http', 'https'].includes(protocol)) return false;
    return origin.origin.toLowerCase() === (protocol + '://' + host);
  } catch (_) {
    return false;
  }
}

function consumeRateLimit(key) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.startedAt >= RATE_WINDOW_MS) {
    if (!bucket && rateBuckets.size >= 5000) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey) rateBuckets.delete(oldestKey);
    }
    bucket = { startedAt: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;

  if (rateBuckets.size > 4500) {
    for (const [entryKey, entry] of rateBuckets) {
      if (now - entry.startedAt >= RATE_WINDOW_MS) rateBuckets.delete(entryKey);
    }
  }

  return {
    allowed: bucket.count <= RATE_LIMIT,
    retryAfter: Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - bucket.startedAt)) / 1000)),
  };
}

function sanitizeProviderAdInventory(items) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 6).map(item => {
    const summary = item && item.adScriptSummary || {};
    const safeStrings = (values, max = 12) => Array.isArray(values)
      ? values.filter(value => typeof value === 'string')
        .map(value => value.trim().slice(0, 120)).filter(Boolean).slice(0, max)
      : [];
    return {
      page: typeof item.page === 'string' ? item.page.slice(0, 300) : '',
      adblockNoticePresent: Boolean(item.adblockNotice),
      adsScriptFound: Boolean(item.adScriptFound),
      adsScriptBytes: Math.max(0, Math.min(250_000, Number(summary.bytes) || 0)),
      adMechanisms: safeStrings(summary.mechanisms, 8),
      externalAdHosts: safeStrings(summary.externalAdHosts, 12),
      adIframeCount: Math.max(0, Math.min(20, Number(item.adIframeCount) || 0)),
      adIframeHosts: safeStrings(item.adIframeHosts, 12),
      gateControlLabels: Array.isArray(item.gateControls)
        ? item.gateControls.slice(0, 8).map(control =>
          String(control && control.label || '').trim().slice(0, 100)
        ).filter(Boolean)
        : [],
    };
  });
}

router.post('/resolve', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (!isSameOriginRequest(req)) {
    return res.status(403).json({ code: 'CROSS_ORIGIN', message: 'Cross-origin resolution requests are not allowed.' });
  }

  const clientKey = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
  const rate = consumeRateLimit(clientKey);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfter));
    return res.status(429).json({ code: 'RATE_LIMITED', message: 'Too many link requests. Please try again shortly.' });
  }

  const rawUrl = req.body && req.body.url;
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 2048) {
    return res.status(400).json({ code: 'INVALID_URL', message: 'A valid download URL is required.' });
  }
  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abortController.abort();
  });

  let releaseSlot;
  try {
    // Keep incoming requests in a bounded FIFO queue. Only 10 upstream
    // scrapes run at once; up to 50 more wait without DB persistence.
    releaseSlot = await resolverLimiter.acquire(abortController.signal);
    let result;
    const generatedMode = Boolean(req.body && req.body.mode === 'generated');
    const verifyDestination = (url, verifyOptions = {}) => verifyGeneratedDownloadUrl(url, {
      ...verifyOptions,
      signal: abortController.signal,
    });

    if (!generatedMode && isBypassCitySourceUrl(rawUrl)) {
      // Bypass.City is an external API adapter with its own conservative
      // 5-per-6-seconds pacing. Every returned destination is still verified
      // by XLOOP's direct-file verifier before it can reach the client.
      result = await resolveBypassCity(rawUrl, {
        signal: abortController.signal,
        verifyDownload: verifyDestination,
      });
    } else if (!generatedMode && isAdlinkflySourceUrl(rawUrl)) {
      // Only the standard AdLinkFly hidden-form flow is supported here.
      // The adapter explicitly stops when a CAPTCHA/Turnstile is present.
      const page = await requestHtmlPage(rawUrl, {
        signal: abortController.signal,
        timeoutMs: 20_000,
        maxBytes: 1_500_000,
      });
      result = await resolveAdlinkflyForm(rawUrl, page, {
        signal: abortController.signal,
        requestPage: requestHtmlPage,
        verifyDownload: verifyDestination,
        timeoutMs: 18_000,
      });
      if (!result) result = await resolveDownloadLink(rawUrl, { signal: abortController.signal });
    } else if (generatedMode) {
      try {
        result = await resolveDownloadLink(rawUrl, { signal: abortController.signal });
      } catch (error) {
        if (!error || error.code !== 'UNSUPPORTED_SOURCE_HOST') throw error;
        result = await verifyGeneratedDownloadUrl(rawUrl, { signal: abortController.signal });
      }
    } else {
      result = await resolveDownloadLink(rawUrl, { signal: abortController.signal });
    }
    return res.json(result);
  } catch (error) {
    if (res.destroyed || res.writableEnded || res.headersSent) return;
    const code = error && error.code ? error.code : 'RESOLUTION_FAILED';
    const retryAfterMs = Math.max(0, Math.min(15 * 60_000, Number(error && error.retryAfterMs) || 0));
    const retryAfterSeconds = retryAfterMs > 0 ? Math.ceil(retryAfterMs / 1000) : null;
    const upstreamStatusCode = Number(error && error.statusCode) || 0;
    const status = code === 'INVALID_URL' || code === 'UNSUPPORTED_SOURCE_HOST' ? 400
      : code === 'BLOCKED_HOST' || code === 'UNSUPPORTED_REDIRECT_HOST' ? 403
      : code === 'NO_DOWNLOAD_LINK' || code === 'NO_WORKING_DOWNLOAD_LINK' ? 422
      : code === 'RATE_LIMITED' || code === 'PROVIDER_RATE_LIMITED' || (code === 'UPSTREAM_STATUS' && upstreamStatusCode === 429) ? 429
      : code === 'PROVIDER_INTERACTION_REQUIRED' ? 409
      : code === 'QUEUE_FULL' ? 503
      : 502;
    if (code === 'QUEUE_FULL') res.setHeader('Retry-After', '3');
    else if (status === 429 && retryAfterSeconds) res.setHeader('Retry-After', String(retryAfterSeconds));
    const messages = {
      INVALID_URL: 'The supplied link is invalid.',
      UNSUPPORTED_SOURCE_HOST: 'This download provider is not configured for resolution.',
      BLOCKED_HOST: 'The provider destination could not be safely verified.',
      UNSUPPORTED_REDIRECT_HOST: 'The provider redirected to an unsupported destination.',
      NO_DOWNLOAD_LINK: 'No supported download destination was found. The original link can still be opened.',
      PROVIDER_INTERACTION_REQUIRED: 'This provider requires an on-site interaction before a direct link can be generated. The original provider page will open so you can complete it there.',
      NO_WORKING_DOWNLOAD_LINK: 'The provider download mirrors were checked, but none passed direct-file verification. The original provider page is still available.',
      QUEUE_FULL: 'All download resolver slots and waiting positions are occupied. Please retry shortly.',
      REDIRECT_LOOP: 'The provider returned a redirect loop.',
      TOO_MANY_REDIRECTS: 'The provider redirect chain exceeded the safety limit.',
      REQUEST_TIMEOUT: 'The provider took too long to respond.',
      DNS_FAILED: 'The provider domain could not be resolved.',
      PAGE_TOO_LARGE: 'The provider page exceeded the allowed size.',
      UPSTREAM_STATUS: 'The provider returned an error response.',
      PROVIDER_RATE_LIMITED: 'This provider is temporarily rate-limiting requests. Wait before retrying, or choose another provider. XLOOP will not retry through alternate hostnames to evade the limit.',
    };
    const adDiagnostics = code === 'PROVIDER_INTERACTION_REQUIRED'
      ? sanitizeProviderAdInventory(error && error.adInventory)
      : [];
    return res.status(status).json({
      code,
      message: messages[code] || 'The download link could not be resolved. The original link can still be opened.',
      ...(status === 429 && upstreamStatusCode ? { providerStatusCode: upstreamStatusCode } : {}),
      ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
      ...(adDiagnostics.length ? { adDiagnostics } : {}),
    });
  } finally {
    if (releaseSlot) releaseSlot();
  }
});

router.isSameOriginRequest = isSameOriginRequest;
router.sanitizeProviderAdInventory = sanitizeProviderAdInventory;
router.isAdlinkflySourceUrl = isAdlinkflySourceUrl;
router.getResolverQueueStats = () => resolverLimiter.getStats();

module.exports = router;
