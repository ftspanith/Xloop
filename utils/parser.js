// ═══════════════════════════════════════════════════════════════════════════
// utils/parser.js  ─ v7 ULTRA
// Central Intelligent Parser — the brain of the entire pipeline.
// v6 changes: stronger junk skip, season-range detection, numeric title
// protection, release-group trailer stripper, O→0 S-tag normalization,
// IMAX/Edition strip, channel-hub junk pattern, batch list detection.
// v7 changes:
//   • Year-in-title guard: "2001: A Space Odyssey" / "1917" / "2010" preserved
//   • BD50/BD25 → source='BluRay', normalizeQuality → '1080p' (not 'HD')
//   • inferLanguageFromPlatform: added Kannada, Bengali, Punjabi, Gujarati, Odia
//   • detectContentType: 20+ new anime titles added to keyword list
//   • detectContentType: Kannada "Sandalwood" OTT keywords added
//   • extractSize: handles comma-formatted thousands ("1,234 MB")
//   • normalizeQuality: BD50/BD25 without resolution → '1080p' instead of 'HD'
//   • cleanTitleForApi: CamelCase split now guards acronyms (2+ caps = no split)
//   • cleanTitleForApi: website watermark strip improved (handles .sbs .xyz .tv)
//   • File size to MB exported (toMB already existed, now also toBytes)
//   • LANG_MAP: added Santali, Maithili, Konkani, Dogri (India official langs)
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const { stripTrailingRipperTag, normalizeReleaseFilename } = require('./filename-normalizer');

// ─── EMOJI STRIP ─────────────────────────────────────────────────────────────
function stripEmojis(str) {
  if (!str) return '';
  const norm = str.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  return norm
    .replace(/(\u00a9|\u00ae|[\u2000-\u2dff\u3200-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g,'')
    .replace(/\u3000/g, ' ')
    .replace(/[\u{1F000}-\u{1FFFF}]/gu,'')
    .replace(/[\u{2600}-\u{27BF}]/gu,'')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufe0f\u20e3]/g,'')
    .normalize('NFC')
    .trim();
}

// ─── QUALITY ─────────────────────────────────────────────────────────────────
function normalizeQuality(str) {
  if (!str) return 'HD';
  const s = String(str).toUpperCase();
  // Keep optical-disc source tiers distinct from WEB-DL resolution-only tiers.
  const isRemux = /\bREMUX\b/.test(s);
  const isBluRay = /\b(?:BLU[.\s_-]?RAY|BD[.\s_-]?(?:25|50|RIP)|BRRIP)\b/.test(s) || isRemux;
  const is8K = /(?:4320P|7680X4320|(?<![A-Z0-9])8K\b)/.test(s);
  const is4K = /(?:2160P|3840X2160|(?<![A-Z0-9])4K\b|\bUHD\b)/.test(s);
  if (isBluRay) {
    const resolution = is8K ? '8K ' : is4K ? '4K ' : '';
    return resolution + (isRemux ? 'BluRay REMUX' : 'BluRay');
  }
  if (is8K) return '8K';
  if (is4K) return '4K';
  if (/(?:1440P|2560X1440|(?<![A-Z0-9])2K\b|\bQHD\b)/.test(s)) return '1440p';
  if (/(?:1080P|1920X1080)/.test(s)) return '1080p';
  if (/(?:720P|1280X720)/.test(s)) return '720p';
  if (/(?:576P|720X576)/.test(s)) return '576p';
  if (/(?:540P|960X540)/.test(s)) return '540p';
  if (/(?:480P|854X480|720X480)/.test(s)) return '480p';
  if (/(?:360P|640X360)/.test(s)) return '360p';
  if (/(?:240P|426X240)/.test(s)) return '240p';
  if (/\b(?:SD|CAMRip)\b/.test(s)) return 'SD';
  return 'HD';
}

function extractSize(str) {
  if (str == null) return '';
  // Strip URLs before scanning so random link hashes ("9MBoJQsY9M") never look like file sizes.
  const value = String(str).replace(/[\u00a0]/g, ' ').replace(/https?:\/\/\S+/gi, ' ');
  // Decimal/binary units, comma decimals, grouped thousands, and spaced
  // thousands (some Telegram captions use "1 200 MB").
  // Negative lookbehind prevents splitting inside multi-digit integers; channel glues ("DDP.5.1.192Kb")
  // are rejected in the loop below, while preserving dot-separated release sizes ("Movie.1080p.5.75GB.mkv").
  const SIZE_RE = /(?<!\d)((?:\d{1,3}(?:[ ,]\d{3})+|\d+)(?:[.,]\d+)?)\s*(TB|GB|MB|KB|TiB|GiB|MiB|KiB)\b(?!\s*(?:\/s|-s|ps|its?|s\b))/gi;
  const BITRATE_BEFORE_K_RE = /(?:~|\b(?:DDP?|DD\+|AC-?3|EAC-?3|DTS(?:-?HD)?|AAC(?:-LC)?|TrueHD|FLAC|Atmos|Opus|H\.?26[456]|HEVC|AVC|x26[456]|Video\s*:|Audio\s*:)\b[^\n]{0,50})$/i;
  let best = '';
  let bestScore = -1;
  for (const match of value.matchAll(SIZE_RE)) {
    const rawAmt = match[1];
    const rawUnit = match[2];
    const upperUnit = rawUnit.toUpperCase().replace(/IB$/, 'B');
    const prefix = value.slice(Math.max(0, match.index - 50), match.index);
    const hasExplicitSizeLabel = /(?:^|[\s|├└┌┠─:])(?:File\s*)?Size\s*[:=\-]\s*$/i.test(prefix);

    // Reject channel+dot glues ("DDP.5.1.192Kb" -> "1.192", "DDP.5.1 448 kb")
    if (/(?<!\d)[1257]\.$/.test(prefix) && (/^[01][.,]\d{2,3}$/.test(rawAmt) || /^\d\s+\d{3}$/.test(rawAmt))) {
      continue;
    }
    if (/^\d\s+\d{3}$/.test(rawAmt) && /\b(?:DDP?|AAC|AC3|DTS|TrueHD|Atmos)\b/i.test(prefix)) {
      continue;
    }
    // Reject abbreviated bitrates without /s (e.g. "~7395Kb", "DDP.5.1.192Kb", "448Kb", "~6.10 Mb")
    if (upperUnit === 'KB' && !hasExplicitSizeLabel && BITRATE_BEFORE_K_RE.test(prefix)) {
      continue;
    }

    let amount = rawAmt.replace(/\s/g, '');
    if (amount.includes(',')) {
      if (!amount.includes('.') && /,\d{1,2}$/.test(amount)) amount = amount.replace(',', '.');
      else amount = amount.replace(/,/g, '');
    }
    const candidate = amount + upperUnit;
    // Rank explicit "Size :" labels > TB/GB/MB file sizes > valid non-bitrate KB
    const score = (hasExplicitSizeLabel ? 10 : 0) + (upperUnit === 'KB' ? 1 : 3);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Guard stored MongoDB/JSON size values against stale bitrate or URL-hash bugs
 * (e.g. "7395KB", "448KB", "1.192KB", "6.10Mb", "9MB") by re-extracting from
 * filename/rawTitle when a stored size is corrupted or suspicious for a video file.
 */
function sanitizeExtractedSize(storedSize, filename = '', rawTitle = '') {
  const raw = String(storedSize || '').replace(/\u00a0/g, ' ').trim();
  const reExtracted = extractSize(filename) || extractSize(rawTitle) || '';
  if (!raw) return reExtracted;

  const normalizedStored = raw.replace(/\s+/g, '');
  if (/\b(?:kbps|mbps|gbps|kb\/s|mb\/s|kb-s)\b/i.test(normalizedStored)) return reExtracted;
  // Mixed-case "6.10Mb" / "34.5Mb" / "7395Kb" from earlier un-normalized fallback regexes
  if (/[0-9][KMG]b$/i.test(normalizedStored) && !/[0-9](?:TB|GB|MB|KB)$/i.test(normalizedStored) || /[0-9](?:Kb|Mb|Gb|Tb)$/.test(normalizedStored)) {
    return reExtracted;
  }

  const ctx = [filename, rawTitle].filter(Boolean).join(' ');
  const isSubtitle = /\.(?:srt|ass|vtt|sub)\b|\bsubs?(?:titles?)?\b/i.test(ctx);
  const isTinyMedia = /\.(?:mp3|flac|aac|ac3|eac3|m4a|wav)\b|\b(?:audio|ost|soundtrack|glimpse|sample|trailer|teaser)\b/i.test(ctx);
  const isFullVideoRelease = /\.(?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b|\b(?:4320p|2160p|1440p|1080p|720p|4K|UHD|BluRay|REMUX|WEB[-\s]?DL|WEBRip|S\d{1,2})\b/i.test(ctx);

  // If the stored size is KB on a non-subtitle release, only trust it if extractSize(filename) agrees
  if (!isSubtitle && /[0-9]KB$/i.test(normalizedStored)) {
    if (reExtracted && reExtracted.toUpperCase() === normalizedStored.toUpperCase()) return reExtracted;
    return reExtracted && !/KB$/i.test(reExtracted) ? reExtracted : '';
  }

  // Sub-40MB stored value on a 720p/1080p/4K full release (e.g. URL-slug "9MB") is stale if new parser disagrees
  if (isFullVideoRelease && !isSubtitle && !isTinyMedia) {
    const mbM = normalizedStored.match(/^([\d.]+)MB$/i);
    if (mbM && parseFloat(mbM[1]) < 40) {
      if (reExtracted && reExtracted.toUpperCase() === normalizedStored.toUpperCase()) return reExtracted;
      return reExtracted || '';
    }
  }
  return normalizedStored;
}

// ─── STREAMING URL// ─── STREAMING URL// ─── STREAMING URL → TITLE SLUG ──────────────────────────────────────────────
function extractTitleFromStreamingUrl(url) {
  if (!url) return '';
  const patterns = [
    { re: /\/movie\/watch-([a-z0-9-]+?)-(?:movie|show)-online/i, g: 1 },
    { re: /\/(?:movie|show|series|episodes|episode|title)\/([a-z][a-z0-9-]{3,50})(?:\/|$)/i, g: 1 },
    { re: /\/(?:watch|details)\/([a-z][a-z0-9-]{3,50})-\d+/i, g: 1 },
  ];
  for (const { re, g } of patterns) {
    const m = url.match(re);
    if (m && m[g] && !/^\d+$/.test(m[g]) && m[g].length > 3) {
      const slug = m[g]
        .replace(/-/g,' ')
        .replace(/\b(the|a|an|of|in|on|at|to|for|and|or|but)\b/gi, w=>w.toLowerCase())
        .replace(/\b\w/g, c=>c.toUpperCase())
        .trim();
      if (slug.length >= 3) return slug;
    }
  }
  return '';
}

// Provider families are matched by their actual registrable host labels, not
// by a substring anywhere in the URL. This accepts new subdomains and TLD
// rotations without accidentally allowing "notgdflix.example.com".
const TRUSTED_DRIVENEXT_DOMAINS = new Set(['drivenext.cfd', 'drivenext.store']);

const PROVIDER_FAMILIES = {
  gdflix: 'GDFlix', gdlink: 'GDFlix',
  hubcloud: 'HubCloud', drivehub: 'HubCloud',
  tmbcloud: 'TMBCloud',
  filepress: 'FilePress', fpgo: 'FilePress',
  filebee: 'FileBee',
  drivenext: 'DriveNext',
  appdrive: 'AppDrive',
};

function getProviderDomain(value) {
  try {
    const raw = String(value || '').trim();
    const hostname = (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
      ? new URL(raw).hostname
      : raw.split(/[\/:?#]/, 1)[0]).toLowerCase().replace(/^www\./, '');
    if (hostname === 'itsfriday.apexes.workers.dev') {
      return { brand: 'itsfriday', category: 'ItsFriday', domain: hostname };
    }
    const labels = hostname.split('.').filter(Boolean);
    if (labels.length < 2) return null;
    // Explicit regional suffixes only; don't trust lookalike domains.
    const compoundSuffixes = new Set([
      'co.in', 'com.in', 'net.in', 'co.uk', 'org.uk', 'com.au', 'net.au',
      'co.nz', 'com.sg', 'com.my', 'com.ph', 'com.pk', 'com.bd', 'com.ng',
      'co.za', 'com.br', 'com.mx', 'com.tr', 'com.tw', 'com.hk', 'co.id',
      'com.vn', 'co.kr',
    ]);
    const compound = compoundSuffixes.has(labels.slice(-2).join('.'));
    const brandIndex = labels.length - (compound ? 3 : 2);
    if (brandIndex < 0) return null;
    const brand = labels[brandIndex];
    const category = PROVIDER_FAMILIES[brand];
    if (!category) return null;
    const domain = labels.slice(brandIndex).join('.');
    // DriveNext uses provider-specific routing subdomains such as dl1.drivenext.cfd.
    // Accept only observed/approved DriveNext roots; do not classify arbitrary lookalikes.
    if (brand === 'drivenext' && !TRUSTED_DRIVENEXT_DOMAINS.has(domain)) return null;
    return { brand, category, domain };
  } catch (_) {
    return null;
  }
}

function isKnownProviderHost(value) {
  return !!getProviderDomain(value);
}

// Keep the repository's existing canonical domains stable. Only genuinely new
// TLD rotations fall back to a default host, while mirror subdomains collapse
// to the same root domain that older imports already used.
const KNOWN_PROVIDER_DOMAINS = new Set([
  'gdflix.dev', 'gdflix.to', 'gdflix.one', 'gdflix.link', 'gdflix.net',
  'gdflix.dad', 'gdflix.cfd', 'gdflix.io', 'gdlink.dev',
  'hubcloud.foo', 'hubcloud.one', 'hubcloud.art', 'hubcloud.cx',
  'hubcloud.lol', 'hubcloud.bz', 'hubcloud.club', 'hubcloud.in',
  'hubcloud.to', 'hubcloud.work', 'hubcloud.zone', 'hubcloud.dev',
  'hubcloud.me', 'hubcloud.best', 'hubcloud.ist', 'hubcloud.mov',
  'itsfriday.apexes.workers.dev',
  'drivehub.dev', 'drivehub.to', 'drivehub.in', 'drivehub.online',
  'tmbcloud.dev', 'tmbcloud.online', 'tmbcloud.lol',
  'filepress.baby',
  'drivenext.cfd', 'drivenext.store',
  'appdrive.info', 'appdrive.pro', 'appdrive.me', 'appdrive.fit',
]);

function normalizeGdflixUrl(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    const provider = getProviderDomain(parsed.hostname);
    if (!provider) return value;
    if (provider.brand === 'drivenext') {
      // Preserve DriveNext routing hosts (for example dl1.drivenext.cfd).
      // The subdomain is part of the provider URL and must not be collapsed.
      parsed.hostname = parsed.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
    } else if (provider.brand === 'filepress' || provider.brand === 'fpgo' || provider.brand === 'filebee') {
      // Canonical live base domain for all FilePress / FPGo / FileBee links
      parsed.hostname = 'rt.filepress.baby';
    } else if (provider.brand === 'hubcloud' && provider.domain === 'hubcloud.mov') {
      // New .mov source alias maps to the established canonical HubCloud host.
      parsed.hostname = 'hubcloud.one';
    } else if (KNOWN_PROVIDER_DOMAINS.has(provider.domain)) {
      parsed.hostname = provider.domain;
    } else if (provider.brand === 'gdflix' || provider.brand === 'gdlink') {
      parsed.hostname = 'gdflix.dev';
    } else if (provider.brand === 'hubcloud' || provider.brand === 'drivehub') {
      parsed.hostname = 'hubcloud.one';
    } else if (provider.brand === 'tmbcloud') {
      parsed.hostname = 'tmbcloud.dev';
    } else {
      parsed.hostname = provider.domain;
    }
    return parsed.toString();
  } catch (_) {
    return value;
  }
}
// ─── URL CLASSIFIER ──────────────────────────────────────────────────────────
const DIRECT_RE = [
  /gdflix\.(dev|to|one|link|net|dad|cfd|io)/i, /gdlink\.dev/i,
  /hubcloud\.(foo|one|art|cx|lol|bz|club|in|to|work|zone|dev|me|best|ist|mov)/i,
  /itsfriday\.apexes\.workers\.dev/i,
  /drivehub\.(dev|to|in|online)/i,
  /filepress\./i, /fpgo\./i,
  /dtflix\.ink/i, /dotflix\.wtf/i,
  /tmbcloud\.(dev|online|lol)/i,
  /files\.catbox\.moe/i,
  /filebee\./i, /drivenext\./i, /appdrive\./i,
  /streamtape\.(com|co)/i, /mixdrop\.(co|to|ag)/i,
  /dood\.(la|so|pm|to|watch|re)/i, /buzzheavier\.com/i,
  /pixeldrain\.com\/u\//i, /1fichier\.com/i,
];
const SHORTLINK_RE = [
  /(?:^|[/.])(?:gdtot|extralink|neolinks|gtlinks)\./i,
  /oyy\./i,/ouo\./i,/gplinks\./i,/softurl\./i,/arolinks\./i,/vplink\./i,
  /anyshorturl\./i,/droplink\./i,/mdisk\./i,/terabox/i,/1024tera\./i,
  /bit\.ly/i,/tinyurl\./i,/rb\.gy/i,/t\.ly/i,/cutt\.ly/i,
  /linkvertise\./i,/adf\.ly/i,/short\.io/i,/rebrand\.ly/i,
  /shrinkme\./i,/earnload\./i,/iir\.ai/i,/kglinks\./i,/linksace\./i,
  /dl\.fliprs\./i,/techyjagran\./i,/safelinking\./i,/iiv\.li/i,
  /urlo\.cc/i,/go2share\./i,/oke\.io/i,/linksly\./i,/shrink\./i,
  /reviewsbuddy\./i,/nowshorturl\./i,/nanolinks\./i,/tnshort\./i,
  /minifyurls\./i,/urllinkshort\./i,/shorturl\./i,/shrt\.me/i,
];
const PASTE_RE = [
  /paste\.rs/i,/pastebin\.com/i,/telegra\.ph/i,/graph\.org/i,
  /katb\.in/i,/justpaste\.it/i,/rentry\.co/i,/hastebin\./i,
];
const IGNORE_RE = [
  /t\.me\//i,/telegram\.me\//i,
  /youtube\.com/i,/youtu\.be/i,/yt\.be/i,/youtube-nocookie\.com/i,
  /image\.tmdb\.org/i,/m\.media-amazon\.com/i,
  /hotstar/i,/jiohotstar\./i,/jiocinema\./i,
  /primevideo\./i,/netflix\./i,/play\.google\./i,
  /mxplayer\./i,/etvwin/i,/zee5\./i,
  /aha\.(video|in|com)/i,/sonyliv\./i,
  /tentkotta\./i,/sunnxt\./i,/sun\.nxt/i,/tv\.apple\./i,/apple\.com\/.*movie/i,
  /hoichoi\./i,/manoramamax\./i,/chaupal\./i,/shemaroo/i,/voot\./i,/hungama\./i,/lionsgate/i,/stage\.in/i,
  /x\.com/i,/twitter\.com/i,/instagram\.com/i,/facebook\.com/i,
  /encrypted-tbn0\.gstatic\.com/i,/i\.ibb\.co/i,/iili\.io/i,
  /occ-0-\d+-\d+\./i,/img\d*\.hotstar\.com/i,/i\.slow\.pics/i,
  /photo\.chelpbot\.me/i,/akamaized\.net/i,/cloudfront\.net/i,
  /vflix\./i, /vifix\./i, /dtflix\./i, /dotflix\./i,
  /\.(jpg|jpeg|png|webp|gif|svg)(\?.*)?$/i,
];

function classifyUrl(url) {
  if (!url) return 'Ignore';
  const rawUrl = String(url).trim();
  // Explicit file evidence must win over generic /assets and /uploads deny rules.
  // Some CDNs intentionally serve video files from those path prefixes.
  if (/\.(?:mkv|mp4|avi|zip|rar|m2ts|ts|mov)(?:$|[?#])/i.test(rawUrl)) return 'Direct';
  const knownProvider = getProviderDomain(rawUrl);
  if (knownProvider) return knownProvider.category;
  // These file hosts were previously captured by broad promotional-domain filters.
  if (/^https?:\/\/(?:www\.)?(?:dtflix\.ink|dotflix\.wtf)(?:[/:?#]|$)/i.test(rawUrl)) return 'DTFlix';
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'gofile.io' && /^\/d\/[a-z0-9]{5,}/i.test(parsed.pathname)) return 'Download';
    if (host === 'drive.google.com' && parsed.pathname === '/uc' && parsed.searchParams.has('id')) return 'Download';
    if (/^cdn\./i.test(host) && parsed.pathname !== '/' && parsed.pathname.length > 1) return 'Download';
  } catch (_) {}
  if (IGNORE_RE.some(r=>r.test(rawUrl)))    return 'Ignore';
  if (/mediainfo|media\.info|mfinfo/i.test(url)) return 'Ignore';
  if (PASTE_RE.some(r=>r.test(url)))     return 'Paste';
  if (SHORTLINK_RE.some(r=>r.test(url))) return 'Shortlink';
  if (/gdflix\.|gdlink\.dev/i.test(url))              return 'GDFlix';
  if (/hubcloud\.|drivehub\./i.test(url))           return 'HubCloud';
  if (/filepress\.|fpgo\./i.test(url))              return 'FilePress';
  if (/tmbcloud\./i.test(url))                      return 'TMBCloud';
  if (/drivenext\./i.test(url))                     return 'DriveNext';
  if (/appdrive\./i.test(url))                      return 'AppDrive';
  if (/dtflix\.ink|dotflix\.wtf/i.test(url))        return 'DTFlix';
  if (/filebee\./i.test(url))                       return 'FileBee';
  if (/streamtape\.(com|co)/i.test(url))            return 'StreamTape';
  if (/mixdrop\.(co|to|ag)/i.test(url))             return 'MixDrop';
  if (/dood\.(la|so|pm|to|watch|re)/i.test(url))   return 'DoodStream';
  if (/buzzheavier\.com/i.test(url))                return 'BuzzHeavier';
  if (/pixeldrain\.com\/u\//i.test(url))            return 'PixelDrain';
  if (/1fichier\.com/i.test(url))                   return '1Fichier';
  if (/files\.catbox\.moe/i.test(url))              return 'CatBox';
  if (DIRECT_RE.some(r=>r.test(url)))   return 'Direct';
  if (/\/(file|download|d|dl|f)\/[a-zA-Z0-9_\-]{4,}/i.test(url)) return 'Direct';
  if (/\.(mkv|mp4|avi|zip|rar|m2ts|ts|mov)(\?.*)?$/i.test(url))  return 'Direct';
  return 'Download';
}
function detectHost(url) {
  const c = classifyUrl(url);
  return (c==='Ignore'||c==='Paste'||c==='Download') ? 'Download' : c;
}

// Parse one explicitly numbered audio-track row. A generic DUAL/MULTI marker
// is deliberately not enough evidence to invent track details.
function parseExplicitAudioTrackLine(line) {
  const value = String(line || '').trim();
  // Never misclassify release filenames or multi-movie numbered list lines
  // (e.g. "96.2018...mkv", "1. MARK ANTHONY (2023) TAMIL DTS 5.1 14.5 GB") as audio track rows.
  if (/[.~](?:mkv|mp4|avi|zip|rar|iso|mov|ts|m2ts|tar|7z)\b/i.test(value)) return null;
  if (/\b(?:4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|8K|4K|UHD|WEB[.\s_-]?DL|WEBDL|WEBRip|Blu[.\s_-]?Ray|BDRip|BRRip|HDRip|HDTV|REMUX|x26[45]|H[.\s]?26[45]|HEVC|AVC|AV1|S\d{1,2}(?:E\d{1,3})?)\b/i.test(value)) return null;
  if (/\((?:19|20)\d{2}\)|\b(?:19|20)\d{2}\b.*\b\d+(?:[.,]\d+)?\s*(?:TB|GB|GiB|MB|MiB)\b|\b(?:FULL\s+MOVIE|ESUB|MSUB)\b/i.test(value)) return null;
  if (/\b\d+(?:[.,]\d+)?\s*(?:TB|GB|GiB|MB|MiB)\b/i.test(value)) return null;

  const match = value.match(/^(?:AUDIO\s+)?TRACK\s*#?\s*(\d{1,2})\s*[:.)\-]\s*(.+)$/i)
    || value.match(/^(?:#\s*)?(\d{1,2})\s*[\-.)|:]\s+(.+)$/i);
  if (!match) return null;

  const payload = match[2].trim();
  const codec = extractAudio(payload);
  if (!codec) return null;

  const channels = detectAudioChannels(payload) || '';
  const languages = [...new Set((detectAllLanguages(payload) || []).filter(language => language && language !== 'Multi'))];
  // Codec alone is too weak: require an explicit channel layout or one language.
  if (!channels && languages.length !== 1) return null;
  return {
    codec,
    channels,
    language: languages.length === 1 ? languages[0] : '',
  };
}

function isAudioTrackSectionHeader(line) {
  return /^AUDIO\s+TRACKS?\b(?:\s*\(\s*\d+\s*\))?\s*[:=-]?\s*$/i.test(String(line || '').trim());
}

// ─── METADATA LINE DETECTOR ───────────────────────────────────────────────────
// Shared helper: matches standalone codec/platform/version/rating/episode-range
// header lines that carry NO real movie title (must have no year and no media ext).
const TECH_HEADER_RE = /^(?:#?(?:(?:[2-9]\d{2}|1\d{3}|2\d{3}|4\d{3})p|4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|8K|4K|2K|UHD|QHD|FHD|HD|SD|AV1|HEVC|AVC|VP9|VP8|H\.?26[456]|x26[456]|HDR10\+|HDR10P|HDR10DV|HDR10|HDR|SDR|DV|DoVi|HLG|REMUX|REPACK|PROPER|AI|UPSCALED?|HYBRID|OPEN\s*MATTE|OPENMATTE|REMASTERED|REMASTARED|UNTOUCHED|UNCENSORED|RAW|UNDEKHA|VERSIONS?|WEB[-\s]?DL|WEBDL|WEBRip|Blu[-\s]?Ray|BDRip|BRRip|HDRip|HDTV|CBR|VBR|\d+\s*-?\s*bit|10\+|DDP?\+?(?:\d\.\d)?|AAC(?:\d\.\d)?|AC3|DTS|FLAC|Atmos|TrueHD|ESub|MSub|PRINTS?|VIDEO|AUDIO|HIGH|HIGHER|LOWER|AMZN|NF|DSNP|HS|ZEE5|SUNNXT|SNXT|JIOHS|ARTL|HMAX|HOTSTAR|APPLETV|ATVP|GPLAY|BCORE|PMTP|ETVWIN|AHA|MGMP|MGM\+?|CR|CRUNCHYROLL|TVNZ|SS|SLV|SONY|CRKL|PCOK|DPLS|JIOCINEMA|TATAPLAY|DISCOVERY\+?|DSCV\+?|BCINEET|SNPL|HTSR|TVING|STAGE|UK|US|IN|AU|CA|JP|KR|NZ|Telugu|Tamil|Hindi|Malayalam|Kannada|English|Bengali|Marathi|Punjabi|Multi|Dual|and|or)|[&+|\/\-–—.,:#()⌛✨🙃♥⚡]+)$/i;
const UNAMBIGUOUS_SINGLE_TECH_RE = /^#?(?:AV1|HEVC|AVC|HDR10\+|HDR10P|HDR10DV|HDR10|REMUX|REMASTERED|REMASTARED|UNTOUCHED|UNCENSORED|VERSIONS?|AMZN|NF|DSNP|SUNNXT|SNXT|JIOHS|ETVWIN|ATVP|GPLAY|BCORE|MGMP|HMAX|CRUNCHYROLL|WEBDL|WEB[-\s]?DL|WEBRip|BluRay|HDRip|CBR|VBR|(?:[2-9]\d{2}|1\d{3}|2\d{3}|4\d{3})p|4320p|2160p|1440p|1080p|720p|480p|UHD|4K|8K)$/i;

function isTechOrHeaderOnly(value) {
  const s = stripEmojis(String(value || '')).trim();
  if (!s) return false;
  if (/\.(?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar)\b/i.test(s)) return false;
  if (/\b(?:19|20)\d{2}\b/.test(s)) return false;
  // Standalone age rating badge ("18+", "16+", "A+") or bitrate notice ("Higher_Bitrate -", "12AM 4K Video Bitrate is high")
  if (/^(?:18\+|16\+|13\+|R18|A\+|U\/A\s*\d*\+?)\s*$/i.test(s)) return true;
  if (/\bBitrate\b/i.test(s) && s.length < 80) return true;
  // Standalone IMAX / aspect / pack / container banners ("1.43 IMAX VERSION!!", "1.43 VERSION", "GD PACK", "Zip:-", "HUBCLOUD UPLINKS", "{25 EPISODES}")
  if (/^(?:\d+(?:\.\d+)?(?::\d+)?\s+)?(?:IMAX\s+|OPEN\s*MATTE\s+)?VERSIONS?!*$/i.test(s)) return true;
  if (/^(?:GD|HC|TMB|FP|GDFLIX|HUBCLOUD|TMBCLOUD|FILEPRESS)\s+(?:PACK|LINKS?|UPLINKS?|SiNGLE\s+FiLES)\b/i.test(s)) return true;
  if (/^(?:Zip|Rar|Tar)\s*[:-]*$/i.test(s)) return true;
  if (/^\{?\s*(?:\d+|All)\s+Episodes?\s*\}?(?:\s*\[\s*[\d.,]+\s*[KMGT]i?B\s*\])?$/i.test(s)) return true;
  if (/^(?:MA|CR|AMZN|NF|JHS|DSNP|ZEE5|ETV|MGMP|AHA|SUNNXT|SNXT|DSCV\+?)\s+(?:WEB[-\s]?DL|WEBRip|HDRip|HDTV|BRRip|BDRip|REMUX)\b/i.test(s)) return true;
  // Season/episode-range-only headers ("S01 EP (01-03)", "EP16 - 20", "S01E05-08", "S01E09-12")
  if (/^(?:S\d{1,2}\s*)?E\d{1,3}(?:\s*[-–]\s*E?\d{1,3})+\s*$/i.test(s)) return true;
  if (/^(?:S\d{1,2}\s*)?(?:EP?|EPISODES?)\.?\s*(?:\d{1,3}|\(\s*\d{1,3}\s*[-–]\s*\d{1,3}\s*\))(?:\s*[-–to]+\s*\d{1,3})?\s*$/i.test(s)) return true;
  if (/^S\d{1,2}\s*[-–]?\s*\(\s*E?\d{1,3}\s*[-–]\s*E?\d{1,3}\s*\)\s*$/i.test(s)) return true;
  // Token-exhaustion check for multi-token tech/platform/version headers ("AV1 HDR 10+", "REMUX AI 4K", "AMZN UK", "AMZN HEVC & AV1", "iT WEB-DL [4K]", "#HS Version Raw & Undekha")
  const normalizedHdr = s
    .replace(/[_]/g, ' ')
    .replace(/\bWEB[-\s]?DL\b/gi, 'WEBDL')
    .replace(/\bWEB[-\s]?Rip\b/gi, 'WEBRip')
    .replace(/\bBlu[-\s]?Ray\b/gi, 'BluRay');
  const tokens = normalizedHdr.replace(/(?<=[A-Za-z0-9#])[-–+|\/,&]+(?=[A-Za-z0-9#])/g, ' ').split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  let wordTokens = 0;
  for (const tok of tokens) {
    const cleanedTok = tok.replace(/^[\(\[,.:;!?'"⌛✨🙃♥⚡]+|[\)\],.:;!?'"\-–—⌛✨🙃♥⚡]+$/g, '');
    if (!cleanedTok) continue;
    // Match exact case-sensitive "iT" (iTunes) only alongside other tech tokens, never "It"
    if (cleanedTok !== 'iT' && !TECH_HEADER_RE.test(cleanedTok)) return false;
    if (!/^(?:&|and|or|\+)$/i.test(cleanedTok)) wordTokens++;
  }
  if (wordTokens === 0) return false;
  if (wordTokens === 1) return UNAMBIGUOUS_SINGLE_TECH_RE.test(tokens.join(''));
  return true;
}

// Merge broken mid-filename line wraps ("Idli.Kadai...WEB-\nDL.DDP5.1...mkv", "...JIOH\nS.WEB-DL...mkv", "...H.264\nBeAsT.mkv")
function mergeBrokenFilenameLines(rawLines) {
  const input = Array.isArray(rawLines) ? [...rawLines] : [];
  const out = [];
  for (let i = 0; i < input.length; i++) {
    let cur = input[i];
    const a = String(cur || '').trim();
    if (i + 1 < input.length && a && !/^https?:\/\//i.test(a) &&
        !/[.~](?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b/i.test(a) &&
        !/\b\d+(?:\.\d+)?\s*(?:TB|GB|MB|KB)\s*\]?\s*$/i.test(a) &&
        (/\.(?:19|20)\d{2}\.|[\s.(](?:19|20)\d{2}[)\s.]?|\b(?:8K|4320p|2160p|1440p|1080p|720p|540p|480p)\b/i.test(a))) {
      const b = String(input[i + 1] || '').trim();
      const bStartsQualCont = /^(?:\d{3,4}p|4K|8K|UHD|WEB[-\s]?DL|WEBRip|BluRay|HDR|HEVC|AVC)\b/i.test(b);
      const bHasCont = b && !/^https?:\/\//i.test(b) && !/\b(?:19|20)\d{2}\b/.test(b) &&
        (/[.~](?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b/i.test(b) || /\[\s*\d+(?:\.\d+)?\s*(?:TB|GB|MB)\s*\]/i.test(b) || /\bk?bps\b/i.test(b)) &&
        (/[-.]$/.test(a) || bStartsQualCont || /\b(?:JIOH|WEB|DD|AA|H26|HEV|X26)$/i.test(a) || /^(?:DL|S\.WEB|P\d|\d+\.\d+|AHA\.WEB|H\.?26[45]|HEVC|AVC|AAC|DDP|DTS)/i.test(b) || /^[A-Za-z0-9._~()-]{1,28}\.(?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b/i.test(b));
      if (bHasCont) {
        const directJoin = /[-.]$/.test(a) || /^[.\-_]/.test(b) || /\b(?:JIOH|WEB|DD|AA|H26|HEV|X26)$/i.test(a) || /^(?:DL|S\.WEB|P\d|\d+\.\d+)/i.test(b);
        cur = directJoin ? (a + b) : (a + ' ' + b);
        i++;
      }
    }
    out.push(cur);
  }
  return out;
}

// Detect sequential numbered list lines ("31.PANCHANTANTRAM", "1. MARK ANTHONY", "2. JAILER")
// so batch list indices can be stripped without touching genuine numeric titles ("3.BHK", "4.Idiots").
function hasSequentialListNumbers(lines) {
  const nums = [];
  for (const line of lines || []) {
    const s = stripEmojis(String(line || '')).trim();
    if (!s || /^https?:\/\//i.test(s) || /^(?:19|20)\d{2}\./.test(s)) continue;
    if (parseExplicitAudioTrackLine(s)) continue;
    const m = s.match(/^(\d{1,3})\.(?=\s*[A-Za-z])/);
    if (m) nums.push(parseInt(m[1], 10));
  }
  const uniq = [...new Set(nums)].sort((a, b) => a - b);
  if (uniq.length < 2) return false;
  for (let i = 0; i < uniq.length - 1; i++) {
    if (uniq[i + 1] - uniq[i] === 1) return true;
  }
  return uniq.length >= 3 && (uniq[uniq.length - 1] - uniq[0]) <= uniq.length * 3;
}

// Returns true for lines that are channel/format headers, NOT real title/filename lines
function isMetadataLine(line) {
  const metadataText = String(line || '').trim();
  if (/^(?:Runtime|Run\s*time|Duration|Length|Aspect\s*Ratio|Screen\s*Ratio|AR|CBFC|Censor(?:ship)?|Certificate|Certification|Format)(?:\s*[:=]\s*|\s+)\S/i.test(metadataText)) return true;
  const rawS = (line || '').trim();
  if (!rawS) return false;
  const s = rawS.replace(/^[\s•●▸►‣▪▫◆×\-–—*]+/, '').trim();
  if (!s) return false;
  if (isTechOrHeaderOnly(s)) return true;
  if (/\bFILMOGRAPHY\b/i.test(stripEmojis(s)) && !/[.~](?:mkv|mp4|avi|zip|rar|tar|7z|iso)\b/i.test(s)) return true;
  if (/^(?:AMZN|NF|PFLIX|DSNP|JHS|HS|ZEE5|AHA|SUNNXT|SNXT|MMAX|ETV|ATVP|HMAX)\s+(?:WEB[-\s]?DL|WEBRip|HDTV|REMUX|HEVC|AVC|4K|UHD)\s*[~–—:\-|]\s*\S+/i.test(stripEmojis(s).trim()) && !/\b(?:19|20)\d{2}\b/.test(s) && !/[.~](?:mkv|mp4|avi|zip|rar|tar|7z|iso)\b/i.test(s)) return true;
  if (/^(?:Direct|Free|Fast)\s+Download(?:\s+\d+)?(?:\s+Premium\s+Direct\s+Links.*)?$/i.test(stripEmojis(s).trim())) return true;
  if (/^Check\s+Out\s+(?:New\s+)?Post\b/i.test(stripEmojis(s).trim())) return true;
  if (/^NOW\s+WITH\s+.*\b(?:AUDIO|VIDEO|4K|8K|1080p|2160p|AMZN|NF|DSNP|JHS|HDR|ATMOS)\b/i.test(stripEmojis(s).trim())) return true;
  if (/^(?:GBR|US|UK|JPN|HK|TAIWAN(?:ESE)?|KOREAN|GERMAN|ITALIAN|FRENCH)?\s*(?:REMASTERED|REMASTARED|RESTORED|EXTENDED|COLLECTORS?)(?:\s+(?:Blu[-\s]?Ray|UHD|REMUX|1080p|2160p|720p|Cut|Edition|AVC|HEVC|H\.?26[45]|VC-?1|DDP?|AAC|DV|HDR\d*\+?))+$/i.test(stripEmojis(s).trim())) return true;
  if (/^(?:OPEN\s+(?:LINKS?\s+)?IN\s+(?:CHROME|BROWSER|BRAVE|FIREFOX|SAFARI|MX\s*PLAYER|VLC))\b/i.test(s)) return true;
  if (/^(?:Use\s+in\s+(?:VLC|MX\s*Player|NSPlayer|Playify)|Open\s+links?\s+in\s+)/i.test(s)) return true;
  if (/^(?:For\s+)?Those\s+Who\s+Watch\s+Untouched\s+Version\b/i.test(stripEmojis(s).trim())) return true;
  if (/^(?:Telly|ShiNobi|SP|ALiEN|JeRi|LRTX|MSD4K|Ospreay|Rahul4K|NaMovies|TeluguDrives)\s+Exclusive\b/i.test(stripEmojis(s).trim())) return true;
  if (/^All\s+titles\s+(?:are\s+)?Included\b/i.test(stripEmojis(s).trim())) return true;
  if (/^(?:zip|rar|tar|packs?|folders?)\s*$/i.test(s)) return true;
  if (/^#?DUMP\s*$/i.test(s)) return true;
  if (isAudioTrackSectionHeader(s) || parseExplicitAudioTrackLine(s)) return true;
  // Pure hashtag-only lines: '#NF_WEBDL #MULTI_AUDIO'
  if (/^(#[A-Za-z0-9_]+(?:\s+#[A-Za-z0-9_]+)*)\s*$/.test(s)) return true;
  // Mixed bullet+hashtag: '~.  #DUAL_AUDIO'
  if (/^[~\-•*._\s]+#[A-Za-z0-9_]+/i.test(s) && !/\.(mkv|mp4|avi|zip|tar)\b/i.test(s)) return true;
  // Section headers: 'DRIVE LINKS:', 'TELEGRAM FILES:'
  if (/^(DRIVE\s+LINKS?|TELEGRAM\s+FILES?|HEVC\s*$|AVC\s*$)\s*[:#]?/i.test(s)) return true;
  // Runtime, aspect ratio, MediaInfo and CBFC certification metadata lines
  if (/^(?:Overall\s*Bitrate|HDR\s*Profile|Profile|Frame\s*Rate|Bit\s*Depth|Chroma\s*Subsampling|Scan\s*Type|Color\s*(?:Primaries|Space)|Writing\s*Library|Encoding\s*Settings|Codec\s*ID|Commercial\s*Name|Bitrate|Resolution|Encoder|Encoded\s*By)\s*[:=]/i.test(s)) return true;
  if (/^(?:Run\s*time|Runtime|Duration|Length|Aspect\s*Ratio|Screen\s*Ratio|AR|CBFC(?:\s+Rating)?|Censor(?:ship)?|Certificate|Certification)\s*[:=]/i.test(s)) return true;
  if (/^[├└│┌]/.test(s) || /^(?:Selected\s*Tracks|Tracks|\d+\s+(?:Video|Audio|Subtitle)\s+Tracks?)\s*:/i.test(s)) return true;
  if (/^(?:Muxed|Source|Original|Encoded|Video|Audio)\s*File\s*[:\-–]*\s*$/i.test(s)) return true;
  if (/^(?:Video|Audio|Subtitles?|User|General|Encoded\s*date)\s*[:=]\s*\S/i.test(s) && !/[.~](?:mkv|mp4|avi|zip|rar|tar|7z|iso)\b/i.test(s)) return true;
  if (/^(?:Repack|Proper|Nuke|Fix|Update)\s*reason\s*:/i.test(s)) return true;
  if (/^#?REQUESTED\b|^LINK\s+BY\b|^(?:Audio\s+Credit|Credits?)\s*[~:-]|^(?:Part|Season|Episode|Episodes|Ep)\.?\s*[-]?\s*\d[\d\s\-&to+,]*Added\b|^Post\s+Updated\b|^DSCV\+?\s+WEB[-\s]?DL\b/i.test(stripEmojis(s).trim())) return true;
  if (/^\{\s*\d+\s+Episodes?\s*\}/i.test(s) || /^(?:All|\d+)\s+Episodes?\s*$/i.test(s)) return true;
  if (/^[A-Z0-9 .&'-]{3,40}\s+PRESENT'?S\s*$/i.test(stripEmojis(s).trim())) return true;
  if (/^(?:Transferred|Checks|Transferring|Elapsed\s*time)\s*:/i.test(s) || /^\*\s+.+:\d{1,3}%\s*\/\s*[\d.,]+\s*[KMGT]i?B\b/i.test(s)) return true;
  if (/^PVT\s*[-–:]\s*/i.test(s) || /^(?:BLU[MP]?RAY|BLURAY)\s+(?:REMUX|DISC|RIP)\b/i.test(s)) return true;
  if (/^S\d{1,2}\s*[-–:]\s*Complete\b/i.test(s)) return true;
  if (/^(?:AHA|SIMPLY\s*SOUTH|NETFLIX|AMAZON\s*PRIME|PRIME\s*VIDEO|HOTSTAR|ZEE5|SUN\s*NXT|JIO\s*HOTSTAR)\s+Version\s*!*$/i.test(s)) return true;
  if (/^ONLY\s+(?:TELUGU|TAMIL|HINDI|MALAYALAM|KANNADA|ENGLISH|BENGALI|MARATHI|PUNJABI)\b[!.\s]*$/i.test(s)) return true;
  if (/^#(?:Exclusive|Update|Request|Original|Untouched|Remux|Hybrid)\b/i.test(s)) return true;
  // Size / File Size lines
  if (/^(?:File\s*)?Size\s*[:].*/i.test(s) && /\d/.test(s)) return true;
  // Quality metadata: 'Quality: 2160p DV HDR'
  if (/^Quality\s*:/i.test(s) && s.length < 80) return true;
  // Audio track detail lines
  if (/^(Audio\s*:|#?(Hindi|Tamil|Telugu|Malayalam|Kannada|Bengali|English)\s*:)/i.test(s)) return true;
  if (/^(?:AUD|VID|SUB)\s*\|/i.test(s)) return true;
  // Anchor both alternatives so bitrate substrings inside "[Hindi DD 2.0 @224Kbps].mkv" never match!
  if (/^@\s*\d+\s*(?:kbps|kb\/s|kbit\/s|kb)\b/i.test(s)) return true;
  // Subtitle/NOTE lines
  if (/^Subtitles?\s*:/i.test(s)) return true;
  if (/^NOTE[:\s-]/i.test(s) && s.length < 200) return true;
  // Named link labels (Telegram text_link entities: sit between filename and URL)
  if (/^(GDFLIX|HubCloud|FilePress|TMBCloud|DTFlix|DriveNext|FileBee|PixelDrain|StreamTape|MixDrop|DoodStream|BuzzHeavier|CatBox|1Fichier|mnmcloud)$/i.test(s)) return true;
  if (/^(Cloud\s+Link|index\s+Link|Drive\s+Link|Backup\s+Link|Direct\s+Link|Main\s+Link|Alt\.?\s+Link|Mirror\s+Link|Fast\s+Link)(?:\s*\d+)?(?:\s*\[\s*[\d.,]+\s*[KMGT]i?B\s*\])?$/i.test(s)) return true;
  if (/^[\-\s]*(Download|Cloud|Drive|Backup|Mirror|Direct|Main|Alt)\s*[|\-\/]\s*(GDFLIX|HubCloud|FilePress|Drive|Cloud|Direct|Index)/i.test(s)) return true;
  if (/^\[?\s*(?:PACK|ZIP|RAR)\s*\]?\s*(?:HUBCLOUD|GDFLIX|TMBCLOUD|FILEPRESS|DTFLIX|GDLINK|DRIVEHUB)(?:\s*[|\/\-]\s*(?:HUBCLOUD|GDFLIX|TMBCLOUD|FILEPRESS|DTFLIX|GDLINK|DRIVEHUB|CLOUD|DIRECT|MIRROR|BACKUP|INDEX))*\s*$/i.test(s)) return true;
  // Expandable section headers
  if (/^(SHOTS?|MEDIAINFO|SCREENSHOTS?|SAMPLE|PREVIEW|TRAILER)\s*$/i.test(s)) return true;
  // Credit/ripped-by lines
  if (/^(Ripped\s+By|Encoded\s+By|Uploaded\s+By|Credits?\s+To|Source\s+Info)\s*[:\-]/i.test(s)) return true;
  if (/^@[A-Za-z0-9_]{3,}$/.test(s)) return true;
  // Click Here / Join etc.
  if (/^(CLICK\s+HERE|JOIN\s+NOW|CREDITS?\s*:?|SUBSCRIBE|BACKUP\s+CHANNEL)\s*$/i.test(s)) return true;
  // Quality-only format lines
  if (/^(DOLBY\s+VISION|SDR|HLG|HDR|AVC|HEVC)\b/i.test(s) && !/[.~](?:mkv|mp4|avi|zip|tar)\b/i.test(s) && s.length < 60) return true;
  return false;
}

// ─── LINK LABEL DETECTOR ─────────────────────────────────────────────────────
// Named link labels appear between filename and URL in Telegram text_link messages
function isLinkLabel(line) {
  const s = (line || '').trim().replace(/^[\s•●▸►‣▪▫◆×\-–—*⚡]+/, '').trim();
  if (!s || s.length > 100) return false;
  if (/^(GDFLIX|HubCloud|FilePress|TMBCloud|DTFlix|DriveNext|FileBee|PixelDrain|StreamTape|MixDrop|DoodStream|BuzzHeavier|CatBox|1Fichier|mnmcloud|GoFile|TeraBox|MegaUp|MNMCloud|GDLink|DriveHub)$/i.test(s)) return true;
  if (/^\[?\s*(?:PACK|ZIP|RAR)?\s*\]?\s*(?:HUBCLOUD|GDFLIX|TMBCLOUD|FILEPRESS|DTFLIX|GDLINK|DRIVEHUB|EXTRALINK|GKYFILE)(?:\s*[|\/\-]\s*(?:HUBCLOUD|GDFLIX|TMBCLOUD|FILEPRESS|DTFLIX|GDLINK|DRIVEHUB|EXTRALINK|GKYFILE|CLOUD|DIRECT|MIRROR|BACKUP|INDEX|GCLOUD))*\s*\]?$/i.test(s)) return true;
  if (/^[\-\s]*(Download|Cloud|Drive|Backup|Mirror|Direct|Main|Alt)\s*[|\-\/]\s*\S+$/i.test(s)) return true;
  if (/^(Cloud|index|Drive|Backup|Mirror|Direct|Main|Alt|Fast|Slow)\s+(Link|Download|DL)(?:\s*\d+)?$/i.test(s)) return true;
  if (/^(SHOTS?|MEDIAINFO|SCREENSHOTS?|SAMPLE|PREVIEW)$/i.test(s)) return true;
  // "Links", "Link 1", "Part 1", "Mirror 1" etc. with optional number — purely navigational
  if (/^(?:Link|Links|Mirror|Mirrors|Part|Parts|Backup|Download|Direct)\s*\d*\s*[-:]?\s*$/i.test(s)) return true;
  // "Amazon Prime", "Prime Video", "Netflix" etc. alone on a line — not a movie title
  if (/^(?:Amazon\s*Prime(?:\s*Video)?|Prime\s*Video|Netflix|Disney\s*\+?|Apple\s*TV\s*\+?|JioCinema|JioHotstar|SonyLiv|Zee5|Aha|Hotstar|MX\s*Player|Voot|EtvWin)\s*[-:•|]?\s*$/i.test(s)) return true;
  return false;
}

// ─── LANGUAGE ────────────────────────────────────────────────────────────────
const LANG_MAP = [
  { name:'Telugu', re:/(?:\b|(?<=\W|^))(telugu|tel|tl|తెలుగు)(?:\b|(?=\W|$))/i },
  { name:'Tamil', re:/(?:\b|(?<=\W|^))(tamil|tam|tk|தமிழ்)(?:\b|(?=\W|$))/i },
  { name:'Hindi', re:/(?:\b|(?<=\W|^))(hindi|hin|हिन्दी|हिंदी)(?:\b|(?=\W|$))/i },
  { name:'Malayalam', re:/(?:\b|(?<=\W|^))(malayalam|mal|ml|മലയാളം)(?:\b|(?=\W|$))/i },
  { name:'Kannada', re:/(?:\b|(?<=\W|^))(kannada|kan|kn|ಕನ್ನಡ)(?:\b|(?=\W|$))/i },
  { name:'Bengali', re:/(?:\b|(?<=\W|^))(bengali|ben|bang|bn|বাংলা)(?:\b|(?=\W|$))/i },
  { name:'English', re:/(?:\b|(?<=\W|^))(english|eng)(?:\b|(?=\W|$))/i },
  { name:'Marathi', re:/(?:\b|(?<=\W|^))(marathi|mar|मराठी)(?:\b|(?=\W|$))/i },
  { name:'Punjabi', re:/(?:\b|(?<=\W|^))(punjabi|pun|pan|ਪੰਜਾਬੀ)(?:\b|(?=\W|$))/i },
  { name:'Japanese', re:/(?:\b|(?<=\W|^))(japanese|jpn|jap)(?:\b|(?=\W|$))/i },
  { name:'Korean', re:/(?:\b|(?<=\W|^))(korean|kor)(?:\b|(?=\W|$))/i },
  { name:'Chinese', re:/(?:\b|(?<=\W|^))(chinese|chi|zho|mandarin|cantonese)(?:\b|(?=\W|$))/i },
  { name:'Arabic', re:/(?:\b|(?<=\W|^))(arabic|ara|عربي|عربى)(?:\b|(?=\W|$))/i },
  { name:'Turkish', re:/(?:\b|(?<=\W|^))(turkish|tur)(?:\b|(?=\W|$))/i },
  { name:'Spanish', re:/(?:\b|(?<=\W|^))(spanish|spa)(?:\b|(?=\W|$))/i },
  { name:'French', re:/(?:\b|(?<=\W|^))(french|fre|fra)(?:\b|(?=\W|$))/i },
  { name:'German', re:/(?:\b|(?<=\W|^))(german|ger|deu)(?:\b|(?=\W|$))/i },
  { name:'Portuguese', re:/(?:\b|(?<=\W|^))(portuguese|por)(?:\b|(?=\W|$))/i },
  { name:'Russian', re:/(?:\b|(?<=\W|^))(russian|rus)(?:\b|(?=\W|$))/i },
  { name:'Italian', re:/(?:\b|(?<=\W|^))(italian|ita)(?:\b|(?=\W|$))/i },
  { name:'Dutch', re:/(?:\b|(?<=\W|^))(dutch|nld|dut)(?:\b|(?=\W|$))/i },
  { name:'Polish', re:/(?:\b|(?<=\W|^))(polish|pol)(?:\b|(?=\W|$))/i },
  { name:'Thai', re:/(?:\b|(?<=\W|^))(thai|tha)(?:\b|(?=\W|$))/i },
  { name:'Vietnamese', re:/(?:\b|(?<=\W|^))(vietnamese|vie)(?:\b|(?=\W|$))/i },
  { name:'Indonesian', re:/(?:\b|(?<=\W|^))(indonesian|ind|bahasa)(?:\b|(?=\W|$))/i },
  { name:'Malay', re:/(?:\b|(?<=\W|^))(malay|msa)(?:\b|(?=\W|$))/i },
  { name:'Filipino', re:/(?:\b|(?<=\W|^))(filipino|tagalog|tgl)(?:\b|(?=\W|$))/i },
  { name:'Persian', re:/(?:\b|(?<=\W|^))(persian|farsi|fas|per)(?:\b|(?=\W|$))/i },
  { name:'Hebrew', re:/(?:\b|(?<=\W|^))(hebrew|heb)(?:\b|(?=\W|$))/i },
  { name:'Greek', re:/(?:\b|(?<=\W|^))(greek|ell|gre)(?:\b|(?=\W|$))/i },
  { name:'Ukrainian', re:/(?:\b|(?<=\W|^))(ukrainian|ukr)(?:\b|(?=\W|$))/i },
  { name:'Urdu', re:/(?:\b|(?<=\W|^))(urdu|urd|اردو)(?:\b|(?=\W|$))/i },
  { name:'Nepali', re:/(?:\b|(?<=\W|^))(nepali|nep)(?:\b|(?=\W|$))/i },
  { name:'Sinhala', re:/(?:\b|(?<=\W|^))(sinhala|sin)(?:\b|(?=\W|$))/i },
  { name:'Gujarati', re:/(?:\b|(?<=\W|^))(gujarati|guj|ગુજરાતી)(?:\b|(?=\W|$))/i },
  { name:'Odia', re:/(?:\b|(?<=\W|^))(odia|oriya|ori|ଓଡ଼ିଆ)(?:\b|(?=\W|$))/i },
  { name:'Assamese', re:/(?:\b|(?<=\W|^))(assamese|asm|অসমীয়া)(?:\b|(?=\W|$))/i },
  { name:'Bhojpuri', re:/(?:\b|(?<=\W|^))(bhojpuri|bho)(?:\b|(?=\W|$))/i },
  { name:'Swedish', re:/(?:\b|(?<=\W|^))(swedish|swe)(?:\b|(?=\W|$))/i },
  { name:'Norwegian', re:/(?:\b|(?<=\W|^))(norwegian|nor)(?:\b|(?=\W|$))/i },
  { name:'Danish', re:/(?:\b|(?<=\W|^))(danish|dan)(?:\b|(?=\W|$))/i },
  { name:'Finnish', re:/(?:\b|(?<=\W|^))(finnish|fin)(?:\b|(?=\W|$))/i },
  { name:'Czech', re:/(?:\b|(?<=\W|^))(czech|ces|cze)(?:\b|(?=\W|$))/i },
  { name:'Hungarian', re:/(?:\b|(?<=\W|^))(hungarian|hun)(?:\b|(?=\W|$))/i },
  { name:'Romanian', re:/(?:\b|(?<=\W|^))(romanian|ron|rum)(?:\b|(?=\W|$))/i },
  { name:'Bulgarian', re:/(?:\b|(?<=\W|^))(bulgarian|bul)(?:\b|(?=\W|$))/i },
  { name:'Croatian', re:/(?:\b|(?<=\W|^))(croatian|hrv)(?:\b|(?=\W|$))/i },
  { name:'Serbian', re:/(?:\b|(?<=\W|^))(serbian|srp)(?:\b|(?=\W|$))/i },
  { name:'Swahili', re:/(?:\b|(?<=\W|^))(swahili|swa)(?:\b|(?=\W|$))/i },
  { name:'Multi', re:/(?:\b|(?<=\W|^))(multi(?:[.\-_]?audio)?|tri[.\-_]?audio)(?:\b|(?=\W|$))/i },
  // v7: Added four Indian official languages
  { name:'Santali',  re:/(?:\b|(?<=\W|^))(santali|sat|ᱥᱟᱱᱛᱟᱲᱤ)(?:\b|(?=\W|$))/i },
  { name:'Maithili', re:/(?:\b|(?<=\W|^))(maithili|mai|मैथिली)(?:\b|(?=\W|$))/i },
  { name:'Konkani',  re:/(?:\b|(?<=\W|^))(konkani|kok|कोंकणी)(?:\b|(?=\W|$))/i },
  { name:'Dogri',    re:/(?:\b|(?<=\W|^))(dogri|doi|डोगरी)(?:\b|(?=\W|$))/i },
];
const CHAN_LANG = [
  {re:/telugu|tg4u|tollywood/i, lang:'Telugu'},
  {re:/tamil|kollywood/i,       lang:'Tamil'},
  {re:/hindi|bolly/i,           lang:'Hindi'},
  {re:/mallu|malayalam/i,       lang:'Malayalam'},
  {re:/kannada|sandalwood/i,    lang:'Kannada'},
  {re:/anime|manga|jpn/i,       lang:'Japanese'},
  {re:/korean|kdrama/i,         lang:'Korean'},
  {re:/spanish|espanol|latino/i, lang:'Spanish'},
  {re:/portuguese|brasileiro/i, lang:'Portuguese'},
  {re:/russian/i,               lang:'Russian'},
];

function detectAllLanguages(str) {
  if (!str) return [];
  const found = new Set();
  for (const {name,re} of LANG_MAP) if (re.test(str)) found.add(name);
  // Bracket notation
  const brackets = str.match(/[\[({]([A-Za-z]+(?:[-+\/, ][A-Za-z]+)+)[\])}]/g)||[];
  for (const b of brackets) {
    for (const part of b.slice(1,-1).split(/[-+\/,\s]+/)) {
      for (const {name,re} of LANG_MAP) if (re.test(part.trim())) found.add(name);
    }
  }
  // Channel/hashtag tags
  for (const tag of (str.match(/#[A-Za-z]+|@[A-Za-z0-9_]+/g)||[])) {
    for (const {re,lang} of CHAN_LANG) if (re.test(tag)) found.add(lang);
  }
  return Array.from(found);
}


// Normalize language names before classifying the number of actual audio languages.
// "Multi"/"Dual" are labels, not languages; they never inflate the language count.
function normalizeLanguageList(values) {
  const raw = Array.isArray(values)
    ? values
    : String(values || '').split(/[,|+/&]|\band\b/i);
  const found = new Set();
  const specific = LANG_MAP.filter(entry => entry.name !== 'Multi');
  for (const value of raw) {
    const token = String(value || '').trim();
    if (!token) continue;
    for (const { name, re } of specific) {
      if (re.test(token)) found.add(name);
    }
  }
  return [...found];
}

function classifyLanguages(values, markerText = '') {
  const languages = normalizeLanguageList(values);
  const text = String(markerText || (Array.isArray(values) ? values.join(' ') : values) || '');
  const hasMultiMarker = /\b(?:multi(?:[.\s_-]?audio)?|tri[.\s_-]?audio)\b/i.test(text);
  const hasDualMarker = /\b(?:dual(?:[.\s_-]?audio)?|bilingual)\b/i.test(text);
  const languageType = hasMultiMarker || languages.length >= 3 ? 'Multi'
    : hasDualMarker || languages.length === 2 ? 'Dual'
    : languages.length === 1 ? 'Single' : '';
  return { languages, languageCount: languages.length, languageType };
}

function detectReleaseMetadata(text) {
  const value = String(text || '');
  const isRepack = /\b(?:RE[\s._-]?PACK|RE[\s._-]?RIP|RERIP)\b/i.test(value);
  const isProper = !isRepack && /\bPROPER\b/i.test(value);
  return {
    isRepack,
    releaseType: isRepack ? 'Repack' : isProper ? 'Proper' : 'Original',
  };
}

function extractAspectRatio(text) {
  const value = String(text || '');
  const ratio = '(?:1\\.(?:33|37|43|50|66|78|85|90)|2\\.(?:00|20|35|39|40|76)|16|4)\\s*:\\s*(?:1|9|3)';
  const labelled = value.match(new RegExp('(?:aspect[\\s._-]*ratio|screen[\\s._-]*ratio|\\bAR\\b)\\s*[:=\\-]?\\s*(' + ratio + ')', 'i'));
  const match = labelled || value.match(new RegExp('\\b(' + ratio + ')\\b', 'i'));
  return match ? match[1].replace(/\s+/g, '') : null;
}

function formatRuntimeMinutes(totalMinutes) {
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return '';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours ? (minutes ? hours + 'h ' + minutes + 'm' : hours + 'h') : totalMinutes + ' min';
}

function extractRuntime(text) {
  const value = String(text || '');
  const labelled = value.match(/(?:runtime|run[\s._-]*time|duration|length)\s*[:=\-]?\s*([^\n|]{1,40})/i);
  if (!labelled) return { runtimeMinutes: null, duration: '' };
  const raw = labelled[1].trim();
  let minutes = null;
  let match = raw.match(/^(\d{1,2})\s*h(?:ours?|rs?)?\s*(?:(\d{1,2})\s*m(?:in(?:utes?)?)?)?/i);
  if (match) minutes = Number(match[1]) * 60 + Number(match[2] || 0);
  if (minutes == null) {
    match = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (match) minutes = Number(match[1]) * 60 + Number(match[2]) + (match[3] ? Math.round(Number(match[3]) / 60) : 0);
  }
  if (minutes == null) {
    match = raw.match(/^(\d{2,3})\s*(?:m|min|mins|minutes)\b/i);
    if (match) minutes = Number(match[1]);
  }
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 1000) {
    return { runtimeMinutes: null, duration: '' };
  }
  return { runtimeMinutes: minutes, duration: formatRuntimeMinutes(minutes) };
}

function extractCertification(text) {
  const value = String(text || '');
  const match = value.match(/(?:CBFC(?:\s+Rating)?|CENSOR(?:SHIP)?|CERT(?:IFICATE|IFICATION)?|CERT\.)\s*[:=\-]?\s*(U\s*[\/.-]?\s*A|U\.?A\.?|U|A|S)(?:\s*[-( ]?\s*(7|13|16)\s*\+?\)?)?/i);
  if (!match) return null;
  const base = /^U\s*[\/.-]?\s*A$/i.test(match[1]) || /^U\.?A\.?$/i.test(match[1])
    ? 'U/A' : match[1].toUpperCase();
  return base + (match[2] ? ' ' + match[2] + '+' : '');
}

function extractMediaMetadata(text) {
  const value = String(text || '');
  const release = detectReleaseMetadata(value);
  const runtime = extractRuntime(value);
  return {
    ...release,
    isIMAX: /\bIMAX\b/i.test(value),
    aspectRatio: extractAspectRatio(value),
    runtimeMinutes: runtime.runtimeMinutes,
    duration: runtime.duration,
    certification: extractCertification(value),
  };
}

// ─── Platform/release-group → language inference ────────────────────────────
// Infers language from known OTT platform names and release group tags
// embedded in filenames where no explicit language word is present.
function inferLanguageFromPlatform(text) {
  if (!text) return '';
  // Telugu OTTs + rip groups
  if (/\b(SUNNXT|SUN\s*NXT|NaMovies|Benzmovies|TeluguDrives|MoviesWorld|Malli4U|AHA\s*Telugu|Aha\s*Telugu)\b/i.test(text)) return 'Telugu';
  // Tamil rip groups + OTTs
  if (/\b(TamilBlasters|Isaimini|Kuttymovies|TamilRockers|Movierulz|Tamilgun|Cinemavilla|Tamilyogi|TamilMV)\b/i.test(text)) return 'Tamil';
  // Malayalam OTT platforms + rip groups
  if (/\b(ManoramaMAX|ManoramaMax|EtvWin|SibiVision|MalayalamFull)\b/i.test(text)) return 'Malayalam';
  // v7: Kannada OTT/rip groups (Sandalwood)
  if (/\b(Sandalwood|KannadaRockers|KFI|Gandhadagudi|KannadaMovies|SUNNXT\s*Kannada)\b/i.test(text)) return 'Kannada';
  // v7: Bengali OTT/rip groups (Hoichoi, Addatimes)
  if (/\b(Hoichoi|AddaTimes|ZeeBangla|BongoBD|BanglaMV|BanglaHit)\b/i.test(text)) return 'Bengali';
  // v7: Punjabi platforms
  if (/\b(Chaupal|PunjabStream|OjasPlay|PunjabFilms)\b/i.test(text)) return 'Punjabi';
  // v7: Gujarati platforms
  if (/\b(ShemarooGujurati|GujaratiFilms|Oho\s*Gujarati)\b/i.test(text)) return 'Gujarati';
  // v7: Odia platforms
  if (/\b(OdiaFilms|OdiaCine|OdiaRockers)\b/i.test(text)) return 'Odia';
  return '';
}

function detectLanguage(str) {
  const langs = detectAllLanguages(str);
  if (!langs.length) return '';
  const spec = langs.filter(l=>l!=='Multi');
  return spec.length ? spec.join(', ') : 'Multi';
}

// ─── CODEC ───────────────────────────────────────────────────────────────────
function detectCodec(fn) {
  const s = String(fn || '').toUpperCase();
  if (/(?:\bVVC\b|\bH[ ._-]?266\b|\bX266\b|\bH266\b)/.test(s)) return 'VVC';
  if (/(?:\bAV1\b|AOMEDIA[._\s]VIDEO[._\s]1)/.test(s)) return 'AV1';
  if (/(?:\bVP9\b|V\.P9)/.test(s)) return 'VP9';
  if (/(?:\bVP8\b|V\.P8)/.test(s)) return 'VP8';
  // HEVC / H.265 — all common aliases
  if (/(?:\bHEVC\b|H[ ._-]?265|X265|\bH265\b|\b265\b(?=\.(?:MKV|MP4|AVI|MOV|M4V|TS)|\s|$))/.test(s)) return 'HEVC';
  // AVC / H.264 — canonical storage name is H.264 (cleaner/UI can display AVC)
  if (/(?:\bAVC\b|H[ ._-]?264|X264|\bH264\b|\b264\b(?=\.(?:MKV|MP4|AVI|MOV|M4V|TS)|\s|$))/.test(s)) return 'H.264';
  // MPEG variants
  if (/(?:MPEG[ ._-]?2|\bMPG2\b|\bMPEG2\b|\bM2V\b)/.test(s)) return 'MPEG-2';
  if (/(?:MPEG[ ._-]?4|\bMP4V\b|\bMPEG4\b)/.test(s)) return 'MPEG-4';
  // Mastering / legacy codecs
  if (/\bXVID\b/.test(s)) return 'Xvid';
  if (/\bDIVX\b/.test(s)) return 'DivX';
  if (/\bPRORES(?:\s?(?:422|4444)(?:\s?HQ)?)?\b/.test(s)) return 'ProRes';
  if (/\bTHEORA\b/.test(s)) return 'Theora';
  if (/(?:\bVC[ ._-]?1\b|\bWMV[39]\b)/.test(s)) return 'VC-1';
  if (/\bWMV\b/.test(s)) return 'WMV';
  if (/\bRV[34]\d\b/.test(s)) return 'RealVideo';
  if (/\bCINEFORM\b|\bCFHD\b/.test(s)) return 'CineForm';
  if (/\bDNXH[RD]\b/.test(s)) return 'DNxHR';
  if (/\bHAP\b/.test(s)) return 'HAP';
  return 'Other';
}

// ─── CONTAINER / FILE FORMAT ─────────────────────────────────────────────────
function detectContainer(filename) {
  const s = String(filename || '').toUpperCase();
  const ext = s.match(/\.(MKV|MP4|M4V|WEBM|AVI|MOV|M4P|MPEG|MPG|TS|M2TS|WMV|FLV|OGV|3GP|ISO)(?:$|[?#\s])/);
  if (ext) {
    const formats = { M4V: 'MP4', M4P: 'MP4', MPG: 'MPEG', M2TS: 'M2TS' };
    return formats[ext[1]] || ext[1];
  }
  if (/\bMATROSKA\b/.test(s)) return 'MKV';
  if (/\bWEBM\b/.test(s)) return 'WEBM';
  return null;
}

// ─── HDR / BIT DEPTH / CHANNELS ──────────────────────────────────────────────
function detectBitDepth(fn) {
  const s = String(fn || '').toUpperCase();
  const m = s.match(/(?:\b(8|10|12|14|16)\s*[- ]?BIT\b|\b(8|10|12|14|16)BIT\b)/);
  return m ? `${m[1] || m[2]}-bit` : null;
}

function detectAudioChannels(fn) {
  const raw = String(fn || '').toUpperCase();
  // Strip trailing container extension so extensions never interfere, then normalize codec-attached underscore channels (e.g. DD+5_1_192Kbps -> 5.1)
  const s = raw
    .replace(/\.(?:MKV|MP4|M4V|WEBM|AVI|MOV|TS|M2TS|ISO)$/i, '')
    .replace(/(?<=(?:DD[P+]?|DDPA|EAC3|AC3|DTS|AAC|FLAC|OPUS|TRUEHD|L?PCM|ATMOS)[.\s_\-]*\d)_([01])(?=\b|_)/g, '.$1');
  // Check immersive layouts before shorter prefixes (e.g. 5.1.2 before 5.1).
  const m = s.match(/(?<!\d)(11\.1\.8|9\.1\.8|9\.1\.6|9\.1\.4|7\.2\.4|7\.2\.2|7\.1\.8|7\.1\.6|7\.1\.4|7\.1\.2|5\.2\.4|5\.1\.6|5\.1\.4|5\.1\.2|3\.1\.2|7\.2|5\.2|7\.1|7\.0|6\.1|6\.0|5\.1|5\.0|4\.1|4\.0|3\.1|3\.0|2\.1|2\.0|1\.0)(?!\d)/);
  if (m) return m[1];
  if (/\b8CH\b/.test(s)) return '7.1';
  if (/\b6CH\b/.test(s)) return '5.1';
  if (/\b(?:STEREO|2CH)\b/.test(s)) return '2.0';
  if (/\b(?:MONO|1CH)\b/.test(s)) return '1.0';
  return null;
}

function detectHDR(fn) {
  const s = String(fn || '').toUpperCase();
  const hasDV = /\bDOLBY[\s._-]*VISION\b|\bDOVI\b|(?:^|[.\s_\-+|(\[])DV(?=$|[.\s_\-+|)\]])/.test(s);
  const hasHDR10Plus = /HDR10\+|HDR10P(?:LUS)?\b/.test(s);
  const hasHDR10 = !hasHDR10Plus && /\bHDR10\b/.test(s);
  const hasHDR = !hasHDR10Plus && !hasHDR10 && /\b(?:HDR|PQ)\b(?!\d)/.test(s);
  const hasHLG = /\bHLG\b/.test(s);
  const hasSDR = /\bSDR\b/.test(s);

  if (hasDV && hasHDR10Plus) return 'Dolby Vision + HDR10+';
  if (hasDV && hasHDR10)     return 'Dolby Vision + HDR10';
  if (hasDV && hasHDR)       return 'Dolby Vision + HDR';
  if (hasDV)                 return 'Dolby Vision';
  if (hasHDR10Plus)          return 'HDR10+';
  if (hasHDR10)              return 'HDR10';
  if (hasHDR)                return 'HDR';
  if (hasHLG)                return 'HLG';
  if (hasSDR)                return 'SDR';
  return null;
}

// ─── SOURCE ───────────────────────────────────────────────────────────────────
function stripMediaExtension(fn) {
  return String(fn || '').replace(/\.(?:MKV|MP4|M4V|WEBM|AVI|MOV|M4P|MPEG|MPG|TS|M2TS|WMV|FLV|OGV|3GP|ISO|ZIP|RAR|7Z)(?:$|[?#\s])/gi, '');
}

function detectSource(fn) {
  const s = stripMediaExtension(fn).toUpperCase();
  // Most specific disc/source labels must win when multiple tags are present.
  // Keep REMUX as 'REMUX' here for existing pipeline & video-format-detection contract.
  if (/\bREMUX\b/.test(s)) return 'REMUX';
  if (/\b(?:BLU[.\s_-]?RAY|BLURAY|BDRIP|BRRIP|BD[ ._-]?(?:25|50)|BDMV)\b/.test(s)) return 'BluRay';
  if (/\bDVD[.\s_-]?9\b/.test(s)) return 'DVD9';
  if (/\bDVD[.\s_-]?5\b/.test(s)) return 'DVD5';
  if (/\bWEB[.\s_-]?DL\b|\bWEBDL\b/.test(s)) return 'WEB-DL';
  if (/\bWEB[.\s_-]?RIP\b|\bWEBRIP\b/.test(s)) return 'WEBRip';
  if (/\bHDTV\b/.test(s)) return 'HDTV';
  if (/\bPDTV\b/.test(s)) return 'PDTV';
  if (/\bDSAT\b|\bSAT[._\s-]?RIP\b|\bSATRIP\b/.test(s)) return 'SATRip';
  if (/\bHDRIP\b|\bHD[.\s_-]?RIP\b/.test(s)) return 'HDRip';
  if (/\bDVDRIP\b|\bDVD\b/.test(s)) return 'DVD';
  if (/\bDVDSCR\b|\bDVD[._-]?SCR\b/.test(s)) return 'DVDScr';
  if (/\bHDCAM\b/.test(s)) return 'HDCAM';
  if (/\b(?:CAMRIP|CAM)\b/.test(s)) return 'CAM';
  if (/\bHDTS\b/.test(s)) return 'HDTS';
  if (/\b(?:TELESYNC|TS)\b/.test(s)) return 'TS';
  if (/\b(?:TELECINE|TC)\b/.test(s)) return 'TC';
  if (/\bR5\b/.test(s)) return 'R5';
  if (/\bVHS[._\s-]?RIP\b|\bVHSRIP\b/.test(s)) return 'VHSRip';
  if (/\bPPV\b/.test(s)) return 'PPV';
  return null;
}

// Preserves combined disc + remux labels (e.g. "BluRay REMUX") for cleaner & JSON generator
function detectDetailedSource(fn) {
  const s = stripMediaExtension(fn).toUpperCase();
  const isBluRay = /\b(?:BLU[.\s_-]?RAY|BLURAY|BDRIP|BRRIP|BD[ ._-]?(?:25|50)|BDMV)\b|\bBD(?=\s*[-._]?\s*REMUX\b)/.test(s);
  const isDVD = /\b(?:DVD[.\s_-]?9|DVD[.\s_-]?5|DVDRIP|DVD)\b/.test(s);
  const isRemux = /\bREMUX\b/.test(s);
  if (isRemux && isBluRay) return 'BluRay REMUX';
  if (isRemux && isDVD)    return 'DVD REMUX';
  if (isRemux)             return 'REMUX';
  return detectSource(fn);
}

// ─── AUDIO ───────────────────────────────────────────────────────────────────
// Detects audio codec/format from a filename or message text.
// Returns a short label string or null.
function extractAudio(fn) {
  const s = stripMediaExtension(fn).toUpperCase();
  const hasDDPA = /\bDDP[.\s_-]*A(?:TMOS)?(?=\d|[.\s_\-+)]|$)/.test(s);
  const hasAtmos = hasDDPA || /DOLBY[\s._-]*ATMOS|\bATMOS\b/.test(s);
  let codec = null;

  // Match the most specific names first so family labels do not hide subtypes.
  if (/TRUEHD/.test(s)) codec = 'TrueHD';
  else if (/DTS[:.\s_-]?X\b/.test(s)) codec = 'DTS:X';
  else if (/DTS[.\s_-]?HD[.\s_-]?(?:MA|MASTER[.\s_-]*AUDIO)\b/.test(s)) codec = 'DTS-HD MA';
  else if (/DTS[.\s_-]?HD[.\s_-]?(?:HRA|HR|HIGH[.\s_-]*RESOLUTION[.\s_-]*AUDIO)\b/.test(s)) codec = 'DTS-HD HRA';
  else if (/DTS[.\s_-]?HD\b/.test(s)) codec = 'DTS-HD';
  else if (/DTS[.\s_-]?ES\b/.test(s)) codec = 'DTS-ES';
  else if (/DTS[.\s_-]?96[./\s_-]?24\b/.test(s)) codec = 'DTS 96/24';
  else if (/DTS[.\s_-]?EXPRESS\b/.test(s)) codec = 'DTS Express';
  else if (/DOLBY[.\s_-]*DIGITAL[.\s_-]*EX|\bDD[.\s_-]*EX\b/.test(s)) codec = 'DD-EX';
  else if (/E[.\s_-]?AC[.\s_-]?3[.\s_-]*JOC\b|\bDDP[.\s_-]*JOC\b|DOLBY[.\s_-]*DIGITAL[.\s_-]*PLUS[.\s_-]*JOC/.test(s)) codec = 'EAC3 JOC';
  else if (hasDDPA || /E[.\s_-]?AC[.\s_-]?3|\bDDP(?:\+|\d+(?:[._]\d+)?)?|\bDD\+|DOLBY[.\s_-]*DIGITAL[.\s_-]*PLUS/.test(s)) codec = 'EAC3';
  else if (/\bDTS\b/.test(s)) codec = 'DTS';
  else if (/\bAC[.\s_-]?3\b|\bDD(?=\d|[.\s_\-+)]|$)|\bDOLBY[.\s_-]*DIGITAL\b/.test(s)) codec = 'DD';
  else if (/\bAC[.\s_-]?4\b/.test(s)) codec = 'AC4';
  else if (/\bMPEG[.\s_-]*H(?:\s*3D)?\b/.test(s)) codec = 'MPEG-H';
  else if (/\bAURO[.\s_-]?3D\b/.test(s)) codec = 'Auro-3D';
  else if (/\bHE[.\s_-]?AAC(?:[.\s_-]?V?2)?\b|\bHEAAC(?:V?2)?\b/.test(s)) codec = /V?2\b/.test(s) ? 'HE-AAC v2' : 'HE-AAC';
  else if (/\bAAC[.\s_-]?LC\b/.test(s)) codec = 'AAC-LC';
  else if (/\bAAC\b/.test(s)) codec = 'AAC';
  else if (/\bFLAC\b/.test(s)) codec = 'FLAC';
  else if (/\bOPUS\b/.test(s)) codec = 'Opus';
  else if (/\bALAC\b/.test(s)) codec = 'ALAC';
  else if (/\bLPCM\b/.test(s)) codec = 'LPCM';
  else if (/\bPCM\b/.test(s)) codec = 'PCM';
  else if (/\bVORBIS\b/.test(s)) codec = 'Vorbis';
  else if (/\bMP3\b|MPEG[.\s_-]*1[.\s_-]*LAYER[.\s_-]*III|MPEG[.\s_-]*AUDIO[.\s_-]*LAYER[.\s_-]*3/.test(s)) codec = 'MP3';
  else if (/\bMP2\b|MPEG[.\s_-]*1[.\s_-]*LAYER[.\s_-]*II|MPEG[.\s_-]*AUDIO[.\s_-]*LAYER[.\s_-]*2/.test(s)) codec = 'MP2';
  else if (/\bMLP\b/.test(s)) codec = 'MLP';
  else if (/\bWMA[.\s_-]*LOSSLESS\b/.test(s)) codec = 'WMA Lossless';
  else if (/\bWMA[.\s_-]*PRO\b/.test(s)) codec = 'WMA Pro';
  else if (/\bWMA\b/.test(s)) codec = 'WMA';
  else if (/\bATRAC(?:3(?:PLUS)?|ADVANCED[.\s_-]*LOSSLESS)?\b/.test(s)) codec = 'ATRAC';
  else if (/\bDRA\b/.test(s)) codec = 'DRA';
  else if (/\bREALAUDIO\b|\bREAL[.\s_-]*AUDIO\b/.test(s)) codec = 'RealAudio';
  else if (/\bSPEEX\b/.test(s)) codec = 'Speex';
  else if (/\bAMR[.\s_-]*(?:WB|NB)\b/.test(s)) codec = s.match(/\bAMR[.\s_-]*(?:WB|NB)\b/)[0].replace(/[.\s_-]+/g, '-');

  if (hasAtmos) return codec ? codec + ' Atmos' : 'Atmos';
  return codec;
}

// Extract explicit audio bitrate when provided (e.g. "192Kbps", "640 kbps", "128 kb/s", "DDP5.1.640k")
// Never guesses or invents a bitrate when missing.
function extractAudioBitrate(fn) {
  const s = stripMediaExtension(fn);
  const explicit = s.match(/(?<![A-Z0-9])(\d{2,5})\s*(?:kbps|kb\/s|kbit\/s)(?![A-Z0-9])/i);
  if (explicit) return `${explicit[1]}Kbps`;
  // Shorthand like "DDP5.1.640k" or "DDP 5.1 192k" (never match 2K/4K/8K)
  const shortK = s.match(/(?:AAC|DDP[A+]?|DD\+|DD|AC3|EAC3|DTS(?:[:.\s_-]?HD[.\s_-]?(?:MA|HRA)?)?|FLAC|MP3|OPUS|LPCM|PCM|TRUEHD|ATMOS|[1-9]\.[01])[.\s_\-(~]+(\d{2,5})k(?![a-z0-9])/i);
  if (shortK && Number(shortK[1]) >= 32) return `${shortK[1]}Kbps`;
  return null;
}

// ─── SIZE → MB ───────────────────────────────────────────────────────────────
// Converts a size string like "1.5 GB" or "800MB" to a float in MB.
function toMB(s) {
  if (!s) return 0;
  const match = String(s).trim().match(/([\d,.]+)\s*(TB|GB|MB|KB)\b/i);
  if (!match) return parseFloat(s) || 0;
  let amount = match[1];
  if (amount.includes(',')) {
    if (!amount.includes('.') && /,\d{1,2}$/.test(amount)) amount = amount.replace(',', '.');
    else amount = amount.replace(/,/g, '');
  }
  const factors = { TB: 1024 * 1024, GB: 1024, MB: 1, KB: 1 / 1024 };
  return Number(amount) * factors[match[2].toUpperCase()];
}

// ─── CONTENT TYPE & EPISODE SIGNALS ──────────────────────────────────────────
// Exclude genuine film titles containing "Season N" ("Open Season 2/3", "Duck Season")
const SEASON_TAG_RE = /(?<!\bOpen[\s._-]+)(?<!\bDuck[\s._-]+)(?<!\bRabbit[\s._-]+)\bseasons?[\s._:\-]*(\d{1,2})\b/i;
const SEASON_RANGE_RE = /\bseasons?[\s._:\-]*\d{1,2}(?:\s*(?:[-–+&,]|to)\s*\d{1,2})+\b/i;
const EPISODE_WORD_RANGE_RE = /\b(?:episodes?|ep)[\s._:\-]*(\d{1,5})(?:\s*[-–to]+\s*(?:ep?[\s._:\-]*)?\d{1,5})?\b/i;
const STANDALONE_EP_UPPER_RE = /(?:^|[\s._(\[])(?<![a-f0-9]-)E(0\d{0,2}[1-9]|0[1-9]\d{1,2}|[1-9]\d{1,3})(?=[\s._)\]-]|$)/;
const SEASON_YEAR_TAG_RE = /\bS((?:19|20)\d{2})\b(?![\s._-]*p\b)/;

function hasExplicitSeriesIndicators(rawText) {
  if (!rawText) return false;
  const text = String(rawText);
  const t = text.toLowerCase();
  const isLeadingMovieCode = /^\s*s\d{1,2}\s*[\[(]?(?:19|20)\d{2}[\])]?/i.test(t);
  return (
    /\bs[o0]?\d{1,2}[\s._-]*e[o0]?\d{1,5}\b/i.test(t) ||
    SEASON_TAG_RE.test(text) ||
    SEASON_RANGE_RE.test(text) ||
    EPISODE_WORD_RANGE_RE.test(t) ||
    STANDALONE_EP_UPPER_RE.test(text) ||
    SEASON_YEAR_TAG_RE.test(text) ||
    /\b\d+\s+episodes?\b/i.test(t) ||
    /\bcomplete[\s._-]*(?:series|season)\b/i.test(t) ||
    /\bs\d{1,2}[-–]s\d{1,2}\b/i.test(t) ||
    /\b(?:web[\s._-]?series|webseries|mini[\s._-]?series|tv[\s._-]?series|tv[\s._-]?show|reality[\s._-]?show|talk[\s._-]?show|all[\s._-]+episodes)\b/i.test(t) ||
    /^(?:Show\s*Name|TV\s*Show|Series\s*Name)\s*[:\-]|^Show\s*[:\-]+\s*(?!\/)/im.test(stripEmojis(text)) ||
    (!isLeadingMovieCode && (/\bs[o0]?\d{1,2}\b(?!\d)/i.test(t) || /\.s\d{2}\./.test(t))) ||
    (!isLeadingMovieCode && /\bS[O0]\d{1,2}\b/.test(text)) ||
    /E\(\d{1,3}[-–]\d{1,3}\)/i.test(t)
  );
}

function detectSeasonPack(text) {
  const value = String(text || '');
  const range = value.match(/\bseason\s*(\d{1,2})\s*(?:-|–|to)\s*(?:season\s*)?(\d{1,2})\b/i)
    || value.match(/\bS(\d{1,2})\s*(?:-|–|to)\s*S?(\d{1,2})\b/i);
  // A single-season episode bundle is also a season pack:
  // "Show S04 [E01 - 11]", "Show S04 E01-E11", and "Season 4 Episodes 1-11".
  const episodeRange = value.match(/\bS(\d{1,2})\b[\s._-]*[\[({]?\s*E(?:P(?:ISODE)?)?[\s._-]*(\d{1,4})\s*(?:-|–|to)\s*(?:E(?:P(?:ISODE)?)?[\s._-]*)?(\d{1,4})\b/i)
    || value.match(/\bseason\s*(\d{1,2})\s*(?:episodes?|eps?)\s*(\d{1,4})\s*(?:-|–|to)\s*(\d{1,4})\b/i);
  const explicitPack = /\b(?:complete\s+(?:tv\s+)?(?:series|season)|full\s+(?:tv\s+)?(?:series|season)|all\s+seasons?|season\s*\d+\s*(?:complete|pack|collection|boxset)|S\d{1,2}\s*(?:complete|pack|collection|boxset)|(?:series|season)\s+(?:pack|collection|boxset))\b/i.test(value);
  const singleSeason = episodeRange ? Number(episodeRange[1]) : null;
  return {
    isSeasonPack: !!(range || episodeRange || explicitPack),
    seasonStart: range ? Number(range[1]) : singleSeason,
    seasonEnd: range ? Number(range[2]) : singleSeason,
  };
}

function detectContentType(text) {
  const t=(text||'').toLowerCase();
  if (
    /\banime\b/.test(t)||/\bfunimation\b/.test(t)||/\bcrunchyroll\b/.test(t)||
    /\baniwatch\b/.test(t)||
    /\b(one[\s._-]?piece|naruto|bleach|dragon[\s._-]?ball|dbz|dbs|attack[\s._-]?on[\s._-]?titan|aot|demon[\s._-]?slayer|kimetsu|jujutsu[\s._-]?kaisen|jjk|my[\s._-]?hero[\s._-]?academia|mha|fullmetal[\s._-]?alchemist|fma|death[\s._-]?note|fairy[\s._-]?tail|hunter[\s._-]?x[\s._-]?hunter|hxh|sword[\s._-]?art[\s._-]?online|sao|black[\s._-]?clover|boruto|shingeki|mob[\s._-]?psycho|chainsaw[\s._-]?man|spy[\s._-]?x[\s._-]?family|vinland[\s._-]?saga|haikyuu|tensura|reincarnated[\s._-]?as[\s._-]?a[\s._-]?slime|goblin[\s._-]?slayer|shield[\s._-]?hero|isekai|re[\s:_-]?zero|overlord[\s._-]*(?:s\d{1,2}|season|anime)|violet[\s._-]?evergarden|kimi[\s._-]?no[\s._-]?na|spirited[\s._-]?away|howl'?s[\s._-]?moving[\s._-]?castle|totoro|ghibli|cowboy[\s._-]?bebop|inuyasha|one[\s._-]?punch|tokyo[\s._-]?ghoul|blue[\s._-]?exorcist|noragami|parasyte|made[\s._-]?in[\s._-]?abyss|promised[\s._-]?neverland|dr\.?\s*stone|fire[\s._-]?force|black[\s._-]?butler|berserk|devilman|dandadan|dungeon[\s._-]?meshi|frieren|oshi[\s._-]?no[\s._-]?ko|blue[\s._-]?lock|mashle|bocchi|konosuba|clannad|steins[\s._-]?gate|neon[\s._-]?genesis|evangelion)\b/i.test(t) ||
    (!/(?:\bby[\s._-]+your[\s._-]+name|\bonce[\s._-]+your[\s._-]+name|\byour[\s._-]+name[\s._-]+(?:is|was|on)\b)/i.test(t) && /\byour[\s._-]?name\b/i.test(t))
  ) return 'anime';

  if (/\b(?:tv\s*show|television\s+series|complete\s+(?:tv\s+)?series|full\s+(?:tv\s+)?series|all\s+seasons?)\b/i.test(t)) return 'series';
  if (hasExplicitSeriesIndicators(text)) return 'series';

  return 'movie';
}

// ─── SEASON/EPISODE ──────────────────────────────────────────────────────────
function extractSeasonEpisode(str) {
  if (!str) return {season:null,episode:null};
  // Normalize: treat letter-O as digit-0 in season/episode tags (e.g. SO1, S0O2)
  const s = str.replace(/\bS([O0])(\d)/gi, 'S0$2').replace(/\bS(\d)([O])(\d)/gi, 'S$1$3');
  let m;
  // Standard SxxExx (supports 4+ digit daily/soap episodes like S49E4822)
  m=s.match(/\bS(\d{1,2})\s*E(\d{1,5})\b/i);
  if(m) return {season:+m[1],episode:+m[2]};
  // Episode range: E(01-08) or E(01–08)
  m=s.match(/[SE](\d{1,2})\s*E\((\d{1,4})[-–](\d{1,4})\)/i);
  if(m) return {season:+m[1],episode:+m[2]};
  // Plain range with season: SO1 E(01-08)
  m=s.match(/S(\d{1,2})\s+E\((\d{1,4})[-–]\d{1,4}\)/i);
  if(m) return {season:+m[1],episode:+m[2]};
  // Episode range without season: E(01-08)
  m=s.match(/E\((\d{1,4})[-–](\d{1,4})\)/i);
  if(m) return {season:1,episode:+m[1]};
  m=s.match(/\b(\d{1,2})x(\d{2,4})\b/i);
  if(m) return {season:+m[1],episode:+m[2]};
  m=s.match(/(?<!\bOpen[\s._-]+)\bSeason[\s._:\-]*(\d{1,2})[\s._:\-]+Episode[\s._:\-]*(\d{1,5})\b/i);
  if(m) return {season:+m[1],episode:+m[2]};
  m=s.match(SEASON_TAG_RE);
  if(m) return {season:+m[1],episode:null};
  m=s.match(SEASON_YEAR_TAG_RE);
  if(m) return {season:+m[1],episode:null};
  // Guard standalone leading film titles like "S3 (2017)" (Singam 3)
  if (!/^\s*S\d{1,2}\s*[\[(]?(?:19|20)\d{2}\b/i.test(s)) {
    m=s.match(/\bS(\d{1,2})\b(?!\d)/i);
    if(m) return {season:+m[1],episode:null};
  }
  m=s.match(/\b(?:Ep|Episode)[\s._:\-]*(\d{1,5})\b/i);
  if(m) return {season:1,episode:+m[1]};
  m=s.match(STANDALONE_EP_UPPER_RE);
  if(m) return {season:1,episode:+m[1]};
  return {season:null,episode:null};
}

// ─── CLEAN TITLE FOR API ─────────────────────────────────────────────────────
function stripLeadingTitleNoise(raw) {
  return stripEmojis(raw)
    // Strip leading @channel handles (with optional separator like "@Channel - ") first
    .replace(/^@[A-Za-z0-9_]+\s*(?:[-–—:|]\s*)?/g, '')
    // Strip leading website watermarks (e.g. "www.telugumv.sbs - ") without eating dot-separated words like "Jennifer.In" or "Stand.By.Me"
    .replace(/^(?:www\.[a-zA-Z0-9-]+\.[a-z]{2,}|[a-zA-Z0-9-]+\.(?:com|org|net|sbs|xyz|site|link|info))(?=\s|$|\s*[-–—:|])(?:\s*[-–—:|]\s*)?/i, '')
    // Strip leading label prefixes (e.g. "Movie Name : Pushpa 2", "Show/Movie Name:- Zig", "Show:- Grizzy", "All GDFlix Links for Transformers")
    .replace(/^(?:(?:Show\s*\/\s*Movie|Movie\s*\/\s*Show)\s*Name|Movie\s*Name|Film\s*Name|Series\s*Name|Show\s*Name|Anime\s*Name|Video\s*Songs?|Title|Name|Movie|Film|Series|Show)\s*[:\-–—|]+\s*/i, '')
    .replace(/^All\s+(?:GDFlix|HubCloud|TMBCloud|FilePress|DriveNext|AppDrive)\s+Links?\s+for\s+/i, '')
    // Strip "Title:Movie Name  Movie" double-spaced bot suffix before whitespace collapses
    .replace(/(?<=\S\s{2,})Movie\s*$/i, '')
    // Strip Japanese edition markers, bracketed broadcast dates/time slots & Amazon GTI IDs
    .replace(/[(\[（]\s*(?:字幕版|吹替版)\s*[)\]）]/g, ' ')
    .replace(/(?<=.)[\[(]\s*(?:0?[1-9]|[12]\d|3[01])[-./](?:0?[1-9]|1[0-2])[-./](?:19|20)\d{2}\s*[)\]]/g, ' ')
    .replace(/(?<=.)\[\s*\d{1,2}\.\d{2}\s*[-–]\s*\d{1,2}\.\d{2}\s*\]/g, ' ')
    .replace(/\[?amzn1\.dv\.gti\.[a-z0-9-]+\]?/gi, ' ')
    // Strip leading 1-2 digit numbered list prefixes ("1. A.Man...", "2) Title") before dot->space conversion
    .replace(/^\s*\d{1,2}[\).}]\s+(?=[A-Za-z])/g, '')
    // Strip leftover leading punctuation/dashes after emoji/@handle removal ("🎞️ - Hey Pillagada", "@User -10 ...")
    .replace(/^\s*[-–—:|•►▶◆×]+\s*/g, '')
    // Strip trailing promo/status/YouTube-style noise ("Ganesh_Telugu_Movie_Full_HD_||_Venkatesh_...", "Premium Direct Links")
    .replace(/(?:[\s_]+(?:Telugu|Tamil|Hindi|Malayalam|Kannada|English))?[\s_]+Movie[\s_]+Full[\s_]+HD\b[\s\S]*$/i, '')
    .replace(/(?:\s*[-–—|•:]+\s*|\s+)Premium\s+Direct\s+Links(?:\s*\(\d+\s*Files?\))?\s*$/i, '')
    .replace(/(?:\s*[-–—|•:]+\s*|\s+)Now\s+(?:Available|Streaming)\s*!*$/i, '')
    // Protect leading short decimal titles like "2.0 (2018)" before dot->space splitting
    // without breaking "<num>.<year>" ("96.2018"), "<num>.000" ("10.000"), or "12.12.12".
    .replace(/^\s*(\d{1,2})\.(\d{1,2})(?!\.\d{1,2}(?:[\s.(\[]|$))(?=[\s.(\[]|$)/, '$1xdecdotx$2');
}

// Remove a redundant leading initialism when the filename repeats it as the first
// letters of the full title, e.g. "O.M.Operation.Mole..." -> "Operation Mole...".
function stripRedundantLeadingInitialism(value) {
  const input = String(value || '').trim();
  if (!input) return '';
  const tokens = input.replace(/[._]+/g, ' ').split(/\s+/).filter(Boolean);
  if (tokens.length < 4) return input;

  let initials = [];
  let prefixTokenCount = 0;
  while (prefixTokenCount < 5 && /^[A-Za-z]$/.test(tokens[prefixTokenCount] || '')) {
    initials.push(tokens[prefixTokenCount].toUpperCase());
    prefixTokenCount++;
  }

  // Also handle compact aliases such as "OM Operation Mole".
  if (initials.length < 2 && /^[A-Z]{2,5}$/.test(tokens[0] || '')) {
    initials = tokens[0].split('');
    prefixTokenCount = 1;
  }

  if (initials.length < 2 || initials.length > 5) return input;
  const expandedWords = tokens.slice(prefixTokenCount, prefixTokenCount + initials.length);
  if (expandedWords.length !== initials.length) return input;
  const matches = expandedWords.every((word, index) =>
    word.length >= 3 && word[0].toUpperCase() === initials[index]
  );
  if (!matches) return input;

  const expanded = tokens.slice(prefixTokenCount).join(' ').trim();
  return expanded.length >= 4 ? expanded : input;
}

function cleanTitleForApi(title, year = null) {
  if (!title) return '';
  let rawClean = stripLeadingTitleNoise(stripTrailingRipperTag(title));
  rawClean = rawClean.replace(/[._]/g, ' ').replace(/\bBD(?:25|50|RIP)\b/ig, ' ')
    .replace(/\b(?:complete|full)\s+(?:tv\s+)?(?:series|season)\b/ig, ' ')
    .replace(/\b(?:tv\s*show|television\s+series|all\s+seasons?|season\s+pack|series\s+pack)\b/ig, ' ')
    .replace(/\s+/g, ' ').trim();

  // Pre-clean dots/underscores like pipeline_full does
  if (/[._]/.test(rawClean)) {
    const spaced = rawClean.replace(/[._]/g, ' ');
    const TECH_TOKEN_RE = /\b((?:[2-9]\d{2}|1\d{3}|2\d{3}|4\d{3})p|4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|4K|UHD|WEB[-\s]?DL|WEBDL|WEBRip|Blu[-\s]?Ray|BDRip|BRRip|HDRip|HDTV|PDTV|SATRip|REMUX|VVC|HEVC|x266|x265|x264|H265|H264|VP9|VP8|MPEG[ ._-]?[24]|Xvid|DivX|ProRes|Theora|VC[ ._-]?1|AV1|AVC|DVDRip|DVDScr|DVDBD|DVD5|DVD9|BD50|BD25|BDMV|\bDVD\b|AMZN|NF|DSNP|ZEE5|SUNNXT|JIOHS|TK|SS|AHA|MGMP|CR|ARTL|HMAX|HOTSTAR|CRKL|PCOK|DPLS|SONY|ETVWIN|DS4K|HQ|IMAX|Open\s*Matte|(?:60|120|144|240)FPS|(?:8|10|12|14|16)\s*-?\s*bit|DDPA|DDP[A+]?|E[-\s]?AC[-\s]?3|AC[-\s]?3|AC4|TrueHD|AAC|DTS|FLAC|Opus|LPCM|PCM|DD5|DD2|HDR10\+|HDR10P|HDR10|HDR|SDR|DoVi|DV|HLG|ESubs?|MSubs?)\b/i;
    const techMatch = TECH_TOKEN_RE.exec(spaced);
    if (techMatch && techMatch.index > 3) rawClean = spaced.substring(0, techMatch.index);
    else rawClean = spaced;
  }

  rawClean = stripRedundantLeadingInitialism(rawClean);

  const maxReleaseYear = new Date().getFullYear() + 2;
  if (year && Number(year) <= maxReleaseYear) {
    const yStr = String(year);
    const yi   = rawClean.indexOf(yStr);
    // yi >= 1 so even 1-char titles like 'Hi 2026' get year stripped (future title years like 2049/2099 stay intact)
    if (yi >= 1 && /[\s.\-_(]/.test(rawClean[yi - 1] || '')) rawClean = rawClean.substring(0, yi).trim();
  }

  // Cut at Sxx/SxxExx/Season N tag so episode subtitles do not fuse into series titles
  // Guard leading title like "S3 (2017)" or film titles like "Open Season 2"
  const rawForSTag = rawClean.replace(/\bS([Oo])(\d)/gi, 'S0$2');
  const sTagMatch = rawForSTag.match(/\b(?:S\d{1,2}(?:\s*E\d{1,5})?|(?<!\bOpen\s+)Season\s*\d{1,2}(?:\s*E\d{1,5})?)\b/i);
  if (sTagMatch && sTagMatch.index > 2) rawClean = rawClean.substring(0, sTagMatch.index);

  let cleaned = rawClean
    // ── Strip resolution clusters ("1080p, 720p & 360p") before "& -> and" ──
    .replace(/\b(?:(?:[2-9]\d{2}|1\d{3}|2\d{3}|4\d{3})p|4K|8K|HQ)(?:\s*[,&\/]+\s*(?:(?:[2-9]\d{2}|1\d{3}|2\d{3}|4\d{3})p|4K|8K|HQ))+/gi, ' ')
    // ── Normalize Ampersands ──────────────────────────────────────────
    .replace(/\s*&\s*/g, ' and ')
    // ── Strip leading numbered lists (e.g. "1. ", "1) ") ─────────────────
    // IMPORTANT: Do NOT strip if the number is followed by letters (could be title like "300 Spartans")
    .replace(/^\s*(\d+)[\).}]\s+(?=\w)/g, '')
    // ── Strip Website URLs (e.g. www.telugumv.sbs) ────────────────────────
    .replace(/\b(?:www\.)?[a-zA-Z0-9-]+\.(?:com|org|net|in|co|me|sbs|xyz|cc|to|tv|site|link|info)\b/gi, '')
    .replace(/\b(?:www|sbs|telugumv)\b/gi, '')
    // ── Strip mid/end metadata hashtags BEFORE platform/quality stripping while keeping "#1" etc. ──
    .replace(/(?<!#)(?<=\s)#(?![0-9]{1,2}(?:\s|$))[a-zA-Z0-9_]+/g, '')
    // ── Strip Hoichoi/brand watermark suffixes without erasing "Hoichoi Unlimited" ──
    .replace(/(?<=.{3,})\s+(HOiCHOi|Hoichoi)\s*(RAW|Unlimited|Original)\s*[A-Za-z0-9]*\s*$/i, '')
    .replace(/\s*(JoyMaa|JanaSeksPyaar|PodMereUreJabo|RoserGolla|MosirJANA|LiCKW33D|PodMere[A-Za-z]+)\s*$/i, '')
    // ── Language words ────────────────────────────────────────────────
    .replace(/\b(telugu|tamil|hindi|malayalam|kannada|bengali|english|marathi|japanese|korean|chinese|arabic|turkish|spanish|french|german|punjabi|gujarati|odia|assamese|bhojpuri|urdu|nepali|sinhala|portuguese|russian|italian|thai|vietnamese|indonesian|malay|filipino|persian|dual|multi)\b/gi,'')
    // ── Resolution / quality ─────────────────────────────────────────
    .replace(/\b((?:[2-9]\d{2}|1\d{3}|2\d{3}|4\d{3})p|4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|8[Kk]|4[Kk]|2[Kk]|QHD|UHD|WEB[\s._-]*DL|WEBDL|WEB[\s._-]*RIP|TV[\s._-]*DL|HDRip|HDTV|PDTV|SATRip|Blu[\s._-]*Ray|BD[\s._-]*Rip|BRRip|BD50|BD25|BDMV|WEBRip|VVC|HEVC|x266|x265|x264|VP9|VP8|MPEG[ ._-]?[24]|Xvid|DivX|ProRes|Theora|VC[ ._-]?1|WMV|H\.?266|H\.?265|H\.?264|AVC|HDR10\+|HDR10P|HDR10|HDR|DoVi|DV|Remux|HLG|SDR|PQ|AV1|DVD[\s._-]*Rip|DVD[\s._-]*Scr|DVDBD|DVD5|DVD9|\bDVD\b|HDCAM|HDTS|CamRip|\bCAM\b|VHSRip)\b/gi,'')
    // ── Edition / Cut / Video Variants (protect standalone title "Anniversary"/"Restored") ──
    .replace(/\b(IMAX|Open\s*Matte|OPENMATTE|(?:60|120|144|240)\s*FPS|(?:8|10|12|14|16)\s*-?\s*bit|DS4K|HQ|3D|HSBS|SBS|Remastered|REMASTRED|\d+(?:st|nd|rd|th)\s+Anniversary(?:\s+Edition)?|Anniversary\s+(?:Edition|Cut|Collection|Boxset)|Director.?s?\s*Cut|Extended\s*Cut|Special\s*Edition|Theatrical\s*Cut|Uncut|Unrated|Hybrid|Fan\s*Edit|AI\s*Upscaled?|Upscaled?|Edition|ESubs?|MSubs?)\b/gi,'')
    .replace(/(?<=.{3,})\bRestored(?:\s+Version)?\b/gi,'')
    // ── Streaming platform codes & brand phrases (preserve "It", "Ma", "Aha" in titles) ──
    .replace(/\b(?:Amazon\s*Prime(?:\s*Video)?|Prime\s*Video|Netflix(?:\s*Original)?|Disney\+?\s*(?:Hotstar|Plus)?|Jio\s*(?:Hotstar|Cinema)|JioCinema|Tata\s*Play|Discovery\+?|Sony\s*LIV|Apple\s*TV\+?)\b/gi, '')
    .replace(/(?<=.)\b(AMZN|NF|DSNP|ZEE5|SUNNXT|SNXT|JIOHS|ARTL|HMAX|HOTSTAR|APPLETV|PMTP|ETVWIN|CRKL|PCOK|DPLS|BCORE|MMAX|PFLIX|MGMP|DSCV|HTSR|TATAPLAY)\b/gi,'')
    .replace(/(?<=.)\b(AHA|TVNZ|SLV|VOOT|SONY)\b/g,'')
    .replace(/(?<=.)(?<!\bSA\s+RE\s+GA\s+)\b(iT|SS|TK|MA|CR)\b(?=\s*(?:WEB|HDR|HEVC|AVC|AAC|DDP|DTS|4K|1080|2160|720|x26|H26|BluRay|Blu[-\s]?Ray|$))/g,'')
    .replace(/(?<=.{3,})\s+\bJPN(?:\s+BLURAY)?\b\s*$/gi, '')
    // ── Release group tags (never strip when at position 0 — protects real titles like "Sigma") ──
    .replace(/(?<=.)\b(Rahul4K|JeRi|TK\s*\d+\s*\d+|AAC\s*\d+\s*\d+|ATV|ETV|JIOHS|DE3PM|DUDU|iP0|iP[12]|JHS|MSD4K|MKV4U|MKV4K|DHD|YTS|YIFY|RARBG|PSA|FGT|NTG|EVO|ION10|CMRG|FLUX|TEPES|SiGMA|ROCCaT|SPARKS|VEXT|ULTRAHDCLUB|SMURF|OFT|mkvcage|AGAT|MZABI|MRTRJ|MRN|TOMMY|GalaxyTV|Pahe|HONE|QxR|BRRip|R4RBG|TEAMX|SPiDEY|SALT\s+AND\s+STARDUST)\b/gi,'')
    .replace(/(?<=.)\b(ManoramaMax|EtvWin|NaMovies|TamilBlasters|Isaimini|Kuttymovies|TamilRockers|Movierulz|HDHub4u|Filmyzilla|Cinemavilla|Tamilgun|TamilMV|Tamilyogi|Benzmovies|ConradsHome|4X4RYA|SNXT|MMAX|AWS|AVMA|LIONS|APTV|4KDVS|HiDt|SPHD|FraMeSToR|ALiEN|Malli4U|Malli4UOfficial|Official2|Official|TeluguDrives|MoviesWorld|LGP|ANToNi|CBR|VBR|BDMV|LUMiX|OutKast|BlackSpider|PrimeFix|SKST|DarQ|ZoroSenpai|SP1EG3L|Friday4KPopcorn|Ospreay|KyoGo|OGGY|DDH|MRX|PR_NB|YAWNTiC-IvY|playHD-IvY|playBD-IvY|CiNEPHiLES|ST4LY|UNiTYhub)\b/gi,'')
    // ── Audio codec + channel / bitrate format (protect position-0 titles like "Opus") ──
    .replace(/\b(AAC(?:-LC)?|HE-?AAC(?:\s*v2)?|E-?AC-?3(?:\s*JOC)?|DDPA?|DD\+?|DD|AC-?3|AC-?4|DTS(?::?X|-?HD(?:\s*MA|\s*HRA)?|-?ES|-?LBR)?|FLAC|OPUS|LPCM|PCM|TRUEHD|MPEG-?H|Auro-?3D)\s*[._]?\s*\d\s*[._]?\s*\d\b/gi,'')
    .replace(/(?<=.{2,})\b(AAC(?:-LC)?|HE-?AAC(?:\s*v2)?|E-?AC-?3(?:\s*JOC)?|DDPA?|DD\+?|DD|AC-?3|AC-?4|DTS(?::?X|-?HD(?:\s*MA|\s*HRA)?|-?ES|-?LBR)?|FLAC|OPUS|LPCM|PCM|TRUEHD|ATMOS|MPEG-?H|Auro-?3D|DD5|DD2)\b/gi,'')
    .replace(/\b\d{2,5}\s*(?:kbps|kb\/s|kbit\/s)\b/gi, '')
    // ── Bracketed language/track/group suffixes at tail ───────────────
    .replace(/\[(?:[^\]]*(?:Tel|Tam|Hin|Mal|Kan|Eng|Ben|Pun|Kor|Jpn|Multi|Dual|DDP|AAC|DTS|TrueHD|FPS|kbps|ESub|MSub)[^\]]*)\]/gi, '')
    // ── Stray audio/video channel numbers: "5 1", "2 0", "7 1" after codec strip ──
    .replace(/\b[2-9]\s+[01]\b/g, '')
    .replace(/\bH\s*26[45]\b/gi,'')
    // Preserve leading words like "Soundtrack #1" or "Video (2026)"
    .replace(/(?<=.{2,})\b(audio|video|track|tracks|soundtrack)\b/gi,'')
    .replace(/\b(iNTERNAL|INTERNAL|REPACK|PROPER|EXTENDED|THEATRICAL|UNRATED|UNTOUCHED|DIRECTORS?[\s._-]*CUT)\b/gi,'')
    .replace(/\b\d+[\s.]\d+\s*GB\b/gi,'')
    .replace(/[~\.](?:iso|mkv|mp4|avi|mov|ts|m2ts|zip|rar|tar|7z)\b/gi,'')
    .replace(/\b(mkv|mp4|avi|m2ts|tar)\b/gi,'')
    .replace(/\bS\d{1,2}\s*E\d{1,5}(?:\s*[-–]\s*E?\d{1,5})+\b/gi,'')
    .replace(/\bS\d{1,2}\s*E\d{1,5}\b/gi,'').replace(/(?<!\bOpen\s+)\bSeason\s*\d+\b/gi,'')
    .replace(/\b(?:EP|EPISODE|EPISODES)\.?\s*(?:\(\s*\d{1,4}\s*[-–to]+\s*\d{1,4}\s*\)|\d{1,4}(?:\s*[-–to]+\s*(?:EP?\s*)?\d{1,4})?)\b/gi,'')
    .replace(/(?<=.)\bE\d{1,5}\b/gi,'')
    .replace(/(?<=.)\bS\s*\d{1,2}\b(?!\d)/gi,'')
    .replace(/\bSeason\s*\d+\s*[-–to]+\s*\d+\b/gi,'')  // strip "Season 1-5", "Season 1 to 3"
    .replace(/(?<!\bOpen\s+)\bSeason\s*\d+\b/gi,'')
    .replace(/\bv\d+\b/gi,'')
    .replace(/\s*[-–]?\s*\b(?:(?:Un\s*censored|Untouched|Remastered|Extended|Reloaded|Original|Restored|Raw\s*(?:&|and)\s*Undekha)\s+)?Version\b(?:\s*[-–]?\s*)?$/i,'')
    .replace(/\s+(?:reloaded|uncut|extended)\s*$/i,'')
    .replace(/(?<=\s)#(?=\s|$)/g, '')
    // ── Strip trailing standalone release year at end of title (preserve future title years like 2049/2099) ──
    .replace(/\s*\(\s*((?:19|20)\d{2})\s*\)\s*$/, (_, y) => Number(y) <= maxReleaseYear ? '' : _)
    .replace(/\s+((?:19|20)\d{2})(?:[\s\-–]+((?:19|20)\d{2}))?\s*$/, (m, y1, y2) => (Number(y1) <= maxReleaseYear && (!y2 || Number(y2) <= maxReleaseYear)) ? '' : m)
    // ── Final stray digit pairs and cleanup (preserve non-Latin scripts like Japanese/Telugu/Hindi) ──
    .replace(/\b\d\s+\d\b/g, '')
    .replace(/(?<!^[#])[^\p{L}\p{M}\p{N} \-'#]/gu,' ')  // preserve Unicode letters & marks alongside leading #
    .replace(/(?<=\s)#(?!\d{1,2}\b)/g,' ')         // preserve numeric title markers ("Soundtrack #1")
    // ── Split CamelCase for unspaced titles (AhanaPellanta -> Ahana Pellanta) ─────────────
    // v7 FIX: guard acronyms & Mc/Mac surnames ("USA", "McGuire", "MacArthur" untouched)
    .replace(/(?<=[a-z])(?=[A-Z][a-z])(?<!\b[Mm]c|\b[Mm]ac)/g, ' ')
    .replace(/\s+/g,' ')
    .replace(/(?<=.)(?:\s+(?:iso|zip|rar|7z|sbv|subtitles?))+$/gi, '')
    .trim()
    .replace(/\s+s$/i, '') // strip trailing 'S' often left behind
    .replace(/^\s*[-–—:|]+\s*/g, '')
    .replace(/xdecdotx/g, '.')
    .trim();

  const JUNK_WORDS = new Set([
    'audio', 'track', 'tracks', 'hdr10', 'h265', 'h264', 's01', 'e04',
    'cbr', 'vbr', 'mkv', 'mp4', 'requested', 'aud', 'vid', 'sub', 'subs',
    'snxt', 'gplay', 'amzn', 'jhs', 'dsnp', 'zee5', 'hubcloud', 'gdflix',
    'tmbcloud', 'links', 'link', 'esub', 'esubs', 'hybrid', 'version',
    'sp', 'exclusive', 'blumray', 'remux', 'premium direct links', 'mgmp', 'ma',
  ]);
  if (!cleaned || JUNK_WORDS.has(cleaned.toLowerCase()) || (!year && cleaned.toLowerCase() === 'video')) {
    return '';
  }
  if (cleaned.length < 2) {
    if (cleaned.length === 1 && /^[A-Z0-9]$/i.test(cleaned)) return cleaned;
    return rawClean.replace(/xdecdotx/g, '.');
  }

  // Deduplicate ONLY multi-word repeated titles ("Pushpa 2 Pushpa 2"), preserving two-word titles ("Bang Bang", "Kho Kho", "11 11").
  const parts = cleaned.split(' ');
  if (parts.length >= 4 && parts.length % 2 === 0) {
    const half = parts.length / 2;
    const p1 = parts.slice(0, half).join(' ');
    const p2 = parts.slice(half).join(' ');
    if (p1.toLowerCase() === p2.toLowerCase()) {
      cleaned = p1;
    }
  }

  return cleaned;
}

// ─── JUNK FILTER ─────────────────────────────────────────────────────────────
const JUNK_PATTERNS = [
  // ── Channel/group admin messages (keep "Torrente" protected) ───────────────
  /^(?:ALIGHT|ALIGHTMOVIES|TORRENT(?:S|ER|ING|Z)?\b|PIRATES?\s*(?:BAY|CHANNEL|GROUP)|PIRATE|BACKUP\s*CHANNEL|UPDATES?|GROUP\s*(?:LINK|JOIN)|OFFICIAL\s*(?:CHANNEL|GROUP)|ADMIN|FORWARD|SUBSCRIBE|EXCLUSIVE\s*CHANNEL)\b/i,
  /^PVT\s*[-–:]\s*/i,
  /^(?:SP\s+)?#?(?:REQUESTED|Exclusive|Request|Update|Untouched|Remux|Hybrid)\b/i,
  /^LINK\s+BY\b|^(?:Audio\s+Credit|Credits?)\s*[~:\s-]*(?:@|[A-Z0-9_]{3,})/i,
  /^(?:HUBCLOUD|GDFLIX|TMBCLOUD|FILEPRESS)\s+(?:LINKS?|UPLINKS?|PACK)\b/i,
  /^(?:GD|HC|TMB|FP)\s+PACK\b|^(?:AMZN|CR|NF|MA|JHS|DSNP|ZEE5|ETV|MGMP|AHA)\s+(?:Shubham|WEB[-\s]?DL|WEBRip)\b/i,
  /^(?:Part|Season|Episode|Episodes|Ep)\.?\s*[-]?\s*\d[\d\s\-&to+,]*Added\b|^Post\s+Updated\b|^DSCV\+?\s+WEB[-\s]?DL\b/i,
  /^[A-Z0-9 .&'-]{3,40}\s+PRESENT'?S\s*$/i,
  /\b(?:PC\s+Games?|Pre[\s_-]?Installed|posters?\s*(?:&|and)\s*logos?|download\s+manager\s+for\s+Mac|whatsapp\s+audio\s+stickers|\baria2c\b|help\s+me\s+seeding|connection\s+timed\s+out|set\s+to\s+begin\s+shooting|official\s+trailer\s+filmed|clean\s+\d+p\s+posters|PB\s+of\s+content|24B[- ]?48\.?0?kHz\b.*\bALAC\b|^INDIA\s+A\s+VS\s+NEW\s+ZEALAND|premium\b.*\baccounts?\b|Introducing\s+\d+x\d+\s+Poster\s+Scraper|This\s+collection\s+features|No\s+more\s+endless\s+searching|^Premium\s+Membership)\b/i,
  /^(?:BLU[MP]?RAY|BLURAY)\s+(?:REMUX|DISC|RIP)\b/i,
  /^(?:AHA|SIMPLY\s*SOUTH|NETFLIX|AMAZON\s*PRIME|PRIME\s*VIDEO|HOTSTAR|ZEE5|SUN\s*NXT|JIO\s*HOTSTAR)\s+Version\s*!*$/i,
  /^ONLY\s+(?:TELUGU|TAMIL|HINDI|MALAYALAM|KANNADA|ENGLISH|BENGALI|MARATHI|PUNJABI)\b[!.\s]*$/i,
  /^(?:AUD|VID|SUB)\s*\|/i,
  /^\[?\s*(?:HUBCLOUD|GDFLIX|TMBCLOUD|FILEPRESS|DTFLIX)(?:\s*[|\/\-]\s*(?:HUBCLOUD|GDFLIX|TMBCLOUD|FILEPRESS|DTFLIX))+\s*\]?$/i,
  /\b(check\s*this\s*out|sample\s*before|before\s*download|click\s*here|join\s*us|subscribe\s*now|backup\s*channel|new\s*channel|old\s*channel|daily\s*update|auto\s*delete|forward\s*this|copyright\s*notice|dmca\s*notice|taken\s*down|link\s*expired)\b/i,
  /\b(rip\s*this|upload\s*cheyyandi|upload\s*please|sync\s*chesi|please\s*upload|please\s*rip|request\s*movie|need\s*this|add\s*this|upload\s*this|upload\s*bro|without\s*any\s*sync|official\s*link|watch\s*online|stream\s*now)\b/i,
  /^(?:RECENTLY|NEWLY|JUST)\s+ADDED\b/i,

  // ── OTT platform names as standalone titles ───────────────────────────────
  /^[#\s]*(Netflix|Amazon|Amazon\s*Prime(?:\s*Video)?|Prime\s*Video|SonyLiv|Sony\s*Liv|Zee5|Aha|Hotstar|Disney|Disney\+|Disney\s*Hotstar|SunNXT|Sun\s*NXT|Crunchyroll|Funimation|SimplySouth|Hoichoi|ManoramaMax|Voot|Chaupal|Hungama|Lionsgate|Shemaroo|EtvWin|MXPlayer|JioCinema|JioHotStar|PrimeVideo|AppleTV|Apple\s*TV\+?|Hulu|Peacock|Paramount\+?)[#\s]*$/i,
  // Platform phrase patterns that contain extra words but still resolve to platforms only
  /^(Watch\s+on\s+|Stream\s+on\s+|Available\s+on\s+|Now\s+on\s+)?(Netflix|Amazon\s*Prime|Prime\s*Video|Hotstar|Disney\+?|SonyLiv|Zee5|Aha|JioCinema)\b[^a-z]*$/i,

  // ── Metadata lines: Audio Tracks, Size, Bitrate, etc. ─────────────────────
  /^audio\s*tracks?\s*:/i,                                    // Audio Tracks : Telugu, Tamil...
  /^audio\s*track\s*(1|2|3|one|two|three)\b/i,               // Audio track 1 : Hindi
  /^size\s*:/i,                                               // Size : 8.36 GB
  /^\d+(?:\.\d+)?\s*(?:GB|MB)\s*$/i,                        // "2.55 GB" standalone
  /^\[\s*\d+(?:\.\d+)?\s*(?:GB|MB)\s*\]\s*$/i,              // [2.55 GB] standalone
  /^(?:bitrate|bit\s*rate|resolution|format|encoder|encoded?\s*by)\s*:/i,
  /^video\s*:/i,                                              // Video : H.265
  /^(?:subtitle|sub|subs?)\s*:/i,                             // Subtitle : English
  /^release\s*(?:date|info|note|year)\s*:/i,
  /^source\s*:/i,
  /^language\s*:/i,
  /^note\s*:/i,

  // ── Lines that ARE a language list (common in South Indian channels) ──────────
  // e.g. "తెలుగు, தமிழ், हिन्दी" or "Telugu | Tamil | Hindi | Malayalam"
  /^(?:(?:Telugu|Tamil|Hindi|Malayalam|Kannada|Bengali|Marathi|English|Japanese|Korean|Telugu|Punjabi|Odia|Gujarati|Urdu)[,|\s&]+){2,}$/i,

  // ── Technical-only titles (codec/quality descriptors with nothing else) ────
  /^(HDR10\+?|H265|H264|1080P|720P|480P|360P|2160P|4K|8K|HEVC|AVC|BD(?:25|50)|CBR|VBR|ENCODES|AUDIO|VIDEO|TRACKS?|CATALOG|PACK|DUMP|HIGH BITRATE|LOWER BITRATES?|\d+KPBS|\d+MBPS|\d+GB|\d+MB)$/i,

  // ── Channel/bot watermarks that appear as first lines ───────────────────
  /^TG\s*:\s*@/i,                                            // TG : @LiCKW33D
  /^@[A-Za-z]/,                                              // @channel
  /^[A-Z]{2,5}\s*:\s*@/i,                                   // CH : @handle etc

  // ── Titles starting with punctuation/codec badges ──────────────────────
  /^[,\s]*(HDR10\+?|HDR|HLG|SDR|DV|Dolby)/i,

  // ── Hashtag-leftover patterns: # # AUDIO, # UK, # NEWZEALAND, # Version Rip ──
  // These are produced when '#AMZN_WEBDL #MULTI_AUDIO' is cleaned and tags removed
  /^#\s+#\s*/i,                                           // '# # AUDIO', '# #'
  /^#\s+[A-Z]{2,15}\s*$/i,                               // '# UK', '# NEWZEALAND'
  /^#\s*(Version\s*Rip|ADDON|WEBDL|WEBDL|MULTI_AUDIO|MULTI|UHD)/i,
  /^(#[A-Za-z0-9_]+\s+){1,4}#[A-Za-z0-9_]+\s*$/,            // multi-hashtag tag lines like '#NF_WEBDL #MULTI_AUDIO'
  /^(?:#[A-Z0-9_]{2,}|#[A-Za-z0-9]+_[A-Za-z0-9_]+)\s*$/,  // single ALL-CAPS/underscore metadata tag (#AMZN, #NF_WEBDL), not #Cult/#Love

  // ── Channel/website brand handles appearing as title prefix ───────────────
  /^@[A-Za-z]/,          // Telegram channel handle = NOT a title


  // ── Event/sports match titles (FIFA, IPL, etc. — not movies) ─────────────
  /^\d{4}\s+(FIFA\s+World|IPL|ICC|UEFA|Champion[s]?\s+League|Premier\s+League|NBA|NFL)\b/i,

  // ── Pure channel/group rule/announcement messages ─────────────────────────
  /Please\s+read\s+and\s+review|Channel\s+&\s+Group\s+Rules/i,

  // ── Channel bot-name pattern: ALL-CAPS + numbers + release tag ───────────
  /^@?[A-Z][A-Za-z0-9_]{4,}(BOT|ZONE|STORE|DUMP|POINT|PLUS|PRO|WORLD|KING|GANG|CREW|HUB)\s*$/,

  // ── Channel "Hub" / "Zone" watermark lines ───────────────────────────────
  // e.g. "AAA Movies Hub", "Telugu Hits Zone", "HD Films World"
  /\b(?:[A-Z]{2,}\s+)?(?:Movies?|Films?|Series|Anime|Content)\s+(?:Hub|Zone|World|Store|Channel|Group|Point|Center|Archive)\s*$/i,

  // ── "Updates Channel", "Backup Channel", "Daily Updates" patterns ──────
  /^(?:Daily|Latest|New|Hot|Top|Fresh)\s+(?:Updates?|Movies?|Releases?)\s*$/i,
  // ── Junk patterns from account 2 "messy" channels ───────────────────────
  /^(?:Shared\s+By|Credits?\s+To|Ripped\s+By|Encoded?\s+By|Uploaded\s+By|Muxed\s+By|Subbed\s+By|Dubbed\s+By|Synced\s+By)\b/i,  // "Shared By - Kd Creation", "Muxed By Shubham"
  /^Remove\s+H\s+from\b/i,
  /^#{2,}[A-Za-z0-9_]+/,                                              // "########ZORVIANVERSE" channel banner
  /^Forwarded\s+from\b/i,                                              // "Forwarded from KD CREATION™"
  /^\d+\.\s*DDP\b|^\d+\.\s*AAC\b|^\d+\.\s*AC3\b|^\d+\.\s*DD\b/i,  // "1. DDP | 5.1 | 640 kb/s"
  /^\d+\.\s+\d+\s*\|\s*\d+\s*kb/i,                                   // "5.1 | 640 kb/s | Tamil"
  /^\d{3,4}x\d{3,4}\s*[~\-]\s*(HEVC|AVC|H\.?26[45])/i,             // "1920x1080 ~ HEVC"
  /^(?:Audio\s+Track|Video\s+Track)\s*:/i,                            // "Audio Track:"
  /^(?:TEL|HIN|TAM|MAL|KAN|ENG|BEN|PUN)[,\s]*(?:TEL|HIN|TAM|MAL|KAN|ENG|BEN|PUN|KOR|JPN)[,\s&|]*$/i, // standalone lang codes
  /^@[A-Za-z0-9_]+\s*-\s*\S+\.mkv/i,                                 // @MULTIVERSE_OFCL - filename.mkv (TG file upload)

  // ── Link label lines that channels paste as text (not titles) ────────────
  /^(?:GDFlix|HubCloud|TMBCloud|FilePress|DriveNext|FileBee|MNMCloud|DTFlix|PixelDrain|StreamTape|MixDrop|DoodStream|BuzzHeavier|CatBox|GoFile|TeraBox|1Fichier|MegaUp)\s*(?:Link|Backup|Mirror|v\d)?\s*[-:]*\s*$/i,
  /^(?:Link\s*\d*|Mirror\s*\d*|Backup\s*\d*|Part\s*\d+|Drive\s*Link|Index\s*Link|Cloud\s*Link|Paste\s*Link|Fast\s*Link|Main\s*Link|Alt\s*Link)\s*[-:]*\s*$/i,
  /^(?:Watch\s+Online|Download\s+Now|Click\s+to\s+Download|Direct\s+Download|Download\s+Link)\s*[-:]*\s*$/i,

  // ── Streaming/OTT platform names with optional suffix but no real title ──
  /^(?:Amazon\s*Prime(?:\s*Video)?|Prime\s*Video|Netflix\s*Original|Disney\+?\s*(?:Original|Hotstar)?|Apple\s*TV\+?|HBO\s*Max|Peacock\s*TV|Paramount\+?|Hulu\s*Original)\s*[-:•|]*\s*$/i,

  // ── Browser / VPN / ToS / spam / admin notice / catalog dump non-movie posts ──
  /\b(?:open\s+(?:links?\s+)?in\s+(?:chrome|brave|firefox|browser|vlc)|block\s+ads\s*(?:&|and)\s*popups?|ublock\s+origin|connect\s+vpn\s+and\s+search|use\s+in\s+vlc|Telegram\s+is\s+not\s+opening|Terms\s+of\s+Service|win\s+free\s+cash|InsideAds|redeem\s+my\s+code|Proton\s+VPN|change\s+domain\s+name|save\s+files\s+that\s+i'?m\s+uploading|lost\s+hubcloud\s+access|deleted\s+in\s+(?:a\s+)?few\s+days)\b/i,
  /^For\s+Movies\s+please\s+visit\b/i,
  /^All\s+titles\s+(?:are\s+)?Included\b/i,
  /^(?:Telly|ShiNobi|SP|ALiEN|JeRi|LRTX|MSD4K|Ospreay|Rahul4K|NaMovies|TeluguDrives)\s+Exclusive\b/i,
  /(?:ALL[_\s]+QUALIT(?:Y|IES)['’]?S?|DUBS?|DUMP)[_\s]+.*CATALOG(?:[_\s]+PACK)?/i,
];
function isJunkTitle(title, releaseYear = null, fromReleaseFile = false) {
  if (!title) return true;
  const cPre = stripEmojis(title).trim();
  if ((releaseYear != null || fromReleaseFile) && /^(?:video|test)$/i.test(cPre) && releaseYear != null) return false;
  if (isTechOrHeaderOnly(title)) return true;
  const c = cPre;
  if (!c) return true;
  // Pure non-Latin (Indic/CJK) text without letters/numbers — allow real non-Latin releases when year or filename context exists
  // Pure non-Latin (Indic/CJK) text without letters/numbers — allow real non-Latin releases when year or filename context exists, but still reject corrupted short Han-only fragments like "踊稲妻"
  if (!/[a-zA-Z0-9]/.test(c)) {
    const hasUnicodeLetters = /\p{L}{2,}/u.test(c);
    if (!hasUnicodeLetters || (releaseYear == null && !fromReleaseFile) || /^\p{Script=Han}{1,3}$/u.test(c)) return true;
  }
  const trimmedPunct = c.replace(/^[\s\-_.:|•►▶◆×#‣●▪▫▸]+|[\s\-_.:|•►▶◆×#‣●▪▫▸]+$/g, '');
  if (trimmedPunct.length === 1) {
    return !(releaseYear != null && /^[A-Z0-9]$/i.test(trimmedPunct));
  }
  // Pure number check — but allow short numeric titles like "300", "9", "1917", "1408"
  // A valid numeric title is either:
  //   a) NOT in the 4-digit year range 1900-2099 (e.g. "300", "9", "10000")
  //   b) IN the year range BUT has a distinct release year (e.g. "2012" (2009), "1917" (2019))
  // Bare 1-2 digit numbers ("11", "12", "13") without a year or media filename = orphan episode numbers
  if (/^\d+$/.test(c)) {
    const n = parseInt(c, 10);
    if (c.length <= 2 && releaseYear == null && !fromReleaseFile) return true;
    if (n >= 1900 && n <= 2099) {
      if (releaseYear && n !== Number(releaseYear)) return false;
      return true;
    }
    return false; // "300", "9", etc. = valid numeric titles
  }
  if ((releaseYear || fromReleaseFile) && /^hungama$/i.test(c)) return false;
  if (/^@/.test(c)) return true;                             // Telegram @handle
  if (/^[,\s\-_.:|•►▶◆×#‣●▪▫▸]+$/.test(c)) return true;    // punctuation only
  if (/^\d{4}\s*(&|and|ISO|\+|FHD|HFR|BRD|CBR)\b/i.test(c)) return true; // year + tech spec

  // Streaming platform phrase (without title context)
  if (/^(?:amazon\s*prime(?:\s*video)?|prime\s*video|netflix\s*original|disney\s*\+?|apple\s*tv\s*\+?|jio\s*hotstar|jio\s*cinema|sony\s*liv|zee\s*5)$/i.test(c)) return true;

  // Pure link/provider labels (single word or short phrase that is a provider name)
  if (/^(?:links?|mirrors?|backups?|downloads?|gdflix|hubcloud|tmbcloud|filepress|gdlink|drivehub|gofile|terabox|zip|rar|packs?|folders?|premium\s+direct\s+links(?:\s*\(\d+\s*files?\))?|(?:direct|free|fast)\s+download(?:\s+\d+)?|blumray|sp\b.*|versio[ns]*)$/i.test(c)) return true;
  if (/\bFILMOGRAPHY\b/i.test(c)) return true;

  // Size-only string: "8 36 GB", "2.55 GB", "Size : 8.36GB"
  if (/^(size\s*:\s*)?\d+[\s.]*\d*\s*(GB|MB)$/i.test(c)) return true;

  // Colon-prefixed metadata label: "Audio Tracks : Telugu", "Video : H.265", "Overall Bitrate:"
  const colonIdx = c.indexOf(':');
  if (colonIdx > 0 && colonIdx < 30) {
    const label = c.substring(0, colonIdx).trim().toLowerCase().replace(/\s+/g, ' ');
    const META_LABELS = [
      'audio tracks', 'audio track', 'audio', 'video', 'size', 'bitrate',
      'overall bitrate', 'hdr profile', 'profile', 'frame rate', 'bit depth',
      'chroma subsampling', 'scan type', 'color primaries', 'color space',
      'writing library', 'encoding settings', 'muxed file', 'source file',
      'original file', 'selected tracks', 'repack reason', 'proper reason', 'reason',
      'transferred', 'checks', 'transferring', 'elapsed time',
      'subtitle', 'sub', 'subs', 'source', 'language', 'languages', 'format',
      'note', 'release', 'quality', 'tracks', 'track', 'encoder', 'resolution',
      'codec', 'file', 'files', 'links', 'tg', 'ch', 'channel',
      'download', 'downloads', 'link', 'mirror', 'backup', 'part',
      'gdflix', 'hubcloud', 'tmbcloud', 'filepress', 'gdlink',
    ];
    if (META_LABELS.includes(label)) return true;
  }

  return JUNK_PATTERNS.some(re => re.test(c));
}

// Generic leftovers from Telegram headings should never outrank a descriptive
// filename. Keep this separate from isJunkTitle so catalogue titles containing
// these words (for example "The Real Film") remain valid.
function isGenericTitleCandidate(value) {
  const cleaned = stripEmojis(String(value || '')).trim();
  return /^(?:movie|film|video|clip|show|series|episode|season|trailer|teaser|sample|test|unknown|untitled|hd|fhd|uhd|4k|8k|1080p|720p|480p)$/i.test(cleaned) ||
    /^(?:a|the|an|my|new|full|latest|hindi|telugu|tamil|malayalam|kannada|english)\s+(?:movie|film|video|series|show)$/i.test(cleaned);
}

const TAGLINE_SENTENCE_HINT_RE = /\b(?:he'?s|hes|she'?s|shes|it'?s|its|i'?m|im|you'?re|we'?re|they'?re|you\s+have\s+to|whose|discovers?\s+that|something\s+is|back\s+from\s+the|beneath\s+the|fight\s+for\s+what|lurking|no\s+boundaries|ultimate\s+\w+\s+classic|is\s+here\s+in|defied\s+the|echoes\s+through|change\s+domain|save\s+files|currently\s+lost|deleted\s+in|underrated\s+\w+\s+movie|highly\s+recommended|worst\s+team|ghosts\s+but\s+only|built\s+on\s+illusion|forged\s+in\s+vengeance|everybody\s+has\s+a\s+price|favou?rite\b.*\bfilm|next\s+era\s+of\s+entertainment|one\s+of\s+those\s+rare|stays\s+with\s+you|after\s+the\s+credits\s+roll)\b/i;

function isTaglineSentence(rawLine, cleanCandidate) {
  const raw = stripEmojis(String(rawLine || '')).trim();
  const c = String(cleanCandidate || '').trim();
  if (!raw || !c) return false;
  if (/[.~](?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b/i.test(raw)) return false;
  if (/\b(?:19|20)\d{2}\b/.test(raw) || /\b(?:4320p|2160p|1440p|1080p|720p|480p|4K|UHD|WEB[-\s]?DL|WEBRip|BluRay|HEVC|x26[45]|S\d{1,2})\b/i.test(raw)) return false;
  if (TAGLINE_SENTENCE_HINT_RE.test(raw) || TAGLINE_SENTENCE_HINT_RE.test(c)) return true;
  const words = c.split(/\s+/).filter(Boolean);
  if (words.length >= 6 && (/[!…?]/.test(raw) || /\b(?:is|are|was|were|will|can|could|never|always|sometimes|when|something|nothing|everything|everyone)\b/.test(raw))) {
    return true;
  }
  return false;
}

/**
 * Choose the cleanest movie/series title across message heading and filename sources.
 * Rejects junk, generic captions ("A Movie"), 2-char source codes ("BD", "JC", "EX"),
 * and unrelated promo taglines ("He's back from the shadows...") whenever a descriptive
 * media filename exists.
 */
function pickBestTitleFromSources(sources = [], releaseYear = null) {
  const hasSeriesYearSource = (sources || []).some(s =>
    /^(?:19|20)\d{2}[\s._]+(?:S[O0]?\d{1,2}|Season[\s._:\-]*\d+)\b/i.test(stripEmojis(String(s || '')).trim())
  );
  const evaluated = [];
  for (const src of sources || []) {
    if (!src) continue;
    const raw = String(src).trim();
    const clean = cleanTitleForApi(raw, releaseYear);
    const hasMediaExt = /\.(?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b/i.test(raw);
    const hasReleaseTokens = hasMediaExt || /\b(?:4320p|2160p|1440p|1080p|720p|540p|480p|4K|UHD|WEB[-\s]?DL|WEBRip|Blu[-\s]?Ray|BDRip|REMUX)\b/i.test(raw);
    if (!clean || (clean.length < 2 && !(releaseYear != null && /^[A-Z0-9]$/i.test(clean)))) continue;
    const isSeriesYearMatch = /^(?:19|20)\d{2}$/.test(clean) && (hasSeriesYearSource || /^(?:19|20)\d{2}[\s._]+(?:S[O0]?\d{1,2}|Season[\s._:\-]*\d+)\b/i.test(stripEmojis(raw).trim()));
    const allowRealShortTitle = releaseYear != null && (hasMediaExt || /\b(?:19|20)\d{2}\b/.test(raw)) && /^(?:video|test)$/i.test(clean);
    if ((!isSeriesYearMatch && isJunkTitle(clean, releaseYear, hasMediaExt)) || (!allowRealShortTitle && isGenericTitleCandidate(clean))) continue;
    evaluated.push({ raw, clean, hasReleaseTokens });
  }
  if (!evaluated.length) return null;

  const first = evaluated[0];
  const fileCand = evaluated.find(c => c.hasReleaseTokens);
  if (!fileCand || fileCand === first) return first;

  const sigWords = s => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length >= 3));
  const firstWords = sigWords(first.clean);
  const fileWords = sigWords(fileCand.clean);
  let overlap = 0;
  for (const w of firstWords) if (fileWords.has(w)) overlap++;

  if (!first.hasReleaseTokens) {
    if (first.clean.length <= 2 && fileCand.clean.length >= 4 && overlap === 0) return fileCand;
    if (isTaglineSentence(first.raw, first.clean) && (overlap === 0 || first.clean.length > fileCand.clean.length + 10)) return fileCand;
  }

  // Upgrade stored title when newer parser produces a cleaner form of the same filename
  // (e.g. recovered "SA RE GA MA PA..." over older stripped "SA RE GA PA...", or stripped "Restored").
  if (fileCand.clean !== first.clean && fileWords.size >= 2 && overlap >= Math.min(2, fileWords.size)) {
    if (/\bMA\s+PA\b/i.test(fileCand.clean) && !/\bMA\s+PA\b/i.test(first.clean)) return fileCand;
    if (/\b(?:Restored|Version)\b/i.test(first.clean) && !/\b(?:Restored|Version)\b/i.test(fileCand.clean)) return fileCand;
  }

  return first;
}

// ─── AUDIO TRACKS ────────────────────────────────────────────────────────────
function extractAudioTracks(text) {
  if (!text) return null;
  const found=new Set();
  // Match 'Audio Tracks:', 'Audios:', ' Audio:', ' Audios:' lines
  const p1=text.match(/(?:(?:AUDIO\s*TRACKS?)|(?:Audios?))\s*[:\-]\s*([^\n]+)/i);
  if (p1&&p1[1]&&!/kbps|kb\/s/.test(p1[1])) {
    // Split on , | & + and 'and'
    p1[1].split(/[,|&+]|\band\b/i).forEach(s=>detectAllLanguages(s.replace(/\(.*?\)/g,'').trim()).forEach(l=>found.add(l)));
  }
  const p2=text.match(/Audio\s*Tracks?[^\n]*\n([\s\S]+?)(?=\n\n|https?:\/\/|@|$)/i);
  if (p2&&p2[1]) {
    p2[1].split('\n').map(l=>l.trim()).filter(Boolean).forEach(line=>{
      line.split(/[|+,&]/).forEach(part=>detectAllLanguages(part.trim()).forEach(l=>found.add(l)));
    });
  }
  (text.match(/\[([A-Za-z]+(?:[-+\/][A-Za-z]+){1,})\]/g)||[]).forEach(b=>detectAllLanguages(b).forEach(l=>found.add(l)));
  // Also check 'TEL-TAM-HIN-MAL-KAN' style hyphenated language codes in filenames
  const hyphenLangs=text.match(/\b([A-Z]{2,3}(?:-[A-Z]{2,3}){2,})\b/g)||[];
  hyphenLangs.forEach(hl=>hl.split('-').forEach(code=>detectAllLanguages(code.trim()).forEach(l=>found.add(l))));
  if (found.size===0&&/\bDUAL\b/i.test(text)) found.add('Multi');
  if (!found.size) return null;
  const spec=Array.from(found).filter(l=>l!=='Multi');
  return spec.length?spec.join(', '):'Multi';
}

// ─── YEAR ────────────────────────────────────────────────────────────────────
// Priority 1: year inside brackets/parens → most explicit: (2023) or [2023]
// Priority 2a: LAST year in dot-separated filename (the release year, not title part)
//              e.g. "2018.Everyone.Is.A.Hero.2023.1080p" → 2023
// Priority 2b: year preceded by separator → Movie.Name.2023.1080p
// Priority 3: year at end of string before extension
// Priority 4: any year found (last resort)
function extractYear(sources) {
  const cleanDim = str => String(str || '').replace(/\b\d{3,4}\s*[x×*]\s*\d{3,4}\b/gi, ' ');
  const maxReleaseYear = new Date().getFullYear() + 2;
  const isValidRelYear = y => y >= 1900 && y <= maxReleaseYear;
  // P1: bracketed year — most reliable signal in Telegram posts like "Title (2023)"
  for (const s of sources) {
    if (!s) continue;
    const cs = cleanDim(s);
    const m = cs.match(/[\[({]\s*(19\d{2}|20\d{2})\s*[\])}]/);
    if (m && isValidRelYear(parseInt(m[1], 10))) return parseInt(m[1], 10);
  }
  // P2a: For dot-separated filenames, collect ALL separator-bounded years and
  //       return the LAST one BEFORE a quality/codec token.
  //       This handles: "2018.Everyone.2023.1080p" → 2023 (not 2018 which is the title)
  for (const s of sources) {
    if (!s) continue;
    const cs = cleanDim(s);
    if (!(/[._]/.test(cs))) continue; // only applies to dot/underscore filenames
    const QUALITY_RE = /\b(4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|4[Kk]|UHD|WEB[-_.]?DL|WEBRip|HDRip|BluRay|BDRip|REMUX|HEVC|x265|x264|VP9|VP8|MPEG[ ._-]?[24]|Xvid|DivX|ProRes|Theora|VC[ ._-]?1|AVC|AV1|VP9|VP8|AMZN|NF|DSNP|ZEE5|SUNNXT|JIOHS|AHA|HMAX|HOTSTAR|CRKL|PCOK|DPLS)\b/i;
    const qualMatch = QUALITY_RE.exec(cs);
    const searchIn = qualMatch ? cs.substring(0, qualMatch.index) : cs;
    // Find ALL years in the pre-quality section (lookbehind/lookahead so .2021.2026. yields BOTH)
    const allYears = [];
    const yearRE = /(?<=[._\-\s])(19\d{2}|20\d{2})(?=[._\-\s]|$)/g;
    let ym;
    while ((ym = yearRE.exec(searchIn)) !== null) {
      const y = parseInt(ym[1], 10);
      if (isValidRelYear(y)) allYears.push(y);
    }
    if (allYears.length > 0) {
      // If multiple years found (e.g. title starts with year + release year),
      // return the LAST year (the release year)
      return allYears[allYears.length - 1];
    }
  }
  // P2b: year embedded between dots/underscores/dashes — single year case
  for (const s of sources) {
    if (!s) continue;
    const m = cleanDim(s).match(/[._\-](19\d{2}|20\d{2})[._\-\s]/);
    if (m && isValidRelYear(parseInt(m[1], 10))) return parseInt(m[1], 10);
  }
  // P3: year at tail, just before file extension or end of string
  for (const s of sources) {
    if (!s) continue;
    const m = cleanDim(s).match(/(19\d{2}|20\d{2})\s*(?:$|\.(?:mkv|mp4|avi|mov|ts|zip|rar))/i);
    if (m && isValidRelYear(parseInt(m[1], 10))) return parseInt(m[1], 10);
  }
  // P4: first year anywhere (last resort — skip series titled as a year like "1923.S01" or future years like 2099)
  for (const s of sources) {
    if (!s) continue;
    const strippedLeadSeriesYear = cleanDim(s).replace(/(?:^|[\s._])(?:19|20)\d{2}(?=[\s._]+(?:S[O0]?\d{1,2}|Season\s*\d+)\b)/gi, ' ');
    const m = strippedLeadSeriesYear.match(/\b(19\d{2}|20\d{2})\b/);
    if (m && isValidRelYear(parseInt(m[1], 10))) return parseInt(m[1], 10);
  }
  return null;
}

function extractYearCandidates(sources) {
  const years = [];
  const maxReleaseYear = new Date().getFullYear() + 2;
  const QUALITY_CUT_RE = /\b(4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|4[Kk]|UHD|WEB[-_.]?DL|WEBRip|HDRip|BluRay|BDRip|REMUX|HEVC|x26[45]|AVC|AV1)\b/i;
  for (const source of sources || []) {
    const year = extractYear([source]);
    if (year && !years.includes(year)) years.push(year);
    const cleaned = String(source || '')
      .replace(/\b\d{3,4}\s*[x×*]\s*\d{3,4}\b/gi, ' ')
      .replace(/(?:^|[\s._])(?:19|20)\d{2}(?=[\s._]+(?:S[O0]?\d{1,2}|Season\s*\d+)\b)/gi, ' ');
    const qm = QUALITY_CUT_RE.exec(cleaned);
    const head = qm ? cleaned.slice(0, qm.index) : cleaned;
    const re = /(?<=^|[\s._(\[-])(19\d{2}|20\d{2})(?=$|[\s._)\]-])/g;
    let m;
    while ((m = re.exec(head)) !== null) {
      const y = parseInt(m[1], 10);
      if (y && y <= maxReleaseYear && !years.includes(y)) years.push(y);
    }
  }
  return years;
}

// ─── MASTER PARSER ───────────────────────────────────────────────────────────
// Normalize bare URLs, fix typos/glued prefixes ("ZIP'https://", "[5GB]https://"),
// expand inline [Label](URL) markdown links, and merge broken filename lines.
const BARE_PROVIDER_URL_RE = /(?<![A-Z0-9/:@.-])((?:itsfriday\.apexes\.workers\.dev)|(?:(?:[A-Z0-9-]+\.)*(?:gdflix|gdlink|gdtot|extralink|neolinks|gtlinks|hubcloud|drivehub|tmbcloud|filepress|fpgo|filebee|drivenext|appdrive)\.[A-Z]{2,}(?:\.[A-Z]{2,})?))(?::\d+)?(\/[^\s<>"']*)?/gi;
const HOST_LABEL_INLINE_RE = /^(GDFlix|HubCloud|ItsFriday|GDLink|TeraBox|GoFile|PixelDrain|Google\s*Drive|1Fichier|FilePress|FileBee|DriveNext|AppDrive|TMBCloud|StreamTape|GF|FP|FB|HC|DL|GD|DN|AD|TMB|TG|Download|Link\s*\d*|Mirror\s*\d*|Server\s*\d*|Click\s*Here|Direct\s*Link|Backup\s*Link|CDN\s*\d*|ZIP|PACK|RAR)$/i;
const KNOWN_PROVIDER_LINE_URL_RE = /(?:https?:\/\/|itsfriday\.apexes\.workers\.dev\/|(?:[a-z0-9-]+\.)*(?:gdflix|gdlink|hubcloud|drivehub|tmbcloud|filepress|fpgo|filebee|drivenext|appdrive|gdtot|extralink|neolinks|gtlinks)\.[a-z]{2,}(?::\d+)?\/)\S+/i;

function normalizeMessageTextLines(rawText, { keepEmojis = false } = {}) {
  const baseText = keepEmojis
    ? String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    : stripEmojis(String(rawText || ''));

  const normalized = baseText
    .replace(/\bH(?=https?:\/\/)/gi, '')
    .replace(/^[ \t]*(?:[A-Z0-9 _\-]{1,18})[:'’]\s*(?=https?:\/\/)/gim, '')
    .replace(/^[ \t]*(?:GF|FP|FB|HC|DL|GD|DN|AD|TMB|TG|GDF|HUB|CLOUD|MIRROR\s*\d*|LINK\s*\d*|DOWNLOAD)\s+(?=https?:\/\/)/gim, '')
    .replace(BARE_PROVIDER_URL_RE, (_match, host, p = '') => 'https://' + host + p)
    .replace(/(?<![:/])\b(dtflix\.ink\/\S*)/gi, 'https://$1')
    .replace(/(?<![:/])\b(filepress\.in\/\S+)/gi, 'https://$1');

  const expandedLines = [];
  for (const rawLine of normalized
    .split('\n')
    .map(l => l.trim().replace(/^[>\u2022•●▸►\-–—*»➤➣➔➜➝]+(?:\s*[:-]+)?\s*(?=https?:\/\/)/i, '').trim())
    .filter(l => l.length > 0)) {
    let pos = 0;
    const parts = [];
    let hadLink = false;
    let m;
    const stripTrailingUrlPunct = u => String(u || '').trim().replace(/[.,;:!?)\]>'"]+$/, '');
    const mdRe = /\[([^\]]+)\]\((https?:\/\/[^\)]+)\)/g;
    while ((m = mdRe.exec(rawLine)) !== null) {
      hadLink = true;
      const before = rawLine.slice(pos, m.index).trim();
      if (before) parts.push(before);
      const label = m[1].trim();
      const url = stripTrailingUrlPunct(m[2]);
      if (!HOST_LABEL_INLINE_RE.test(label)) parts.push(label);
      if (url) parts.push(url);
      pos = m.index + m[0].length;
    }
    const after = rawLine.slice(pos).trim();
    if (after) parts.push(after);

    const pushSplitUrls = (segment) => {
      if (/^https?:\/\/\S+$/i.test(segment)) {
        const cleanedUrl = stripTrailingUrlPunct(segment);
        if (cleanedUrl) expandedLines.push(cleanedUrl);
        return;
      }
      if (/https?:\/\/\S+/i.test(segment)) {
        const inlineUrlRe = /(https?:\/\/[^\s<>"'\]]+)/gi;
        let uPos = 0;
        let um;
        while ((um = inlineUrlRe.exec(segment)) !== null) {
          const beforeRaw = segment
            .slice(uPos, um.index)
            .replace(/(?:ZIP|PACK|RAR|DL|DOWNLOAD|LINK|MIRROR)?\s*[:'’\-–—|»➤➣➔➜➝]+\s*$/i, '')
            .replace(/[\-–—:|»➤➣➔➜➝\s]+$/, '')
            .trim();
          if (beforeRaw && !HOST_LABEL_INLINE_RE.test(beforeRaw)) expandedLines.push(beforeRaw);
          const cleanedUrl = stripTrailingUrlPunct(um[1]);
          if (cleanedUrl) expandedLines.push(cleanedUrl);
          uPos = um.index + um[0].length;
        }
        const tailRaw = segment.slice(uPos).trim();
        if (tailRaw && !HOST_LABEL_INLINE_RE.test(tailRaw)) expandedLines.push(tailRaw);
        return;
      }
      expandedLines.push(segment);
    };

    if (hadLink) {
      for (const seg of parts) pushSplitUrls(seg);
    } else {
      pushSplitUrls(rawLine);
    }
  }

  return mergeBrokenFilenameLines(expandedLines);
}

// Pair URLs in a contiguous trailing block (`U >= F`) across `F >= 2` unconsumed file descriptors
// when channels post all quality filenames first and all mirror URLs together at the bottom.
function distributeUrlRunAcrossPendingFiles(pendingFiles, urlItems) {
  const F = pendingFiles.length;
  const U = urlItems.length;
  if (F < 2 || U < F) return null;

  // Case 1: Strict 1-to-1 file-to-URL order
  if (U === F) {
    return urlItems.map((u, idx) => ({ file: pendingFiles[idx], item: u }));
  }

  const hosts = urlItems.map(u => detectHost(u.url));

  // Case 2: Exact host-grouped blocks (e.g. F GDFlix links followed by F HubCloud links)
  if (U % F === 0) {
    const M = U / F;
    let hostGrouped = true;
    const sliceHosts = [];
    for (let g = 0; g < M; g++) {
      const groupSet = new Set(hosts.slice(g * F, (g + 1) * F));
      if (groupSet.size !== 1) { hostGrouped = false; break; }
      sliceHosts.push([...groupSet][0]);
    }
    if (hostGrouped && new Set(sliceHosts).size === M) {
      const out = [];
      for (let g = 0; g < M; g++) {
        for (let f = 0; f < F; f++) {
          out.push({ file: pendingFiles[f], item: urlItems[g * F + f] });
        }
      }
      return out;
    }

    // Check interleaved exact M-mirrors per file (e.g. [HubCloud, GDFlix] repeated F times)
    let interleavedExact = true;
    for (let f = 0; f < F; f++) {
      const slice = hosts.slice(f * M, (f + 1) * M);
      if (new Set(slice).size !== M) { interleavedExact = false; break; }
    }
    if (interleavedExact) {
      const out = [];
      for (let f = 0; f < F; f++) {
        for (let m = 0; m < M; m++) {
          out.push({ file: pendingFiles[f], item: urlItems[f * M + m] });
        }
      }
      return out;
    }
  }

  // Case 3: Cyclic mirror chunks even when one file is missing a mirror
  const chunks = [];
  let cur = [];
  let seenInChunk = new Set();
  const targetMaxChunk = U % F === 0 ? Math.max(2, U / F) : Math.ceil(U / F);
  for (let i = 0; i < U; i++) {
    const h = hosts[i];
    const remainingFilesAfterAdvance = F - (chunks.length + 1);
    const remainingUrlsAfterAdvance = U - i;
    if (
      cur.length > 0 &&
      remainingFilesAfterAdvance >= 1 &&
      remainingUrlsAfterAdvance >= remainingFilesAfterAdvance &&
      (seenInChunk.has(h) || (cur.length >= targetMaxChunk && U % F === 0))
    ) {
      chunks.push(cur);
      cur = [];
      seenInChunk = new Set();
    }
    cur.push(urlItems[i]);
    seenInChunk.add(h);
  }
  if (cur.length) chunks.push(cur);

  if (chunks.length === F) {
    const out = [];
    for (let f = 0; f < F; f++) {
      for (const item of chunks[f]) out.push({ file: pendingFiles[f], item });
    }
    return out;
  }

  return null;
}

function parseMessageBlock(rawText, messageId, msgDate) {
  if (!rawText||typeof rawText!=='string') return null;
  const emojiStripped=stripEmojis(rawText);
  const lines = normalizeMessageTextLines(rawText);
  if (!lines.length) return null;

  const isUrl=l=>/^https?:\/\//i.test(l);
  const isRootProviderUrl = l => {
    try {
      const p = new URL(String(l || '').trim());
      return (p.pathname === '/' || !p.pathname) && !p.search && isKnownProviderHost(p.hostname);
    } catch (_) { return false; }
  };
  const isTgLink=l=>/(?:^|\s)(?:https?:\/\/)?t\.me\/(joinchat|\+|[a-zA-Z])|telegram\.me/i.test(l);
  const isYtLink=l=>/youtube\.com|youtu\.be/i.test(l);
  const isIgnorableLink = l => isTgLink(l) || isYtLink(l) || isRootProviderUrl(l);
  const isPromo=l=>{
    const noFile=!/[.~](?:mkv|mp4|zip|rar|avi|tar|7z|iso|mov|m2ts|ts)\b|\d{3,4}p|\b(?:8K|4K|2K|QHD|UHD)\b|\d+(?:\.\d+)?\s*(?:TB|GB|MB|GiB|MiB)\b|\b(S\d{2}E\d{2}|Season|Episode)\b/i.test(l);
    const hasPromo=/\b(join|subscribe|forward|copyright|dmca|click here|share this|our channel|follow us|backup channel)\b/i.test(l)||/\.t\.me(?:\/|$)/i.test(l)||/telegram\.me/i.test(l);
    return noFile&&hasPromo;
  };

  // ── Helper: is this line a real file descriptor? ──────────────────────────
  const isFileDesc=l=>{
    if (!l||isUrl(l)||isMetadataLine(l)||isPromo(l)||isTgLink(l)||isLinkLabel(l)) return false;
    const _fl = l.trim();
    return (
      /[.~](?:iso|mkv|mp4|avi|zip|rar|tar|7z|m2ts|mov)\b/i.test(_fl)||
      /\b(8K|4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|4[Kk]\b|2[Kk]\b|QHD|UHD)\b/i.test(_fl)||
      /\b\d+(?:\.\d+)?\s*(?:TB|GB|MB|TiB|GiB|MiB)\b/i.test(_fl)
    ) && _fl.length > 3;
  };

  // Collect track rows tightly associated with this file only. Stop at the
  // nearest title/file boundary so one variant cannot inherit another's audio.
  const collectAudioTracksForPair = (filenameIndex, urlIndex) => {
    const anchorIndex = filenameIndex >= 0 ? filenameIndex : urlIndex;
    if (anchorIndex < 0) return [];
    const found = [];

    // Audio-track rows may appear immediately before the filename.
    for (let scan = anchorIndex - 1, steps = 0; scan >= 0 && steps < 12; scan--, steps++) {
      const line = String(lines[scan] || '').trim();
      const track = parseExplicitAudioTrackLine(line);
      if (track) { found.unshift(track); continue; }
      if (isAudioTrackSectionHeader(line) || isMetadataLine(line)) continue;
      break;
    }

    // Or immediately after the filename and before its download link.
    if (filenameIndex >= 0 && urlIndex > filenameIndex) {
      for (let scan = filenameIndex + 1; scan < urlIndex; scan++) {
        const line = String(lines[scan] || '').trim();
        const track = parseExplicitAudioTrackLine(line);
        if (track) { found.push(track); continue; }
        if (isAudioTrackSectionHeader(line) || isMetadataLine(line) || isSizeLine(line)) continue;
        if (isUrl(line) || isLinkLabel(line)) continue;
        if (isFileDesc(line)) break;
        break;
      }
    }

    const unique = [];
    const seen = new Set();
    for (const track of found) {
      const key = [track.codec, track.channels, track.language].join('|').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(track);
    }
    // Store multiple audio only when at least two distinct explicit tracks matched.
    return unique.length >= 2 ? unique.slice(0, 8) : [];
  };

  // ── Helper: extract size from a 'Size :' or 'File Size:' line ─────────────
  const extractSizeFromMeta = l => extractSize(l || '');
  const isSizeLine = line => {
    const cleanVal = stripEmojis(String(line || '')).trim();
    if (!cleanVal || !extractSize(cleanVal)) return false;
    if (/^(?:File\s*)?Size\s*[:=\-]/i.test(cleanVal)) return true;
    return /^[\s\[\](){}|,:;=\-]*(?:File\s*)?(?:Size\s*[:=\-]?\s*)?\d[\d.,\s]*\s*(?:TB|GB|MB|KB|TiB|GiB|MiB|KiB)\b(?!\s*(?:\/s|-s|ps|its?))[\s\[\](){}|,:;=\-]*$/i.test(cleanVal);
  };

  // ── Build URL+filename pairs ──────────────────────────────────────────────
  // Supports interleaved ("File1 -> URL1, File2 -> URL2"), URL-first ("URL -> File"),
  // AND batched multi-file posts ("File1, File2, File3, File4 ... URL1..URL8").
  const pairs=[];
  const processedUrlIdx=new Set(); // avoid double-processing URLs in forward/batch scan
  const consumedSizeLineIdx=new Set(); // post-URL sizes belong to the preceding file

  const resolveFileSizeNear = (fnIdx, maxUrlIdx = lines.length) => {
    let fsz = extractSize(lines[fnIdx]) || '';
    if (!fsz) {
      for (let scan = fnIdx - 1; scan >= Math.max(0, fnIdx - 10); scan--) {
        if ((isUrl(lines[scan]) && !isIgnorableLink(lines[scan])) || isFileDesc(lines[scan])) break;
        if (consumedSizeLineIdx.has(scan) || isIgnorableLink(lines[scan])) continue;
        if (isSizeLine(lines[scan])) {
          fsz = extractSizeFromMeta(lines[scan]);
          if (fsz) { consumedSizeLineIdx.add(scan); break; }
        }
        if (!isMetadataLine(lines[scan])) break;
      }
    }
    if (!fsz) {
      for (let scan = fnIdx + 1; scan < Math.min(maxUrlIdx, fnIdx + 12); scan++) {
        if ((isUrl(lines[scan]) && !isIgnorableLink(lines[scan])) || isFileDesc(lines[scan])) break;
        if (consumedSizeLineIdx.has(scan) || isIgnorableLink(lines[scan])) continue;
        if (isSizeLine(lines[scan])) {
          fsz = extractSizeFromMeta(lines[scan]);
          if (fsz) { consumedSizeLineIdx.add(scan); break; }
        }
      }
    }
    return fsz;
  };

  let pendingFiles = [];
  for (let i=0;i<lines.length;i++) {
    if (processedUrlIdx.has(i)) continue;
    const line=lines[i];
    if (!isUrl(line)) {
      if (isFileDesc(line) && !/\b(click\s+here|telegram\s+files?|drive\s+links?|join|credits?)\b/i.test(line)) {
        if (/^(\d{3,4}p|4k|8k|uhd)/i.test(line) && pendingFiles.length > 0 && pendingFiles[pendingFiles.length - 1].lineIdx === i - 1) {
          const prev = pendingFiles[pendingFiles.length - 1];
          prev.rawFilename = prev.rawFilename + ' ' + line;
          if (!prev.size) prev.size = extractSize(prev.rawFilename) || '';
          prev.lineIdx = i;
        } else {
          pendingFiles.push({ lineIdx: i, rawFilename: line, size: extractSize(line) || '' });
        }
      }
      continue;
    }
    if (isIgnorableLink(line)) continue;
    const cls=classifyUrl(line);
    if (cls==='Ignore') continue;

    // If 2+ distinct unconsumed file descriptors precede a contiguous run of URLs, pair them cleanly.
    if (pendingFiles.length >= 2) {
      const urlRun = [];
      let scanIdx = i;
      while (scanIdx < lines.length) {
        const sl = lines[scanIdx];
        if (isUrl(sl)) {
          if (!isIgnorableLink(sl)) {
            const sCls = classifyUrl(sl);
            if (sCls !== 'Ignore') urlRun.push({ lineIdx: scanIdx, url: sl, cls: sCls });
          }
          scanIdx++;
          continue;
        }
        if (isLinkLabel(sl) || /^@[A-Za-z0-9_]{3,}$/.test(String(sl || '').trim())) {
          scanIdx++;
          continue;
        }
        break;
      }

      if (urlRun.length >= pendingFiles.length) {
        for (let pIdx = 0; pIdx < pendingFiles.length; pIdx++) {
          if (!pendingFiles[pIdx].size) {
            const bound = pIdx + 1 < pendingFiles.length ? pendingFiles[pIdx + 1].lineIdx : i;
            pendingFiles[pIdx].size = resolveFileSizeNear(pendingFiles[pIdx].lineIdx, bound);
          }
        }
        const distributed = distributeUrlRunAcrossPendingFiles(pendingFiles, urlRun);
        if (distributed && distributed.length) {
          for (const d of distributed) {
            pairs.push({
              url: d.item.url,
              urlLineIdx: d.item.lineIdx,
              rawFilename: d.file.rawFilename,
              filenameLineIdx: d.file.lineIdx,
              size: d.file.size,
              urlType: d.item.cls,
            });
            processedUrlIdx.add(d.item.lineIdx);
          }
          pendingFiles = [];
          i = scanIdx - 1;
          continue;
        }
      }
    }

    // Standard single-slot pairing: walk backwards past consecutive URLs / link labels to find owning filename
    let fc=null, fcLineIdx=-1, fsz='';
    let j=i-1;
    while(j>=0&&(isUrl(lines[j])||isIgnorableLink(lines[j])||isLinkLabel(lines[j]))) j--;

    const scanStart = Math.max(0, j - 16);
    for (let scan=j; scan>=scanStart; scan--) {
      const candidate = lines[scan];
      if (isIgnorableLink(candidate)) continue;
      if (!fsz && isSizeLine(candidate) && !consumedSizeLineIdx.has(scan)) fsz = extractSizeFromMeta(candidate);
      if (isSizeLine(candidate)) continue;
      if (isMetadataLine(candidate) || isPromo(candidate) || isLinkLabel(candidate)) continue;
      if (isFileDesc(candidate)) {
        fc = candidate;
        fcLineIdx = scan;
        if (!fsz) fsz = extractSize(candidate);
        if (/^(\d{3,4}p|4k|8k|uhd)/i.test(fc) && scan > 0 && isFileDesc(lines[scan - 1])) {
          fc = lines[scan - 1] + ' ' + fc;
          fcLineIdx = scan - 1;
          if (!fsz) fsz = extractSize(fc);
        }
        break;
      }
      if (scan !== j) break;
    }

    if (fc && !fsz) {
      const fnLineIdx = fcLineIdx >= 0 ? fcLineIdx : lines.lastIndexOf(fc, i - 1);
      if (fnLineIdx >= 0) {
        fsz = resolveFileSizeNear(fnLineIdx, i);
      }
    }
    if (!fsz) {
      for (let scan=i + 1; scan < Math.min(lines.length, i + 10); scan++) {
        if (isSizeLine(lines[scan])) {
          fsz = extractSizeFromMeta(lines[scan]);
          if (fsz) consumedSizeLineIdx.add(scan);
          if (fsz) break;
        }
        if (isFileDesc(lines[scan])) break;
      }
    }
    if (fc&&/\b(click\s+here|telegram\s+files?|drive\s+links?|join|credits?)\b/i.test(fc)) { fc=null; fcLineIdx=-1; }

    pairs.push({url:line, urlLineIdx:i, rawFilename:fc||'', filenameLineIdx:fcLineIdx, size:fsz, urlType:cls});
    processedUrlIdx.add(i);
    let k=i+1;
    if (!fc && k < lines.length) {
      let fwdIdx = k;
      while (fwdIdx < lines.length && (isUrl(lines[fwdIdx])||isLinkLabel(lines[fwdIdx]))) fwdIdx++;
      if (fwdIdx < lines.length && isFileDesc(lines[fwdIdx])) {
        const fwdFc = lines[fwdIdx];
        pairs[pairs.length - 1].rawFilename = fwdFc;
        pairs[pairs.length - 1].filenameLineIdx = fwdIdx;
        if (!pairs[pairs.length - 1].size) pairs[pairs.length - 1].size = resolveFileSizeNear(fwdIdx, lines.length);
      }
    }
    while(k<lines.length&&isUrl(lines[k])&&!isIgnorableLink(lines[k])) {
      const cls2=classifyUrl(lines[k]);
      if (cls2!=='Ignore') {
        pairs.push({url:lines[k], urlLineIdx:k, rawFilename:pairs[pairs.length - 1].rawFilename||'', filenameLineIdx:pairs[pairs.length - 1].filenameLineIdx, size:pairs[pairs.length - 1].size||fsz, urlType:cls2});
        processedUrlIdx.add(k);
      }
      k++;
    }
    pendingFiles = [];
  }
  if (!pairs.length) return null;

  // Reject pure non-video chat/software/extension/account-dump posts
  const hasAnyMediaDescriptor = pairs.some(p => /[.~](?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b|\b(?:8K|4320p|2160p|1440p|1080p|720p|540p|480p|360p|240p|4K|UHD|WEB[-\s]?DL|WEBRip|BluRay|REMUX|S\d{1,2})\b/i.test(p.rawFilename || ''));
  const hasAnyAllowedProviderUrl = pairs.some(p => isKnownProviderHost(p.url));
  const joinedNonVideo = lines.join(' ');
  if (!hasAnyMediaDescriptor && (/\bpremium\b.*\baccounts?\b.*\.txt\b|\bIntroducing\s+\d+x\d+\s+Poster\s+Scraper\b/i.test(joinedNonVideo) ||
      (!hasAnyAllowedProviderUrl && (/\b(?:github\.com|whats?app.*stickers|aria2c|download\s+manager|connection\s+timed\s+out|chrome.*extensions)\b/i.test(joinedNonVideo) || /\?\s+.*\?/.test(joinedNonVideo))))) {
    return null;
  }

  // ── Extract master title — 5 strategies ──────────────────────────────────
  // Strategy 0: detect numbered-list batch format and warn
  // e.g. "1. Movie Title (2023)\nhttps://...\n2. Movie 2 (2022)\nhttps://..."
  const numberedListLines = lines.filter(l => /^\d+[\.)\-]\s+.{5,}/.test(l) && !isUrl(l) && !parseExplicitAudioTrackLine(l));
  const _isBatchList = numberedListLines.length >= 2;
  // (caller can check parsed._isBatchList to re-split if needed)

  // Strategy 1: first line that is not URL / promo / metadata and has a meaningful clean title
  // Skip codec/quality-ONLY single-line titles (AV1, 4K, HEVC, etc.)
  // Also skip pure language-list lines, size lines, and channel-hub watermarks.
  const TECH_ONLY_RE = /^\s*(AV1|HEVC|AVC|4K|UHD|4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|HDR|HDR10|DV|HLG|SDR|4K\.\.\.+)\s*$/i;
  // Lines that are ONLY a language list (e.g. "Telugu | Tamil | Hindi" OR just "Telugu | Tamil")
  const LANG_ONLY_RE = /^(?:(?:Telugu|Tamil|Hindi|Malayalam|Kannada|Bengali|Marathi|English|Japanese|Korean|Chinese|Arabic|Turkish|Spanish|French|German|Punjabi|Odia|Gujarati|Urdu|Multi|Dual)[,|\s&+]+){1,}(?:Telugu|Tamil|Hindi|Malayalam|Kannada|Bengali|Marathi|English|Japanese|Korean|Chinese|Arabic|Turkish|Spanish|French|German|Punjabi|Odia|Gujarati|Urdu|Multi|Dual)\s*$/i;
  // Single language word on its own line (e.g. just "Telugu")
  const SINGLE_LANG_RE = /^(?:Telugu|Tamil|Hindi|Malayalam|Kannada|Bengali|Marathi|English|Japanese|Korean|Chinese|Arabic|Turkish|Spanish|French|German|Punjabi|Odia|Gujarati|Urdu|Multi|Dual)\s*$/i;
  // Lines that look like a pure quality/platform descriptor without a real title
  const META_ONLY_RE = /^\s*(?:\d{3,4}p|4K|UHD|HDR|WEB[-\s]?DL|WEBRip|BluRay|HEVC|x26[45]|(?:AMZN|NF|PFLIX|DSNP|JHS|HS|ZEE5|AHA|SUNNXT|SNXT|MMAX|ETV)\s+(?:WEB[-\s]?DL|WEBRip|HDTV|REMUX|HEVC|AVC|4K))\b/i;
  let masterTitle='';
  for (const line of lines) {
    if (isUrl(line)||isPromo(line)||isMetadataLine(line)||isLinkLabel(line)) continue;
    if (TECH_ONLY_RE.test(line)) continue;
    if (LANG_ONLY_RE.test(line)) continue;   // skip language combo lines
    if (SINGLE_LANG_RE.test(line)) continue; // skip lone language words
    if (META_ONLY_RE.test(line) && line.length < 40) continue; // skip short quality-only lines
    const lineYear = extractYear([line]);
    const lineHasMedia = /[.~](?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b/i.test(line);
    const hasLineQual = /\b(?:8K|4320p|2160p|1440p|1080p|720p|540p|480p|WEB[-\s]?DL|WEBRip|BluRay|REMUX|S\d{1,2}(?:E\d{1,5})?)\b/i.test(line);
    const c=cleanTitleForApi(line, lineYear);
    if (!lineYear && !lineHasMedia && !hasLineQual && (
      /\b(?:treasure trove|collection\s+by|unforgettable|cinematic madness|reaction to unlock|give\s*proper\s*credits|rare\s*[•\-]?\s*underrated|must\s+watch)\b/i.test(line) ||
      isTaglineSentence(line, c) ||
      (line.length > 80 && /[…!]|,\s+\w+,\s+and\s+/i.test(line))
    )) continue;
    const validLen = c.length >= 2 || ((lineYear != null || lineHasMedia) && /^[A-Z0-9]$/i.test(c));
    const allowRealShortTitle = lineYear != null && (lineHasMedia || /\b(?:19|20)\d{2}\b/.test(line)) && /^(?:video|test)$/i.test(c);
    if (validLen&&!isJunkTitle(line, lineYear, lineHasMedia)&&!isJunkTitle(c, lineYear, lineHasMedia)&&(allowRealShortTitle||!isGenericTitleCandidate(c))&&!TECH_ONLY_RE.test(c)) { masterTitle=line; break; }
  }

  const firstFn=pairs[0]?.rawFilename||'';
  // Preserve a real Telegram heading before a season-tagged filename can replace it.
  const explicitMessageTitle = masterTitle && !isFileDesc(masterTitle) ? masterTitle : '';
  const masterCheckSource = masterTitle || firstFn;
  const masterCheckYear = extractYear([masterCheckSource, firstFn]);
  const masterHasMedia = /[.~](?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b/i.test(masterCheckSource);
  const cleanedMasterCheck = masterTitle ? cleanTitleForApi(masterTitle, masterCheckYear) : '';
  if (!masterTitle||isJunkTitle(masterTitle, masterCheckYear, masterHasMedia)||isJunkTitle(cleanedMasterCheck, masterCheckYear, masterHasMedia)||isLinkLabel(masterTitle)||TECH_ONLY_RE.test(masterTitle)) {
    masterTitle=firstFn;
  } else if (firstFn) {
    const fnSeries=hasExplicitSeriesIndicators(firstFn);
    const ttSeries=hasExplicitSeriesIndicators(masterTitle);
    const preferredFn = pickBestTitleFromSources([masterTitle, firstFn], masterCheckYear);
    if ((fnSeries && !ttSeries) || (preferredFn && preferredFn.raw === firstFn && !isFileDesc(masterTitle))) {
      masterTitle = firstFn;
    }
  }
  if (hasSequentialListNumbers(lines) && masterTitle) {
    masterTitle = masterTitle.replace(/^\s*\d{1,3}\.\s*(?=[A-Za-z])/g, '');
  }
  // File rows sometimes carry the size after the extension, e.g.
  // "Release.mkv [12.68 GB]". Strip the size/ripper suffix before title cleanup;
  // the original row is still used below to extract the exact file size.
  if (masterTitle && isFileDesc(masterTitle)) {
    masterTitle = stripTrailingRipperTag(masterTitle);
  }

  // Fallback: extract from streaming URL slug
  if (!masterTitle||isJunkTitle(masterTitle, masterCheckYear, masterHasMedia)||cleanTitleForApi(masterTitle, masterCheckYear).length<1) {
    for (const line of lines) {
      if (!isUrl(line)) continue;
      const slug=extractTitleFromStreamingUrl(line);
      if (slug&&slug.length>=3) { masterTitle=slug; break; }
    }
  }

  const fullText=lines.join(' ');
  // Keep the title/message year (usually the show's first-air year) separate
  // from each filename year (often the year a later season was released).
  const messageYear = explicitMessageTitle ? extractYear([explicitMessageTitle]) : null;
  const fileYearCandidates = extractYearCandidates(pairs.map(pair => pair.rawFilename));
  const filenameYear = fileYearCandidates[0] || extractYear([firstFn]);
  const yearCandidates = [...new Set([messageYear, ...fileYearCandidates].filter(Boolean))];
  const year = messageYear || filenameYear || extractYear([fullText]);
  if (year && !yearCandidates.includes(year)) yearCandidates.push(year);
  const {season,episode}=extractSeasonEpisode(fullText);
  const seasonPack = detectSeasonPack(fullText);
  const contentType=detectContentType(fullText);
  // Anime movies (e.g. "Your Name", "Spirited Away", "Infinity Castle") stay contentType='anime' with isSeries=false
  // unless explicit season/episode/show signals exist.
  const isSeries = contentType === 'series' || season !== null || episode !== null || seasonPack.isSeasonPack || hasExplicitSeriesIndicators(fullText);

  // ────────────────────────────────────────────────────────────────
  // TITLE CLEAN: The golden rule of filename parsing:
  //   Everything BEFORE the first quality/resolution/codec/platform tag = the title.
  // ────────────────────────────────────────────────────────────────
  let cleanedTitle = stripLeadingTitleNoise(masterTitle);

  // Step 1: Split at first tech token
  if (/[._]/.test(cleanedTitle)) {
    const spaced = cleanedTitle.replace(/[._]/g, ' ');
    const TECH_TOKEN_RE = /\b(4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|4K|UHD|WEB[-\s]?DL|WEBRip|BluRay|BD[\s._-]?(?:25|50)|BDRip|HDRip|REMUX|HEVC|x265|x264|VP9|VP8|MPEG[ ._-]?[24]|Xvid|DivX|ProRes|Theora|VC[ ._-]?1|AV1|VP9|VP8|AVC|AMZN|NF|DSNP|ZEE5|SUNNXT|JIOHS|TK|SS|AHA|ARTL|HMAX|HOTSTAR|CRKL|PCOK|DPLS|DDPd?|AAC|DTS|FLAC|DD5|DD2|HDR|SDR|DV|HLG)\b/i;
    const techMatch = TECH_TOKEN_RE.exec(spaced);
    if (techMatch && techMatch.index > 3) {
      cleanedTitle = spaced.substring(0, techMatch.index);
    } else {
      cleanedTitle = spaced;
    }
  }

  // Step 2: Cut at year — only if the year is NOT part of the actual title name.
  // Safe to cut when preceded by space/dot/dash/underscore. NOT when preceded by a letter
  // (e.g. "2001: A Space Odyssey" — do NOT cut at 2001).
  if (year) {
    const yStr = String(year);
    const yi   = cleanedTitle.indexOf(yStr);
    if (yi >= 1) {
      const charBefore = cleanedTitle[yi - 1] || '';
      // Only cut when preceded by a separator, not by a word character
      if (/[\s.\-_(]/.test(charBefore)) {
        const candidate = cleanedTitle.substring(0, yi).trim();
        // Protect numeric titles: if cutting at year would leave us empty
        // BUT the title STARTS with a 4-digit number that is NOT the release year,
        // keep the full string (e.g. "2012 2009" → title="2012", year=2009).
        if (candidate.length < 1) {
          const numericStart = cleanedTitle.match(/^(\d{1,4})(?:[\s._(\[|])/);
          if (numericStart) {
            const n = parseInt(numericStart[1], 10);
            if (n !== year) cleanedTitle = String(n); // e.g. "2012" the movie
            // else: year IS the title (standalone year) — leave cleanedTitle as-is
          }
        } else {
          cleanedTitle = candidate;
        }
      }
    }
  }

  // Step 3: Cut at S01/S01E01/Season N tag (protect leading title like "S3 (2017)")
  // Apply O→0 normalization first (handles channels that write SO1, SO2 etc.)
  const cleanedForSTag = cleanedTitle.replace(/\bS([Oo])(\d)/gi, 'S0$2');
  const sTag = cleanedForSTag.match(/\b(?:S\d{1,2}(?:\s*E\d{1,5})?|(?<!\bOpen[\s._-]+)Season[\s._:\-]*\d{1,2}(?:\s*E\d{1,5})?)\b/i);
  if (sTag && sTag.index > 2) cleanedTitle = cleanedTitle.substring(0, sTag.index);

  cleanedTitle=cleanedTitle
    // ── Strip resolution clusters ("1080p, 720p & 360p") before dot/space cleanup ──
    .replace(/\b(?:(?:[2-9]\d{2}|1\d{3}|2\d{3}|4\d{3})p|4K|8K|HQ)(?:\s*[,&\/]+\s*(?:(?:[2-9]\d{2}|1\d{3}|2\d{3}|4\d{3})p|4K|8K|HQ))+/gi, ' ')
    // ── Strip @channel handles, brand watermarks, and metadata hashtags while preserving "#1" ──
    .replace(/(?:^|\s)@[A-Za-z0-9_]+\s*(?:[-–—:|]\s*)?/g, ' ')
    .replace(/^\s*[-–—:|•►▶◆×]+\s*/g, '')
    .replace(/^(?:Name|Title)\s*[:\-]\s*/i, '')
    .replace(/(?<!#)(?<=\s)#(?![0-9]{1,2}(?:\s|$))[a-zA-Z0-9_]+/g,'')
    .replace(/(?<=.{3,})\s+(HOiCHOi|Hoichoi)\s*(RAW|Unlimited|Original)\s*[A-Za-z0-9]*\s*$/i, '')
    .replace(/\s*(JoyMaa|JanaSeksPyaar|PodMereUreJabo|RoserGolla|MosirJANA|LiCKW33D|PodMere[A-Za-z]+)\s*$/i, '')
    .replace(/\b(Benzmovies|NaMovies|Friday4KPopcorn|Malli4U\s*Official|Malli4UOfficial|SPiDEY|LRTX|DS4K|LiCKW33D|TEAMX|TamilMV|Tamilyogi)\b/gi, '')
    // Language words (must strip before other passes)
    .replace(/\b(telugu|tamil|hindi|malayalam|kannada|bengali|english|marathi|japanese|korean|chinese|arabic|turkish|spanish|french|german|punjabi|dual|multi)\b/gi,'')
    // Codecs — dot AND space variants
    .replace(/\bH[.\s]+26[45]\b/gi,'')
    .replace(/\bx26[45]\b/gi,'')
    // File extensions
    .replace(/[~\.](?:iso|mkv|mp4|avi|mov|ts|m2ts|zip|rar|tar|7z)\b/gi,'')
    .replace(/\b(mkv|mp4|avi|m2ts|tar)\b/gi,'')
    .replace(/\bS\d{1,2}\s*E\d{1,5}(?:\s*[-–]\s*E?\d{1,5})+\b/gi,'')
    .replace(/\bS\d{1,2}\s*E\d{1,5}\b/gi,'').replace(/(?<!\bOpen[\s._-]+)\bSeason[\s._:\-]*\d+\b/gi,'')
    .replace(/\b(?:EP|EPISODE|EPISODES)\.?\s*(?:\(\s*\d{1,3}\s*[-–to]+\s*\d{1,3}\s*\)|\d{1,3}(?:\s*[-–to]+\s*(?:EP?\s*)?\d{1,3})?)\b/gi,'')
    .replace(/\bSeason\s*\d+\s*[-–to]+\s*\d+\b/gi,'')  // Strip season ranges: "Season 1-5"
    .replace(/\bS\d{1,2}\s*[-–]\s*S\d{1,2}\b/gi,'')    // Strip pack ranges: "S01-S04"
    .replace(/\bEpisode\s*\d+\b/gi,'').replace(/\bEp\s*\d+\b/gi,'')
    .replace(/\b(\d{1,2})x\d{2,3}\b/gi,'')
    .replace(/\b((?:[2-9]\d{2}|1\d{3}|2\d{3}|4\d{3})p|4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|8[Kk]|4[Kk]|2[Kk]|QHD|UHD|WEB[-.]?DL|TV[-.]?DL|HDRip|BluRay|BDRip|WEBRip|HEVC|x265|x264|VP9|VP8|MPEG[ ._-]?[24]|Xvid|DivX|ProRes|Theora|VC[ ._-]?1|AVC|AV1|VP9|VP8|HDR|HDR10P|REMUX|REPACK|RE[ ._-]?RIP|RERIP|REMASTRED|PROPER|SDR|HLG|DV)\b/gi,'')
    .replace(/\bH\s+26[45]\b/gi,'')
    .replace(/\b(IMAX|OPENMATTE|Remastered|\d+(?:st|nd|rd|th)\s+Anniversary(?:\s+Edition)?|Anniversary\s+(?:Edition|Cut|Collection|Boxset)|Director.?s?\s*Cut|Extended\s*Cut|Special\s*Edition|Theatrical\s*Cut|Uncut|Unrated|UNTOUCHED|Open\s*Matte|Hybrid|Fan\s*Edit|Edition)\b/gi,'')
    .replace(/(?<=.)\b(AMZN|NF|DSNP|ZEE5|SUN\s*NXT|SUNNXT|SNXT|JIOHS|ETVWIN|ARTL|HMAX|HOTSTAR|APPLE|PMTP|CRKL|PCOK|DPLS|MMAX|MGMP|DSCV|TATAPLAY|JIOCINEMA)\b/gi,'')
    .replace(/(?<=.)\b(AHA|TVNZ|SS|TK|SLV|VOOT|SONY|iT|MA)\b/g,'')
    .replace(/(?<=.)\bCR\b(?=\s*(?:WEB|HDR|HEVC|AVC|AAC|DDP|DTS|4K|1080|2160|720|x26|H26|BluRay|Blu[-\s]?Ray|$))/g,'')
    .replace(/\b(DDP\d[._\s]\d|AAC\d[._\s]\d|DTS|DD[+P]?|AC3|TrueHD|Atmos|FLAC|MP3|DDP5|DD5|DD2)\b/gi,'')
    .replace(/(?<=.)\b(Rahul4K|JeRi|TK\s*\d+\s*\d+|ATV|ETV|DE3PM|DUDU|iP0|iP[12]|JHS|MSD4K|MKV4U|MKV4K|DHD|YTS|YIFY|RARBG|PSA|FGT|NTG|EVO|ION10|CMRG|FLUX|TEPES|SiGMA|ROCCaT|SPARKS|VEXT|ULTRAHDCLUB|SMURF|OFT|mkvcage|AGAT|MZABI|MRTRJ|MRN|TOMMY|GalaxyTV|Pahe|HONE|QxR)\b/gi,'')
    .replace(/\b(ManoramaMax|EtvWin|NaMovies|TamilBlasters|Isaimini|Kuttymovies|TamilRockers|Movierulz|HDHub4u|Filmyzilla|Cinemavilla|Tamilgun)\b/gi,'')
    .replace(/\b(AAC|DDP|DD|AC3|DTS)\s+\d\s+\d\b/gi,'')
    .replace(/\bH\s*26[45]\b/gi,'')
    .replace(/\b(mkv|mp4|avi|m2ts|tar)\b/gi,'')
    .replace(/(?<=.)\bE\d{2,5}\b/gi,'')
    .replace(/\b(Combined|Complete|Pack|Collection|Boxset|Trilogy|4K\.REMUX|COMPLETE)\b/gi,'')
    .replace(/[~\.](?:iso|mkv|mp4|avi|mov|ts|m2ts|zip|rar|tar|7z)\b/gi,'')
    .replace(/[\[\(][^\]\)]*[\]\)]/g,'').replace(/(?<=\s)#(?=\s|$)/g,'')
    // Replace dots/underscores with space, but preserve hyphens BETWEEN proper-case words
    // e.g. "Hanu-Man" keeps hyphen; "11-11" stays "11-11"; "H264-NaMovies" becomes space
    .replace(/[._]+/g,' ')                              // dots and underscores → space
    .replace(/(?<=[A-Z]{2,})-(?=[A-Z])/g,' ')          // UPPER-UPPER: WEB-DL → space
    .replace(/(?<=[0-9])-(?=[A-Z])/g,' ')              // digit-UPPER: H264-NaMovies → space
    .replace(/(?<=[A-Z])-(?=[0-9])/g,' ')              // UPPER-digit: x265-3 → space
    .replace(/\s*[-–]?\s*\b(?:(?:Un\s*censored|Untouched|Remastered|Extended|Reloaded|Original|Raw\s*(?:&|and)\s*Undekha)\s+)?Version\b(?:\s*[-–]?\s*)?$/i,'')
    .replace(/\s+/g,' ')
    .replace(/(?<=.)(?:\s+(?:iso|zip|rar|tar|7z|sbv|subtitles?))+$/gi, '')
    .replace(/[\(\[\-\u2013\u2014\s]+$/,'').trim();

  cleanedTitle=stripEmojis(cleanedTitle).replace(/^\s*[-–—:|]+\s*/g, '').replace(/xdecdotx/g, '.').trim();
  cleanedTitle = stripRedundantLeadingInitialism(cleanedTitle);
  const hasMediaContext = /[.~](?:mkv|mp4|avi|mov|m2ts|ts|iso|zip|rar|tar|7z)\b/i.test(masterTitle || firstFn);
  // Final guard: protect numeric series/movie titles ("1923", "300", "9", "1917")
  const _rawMasterTrimmed = stripEmojis(masterTitle || '').trim();
  let _usedNumericFallback = false;
  if (!cleanedTitle || cleanedTitle.length < 2 || isJunkTitle(cleanedTitle, year, hasMediaContext)) {
    const _numericM = _rawMasterTrimmed.match(/^(\d{1,4})(?:[\s._(\[|])/);
    if (_numericM) {
      const _n = parseInt(_numericM[1], 10);
      const isLeadSeriesYearTitle = /^(\d{4})[\s._]+(?:S[O0]?\d{1,2}|Season\s*\d+)\b/i.test(_rawMasterTrimmed);
      if (_n < 1900 || _n > 2099 || isLeadSeriesYearTitle) {
        cleanedTitle = String(_n); _usedNumericFallback = true; // e.g. "300", "9", "1923"
      } else if (year && year !== _n) {
        cleanedTitle = String(_n); _usedNumericFallback = true; // e.g. "1917" (released 2019)
      }
    }
  }
  // Do NOT wipe a valid numeric-fallback title via isJunkTitle
  // Single-letter or single-digit title fallback: movies titled with one char (e.g. "V" 2020 Telugu, "I" 2015 Tamil, "3" 2012)
  if ((!cleanedTitle || cleanedTitle.length < 2) && year) {
    const _slM = _rawMasterTrimmed.match(/^([A-Z0-9])(?:\s+\(|\s+\[|\.|\s+(?:19|20)\d{2})/i);
    if (_slM) { cleanedTitle = _slM[1]; _usedNumericFallback = true; }
  }
  if (!_usedNumericFallback && (!cleanedTitle || cleanedTitle.length < 1 || isJunkTitle(cleanedTitle, year, hasMediaContext))) {
    // Recover from a release filename or streaming URL slug before skipping the entire block
    const fnCandidate = pairs
      .map(p => cleanTitleForApi(p.rawFilename, year))
      .find(c => c && (c.length >= 2 || ((year || hasMediaContext) && /^[A-Z0-9]$/i.test(c))) && !isJunkTitle(c, year, true));
    if (fnCandidate) {
      cleanedTitle = fnCandidate;
    } else {
      return null;
    }
  }

  // Language detection — multi-source
  const audioLang=extractAudioTracks(emojiStripped);
  const inlineLang=detectLanguage(fullText);
  // Platform/release-group inference (e.g. SUNNXT → Telugu, TamilBlasters → Tamil)
  const platformLang=inferLanguageFromPlatform(fullText);
  const detectedLanguages = detectAllLanguages(fullText);
  const languageInfo = classifyLanguages(detectedLanguages, fullText);
  const allLanguages = languageInfo.languages;
  const language = allLanguages.length
    ? allLanguages.join(', ')
    : (languageInfo.languageType || audioLang || inlineLang || platformLang || '');

  // Build download slots
  const fileMap={};
  for (const pair of pairs) {
    const rawFn=pair.rawFilename||masterTitle;
    const hasDedicatedFn = rawFn !== masterTitle;
    let quality=normalizeQuality(rawFn);
    // Size: only pull from rawFn itself (most accurate). Pair-extracted size is next.
    // Do NOT fall back to masterTitle or fullText when we have per-link filenames,
    // because that incorrectly assigns the same size to 1080p and 720p variants.
    let size=extractSize(rawFn);
    if (!size && pair.size) size=pair.size;
    // Only use fullText/masterTitle size when there's no dedicated filename at all
    // (i.e. the parser couldn't find a filename line near the URL)
    if (!size && !hasDedicatedFn) {
      // Try to find a full non-URL line containing this quality token and a real size
      // without fixed-width slicing that could truncate bitrates like "3.39 Mb/s" to "3.39 Mb".
      const qualLine = quality !== 'HD'
        ? lines.find(l => !isUrl(l) && new RegExp(`\\b${quality.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(l) && extractSize(l))
        : null;
      const qualSize = qualLine ? extractSize(qualLine) : '';
      if (qualSize) {
        size = qualSize;
      } else {
        // Last resort: any size in fullText (only when there are no per-link filenames at all)
        const anyPairHasFn = pairs.some(p => p.rawFilename && p.rawFilename !== masterTitle);
        if (!anyPairHasFn) size = extractSize(fullText);
      }
    }

    const hdr=detectHDR(rawFn);
    const codec=detectCodec(rawFn);

    if (quality==='HD'&&hasDedicatedFn) { const mq=normalizeQuality(masterTitle); if(mq!=='HD') quality=mq; }
    // When still HD: scan lines near this URL (within ±5 lines) for quality token
    // so different quality blocks in the same message don't bleed into each other.
    if (quality==='HD') {
      const urlLineIdx = lines.indexOf(pair.url);
      if (urlLineIdx >= 0) {
        const start = Math.max(0, urlLineIdx - 8);
        const nearby = lines.slice(start, urlLineIdx + 1).join(' ');
        const mq = normalizeQuality(nearby);
        if (mq !== 'HD') quality = mq;
      }
      // Last resort: fullText (only when no nearby quality found)
      if (quality==='HD') { const mq=normalizeQuality(fullText); if(mq!=='HD') quality=mq; }
    }

    const fileLangInfo = classifyLanguages(detectAllLanguages(rawFn), rawFn);
    const effectiveLangInfo = fileLangInfo.languageCount || fileLangInfo.languageType
      ? fileLangInfo
      : languageInfo;
    const fileLang = effectiveLangInfo.languages.length
      ? effectiveLangInfo.languages.join(', ')
      : (effectiveLangInfo.languageType || language);

    const pairLineIndex = Number.isInteger(pair.urlLineIdx) && pair.urlLineIdx >= 0
      ? pair.urlLineIdx
      : lines.findIndex(line => String(line).trim() === String(pair.url || '').trim());
    const rawFilenameLineIndex = Number.isInteger(pair.filenameLineIdx) && pair.filenameLineIdx >= 0
      ? pair.filenameLineIdx
      : (pairLineIndex >= 0 ? lines.lastIndexOf(String(rawFn || '').trim(), pairLineIndex) : -1);
    const pairContextStart = rawFilenameLineIndex >= 0
      ? rawFilenameLineIndex
      : Math.max(0, pairLineIndex - 8);
    const pairContext = pairLineIndex >= 0
      ? lines.slice(pairContextStart, pairLineIndex + 1).join(' ')
      : '';
    const audioTracks = collectAudioTracksForPair(rawFilenameLineIndex, pairLineIndex);
    const fileContext = rawFn + ' ' + masterTitle + ' ' + pairContext;
    const releaseMeta = detectReleaseMetadata(fileContext);
    const fileAspectRatio = extractAspectRatio(rawFn) || extractAspectRatio(masterTitle) || extractAspectRatio(pairContext);
    const fileIsIMAX = /\bIMAX\b/i.test(fileContext);
    const {season:ds,episode:de}=extractSeasonEpisode(rawFn);
    const fs=ds??season, fe=de??episode;
    const fileYear = extractYear([rawFn]) || null;
    const fileIdentity = stripEmojis(rawFn).toLowerCase().replace(/\s+/g, ' ').trim();
    const key=`${quality}__${size||'nosize'}__${releaseMeta.releaseType}__S${fs??''}E${fe??''}__${fileIdentity||pair.url}`;

    // Audio/source details are sometimes posted as adjacent "Audio:" / "Source:"
    // lines instead of being embedded in the filename.
    const technicalContext = [rawFn, pairContext].filter(Boolean).join(' ');
    const audio = extractAudio(technicalContext) || null;
    const bitDepth = detectBitDepth(technicalContext);
    const audioChannels = detectAudioChannels(technicalContext);
    const source = detectSource(technicalContext) || null;
    const container = detectContainer(rawFn) || null;
    if (!fileMap[key]) fileMap[key]={
      quality,size,hdr,codec,container,audio,bitDepth,audioChannels,audioTracks,source,
      filename:normalizeReleaseFilename(stripEmojis(rawFn).trim())||cleanedTitle,
      language:fileLang, languages:effectiveLangInfo.languages,
      languageType:effectiveLangInfo.languageType, languageCount:effectiveLangInfo.languageCount,
      isRepack:releaseMeta.isRepack, releaseType:releaseMeta.releaseType,
      isIMAX:fileIsIMAX, aspectRatio:fileAspectRatio,
      season:fs,episode:fe,fileYear,isSeasonPack:seasonPack.isSeasonPack,seasonStart:seasonPack.seasonStart,seasonEnd:seasonPack.seasonEnd,links:[]
    };
    if (!fileMap[key].links.find(l=>l.url===pair.url)) {
      const sourceHost = detectHost(pair.url);
      // Keep the original GDFlix URL intact as the permanent manual fallback.
      // Only generated download destinations are resolved per click; never rewrite
      // the stored source to a rotating/canonical GDFlix domain here.
      const storedUrl = sourceHost === 'GDFlix' ? pair.url : normalizeGdflixUrl(pair.url);
      fileMap[key].links.push({host:sourceHost,url:storedUrl,isFast:/gdflix|hubcloud|gdlink|tmbcloud|filepress|fpgo|filebee|drivenext|appdrive|itsfriday\.apexes\.workers\.dev/i.test(pair.url)});
    }
  }

  const downloads = Object.values(fileMap).map(file => ({ ...file, isSeasonPack: !!(file.isSeasonPack || seasonPack.isSeasonPack), seasonStart: file.seasonStart ?? seasonPack.seasonStart, seasonEnd: file.seasonEnd ?? seasonPack.seasonEnd }));
  if (!downloads.length) return null;

  const QO=['8K','4K','1440p','1080p','720p','576p','540p','480p','360p','240p','SD','HD'];
  const bestQuality=QO.find(q=>downloads.some(d=>d.quality===q))||'HD';

  // ── Extract IMDB / TMDB IDs embedded in message text ──────────────────────
  // e.g. "tt1234567" in any line → imdbId
  // e.g. "tmdb:1234567" or "themoviedb.org/movie/1234567" → tmdbId
  let imdbId = null;
  let tmdbIdHint = null;
  for (const line of lines) {
    if (!imdbId) {
      const im = line.match(/\b(tt\d{7,10})\b/);
      if (im) imdbId = im[1];
    }
    if (!tmdbIdHint) {
      // e.g. "tmdb:12345" or "TMDB: 12345" or "themoviedb.org/movie/12345" or "themoviedb.org/tv/12345"
      const tm = line.match(/(?:tmdb[:\s#]+|themoviedb\.org\/(?:movie|tv)\/)([0-9]{3,9})/i);
      if (tm) tmdbIdHint = tm[1];
    }
    if (imdbId && tmdbIdHint) break;
  }

  const mediaMetadata = extractMediaMetadata(fullText);
  return {
    title:cleanedTitle,rawTitle:masterTitle,year,messageYear,filenameYear,yearCandidates,language,languages:allLanguages,
    languageType:languageInfo.languageType, languageCount:languageInfo.languageCount,
    quality:bestQuality,contentType,isSeries,season,episode,isSeasonPack:seasonPack.isSeasonPack,seasonStart:seasonPack.seasonStart,seasonEnd:seasonPack.seasonEnd,downloads,messageId,
    date:msgDate||null,imdbId,tmdbIdHint,_isBatchList,
    isRepack:mediaMetadata.isRepack, releaseType:mediaMetadata.releaseType,
    isIMAX:mediaMetadata.isIMAX, aspectRatio:mediaMetadata.aspectRatio,
    runtimeMinutes:mediaMetadata.runtimeMinutes, duration:mediaMetadata.duration,
    certification:mediaMetadata.certification
  };
}

// Split multi-movie / mixed-content messages into isolated per-title blocks.
// Keeps multi-quality/audio editions of the SAME movie or multi-season runs
// of the SAME show together, while separating distinct movies AND mixed types
// (e.g. Movie + Series/Anime) even when batched or formatted without .mkv.
function splitMultiTitleMessage(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  const rawMerged = mergeBrokenFilenameLines(
    rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  );
  const stripSeqNum = hasSequentialListNumbers(rawMerged);
  const preCleaned = rawMerged
    .map(l => (stripSeqNum && /^\s*\d{1,3}\.\s*(?=[A-Za-z])/.test(l) && !/^\s*(?:19|20)\d{2}\./.test(l)
      ? l.replace(/^\s*\d{1,3}\.\s*(?=[A-Za-z])/, '')
      : l))
    .join('\n');

  const sourceLines = normalizeMessageTextLines(preCleaned, { keepEmojis: true });
  const healedNormalized = sourceLines.join('\n');
  if (!sourceLines.length) return [];

  const isUrlOnly = value => /^\s*https?:\/\/\S+\s*$/i.test(String(value || '').trim());
  const lineHasUrl = value => KNOWN_PROVIDER_LINE_URL_RE.test(String(value || '')) || /^\s*https?:\/\//i.test(String(value || '').trim());

  const candidates = [];
  let inNoteFooter = false;
  for (let index = 0; index < sourceLines.length; index++) {
    const line = String(sourceLines[index] || '').trim();
    if (!line || isUrlOnly(line)) continue;
    if (/^(?:Note\b|Audio\s*Tracks?\b|Selected\s*Tracks?\b|Source\s+\d+\s*$)/i.test(stripEmojis(line).trim()) &&
        !sourceLines.slice(index).some(l => lineHasUrl(l))) {
      inNoteFooter = true;
      continue;
    }
    if (inNoteFooter) continue;
    if (isMetadataLine(line) || isLinkLabel(line) || parseExplicitAudioTrackLine(line)) continue;

    const cleanForCheck = line.replace(/\s*https?:\/\/\S+/gi, ' ').trim();
    if (!cleanForCheck) continue;

    const hasMediaExtension = /[.~](?:iso|mkv|mp4|avi|m2ts|mov|ts|zip|rar|tar|7z)\b/i.test(cleanForCheck);
    const hasReleaseDescriptor = /\b(?:BD50|BD25|BDMV|Blu[ ._-]?Ray|BDRip|BRRip|WEB[ ._-]?(?:DL|Rip)|WEBDL|WEBRip|DVDRip|HDRip|HDTV|Remux|8K|4320p|2160p|1440p|1080p|720p|540p|480p|UHD|4K|HEVC|AVC|AV1|x26[45]|H\.?26[45])\b/i.test(cleanForCheck);
    const hasYear = /\b(?:19|20)\d{2}\b/.test(cleanForCheck);
    const hasSize = /\b\d+(?:[.,]\d+)?\s*(?:TB|GB|GiB|MB|MiB)\b/i.test(cleanForCheck);
    const hasSeriesTag = !/^\s*S\d{1,2}\s*[\[(]?(?:19|20)\d{2}/i.test(stripEmojis(cleanForCheck)) &&
      /\b(?:S[O0]?\d{1,2}(?:\s*E\d{1,3})?|Season\s*\d{1,2}(?:\s*[-–to]+\s*\d{1,2})?|Complete\s+(?:Series|Season)|\d+\s+Episodes?)\b/i.test(cleanForCheck);
    const hasSizeSoon = hasSize || sourceLines
      .slice(index + 1, Math.min(sourceLines.length, index + 3))
      .some(l => /\b\d+(?:[.,]\d+)?\s*(?:TB|GB|GiB|MB|MiB)\b/i.test(l) && !/[.~](?:iso|mkv|mp4|avi|zip|rar|tar)\b/i.test(l));
    const hasNearbyUrl = lineHasUrl(line) || sourceLines
      .slice(index + 1, Math.min(sourceLines.length, index + 6))
      .some(l => lineHasUrl(l));

    if (
      !hasMediaExtension &&
      !(hasSeriesTag && (hasReleaseDescriptor || hasSizeSoon)) &&
      !(hasYear && hasReleaseDescriptor && (hasSizeSoon || hasNearbyUrl)) &&
      !(hasYear && hasSize) &&
      !(stripSeqNum && hasYear && hasNearbyUrl)
    ) continue;

    // Collection banner headers without individual release filenames shouldn't hijack splits
    if (!hasMediaExtension && !hasSeriesTag && !lineHasUrl(line) &&
        /\b(?:COLLECTION['’]?S?|BOXSET|ALL\s+MOVIES|DUMP|CATALOG)\b/i.test(cleanForCheck) &&
        /\bCOMPLETE\s+COLLECTION\b/i.test(cleanForCheck) === false) {
      continue;
    }

    const year = extractYear([cleanForCheck]);
    const titleSource = cleanForCheck
      .replace(/[.~](?:iso|mkv|mp4|avi|m2ts|mov|ts|zip|rar|tar|7z)\b/gi, ' ')
      .replace(/\b\d+(?:[.,]\d+)?\s*(?:TB|GB|GiB|MB|MiB)\b/gi, ' ');
    let title = cleanTitleForApi(titleSource, year);
    if ((!title || isJunkTitle(title, year, true)) && /^(\d{4})[\s._]+(?:S[O0]?\d{1,2}|Season\s*\d+)\b/i.test(stripEmojis(cleanForCheck))) {
      title = stripEmojis(cleanForCheck).match(/^(\d{4})/)[1];
    }
    const isSeriesTitleYear = /^\d{4}$/.test(title) && /^(\d{4})[\s._]+(?:S[O0]?\d{1,2}|Season\s*\d+)\b/i.test(stripEmojis(cleanForCheck));
    const allowRealShortTitle = year != null && hasMediaExtension && /^(?:video|test)$/i.test(title);
    if (!title || (title.length < 2 && !(year != null && /^[A-Z0-9]$/i.test(title))) || (!isSeriesTitleYear && isJunkTitle(title, year, true)) || (!allowRealShortTitle && isGenericTitleCandidate(title))) continue;

    const rawType = detectContentType(cleanForCheck);
    const typeBucket = rawType === 'anime' ? 'anime' : ((rawType === 'series' || hasSeriesTag || hasExplicitSeriesIndicators(cleanForCheck)) ? 'series' : 'movie');
    const baseKey = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!baseKey) continue;
    const identityKey = typeBucket === 'movie'
      ? `${baseKey}|${year || ''}|movie`
      : `${baseKey}|${typeBucket}`;

    candidates.push({
      index,
      line,
      size: extractSize(cleanForCheck) || '',
      title,
      year,
      typeBucket,
      identityKey,
    });
  }

  if (candidates.length < 2) return [healedNormalized];
  const uniqueIdentities = new Set(candidates.map(c => c.identityKey));
  if (uniqueIdentities.size < 2) return [healedNormalized];

  // Batched layout check: all candidates sit BEFORE the first URL line (e.g. N distinct titles, N+ URLs below)
  const firstUrlIndex = sourceLines.findIndex(isUrlOnly);
  if (firstUrlIndex >= 2 && candidates.every(c => c.index < firstUrlIndex)) {
    const trailingUrlItems = [];
    for (let idx = firstUrlIndex; idx < sourceLines.length; idx++) {
      const sl = String(sourceLines[idx] || '').trim();
      if (isUrlOnly(sl) && !/t\.me\/|telegram\.me|youtube\.com|youtu\.be/i.test(sl) && classifyUrl(sl) !== 'Ignore') {
        trailingUrlItems.push({ lineIdx: idx, url: sl, cls: classifyUrl(sl) });
      }
    }
    if (trailingUrlItems.length >= candidates.length) {
      const batchFiles = candidates.map(c => ({ lineIdx: c.index, rawFilename: c.line, size: c.size, candidate: c }));
      const distributed = distributeUrlRunAcrossPendingFiles(batchFiles, trailingUrlItems);
      if (distributed && distributed.length) {
        const grouped = new Map();
        for (const d of distributed) {
          const k = d.file.candidate.identityKey;
          if (!grouped.has(k)) grouped.set(k, new Map());
          const fileMap = grouped.get(k);
          if (!fileMap.has(d.file.lineIdx)) fileMap.set(d.file.lineIdx, { line: d.file.rawFilename, urls: [] });
          fileMap.get(d.file.lineIdx).urls.push(d.item.url);
        }
        const batchBlocks = [];
        for (const [, fileMap] of grouped) {
          const linesOut = [];
          for (const entry of fileMap.values()) {
            linesOut.push(entry.line, ...entry.urls);
          }
          if (linesOut.length) batchBlocks.push(linesOut.join('\n'));
        }
        if (batchBlocks.length >= 2) return batchBlocks;
      }
    }
  }

  // Standard / interleaved layout: slice around each candidate (pulling directly preceding badge header if present),
  // group non-adjacent variants of the same identityKey, and skip orphan non-URL notes without aborting the split.
  const candSlices = [];
  for (let i = 0; i < candidates.length; i++) {
    let start = candidates[i].index;
    const minFloor = i === 0 ? 0 : (candidates[i - 1].index + 1);
    let back = start - 1;
    const maxLookback = i === 0 ? start : 2;
    let steps = 0;
    while (back >= minFloor && steps < maxLookback) {
      const bl = String(sourceLines[back] || '').trim();
      if (!bl || lineHasUrl(bl)) break;
      if (/\b(?:FILMOGRAPHY|CATALOG(?:_|\s+)PACK)\b/i.test(stripEmojis(bl))) break;
      if (i === 0 || isMetadataLine(bl) || isTechOrHeaderOnly(bl) || /^\s*(?:⭐|🌟|🔰|💿|🔥|🎬)/.test(bl)) {
        start = back;
        back--;
        steps++;
      } else {
        break;
      }
    }
    candSlices.push({ cand: candidates[i], start });
  }

  const groupedSlices = new Map();
  // Recover any leading non-collection entry before candidates[0] that carries a real download URL
  if (candSlices.length && candSlices[0].start > 0) {
    const prefixLines = sourceLines.slice(0, candSlices[0].start);
    const hasRealPrefixUrl = prefixLines.some(l => lineHasUrl(l) && !/t\.me\/|telegram\.me|youtube\.com|youtu\.be/i.test(l) && classifyUrl(l) !== 'Ignore');
    const isBannerPrefix = prefixLines.some(l => /\b(?:FILMOGRAPHY|COLLECTION['’]?S?|BOXSET|ALL\s+MOVIES|DUMP|CATALOG)\b/i.test(stripEmojis(l)));
    const hasTitleText = prefixLines.some(l => !isUrlOnly(l) && !isMetadataLine(l) && !isLinkLabel(l) && cleanTitleForApi(l).length >= 2);
    if (hasRealPrefixUrl && !isBannerPrefix && hasTitleText) {
      const prefixTitle = cleanTitleForApi(prefixLines.find(l => !isUrlOnly(l) && !isMetadataLine(l) && !isLinkLabel(l)));
      const prefixType = detectContentType(prefixLines.join(' '));
      groupedSlices.set(`__prefix__:${prefixTitle.toLowerCase()}|${prefixType}`, [prefixLines.join('\n').trim()]);
    }
  }
  for (let i = 0; i < candSlices.length; i++) {
    const start = candSlices[i].start;
    const end = i + 1 < candSlices.length ? candSlices[i + 1].start : sourceLines.length;
    const sliceLines = sourceLines.slice(start, end);
    if (!sliceLines.some(lineHasUrl)) continue;
    const key = candSlices[i].cand.identityKey;
    if (!groupedSlices.has(key)) groupedSlices.set(key, []);
    groupedSlices.get(key).push(sliceLines.join('\n').trim());
  }

  const blocks = [];
  for (const [, parts] of groupedSlices) {
    const joined = parts.filter(Boolean).join('\n');
    if (joined) blocks.push(joined);
  }
  return blocks.length >= 2 ? blocks : [healedNormalized];
}


// Extract meaningful release/video variant flags without inventing anything.
function extractVideoVariants(fn) {
  const s = stripMediaExtension(fn);
  const fpsM = s.match(/\b(60|120|144|240)\s*FPS\b/i);
  const is3D = /\b(?:3D|HSBS|FSBS)\b/i.test(s);
  const isOpenMatte = /\bOPEN[\s._-]*MATTE\b/i.test(s);
  const isIMAX = /\bIMAX\b/i.test(s);
  const isHybrid = /\bHYBRID\b/i.test(s);
  const isRemastered = /\bREMASTERED\b/i.test(s);
  const isExtended = /\bEXTENDED(?:\s+CUT)?\b/i.test(s);
  const isDirectorsCut = /\bDIRECTOR.?S?\s*CUT\b/i.test(s);
  const isUnrated = /\bUNRATED\b/i.test(s);
  const isUncut = /\bUNCUT\b/i.test(s);
  const isRepack = /\b(?:RE[\s._-]?PACK|RE[\s._-]?RIP|RERIP)\b/i.test(s);
  const isProper = /\bPROPER\b/i.test(s);
  const hasESub = /\bE[.\-_]?SUBS?\b/i.test(s);
  const hasMSub = /\bM[.\-_]?SUBS?\b/i.test(s);
  const bitDepth = detectBitDepth(s);
  return {
    bitDepth,
    fps: fpsM ? `${fpsM[1]}FPS` : null,
    is3D,
    isOpenMatte,
    isIMAX,
    isHybrid,
    isRemastered,
    isExtended,
    isDirectorsCut,
    isUnrated,
    isUncut,
    isRepack,
    isProper,
    subtitles: hasMSub ? 'MSub' : hasESub ? 'ESub' : null,
  };
}

module.exports = {
  splitMultiTitleMessage,
  parseMessageBlock,classifyUrl,stripEmojis,cleanTitleForApi,stripTrailingRipperTag,normalizeReleaseFilename,normalizeQuality,
  extractSize,sanitizeExtractedSize,toMB,detectHost,detectLanguage,detectAllLanguages,detectContentType,
  extractSeasonEpisode,detectCodec,detectContainer,detectHDR,detectBitDepth,detectAudioChannels,extractAudio,extractAudioBitrate,detectSource,detectDetailedSource,extractVideoVariants,
  isJunkTitle,isGenericTitleCandidate,isMetadataLine,pickBestTitleFromSources,
  normalizeLanguageList,classifyLanguages,detectReleaseMetadata,extractAspectRatio,extractRuntime,extractCertification,extractMediaMetadata,
  extractTitleFromStreamingUrl, normalizeGdflixUrl, isKnownProviderHost,
  extractYear, extractYearCandidates,
  parseManualInput,
  detectSeasonPack,
};

// ─── MANUAL INPUT PARSER ────────────────────────────────────────────────────
// Parses a single raw filename/paste line into a structured entry.
// Returns { title, year, quality, size, codec, hdr, audio, audioBitrate, language, season, episode, type, ... }
function parseManualInput(line) {
  if (!line || !line.trim()) return null;
  const raw = normalizeReleaseFilename(line.trim());

  const size = extractSize(raw);
  const quality = normalizeQuality(raw) || 'HD';
  const codec = detectCodec(raw) || 'Other';
  const container = detectContainer(raw) || null;
  const hdr = detectHDR(raw) || null;
  const audio = extractAudio(raw) || null;
  const audioBitrate = extractAudioBitrate(raw) || null;
  const source = detectSource(raw) || null;
  const detailedSource = detectDetailedSource(raw) || source;
  const audioChannels = detectAudioChannels(raw) || null;
  const bitDepth = detectBitDepth(raw) || null;
  const variants = extractVideoVariants(raw);

  const { season, episode } = extractSeasonEpisode(raw);
  const seasonPack = detectSeasonPack(raw);
  const langList = detectAllLanguages(raw).filter(l => l && l !== 'Multi');
  const languageInfo = classifyLanguages(langList, raw);
  const language = langList.join(', ') || '';

  const year = extractYear([raw]);

  let type = 'movie';
  if (season != null || seasonPack.isSeasonPack || /\bS\d{1,2}\b|\bSeason\b|\bEpisode\b|\bE\d{2,}\b|\bTV\s*Show\b|\bTelevision\s+Series\b/i.test(raw)) type = 'series';
  if (/\banime\b/i.test(raw)) type = 'anime';

  const title = cleanTitleForApi(raw, year) || raw.replace(/\.(?:mkv|mp4|avi|mov|m2ts|ts)$/i, '').trim();

  return {
    title,
    year,
    quality,
    size,
    codec,
    container,
    hdr,
    audio,
    audioBitrate,
    audioChannels,
    bitDepth,
    source,
    detailedSource,
    language,
    languageType: languageInfo.languageType,
    season,
    episode,
    type,
    isSeasonPack: seasonPack.isSeasonPack,
    seasonStart: seasonPack.seasonStart,
    seasonEnd: seasonPack.seasonEnd,
    isIMAX: variants.isIMAX,
    fps: variants.fps,
    isRepack: variants.isRepack,
    releaseType: variants.isRepack ? 'Repack' : variants.isProper ? 'Proper' : 'Original',
    subtitles: variants.subtitles,
    raw,
  };
}
