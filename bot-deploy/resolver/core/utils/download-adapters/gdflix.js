'use strict';

const cheerio = require('cheerio');

const MAX_FIRST_PARTY_SCRIPTS = 5;
const MAX_SCRIPT_BYTES = 250_000;
const MAX_SCRIPT_CANDIDATES = 32;
const AD_HOST_RE = /(?:doubleclick|googlesyndication|googleadservices|adservice|adsterra|exoclick|clickadu|popads|popunder|trafficjunky|propellerads)/i;
const AD_PATH_RE = /(?:^|[\/_.-])(?:ads?|advert|analytics|gtag|tagmanager|pixel|tracker|telemetry)(?:[\/_.-]|$)/i;

function compact(value, max = 140) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function formatIdentifier(value) {
  return compact(String(value || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._-]+/g, ' '), 100);
}

function normalizePublishedUrl(rawValue, baseUrl) {
  const raw = String(rawValue || '').trim()
    .replace(/\\\//g, '/')
    .replace(/&amp;/gi, '&');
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

function isAdAssetUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return AD_HOST_RE.test(parsed.hostname) || AD_PATH_RE.test(parsed.pathname);
  } catch (_) {
    return true;
  }
}

function classifyGdflixScriptOption(label, hostname = '') {
  const value = String(label || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const host = String(hostname || '').toLowerCase();
  if (/\bcloud\s+download\s+r2\b|\bcloud\s+r2\b/.test(value)) return 'cloud-r2';
  if (/\bfsl\s+v?2\s+r2\b|\bfsl\s+r2\b/.test(value)) return 'fsl-v2-r2';
  if (/\bdirect\s+server\s+mgt\b/.test(value)) return 'direct-server-mgt';
  if (/\b(?:cf\s*worker|cloudflare\s*worker|worker(?:\s*link)?(?:\s*\d+)?)\b/.test(value)
      || /(?:^|\.)workers\.dev$/.test(host)) return 'worker';
  if (/\bindex\b|\bfile\s+list\b/.test(value)) return 'index';
  if (/\binstant(?:\s*dl|\s*download)?\b/.test(value)) return 'instant';
  if (/\bfast(?:\s*dl|\s*download)?\b/.test(value)) return 'fast';
  if (/\bcloud(?:\s*download|\s*resume)?\b/.test(value)) return 'cloud';
  if (/\b(?:fsl|server|mirror|direct|download)\b/.test(value)) return 'server';
  return '';
}

function isLikelyDownloadTarget(parsed, label) {
  if (classifyGdflixScriptOption(label, parsed.hostname)) return true;
  if (/\.(?:mkv|mp4|m4v|avi|mov|webm|mpg|mpeg|ts|m2ts|mp3|flac|m4a|aac|zip|7z|rar|iso)(?:$|[?#])/i.test(parsed.href)) return true;
  return /\/(?:dl|download|file|files|cloud|direct|server|fsl|r2|wfile|zfile|mfile)(?:\/|$)/i.test(parsed.pathname)
    || /(?:download|direct|file|storage|instant|resume|hubcdn|fastdl)/i.test(parsed.hostname);
}

/**
 * Return only same-origin, non-ad script assets. We do not fetch analytics,
 * advertising, tag-manager, tracking or third-party scripts.
 */
function extractGdflixPageScriptUrls(html, pageUrl) {
  const source = String(html || '').slice(0, 1_500_000);
  const $ = cheerio.load(source);
  let page;
  try { page = new URL(pageUrl); } catch (_) { return []; }

  const urls = [];
  const seen = new Set();
  $('script[src]').each((_, element) => {
    const href = normalizePublishedUrl($(element).attr('src'), pageUrl);
    if (!href || seen.has(href) || isAdAssetUrl(href)) return;
    try {
      const target = new URL(href);
      if (target.origin !== page.origin) return;
      if (!/\.(?:js|mjs)(?:$|[?])/i.test(target.pathname)) return;
      seen.add(href);
      urls.push(href);
    } catch (_) { /* Ignore malformed script references. */ }
  });
  return urls.slice(0, MAX_FIRST_PARTY_SCRIPTS);
}

/**
 * Parse statically published download URLs from a provider-owned script.
 * Function bodies are never executed and provider forms/actions are not replayed.
 */
function extractGdflixScriptCandidates(script, pageUrl) {
  const source = String(script || '').slice(0, MAX_SCRIPT_BYTES);
  const candidates = [];
  const seen = new Set();

  const add = (rawValue, rawLabel) => {
    const href = normalizePublishedUrl(rawValue, pageUrl);
    if (!href || seen.has(href) || isAdAssetUrl(href)) return;
    let target;
    try { target = new URL(href); } catch (_) { return; }

    const label = formatIdentifier(rawLabel) || target.hostname;
    const optionType = classifyGdflixScriptOption(label, target.hostname);
    if (!optionType && !isLikelyDownloadTarget(target, label)) return;

    seen.add(href);
    candidates.push({
      href,
      optionType: optionType || 'server',
      label: label.slice(0, 120),
      source: 'gdflix-first-party-script',
    });
  };

  const patterns = [
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(['"])([^'"\r\n]{1,4096})\2/gi,
    /(?:^|[,{;\s])['"]?([A-Za-z_$][\w$-]*)['"]?\s*:\s*(['"])([^'"\r\n]{1,4096})\2/g,
    /\b(downloadUrl|download_url|directUrl|direct_url|fileUrl|file_url|generatedUrl|generated_url|finalUrl|final_url|targetUrl|target_url|cloudDownloadR2|fslV2R2|directServerMgt)\s*=\s*(['"])([^'"\r\n]{1,4096})\2/gi,
  ];

  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source)) && candidates.length < MAX_SCRIPT_CANDIDATES) {
      add(match[3], match[1]);
    }
  }

  const navigationPatterns = [
    { pattern: /\b(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*(['"])([^'"]{1,4096})\1/gi, label: 'published navigation' },
    { pattern: /\b(?:window\.)?open\s*\(\s*(['"])([^'"]{1,4096})\1/gi, label: 'published window open' },
  ];
  for (const item of navigationPatterns) {
    let match;
    while ((match = item.pattern.exec(source)) && candidates.length < MAX_SCRIPT_CANDIDATES) {
      add(match[2], item.label);
    }
  }

  return candidates.slice(0, MAX_SCRIPT_CANDIDATES);
}

function extractGdflixInlineScriptCandidates(html, pageUrl) {
  const $ = cheerio.load(String(html || '').slice(0, 1_500_000));
  const candidates = [];
  $('script:not([src])').each((_, element) => {
    const type = String($(element).attr('type') || '').toLowerCase();
    if (type && !/(?:javascript|ecmascript|module|text\/plain)/i.test(type)) return;
    candidates.push(...extractGdflixScriptCandidates($(element).html() || '', pageUrl));
  });
  return dedupeGdflixScriptCandidates(candidates);
}

/**
 * Safe structural hints for independently named GDFlix controls. Values,
 * cookies, signed query strings and action tokens are deliberately omitted.
 */
function extractGdflixControlHints(html, pageUrl) {
  const $ = cheerio.load(String(html || '').slice(0, 1_500_000));
  const controls = [];
  const selector = 'a, button, input[type="submit"], input[type="button"], [role="button"]';

  $(selector).each((_, element) => {
    const node = $(element);
    const label = compact([
      node.text(), node.attr('aria-label'), node.attr('title'),
      node.attr('name'), node.attr('id'), node.attr('data-action'),
      node.attr('data-server'), node.attr('data-type'), node.attr('class'),
    ].filter(Boolean).join(' '), 180);
    const optionType = classifyGdflixScriptOption(label);
    if (!optionType) return;

    const onclick = String(node.attr('onclick') || '');
    const handlers = [];
    const handlerPattern = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(/g;
    let match;
    while ((match = handlerPattern.exec(onclick))) {
      if (!['if', 'for', 'while', 'switch', 'function'].includes(match[1]) && !handlers.includes(match[1])) {
        handlers.push(match[1]);
      }
    }

    const form = node.closest('form');
    let formActionPath = '';
    try {
      const target = new URL(form.attr('action') || '', pageUrl);
      if (['http:', 'https:'].includes(target.protocol) && target.origin === new URL(pageUrl).origin) {
        formActionPath = target.origin + target.pathname;
      }
    } catch (_) { /* No safe form action to report. */ }

    controls.push({
      optionType,
      label,
      tag: String(element.tagName || '').toLowerCase(),
      handlers: handlers.slice(0, 6),
      hasHref: Boolean(node.attr('href')),
      formMethod: form.length ? String(form.attr('method') || 'GET').toUpperCase() : '',
      formActionPath,
    });
  });
  return controls.slice(0, 12);
}

function dedupeGdflixScriptCandidates(items) {
  const byHref = new Map();
  for (const item of items || []) {
    if (!item || !item.href || byHref.has(item.href)) continue;
    byHref.set(item.href, item);
  }
  return [...byHref.values()].slice(0, MAX_SCRIPT_CANDIDATES);
}

module.exports = {
  MAX_FIRST_PARTY_SCRIPTS,
  MAX_SCRIPT_BYTES,
  normalizePublishedUrl,
  classifyGdflixScriptOption,
  extractGdflixPageScriptUrls,
  extractGdflixScriptCandidates,
  extractGdflixInlineScriptCandidates,
  extractGdflixControlHints,
  dedupeGdflixScriptCandidates,
};
