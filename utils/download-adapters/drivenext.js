'use strict';

const cheerio = require('cheerio');

const DRIVENEXT_ROOT_DOMAINS = Object.freeze(['drivenext.cfd', 'drivenext.store']);
const MAX_CANDIDATES = 7;

function isDriveNextHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return DRIVENEXT_ROOT_DOMAINS.some(domain => host === domain || host.endsWith('.' + domain));
}

function normalizePublishedUrl(rawValue, baseUrl) {
  const raw = String(rawValue || '').trim();
  if (!raw || raw.length > 4096 || /^(?:#|javascript:|data:|mailto:|tel:)/i.test(raw)) return '';
  try {
    const parsed = new URL(raw, baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
    if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return '';
    parsed.protocol = 'https:';
    parsed.port = '';
    parsed.hash = '';
    return parsed.href;
  } catch (_) {
    return '';
  }
}

function extractDriveNextCandidates(html, currentUrl) {
  const $ = cheerio.load(String(html || '').slice(0, 1_500_000));
  const candidates = [];
  const seen = new Set();
  const selector = [
    'a[href]', 'button[href]', 'button[onclick]', '[role="button"][onclick]',
    'a[data-href]', 'a[data-url]', 'a[data-download-url]', 'a[data-link]',
    '[data-href]', '[data-url]', '[data-download-url]', '[data-link]',
  ].join(', ');

  $(selector).each((_, element) => {
    const node = $(element);
    const onclick = String(node.attr('onclick') || '');
    const card = node.closest('.card, .card-body, .list-group-item, li, tr, section').first();
    const label = [
      card.find('h1, h2, h3, h4, .card-title, .server-title').first().text(),
      card.text(),
      node.text(),
      node.attr('aria-label'),
      node.attr('title'),
      node.attr('class'),
      node.attr('id'),
      node.attr('data-server'),
      node.attr('data-name'),
    ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

    // TG Cloud is deliberately not part of XLOOP's supported delivery flow.
    if (/\btg\s*cloud\b/i.test(label)) return;

    const instantDlV3 = /\b(?:instant\s*dl|instantdl|insta\s*dl)\b/i.test(label)
      && /\bv\s*3\b|\bv3\b|\bversion\s*3\b/i.test(label);
    const zipDisk = /\bzip\s*disk\b/i.test(label);
    if (!instantDlV3 && !zipDisk) return;

    // Never invoke or replay AdsGate/provider click handlers on the server.
    if (/AdsGate\s*\.\s*gateClick\s*\(/i.test(onclick)) return;

    const jsTarget = onclick.match(/(?:window\.)?open\s*\(\s*['"]([^'"]+)['"]/i)
      || onclick.match(/(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*['"]([^'"]+)['"]/i);
    const rawTarget = [
      node.attr('href'),
      node.attr('data-download-url'),
      node.attr('data-href'),
      node.attr('data-url'),
      node.attr('data-link'),
      jsTarget && jsTarget[1],
    ].find(value => value && !/^(?:#|javascript:|data:|mailto:|tel:)/i.test(String(value).trim()));
    const href = normalizePublishedUrl(rawTarget, currentUrl);
    if (!href || href === currentUrl || seen.has(href)) return;
    seen.add(href);
    const option = instantDlV3 ? 'instantdl-v3' : 'zipdisk';
    candidates.push({
      href,
      label: instantDlV3 ? 'InstantDL v3' : 'ZipDisk',
      option,
      priority: instantDlV3 ? 0 : 1,
    });
  });

  return candidates
    .sort((a, b) => a.priority - b.priority)
    .slice(0, MAX_CANDIDATES);
}

function extractDriveNextZipDiskCandidates(html, currentUrl) {
  return extractDriveNextCandidates(html, currentUrl)
    .filter(candidate => candidate.option === 'zipdisk');
}
function hasGatedDriveNextAction(html) {
  const source = String(html || '').slice(0, 1_500_000);
  const $ = cheerio.load(source);
  const visible = [
    $('body').text(),
    source.replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  ].join(' ').replace(/\s+/g, ' ').trim();
  if (!/\b(?:generate\s*link|instant\s*dl|zip\s*disk)\b/i.test(visible)) return false;
  if (/AdsGate\s*\.\s*gateClick\s*\(/i.test(source)) return true;
  let gated = false;
  $('[onclick]').each((_, element) => {
    const handler = String($(element).attr('onclick') || '');
    if (/AdsGate\s*\.\s*gateClick\s*\(/i.test(handler)) gated = true;
  });
  return gated;
}
function createDriveNextAdapter({ requestPage, probeDownload }) {
  if (typeof requestPage !== 'function' || typeof probeDownload !== 'function') {
    throw new TypeError('DriveNext adapter requires requestPage and probeDownload functions');
  }

  return async function resolveDriveNext(initial, options = {}) {
    if (!initial || !isDriveNextHost(initial.hostname)) {
      const error = new Error('This is not an approved DriveNext source host');
      error.code = 'UNSUPPORTED_SOURCE_HOST';
      throw error;
    }

    const signal = options.signal;
    const deadline = Number(options.deadline) || Date.now() + 60_000;
    const ensureActive = () => {
      if (signal && signal.aborted) {
        const error = new Error('Resolution was cancelled');
        error.code = 'REQUEST_ABORTED';
        throw error;
      }
      if (Date.now() >= deadline) {
        const error = new Error('The DriveNext resolution time limit was reached');
        error.code = 'REQUEST_TIMEOUT';
        throw error;
      }
    };

    let current = initial;
    let page;
    for (let hop = 0; hop <= 4; hop += 1) {
      ensureActive();
      page = await requestPage(current.href, {
        timeoutMs: Math.min(18_000, Math.max(1, deadline - Date.now())),
        deadline,
        maxBytes: 1_500_000,
        signal,
      });
      ensureActive();

      const status = Number(page && page.statusCode) || 0;
      const headers = page && page.headers || {};
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = headers.location || headers.Location;
        if (!location) {
          const error = new Error('DriveNext returned a redirect without a destination');
          error.code = 'INVALID_REDIRECT';
          throw error;
        }
        const next = normalizePublishedUrl(location, current.href);
        if (!next) {
          const error = new Error('DriveNext returned an invalid redirect destination');
          error.code = 'INVALID_URL';
          throw error;
        }
        const nextUrl = new URL(next);
        if (!isDriveNextHost(nextUrl.hostname)) {
          const result = await probeDownload(nextUrl.href, { signal, deadline, maxRedirects: 5 });
          if (result && result.ok && result.resolvedUrl) {
            const resolved = new URL(result.resolvedUrl);
            return {
              resolvedUrl: resolved.href,
              host: result.host || resolved.hostname,
              option: 'drivenext-redirect',
              optionLabel: 'DriveNext published redirect',
              via: 'drivenext-published-redirect',
              redirects: Number(result.redirects) || 0,
              verified: true,
              filename: String(result.filename || '').trim(),
              contentLength: Number(result.contentLength) || 0,
              contentType: String(result.contentType || ''),
              speedMbps: Number(result.speedMbps) || 0,
            };
          }
          const error = new Error('DriveNext redirect did not lead to a verified file response');
          error.code = 'NO_WORKING_DOWNLOAD_LINK';
          throw error;
        }
        current = nextUrl;
        continue;
      }

      if (status < 200 || status >= 300) {
        const error = new Error('DriveNext returned HTTP ' + status);
        error.code = 'UPSTREAM_STATUS';
        error.statusCode = status;
        throw error;
      }
      break;
    }

    ensureActive();
    const responseHeaders = page && page.headers || {};
    const contentType = String(responseHeaders['content-type'] || responseHeaders['Content-Type'] || '').toLowerCase();
    if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
      const direct = await probeDownload(current.href, { signal, deadline, maxRedirects: 5 });
      if (direct && direct.ok && direct.resolvedUrl) {
        const resolved = new URL(direct.resolvedUrl);
        return {
          resolvedUrl: resolved.href,
          host: direct.host || resolved.hostname,
          option: 'drivenext-direct',
          optionLabel: 'DriveNext direct file',
          via: 'drivenext-direct',
          redirects: Number(direct.redirects) || 0,
          verified: true,
          filename: String(direct.filename || '').trim(),
          contentLength: Number(direct.contentLength) || 0,
          contentType: String(direct.contentType || ''),
          speedMbps: Number(direct.speedMbps) || 0,
        };
      }
      const error = new Error('DriveNext response was not a verified downloadable file');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    }

    const html = String(page && page.body || '');
    if (hasGatedDriveNextAction(html)) {
      const error = new Error('DriveNext requires its own Generate Link / AdsGate interaction. Open the original DriveNext page to complete that provider step.');
      error.code = 'PROVIDER_INTERACTION_REQUIRED';
      throw error;
    }

    // InstantDL v3 is the preferred published route, with ZipDisk as its
    // provider-specific fallback. Both are probed in parallel; the live file
    // throughput wins, while the route priority breaks a speed tie.
    const candidates = extractDriveNextCandidates(html, current.href);
    const attempts = await Promise.allSettled(candidates.map(async candidate => {
      ensureActive();
      const started = Date.now();
      const result = await probeDownload(candidate.href, { signal, deadline, maxRedirects: 5 });
      ensureActive();
      if (!result || !result.ok || !result.resolvedUrl) return null;
      const resolved = new URL(result.resolvedUrl);
      return {
        resolvedUrl: resolved.href,
        host: result.host || resolved.hostname,
        option: candidate.option === 'instantdl-v3' ? 'drivenext-instantdl-v3' : 'drivenext-zipdisk',
        optionLabel: candidate.label,
        via: 'drivenext-' + candidate.option,
        optionPriority: Number(candidate.priority) || 0,
        redirects: Number(result.redirects) || 0,
        verified: true,
        filename: String(result.filename || '').trim(),
        contentLength: Number(result.contentLength) || 0,
        contentType: String(result.contentType || ''),
        speedMbps: Number(result.speedMbps) || 0,
        probeDurationMs: Math.max(0, Date.now() - started),
      };
    }));

    ensureActive();
    const successful = attempts
      .filter(item => item.status === 'fulfilled' && item.value)
      .map(item => item.value)
      .sort((a, b) =>
        (Number(b.speedMbps) || 0) - (Number(a.speedMbps) || 0)
        || (Number(a.optionPriority) || 0) - (Number(b.optionPriority) || 0)
        || (Number(a.probeDurationMs) || 0) - (Number(b.probeDurationMs) || 0)
      );
    if (successful.length) {
      const { probeDurationMs, optionPriority, ...winner } = successful[0];
      return winner;
    }

    const error = new Error(candidates.length
      ? 'DriveNext InstantDL v3 and ZipDisk URLs were found, but neither returned a verified direct-file response'
      : 'No ungated DriveNext InstantDL v3 or ZipDisk URL was published on the accessible page');
    error.code = 'NO_WORKING_DOWNLOAD_LINK';
    throw error;
  };
}

module.exports = {
  DRIVENEXT_ROOT_DOMAINS,
  isDriveNextHost,
  normalizePublishedUrl,
  extractDriveNextCandidates,
  extractDriveNextZipDiskCandidates,
  hasGatedDriveNextAction,
  createDriveNextAdapter,
};
