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
  const source = String(html || '').slice(0, 1_500_000);
  const $ = cheerio.load(source);
  const candidates = [];
  const seen = new Set();
  const selector = [
    'a[href]', 'button[href]', 'button[onclick]', '[role="button"][onclick]',
    '[data-href]', '[data-url]', '[data-download-url]', '[data-link]',
    'iframe[src]', 'meta[http-equiv="refresh"]',
  ].join(', ');

  $(selector).each((_, element) => {
    const node = $(element);
    const tagName = String(element.name || '').toLowerCase();
    const onclick = String(node.attr('onclick') || '');

    // Never execute or replay AdsGate/provider click handlers on the server.
    if (/AdsGate\s*\.\s*gateClick\s*\(/i.test(onclick)) return;

    const card = node.closest('.card, .card-body, .list-group-item, li, tr, section').first();
    const rawHeading = card.find('h1, h2, h3, h4, .card-title, .server-title').first()
      .text().replace(/\s+/g, ' ').trim();
    const heading = rawHeading.length <= 160 ? rawHeading : '';
    const ownLabel = [
      node.text(), node.attr('aria-label'), node.attr('title'),
      node.attr('data-server'), node.attr('data-name'), node.attr('name'),
      node.attr('id'), node.attr('class'),
    ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    const label = [ownLabel, heading].filter(Boolean).join(' ').slice(0, 240).trim();

    if (/\b(?:watch\s*online|play\s*online|stream\s*online|tutorial|telegram|join\s*group|subscribe|vpn|privacy|dmca|contact|support|facebook|youtube|instagram|twitter|whatsapp|report\s*abuse|login|sign\s*up|tg\s*cloud)\b/i.test(label)) return;

    const jsTarget = onclick.match(/(?:window\.)?open\s*\(\s*['"]([^'"]+)['"]/i)
      || onclick.match(/(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*['"]([^'"]+)['"]/i);
    const refresh = tagName === 'meta'
      ? String(node.attr('content') || '').match(/url\s*=\s*['"]?([^'";]+)['"]?/i)
      : null;
    const rawTarget = [
      node.attr('href'), node.attr('src'), node.attr('data-download-url'),
      node.attr('data-href'), node.attr('data-url'), node.attr('data-link'),
      jsTarget && jsTarget[1], refresh && refresh[1],
    ].find(value => value && !/^(?:#|javascript:|data:|mailto:|tel:)/i.test(String(value).trim()));

    const href = normalizePublishedUrl(rawTarget, currentUrl);
    if (!href || href === currentUrl || seen.has(href)) return;
    let target;
    try { target = new URL(href); } catch (_) { return; }

    const pathLooksDownloadable = /\/(?:dl|download|file|files|drive|u|d)(?:\/|$)/i.test(target.pathname)
      || /(?:download|file|storage|instant|resume)/i.test(target.hostname);
    const labelLooksDownloadable = /\b(?:download|instant\s*dl|instantdl|zip\s*disk|server|mirror|direct|fast|cloud|resume|storage|file\s*host|get\s*link|continue\s*to\s*download)\b/i.test(label);
    if (!pathLooksDownloadable && !labelLooksDownloadable) return;

    seen.add(href);
    const instantDlV3 = /\b(?:instant\s*dl|instantdl|insta\s*dl)\b/i.test(label)
      && /\bv\s*3\b|\bv3\b|\bversion\s*3\b/i.test(label);
    const zipDisk = /\bzip\s*disk\b/i.test(label);
    const option = instantDlV3 ? 'instantdl-v3' : zipDisk ? 'zipdisk' : 'discovered-server';
    const priority = instantDlV3 ? 0 : zipDisk ? 1 : /\b(?:fast|resume|cloud)\b/i.test(label) ? 2 : 4;
    const cleanLabel = [ownLabel, heading].filter(Boolean).join(' ')
      .replace(/\s+/g, ' ').trim().slice(0, 120) || target.hostname;

    candidates.push({ href, label: cleanLabel, option, host: target.hostname, priority });
  });

  return candidates.sort((a, b) => a.priority - b.priority).slice(0, 14);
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
function createDriveNextAdapter({
  requestPage,
  probeDownload,
  isSourceHost = isDriveNextHost,
  sourceName = 'DriveNext',
  viaPrefix = 'drivenext',
} = {}) {
  if (typeof requestPage !== 'function' || typeof probeDownload !== 'function') {
    throw new TypeError('DriveNext-compatible adapter requires requestPage and probeDownload functions');
  }

  return async function resolveProviderPage(initial, options = {}) {
    if (!initial || typeof isSourceHost !== 'function' || !isSourceHost(initial.hostname)) {
      const error = new Error('This is not an approved ' + sourceName + ' source host');
      error.code = 'UNSUPPORTED_SOURCE_HOST';
      throw error;
    }

    const signal = options.signal;
    const deadline = Number(options.deadline) || Date.now() + 60_000;
    const maxPages = 12;
    const maxCandidates = 28;
    const maxDepth = 6;
    const queue = [{ href: initial.href, depth: 0, referer: '' }];
    const visited = new Set();
    const attempted = new Set();
    const trace = [];
    const successful = [];
    let interactionRequired = false;
    let candidateCount = 0;

    const ensureActive = () => {
      if (signal && signal.aborted) {
        const error = new Error('Resolution was cancelled');
        error.code = 'REQUEST_ABORTED';
        throw error;
      }
      if (Date.now() >= deadline) {
        const error = new Error('The ' + sourceName + ' resolution time limit was reached');
        error.code = 'REQUEST_TIMEOUT';
        throw error;
      }
    };
    const safeUrl = raw => {
      try {
        const parsed = new URL(raw);
        return parsed.origin + parsed.pathname;
      } catch (_) { return ''; }
    };
    const addTrace = item => {
      if (trace.length < 60) trace.push(item);
    };
    const toResult = (probe, candidate, stage) => {
      const resolved = new URL(probe.resolvedUrl);
      const option = candidate
        ? (sourceName === 'DriveNext' ? 'drivenext-' : viaPrefix + '-') + candidate.option
        : (sourceName === 'DriveNext' ? 'drivenext-' : viaPrefix + '-') + stage;
      return {
        resolvedUrl: resolved.href,
        host: probe.host || resolved.hostname,
        option,
        optionLabel: candidate ? candidate.label : sourceName + ' published redirect',
        via: candidate ? viaPrefix + '-' + candidate.option : viaPrefix + '-' + stage,
        redirects: Number(probe.redirects) || 0,
        verified: true,
        filename: String(probe.filename || '').trim(),
        contentLength: Number(probe.contentLength) || 0,
        contentType: String(probe.contentType || ''),
        speedMbps: Number(probe.speedMbps) || 0,
        optionPriority: Number(candidate && candidate.priority) || 0,
        probeDurationMs: Number(probe.probeDurationMs) || 0,
        sourceProvider: sourceName.toLowerCase(),
        providerChain: sourceName === 'ItsFriday' ? ['itsfriday', 'drivenext'] : ['drivenext'],
        pagesVisited: visited.size,
        candidatesChecked: candidateCount,
        resolutionTrace: trace.slice(0, 60),
      };
    };
    const probeCandidate = async (href, candidate, stage) => {
      ensureActive();
      const started = Date.now();
      try {
        const probe = await probeDownload(href, { signal, deadline, maxRedirects: 5 });
        ensureActive();
        if (probe && probe.ok && probe.resolvedUrl
          && !/text\/html|application\/xhtml\+xml/i.test(String(probe.contentType || ''))) {
          const result = toResult({
            ...probe,
            probeDurationMs: Math.max(0, Date.now() - started),
          }, candidate, stage);
          successful.push(result);
          addTrace({
            type: 'verified-file',
            from: safeUrl(href),
            to: safeUrl(result.resolvedUrl),
            label: candidate && candidate.label || '',
            host: result.host,
            speedMbps: result.speedMbps,
          });
          return true;
        }
        addTrace({
          type: 'candidate-not-final',
          url: safeUrl(href),
          label: candidate && candidate.label || '',
          reason: String(probe && (probe.reason || probe.statusCode) || 'not-a-verified-file').slice(0, 100),
        });
      } catch (error) {
        if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
        addTrace({
          type: 'candidate-error',
          url: safeUrl(href),
          label: candidate && candidate.label || '',
          reason: String(error && (error.code || error.message) || 'probe-failed').slice(0, 100),
        });
      }
      return false;
    };

    while (queue.length && visited.size < maxPages && candidateCount < maxCandidates) {
      ensureActive();
      const current = queue.shift();
      if (!current || !current.href || visited.has(current.href) || current.depth > maxDepth) continue;
      visited.add(current.href);

      let page;
      try {
        page = await requestPage(current.href, {
          timeoutMs: Math.min(18_000, Math.max(1, deadline - Date.now())),
          deadline,
          maxBytes: 1_500_000,
          signal,
          headers: current.referer ? { referer: current.referer } : {},
        });
      } catch (error) {
        if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
        addTrace({
          type: 'page-error',
          url: safeUrl(current.href),
          depth: current.depth,
          reason: String(error && (error.code || error.message) || 'fetch-failed').slice(0, 100),
        });
        continue;
      }

      ensureActive();
      const status = Number(page && page.statusCode) || 0;
      const headers = page && page.headers || {};
      const location = headers.location || headers.Location || '';
      if ([301, 302, 303, 307, 308].includes(status)) {
        const next = normalizePublishedUrl(location, current.href);
        if (!next) {
          addTrace({ type: 'invalid-redirect', url: safeUrl(current.href), status });
          continue;
        }
        addTrace({ type: 'redirect', from: safeUrl(current.href), to: safeUrl(next), status, depth: current.depth });
        await probeCandidate(next, null, 'redirect');
        if (!visited.has(next) && current.depth < maxDepth) {
          queue.unshift({ href: next, depth: current.depth + 1, referer: current.href });
        }
        continue;
      }

      if (status < 200 || status >= 300) {
        addTrace({ type: 'page-status', url: safeUrl(current.href), status, depth: current.depth });
        continue;
      }

      const contentType = String(headers['content-type'] || headers['Content-Type'] || '').toLowerCase();
      const body = String(page && page.body || '');
      const looksHtml = /text\/html|application\/xhtml\+xml/i.test(contentType)
        || (!contentType && /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(body));
      if (!looksHtml) {
        await probeCandidate(current.href, null, 'direct');
        continue;
      }

      addTrace({ type: 'html-page', url: safeUrl(current.href), depth: current.depth, bytes: body.length });
      if (hasGatedDriveNextAction(body)) {
        interactionRequired = true;
        addTrace({
          type: 'provider-interaction-required',
          url: safeUrl(current.href),
          provider: sourceName === 'ItsFriday' ? 'DriveNext' : sourceName,
        });
        continue;
      }

      const candidates = extractDriveNextCandidates(body, current.href);
      addTrace({
        type: 'links-extracted',
        url: safeUrl(current.href),
        depth: current.depth,
        count: candidates.length,
        labels: candidates.slice(0, 12).map(candidate => candidate.label),
      });

      for (const candidate of candidates) {
        ensureActive();
        if (candidateCount >= maxCandidates) break;
        if (attempted.has(candidate.href)) continue;
        attempted.add(candidate.href);
        candidateCount += 1;
        const verified = await probeCandidate(candidate.href, candidate, 'candidate');
        if (!verified && current.depth < maxDepth && !visited.has(candidate.href)) {
          queue.push({
            href: candidate.href,
            depth: current.depth + 1,
            referer: current.href,
          });
        }
      }
    }

    ensureActive();
    if (successful.length) {
      successful.sort((a, b) =>
        (Number(b.speedMbps) || 0) - (Number(a.speedMbps) || 0)
        || (Number(a.optionPriority) || 0) - (Number(b.optionPriority) || 0)
        || (Number(a.probeDurationMs) || 0) - (Number(b.probeDurationMs) || 0)
      );
      const { optionPriority, probeDurationMs, ...winner } = successful[0];
      return winner;
    }

    if (interactionRequired) {
      const message = sourceName === 'ItsFriday'
        ? 'ItsFriday redirects to a DriveNext page that requires its normal Generate Link / AdsGate interaction. Complete that provider step in the browser, then retry the generated link.'
        : 'DriveNext requires its normal Generate Link / AdsGate interaction. Complete that provider step in the browser, then retry the generated link.';
      const error = new Error(message);
      error.code = 'PROVIDER_INTERACTION_REQUIRED';
      error.resolutionTrace = trace.slice(0, 60);
      error.pagesVisited = visited.size;
      error.candidatesChecked = candidateCount;
      throw error;
    }

    const error = new Error(candidateCount
      ? sourceName + ' pages and discovered server links were scraped, but no verified direct file response was found'
      : 'No ungated download/server links were published on the accessible ' + sourceName + ' pages');
    error.code = 'NO_WORKING_DOWNLOAD_LINK';
    error.resolutionTrace = trace.slice(0, 60);
    error.pagesVisited = visited.size;
    error.candidatesChecked = candidateCount;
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
