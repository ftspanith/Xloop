'use strict';

const {
  resolveDownloadLink,
  verifyGeneratedDownloadUrl,
  requestHtmlPage,
} = require('./download-link-resolver');
const { isBypassCitySourceUrl, resolveBypassCity } = require('./bypass-city');
const { resolveAdlinkflyForm, detectInteractiveChallenge } = require('./adlinkfly');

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

function createShortlinkResolver(dependencies = {}) {
  const isBypassCity = dependencies.isBypassCitySourceUrl || isBypassCitySourceUrl;
  const resolveBypass = dependencies.resolveBypassCity || resolveBypassCity;
  const resolveAdlinkfly = dependencies.resolveAdlinkflyForm || resolveAdlinkflyForm;
  const requestPage = dependencies.requestHtmlPage || requestHtmlPage;
  const resolveProvider = dependencies.resolveDownloadLink || resolveDownloadLink;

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
        result = await resolveProvider(source, { signal, onProgress: options.onProgress });
      }
    } else {
      result = await resolveProvider(source, { signal, onProgress: options.onProgress });
    }

    if (!result || result.verified !== true || !result.resolvedUrl) {
      const error = new Error('The provider did not return a verified direct-file URL.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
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
  createShortlinkResolver,
  resolveSupportedShortlink: defaultResolver.resolveSupportedShortlink,
};
