'use strict';

const cheerio = require('cheerio');

const DRIVENEXT_ROOT_DOMAINS = Object.freeze(['drivenext.cfd', 'drivenext.store']);
const DRIVE_NEXT_LANDING_HOSTS = Object.freeze(['fastdl-one.pages.dev', 'instavids.pages.dev']);
const DOWNLOAD_WRAPPER_SOURCE_HOSTS = Object.freeze([
  'busycdn.instadl.rest',
  ...DRIVE_NEXT_LANDING_HOSTS,
]);
const MAX_CANDIDATES = 7;
const MAX_FIRST_PARTY_SCRIPTS = 5;

function retryAfterMilliseconds(headers = {}) {
  const raw = String(headers['retry-after'] || headers['Retry-After'] || '').trim();
  if (!raw) return 0;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Math.min(15 * 60_000, Math.round(Number(raw) * 1000)));
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, Math.min(15 * 60_000, at - Date.now())) : 0;
}

function isDriveNextHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return DRIVENEXT_ROOT_DOMAINS.some(domain => host === domain || host.endsWith('.' + domain));
}

function isDriveNextLandingHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return DRIVE_NEXT_LANDING_HOSTS.includes(host);
}

function isDownloadWrapperHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return DOWNLOAD_WRAPPER_SOURCE_HOSTS.includes(host);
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
    'form[action]', 'input[type="hidden"][value]',
    'iframe[src]', 'meta[http-equiv="refresh"]',
  ].join(', ');

  $(selector).each((_, element) => {
    const node = $(element);
    const tagName = String(element.name || '').toLowerCase();
    const onclick = String(node.attr('onclick') || '');

    // Never execute or replay AdsGate/provider click handlers on the server.
    // Still inspect ordinary href/data attributes published on the same control.
    const isAdsGateHandler = /AdsGate\s*\.\s*gateClick\s*\(/i.test(onclick);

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
    const displayOwnLabel = [
      node.text(), node.attr('aria-label'), node.attr('title'),
      node.attr('data-server'), node.attr('data-name'),
    ].map(v => String(v || '').replace(/\s+/g, ' ').trim()).find(Boolean) || '';
    const displayHeading = heading && !/\.(?:mkv|mp4|avi|mov|webm)\b/i.test(heading) ? heading : '';
    const displayLabel = [displayOwnLabel, displayHeading].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

    if (/\b(?:watch\s*online|play\s*online|stream\s*online|tutorial|telegram|join\s*group|subscribe|vpn|privacy|dmca|contact|support|facebook|youtube|instagram|twitter|whatsapp|report\s*abuse|login|sign\s*up|tg\s*cloud)\b/i.test(label)) return;

    const jsTarget = isAdsGateHandler ? null
      : (onclick.match(/(?:window\.)?open\s*\(\s*['"]([^'"]+)['"]/i)
        || onclick.match(/(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*['"]([^'"]+)['"]/i));
    const method = String(node.attr('method') || 'get').toLowerCase();
    const formAction = tagName === 'form' && method === 'get' ? node.attr('action') : null;
    const hiddenValue = tagName === 'input'
      && /(?:url|link|download|file|target|destination)/i.test(String(node.attr('name') || ''))
      ? node.attr('value') : null;
    const refresh = tagName === 'meta'
      ? String(node.attr('content') || '').match(/url\s*=\s*['"]?([^'";]+)['"]?/i)
      : null;
    const rawTarget = [
      node.attr('href'), node.attr('src'), node.attr('data-download-url'),
      node.attr('data-href'), node.attr('data-url'), node.attr('data-link'),
      formAction, hiddenValue, jsTarget && jsTarget[1], refresh && refresh[1],
    ].find(value => value && !/^(?:#|javascript:|data:|mailto:|tel:)/i.test(String(value).trim()));

    const href = normalizePublishedUrl(rawTarget, currentUrl);
    if (!href || href === currentUrl || seen.has(href)) return;
    let target;
    try { target = new URL(href); } catch (_) { return; }

    const pathLooksDownloadable = /\/(?:dl|download|file|files|drive|u|d)(?:\/|$)/i.test(target.pathname)
      || /(?:download|file|storage|instant|resume)/i.test(target.hostname);
    const labelLooksDownloadable = /\b(?:download|generate\s*link|instant\s*dl|instantdl|zip\s*disk|server|mirror|direct|fast|cloud|resume|storage|file\s*host|get\s*link|continue\s*to\s*download)\b/i.test(label);
    if (!pathLooksDownloadable && !labelLooksDownloadable) return;

    seen.add(href);
    const instantDlV3 = /\b(?:instant\s*dl|instantdl|insta\s*dl)\b/i.test(label)
      && /\bv\s*3\b|\bv3\b|\bversion\s*3\b/i.test(label);
    const zipDisk = /\bzip\s*disk\b/i.test(label);
    const option = instantDlV3 ? 'instantdl-v3' : zipDisk ? 'zipdisk' : 'discovered-server';
    const priority = instantDlV3 ? 0 : zipDisk ? 1 : /\b(?:fast|resume|cloud)\b/i.test(label) ? 2 : 4;
    const cleanLabel = (displayLabel || [ownLabel, heading].filter(Boolean).join(' '))
      .replace(/\s+/g, ' ').trim().slice(0, 120) || target.hostname;

    candidates.push({ href, label: cleanLabel, option, host: target.hostname, priority });
  });

  // Exact observed landing pages publish their next hop in a "url" query parameter.
  // Read it as data; never execute the landing-page JavaScript.
  try {
    const current = new URL(currentUrl);
    if (isDriveNextLandingHost(current.hostname)) {
      const href = normalizePublishedUrl(current.searchParams.get('url'), current.href);
      if (href && !seen.has(href)) {
        seen.add(href);
        candidates.push({
          href,
          label: 'Landing-page download destination',
          option: 'discovered-server',
          host: new URL(href).hostname,
          priority: 0,
        });
      }
    }
  } catch (_) { /* Ignore malformed landing-page URLs. */ }

  return candidates.sort((a, b) => a.priority - b.priority).slice(0, 14);
}

function extractDriveNextInlineScriptCandidates(html, pageUrl) {
  const $ = cheerio.load(String(html || '').slice(0, 1_500_000));
  const candidates = [];
  $('script:not([src])').each((_, element) => {
    candidates.push(...extractDriveNextScriptCandidates($(element).html() || '', pageUrl));
  });
  return dedupeDriveNextCandidates(candidates);
}

function extractDriveNextPageScriptUrls(html, pageUrl) {
  const $ = cheerio.load(String(html || '').slice(0, 1_500_000));
  let page;
  try { page = new URL(pageUrl); } catch (_) { return []; }
  const urls = [];
  const seen = new Set();
  $('script[src]').each((_, element) => {
    const href = normalizePublishedUrl($(element).attr('src'), pageUrl);
    if (!href || seen.has(href)) return;
    try {
      const target = new URL(href);
      // Fetch provider-owned scripts only; never request off-origin ad/analytics assets.
      if (target.origin !== page.origin
        || target.pathname === '/resource/ads.js'
        || /(?:^|[\/_-])(?:ads?|advert|analytics|gtag|tagmanager|pixel|tracker)(?:[\/_-]|\.|$)/i.test(target.pathname)) return;
      seen.add(href);
      urls.push(href);
    } catch (_) { /* Ignore malformed script URLs. */ }
  });
  return urls.slice(0, MAX_FIRST_PARTY_SCRIPTS);
}

function extractDriveNextScriptCandidates(script, pageUrl) {
  const source = String(script || '').slice(0, 250_000);
  const candidates = [];
  const seen = new Set();
  const adLike = /(?:doubleclick|googlesyndication|googleadservices|adservice|popunder|popads|adsterra|exoclick|trafficjunky|clickadu|propellerads)/i;

  const add = (raw, label) => {
    if (!raw || String(raw).length > 4096
      || /^(?:ad|ads|advert|banner|popunder|tracking|analytics)/i.test(label)
      || /\b(?:banner|popunder|campaign|tracker|analytics|advertiser|adframe|adclick|pixel)\b/i.test(label)) return;
    const href = normalizePublishedUrl(raw, pageUrl);
    if (!href || seen.has(href)) return;
    try {
      const target = new URL(href);
      if (adLike.test(target.hostname + target.pathname)) return;
      const pathLooksDownloadable = /\/(?:dl|download|file|files|drive|u|d)(?:\/|$)/i.test(target.pathname)
        || /(?:download|file|storage|instant|resume)/i.test(target.hostname);
      const labelLooksDownloadable = /(?:download|direct|file|generated|final|target|zipdisk)/i.test(label);
      if (!pathLooksDownloadable && !labelLooksDownloadable) return;
      seen.add(href);
      candidates.push({
        href,
        label: ('Script-published ' + label).slice(0, 120),
        option: 'discovered-server',
        host: target.hostname,
        priority: /download|direct|file/i.test(label) ? 2 : 4,
      });
    } catch (_) { /* Ignore malformed script targets. */ }
  };

  const patterns = [
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*(?:download|direct|file|generated|final|target|zipdisk|instant)[\w$]*)\s*=\s*(['"])([^'"]{1,4096})\2/gi,
    /\b(downloadUrl|download_url|directUrl|direct_url|fileUrl|file_url|generatedUrl|generated_url|finalUrl|final_url|targetUrl|target_url)\s*[:=]\s*(['"])([^'"]{1,4096})\2/gi,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source))) add(match[3], match[1]);
  }

  const navigationPatterns = [
    { pattern: /\b(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*(['"])([^'"]{1,4096})\1/gi, label: 'navigation' },
    { pattern: /\b(?:window\.)?open\s*\(\s*(['"])([^'"]{1,4096})\1/gi, label: 'window.open navigation' },
  ];
  for (const item of navigationPatterns) {
    let match;
    while ((match = item.pattern.exec(source))) add(match[2], item.label);
  }
  return candidates;
}

function dedupeDriveNextCandidates(items) {
  const byHref = new Map();
  for (const item of items || []) {
    if (!item || !item.href) continue;
    const previous = byHref.get(item.href);
    if (!previous || Number(item.priority) < Number(previous.priority)) byHref.set(item.href, item);
  }
  return [...byHref.values()].sort((a, b) => a.priority - b.priority).slice(0, 14);
}

function extractDriveNextZipDiskCandidates(html, currentUrl) {
  return extractDriveNextCandidates(html, currentUrl)
    .filter(candidate => candidate.option === 'zipdisk');
}
function extractDriveNextAdMarkup(html, currentUrl) {
  const $ = cheerio.load(String(html || '').slice(0, 1_500_000));
  let page;
  try { page = new URL(currentUrl); } catch (_) { return null; }

  let adsAssetUrl = '';
  const scriptHosts = [];
  $('script[src]').each((_, element) => {
    const normalized = normalizePublishedUrl($(element).attr('src'), currentUrl);
    if (!normalized) return;
    try {
      const target = new URL(normalized);
      if (!scriptHosts.includes(target.hostname)) scriptHosts.push(target.hostname);
      if (target.origin === page.origin && target.pathname === '/resource/ads.js') {
        adsAssetUrl = target.origin + target.pathname;
      }
    } catch (_) { /* Ignore malformed script references. */ }
  });

  const adIframes = [];
  $('iframe[src]').each((_, element) => {
    const normalized = normalizePublishedUrl($(element).attr('src'), currentUrl);
    if (!normalized) return;
    try {
      const target = new URL(normalized);
      adIframes.push({
        host: target.hostname,
        path: target.pathname,
        title: String($(element).attr('title') || '').slice(0, 100),
      });
    } catch (_) { /* Ignore malformed iframe references. */ }
  });

  const adContainers = [];
  const seenContainers = new Set();
  $('#adblockNotice, [id^="ad-"], [id^="ads-"], [class~="ad"], [class*="ad-"], [class*="ads"], [data-ad], [data-ads], [data-adslot]').each((_, element) => {
    const node = $(element);
    const id = String(node.attr('id') || '').slice(0, 80);
    const className = String(node.attr('class') || '').slice(0, 120);
    const key = id + '|' + className;
    if (seenContainers.has(key) || adContainers.length >= 20) return;
    seenContainers.add(key);
    adContainers.push({
      tag: String(element.name || '').toLowerCase(),
      id,
      className,
      text: node.text().replace(/\s+/g, ' ').trim().slice(0, 180),
      iframeCount: node.find('iframe').length,
    });
  });

  const gateControls = [];
  $('[onclick]').each((_, element) => {
    const handler = String($(element).attr('onclick') || '');
    if (!/AdsGate\s*\.\s*gateClick\s*\(/i.test(handler)) return;
    gateControls.push({
      tag: String(element.name || '').toLowerCase(),
      id: String($(element).attr('id') || '').slice(0, 80),
      label: $(element).text().replace(/\s+/g, ' ').trim().slice(0, 100),
    });
  });

  const adblockNotice = $('#adblockNotice').text().replace(/\s+/g, ' ').trim().slice(0, 240);
  return {
    adsAssetUrl: adsAssetUrl || '',
    scriptHosts: scriptHosts.slice(0, 12),
    adIframes: adIframes.slice(0, 12),
    adContainers,
    gateControls: gateControls.slice(0, 8),
    adblockNotice,
  };
}

function summarizeDriveNextAdsScript(script, scriptUrl) {
  const source = String(script || '').slice(0, 250_000);
  const mechanisms = [];
  if (/popunder/i.test(source)) mechanisms.push('popunder');
  if (/\bbanner\b/i.test(source)) mechanisms.push('banner');
  if (/\badblock|adsbox\b/i.test(source)) mechanisms.push('adblock-detection');
  if (/AdsGate|gateClick/i.test(source)) mechanisms.push('provider-gate-handler');

  const externalHosts = [];
  const urls = source.match(/https?:\/\/[^'"\s)]+/gi) || [];
  for (const raw of urls) {
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (host && host !== new URL(scriptUrl).hostname && !externalHosts.includes(host)) {
        externalHosts.push(host);
      }
    } catch (_) { /* Ignore non-URL script strings. */ }
    if (externalHosts.length >= 12) break;
  }

  return {
    asset: '/resource/ads.js',
    bytes: Buffer.byteLength(source),
    mechanisms,
    externalAdHosts: externalHosts,
    hasDeferredAdLoader: /loadDeferredPopunders/i.test(source),
    hasBannerInjector: /injectOne/i.test(source),
    hasAdblockProbe: /adsbox|bait/i.test(source),
  };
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
function mirrorFileKind(entry) {
  const mime = String(entry && entry.contentType || '').split(';')[0].trim().toLowerCase();
  const filename = String(entry && (entry.filename || entry.resolvedUrl) || '');
  let pathname = filename;
  try { pathname = new URL(filename).pathname; } catch (_) {}
  pathname = pathname.split(/[?#]/, 1)[0].toLowerCase();
  if (/matroska/.test(mime) || /\\.(?:mkv|mka)$/.test(pathname)) return 'mkv';
  if (mime === 'video/webm' || /\\.webm$/.test(pathname)) return 'webm';
  if (/video\\/(?:mp4|quicktime)/.test(mime) || /\\.(?:mp4|m4v|mov)$/.test(pathname)) return 'mp4';
  if (/mpegurl/.test(mime) || /\\.m3u8$/.test(pathname)) return 'hls';
  if (/dash\\+xml/.test(mime) || /\\.mpd$/.test(pathname)) return 'dash';
  return '';
}

function isCompatibleVerifiedMirror(primary, candidate) {
  if (!primary || !candidate || candidate.verified !== true || primary.verified !== true) return false;
  if (!(primary.rangeSupported === true || Number(primary.statusCode) === 206)
      || !(candidate.rangeSupported === true || Number(candidate.statusCode) === 206)) return false;
  const primarySize = Number(primary.contentLength) || 0;
  const candidateSize = Number(candidate.contentLength) || 0;
  if (!primarySize || primarySize !== candidateSize) return false;
  const primaryKind = mirrorFileKind(primary);
  if (!primaryKind || primaryKind !== mirrorFileKind(candidate)) return false;
  const primaryEtag = String(primary.etag || '').trim();
  const candidateEtag = String(candidate.etag || '').trim();
  if (primaryEtag && candidateEtag) return primaryEtag === candidateEtag;
  const primaryName = String(primary.filename || '').trim().toLowerCase();
  const candidateName = String(candidate.filename || '').trim().toLowerCase();
  if (!primaryName || primaryName !== candidateName) return false;
  const primaryModified = String(primary.lastModified || '').trim();
  const candidateModified = String(candidate.lastModified || '').trim();
  return !(primaryModified && candidateModified && primaryModified !== candidateModified);
}

function collectVerifiedMirrors(items, limit = 2) {
  const ordered = (items || []).map(item => item && item.result ? item.result : item).filter(Boolean);
  const primary = ordered[0];
  if (!primary) return [];
  const seen = new Set([String(primary.resolvedUrl || '')]);
  const mirrors = [];
  for (const entry of ordered.slice(1)) {
    if (!entry.resolvedUrl || seen.has(entry.resolvedUrl) || !isCompatibleVerifiedMirror(primary, entry)) continue;
    seen.add(entry.resolvedUrl);
    mirrors.push({
      option: String(entry.option || ''),
      optionLabel: String(entry.optionLabel || entry.server || 'Verified mirror'),
      server: String(entry.server || entry.optionLabel || ''),
      host: String(entry.host || ''),
      resolvedUrl: String(entry.resolvedUrl),
      verified: entry.verified === true,
      statusCode: Number(entry.statusCode) || 0,
      rangeSupported: entry.rangeSupported === true || Number(entry.statusCode) === 206,
      filename: String(entry.filename || ''),
      contentLength: Number(entry.contentLength) || 0,
      contentType: String(entry.contentType || ''),
      speedMbps: Number(entry.speedMbps) || 0,
      ...(entry.etag ? { etag: String(entry.etag).slice(0, 256) } : {}),
      ...(entry.lastModified ? { lastModified: String(entry.lastModified).slice(0, 128) } : {}),
    });
    if (mirrors.length >= Math.max(0, Math.min(2, Number(limit) || 2))) break;
  }
  return mirrors;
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
    const adInventories = [];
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
    const emitStep = payload => {
      try {
        if (typeof options.onProgress === 'function') options.onProgress(payload);
      } catch (_) {}
    };
    emitStep({
      pct: 30,
      label: 'Opening Page',
      status: `Opening ${initial.hostname} page and looking for download servers...`,
      quoteKey: 'connecting',
    });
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
        statusCode: Number(probe.statusCode) || 0,
        rangeSupported: Number(probe.statusCode) === 206,
        verified: true,
        filename: String(probe.filename || '').trim(),
        contentLength: Number(probe.contentLength) || 0,
        contentType: String(probe.contentType || ''),
        speedMbps: Number(probe.speedMbps) || 0,
        ...(probe.etag ? { etag: String(probe.etag).slice(0, 256) } : {}),
        ...(probe.lastModified ? { lastModified: String(probe.lastModified).slice(0, 128) } : {}),
        optionPriority: Number(candidate && candidate.priority) || 0,
        probeDurationMs: Number(probe.probeDurationMs) || 0,
        sourceProvider: sourceName.toLowerCase(),
        providerChain: sourceName === 'ItsFriday'
          ? ['itsfriday', 'drivenext']
          : sourceName === 'Download wrapper'
            ? ['download-wrapper', 'intermediate']
            : ['drivenext'],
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

      if (status === 429) {
        const error = new Error(sourceName + ' is temporarily rate-limiting requests (HTTP 429).');
        error.code = 'PROVIDER_RATE_LIMITED';
        error.statusCode = 429;
        error.retryAfterMs = retryAfterMilliseconds(headers);
        throw error;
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

      // Scrape public ad markup and the provider's same-origin ad script as text only.
      // Do not execute ad JavaScript, follow advertiser URLs, or synthesize gate clicks.
      const adMarkup = extractDriveNextAdMarkup(body, current.href);
      if (adMarkup) {
        let adScriptSummary = null;
        if (adMarkup.adsAssetUrl) {
          try {
            const assetPage = await requestPage(adMarkup.adsAssetUrl, {
              timeoutMs: Math.min(7_000, Math.max(1, deadline - Date.now())),
              deadline,
              maxBytes: 250_000,
              signal,
              headers: { referer: current.href },
            });
            const assetStatus = Number(assetPage && assetPage.statusCode) || 0;
            const assetHeaders = assetPage && assetPage.headers || {};
            const assetType = String(assetHeaders['content-type'] || assetHeaders['Content-Type'] || '').toLowerCase();
            if (assetStatus >= 200 && assetStatus < 300
              && (!assetType || /javascript|ecmascript|text\/plain/i.test(assetType))) {
              adScriptSummary = summarizeDriveNextAdsScript(assetPage.body, adMarkup.adsAssetUrl);
            }
          } catch (error) {
            if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
            adScriptSummary = {
              asset: '/resource/ads.js',
              fetchError: String(error && (error.code || error.message) || 'asset-fetch-failed').slice(0, 100),
            };
          }
        }

        const inventory = {
          page: safeUrl(current.href),
          adblockNotice: Boolean(adMarkup.adblockNotice),
          adblockNoticeText: adMarkup.adblockNotice,
          adScriptFound: Boolean(adMarkup.adsAssetUrl),
          adScriptSummary,
          externalScriptHosts: adMarkup.scriptHosts,
          adIframeCount: adMarkup.adIframes.length,
          adIframeHosts: [...new Set(adMarkup.adIframes.map(item => item.host))].slice(0, 12),
          adContainers: adMarkup.adContainers,
          gateControls: adMarkup.gateControls,
        };
        if (adInventories.length < 12) adInventories.push(inventory);
        addTrace({
          type: 'provider-ad-inventory',
          page: inventory.page,
          adblockNotice: inventory.adblockNotice,
          adScriptFound: inventory.adScriptFound,
          adMechanisms: adScriptSummary && adScriptSummary.mechanisms || [],
          externalAdHosts: adScriptSummary && adScriptSummary.externalAdHosts || [],
          adIframeCount: inventory.adIframeCount,
          adContainers: adMarkup.adContainers.map(item => ({
            id: item.id,
            className: item.className,
            text: item.text,
          })).slice(0, 8),
        });
      }

      const scriptCandidates = extractDriveNextInlineScriptCandidates(body, current.href);
      const scriptUrls = extractDriveNextPageScriptUrls(body, current.href);
      for (const scriptUrl of scriptUrls) {
        ensureActive();
        try {
          const remainingScriptTime = Math.max(1, deadline - Date.now());
          const scriptPage = await requestPage(scriptUrl, {
            timeoutMs: Math.min(7_000, remainingScriptTime),
            deadline,
            maxBytes: 250_000,
            signal,
            headers: { referer: current.href },
          });
          const scriptStatus = Number(scriptPage && scriptPage.statusCode) || 0;
          const scriptHeaders = scriptPage && scriptPage.headers || {};
          const scriptType = String(scriptHeaders['content-type'] || scriptHeaders['Content-Type'] || '').toLowerCase();
          if (scriptStatus >= 200 && scriptStatus < 300
            && (!scriptType || /javascript|ecmascript|text\/plain/i.test(scriptType))) {
            scriptCandidates.push(...extractDriveNextScriptCandidates(scriptPage.body, current.href));
            addTrace({
              type: 'first-party-script-scraped',
              url: safeUrl(scriptUrl),
              candidates: scriptCandidates.length,
            });
          }
        } catch (error) {
          if (error && ['REQUEST_ABORTED', 'REQUEST_TIMEOUT'].includes(error.code)) throw error;
          addTrace({
            type: 'first-party-script-error',
            url: safeUrl(scriptUrl),
            reason: String(error && (error.code || error.message) || 'script-fetch-failed').slice(0, 100),
          });
        }
      }

      // A gate is diagnostic metadata, not a reason to ignore independent public
      // links already published in markup or first-party scripts. Never execute
      // AdsGate handlers, synthesize clicks, submit provider actions, or visit ads.
      if (hasGatedDriveNextAction(body)) {
        interactionRequired = true;
        addTrace({
          type: 'provider-interaction-required',
          url: safeUrl(current.href),
          provider: sourceName === 'ItsFriday' ? 'DriveNext' : sourceName,
          publishedCandidatesInspected: true,
        });
      }

      const candidates = dedupeDriveNextCandidates([
        ...extractDriveNextCandidates(body, current.href),
        ...scriptCandidates,
      ]);
      if (candidates.length) {
        let curHost = initial.hostname;
        try { curHost = new URL(current.href).hostname; } catch (_) {}
        emitStep({
          pct: 70,
          label: 'Testing Servers',
          status: `Found ${candidates.length} link${candidates.length === 1 ? '' : 's'} on ${curHost} — checking which one works fastest...`,
          quoteKey: 'speed_test',
        });
      }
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
      winner.mirrors = collectVerifiedMirrors(successful);
      return winner;
    }

    if (interactionRequired) {
      const message = sourceName === 'ItsFriday'
        ? 'ItsFriday redirects to a DriveNext page. XLOOP scraped the available HTML, first-party scripts and published links, but no independently accessible final download URL was found without the provider gate.'
        : sourceName === 'Download wrapper'
          ? 'The wrapped download page did not expose a verified file URL after its redirect and public-page stages were scraped.'
          : 'DriveNext exposed a Generate Link / AdsGate control but no independently published final download URL could be verified.';
      const error = new Error(message);
      error.code = 'PROVIDER_INTERACTION_REQUIRED';
      error.resolutionTrace = trace.slice(0, 60);
      error.pagesVisited = visited.size;
      error.candidatesChecked = candidateCount;
      error.adInventory = adInventories.slice(0, 12);
      throw error;
    }

    const error = new Error(candidateCount
      ? sourceName + ' pages and discovered server links were scraped, but no verified direct file response was found'
      : 'No ungated download/server links were published on the accessible ' + sourceName + ' pages');
    error.code = 'NO_WORKING_DOWNLOAD_LINK';
    error.resolutionTrace = trace.slice(0, 60);
    error.pagesVisited = visited.size;
    error.candidatesChecked = candidateCount;
    error.adInventory = adInventories.slice(0, 12);
    throw error;
  };
}
module.exports = {
  DRIVENEXT_ROOT_DOMAINS,
  DRIVE_NEXT_LANDING_HOSTS,
  DOWNLOAD_WRAPPER_SOURCE_HOSTS,
  isDriveNextHost,
  isDriveNextLandingHost,
  isDownloadWrapperHost,
  normalizePublishedUrl,
  extractDriveNextCandidates,
  extractDriveNextInlineScriptCandidates,
  extractDriveNextPageScriptUrls,
  extractDriveNextScriptCandidates,
  extractDriveNextZipDiskCandidates,
  hasGatedDriveNextAction,
  extractDriveNextAdMarkup,
  summarizeDriveNextAdsScript,
  collectVerifiedMirrors,
  createDriveNextAdapter,
};
