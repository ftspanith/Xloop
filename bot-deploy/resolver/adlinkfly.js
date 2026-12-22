'use strict';

const cheerio = require('cheerio');
const {
  requestHtmlPage,
  verifyGeneratedDownloadUrl,
} = require('./core/utils/download-link-resolver');

const MAX_WAIT_MS = 15_000;
const MAX_FORM_BYTES = 32 * 1024;

function asHttpUrl(raw, base) {
  try {
    const url = base ? new URL(String(raw || ''), base) : new URL(String(raw || ''));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (url.port && url.port !== '80' && url.port !== '443') return null;
    return url;
  } catch {
    return null;
  }
}

function getCookieHeader(headers = {}) {
  const raw = headers['set-cookie'] || headers['Set-Cookie'] || [];
  const values = Array.isArray(raw) ? raw : [raw];
  return values
    .map(value => String(value || '').split(';', 1)[0].trim())
    .filter(Boolean)
    .join('; ');
}

function detectInteractiveChallenge(html) {
  const source = String(html || '');
  const lower = source.toLowerCase();
  const fields = [
    ['turnstile', /cf-turnstile|cf-turnstile-response|challenges\.cloudflare\.com\/turnstile|turnstile/i],
    ['hcaptcha', /h-captcha|hcaptcha\.com|h-captcha-response/i],
    ['recaptcha', /g-recaptcha|recaptcha\/api|g-recaptcha-response/i],
  ];
  for (const [kind, pattern] of fields) {
    if (!pattern.test(source)) continue;
    const $ = cheerio.load(source);
    const tokenName = kind === 'turnstile' ? 'cf-turnstile-response'
      : kind === 'hcaptcha' ? 'h-captcha-response' : 'g-recaptcha-response';
    const token = $(
      'input[name="' + tokenName + '"], textarea[name="' + tokenName + '"]'
    ).toArray().some(node => String($(node).val() || $(node).attr('value') || '').trim());
    if (!token) return kind;
  }
  if (/just a moment\.\.\.|verify you are human|checking your browser before accessing/i.test(source)
      && (/cloudflare|cf-chl|cdn-cgi\/challenge/i.test(lower))) {
    return 'provider browser verification';
  }
  return '';
}

function extractCountdownMs(html, $) {
  const source = String(html || '');
  const scriptMatch = source.match(/(?:var|let|const)\s+(?:time|timer|countdown|counter)\s*=\s*['"]?(\d{1,3})/i);
  const nodeText = $('[id*="countdown" i], [class*="countdown" i], [id*="timer" i], [class*="timer" i]')
    .first().text();
  const nodeMatch = nodeText.match(/\b(\d{1,3})\b/);
  const seconds = Number(scriptMatch?.[1] || nodeMatch?.[1] || 0);
  return Math.max(0, Math.min(MAX_WAIT_MS, seconds * 1000));
}

function extractAdlinkflyForm(html, pageUrl) {
  const page = asHttpUrl(pageUrl);
  if (!page) return null;
  const source = String(html || '').slice(0, 1_500_000);
  const $ = cheerio.load(source);
  const forms = $('form').toArray();

  for (const element of forms) {
    const form = $(element);
    const id = String(form.attr('id') || '').toLowerCase();
    const rawAction = String(form.attr('action') || '').trim();
    const method = String(form.attr('method') || 'GET').toUpperCase();
    const action = asHttpUrl(rawAction || '/links/go', page.href);
    if (!action || action.hostname.toLowerCase() !== page.hostname.toLowerCase()
        || action.protocol !== page.protocol || action.port !== page.port) continue;
    if (method !== 'POST') continue;

    const values = {};
    form.find('input[type="hidden"][name]').each((_, input) => {
      const node = $(input);
      const name = String(node.attr('name') || '').trim();
      if (!name || name.length > 128) return;
      const value = String(node.attr('value') || '');
      if (value.length <= 8192) values[name] = value;
    });
    const keys = Object.keys(values).map(name => name.toLowerCase());
    const actionPath = action.pathname.toLowerCase();
    const hasGoSignal = id.includes('go-link') || id.includes('golink')
      || actionPath.endsWith('/links/go') || actionPath.endsWith('/go')
      || (keys.includes('_token') && (keys.includes('link') || keys.includes('url')));
    if (!hasGoSignal || !keys.length) continue;
    const encoded = new URLSearchParams(values).toString();
    if (Buffer.byteLength(encoded, 'utf8') > MAX_FORM_BYTES) continue;
    return {
      actionUrl: action.href,
      method,
      values,
      countdownMs: extractCountdownMs(source, $),
      formId: id.slice(0, 80),
    };
  }
  return null;
}

function extractResponseCandidates(response) {
  const candidates = [];
  const add = value => {
    const raw = String(value || '').trim();
    if (/^https?:\/\//i.test(raw) && !candidates.includes(raw)) candidates.push(raw);
  };
  const headers = response?.headers || {};
  add(headers.location || headers.Location);
  let payload;
  try {
    payload = JSON.parse(String(response?.body || ''));
  } catch {
    payload = null;
  }
  const visit = (value, depth = 0) => {
    if (depth > 5 || value == null) return;
    if (typeof value === 'string') return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 20)) visit(item, depth + 1);
      return;
    }
    if (typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'string' && /^(?:url|destination|dest|link|target|redirect|download_url|downloadurl|direct_url|directurl|visit_url|quick_url)$/i.test(key)) add(child);
      else if (child && typeof child === 'object') visit(child, depth + 1);
    }
  };
  visit(payload);
  return candidates;
}

function waitFor(ms, signal) {
  if (!ms) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error('Resolution was cancelled.');
      error.code = 'REQUEST_ABORTED';
      reject(error);
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      const error = new Error('Resolution was cancelled.');
      error.code = 'REQUEST_ABORTED';
      reject(error);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function resolveAdlinkflyForm(sourceUrl, pageResponse, options = {}) {
  const pageUrl = asHttpUrl(sourceUrl);
  if (!pageUrl || !pageResponse) return null;

  const html = String(pageResponse.body || '');
  const challenge = detectInteractiveChallenge(html);
  if (challenge) {
    const error = new Error('The provider requires its normal ' + challenge + ' step to be completed.');
    error.code = 'PROVIDER_INTERACTION_REQUIRED';
    error.challenge = challenge;
    throw error;
  }
  if (Number(pageResponse.statusCode) < 200 || Number(pageResponse.statusCode) >= 300) return null;

  const form = extractAdlinkflyForm(html, pageUrl.href);
  if (!form) return null;

  const waitMs = Number.isFinite(Number(options.waitMs))
    ? Math.max(0, Math.min(MAX_WAIT_MS, Number(options.waitMs)))
    : form.countdownMs;
  await waitFor(waitMs, options.signal);

  const requestPage = options.requestPage || requestHtmlPage;
  const cookie = getCookieHeader(pageResponse.headers);
  const origin = pageUrl.origin;
  const headers = {
    accept: 'application/json, text/plain, */*',
    'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'x-requested-with': 'XMLHttpRequest',
    origin,
    referer: pageUrl.href,
    ...(cookie ? { cookie } : {}),
  };
  const encoded = new URLSearchParams(form.values).toString();
  const response = await requestPage(form.actionUrl, {
    method: 'POST',
    body: encoded,
    headers,
    timeoutMs: Math.min(15000, Number(options.timeoutMs) || 12000),
    maxBytes: 256 * 1024,
    signal: options.signal,
  });

  const candidates = extractResponseCandidates(response);
  const verify = options.verifyDownload || verifyGeneratedDownloadUrl;
  for (const candidate of candidates.slice(0, 5)) {
    const target = asHttpUrl(candidate);
    if (!target || target.hostname.toLowerCase() === pageUrl.hostname.toLowerCase()) continue;
    try {
      const result = await verify(target.href, {
        signal: options.signal,
        timeoutMs: Math.min(18000, Number(options.timeoutMs) || 12000),
        maxRedirects: 5,
      });
      if (result?.verified === true && result.resolvedUrl) return result;
    } catch (error) {
      if (error?.code === 'REQUEST_ABORTED') throw error;
    }
  }
  return null;
}

module.exports = {
  MAX_WAIT_MS,
  detectInteractiveChallenge,
  extractAdlinkflyForm,
  extractResponseCandidates,
  resolveAdlinkflyForm,
};
