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
  return {
    status,
    code,
    message: ERROR_MESSAGES[code] || 'The resolver could not verify a download link for this request.',
    pagesVisited: Number(error?.pagesVisited) || 0,
    candidatesChecked: Number(error?.candidatesChecked) || 0,
  };
}

async function resolveUrl(input, options = {}) {
  const parsed = parseHttpUrl(input);
  if (!parsed) {
    return { status: 'FAILED', code: 'INVALID_URL', message: 'Please submit a valid HTTP or HTTPS URL.' };
  }

  try {
    const result = await resolver.resolve(parsed.href, { signal: options.signal });
    if (!result || !result.resolvedUrl) {
      return { status: 'FAILED', code: 'NO_WORKING_DOWNLOAD_LINK', message: ERROR_MESSAGES.NO_WORKING_DOWNLOAD_LINK };
    }
    return enrichResolvedResult({ status: 'SUCCESS', ...result });
  } catch (error) {
    return formatResolverError(error);
  }
}

async function verifyUrl(input, options = {}) {
  const parsed = parseHttpUrl(input);
  if (!parsed) {
    return { status: 'FAILED', code: 'INVALID_URL', message: 'Please submit a valid HTTP or HTTPS URL.' };
  }

  try {
    let result;
    try {
      result = await resolver.resolve(parsed.href, { signal: options.signal });
    } catch (error) {
      if (!error || error.code !== 'UNSUPPORTED_SOURCE_HOST') throw error;
      result = await verifyGeneratedDownloadUrl(parsed.href, { signal: options.signal });
    }
    if (!result || !result.resolvedUrl) {
      return { status: 'FAILED', code: 'NO_WORKING_DOWNLOAD_LINK', message: ERROR_MESSAGES.NO_WORKING_DOWNLOAD_LINK };
    }
    return enrichResolvedResult({ status: 'SUCCESS', ...result });
  } catch (error) {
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

  const provider = isDriveNextHost(normalized.hostname)
    ? 'drivenext'
    : isDownloadWrapperHost(normalized.hostname)
      ? 'download-wrapper'
      : classifyResolverSource(normalized.hostname, resolver.baseDomains, resolver.intermediateDomains);

  if (!provider) {
    return { status: 'FAILED', code: 'UNSUPPORTED_SOURCE_HOST', message: ERROR_MESSAGES.UNSUPPORTED_SOURCE_HOST };
  }

  const requestPage = options.requestPage || requestHtmlPage;
  try {
    const response = await requestPage(normalized.href, {
      timeoutMs: 12000,
      maxBytes: 1_500_000,
      signal: options.signal,
    });
    const statusCode = Number(response?.statusCode) || 0;
    const body = String(response?.body || '');
    const pageMeta = extractPageMediaMeta(body);
    const filename = pageMeta.title || extractFilenameFromUrl(normalized.href);
    let optionsList = [];
    if (provider === 'gdflix') {
      optionsList = extractDownloadOptions(body, normalized.href).map(item => item.label || item.optionType);
    } else if (provider === 'hubcloud') {
      optionsList = extractHubCloudServerLinks(body, normalized.href, resolver.intermediateDomains)
        .map(item => item.server || item.label);
    } else {
      optionsList = extractDriveNextCandidates(body, normalized.href).map(item => item.label || item.option);
    }
    const uniqueOptions = [...new Set(optionsList.map(v => String(v || '').trim()).filter(Boolean))].slice(0, 12);
    return {
      status: 'SUCCESS',
      provider,
      host: normalized.hostname,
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

module.exports = { resolveUrl, verifyUrl, inspectUrl, getSupportedSites };
