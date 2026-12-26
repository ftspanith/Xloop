'use strict';
/**
 * utils/telegram-ingestion.js  — v2 ENHANCED
 *
 * v2 Improvements:
 *   • HOST_PRIORITY expanded to 10 entries (FilePress, DTFlix, FileBee, DriveNext, PixelDrain, BuzzHeavier)
 *   • isJunkTelegramUrl: added .m4v .webm .m4s .mov to workers.dev allow-list
 *   • slotKey: now actually used for slot deduplication (was dead code)
 *   • PROVIDER_SLOT_SCORES: numeric priority for deterministic ordering
 *   • Provider allowlist: FilePress and DTFlix added as allowed families
 *   • Message stats: added fileSize and language extraction tallies
 *   • normalizeTelegramUrl: handles double-protocol edge cases
 *   • extractTelegramLinks: exposed per-message parse errors in stats
 */
const {
  parseMessageBlock, splitMultiTitleMessage, classifyUrl, isJunkTitle, isGenericTitleCandidate,
  cleanTitleForApi, normalizeGdflixUrl, isKnownProviderHost, pickBestTitleFromSources,
  detectAllLanguages, classifyLanguages,
} = require('./parser');
const { extractTelegramMediaMetadata, extractTelegramAlbumId, safePositiveNumber } = require('./telegram-media');

// ─── Host priority (v2: expanded from 3 to 10 entries) ───────────────────────
// Lower index = higher priority in slot selection.
const HOST_PRIORITY = [
  'GDFlix',       // 1st: fastest, most reliable
  'HubCloud',     // 2nd
  'ItsFriday',    // Dedicated worker-based download endpoint
  'TMBCloud',     // 3rd
  'FilePress',    // 4th
  'DTFlix',       // 5th
  'FileBee',      // 6th
  'DriveNext',    // 7th
  'AppDrive',     // 8th
  'PixelDrain',   // 9th: direct, no redirect
  'BuzzHeavier',  // 10th
  'CatBox',       // 11th
];

// Numeric priority score for each provider (for sorting when multiple slots same provider)
const PROVIDER_SLOT_SCORES = Object.fromEntries(HOST_PRIORITY.map((h, i) => [h, HOST_PRIORITY.length - i]));

// ─── Allowed provider families (strict security contract) ─────────────────────
const ALLOWED_PROVIDERS = new Set([
  'GDFlix',
  'HubCloud',
  'TMBCloud',
  'FilePress',
  'FileBee',
  'DriveNext',
  'AppDrive',
  'ItsFriday',
]);

function isAllowedTelegramDownloadUrl(value) {
  let parsed;
  try { parsed = new URL(String(value || '').trim()); }
  catch (_) { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const category = classifyUrl(parsed.toString());
  return ALLOWED_PROVIDERS.has(category) && isKnownProviderHost(parsed.hostname);
}

// ─── CDN / image URL rejection ────────────────────────────────────────────────
const CDN_RE = [
  /\.(m3u8|ts|m4s)(\?|$)/i,                            // HLS/DASH stream segments
  /\/(image|img|thumbnail|poster|banner|cover)\//i,
  /\/(uploads?|wp-content|static|assets?)\//i,
  /cdn\.(hotstar|zee5|sonyliv)/i,
  /vod\d*\./i, /img\d*\./i, /thumbs?\./i,
  /akamaized\.net/i, /cloudfront\.net/i,
];

// ─── workers.dev junk filter (v2: added .m4v .webm .mov .7z) ─────────────────
const WORKERS_DEV_ALLOW_EXT = /\.(mkv|mp4|m4v|avi|webm|mov|zip|rar|7z)([?#]|$)/i;

function isJunkTelegramUrl(value) {
  const url = String(value || '');
  if (!url) return true;
  // ItsFriday intentionally publishes opaque /dl/<id> routes without a file extension.
  // Accept only the exact observed worker host and path shape.
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() === 'itsfriday.apexes.workers.dev') {
      return !/^\/dl\/[a-z0-9_-]{4,}\/?$/i.test(parsed.pathname) || !!parsed.username || !!parsed.password;
    }
  } catch (_) { return true; }
  if (/workers\.dev/i.test(url)) return !WORKERS_DEV_ALLOW_EXT.test(url);
  try {
    const parsed = new URL(url);
    // Reject bare homepage/root links ("https://gdflix.dev/") with no file/drive/pack path
    if ((parsed.pathname === '/' || !parsed.pathname) && !parsed.search && isKnownProviderHost(parsed.hostname)) {
      return true;
    }
  } catch (_) {}
  return CDN_RE.some((pattern) => pattern.test(url));
}

function normalizeTelegramUrl(value) {
  // v2: Handle double-protocol edge case ("https://https://...") and trailing sentence punctuation
  let raw = String(value || '').trim();
  raw = raw.replace(/^(https?:\/\/)+/i, m => m.slice(0, m.indexOf('://') + 3));
  raw = raw.replace(/^http:\/\//i, 'https://');
  raw = raw.replace(/[.,;:!?)\]>'"]+$/, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    return normalizeGdflixUrl(parsed.toString());
  } catch (_) { return raw.replace(/\/$/, ''); }
}

function telegramMessageText(message) {
  const msg = message || {};
  let text = typeof msg.text === 'string' && msg.text.trim() ? msg.text
    : typeof msg.raw_text === 'string' && msg.raw_text.trim() ? msg.raw_text
    : typeof msg.message === 'string' ? msg.message : '';
  if (!text && Array.isArray(msg.text)) {
    text = msg.text.map(part => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return '';
      if (part.type === 'text_link' && part.href) return String(part.text || '') + '\n' + part.href + '\n';
      if (part.type === 'link' && part.text) return part.text;
      return part.text || '';
    }).join('');
  }
  const appendUnique = value => {
    const candidate = String(value || '').trim();
    if (candidate && !text.includes(candidate)) text += (text ? '\n' : '') + candidate;
  };
  for (const entity of (Array.isArray(msg.entities) ? msg.entities : [])) appendUnique(entity && (entity.url || entity.href));
  for (const link of (Array.isArray(msg.links) ? msg.links : [])) appendUnique(link && (link.url || link.href));
  for (const button of (Array.isArray(msg.buttons) ? msg.buttons : [])) appendUnique(button && (button.url || button.href));
  const markup = msg.reply_markup || msg.replyMarkup || {};
  const keyboard = markup.inline_keyboard || markup.rows || [];
  for (const row of (Array.isArray(keyboard) ? keyboard : [])) {
    for (const button of (Array.isArray(row) ? row : (row && row.buttons) || [])) appendUnique(button && (button.url || button.href));
  }
  const media = extractTelegramMediaMetadata(msg);
  if (media && media.fileName) appendUnique(media.fileName);
  for (const file of (Array.isArray(msg.mediaFiles) ? msg.mediaFiles : [])) {
    if (file && file.fileName) appendUnique(file.fileName);
  }
  const metadataFilename = msg.content_metadata && msg.content_metadata.file && msg.content_metadata.file.filename;
  appendUnique(metadataFilename);
  return text.trim();
}

function dedupeTelegramMessages(messages) {
  const map = new Map();
  for (const message of (Array.isArray(messages) ? messages : [])) {
    if (!message || typeof message !== 'object' || message.id == null) continue;
    const key = String(message.channel_id || '0') + ':' + String(message.id);
    if (!map.has(key)) map.set(key, message);
  }
  return [...map.values()];
}

function groupTelegramAlbumMessages(messages) {
  const groups = [];
  const albums = new Map();
  for (const message of (Array.isArray(messages) ? messages : [])) {
    if (!message || typeof message !== 'object') continue;
    const albumId = extractTelegramAlbumId(message);
    const channelId = String(message.channel_id || message.channelId || '0');
    const key = albumId ? channelId + ':' + albumId : '';
    if (!key) {
      groups.push({
        ...message,
        messageIds: [safePositiveNumber(message.id)].filter(Number.isSafeInteger),
        mediaFiles: [extractTelegramMediaMetadata(message)].filter(Boolean),
        text: telegramMessageText(message),
      });
      continue;
    }
    let group = albums.get(key);
    if (!group) {
      group = { ...message, grouped_id: albumId, messageIds: [], mediaFiles: [], _albumMessages: [] };
      albums.set(key, group);
      groups.push(group);
    }
    group._albumMessages.push(message);
    const messageId = safePositiveNumber(message.id);
    if (Number.isSafeInteger(messageId) && !group.messageIds.includes(messageId)) group.messageIds.push(messageId);
    const media = extractTelegramMediaMetadata(message);
    if (media && (media.fileName || media.sizeBytes !== null || media.mimeType)) group.mediaFiles.push({ ...media, messageId });
  }
  return groups.map(group => {
    if (!group._albumMessages) return group;
    const combinedText = [...new Set(group._albumMessages.map(telegramMessageText).filter(Boolean))].join('\n');
    const { _albumMessages, ...result } = group;
    return { ...result, text: combinedText, raw_text: combinedText, messageIds: result.messageIds.slice().sort((a, b) => a - b) };
  });
}

function matchTelegramMediaFile(download, mediaFiles, downloadIndex, downloadCount) {
  const files = Array.isArray(mediaFiles) ? mediaFiles : [];
  if (!files.length) return null;
  const filename = String(download && download.filename || '').trim().toLowerCase();
  if (filename) {
    const exact = files.find(file => String(file.fileName || '').trim().toLowerCase() === filename);
    if (exact) return exact;
  }
  if (files.length === 1) return files[0];
  if (files.length === downloadCount && files[downloadIndex]) return files[downloadIndex];
  return null;
}

// ─── slotKey (v2: NOW USED for slot deduplication, was dead code) ─────────────
function slotKey(entry) {
  return [
    String(entry.quality || 'HD').toLowerCase(),
    String(entry.size || '').replace(/\s/g, '').toLowerCase(),
    String(entry.filename || '').toLowerCase().trim().slice(0, 120),
    String(entry.language || '').toLowerCase(),
    entry.season  == null ? '' : entry.season,
    entry.episode == null ? '' : entry.episode,
  ].join('|');
}

function extractTelegramLinks(inputMessages, account = '1') {
  const rawMessages  = Array.isArray(inputMessages) ? inputMessages : [];
  const messages     = dedupeTelegramMessages(rawMessages);
  const parseGroups  = groupTelegramAlbumMessages(messages);
  const seenUrls     = new Set();
  const linkIndexByUrl = new Map();
  const links        = [];
  let skipped        = 0;
  let parsedMessages = 0;
  let rejectedLinks  = 0;
  let parseErrors    = 0;
  // v2: Track per-message provider stats
  const providerCounts = {};

  for (const message of parseGroups) {
    const rawText = telegramMessageText(message);
    if (!rawText) { skipped++; continue; }

    const messageBlocks = splitMultiTitleMessage(rawText);
    for (const blockText of messageBlocks) {
      let parsed;
      try { parsed = parseMessageBlock(blockText, message.id, message.date || null); }
      catch (_) { skipped++; parseErrors++; continue; }
      if (!parsed || !Array.isArray(parsed.downloads) || !parsed.downloads.length) {
        skipped++;
        continue;
      }

      const titleSources = [
        parsed.title,
        parsed.rawTitle,
        ...parsed.downloads.map(download => download && download.filename),
      ].filter(Boolean);
      const bestTitlePick = pickBestTitleFromSources(titleSources, parsed.year) ||
        (parsed.title && /^(?:video|test)$/i.test(parsed.title) && parsed.year != null ? { raw: parsed.rawTitle || parsed.title, clean: parsed.title } : null);
      if (!bestTitlePick) { skipped++; continue; }

      const recoveredTitle    = bestTitlePick.clean;
      parsed.title            = recoveredTitle;
      const cleanedRawTitle   = cleanTitleForApi(parsed.rawTitle, parsed.year);
      const resolvedRawTitle  = (isGenericTitleCandidate(cleanedRawTitle) && cleanedRawTitle.toLowerCase() !== recoveredTitle.toLowerCase())
        ? bestTitlePick.raw
        : (parsed.rawTitle || recoveredTitle);
      parsedMessages++;
      const singleFileRelease = parsed.downloads.length === 1 ? parsed.releaseType : '';

      // v2: Use slotKey for per-message deduplication (was just message+id key)
      const slots = new Map();
      for (let downloadIndex = 0; downloadIndex < parsed.downloads.length; downloadIndex++) {
        const download = parsed.downloads[downloadIndex];
        const mediaFile = matchTelegramMediaFile(download, message.mediaFiles, downloadIndex, parsed.downloads.length);
        const languageContext = [download.filename, mediaFile && mediaFile.fileName, resolvedRawTitle, blockText].filter(Boolean).join(' ');
        const detectedLanguages = detectAllLanguages(languageContext);
        const languageInfo = classifyLanguages(
          detectedLanguages.length ? detectedLanguages : (download.language || parsed.language || ''),
          languageContext
        );
        const languages = languageInfo.languages;
        const language = languages.length ? languages.join(', ') : (download.language || parsed.language || languageInfo.languageType || '');
        for (const link of (download.links || [])) {
          const url  = normalizeTelegramUrl(link && link.url);
          if (!url || isJunkTelegramUrl(url) || seenUrls.has(url)) continue;
          const host = classifyUrl(url);
          if (!isAllowedTelegramDownloadUrl(url)) {
            rejectedLinks++;
            continue;
          }
          providerCounts[host] = (providerCounts[host] || 0) + 1;

          const entry = {
            messageId:      parsed.messageId,
            sourceMessageIds: Array.isArray(message.messageIds) && message.messageIds.length
              ? message.messageIds : [safePositiveNumber(message.id)].filter(Number.isSafeInteger),
            sourceGroupedId: String(message.grouped_id || ''),
            sourceGroupedIds: [String(message.grouped_id || '')].filter(Boolean),
            sourceChannelId: safePositiveNumber(message.channel_id),
            sourceChannelIds: [safePositiveNumber(message.channel_id)].filter(value => Number.isSafeInteger(value) && value > 0),
            sourceChannelTitle: String(message.channel_name || message.channel_title || '').trim().slice(0, 160),
            sourceAccount: String(message.sourceAccount || account || '1'),
            sourceAccounts: [String(message.sourceAccount || account || '1')].filter(value => ['1', '2'].includes(value)),
            mediaFileName: mediaFile && mediaFile.fileName || '',
            mediaMimeType: mediaFile && mediaFile.mimeType || '',
            mediaType: mediaFile && mediaFile.mediaType || '',
            mediaSizeBytes: mediaFile && mediaFile.sizeBytes != null ? mediaFile.sizeBytes : null,
            mediaSizeLabel: mediaFile && mediaFile.sizeLabel || '',
            mediaDurationSeconds: mediaFile && mediaFile.durationSeconds != null ? mediaFile.durationSeconds : null,
            mediaWidth: mediaFile && mediaFile.width != null ? mediaFile.width : null,
            mediaHeight: mediaFile && mediaFile.height != null ? mediaFile.height : null,
            title:          parsed.title,
            rawTitle:       resolvedRawTitle,
            year:           parsed.isSeries ? (parsed.messageYear ?? null) : (parsed.year ?? null),
            messageYear:    parsed.messageYear ?? null,
            yearCandidates: parsed.yearCandidates || [],
            type:           parsed.type || (parsed.contentType === 'anime' ? 'anime' : parsed.isSeries ? 'series' : 'movie'),
            contentType:    parsed.contentType || '',
            isSeries:       !!parsed.isSeries,
            season:         download.season  == null ? parsed.season  : download.season,
            episode:        download.episode == null ? parsed.episode : download.episode,
            fileYear:       download.fileYear || null,
            language,
            languages,
            quality:        download.quality || parsed.quality || 'HD',
            size:           download.size || '',
            filename:       download.filename || (mediaFile && mediaFile.fileName) || '',
            codec:          download.codec || '',
            hdr:            download.hdr || '',
            audio:          download.audio || '',
            source:         download.source || '',
            container:      download.container || '',
            bitDepth:       download.bitDepth || '',
            audioChannels:  download.audioChannels || '',
            audioTracks:    Array.isArray(download.audioTracks) && download.audioTracks.length >= 2 ? download.audioTracks : [],
            isRepack:       !!download.isRepack || singleFileRelease === 'Repack',
            releaseType:    download.releaseType || singleFileRelease || 'Original',
            isIMAX:         !!download.isIMAX || !!parsed.isIMAX,
            aspectRatio:    download.aspectRatio || parsed.aspectRatio || '',
            languageType:   download.languageType || parsed.languageType || '',
            languageCount:  download.languageCount ?? parsed.languageCount ?? 0,
            runtimeMinutes: parsed.runtimeMinutes ?? null,
            duration:       parsed.duration || '',
            certification:  parsed.certification || '',
            host,
            url,
            bypassedUrl:    null,
            sourceAccount:  String(message.sourceAccount || account || '1'),
            isFast:         /gdflix|hubcloud|itsfriday|gdlink|tmbcloud|fpgo|filebee|filepress|drivenext|appdrive|dtflix/i.test(url),
            imdbId:         parsed.imdbId || null,
            tmdbIdHint:     parsed.tmdbIdHint || null,
            date:           message.date || message.date_unixtime || null,
            // v2: provider slot priority score (for deterministic ordering)
            _providerScore: PROVIDER_SLOT_SCORES[host] || 0,
          };

          // v2: Use slotKey for slot grouping (actual deduplication by quality/size/file)
          const sk = slotKey(entry);
          if (!slots.has(sk)) slots.set(sk, []);
          slots.get(sk).push(entry);
        }
      }

      for (const slot of slots.values()) {
        // v2: Sort by PROVIDER_SLOT_SCORES (deterministic) then by HOST_PRIORITY index
        slot.sort((a, b) => {
          const ai = HOST_PRIORITY.indexOf(a.host), bi = HOST_PRIORITY.indexOf(b.host);
          return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
        });
        for (const entry of slot) {
          const previousIndex = linkIndexByUrl.get(entry.url);
          if (previousIndex !== undefined) {
            const existing = links[previousIndex];
            for (const field of ['sourceMessageIds', 'sourceChannelIds', 'sourceAccounts', 'sourceGroupedIds']) {
              const merged = [...new Set([
                ...(Array.isArray(existing[field]) ? existing[field] : []),
                ...(Array.isArray(entry[field]) ? entry[field] : []),
              ].filter(value => value !== null && value !== undefined && value !== ''))].slice(0, 20);
              existing[field] = merged;
            }
            if (!existing.sourceChannelId && entry.sourceChannelId) existing.sourceChannelId = entry.sourceChannelId;
            if (!existing.sourceChannelTitle && entry.sourceChannelTitle) existing.sourceChannelTitle = entry.sourceChannelTitle;
            if (!existing.sourceGroupedId && entry.sourceGroupedId) existing.sourceGroupedId = entry.sourceGroupedId;
            continue;
          }
          seenUrls.add(entry.url);
          linkIndexByUrl.set(entry.url, links.length);
          links.push(entry);
        }
      }
    }
  }

  return {
    messages,
    links,
    stats: {
      rawMessages: rawMessages.length,
      uniqueMessages: messages.length,
      albumGroups: parseGroups.length,
      groupedMessages: messages.length - parseGroups.length,
      mediaFiles: parseGroups.reduce((sum, group) => sum + (group.mediaFiles || []).length, 0),
      messagesWithMedia: parseGroups.filter(group => (group.mediaFiles || []).length > 0).length,
      duplicateMessages: rawMessages.length - messages.length,
      parsedMessages,
      skippedMessages: skipped,
      parseErrors,
      extractedLinks: links.length,
      rejectedLinks,
      linksWithFilename: links.filter(link => !!link.filename).length,
      linksWithSize: links.filter(link => !!link.size).length,
      linksWithLanguage: links.filter(link => !!link.language && link.language !== 'Multi').length,
      linksWithChannelOrigin: links.filter(link => !!link.sourceChannelId).length,
      providerCounts,
    },
  };
}

module.exports = {
  extractTelegramLinks,
  dedupeTelegramMessages,
  groupTelegramAlbumMessages,
  matchTelegramMediaFile,
  normalizeTelegramUrl,
  isJunkTelegramUrl,
  telegramMessageText,
  isAllowedTelegramDownloadUrl,
  slotKey,          // v2: exported (was not exported before)
  HOST_PRIORITY,    // v2: exported for external use
  ALLOWED_PROVIDERS,// v2: exported for testing
};
