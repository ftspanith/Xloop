'use strict';

const express = require('express');
const router = express.Router();
const {
  resolveDownloadLink,
  verifyGeneratedDownloadUrl,
} = require('../utils/download-link-resolver');
const {
  resolveSupportedShortlink,
  isAdlinkflySourceUrl,
} = require('../utils/shortlink-resolver');
const { createBoundedLimiter } = require('../utils/resolver-queue');

const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 60;
const resolverLimiter = createBoundedLimiter({ maxActive: 10, maxQueued: 50 });
const rateBuckets = new Map();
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

function sanitizeResolverDetail(error) {
  const raw = String(error && error.message || '').replace(/[\r\n\t]+/g, ' ').trim();
  return raw
    .replace(/https?:\/\/[^\s"'<>]+/gi, value => {
      try { return new URL(value).hostname.toLowerCase(); } catch (_) { return '[provider URL]'; }
    })
    .replace(/\b(token|key|auth|cookie|session|signature|sig|expires|pass)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .slice(0, 240);
}

function safeResolverHost(rawUrl) {
  try { return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '').slice(0, 120); }
  catch (_) { return ''; }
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
    const purpose = req.body && req.body.purpose === 'stream' ? 'stream' : 'download';
    const verifyDestination = (url, verifyOptions = {}) => verifyGeneratedDownloadUrl(url, {
      ...verifyOptions,
      signal: abortController.signal,
    });

    if (!generatedMode) {
      // Shared provider dispatch keeps the web resolver and batch import flow
      // on the same verified adapters and the same challenge-stop behavior.
      result = await resolveSupportedShortlink(rawUrl, {
        signal: abortController.signal,
        verifyDownload: verifyDestination,
        purpose,
      });
    } else {
      try {
        result = await resolveDownloadLink(rawUrl, { signal: abortController.signal, purpose });
      } catch (error) {
        if (!error || error.code !== 'UNSUPPORTED_SOURCE_HOST') throw error;
        result = await verifyGeneratedDownloadUrl(rawUrl, { signal: abortController.signal });
      }
    }
    const sourceHost = safeResolverHost(rawUrl);
    let destinationHost = '';
    try { destinationHost = new URL(result.resolvedUrl).hostname.toLowerCase().slice(0, 120); } catch (_) {}
    console.info('[download-resolve] verified', {
      sourceHost,
      destinationHost,
      option: String(result.option || '').slice(0, 40),
      speedMbps: Number(result.speedMbps) || 0,
      backupCount: Array.isArray(result.mirrors) ? result.mirrors.length : 0,
    });
    return res.json(result);
  } catch (error) {
    if (res.destroyed || res.writableEnded || res.headersSent) return;
    const code = error && error.code ? error.code : 'RESOLUTION_FAILED';
    const retryAfterMs = Math.max(0, Math.min(15 * 60_000, Number(error && error.retryAfterMs) || 0));
    const retryAfterSeconds = retryAfterMs > 0 ? Math.ceil(retryAfterMs / 1000) : null;
    const upstreamStatusCode = Number(error && error.statusCode) || 0;
    const sourceHost = safeResolverHost(rawUrl);
    const probeReason = String(error && (error.probeReason || error.reason) || '').replace(/[^a-z0-9_.:-]/gi, '').slice(0, 80);
    const detail = sanitizeResolverDetail(error);
    console.warn('[download-resolve] failed', {
      sourceHost,
      code,
      upstreamStatusCode,
      probeReason,
      pagesVisited: Math.max(0, Math.min(100, Number(error && error.pagesVisited) || 0)),
      candidatesChecked: Math.max(0, Math.min(200, Number(error && error.candidatesChecked) || 0)),
      detail,
    });
    const status = code === 'INVALID_URL' || code === 'UNSUPPORTED_SOURCE_HOST' ? 400
      : code === 'BLOCKED_HOST' || code === 'UNSUPPORTED_REDIRECT_HOST' ? 403
      : code === 'NO_DOWNLOAD_LINK' || code === 'NO_WORKING_DOWNLOAD_LINK' || code === 'NO_PLAYABLE_MEDIA_LINK' ? 422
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
      NO_PLAYABLE_MEDIA_LINK: 'The provider only returned archive/non-media downloads. Choose a playable video file or complete another provider step.',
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
      ...(detail ? { detail } : {}),
      ...(sourceHost ? { sourceHost } : {}),
      ...(probeReason ? { probeReason } : {}),
      ...(upstreamStatusCode ? { providerStatusCode: upstreamStatusCode } : {}),
      ...(Number(error && error.pagesVisited) > 0 ? { pagesVisited: Math.min(100, Number(error.pagesVisited)) } : {}),
      ...(Number(error && error.candidatesChecked) > 0 ? { candidatesChecked: Math.min(200, Number(error.candidatesChecked)) } : {}),
      ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
      ...(adDiagnostics.length ? { adDiagnostics } : {}),
    });
  } finally {
    if (releaseSlot) releaseSlot();
  }
});

router.isSameOriginRequest = isSameOriginRequest;
router.sanitizeProviderAdInventory = sanitizeProviderAdInventory;
router.sanitizeResolverDetail = sanitizeResolverDetail;
router.isAdlinkflySourceUrl = isAdlinkflySourceUrl;
router.getResolverQueueStats = () => resolverLimiter.getStats();

module.exports = router;
