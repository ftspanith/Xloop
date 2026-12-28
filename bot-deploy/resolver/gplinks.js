'use strict';

const { requestHtmlPage, verifyGeneratedDownloadUrl } = require('./core/utils/download-link-resolver');

const GPLINKS_HOSTS = Object.freeze(['gplinks.co', 'fakepe.com', 'rajcet.com']);
const MAX_PROVIDER_HOPS = 8;
const MAX_STEP_COUNT = 20;
const STEP_SECONDS = 30;

function isHostWithin(hostname, root) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  const domain = String(root || '').toLowerCase().replace(/^\./, '');
  return Boolean(host && domain && (host === domain || host.endsWith('.' + domain)));
}

function isGplinksHost(hostname) {
  return GPLINKS_HOSTS.some(domain => isHostWithin(hostname, domain));
}

function isGplinksSourceUrl(rawUrl) {
  let parsed;
  try { parsed = new URL(String(rawUrl || '')); } catch (_) { return false; }
  return ['http:', 'https:'].includes(parsed.protocol)
    && !parsed.username && !parsed.password
    && (!parsed.port || parsed.port === '80' || parsed.port === '443')
    && isGplinksHost(parsed.hostname);
}

function normalizeGplinksEntryUrl(rawUrl) {
  const parsed = new URL(String(rawUrl || ''));
  if (isHostWithin(parsed.hostname, 'gplinks.co')
      && !parsed.searchParams.has('pid')
      && !parsed.searchParams.has('skip_sub')) {
    parsed.searchParams.set('skip_sub', '1');
  }
  return parsed;
}

function safeStepCount(body) {
  const source = String(body || '').slice(0, 500_000);
  const patterns = [
    /gpfConfig\s*=\s*\{[\s\S]{0,1800}?\bsteps\s*:\s*['"]?(\d{1,3})/i,
    /\b(?:totalSteps|step_count|pages)\s*[:=]\s*['"]?(\d{1,3})/i,
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match) {
      const count = Number(match[1]);
      if (Number.isSafeInteger(count) && count > 0) return Math.min(MAX_STEP_COUNT, count);
    }
  }
  return 0;
}

function interactionRequired({ host, stage, stepCount = 0, message } = {}) {
  const safeHost = String(host || 'gplinks.co').toLowerCase().replace(/[^a-z0-9.-]/g, '').slice(0, 120);
  const diagnostics = {
    provider: 'GPLinks',
    stage: String(stage || 'provider-step').slice(0, 48),
    sourceHost: safeHost,
    requiresBrowser: true,
    automatedTimerAdvance: false,
    sensitiveValuesOmitted: true,
  };
  if (stepCount > 0) {
    diagnostics.requiredSteps = stepCount;
    diagnostics.secondsPerStep = STEP_SECONDS;
    diagnostics.requiredWaitSeconds = stepCount * STEP_SECONDS;
  }
  const error = new Error(message || 'GPLinks requires its normal browser step. Complete the provider step yourself, then submit the generated link with /verify.');
  error.code = 'PROVIDER_INTERACTION_REQUIRED';
  error.diagnostics = diagnostics;
  return error;
}

function upstreamError(statusCode, host) {
  const error = new Error('GPLinks provider returned HTTP ' + (Number(statusCode) || 0) + '.');
  error.code = 'UPSTREAM_STATUS';
  error.statusCode = Number(statusCode) || 0;
  error.diagnostics = {
    provider: 'GPLinks',
    sourceHost: String(host || '').toLowerCase().slice(0, 120),
    stage: 'provider-page',
  };
  return error;
}

async function resolveGplinks(rawUrl, options = {}) {
  if (!isGplinksSourceUrl(rawUrl)) {
    const error = new Error('This URL is not a GPLinks workflow URL.');
    error.code = 'GPLINKS_UNSUPPORTED_URL';
    throw error;
  }

  const requestPage = options.requestPage || requestHtmlPage;
  const verifyDownload = options.verifyDownload || options.verifyDownloadImpl || verifyGeneratedDownloadUrl;
  const signal = options.signal;
  let current = normalizeGplinksEntryUrl(rawUrl);
  const visited = new Set();
  let previousUrl = '';

  for (let hop = 0; hop < MAX_PROVIDER_HOPS; hop += 1) {
    if (signal && signal.aborted) {
      const error = new Error('GPLinks check was cancelled.');
      error.code = 'REQUEST_ABORTED';
      throw error;
    }

    const currentKey = current.href;
    if (visited.has(currentKey)) {
      const error = new Error('GPLinks returned a redirect loop.');
      error.code = 'REDIRECT_LOOP';
      throw error;
    }
    visited.add(currentKey);

    let response;
    try {
      response = await requestPage(current.href, {
        timeoutMs: Math.max(5000, Math.min(30000, Number(options.timeoutMs) || 18000)),
        maxBytes: 512 * 1024,
        signal,
        headers: {
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          ...(previousUrl ? { referer: previousUrl } : {}),
        },
      });
    } catch (cause) {
      if (cause && cause.code) throw cause;
      const error = new Error('GPLinks provider page could not be reached.');
      error.code = 'SITE_RESOLVER_UNAVAILABLE';
      throw error;
    }

    const statusCode = Number(response && response.statusCode) || 0;
    const headers = response && response.headers || {};
    const body = String(response && response.body || '');
    const location = String(headers.location || headers.Location || '').trim();

    if ([301, 302, 303, 307, 308].includes(statusCode) && location) {
      let next;
      try { next = new URL(location, current); } catch (_) {
        throw upstreamError(statusCode, current.hostname);
      }
      if (next.protocol !== 'https:' || next.username || next.password || (next.port && next.port !== '443')) {
        throw interactionRequired({
          host: current.hostname,
          stage: 'external-redirect',
          message: 'GPLinks returned a non-HTTPS or non-standard redirect. Open the original link in your browser and complete the provider step there.',
        });
      }

      if (isGplinksHost(next.hostname)) {
        previousUrl = current.href;
        current = next;
        continue;
      }

      // Only accept an external hop when it independently verifies as a real file.
      // Never include an unverified signed URL in error text or diagnostics.
      try {
        const verified = await verifyDownload(next.href, { signal, timeoutMs: options.timeoutMs });
        if (verified && verified.verified === true && verified.resolvedUrl) {
          return {
            status: 'SUCCESS',
            ...verified,
            resolvedUrl: verified.resolvedUrl,
            verified: true,
            option: 'gplinks',
            optionLabel: 'GPLinks published destination',
            via: 'gplinks-verified-redirect',
            provider: 'GPLinks',
          };
        }
      } catch (_) {
        // Provider tokens, cookies, and signed redirect URLs are intentionally not surfaced.
      }
      throw interactionRequired({
        host: next.hostname,
        stage: 'external-destination',
        message: 'GPLinks redirected to another host that did not verify as a direct file. Open the original link and complete the provider step in your browser.',
      });
    }

    if (statusCode === 403 || statusCode === 429 || statusCode >= 500) {
      throw upstreamError(statusCode, current.hostname);
    }
    if (statusCode < 200 || statusCode >= 400) {
      throw upstreamError(statusCode, current.hostname);
    }

    const hasGpfConfig = /\bgpfConfig\b/i.test(body);
    const hasAdvanceEndpoint = /wp-json\/gpf\/v1\/advance/i.test(body);
    const hasNonceHeader = /x-wp-nonce/i.test(body);
    const isFakePe = isHostWithin(current.hostname, 'fakepe.com');
    const isRajcet = isHostWithin(current.hostname, 'rajcet.com');
    const stepCount = safeStepCount(body);

    if (hasGpfConfig || hasAdvanceEndpoint || hasNonceHeader || isFakePe || isRajcet) {
      const stage = isFakePe || hasAdvanceEndpoint || hasNonceHeader
        ? 'fakepe-progress'
        : isRajcet
          ? 'rajcet-handoff'
          : 'gplinks-progress';
      throw interactionRequired({
        host: current.hostname,
        stage,
        stepCount,
      });
    }

    // A plain GPLinks HTML page without a published direct redirect remains a
    // browser handoff. Do not emulate ad impressions or synthesize step cookies.
    throw interactionRequired({
      host: current.hostname,
      stage: 'gplinks-browser-step',
      stepCount,
    });
  }

  const error = new Error('GPLinks exceeded the safe provider redirect limit.');
  error.code = 'TOO_MANY_REDIRECTS';
  error.diagnostics = {
    provider: 'GPLinks',
    stage: 'redirect-limit',
    hopsChecked: MAX_PROVIDER_HOPS,
  };
  throw error;
}

module.exports = {
  GPLINKS_HOSTS,
  STEP_SECONDS,
  isGplinksHost,
  isGplinksSourceUrl,
  normalizeGplinksEntryUrl,
  safeStepCount,
  resolveGplinks,
};
