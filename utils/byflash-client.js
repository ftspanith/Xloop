'use strict';

const {
  isPlayableMediaResult,
  normalizeHttpsUrl,
  lookupPublicAddresses,
} = require('./download-link-resolver');

function makeError(code, message, statusCode) {
  const error = new Error(message);
  error.code = code;
  if (Number(statusCode)) error.statusCode = Number(statusCode);
  return error;
}

function getByflashConfig(env = process.env) {
  const rawBaseUrl = String(env.BYFLASH_API_URL || '').trim();
  const apiKey = String(env.BYFLASH_API_KEY || '').trim();

  if (!rawBaseUrl && !apiKey) return null;
  if (!rawBaseUrl || !apiKey) {
    throw makeError('BYFLASH_CONFIG_MISSING', 'BY-FLASH API URL and API key must both be configured.');
  }

  let parsed;
  try {
    parsed = new URL(rawBaseUrl);
  } catch (_) {
    throw makeError('BYFLASH_CONFIG_INVALID', 'BY-FLASH API URL is invalid.');
  }

  const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
  if (!['http:', 'https:'].includes(parsed.protocol)
      || parsed.username
      || parsed.password
      || parsed.search
      || parsed.hash
      || (parsed.protocol !== 'https:' && !localHosts.has(parsed.hostname.toLowerCase()))) {
    throw makeError('BYFLASH_CONFIG_INVALID', 'BY-FLASH API URL must be a credential-free HTTPS base URL.');
  }

  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  return {
    endpoint: parsed.origin + parsed.pathname + '/api/resolve',
    apiKey,
  };
}

function retryAfterMs(value) {
  const raw = String(value || '').trim();
  if (!raw) return 0;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.max(0, Math.min(15 * 60_000, Math.round(Number(raw) * 1000)));
  }
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, Math.min(15 * 60_000, at - Date.now())) : 0;
}

function createByflashResolver(dependencies = {}) {
  const http = dependencies.httpClient || require('axios');
  const env = dependencies.env || process.env;
  const configuredTimeout = Number(dependencies.timeoutMs) || 22_000;
  const timeoutMs = Math.max(1_000, Math.min(60_000, configuredTimeout));
  const isPlayable = dependencies.isPlayableMediaResult || isPlayableMediaResult;
  const lookupPublic = dependencies.lookupPublicAddresses || lookupPublicAddresses;

  async function resolveByflashLink(rawUrl, options = {}) {
    const config = getByflashConfig(env);
    if (!config) return null;

    const sourceUrl = String(rawUrl || '').trim();
    if (!sourceUrl || sourceUrl.length > 2048) {
      throw makeError('INVALID_URL', 'A valid HTTP(S) source URL is required.');
    }
    if (options.signal && options.signal.aborted) {
      throw makeError('REQUEST_ABORTED', 'Link resolution was cancelled.');
    }

    // BY-FLASH fetches the source URL independently. Apply XLOOP's existing
    // public-DNS and URL validation before handing any unknown host to it.
    const normalizedSource = normalizeHttpsUrl(sourceUrl);
    await lookupPublic(normalizedSource.hostname);
    if (options.signal && options.signal.aborted) {
      throw makeError('REQUEST_ABORTED', 'Link resolution was cancelled.');
    }

    let response;
    try {
      response = await http.get(config.endpoint, {
        params: { url: normalizedSource.href },
        headers: {
          Accept: 'application/json',
          'X-API-Key': config.apiKey,
        },
        timeout: timeoutMs,
        signal: options.signal,
        maxRedirects: 0,
        maxContentLength: 512 * 1024,
        maxBodyLength: 128 * 1024,
        responseType: 'json',
        validateStatus: () => true,
      });
    } catch (cause) {
      if (options.signal && options.signal.aborted) {
        throw makeError('REQUEST_ABORTED', 'Link resolution was cancelled.');
      }
      if (cause && (cause.code === 'ECONNABORTED' || cause.code === 'ETIMEDOUT')) {
        throw makeError('REQUEST_TIMEOUT', 'BY-FLASH did not respond before the request timeout.');
      }
      throw makeError('BYFLASH_UPSTREAM_ERROR', 'BY-FLASH could not be reached.');
    }

    const body = response && response.data && typeof response.data === 'object'
      ? response.data
      : {};
    const bodyStatus = Number(body.status_code) || 0;
    const httpStatus = Number(response && response.status) || 0;
    const status = bodyStatus || httpStatus;
    const message = String(body.message || '').slice(0, 240);

    if (httpStatus === 401 || httpStatus === 403) {
      throw makeError('BYFLASH_AUTH_FAILED', 'BY-FLASH rejected the configured API key.', httpStatus);
    }

    if (httpStatus === 429 || status === 429) {
      const error = makeError('PROVIDER_RATE_LIMITED', 'BY-FLASH is rate-limiting requests.', 429);
      error.retryAfterMs = retryAfterMs(response.headers && (response.headers['retry-after'] || response.headers['Retry-After']));
      throw error;
    }

    if (status === 202 || httpStatus === 202) {
      throw makeError(
        'PROVIDER_INTERACTION_REQUIRED',
        'BY-FLASH needs an interactive verification step on the source provider.',
        202
      );
    }

    const data = body.data && typeof body.data === 'object' ? body.data : {};
    const provider = String(data.provider || body.provider || 'shortener').replace(/[^a-z0-9_.-]/gi, '').slice(0, 48);

    if (body.success !== true) {
      if (provider === 'unsupported' || /script not available|unsupported provider/i.test(message)) {
        throw makeError('UNSUPPORTED_SOURCE_HOST', 'BY-FLASH does not support this source provider.', status || 422);
      }
      if (status === 404 || status === 422) {
        throw makeError('NO_DOWNLOAD_LINK', 'BY-FLASH could not find a working destination for this link.', status);
      }
      throw makeError('BYFLASH_RESOLUTION_FAILED', message || 'BY-FLASH could not resolve this link.', status || 502);
    }

    const destinationUrl = data.bypassed_url
      || data.destination_url
      || body.bypassed_url
      || body.destination_url;

    if (typeof destinationUrl !== 'string' || !destinationUrl.trim()) {
      throw makeError('BYFLASH_INVALID_RESPONSE', 'BY-FLASH returned no destination URL.');
    }

    if (typeof options.verifyDownload !== 'function') {
      throw makeError('BYFLASH_VERIFICATION_UNAVAILABLE', 'Local destination verification is not available.');
    }

    // BY-FLASH is treated only as a candidate source. XLOOP independently
    // verifies the returned URL with its existing SSRF-safe direct-file probe.
    const verified = await options.verifyDownload(destinationUrl.trim(), {
      signal: options.signal,
      timeoutMs: options.verifyTimeoutMs,
    });

    if (!verified || verified.verified !== true || !verified.resolvedUrl) {
      throw makeError('NO_WORKING_DOWNLOAD_LINK', 'The BY-FLASH destination did not pass XLOOP direct-file verification.');
    }

    if (options.purpose === 'stream' && !isPlayable(verified)) {
      const error = makeError(
        'NO_PLAYABLE_MEDIA_LINK',
        'BY-FLASH resolved an archive or non-media destination, not a playable stream.'
      );
      error.probeReason = 'archive-or-non-media-only';
      throw error;
    }

    return {
      ...verified,
      option: 'byflash',
      optionLabel: provider === 'shortener' ? 'BY-FLASH verified link' : 'BY-FLASH · ' + provider,
      via: 'byflash-api',
      sourceProvider: provider,
      cached: Boolean(data.cached),
    };
  }

  return { resolveByflashLink };
}

const defaultResolver = createByflashResolver();

module.exports = {
  getByflashConfig,
  createByflashResolver,
  resolveByflashLink: defaultResolver.resolveByflashLink,
};
