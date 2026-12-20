'use strict';

const { createDownloadLinkResolver } = require('./core/utils/download-link-resolver');
const {
  DRIVENEXT_ROOT_DOMAINS,
  DRIVE_NEXT_LANDING_HOSTS,
  DOWNLOAD_WRAPPER_SOURCE_HOSTS,
} = require('./core/utils/download-adapters/drivenext');

// This is the same provider-aware resolver used by the Xloop web application.
// It performs bounded HTTP inspection and file-response verification; it does
// not execute browser JavaScript or bypass provider-required interactions.
const resolver = createDownloadLinkResolver();

const ERROR_MESSAGES = Object.freeze({
  UNSUPPORTED_SOURCE_HOST: 'This host does not have a configured Xloop resolver adapter yet.',
  PROVIDER_INTERACTION_REQUIRED: 'The provider requires a normal on-site interaction or verification. Xloop will not bypass that step.',
  NO_WORKING_DOWNLOAD_LINK: 'The provider page was checked, but no verified direct download link was available.',
  REQUEST_TIMEOUT: 'Link checking timed out. Please try again later.',
  REQUEST_ABORTED: 'The link check was cancelled.',
  REDIRECT_LOOP: 'The provider returned a redirect loop.',
  TOO_MANY_REDIRECTS: 'The provider exceeded the safe redirect limit.',
  BLOCKED_HOST: 'The destination host was blocked by the resolver safety checks.',
  UNSUPPORTED_GENERATOR_HOST: 'The generator host is not supported.',
});

async function resolveUrl(input, options = {}) {
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return { status: 'FAILED', code: 'INVALID_URL', message: 'Please submit a valid HTTP or HTTPS URL.' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    return { status: 'FAILED', code: 'INVALID_URL', message: 'Please submit a valid HTTP or HTTPS URL.' };
  }

  try {
    const result = await resolver.resolve(parsed.href, { signal: options.signal });
    if (!result || !result.resolvedUrl) {
      return { status: 'FAILED', code: 'NO_WORKING_DOWNLOAD_LINK', message: ERROR_MESSAGES.NO_WORKING_DOWNLOAD_LINK };
    }
    return { status: 'SUCCESS', ...result };
  } catch (error) {
    const code = String(error?.code || 'RESOLVER_ERROR');
    const status = code === 'PROVIDER_INTERACTION_REQUIRED' ? 'INTERACTION_REQUIRED' : 'FAILED';
    return {
      status,
      code,
      message: ERROR_MESSAGES[code] || 'The resolver could not verify a download link for this request.',
      pagesVisited: Number(error?.pagesVisited) || 0,
      candidatesChecked: Number(error?.candidatesChecked) || 0,
    };
  }
}

function getSupportedSites() {
  return [
    { name: 'GDFlix', category: 'Download source', domains: [...resolver.baseDomains] },
    {
      name: 'HubCloud / DriveHub',
      category: 'Cloud mirror resolver',
      domains: resolver.intermediateDomains.filter(domain => /^(?:hubcloud|drivehub)\./i.test(domain)),
      options: ['Instant 10Gbps', 'Cloudflare / R2 / S3', 'CF Worker', 'FSL V2', 'FastDL', 'HubCDN', 'other published mirrors'],
    },
    { name: 'DriveNext', category: 'Download source', domains: [...DRIVENEXT_ROOT_DOMAINS] },
    { name: 'ItsFriday', category: 'Worker redirect', domains: ['itsfriday.apexes.workers.dev'] },
    { name: 'Known download wrappers', category: 'Wrapper handoff', domains: [...DOWNLOAD_WRAPPER_SOURCE_HOSTS] },
    { name: 'DriveNext landing pages', category: 'Wrapper handoff', domains: [...DRIVE_NEXT_LANDING_HOSTS] },
  ];
}

module.exports = { resolveUrl, getSupportedSites };
