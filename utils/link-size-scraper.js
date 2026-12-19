'use strict';

const axios = require('axios');
const dns = require('node:dns').promises;
const net = require('node:net');
const https = require('node:https');

const PROVIDER_ROOTS = [
  'gdflix.vip', 'gdflix.io', 'gdflix.dev', 'gdflix.to', 'gdflix.one',
  'gdflix.link', 'gdflix.net', 'gdflix.dad', 'gdflix.cfd', 'gdflix.life',
  'gdflix.rest', 'gdflix.me', 'gdflix.xyz', 'gdlink.dev',
  'hubcloud.foo', 'hubcloud.one', 'hubcloud.art', 'hubcloud.cx', 'hubcloud.lol', 'hubcloud.bz', 'hubcloud.club', 'hubcloud.in', 'hubcloud.to', 'hubcloud.work', 'hubcloud.zone', 'hubcloud.dev', 'hubcloud.me', 'hubcloud.best', 'hubcloud.ist', 'hubcloud.mov',
  'drivehub.dev', 'drivehub.to', 'drivehub.in', 'drivehub.online',
  'filepress.store', 'filepress.wiki', 'filepress.in', 'filepress.me', 'filepress.xyz', 'fpgo.xyz',
  'dtflix.ink', 'dotflix.wtf', 'tmbcloud.dev', 'tmbcloud.online', 'tmbcloud.lol', 'tmbcloud.cloud',
  'gdtot.dad', 'gdtot.one', 'gdtot.sbs', 'extralink.cfd', 'neolinks.sbs', 'gtlinks.me', 'filebee.xyz',
  'streamtape.com', 'streamtape.co', 'mixdrop.co', 'mixdrop.to', 'mixdrop.ag',
  'dood.la', 'dood.so', 'dood.pm', 'dood.to', 'dood.watch', 'dood.re',
  'buzzheavier.com', 'pixeldrain.com', '1fichier.com', 'files.catbox.moe', 'gofile.io'
];

function isAllowedSizeScrapeHost(value) {
  const host = String(value || '').trim().toLowerCase().replace(/\.$/, '');
  return !!host && PROVIDER_ROOTS.some(root => host === root || host.endsWith('.' + root));
}

function isPublicIp(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const p = address.split('.').map(Number);
    const a = p[0], b = p[1], c = p[2];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
    if (a === 169 && b === 254) return false; // link-local
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (family === 6) {
    const value = address.toLowerCase().split('%')[0];
    if (value.startsWith('::ffff:')) return isPublicIp(value.slice(7));
    // Only global-unicast space is considered. Exclude documentation,
    // transition and special-purpose allocations from the global range.
    const firstTwo = value.split(':').slice(0, 2);
    const first = parseInt(firstTwo[0] || '0', 16);
    const second = parseInt(firstTwo[1] || '0', 16);
    if (first < 0x2000 || first > 0x3fff) return false;
    if (first === 0x2001 && (second === 0x0000 || second === 0x0db8 || second <= 0x001f)) return false;
    if (first === 0x2002 || first === 0x3fff) return false;
    return true;
  }
  return false;
}
function normalizeSizeToken(value) {
  let token = String(value || '').trim();
  // Treat a single decimal comma as a decimal separator; other commas are
  // thousands separators (e.g. 1,024 MB).
  if (/^\d+,\d{1,2}\s*(?:TB|GB|MB|KB)$/i.test(token)) token = token.replace(',', '.');
  else token = token.replace(/,/g, '');
  const match = token.match(/^(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB)$/i);
  if (!match) return '';
  const amount = Number(match[1]);
  const unit = match[2].toUpperCase();
  if (!Number.isFinite(amount) || amount <= 0) return '';
  if (unit === 'TB') return String(Number((amount * 1024).toFixed(2))) + 'GB';
  if (unit === 'KB') return String(Number((amount / 1024).toFixed(2))) + 'MB';
  return String(amount) + unit;
}

function extractFileSize(pageContent) {
  const raw = String(pageContent || '').slice(0, 2 * 1024 * 1024);
  const visible = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ');
  const source = raw + ' ' + visible;
  const patterns = [
    /(?:file|download|total)\s*size(?:\s*is)?\s*[:=\-]?\s*([\d,.]+\s*(?:TB|GB|MB|KB))/i,
    /\bsize\s*(?:is|[:=\-])\s*([\d,.]+\s*(?:TB|GB|MB|KB))/i,
    /(?:data-(?:file-)?size|filesize)\s*[:=]\s*[\"']?([\d,.]+\s*(?:TB|GB|MB|KB))/i
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match) {
      const normalized = normalizeSizeToken(match[1]);
      if (normalized) return normalized;
    }
  }
  return '';
}

function formatContentLength(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const megabytes = bytes / (1024 * 1024);
  if (megabytes >= 1024 * 1024) return String(Number((megabytes / (1024 * 1024)).toFixed(2))) + 'TB';
  if (megabytes >= 1024) return String(Number((megabytes / 1024).toFixed(2))) + 'GB';
  return String(Number(megabytes.toFixed(2))) + 'MB';
}

function parseTargetUrl(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443') return null;
    if (parsed.pathname === '/' && !parsed.search && !parsed.hash) return null;
    if (!isAllowedSizeScrapeHost(parsed.hostname)) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

async function requestPage(value, method, redirectDepth) {
  const parsed = parseTargetUrl(value);
  if (!parsed || redirectDepth > 2) return null;

  const addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  if (!Array.isArray(addresses) || !addresses.length || addresses.some(item => !isPublicIp(item.address))) return null;

  const lookup = (hostname, options, callback) => {
    if (String(hostname || '').toLowerCase() !== parsed.hostname.toLowerCase()) {
      callback(new Error('Unexpected hostname during metadata lookup'));
      return;
    }
    if (options && options.all) {
      callback(null, addresses);
      return;
    }
    callback(null, addresses[0].address, addresses[0].family);
  };
  const agent = new https.Agent({ keepAlive: false, lookup });
  let response;
  try {
    response = await axios.request({
      url: parsed.toString(),
      method,
      timeout: 2600,
      maxRedirects: 0,
      maxContentLength: 2 * 1024 * 1024,
      responseType: 'text',
      transformResponse: [data => data],
      httpsAgent: agent,
      headers: {
        'User-Agent': 'Xloop-Metadata-Preview/1.0',
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.8,*/*;q=0.2'
      },
      validateStatus: () => true
    });
  } finally {
    agent.destroy();
  }

  if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location && redirectDepth < 2) {
    let next;
    try { next = new URL(response.headers.location, parsed.toString()); } catch (_) { return null; }
    if (!parseTargetUrl(next.toString())) return null;
    return requestPage(next.toString(), method, redirectDepth + 1);
  }
  return response;
}

async function readFileSizeFromLink(url) {
  try {
    const head = await requestPage(url, 'HEAD', 0);
    if (head) {
      const headType = String(head.headers['content-type'] || '').toLowerCase();
      const headLength = head.headers['content-length'];
      if (head.status >= 200 && head.status < 300 && headLength &&
          !/(?:text\/html|application\/json|javascript)/i.test(headType)) {
        return formatContentLength(headLength);
      }
      if (head.status >= 400 && ![403, 405, 501].includes(head.status)) return '';
    }

    // Some file providers do not support HEAD or close the connection early.
    // Fall back to a bounded GET rather than dropping the valid download URL.
    const page = await requestPage(url, 'GET', 0);
    if (!page || page.status < 200 || page.status >= 300) return '';
    const contentType = String(page.headers['content-type'] || '').toLowerCase();
    const contentLength = page.headers['content-length'];
    if (contentLength && !/(?:text\/html|application\/json|javascript)/i.test(contentType)) {
      return formatContentLength(contentLength);
    }
    return extractFileSize(page.data);
  } catch (_) {
    return '';
  }
}

async function resolveMissingSizes(values, options) {
  const settings = options || {};
  const limit = Math.max(0, Math.min(20, Number(settings.limit) || 20));
  const concurrency = Math.max(1, Math.min(5, Number(settings.concurrency) || 5));
  const unique = new Set();
  const eligibleUrls = [];

  for (const item of (Array.isArray(values) ? values : [])) {
    const raw = typeof item === 'string' ? item : item && item.url;
    const parsed = parseTargetUrl(raw);
    if (!parsed) continue;
    const normalized = parsed.toString();
    if (unique.has(normalized)) continue;
    unique.add(normalized);
    eligibleUrls.push(normalized);
  }

  const targets = eligibleUrls.slice(0, limit);
  const results = new Array(targets.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const index = cursor++;
      const url = targets[index];
      const size = await readFileSizeFromLink(url);
      results[index] = { url, size };
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));

  return {
    results,
    eligible: eligibleUrls.length,
    checked: results.length,
    remaining: Math.max(0, eligibleUrls.length - results.length)
  };
}

module.exports = {
  isAllowedSizeScrapeHost,
  isPublicIp,
  normalizeSizeToken,
  extractFileSize,
  formatContentLength,
  parseTargetUrl,
  requestPage,
  readFileSizeFromLink,
  resolveMissingSizes
};
