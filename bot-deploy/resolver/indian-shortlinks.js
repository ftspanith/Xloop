'use strict';

const cheerio = require('cheerio');
const { existsSync } = require('node:fs');
const { resolveAdlinkflyForm } = require('./adlinkfly');
const {
  isGplinksFlowHost,
  inspectGplinksStepFlow,
  inspectGplinksRuntimeInPage,
  createGplinksStepInteractionError,
} = require('./gplinks');
const {
  requestHtmlPage,
  verifyGeneratedDownloadUrl,
  lookupPublicAddresses,
} = require('./core/utils/download-link-resolver');

const INDIAN_SHORTLINK_HOSTS = Object.freeze([
  'softurl.in', 'gplinks.co', 'gplinks.in', 'gplinks.io', 'gplinks.pro', 'gplinks.com', 'api.gplinks.com',
  'shrinkme.io', 'shrinkme.us', 'shrinkme.site', 'shrinkme.cc', 'shrinkme.vip',
  'shrinkme.dev', 'shrinkme.ink', 'shrinkme.click', 'shrinkforearn.in',
  'droplink.co', 'lksfy.in', 'lksfy.com', 'linkshortify.in', 'linkshortify.com',
  'vplink.in', 'arolinks.com', 'pipefitter.in', 'count.vipurl.in', 'jrlinks.in', 'rocklinks.in', 'go.tnshort.net',
  'indianshortner.com', '4hi.in', 'btcut.io', 'linkslice.io', 'zshort.io',
  'easy4skip.com', 'lkfms.pro', 'shrinkearn.com', 'clk.wiki', 'clk.kim', 'clk.sh',
  'clk.asia', 'dekhe.click', 'freemodsapp.in', 'seturl.in', 'beinglink.in',
  'go.moonlinks.in', 'learnmany.in', 'upshrink.com', 'techarmor.xyz',
  'lnks.primarchweb.in', 'skillheadlines.in', 'golink.bloggerishyt.in',
  'techkhulasha.com', 'itijobalert.in', 'udlinks.com', 'psccapk.in',
  'earnbox.sattakingcharts.in', 'rg.sattakingcharts.in', 'money.hustlershub.in',
  'shramikcard.in', 'pmkisanlists.in', 'techishant.in', 'cinedesi.in', 'thevouz.in',
  'sharclub.in', 'newshuta.in', '5ghindi.in', 'gujaratalert.in', 'mahitimanch.in',
  'gujmitra.in', 'mobilenagari.com', 'defencewallah.in', 'bgmiupdatehub.com',
  'superheromaniac.com', 'jkssbalerts.com', 'taazaloans.com', 'spatsify.com',
  'sikhehindime.com', 'careersides.com', 'sabarpratham.in', 'pubprofit.in',
  'sarkariyojnaa.in', 'reliablesp.in', 'bgmiaimassist.in', 'infytips.in',
  'remixodiadj.in', 'technorozen.com', 'bestadvise4u.com', 'newztalkies.com',
  'aiotechnical.com', 'cryptonewzhub.com', 'techvybes.com', 'wizitales.com',
  '101desires.com', 'gamerxyt.com', 'betsatta.com', 'stockwallah.com',
  'gtxhosty.com', 'anyrojgar.com', 'mphealth.online', 'offerboom.top',
  'kvkparbhani.org', 'mdsuuniversity.in', 'instander.in', 'jameen.in',
  'dhamakamusic.in', 'foreverhealth.in', 'nhmgujarat.in', 'jobkijankari.in',
  'jobwaala.in', 'learnwithsaif.in', 'lyricsx.in', 'smartsetkari.in',
  'theringtonesworld.in', 'recruitmentrasta.in', 'mediniweb.in',
  'pmyojanasarkari.in', 'mghindinews.in', 'gentletrail.in', 'w3hindi.in',
  'ryzenmusic.in', 'hubdrive.me', 'theapknews.shop', 'trendzguruji.shop',
  'speedynews.xyz', 'techkhulasha.com', 'ontechhindi.com', 'thegadgetking.in',
  'bookszone.in', 'tech5s.co', 'ez4mods.com', 'loanoffering.in', 'djmp3world.in',
  'moonplusnews.com', 'bangclinic.life', 'woowebtools.com', 'pallabmobile.in',
  'jobmatric.com', 'carjankaari.com', 'devnote.in', 'formshelp.in', 'rcccn.in',
  'djbassking.live', 'djstar.in', 'dsmusic.app', 'bankshiksha.in',
  'odiadjremix.in', 'techrain.in', 'motahone.in', 'mukhyasamachar.in',
  'allnotes.in', 'earningtime.in', 'mdseotools.com', 'sealanebio.com',
  'bihartown.com', 'tessofficial.com', 'latestjobupdate.com', 'hypicc.com',
  'niveshskill.com', 'carbikeswale.com', 'eduprothink.com', 'glimmerbyte.com',
  'technofreez.com', 'pagalworldlyrics.com', 'poorhindi.com', 'paisasutra.com',
  'dhanyogi.com', 'thedeorianews.com', 'bgmiobb.com', 'srnky.com', 'techmint.in',
  'psa.wf', 'tpi.li', 'oii.la', 'shrs.link',
  'ouo.io', 'ouo.press', 'linkspy.cc', '1shortlink.com', '1short.io',
  'surl.li', 'surl.gd', 'shareus.io', 'the2.link', 'keeplinks.org',
  'rekonise.com', 'triggeredplay.com', 'boost.ink', 'sub2get.com',
  'adfoc.us', 'mboost.me', 'social-unlock.com', 'social-unlock.net',
  'sub2unlock.com', 'sub2unlock.net', 'subfinal.com', 'work.ink',
  'cuty.io', 'cety.io', 'paster.so', 'paster.gg',
  'mega4upload.net', 'uploady.io', 'upfilesgo.com', 'upfiles.com', 'upfiles.app',
  'modsfire.com', 'dailyuploads.net', 'jioupload.link', 'jioupload.com',
  'jioupload.icu', 'totoly.monster', 'cloudfam.io', 'get.cloudfam.io',
  'frdl.io', 'freedl.ink', 'fredl.ru', 'frdl.is', 'rapidgator.net',
]);

const SITE_RULES = Object.freeze([
  {
    id: 'linkshortify',
    hosts: ['lksfy.com', 'lksfy.in', 'linkshortify.com', 'linkshortify.in'],
    selectors: [
      'a.get-link:not(.disabled)', 'a.get-link', '.get-link.btn-primary',
      '#bottomButton', '#topButton', '#btn-main', '.btn-main',
      '[id*="go-link"]', '[id*="getlink"]', '[class*="get-link"]',
      '[class*="btn-get"]', '[class*="proceed"]', '[id*="proceed"]',
      '[class*="continue"]', 'a[href][class*="btn"]',
    ],
    hookTimers: true,
  },
  {
    id: 'gplinks',
    hosts: ['gplinks.co', 'gplinks.in', 'gplinks.io', 'gplinks.pro', 'gplinks.com', 'api.gplinks.com'],
    selectors: [
      'form#go-link button[type="submit"]', 'form#go-link input[type="submit"]',
      'form#go-link button', '#go-link button', '#go-link a[href]', '#btn-main',
      '#btn', '#btn2', '#btn6', '#btn7', '.get-link', '.get_btn',
      '.timerBtn', '.verify', '.VerifyBtn', '#tp-snp2', '#tp-wait1',
      '.step_box button', '.step_box a[href]', '.pro_btn',
      '#vipForm button[type="submit"]', '#vipForm input[type="submit"]', '#vipForm button', '#vipForm a[href]',
      'a.get-link[href]', 'button[type="submit"]',
    ],
    hookTimers: true,
  },
  {
    id: 'droplink',
    hosts: ['droplink.co'],
    selectors: ['a.btn:not(.disabled)', 'a.btn-primary', '#btn-main', 'button[type="submit"]'],
    hookTimers: true,
  },
  {
    id: 'shrinkme',
    hosts: ['shrinkme.io', 'shrinkme.us', 'shrinkme.site', 'shrinkme.cc', 'shrinkme.vip', 'shrinkme.dev', 'shrinkme.ink', 'shrinkme.click'],
    selectors: ['#invisibleCaptchaShortlink', '#btn-main', 'a.get-link', 'button[type="submit"]'],
    hookTimers: true,
  },
  {
    id: 'rocklinks',
    hosts: ['rocklinks.in'],
    selectors: ['a.get-link', '#btn-main', 'a.btn-success', 'button[type="submit"]'],
    hookTimers: true,
  },
  {
    id: 'vplink',
    hosts: ['vplink.in', 'techmint.in', 'arolinks.com', 'pipefitter.in'],
    selectors: ['#btn-main', '#gotolink', 'a.get-link', 'button.btn-primary', 'a[href*="get-link"]', 'form#go-link button[type="submit"]'],
    hookTimers: true,
    hookDate: true,
  },
  {
    id: 'tpi-turnstile',
    hosts: ['tpi.li', 'srnky.com', 'oii.la'],
    selectors: ['#continue', 'button[type="submit"]', 'a.btn-primary', 'a.get-link'],
    hookTimers: true,
  },
  {
    id: 'shareus',
    hosts: ['shareus.io', 'shrs.link'],
    selectors: [
      'a[href*="/old/"]', 'a.get-link', 'button[type="submit"]',
      'button.MuiButton-containedPrimary', 'main button',
    ],
    hookTimers: true,
  },
  {
    id: 'one-short',
    hosts: ['1shortlink.com', '1short.io'],
    selectors: ['#redirect-link', '#countDownForm', '#redirection-link', 'form button[type="submit"]'],
    hookTimers: true,
  },
  {
    id: 'surl',
    hosts: ['surl.li', 'surl.gd'],
    selectors: ['#redirect-button', 'a[href*="redirect"]', 'a.btn'],
    hookTimers: true,
  },
  {
    id: 'ouo',
    hosts: ['ouo.io', 'ouo.press'],
    selectors: ['#btn-main', 'button#btn-main.btn.btn-main', 'form button[type="submit"]'],
    hookTimers: true,
  },
  {
    id: 'linkspy',
    hosts: ['linkspy.cc'],
    selectors: ['.skipButton', 'a[href].skipButton', '#before-captcha', '#invisibleCaptchaShortlink'],
    hookTimers: true,
  },
  {
    id: 'rekonise',
    hosts: ['rekonise.com'],
    selectors: ['a[href*="unlock"]', 'button[type="submit"]'],
    hookTimers: true,
  },
  {
    id: 'mega4upload',
    hosts: ['mega4upload.net'],
    selectors: ['input[name="mega_free"]', '#downloadbtn', 'button.downloadbtn', 'button#downloadbtn'],
    hookTimers: true,
    hookDate: true,
  },
  {
    id: 'uploady',
    hosts: ['uploady.io'],
    selectors: ['#free_dwn:not([disabled])', '#free_dwn'],
    hookTimers: true,
  },
  {
    id: 'upfilesgo',
    hosts: ['upfilesgo.com', 'upfiles.com', 'upfiles.app'],
    selectors: ['#link-button-free', 'button.vhit:not([disabled])', 'button.btn-primary:not([disabled])', 'button[type="submit"]'],
    hookTimers: true,
    hookDate: true,
    forceSelectors: ['#link-button-free', 'button.vhit'],
  },
  {
    id: 'modsfire',
    hosts: ['modsfire.com'],
    selectors: ['a.download-button[href^="/d/"]', 'a.download-button[href^="/download/"]', 'a.download-button'],
    hookTimers: true,
    hookDate: true,
  },
  {
    id: 'dailyuploads',
    hosts: ['dailyuploads.net'],
    selectors: ['#downloadbtn', '.downloadbtn', 'button.downloadbtn', 'button[type="submit"]'],
    hookTimers: true,
    hookDate: true,
  },
  {
    id: 'jioupload',
    hosts: ['jioupload.link', 'jioupload.com', 'jioupload.icu', 'totoly.monster'],
    selectors: ['button.btn-secondary.btn-md', 'button.btn.btn-secondary', '#continueBtn', 'a.btn-secondary[href*="/file/"]', 'button[type="submit"]'],
    hookTimers: true,
    hookDate: true,
    mathCaptchaEl: '#challenge',
    mathCaptchaInput: '#captcha',
  },
  {
    id: 'cloudfam',
    hosts: ['cloudfam.io', 'get.cloudfam.io'],
    selectors: ['a[href*="redirection0.php"]', 'a[href*="redirection"]', 'a.get-link', 'a[href*="download_handler.php"]', 'button[type="submit"]'],
    hookTimers: true,
    hookDate: true,
  },
  {
    id: 'frdl',
    hosts: ['frdl.io', 'freedl.ink', 'fredl.ru', 'frdl.is'],
    selectors: ['#downloadbtnfree', 'button.downloadbtnfree', 'a.btn-primary.btn-block[href]', 'button[type="submit"]'],
    hookTimers: true,
    hookDate: true,
  },
  {
    id: 'rapidgator',
    hosts: ['rapidgator.net'],
    selectors: ['.btn-free.act-link.link', 'a.btn-free.act-link', '#download-btn', 'a.btn-download', 'a[href*="/download/"]'],
    hookTimers: true,
    hookDate: true,
  },
]);

const AD_NOISE_HOSTS = Object.freeze([
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com',
  'googletagmanager.com', 'google-analytics.com', 'facebook.net',
  'analytics.google.com', 'cloudflareinsights.com',
]);

const AD_REQUEST_PATTERN = /blockadblock|fuckadblock|detectadblock|adblockdetect|anti.?adblock/i;
const DESTINATION_KEYS = Object.freeze([
  'url', 'destination', 'dest', 'redirect', 'redirect_url', 'link', 'target',
  'href', 'data', 'result', 'response', 'goto', 'final', 'location', 'to', 'out',
  'downloadUrl', 'download_url', 'directUrl', 'direct_url', 'fileUrl', 'file_url',
]);

const IDLE_BROWSER_CLOSE_MS = 25_000;
let sharedBrowserPromise = null;
let sharedBrowserInstance = null;
let idleBrowserTimer = null;
let activeBrowserUsers = 0;
let browserQueue = Promise.resolve();

function clearIdleBrowserTimer() {
  if (idleBrowserTimer) {
    clearTimeout(idleBrowserTimer);
    idleBrowserTimer = null;
  }
}

function scheduleIdleBrowserClose() {
  clearIdleBrowserTimer();
  if (activeBrowserUsers > 0 || !sharedBrowserInstance) return;
  idleBrowserTimer = setTimeout(async () => {
    idleBrowserTimer = null;
    if (activeBrowserUsers > 0 || !sharedBrowserInstance) return;
    const browserToClose = sharedBrowserInstance;
    sharedBrowserInstance = null;
    sharedBrowserPromise = null;
    await browserToClose.close().catch(() => {});
  }, IDLE_BROWSER_CLOSE_MS);
  if (typeof idleBrowserTimer.unref === 'function') idleBrowserTimer.unref();
}

function normalizeHttpUrl(rawValue, baseUrl) {
  const raw = String(rawValue || '').trim();
  if (!raw || raw.length > 4096 || /^(?:javascript:|data:|mailto:|tel:|blob:)/i.test(raw)) return '';
  try {
    const parsed = baseUrl ? new URL(raw, baseUrl) : new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
    if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return '';
    return parsed.href;
  } catch (_) {
    return '';
  }
}

function isHostWithin(hostname, domain) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  const base = String(domain || '').toLowerCase().replace(/\.$/, '');
  return Boolean(host && base && (host === base || host.endsWith('.' + base)));
}

function getConfiguredShortlinkDomains() {
  const values = String(process.env.XLOOP_SHORTLINK_HOSTS || '')
    .split(/[;,\s]+/)
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);
  const domains = [];

  for (const value of values) {
    const host = value
      .replace(/^\*\./, '')
      .replace(/^https?:\/\//, '')
      .split(/[/?#]/, 1)[0]
      .replace(/\.$/, '');
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) continue;
    if (!domains.includes(host)) domains.push(host);
  }

  return domains;
}

function getAllShortlinkDomains() {
  return [...new Set([...INDIAN_SHORTLINK_HOSTS, ...getConfiguredShortlinkDomains()])];
}

function isIndianShortlinkHost(hostname) {
  return getAllShortlinkDomains().some(domain => isHostWithin(hostname, domain));
}

function isIndianShortlinkSourceUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_) {
    return false;
  }
  return ['http:', 'https:'].includes(parsed.protocol)
    && !parsed.username && !parsed.password
    && (!parsed.port || parsed.port === '80' || parsed.port === '443')
    && isIndianShortlinkHost(parsed.hostname);
}

function getIndianShortlinkSupportedDomains() {
  return getAllShortlinkDomains();
}

function siteRuleForHost(hostname) {
  return SITE_RULES.find(rule => rule.hosts.some(host => isHostWithin(hostname, host))) || null;
}

function decodeBase64Candidate(value) {
  const raw = String(value || '').replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/=]/g, '');
  if (raw.length < 12 || raw.length > 8192) return '';
  try {
    const decoded = Buffer.from(raw, 'base64').toString('utf8').trim();
    return /^https?:\/\//i.test(decoded) ? decoded : '';
  } catch (_) {
    return '';
  }
}

function extractEmbeddedUrls(value) {
  const source = String(value || '');
  const found = [];
  const urlPattern = /https?:\/\/[^\s"'<>\\\`)}\]]+/gi;
  for (const match of source.matchAll(urlPattern)) found.push(match[0].replace(/[.,;]+$/, ''));

  const base64Pattern = /aHR0[A-Za-z0-9+/_=-]{8,}/g;
  for (const match of source.matchAll(base64Pattern)) {
    const decoded = decodeBase64Candidate(match[0]);
    if (decoded) found.push(decoded);
  }
  return found;
}

function extractDestinationFromUrl(rawUrl) {
  const normalized = normalizeHttpUrl(rawUrl);
  if (!normalized) return [];
  const parsed = new URL(normalized);
  const results = [];
  const add = value => {
    const href = normalizeHttpUrl(value, normalized);
    if (href && href !== normalized && !results.includes(href)) results.push(href);
  };

  if (parsed.hostname === 'www.google.com' && parsed.pathname === '/url') {
    add(parsed.searchParams.get('q') || parsed.searchParams.get('url'));
  }

  for (const key of ['url', 'target', 'link', 'dest', 'destination', 'to', 'redirect', 'u', 's', 'id', 'safe', 'r', 'code', 'q']) {
    for (const rawValue of parsed.searchParams.getAll(key)) {
      add(rawValue);
      let decoded = rawValue;
      for (let i = 0; i < 2; i += 1) {
        try { decoded = decodeURIComponent(decoded); } catch (_) { break; }
        add(decoded);
      }
      const base64 = decodeBase64Candidate(rawValue);
      if (base64) add(base64);
      const decodedInner = decodeBase64Candidate(decoded);
      if (decodedInner) add(decodedInner);
      for (const embedded of extractEmbeddedUrls(rawValue)) add(embedded);
    }
  }

  if (parsed.hash && /(?:^|[?&])url=/.test(parsed.hash.slice(1))) {
    const hashParams = new URLSearchParams(parsed.hash.slice(1));
    const encoded = hashParams.get('url');
    if (encoded) {
      if (/^https?:\/\//i.test(encoded)) add(encoded);
      const base64 = decodeBase64Candidate(encoded);
      if (base64) add(base64);
    }
  } else if (parsed.hash.length > 10) {
    const hashValue = parsed.hash.slice(1);
    const decoded = decodeBase64Candidate(hashValue);
    if (decoded) add(decoded);
  }

  return results;
}

function extractUrlsFromObject(value, depth = 0, seen = new Set()) {
  if (depth > 6 || value == null) return [];
  if (typeof value === 'string') return extractEmbeddedUrls(value);
  if (typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  const results = [];
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === 'string' && (DESTINATION_KEYS.includes(key) || /^https?:\/\//i.test(child))) {
      results.push(...extractEmbeddedUrls(child));
      if (/^https?:\/\//i.test(child)) results.push(child);
    } else if (child && typeof child === 'object') {
      results.push(...extractUrlsFromObject(child, depth + 1, seen));
    }
  }
  return [...new Set(results.map(url => normalizeHttpUrl(url)).filter(Boolean))];
}

function looksLikeAdUrl(rawUrl) {
  let parsed;
  try { parsed = new URL(rawUrl); } catch (_) { return true; }
  const hostAndPath = (parsed.hostname + parsed.pathname).toLowerCase();
  return AD_NOISE_HOSTS.some(domain => isHostWithin(parsed.hostname, domain))
    || /(?:doubleclick|googlesyndication|adservice|popunder|popads|adsterra|exoclick|trafficjunky|clickadu|propellerads|\/ads?\/|\/banner\/|analytics|tracking|pixel)/i.test(hostAndPath);
}

function looksLikeDownloadCandidate(rawUrl, label = '') {
  if (!rawUrl || looksLikeAdUrl(rawUrl)) return false;
  const parsed = new URL(rawUrl);
  const text = String(label || '').toLowerCase();
  return /\.(?:mkv|mp4|avi|mov|zip|rar|7z|apk|exe|iso|pdf|mp3|flac|m4a)(?:$|[?#])/i.test(parsed.href)
    || /\/(?:dl|download|file|files|drive|u|d)(?:\/|$)/i.test(parsed.pathname)
    || /\b(?:download|direct|file|mirror|server|instant|fastdl|get link|continue|proceed)\b/i.test(text);
}

function extractPageCandidates(html, currentUrl) {
  const source = String(html || '').slice(0, 1_500_000);
  const $ = cheerio.load(source);
  const results = [];
  const seen = new Set();
  const add = (raw, label, priority = 5) => {
    const href = normalizeHttpUrl(raw, currentUrl);
    if (!href || seen.has(href) || looksLikeAdUrl(href)) return;
    if (!looksLikeDownloadCandidate(href, label)) return;
    seen.add(href);
    results.push({ href, label: String(label || '').replace(/\s+/g, ' ').trim().slice(0, 120), priority });
  };

  $('a[href], [data-url], [data-href], [data-destination], form[action], meta[http-equiv="refresh"]').each((_, element) => {
    const node = $(element);
    const tag = String(element.name || '').toLowerCase();
    const label = [
      node.text(), node.attr('title'), node.attr('aria-label'),
      node.attr('download'), node.attr('class'), node.attr('id'),
    ].filter(Boolean).join(' ');
    if (tag === 'meta') {
      const content = String(node.attr('content') || '');
      const target = content.match(/url\s*=\s*([^;]+)/i);
      if (target) add(target[1].replace(/^['"]|['"]$/g, ''), 'meta refresh', 1);
      return;
    }
    if (tag === 'form') {
      add(node.attr('action'), label + ' form', 4);
      return;
    }
    add(node.attr('href') || node.attr('data-url') || node.attr('data-href') || node.attr('data-destination'), label, /download|get link|continue|proceed|direct/i.test(label) ? 1 : 4);
  });

  $('input[type="hidden"][value]').each((_, element) => {
    const node = $(element);
    const name = String(node.attr('name') || '').toLowerCase();
    if (DESTINATION_KEYS.includes(name) || /^https?:\/\//i.test(String(node.attr('value') || ''))) {
      add(node.attr('value'), 'hidden ' + name, 2);
    }
  });

  $('script:not([src])').each((_, element) => {
    const script = $(element).html() || '';
    for (const embedded of extractEmbeddedUrls(script)) add(embedded, 'script-published destination', 3);
    const patterns = [
      /(?:window\.)?location(?:\.href)?\s*(?:=|\.assign\s*\(|\.replace\s*\()\s*(['"])([^'"]{1,4096})\1/gi,
      /window\.open\s*\(\s*(['"])([^'"]{1,4096})\1/gi,
      /(?:url|target|destination|downloadUrl|directUrl)\s*[:=]\s*(['"])([^'"]{1,4096})\1/gi,
    ];
    for (const pattern of patterns) {
      let match;
      while ((match = pattern.exec(script))) {
        const raw = match[2];
        add(raw, 'script navigation', 2);
        const decoded = decodeBase64Candidate(raw);
        if (decoded) add(decoded, 'base64 script navigation', 1);
      }
    }
  });

  const sourceUrl = normalizeHttpUrl(currentUrl);
  if (sourceUrl) {
    const decodedFromPage = extractEmbeddedUrls(source).filter(url => url !== sourceUrl);
    for (const url of decodedFromPage) add(url, 'embedded page URL', 5);
  }
  return results.sort((a, b) => a.priority - b.priority).slice(0, 40);
}

function solveMathChallenge(expression) {
  let text = String(expression || '').trim();
  if (!text || text.length > 100) return null;
  text = text.replace(/^(?:solve\s*:|what\s+is\s*)/i, '')
    .replace(/[=?]/g, '').replace(/[×x]/gi, '*').replace(/÷/g, '/').replace(/\^/g, '**').trim();
  const sqrt = text.match(/^sqrt\s*\(\s*(\d+(?:\.\d+)?)\s*\)$/i);
  if (sqrt) {
    const answer = Math.floor(Math.sqrt(Number(sqrt[1])));
    return Number.isFinite(answer) ? answer : null;
  }
  const match = text.match(/^(-?\d+(?:\.\d+)?)\s*(\*\*|[+\-*/%])\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const left = Number(match[1]);
  const right = Number(match[3]);
  let answer;
  switch (match[2]) {
    case '+': answer = left + right; break;
    case '-': answer = left - right; break;
    case '*': answer = left * right; break;
    case '/': answer = right === 0 ? null : left / right; break;
    case '%': answer = right === 0 ? null : left % right; break;
    case '**': answer = Math.pow(left, right); break;
    default: return null;
  }
  if (answer == null || !Number.isFinite(answer) || Math.abs(answer) > 1e9) return null;
  return Number.isInteger(answer) ? answer : Number(answer.toFixed(4));
}

function solveDigitOrderChallenge(items) {
  const digits = (items || []).map(item => ({
    digit: String(item.digit || '').trim(),
    padding: Number.parseFloat(String(item.paddingLeft || '0').replace('px', '')) || 0,
  })).filter(item => /^\d$/.test(item.digit));
  if (!digits.length || digits.length > 20) return '';
  const result = digits.sort((a, b) => a.padding - b.padding).map(item => item.digit).join('');
  return /^\d+$/.test(result) ? result : '';
}

function classifyChallengeFromHtml(html) {
  const $ = cheerio.load(String(html || ''));
  const challengeGroups = [
    {
      kind: 'turnstile',
      nodes: $('.cf-turnstile, iframe[src*="challenges.cloudflare.com"], input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]'),
    },
    {
      kind: 'hcaptcha',
      nodes: $('.h-captcha, iframe[src*="hcaptcha.com"], input[name="h-captcha-response"], textarea[name="h-captcha-response"]'),
    },
    {
      kind: 'recaptcha',
      nodes: $('.g-recaptcha, iframe[src*="recaptcha"], iframe[title*="reCAPTCHA"], input[name="g-recaptcha-response"], textarea[name="g-recaptcha-response"]'),
    },
  ];
  const active = challengeGroups.find(group => group.nodes.length > 0);
  if (!active) return { required: false, solved: true, kind: '' };

  const responseFields = [
    '[name="cf-turnstile-response"]',
    '[name="h-captcha-response"]',
    '[name="g-recaptcha-response"]',
  ].join(',');
  const hasToken = $(responseFields).toArray().some(element =>
    String($(element).val() || $(element).attr('value') || $(element).text() || '').trim().length > 0
  );

  return {
    required: true,
    solved: hasToken,
    kind: active.kind,
  };
}

function buildPageConfig(hostname) {
  const rule = siteRuleForHost(hostname);
  const genericSelectors = [
    'a[href*="getlink"]', 'a[href*="get-link"]', 'a[href*="redirect"]',
    'a[href*="continue"]', 'a[href*="download"]', '#btn-main',
    '#get-link', '#continue', 'form button[type="submit"]',
    'form input[type="submit"]',
  ];
  return {
    site: rule ? rule.id : 'generic',
    selectors: rule ? rule.selectors : genericSelectors,
    hookTimers: !rule || rule.hookTimers !== false,
    hookDate: Boolean(rule && rule.hookDate),
    countdownSelectors: ['#countdown', '.seconds', '[id*="timer"]', '[class*="countdown"]'],
    forceSelectors: rule && rule.forceSelectors ? rule.forceSelectors : [],
    mathCaptchaEl: rule && rule.mathCaptchaEl ? rule.mathCaptchaEl : '#challenge',
    mathCaptchaInput: rule && rule.mathCaptchaInput ? rule.mathCaptchaInput : '',
    maxButtonClicks: 4,
  };
}

function installPageHooksInContext(config = {}) {
  try {
    if (window.__xloopShortlinkHooks) return;
    Object.defineProperty(window, '__xloopShortlinkHooks', { value: true, configurable: false });
    // Keep native timers available for resolver-owned waits. Provider timer
    // acceleration must not shorten our own challenge/token observation window.
    try {
      Object.defineProperty(window, '__xloopNativeSetTimeout', {
        value: window.setTimeout.bind(window), configurable: true,
      });
      Object.defineProperty(window, '__xloopNativeClearTimeout', {
        value: window.clearTimeout.bind(window), configurable: true,
      });
    } catch (_) {}
    const accelerate = config.hookTimers !== false;
    if (accelerate) {
      const scale = delay => {
        const value = Number(delay) || 0;
        return value > 200 && value <= 90000 ? Math.max(50, Math.floor(value * 0.05)) : value;
      };
      const originalTimeout = window.setTimeout.bind(window);
      const originalInterval = window.setInterval.bind(window);
      window.setTimeout = function(fn, delay) {
        return originalTimeout.apply(window, [fn, scale(delay)].concat([].slice.call(arguments, 2)));
      };
      window.setInterval = function(fn, delay) {
        return originalInterval.apply(window, [fn, scale(delay)].concat([].slice.call(arguments, 2)));
      };
    }
    if (config.hookDate) {
      const originalNow = Date.now.bind(Date);
      Date.now = function() { return originalNow() + 35000; };
    }

    const falseGlobals = [
      'adBlockActive', 'AdBlockActive', 'adblock', 'isAdBlocked',
      'adBlockDetected', 'AdBlockDetected', 'adbDetected', 'hasAdBlocker',
      'adBlockEnabled', 'blockAdBlock', 'ab_detected', 'ad_block_detected',
      'adblock_detected',
    ];
    const trueGlobals = [
      'canRunAds', 'adsAllowed', 'adAllowed', 'adsEnabled', 'killads',
      'canRun', 'RunAds', 'adsLoaded', 'allowads', 'OAS_rdl',
    ];
    for (const key of falseGlobals) {
      try { Object.defineProperty(window, key, { value: false, configurable: true, writable: true }); } catch (_) {}
    }
    for (const key of trueGlobals) {
      try { Object.defineProperty(window, key, { value: true, configurable: true, writable: true }); } catch (_) {}
    }
    if (typeof window.adsbygoogle === 'undefined') {
      window.adsbygoogle = { loaded: true, push: function() { return this; } };
    }

    const fakeDetector = function() {
      this.onDetected = function() { return this; };
      this.onNotDetected = function(callback) { if (typeof callback === 'function') window.setTimeout(callback, 1); return this; };
      this.on = function(detected, callback) { if (!detected && typeof callback === 'function') window.setTimeout(callback, 1); return this; };
      this.check = function() { return this; };
      this.setOption = function() { return this; };
      this.emitEvent = function() { return this; };
      this.clearEvent = function() { return this; };
      this.options = { set: function() { return this; }, get: function() { return false; } };
      this.debug = { set: function() { return this; }, get: function() { return false; } };
    };
    [
      'FuckAdBlock', 'BlockAdBlock', 'SniffAdBlock', 'AdBlockHelper',
      'AdBlockDetector', 'AAB', 'AdBlockerDetector', 'betteradBlocker',
    ].forEach(name => {
      try { Object.defineProperty(window, name, { value: new fakeDetector(), configurable: true }); } catch (_) {}
    });
    try { window.fuckAdBlock = new fakeDetector(); } catch (_) {}

    const adPattern = /blockadblock|fuckadblock|detectadblock|adblockdetect|anti.?adblock/i;
    const originalSetAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, value) {
      if (String(name).toLowerCase() === 'src'
        && String(this.tagName).toUpperCase() === 'SCRIPT'
        && adPattern.test(String(value || ''))) {
        return originalSetAttribute.call(this, name, 'data:text/javascript,');
      }
      return originalSetAttribute.call(this, name, value);
    };
    const originalFetch = window.fetch && window.fetch.bind(window);
    if (originalFetch) {
      window.fetch = function(input) {
        const target = typeof input === 'string' ? input : input && input.url;
        if (target && adPattern.test(String(target))) {
          return Promise.resolve(new Response('', { status: 200 }));
        }
        return originalFetch.apply(window, arguments);
      };
    }
    const originalOpen = window.open && window.open.bind(window);
    if (originalOpen) {
      window.open = function(target) {
        if (!target || target === 'about:blank') return null;
        try {
          const url = new URL(String(target), window.location.href);
          if (url.origin !== window.location.origin) return null;
        } catch (_) { return null; }
        return originalOpen.apply(window, arguments);
      };
    }
    const XHR = window.XMLHttpRequest;
    if (XHR && XHR.prototype) {
      const originalXhrOpen = XHR.prototype.open;
      const originalXhrSend = XHR.prototype.send;
      XHR.prototype.open = function(method, url) {
        this.__xloopBlock = adPattern.test(String(url || ''));
        return originalXhrOpen.apply(this, arguments);
      };
      XHR.prototype.send = function() {
        if (this.__xloopBlock) return undefined;
        return originalXhrSend.apply(this, arguments);
      };
    }

    const isWall = element => {
      if (!element || element.nodeType !== 1) return false;
      const identity = String(element.id || '') + ' ' + String(element.className || '');
      const text = String(element.innerText || element.textContent || '').trim();
      if (!/ad.?block|ad_block|no.?ads|blocker|anti.?ad/i.test(identity)
        && !(text.length > 0 && text.length < 800 && /disable.*ad|turn off.*ad|please.*whitelist|adblock.*detected|your adblocker/i.test(text))) return false;
      const style = window.getComputedStyle(element);
      return /(fixed|absolute)/.test(style.position) && (Number.parseInt(style.zIndex, 10) || 0) > 99;
    };
    const dismissWall = element => {
      if (!isWall(element)) return;
      const close = element.querySelector && element.querySelector('[class*="close"],[id*="close"],button.close,.btn-close');
      if (close) {
        try { close.click(); return; } catch (_) {}
      }
      try {
        element.style.setProperty('display', 'none', 'important');
        element.style.setProperty('visibility', 'hidden', 'important');
        element.style.setProperty('opacity', '0', 'important');
      } catch (_) {}
    };
    const scan = () => {
      try { document.querySelectorAll('div,section,aside,dialog').forEach(dismissWall); } catch (_) {}
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scan, { once: true });
    } else {
      scan();
    }
    try {
      const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes || []) if (node && node.nodeType === 1) dismissWall(node);
          if (mutation.target && mutation.type === 'attributes') dismissWall(mutation.target);
        }
      });
      const observe = () => {
        if (document.body) observer.observe(document.body, {
          childList: true, subtree: true, attributes: true,
          attributeFilter: ['class', 'style', 'id'],
        });
      };
      if (document.body) observe();
      else document.addEventListener('DOMContentLoaded', observe, { once: true });
    } catch (_) {}
  } catch (_) {}
}

async function runPageAutomationStep(config = {}) {
  // Detect the GPLinks/FakePE timed workflow in the same page evaluation used
  // for button selection, avoiding a second browser round-trip per poll.
  try {
    const host = String(window.location.hostname || '').toLowerCase().replace(/^www\\./, '');
    const allowed = ['gplinks.co', 'fakepe.com', 'rajcet.com'];
    const gpf = window.gpfConfig;
    const steps = Number.parseInt(gpf && gpf.steps, 10);
    if (allowed.some(root => host === root || host.endsWith('.' + root))
        && gpf && typeof gpf === 'object' && gpf.nonce
        && Number.isFinite(steps) && steps > 0 && steps <= 50) {
      return { status: 'gplinks-step-required', stepCount: steps };
    }
  } catch (_) {}

  const textOf = element => String(element && (element.innerText || element.value || element.textContent) || '').replace(/\s+/g, ' ').trim();
  const visible = element => {
    if (!element || element.disabled || element.classList && element.classList.contains('disabled')) return false;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity || '1') < 0.1) return false;
    if (typeof element.getBoundingClientRect === 'function') {
      const rect = element.getBoundingClientRect();
      if (rect && (rect.width <= 0 || rect.height <= 0)) return false;
    }
    return true;
  };
  const parseMath = raw => {
    let text = String(raw || '').trim().replace(/^(?:solve\s*:|what\s+is\s*)/i, '')
      .replace(/[=?]/g, '').replace(/[×x]/gi, '*').replace(/÷/g, '/').replace(/\^/g, '**').trim();
    const sqrt = text.match(/^sqrt\s*\(\s*(\d+(?:\.\d+)?)\s*\)$/i);
    if (sqrt) return Math.floor(Math.sqrt(Number(sqrt[1])));
    const match = text.match(/^(-?\d+(?:\.\d+)?)\s*(\*\*|[+\-*/%])\s*(-?\d+(?:\.\d+)?)$/);
    if (!match) return null;
    const a = Number(match[1]), b = Number(match[3]);
    let answer = null;
    if (match[2] === '+') answer = a + b;
    else if (match[2] === '-') answer = a - b;
    else if (match[2] === '*') answer = a * b;
    else if (match[2] === '/') answer = b === 0 ? null : a / b;
    else if (match[2] === '%') answer = b === 0 ? null : a % b;
    else if (match[2] === '**') answer = Math.pow(a, b);
    return answer == null || !Number.isFinite(answer) ? null : String(Number(answer.toFixed(4)));
  };

  const pageDiagnostics = (extra = {}) => {
    let host = '';
    let path = '';
    try {
      const current = new URL(window.location.href);
      host = current.hostname.slice(0, 160);
      path = current.pathname.slice(0, 180);
    } catch (_) {}
    let controls = [];
    let forms = [];
    let markers = [];
    try {
      controls = Array.from(document.querySelectorAll('a,button,input[type="submit"],[role="button"]'))
        .slice(0, 16)
        .map(element => ({
          tag: String(element.tagName || '').toLowerCase().slice(0, 12),
          id: String(element.id || '').slice(0, 60),
          label: textOf(element).slice(0, 90),
          visible: visible(element),
          disabled: Boolean(element.disabled),
        }));
    } catch (_) {}
    try {
      forms = Array.from(document.forms || []).slice(0, 6).map(form => ({
        id: String(form.id || '').slice(0, 60),
        method: String(form.method || 'get').toLowerCase().slice(0, 8),
        actionPath: (() => {
          try { return new URL(form.action || window.location.href, window.location.href).pathname.slice(0, 140); }
          catch (_) { return ''; }
        })(),
        fields: Array.from(form.querySelectorAll('input,select,textarea')).slice(0, 16).map(field => ({
          name: String(field.name || '').slice(0, 60),
          type: String(field.type || field.tagName || '').toLowerCase().slice(0, 16),
          disabled: Boolean(field.disabled),
        })),
      }));
    } catch (_) {}
    try {
      const selectors = ['#btn', '#btn2', '#btn6', '#btn7', '#go-link', '.get-link', '.get_btn', '.timerBtn', '.verify', '.VerifyBtn', '#tp-snp2', '#tp-wait1', '.step_box', '.pro_btn', '#vipForm'];
      markers = selectors.filter(selector => {
        try { return Boolean(document.querySelector(selector)); } catch (_) { return false; }
      });
    } catch (_) {}
    return {
      site: String(config.site || 'generic').slice(0, 32),
      host,
      path,
      title: String(document.title || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      controls,
      forms,
      markers,
      ...extra,
    };
  };
  const withDiagnostics = (status, extra = {}) => ({
    status,
    tokenReady,
    mathSolved,
    ...extra,
    diagnostics: pageDiagnostics(extra.diagnostics || {}),
  });

  let mathSolved = false;
  const challengeSelectors = [
    config.mathCaptchaEl || '#challenge',
    'input[name*="captcha"],input[id*="captcha"],input[placeholder*="answer" i],input[placeholder*="result" i]',
  ].join(',');
  let inputs = [];
  try { inputs = Array.from(document.querySelectorAll(challengeSelectors)); } catch (_) {}
  for (const input of inputs) {
    if (!input || input.value) continue;
    const container = input.closest('form,.captcha,[class*="captcha"],[id*="captcha"]') || input.parentElement;
    const question = textOf(container);
    const answer = parseMath(question);
    if (answer !== null) {
      input.value = String(answer);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      mathSolved = true;
      break;
    }
  }

  if (!mathSolved) {
    const captchaInput = document.querySelector('input.captcha_code,input[name*="captcha"]');
    const parent = captchaInput && captchaInput.parentElement && captchaInput.parentElement.previousElementSibling;
    if (captchaInput && !captchaInput.value && parent) {
      const items = Array.from(parent.querySelectorAll('[style*="padding"]')).map(node => ({
        digit: textOf(node),
        paddingLeft: node.style.paddingLeft || '0',
      }));
      const digits = items.filter(item => /^\d$/.test(item.digit))
        .sort((a, b) => Number.parseFloat(a.paddingLeft) - Number.parseFloat(b.paddingLeft))
        .map(item => item.digit).join('');
      if (/^\d+$/.test(digits)) {
        captchaInput.value = digits;
        captchaInput.dispatchEvent(new Event('input', { bubbles: true }));
        captchaInput.dispatchEvent(new Event('change', { bubbles: true }));
        mathSolved = true;
      }
    }
  }

  const cfInput = document.querySelector('input[name="cf-turnstile-response"],textarea[name="cf-turnstile-response"]');
  const hcInput = document.querySelector('textarea[name="h-captcha-response"],input[name="h-captcha-response"]');
  const rcInput = document.querySelector('textarea[name="g-recaptcha-response"],input[name="g-recaptcha-response"]');
  let tokenReady = Boolean((cfInput && cfInput.value) || (hcInput && hcInput.value) || (rcInput && rcInput.value));
  try {
    if (!tokenReady && window.turnstile && typeof window.turnstile.getResponse === 'function') tokenReady = Boolean(window.turnstile.getResponse());
  } catch (_) {}
  try {
    if (!tokenReady && window.hcaptcha && typeof window.hcaptcha.getResponse === 'function') tokenReady = Boolean(window.hcaptcha.getResponse());
  } catch (_) {}
  try {
    if (!tokenReady && window.grecaptcha && typeof window.grecaptcha.getResponse === 'function') tokenReady = Boolean(window.grecaptcha.getResponse());
  } catch (_) {}

  const visibleWidget = selector => {
    try { return Array.from(document.querySelectorAll(selector)).some(visible); } catch (_) { return false; }
  };
  const hasTurnstile = visibleWidget('.cf-turnstile,iframe[src*="challenges.cloudflare.com"]') || Boolean(cfInput && cfInput.value);
  const hasHCaptcha = visibleWidget('.h-captcha,iframe[src*="hcaptcha.com"]') || Boolean(hcInput && hcInput.value);
  let hasRecaptcha = visibleWidget('.g-recaptcha,iframe[title*="reCAPTCHA"]') || Boolean(rcInput && rcInput.value);
  let invisibleBadge = null;
  let recaptchaExecution = 'not-needed';

  // reCAPTCHA v3/invisible flows return a provider-issued token from Google's
  // own API. Await that result instead of mistaking a pending promise for a
  // completed challenge. No token is fabricated or copied into diagnostics.
  try {
    invisibleBadge = document.querySelector('.grecaptcha-badge');
    if (!tokenReady && invisibleBadge && window.grecaptcha && typeof window.grecaptcha.execute === 'function') {
      if (!window.__xloopRecaptchaExecuteStarted) {
        window.__xloopRecaptchaExecuteStarted = true;
        recaptchaExecution = 'started';
        const nativeSetTimeout = window.__xloopNativeSetTimeout || window.setTimeout.bind(window);
        const nativeClearTimeout = window.__xloopNativeClearTimeout || window.clearTimeout.bind(window);
        let timeoutId = null;
        const timedOut = new Promise(resolve => {
          timeoutId = nativeSetTimeout(() => resolve(null), 5000);
        });
        const execution = Promise.resolve().then(() => window.grecaptcha.execute());
        let issuedToken = null;
        try {
          issuedToken = await Promise.race([execution, timedOut]);
        } finally {
          if (timeoutId !== null) nativeClearTimeout(timeoutId);
        }
        const token = typeof issuedToken === 'string' ? issuedToken.trim() : '';
        if (token) {
          if (rcInput && !rcInput.value) {
            rcInput.value = token;
            rcInput.dispatchEvent(new Event('input', { bubbles: true }));
            rcInput.dispatchEvent(new Event('change', { bubbles: true }));
          }
          tokenReady = true;
          recaptchaExecution = 'provider-token-ready';
        } else {
          try {
            tokenReady = Boolean(window.grecaptcha.getResponse && window.grecaptcha.getResponse());
          } catch (_) {}
          recaptchaExecution = tokenReady ? 'provider-token-ready' : 'pending-or-interactive';
        }
      } else {
        try {
          tokenReady = Boolean(window.grecaptcha.getResponse && window.grecaptcha.getResponse());
        } catch (_) {}
        recaptchaExecution = tokenReady ? 'provider-token-ready' : 'already-started';
      }
    }
  } catch (_) {
    recaptchaExecution = 'provider-api-unavailable';
  }

  // An invisible badge with no provider-issued token is still pending
  // verification; do not submit the Generate Link form until it completes.
  if (invisibleBadge && !tokenReady) hasRecaptcha = true;
  const captchaRequired = hasTurnstile || hasHCaptcha || hasRecaptcha;
  const canAdvance = !captchaRequired || tokenReady || mathSolved;

  for (const selector of (config.countdownSelectors || [])) {
    try {
      document.querySelectorAll(selector).forEach(element => {
        if (/^\d+$/.test(textOf(element))) element.textContent = '0';
      });
    } catch (_) {}
  }
  try {
    for (const key of Object.keys(window)) {
      if (typeof window[key] === 'number' && window[key] > 0 && window[key] < 180
        && /time|count|sec|tick|remain|wait|cool/i.test(key)) window[key] = 0;
    }
  } catch (_) {}

  if (!canAdvance) {
    const challenge = hasTurnstile ? 'turnstile' : hasHCaptcha ? 'hcaptcha' : 'recaptcha';
    return withDiagnostics('challenge', {
      challenge,
      tokenReady: false,
      mathSolved,
      diagnostics: { challenge, tokenReady: false, mathSolved, recaptchaExecution },
    });
  }

  const selectors = [...(config.selectors || []),
    'a[href][class*="get-link"]', 'a[href*="download"]',
    'button[id*="continue"]', 'button[id*="get"]', 'button[id*="verify"]',
    'button[type="submit"]', 'input[type="submit"]'];
  const skipWords = /\b(?:please\s+wait|wait\s+\d+|waiting|loading|processing|generating|disabled|countdown)\b/i;
  const clickWords = /\b(?:verify(?:\s+now)?|get\s+link|continue|proceed|click\s+here|visit\s+link|next|download|skip|generate\s+link|download\s+now|free\s+download)\b/i;
  const wasAttempted = element => Boolean(
    element && typeof element.getAttribute === 'function'
      && element.getAttribute('data-xloop-action-attempted') === '1'
  );
  const markAttempted = element => {
    if (element && typeof element.setAttribute === 'function') {
      try { element.setAttribute('data-xloop-action-attempted', '1'); } catch (_) {}
    }
    if (element && element.form && typeof element.form.setAttribute === 'function') {
      try { element.form.setAttribute('data-xloop-action-attempted', '1'); } catch (_) {}
    }
  };

  for (const selector of selectors) {
    let elements = [];
    try { elements = Array.from(document.querySelectorAll(selector)).slice(0, 12); } catch (_) {}
    if (!elements.length) {
      try {
        const element = document.querySelector(selector);
        if (element) elements = [element];
      } catch (_) {}
    }
    for (const element of elements) {
      if (!visible(element) || wasAttempted(element)) continue;
      const label = textOf(element);
      if (skipWords.test(label)) continue;
      const href = element.href || element.getAttribute && (element.getAttribute('data-url') || element.getAttribute('data-href'));
      if (href && /^https?:\/\//i.test(href)) {
        return withDiagnostics('candidate', { url: href, label, diagnostics: { recaptchaExecution } });
      }
      if (element.tagName === 'A' && href) continue;
      if (element.tagName === 'BUTTON' || element.tagName === 'INPUT' || element.getAttribute('role') === 'button') {
        if (label && !clickWords.test(label) && !config.forceSelectors?.includes(selector)) continue;
        try {
          markAttempted(element);
          if (element.style && typeof element.style.removeProperty === 'function') {
            element.style.removeProperty('pointer-events');
          }
          element.click();
          return withDiagnostics('clicked', { label, diagnostics: { recaptchaExecution } });
        } catch (_) {}
      }
    }
  }

  const goForm = document.querySelector('form#go-link, #go-link form, form#vipForm, #vipForm form');
  if (goForm && !captchaRequired && !wasAttempted(goForm)) {
    try {
      markAttempted(goForm);
      const submitter = Array.from(goForm.querySelectorAll('button[type="submit"],input[type="submit"],button'))
        .find(visible);
      if (typeof goForm.requestSubmit === 'function') {
        if (submitter) goForm.requestSubmit(submitter);
        else goForm.requestSubmit();
      } else if (typeof goForm.submit === 'function') {
        goForm.submit();
      }
      return withDiagnostics('submitted', { label: 'GPLinks native form', diagnostics: { recaptchaExecution } });
    } catch (_) {}
  }

  const generic = Array.from(document.querySelectorAll('a,button,input[type="submit"],[role="button"]'))
    .find(element => visible(element) && !wasAttempted(element)
      && clickWords.test(textOf(element)) && !skipWords.test(textOf(element)));
  if (generic) {
    const href = generic.href;
    if (href && /^https?:\/\//i.test(href)) {
      return withDiagnostics('candidate', { url: href, label: textOf(generic), diagnostics: { recaptchaExecution } });
    }
    try {
      markAttempted(generic);
      generic.click();
      return withDiagnostics('clicked', { label: textOf(generic), diagnostics: { recaptchaExecution } });
    } catch (_) {}
  }

  return withDiagnostics(captchaRequired && !tokenReady ? 'challenge' : 'waiting', {
    challenge: hasTurnstile ? 'turnstile' : hasHCaptcha ? 'hcaptcha' : hasRecaptcha ? 'recaptcha' : '',
    tokenReady,
    mathSolved,
    diagnostics: {
      challenge: hasTurnstile ? 'turnstile' : hasHCaptcha ? 'hcaptcha' : hasRecaptcha ? 'recaptcha' : '',
      tokenReady,
      mathSolved,
      recaptchaExecution,
    },
  });
}

async function runSerialized(task) {
  let release;
  const current = new Promise(resolve => { release = resolve; });
  const previous = browserQueue;
  browserQueue = current;
  await previous;
  try { return await task(); } finally { release(); }
}

async function getBrowser(options = {}) {
  clearIdleBrowserTimer();
  if (options.browser) return { browser: options.browser, owned: false };
  if (typeof options.browserFactory === 'function') {
    return { browser: await options.browserFactory(), owned: true };
  }
  if (sharedBrowserPromise) {
    try {
      const existing = await sharedBrowserPromise;
      if (existing && existing.connected !== false) {
        return { browser: existing, owned: false };
      }
      sharedBrowserPromise = null;
      sharedBrowserInstance = null;
    } catch (_) {
      sharedBrowserPromise = null;
      sharedBrowserInstance = null;
    }
  }
  sharedBrowserPromise = (async () => {
    let puppeteer = options.puppeteer;
    if (!puppeteer) {
      try { puppeteer = require('puppeteer'); } catch (cause) {
        const error = new Error('The Xloop shortlink browser engine is unavailable. Puppeteer is not installed.');
        error.code = 'INDIAN_SHORTLINK_BROWSER_UNAVAILABLE';
        error.cause = cause;
        throw error;
      }
    }

    const configuredExecutable = String(
      process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_BIN || ''
    ).trim();
    let executablePath = configuredExecutable;
    if (!executablePath) {
      try {
        executablePath = await puppeteer.executablePath();
      } catch (cause) {
        const error = new Error('Chrome for Puppeteer is not installed. Run the Chrome browser install step during the Render build.');
        error.code = 'INDIAN_SHORTLINK_BROWSER_UNAVAILABLE';
        error.cause = cause;
        throw error;
      }
    }
    if (!executablePath || !existsSync(executablePath)) {
      const error = new Error('Chrome for Puppeteer is missing. Install the pinned browser during the Render build and use the same PUPPETEER_CACHE_DIR at build and runtime.');
      error.code = 'INDIAN_SHORTLINK_BROWSER_UNAVAILABLE';
      error.executablePath = executablePath || '';
      throw error;
    }

    const args = [
      '--disable-dev-shm-usage', '--disable-gpu', '--disable-background-networking',
      '--disable-default-apps', '--disable-extensions', '--disable-sync',
      '--disable-translate', '--no-first-run', '--no-default-browser-check',
      '--no-zygote', '--renderer-process-limit=1', '--mute-audio',
      '--disable-features=TranslateUI', '--js-flags=--max-old-space-size=160',
    ];
    if (process.env.PUPPETEER_NO_SANDBOX === '1'
      || (typeof process.getuid === 'function' && process.getuid() === 0)) {
      args.push('--no-sandbox', '--disable-setuid-sandbox');
    }
    const launched = await puppeteer.launch({
      headless: true,
      executablePath,
      args,
      defaultViewport: { width: 1280, height: 900 },
    });
    sharedBrowserInstance = launched;
    if (typeof launched?.on === 'function') {
      launched.on('disconnected', () => {
        if (sharedBrowserInstance === launched) {
          sharedBrowserInstance = null;
          sharedBrowserPromise = null;
        }
      });
    }
    return launched;
  })();
  try { return { browser: await sharedBrowserPromise, owned: false }; } catch (error) {
    sharedBrowserPromise = null;
    sharedBrowserInstance = null;
    throw error;
  }
}

async function installRequestGuard(page, options = {}) {
  const lookup = options.lookupAddresses || lookupPublicAddresses;
  const cache = new Map();
  await page.setRequestInterception(true);
  page.on('request', async request => {
    const raw = request.url();
    let parsed;
    try { parsed = new URL(raw); } catch (_) {
      try { await request.abort('blockedbyclient'); } catch (_) {}
      return;
    }
    if (['data:', 'blob:', 'about:'].includes(parsed.protocol)) {
      try { await request.continue(); } catch (_) {}
      return;
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
      || (parsed.port && parsed.port !== '80' && parsed.port !== '443')) {
      try { await request.abort('blockedbyclient'); } catch (_) {}
      return;
    }
    if (AD_REQUEST_PATTERN.test(raw)) {
      try { await request.abort('blockedbyclient'); } catch (_) {}
      return;
    }
    try {
      if (!cache.has(parsed.hostname)) {
        cache.set(parsed.hostname, lookup(parsed.hostname));
      }
      await cache.get(parsed.hostname);
      if (['image', 'font', 'media'].includes(request.resourceType())) {
        await request.abort('blockedbyclient');
      } else {
        await request.continue();
      }
    } catch (_) {
      try { await request.abort('blockedbyclient'); } catch (_) {}
    }
  });
}

function challengeError(kind, diagnostics = null) {
  const error = new Error(kind
    ? 'The shortlink page is waiting for its ' + kind + ' challenge to be completed.'
    : 'The shortlink requires an on-page verification step.');
  error.code = 'PROVIDER_INTERACTION_REQUIRED';
  error.challenge = kind || 'verification';
  if (diagnostics && typeof diagnostics === 'object') error.diagnostics = diagnostics;
  return error;
}

function makeSuccess(result, sourceUrl, via, provider = 'Indian Shortlinks') {
  return {
    status: 'SUCCESS',
    provider,
    sourceHost: new URL(sourceUrl).hostname,
    resolvedUrl: result.resolvedUrl,
    host: result.host || new URL(result.resolvedUrl).hostname,
    filename: result.filename || '',
    contentLength: Number(result.contentLength) || 0,
    contentType: String(result.contentType || ''),
    speedMbps: Number(result.speedMbps) || 0,
    verified: true,
    via,
  };
}

async function verifyCandidates(candidates, sourceUrl, options, attempted) {
  const verify = options.verifyDownload || verifyGeneratedDownloadUrl;
  const list = Array.isArray(candidates) ? candidates : [];
  let announcedCheck = false;
  for (const item of list) {
    const raw = typeof item === 'string' ? item : item && item.href;
    const href = normalizeHttpUrl(raw, sourceUrl);
    if (!href || attempted.has(href)) continue;
    attempted.add(href);
    if (!announcedCheck && typeof options.onProgress === 'function') {
      announcedCheck = true;
      try {
        options.onProgress({
          pct: 84,
          label: 'Checking File',
          status: 'Found a possible link — testing if it gives the real file...',
          quoteKey: 'speed_test',
        });
      } catch (_) {}
    }
    try {
      const result = await verify(href, {
        signal: options.signal,
        timeoutMs: Math.min(18000, Number(options.timeoutMs) || 45000),
        maxRedirects: 5,
      });
      if (result && result.verified === true && result.resolvedUrl) {
        return makeSuccess(result, sourceUrl, 'indian-shortlink-verified');
      }
    } catch (_) {
      // A failed candidate is not an error; the provider may publish another hop.
    }
  }
  return null;
}

async function tryRekoniseApi(sourceUrl, options = {}) {
  const parsed = new URL(sourceUrl);
  if (!isHostWithin(parsed.hostname, 'rekonise.com')) return [];
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return [];
  const apiUrl = 'https://api.rekonise.com/social-unlocks' + parsed.pathname;
  try {
    const response = await fetchImpl(apiUrl, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: options.signal,
    });
    if (!response.ok) return [];
    const payload = await response.json();
    return extractUrlsFromObject(payload);
  } catch (_) {
    return [];
  }
}

async function resolveWithBrowser(sourceUrl, options = {}, attempted = new Set()) {
  return runSerialized(async () => {
    activeBrowserUsers += 1;
    clearIdleBrowserTimer();
    let browser = null;
    let owned = false;
    let page;
    const networkCandidates = [];
    const timeoutMs = Math.max(5000, Math.min(60000, Number(options.timeoutMs) || 45000));
    const deadline = Date.now() + timeoutMs;
    const visited = new Set();
    let lastChallenge = '';
    let lastDiagnostics = null;
    try {
      const emitStep = payload => {
        try {
          if (typeof options.onProgress === 'function') options.onProgress(payload);
        } catch (_) {}
      };
      const sourceHost = new URL(sourceUrl).hostname;
      emitStep({
        pct: 40,
        label: 'Cloud Browser',
        status: `Opening ${sourceHost} inside clean cloud browser...`,
        quoteKey: 'shortlink',
      });
      ({ browser, owned } = await getBrowser(options));
      page = await browser.newPage();
      if (typeof page.setDefaultNavigationTimeout === 'function') page.setDefaultNavigationTimeout(Math.min(15000, timeoutMs));
      const host = sourceHost;
      const config = buildPageConfig(host);
      if (isGplinksFlowHost(host)) config.hookTimers = false;
      await page.evaluateOnNewDocument(installPageHooksInContext, config);
      await installRequestGuard(page, options);
      page.on('response', async response => {
        try {
          const request = response.request();
          const type = request.resourceType();
          const headers = response.headers ? response.headers() : {};
          const contentType = String(headers['content-type'] || '');
          if (!['xhr', 'fetch'].includes(type) && !/json/i.test(contentType)) return;
          if (Number(response.status()) >= 400) return;
          const text = await response.text();
          if (!text || text.length > 512000) return;
          let payload;
          try { payload = JSON.parse(text); } catch (_) { payload = null; }
          if (payload) networkCandidates.push(...extractUrlsFromObject(payload));
          else networkCandidates.push(...extractEmbeddedUrls(text));
        } catch (_) {}
      });

      let currentUrl = sourceUrl;
      await page.goto(currentUrl, { waitUntil: 'domcontentloaded', timeout: Math.min(20000, timeoutMs) });
      const maxBrowserSteps = Math.min(40, Math.max(10, Math.ceil(timeoutMs / 1000)));
      for (let step = 0; step < maxBrowserSteps && Date.now() < deadline; step += 1) {
        if (options.signal && options.signal.aborted) {
          const error = new Error('Resolution was cancelled.');
          error.code = 'REQUEST_ABORTED';
          throw error;
        }
        currentUrl = normalizeHttpUrl(page.url(), sourceUrl) || currentUrl;
        // Repeated polls of the same URL are expected on shortlink pages:
        // actions can update the form or publish a URL without navigation.
        visited.add(currentUrl);

        const pageHtml = await page.content().catch(() => '');
        const candidates = [
          ...extractDestinationFromUrl(currentUrl),
          ...extractPageCandidates(pageHtml, currentUrl),
          ...networkCandidates.splice(0),
        ];
        const success = await verifyCandidates(candidates, sourceUrl, options, attempted);
        if (success) return success;

        const action = await page.evaluate(runPageAutomationStep, buildPageConfig(new URL(currentUrl).hostname)).catch(() => ({ status: 'waiting' }));
        if (action && action.status === 'gplinks-step-required') {
          emitStep({
            pct: 52,
            label: 'GPLinks Step Required',
            status: 'GPLinks requires its own timed provider step. Complete it on the original provider page to continue.',
            quoteKey: 'shortlink',
          });
          throw createGplinksStepInteractionError(action);
        }
        let currentHost = host;
        try { currentHost = new URL(currentUrl).hostname; } catch (_) {}
        if (action && action.mathSolved) {
          emitStep({
            pct: Math.min(72, 48 + step * 2),
            label: 'Solved Check',
            status: `Solved simple math check on ${currentHost}, waiting for next button...`,
            quoteKey: 'shortlink',
          });
        } else if (action && action.status === 'clicked') {
          const btnText = String(action.label || '').replace(/\s+/g, ' ').trim().slice(0, 32);
          emitStep({
            pct: Math.min(76, 52 + step * 2),
            label: 'Clicking Step',
            status: btnText
              ? `Clicked "${btnText}" button on ${currentHost}...`
              : `Clicked unlock button on ${currentHost}, moving ahead...`,
            quoteKey: 'shortlink',
          });
        } else if (action && action.status === 'challenge') {
          emitStep({
            pct: Math.min(70, 50 + step * 2),
            label: 'Checking Page',
            status: `Checking verification prompt on ${currentHost}...`,
            quoteKey: 'shortlink',
          });
        } else {
          emitStep({
            pct: Math.min(72, 45 + step * 2),
            label: 'Waiting Timer',
            status: `Waiting for page timer on ${currentHost} to unlock the link button...`,
            quoteKey: 'shortlink',
          });
        }
        if (action && action.diagnostics) {
          lastDiagnostics = {
            ...action.diagnostics,
            browserStep: step + 1,
            candidatesChecked: candidates.length,
            lastAction: {
              status: String(action.status || 'waiting').slice(0, 24),
              label: String(action.label || '').slice(0, 90),
            },
          };
        }
        if (action && action.url) {
          const next = normalizeHttpUrl(action.url, currentUrl);
          if (next && isIndianShortlinkSourceUrl(next) && !visited.has(next)) {
            let nextHost = currentHost;
            try { nextHost = new URL(next).hostname; } catch (_) {}
            emitStep({
              pct: Math.min(78, 56 + step * 2),
              label: 'Next Page',
              status: `Opening next shortlink page (${nextHost})...`,
              quoteKey: 'shortlink',
            });
            try {
              await page.goto(next, { waitUntil: 'domcontentloaded', timeout: Math.min(15000, Math.max(3000, deadline - Date.now())) });
              continue;
            } catch (_) {}
          }
          const actionSuccess = await verifyCandidates([next], sourceUrl, options, attempted);
          if (actionSuccess) return actionSuccess;
        }
        if (action && action.status === 'challenge') lastChallenge = action.challenge || lastChallenge;
        else if (action && (action.tokenReady || action.mathSolved)) lastChallenge = '';
        else if (action && action.status === 'waiting') lastChallenge = '';

        // Allow page JS, XHR/fetch handlers, timer callbacks and mutation observers to run.
        await new Promise(resolve => setTimeout(resolve, 700));
        const afterWaitUrl = normalizeHttpUrl(page.url(), sourceUrl);
        if (afterWaitUrl && afterWaitUrl !== currentUrl) {
          currentUrl = afterWaitUrl;
          continue;
        }
      }

      if (lastChallenge) throw challengeError(lastChallenge, lastDiagnostics);
      const error = new Error('The supported shortlink page did not publish a verified direct download URL.');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      if (lastDiagnostics && typeof lastDiagnostics === 'object') {
        error.diagnostics = lastDiagnostics;
      }
      throw error;
    } catch (error) {
      if (error && error.code) throw error;
      if (Date.now() >= deadline) {
        const timeout = new Error('The shortlink browser check timed out.');
        timeout.code = 'REQUEST_TIMEOUT';
        throw timeout;
      }
      const failure = new Error('The shortlink page could not be loaded by the browser resolver.');
      failure.code = 'INDIAN_SHORTLINK_BROWSER_ERROR';
      failure.cause = error;
      throw failure;
    } finally {
      activeBrowserUsers = Math.max(0, activeBrowserUsers - 1);
      if (page) await page.close().catch(() => {});
      if (owned && browser && typeof browser.close === 'function') await browser.close().catch(() => {});
      else scheduleIdleBrowserClose();
    }
  });
}

async function resolveIndianShortlink(rawUrl, options = {}) {
  const sourceUrl = normalizeHttpUrl(rawUrl);
  if (!sourceUrl || !isIndianShortlinkSourceUrl(sourceUrl)) {
    const error = new Error('This URL is not in the configured Indian/global shortlink provider list.');
    error.code = 'INDIAN_SHORTLINK_UNSUPPORTED_URL';
    throw error;
  }

  const emitStep = payload => {
    try {
      if (typeof options.onProgress === 'function') options.onProgress(payload);
    } catch (_) {}
  };
  const sourceHost = new URL(sourceUrl).hostname;
  emitStep({
    pct: 22,
    label: 'Opening Shortlink',
    status: `Opening ${sourceHost} link and checking where it goes...`,
    quoteKey: 'connecting',
  });

  const attempted = new Set();
  const directCandidates = extractDestinationFromUrl(sourceUrl);
  const directSuccess = await verifyCandidates(directCandidates, sourceUrl, options, attempted);
  if (directSuccess) return directSuccess;

  if (/rekonise\.com$/i.test(sourceHost)) {
    emitStep({
      pct: 36,
      label: 'Checking Unlock',
      status: 'Checking unlock link on Rekonise...',
      quoteKey: 'shortlink',
    });
  }
  const apiCandidates = await tryRekoniseApi(sourceUrl, options);
  const apiSuccess = await verifyCandidates(apiCandidates, sourceUrl, options, attempted);
  if (apiSuccess) return apiSuccess;

  const requestPage = options.requestPage || requestHtmlPage;
  let browserEntryUrl = sourceUrl;
  try {
    let staticUrl = sourceUrl;
    const seenStatic = new Set();
    for (let hop = 0; hop < 3 && !seenStatic.has(staticUrl); hop += 1) {
      seenStatic.add(staticUrl);
      let hopHost = sourceHost;
      try { hopHost = new URL(staticUrl).hostname; } catch (_) {}
      if (hop > 0) {
        emitStep({
          pct: 34,
          label: 'Following Page',
          status: `Opening next page (${hopHost}) to look for the destination link...`,
          quoteKey: 'shortlink',
        });
      }
      const response = await requestPage(staticUrl, {
        timeoutMs: 12000,
        maxBytes: 1_500_000,
        signal: options.signal,
      });
      if (/go-link|invisibleCaptchaShortlink/i.test(String(response && response.body || ''))) {
        emitStep({
          pct: 48,
          label: 'Passing Step',
          status: `Passing shortlink waiting form on ${hopHost}...`,
          quoteKey: 'shortlink',
        });
      }
      const adlinkflySuccess = await resolveAdlinkflyForm(staticUrl, response, {
        ...options,
        requestPage,
      });
      if (adlinkflySuccess) {
        return makeSuccess(adlinkflySuccess, sourceUrl, 'adlinkfly-form-post', 'AdLinkFly');
      }
      const candidates = extractPageCandidates(response && response.body, staticUrl);
      const staticSuccess = await verifyCandidates(candidates, sourceUrl, options, attempted);
      if (staticSuccess) return staticSuccess;

      const gplinksFlow = inspectGplinksStepFlow(
        response && (response.url || response.finalUrl) || staticUrl,
        response && response.body
      );
      if (gplinksFlow && gplinksFlow.requiresStepFlow) {
        emitStep({
          pct: 52,
          label: 'GPLinks Step Required',
          status: 'GPLinks requires its own timed provider step. Complete it on the original provider page to continue.',
          quoteKey: 'shortlink',
        });
        throw createGplinksStepInteractionError(gplinksFlow);
      }

      const nextHop = candidates.find(item =>
        item && item.href && !seenStatic.has(item.href) && isIndianShortlinkSourceUrl(item.href)
      );
      if (!nextHop) break;
      staticUrl = nextHop.href;
      browserEntryUrl = staticUrl;
    }
  } catch (error) {
    if (error && ['PROVIDER_INTERACTION_REQUIRED', 'REQUEST_ABORTED'].includes(error.code)) {
      throw error;
    }
    // Browser execution is the fallback for JS-only providers and changed markup.
  }

  if (options.allowBrowser === false) {
    const error = new Error('This shortlink requires headless Chrome and has been handed off to the Render background worker.');
    error.code = 'BROWSER_WORKER_REQUIRED';
    throw error;
  }

  return resolveWithBrowser(browserEntryUrl, options, attempted);
}

function resetBrowserForTests() {
  clearIdleBrowserTimer();
  activeBrowserUsers = 0;
  sharedBrowserInstance = null;
  sharedBrowserPromise = null;
  browserQueue = Promise.resolve();
}

module.exports = {
  INDIAN_SHORTLINK_HOSTS,
  SITE_RULES,
  isIndianShortlinkHost,
  isIndianShortlinkSourceUrl,
  getIndianShortlinkSupportedDomains,
  getConfiguredShortlinkDomains,
  normalizeHttpUrl,
  extractDestinationFromUrl,
  extractEmbeddedUrls,
  extractUrlsFromObject,
  extractPageCandidates,
  solveMathChallenge,
  solveDigitOrderChallenge,
  classifyChallengeFromHtml,
  buildPageConfig,
  installPageHooksInContext,
  runPageAutomationStep,
  resolveIndianShortlink,
  getBrowser,
  resetBrowserForTests,
};
