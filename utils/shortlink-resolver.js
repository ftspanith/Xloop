'use strict';

const {
  resolveDownloadLink,
  verifyGeneratedDownloadUrl,
  isPlayableMediaResult,
  requestHtmlPage,
} = require('./download-link-resolver');
const { isBypassCitySourceUrl, resolveBypassCity } = require('./bypass-city');
const { resolveAdlinkflyForm, detectInteractiveChallenge } = require('./adlinkfly');
const { isKnownProviderHost } = require('./parser');
const { resolveByflashLink: defaultResolveByflashLink } = require('./byflash-client');

const ADLINKFLY_HOSTS = Object.freeze([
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
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    return ADLINKFLY_HOSTS.some(domain => host === domain || host.endsWith('.' + domain))
      && url.pathname !== '/';
  } catch (_) {
    return false;
  }
}

// A scraper may already have stored a final provider file URL (for example
// /file/<opaque-id>). These are not shortlinks or provider landing pages: probe
// them as files first, then fall back to the page adapter if the URL is HTML.
function isLikelyDirectProviderFileUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return false;
    if (!isKnownProviderHost(parsed.hostname)) return false;
    const pathname = parsed.pathname || '/';
    const hasFileExtension = /\.(?:mkv|mka|mp4|m4v|avi|mov|webm|mpg|mpeg|m2ts|ts|zip|rar|7z|iso)$/i.test(pathname);
    const segments = pathname.split('/').filter(Boolean);
    const hasOpaqueFileRoute = segments.length >= 2
      && /^(?:file|dl|download|d|f)$/i.test(segments[0])
      && /^[a-z0-9_-]{4,}$/i.test(segments[1]);
    return hasFileExtension || hasOpaqueFileRoute;
  } catch (_) {
    return false;
  }
}

function createShortlinkResolver(dependencies = {}) {
  const isBypassCity = dependencies.isBypassCitySourceUrl || isBypassCitySourceUrl;
  const resolveBypass = dependencies.resolveBypassCity || resolveBypassCity;
  const resolveAdlinkfly = dependencies.resolveAdlinkflyForm || resolveAdlinkflyForm;
  const requestPage = dependencies.requestHtmlPage || requestHtmlPage;
  const resolveProvider = dependencies.resolveDownloadLink || resolveDownloadLink;
  const resolveByflash = dependencies.resolveByflashLink || defaultResolveByflashLink;

  async function resolveSupportedShortlink(rawUrl, options = {}) {
    const source = String(rawUrl || '').trim();
    if (!source || source.length > 2048) {
      const error = new Error('A valid shortlink URL is required.');
      error.code = 'INVALID_URL';
      throw error;
    }

    const verifyDownload = options.verifyDownload || verifyGeneratedDownloadUrl;
    const signal = options.signal;
    let result;

    // Do not send an already-final provider file URL through the provider-page
    // parser. Verify its file response and range support directly. If it is
    // actually an HTML landing page, let the normal provider adapter inspect it.
    if (isLikelyDirectProviderFileUrl(source)) {
      try {
        const direct = await verifyDownload(source, {
          signal,
          timeoutMs: options.verifyTimeoutMs || options.timeoutMs,
        });
        if (direct && direct.verified === true && direct.resolvedUrl) {
          if (options.purpose !== 'stream' || isPlayableMediaResult(direct)) return direct;
          const error = new Error('This verified provider destination is an archive or non-media file, not a playable stream.');
          error.code = 'NO_PLAYABLE_MEDIA_LINK';
          error.probeReason = 'archive-or-non-media-only';
          throw error;
        }
      } catch (error) {
        if (!error || error.code !== 'NO_WORKING_DOWNLOAD_LINK') throw error;
      }
    }

    if (isBypassCity(source)) {
      result = await resolveBypass(source, {
        signal,
        verifyDownload,
        onProgress: options.onProgress,
        timeoutMs: options.timeoutMs,
        verifyTimeoutMs: options.verifyTimeoutMs,
      });
    } else if (isAdlinkflySourceUrl(source)) {
      const page = await requestPage(source, {
        signal,
        timeoutMs: Math.min(20_000, Number(options.timeoutMs) || 20_000),
        maxBytes: 1_500_000,
      });
      const challenge = detectInteractiveChallenge(page && page.body);
      if (challenge) {
        const error = new Error('The provider requires its normal ' + challenge + ' verification step.');
        error.code = 'PROVIDER_INTERACTION_REQUIRED';
        error.challenge = challenge;
        throw error;
      }
      result = await resolveAdlinkfly(source, page, {
        signal,
        requestPage,
        verifyDownload,
        timeoutMs: Math.min(18_000, Number(options.timeoutMs) || 18_000),
      });
      if (!result) {
        result = await resolveProvider(source, { signal, onProgress: options.onProgress, purpose: options.purpose });
      }
    } else {
      try {
        result = await resolveProvider(source, { signal, onProgress: options.onProgress, purpose: options.purpose });
      } catch (error) {
        // Keep native providers authoritative. BY-FLASH is a fallback only when
        // this resolver has no adapter for the source host; never retry rate
        // limits, dead links, or interactive verification through another path.
        if (!error || error.code !== 'UNSUPPORTED_SOURCE_HOST') throw error;
        const byflashResult = await resolveByflash(source, {
          signal,
          verifyDownload,
          purpose: options.purpose,
          verifyTimeoutMs: options.verifyTimeoutMs,
        });
        if (!byflashResult) throw error;
        result = byflashResult;
      }
    }

    if (!result || result.verified !== true || !result.resolvedUrl) {
      const error = new Error('The provider did not return a verified direct-file URL.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }
    if (options.purpose === 'stream' && !isPlayableMediaResult(result)) {
      const error = new Error('The verified download destination is an archive or non-media file, not a playable stream.');
      error.code = 'NO_PLAYABLE_MEDIA_LINK';
      error.probeReason = 'archive-or-non-media-only';
      throw error;
    }
    return result;
  }

  return { resolveSupportedShortlink };
}

const defaultResolver = createShortlinkResolver();

module.exports = {
  ADLINKFLY_HOSTS,
  isAdlinkflySourceUrl,
  isLikelyDirectProviderFileUrl,
  createShortlinkResolver,
  resolveSupportedShortlink: defaultResolver.resolveSupportedShortlink,
};
