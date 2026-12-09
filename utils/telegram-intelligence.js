'use strict';

// Telegram message intelligence for Xloop.
// This module is deliberately pure: no Telegram connection, filesystem, or database writes.

const { classifyUrl, parseMessageBlock, parseManualInput } = require('./parser');

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/giu;
const TRAILING_URL_PUNCTUATION = /[),.!?;:}\]]+$/;

const PROMOTION_PATTERNS = [
  { key: 'join_channel', re: /\bjoin\s+(?:(?:our|the|this|official|backup)\s+){0,2}(?:(?:telegram|whatsapp|youtube|discord)\s+)?(?:channel|group|community)\b/i },
  { key: 'join_now', re: /\bjoin\s+(?:now|here|us)\b/i },
  { key: 'subscribe', re: /\bsubscribe\s+(?:(?:to|for)\s+)?(?:(?:our|the|this|official)\s+){0,2}(?:(?:telegram|youtube|whatsapp|discord)\s+)?(?:channel|group|updates?|notifications?)\b|\bsubscribe\s+(?:now|here)\b/i },
  { key: 'follow', re: /\bfollow\s+(?:(?:us|our|the)\s+)?(?:channel|group|page|account)\b/i },
  { key: 'backup_channel', re: /\bbackup\s+(?:telegram\s+)?(?:channel|group)\b/i },
  { key: 'share_promotion', re: /\bshare\s+(?:this|our|the)\s+(?:channel|group|page|invite)\b/i },
  { key: 'channel_promotion', re: /\b(?:official|new|second|alternative)\s+(?:telegram\s+)?channel\b/i },
  { key: 'platform_channel', re: /\b(?:join|subscribe|follow)\s+(?:(?:our|the|this|official)\s+)?(?:whatsapp|youtube|discord|instagram|facebook|tiktok|twitter)\s+(?:channel|group|community)\b/i },
  { key: 'social_follow', re: /\bfollow\s+(?:(?:us|our|the)\s+)?(?:on\s+)?(?:instagram|facebook|x|twitter|youtube|tiktok)\b/i },
  { key: 'website_promotion', re: /\b(?:visit|check\s+out|open)\s+(?:(?:our|the|official)\s+){0,2}(?:website|site|blog)\b/i },
  { key: 'click_to_join', re: /\b(?:click|tap)\s+(?:here|below)\s+to\s+join\b/i },
  { key: 'telugu_promotion', re: /(?:జాయిన్\s*అవ్వండి|చేరండి|సబ్\s*స్క్రైబ్\s*చేయండి|ఫాలో\s*అవ్వండి|(?:మా|మన)\s*(?:టెలిగ్రామ్\s*)?(?:ఛానల్|గ్రూప్).{0,24}(?:జాయిన్|చేరండి|సబ్\s*స్క్రైబ్|ఫాలో))/i },
  { key: 'telugu_transliteration', re: /\b(?:join|subscribe|follow)\s+(?:cheyandi|cheyyandi|avvandi)\b/i },
];

const DOWNLOAD_HOSTS = new Set([
  'GDFlix', 'HubCloud', 'FilePress', 'TMBCloud', 'DriveNext',
  'DTFlix', 'FileBee', 'StreamTape', 'MixDrop', 'DoodStream', 'BuzzHeavier',
  'PixelDrain', '1Fichier', 'CatBox', 'Direct',
]);

const DOWNLOAD_CTA_RE = /\b(download|downloads|download\s+link|mirror\s+link|direct\s+link|cloud\s+link|drive\s+link|get\s+file|click\s+to\s+download)\b/i;
const MEDIA_TECH_RE = /\b(4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|4k|8k|uhd|web[- .]?dl|webrip|bluray|brrip|hdrip|remux|hevc|x265|x264|av1|mkv|mp4|avi|m2ts|eac3|aac|dts|dolby\s+vision|hdr10\+?)\b/i;
const FILE_NAME_RE = /(?:^|[\s"'`])[^\/\\\n]{2,180}\.(?:mkv|mp4|m4v|webm|avi|mov|m2ts|ts|wmv|zip|rar|7z|pdf|mp3|flac|wav)(?:$|[\s?#])/i;
const TELEGRAM_HOST_RE = /(^|\.)((t\.me)|(telegram\.me)|(telegram\.dog))$/i;

function asString(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value.toString === 'function') {
    const rendered = value.toString();
    if (rendered && rendered !== '[object Object]') return rendered;
  }
  return '';
}

function entityType(entity) {
  if (!entity) return 'unknown';
  return entity.className || (entity.constructor && entity.constructor.name) || 'unknown';
}

function safeUrl(value) {
  let url = asString(value).trim();
  if (!url) return '';
  url = url.replace(TRAILING_URL_PUNCTUATION, '');
  if (/^www\./i.test(url) || (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(url))) url = 'https://' + url;
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:', 'tg:'].includes(parsed.protocol)) return '';
    return url;
  } catch (_) {
    return '';
  }
}

function getButtons(replyMarkup) {
  const rows = replyMarkup && Array.isArray(replyMarkup.rows) ? replyMarkup.rows : [];
  const result = [];
  rows.forEach((row, rowIndex) => {
    const buttons = row && Array.isArray(row.buttons) ? row.buttons : [];
    buttons.forEach((button, buttonIndex) => {
      if (!button) return;
      result.push({
        text: asString(button.text),
        url: safeUrl(button.url),
        type: entityType(button),
        row: rowIndex,
        column: buttonIndex,
        action: button.url ? 'url' : (button.data ? 'callback' : 'other'),
      });
    });
  });
  return result;
}

function getEntities(text, entities) {
  if (!Array.isArray(entities)) return [];
  return entities.map(entity => {
    const offset = Number.isFinite(entity.offset) ? entity.offset : null;
    const length = Number.isFinite(entity.length) ? entity.length : null;
    const displayText = offset != null && length != null
      ? text.slice(offset, offset + length)
      : '';
    const type = entityType(entity);
    const entityUrl = safeUrl(entity.url) || (/MessageEntityUrl|MessageEntityTextUrl/i.test(type) ? safeUrl(displayText) : '');
    return {
      type,
      offset,
      length,
      text: displayText,
      url: entityUrl,
    };
  });
}

function extractLinks(text, entities, buttons, previewUrl) {
  const map = new Map();
  function add(rawValue, source, label, row, column, type) {
    const url = safeUrl(rawValue);
    if (!url) return;
    const key = url;
    if (!map.has(key)) {
      let parsed = null;
      try { parsed = new URL(url); } catch (_) {}
      let hostClass = 'Unknown';
      try { hostClass = classifyUrl(url); } catch (_) {}
      map.set(key, {
        url,
        host: parsed ? parsed.hostname.toLowerCase() : '',
        host_class: hostClass,
        sources: [],
        labels: [],
        button_positions: [],
        entity_types: [],
        is_shortlink: hostClass === 'Shortlink',
        purpose: 'unknown',
      });
    }
    const item = map.get(key);
    if (!item.sources.includes(source)) item.sources.push(source);
    if (label && !item.labels.includes(label)) item.labels.push(label);
    if (row != null && column != null) {
      const pos = { row, column };
      if (!item.button_positions.some(p => p.row === row && p.column === column)) item.button_positions.push(pos);
    }
    if (type && !item.entity_types.includes(type)) item.entity_types.push(type);
  }

  let match;
  URL_RE.lastIndex = 0;
  while ((match = URL_RE.exec(text)) !== null) add(match[0], 'message_text', '', null, null, '');

  (Array.isArray(entities) ? entities : []).forEach(entity => {
    if (!entity) return;
    const type = entityType(entity);
    const displayText = Number.isFinite(entity.offset) && Number.isFinite(entity.length)
      ? text.slice(entity.offset, entity.offset + entity.length)
      : '';
    const entityUrl = safeUrl(entity.url) || (/MessageEntityUrl|MessageEntityTextUrl/i.test(type) ? safeUrl(displayText) : '');
    if (entityUrl) add(entityUrl, 'message_entity', displayText, null, null, type);
  });

  (Array.isArray(buttons) ? buttons : []).forEach(button => {
    if (button && button.url) add(button.url, 'inline_button', button.text, button.row, button.column, button.type);
  });
  if (previewUrl) add(previewUrl, 'webpage_preview', '', null, null, 'MessageMediaWebPage');

  return Array.from(map.values());
}

function getMediaMetadata(media) {
  if (!media) return null;
  const webpage = media.webpage || null;
  const attachedDocument = media.document || null;
  const attachedPhoto = media.photo || null;
  const document = attachedDocument || (webpage && webpage.document) || null;
  const photo = attachedPhoto || (webpage && webpage.photo) || null;
  const attrs = document && Array.isArray(document.attributes) ? document.attributes : [];
  const isWebPagePreview = !attachedDocument && !attachedPhoto && !!webpage;
  const meta = {
    media_type: attachedDocument ? 'document' : (attachedPhoto ? 'photo' : (webpage ? 'webpage' : entityType(media))),
    file_id: document && document.id != null ? asString(document.id) : (photo && photo.id != null ? asString(photo.id) : null),
    mime_type: document ? asString(document.mimeType) || null : null,
    file_size: document && document.size != null ? asString(document.size) : null,
    file_name: null,
    duration: null,
    width: null,
    height: null,
    title: null,
    performer: null,
    is_video: false,
    is_audio: false,
    is_voice: false,
    is_animation: false,
    is_sticker: false,
    is_webpage_preview: isWebPagePreview,
    webpage: webpage ? {
      url: safeUrl(webpage.url),
      display_url: asString(webpage.displayUrl) || null,
      site_name: asString(webpage.siteName) || null,
      title: asString(webpage.title) || null,
      description: asString(webpage.description) || null,
      author: asString(webpage.author) || null,
      type: asString(webpage.type) || null,
      embed_url: safeUrl(webpage.embedUrl),
      duration: webpage.duration != null ? Number(webpage.duration) : null,
    } : null,
    thumbnails: [],
    grouped_media_id: media.groupedId != null ? asString(media.groupedId) : null,
  };

  attrs.forEach(attr => {
    const type = entityType(attr);
    if (/DocumentAttributeFilename/i.test(type)) meta.file_name = asString(attr.fileName) || null;
    if (/DocumentAttributeVideo/i.test(type)) {
      meta.is_video = true;
      if (attr.duration != null) meta.duration = Number(attr.duration);
      if (attr.w != null) meta.width = Number(attr.w);
      if (attr.h != null) meta.height = Number(attr.h);
    }
    if (/DocumentAttributeAudio/i.test(type)) {
      meta.is_audio = true;
      meta.is_voice = !!attr.voice;
      if (attr.duration != null) meta.duration = Number(attr.duration);
      meta.title = asString(attr.title) || null;
      meta.performer = asString(attr.performer) || null;
    }
    if (/DocumentAttributeAnimated/i.test(type)) meta.is_animation = true;
    if (/DocumentAttributeSticker/i.test(type)) meta.is_sticker = true;
    if (/DocumentAttributeImageSize/i.test(type)) {
      if (attr.w != null) meta.width = Number(attr.w);
      if (attr.h != null) meta.height = Number(attr.h);
    }
  });

  if (photo && Array.isArray(photo.sizes)) {
    const sizes = photo.sizes.filter(size => size && Number(size.w) > 0 && Number(size.h) > 0);
    const largest = sizes.slice().sort((a, b) => (Number(b.w) * Number(b.h)) - (Number(a.w) * Number(a.h)))[0];
    if (largest) {
      meta.width = Number(largest.w);
      meta.height = Number(largest.h);
    }
    // Preserve Telegram's original thumbnail-size order; only use a sorted copy for dimensions.
    meta.thumbnails = sizes.map(size => ({
      width: Number(size.w),
      height: Number(size.h),
      size: size.size != null ? asString(size.size) : null,
      type: asString(size.type) || null,
    }));
  }

  if (document && Array.isArray(document.thumbs)) {
    meta.thumbnails = document.thumbs.map(size => ({
      width: size && size.w != null ? Number(size.w) : null,
      height: size && size.h != null ? Number(size.h) : null,
      size: size && size.size != null ? asString(size.size) : null,
      type: asString(size && size.type) || null,
    }));
  }

  if (!isWebPagePreview) {
    if (attachedDocument && meta.is_video) meta.media_type = 'video';
    else if (attachedDocument && meta.is_audio) meta.media_type = meta.is_voice ? 'voice' : 'audio';
    else if (attachedDocument && meta.is_animation) meta.media_type = 'animation';
    else if (attachedDocument && meta.is_sticker) meta.media_type = 'sticker';
    else if (attachedPhoto) meta.media_type = 'photo';
  }
  return meta;
}
function getPeerId(peer) {
  if (!peer) return null;
  const type = entityType(peer);
  if (/PeerChannel/i.test(type)) return { type: 'channel', id: asString(peer.channelId) };
  if (/PeerChat/i.test(type)) return { type: 'chat', id: asString(peer.chatId) };
  if (/PeerUser/i.test(type)) return { type: 'user', id: asString(peer.userId) };
  return { type, id: null };
}

function getForwardInfo(forward) {
  if (!forward) return null;
  return {
    date: forward.date != null ? safeIsoDate(forward.date) : null,
    from_name: asString(forward.fromName) || null,
    from_id: getPeerId(forward.fromId),
    channel_post: forward.channelPost != null ? Number(forward.channelPost) : null,
    post_author: asString(forward.postAuthor) || null,
  };
}

function getReplyInfo(reply) {
  if (!reply) return null;
  return {
    message_id: reply.replyToMsgId != null ? Number(reply.replyToMsgId) : null,
    top_message_id: reply.replyToTopId != null ? Number(reply.replyToTopId) : null,
    peer: getPeerId(reply.replyToPeerId),
  };
}

function detectPromotion(text, buttons, links) {
  const buttonText = (buttons || []).map(button => button.text || '').join('\n');
  const combined = [text || '', buttonText].join('\n');
  const matched = PROMOTION_PATTERNS.filter(pattern => pattern.re.test(combined)).map(pattern => pattern.key);
  const hasTelegramChannelLink = (links || []).some(link => TELEGRAM_HOST_RE.test(link.host || ''));
  const hasPromoButton = (buttons || []).some(button => /^(join|subscribe|follow)(?:\s|$)|join\s+(?:channel|group)|subscribe\s+(?:now|here)/i.test(button.text || ''));
  if (hasPromoButton) matched.push('promotion_button');
  if (hasTelegramChannelLink && matched.length) matched.push('telegram_invite_link');
  return { detected: matched.length > 0, matched_terms: Array.from(new Set(matched)) };
}

function classifyMessage(record) {
  const text = [record.raw_text || '', (record.buttons || []).map(button => button.text || '').join('\n')].join('\n');
  const links = record.links || [];
  const media = record.media;
  const promotion = detectPromotion(record.raw_text || '', record.buttons || [], links);
  const fileMedia = !!(media && ['document', 'video', 'audio', 'voice', 'animation'].includes(media.media_type));
  const knownDownloadHost = links.some(link => DOWNLOAD_HOSTS.has(link.host_class) || link.host_class === 'Direct');
  const shortlinkWithDownloadLabel = links.some(link => link.host_class === 'Shortlink' &&
    (DOWNLOAD_CTA_RE.test((link.labels || []).join(' ')) || MEDIA_TECH_RE.test((link.labels || []).join(' '))));
  const downloadButton = (record.buttons || []).some(button => DOWNLOAD_CTA_RE.test(button.text || '') || MEDIA_TECH_RE.test(button.text || ''));
  const evidenceText = text.replace(URL_RE, ' ');
  const filenameEvidence = FILE_NAME_RE.test(text) || !!(media && media.file_name);
  const technicalEvidence = MEDIA_TECH_RE.test(evidenceText);
  const downloadCta = DOWNLOAD_CTA_RE.test(evidenceText);
  const hasDownloadEvidence = fileMedia || knownDownloadHost || shortlinkWithDownloadLabel || downloadButton || filenameEvidence || technicalEvidence || downloadCta;
  const isDownload = hasDownloadEvidence;
  const isPromotion = promotion.detected;
  const needsReview = !isDownload && !isPromotion && links.length > 0;
  let type = 'other';
  if (isDownload && isPromotion) type = 'mixed';
  else if (isDownload) type = 'download';
  else if (isPromotion) type = 'promotion';
  else if (needsReview) type = 'review';

  links.forEach(link => {
    const promoLabel = link.labels.some(label => /join|subscribe|follow|channel|group|backup/i.test(label));
    const downloadLabel = DOWNLOAD_CTA_RE.test(link.labels.join(' ')) || MEDIA_TECH_RE.test(link.labels.join(' '));
    const knownDownloadLink = DOWNLOAD_HOSTS.has(link.host_class) || link.host_class === 'Direct';
    if (link.host_class === 'Ignore' && (promotion.detected || promoLabel)) link.purpose = 'promotion';
    else if (promoLabel) link.purpose = 'promotion';
    else if (downloadLabel || knownDownloadLink) link.purpose = 'download';
    else if (promotion.detected && TELEGRAM_HOST_RE.test(link.host || '')) link.purpose = 'promotion';
    else if (promotion.detected || needsReview || (isDownload && link.host_class === 'Download')) link.purpose = 'review';
  });

  const hasUnresolvedLinks = links.some(link => link.purpose === 'review' || link.purpose === 'unknown');
  const finalNeedsReview = needsReview || hasUnresolvedLinks;

  return {
    type,
    is_download: isDownload,
    is_promotion: isPromotion,
    is_shortlink: links.some(link => link.is_shortlink),
    needs_review: finalNeedsReview,
    promotion,
    evidence: {
      file_media: fileMedia,
      known_download_host: knownDownloadHost,
      shortlink_with_download_label: shortlinkWithDownloadLabel,
      download_button: downloadButton,
      filename: filenameEvidence,
      technical_metadata: technicalEvidence,
      download_call_to_action: downloadCta,
    },
  };
}

function extractContentMetadata(text, links, media, classification, messageId) {
  if (!classification || !classification.is_download) return null;
  let parsed = null;
  try { parsed = parseMessageBlock(text || '', messageId); } catch (_) {}
  const filename = media && media.file_name ? media.file_name : '';
  let manual = null;
  const fallbackInput = filename || ((MEDIA_TECH_RE.test(text || '') || FILE_NAME_RE.test(text || '')) ? String(text).split('\n')[0] : '');
  if (fallbackInput) {
    try { manual = parseManualInput(fallbackInput); } catch (_) {}
  }

  const downloads = parsed && Array.isArray(parsed.downloads) ? parsed.downloads : [];
  const languages = parsed && Array.isArray(parsed.languages) && parsed.languages.length
    ? parsed.languages
    : (manual && manual.language ? [manual.language] : []);
  const metadata = {
    title: (parsed && parsed.title) || (manual && manual.title) || null,
    raw_title: (parsed && parsed.rawTitle) || (manual && manual.raw) || null,
    year: (parsed && parsed.year) || (manual && manual.year) || null,
    language: (parsed && parsed.language) || (manual && manual.language) || '',
    languages,
    quality: parsed && parsed.quality && parsed.quality !== 'HD'
      ? parsed.quality
      : (manual && manual.quality && manual.quality !== 'HD' ? manual.quality : null),
    content_type: (parsed && parsed.contentType) || (manual && manual.type) || null,
    is_series: parsed ? !!parsed.isSeries : !!(manual && manual.type === 'series'),
    is_season_pack: parsed ? !!parsed.isSeasonPack : !!(manual && manual.isSeasonPack),
    season_start: parsed ? parsed.seasonStart : (manual ? manual.seasonStart : null),
    season_end: parsed ? parsed.seasonEnd : (manual ? manual.seasonEnd : null),
    season: parsed && parsed.season != null ? parsed.season : (manual ? manual.season : null),
    episode: parsed && parsed.episode != null ? parsed.episode : (manual ? manual.episode : null),
    imdb_id: (parsed && parsed.imdbId) || null,
    tmdb_id_hint: (parsed && parsed.tmdbIdHint) || null,
    downloads,
    file: {
      filename: filename || (manual && manual.raw) || null,
      codec: (manual && manual.codec) || null,
      container: (manual && manual.container) || null,
      hdr: (manual && manual.hdr) || null,
      audio: (manual && manual.audio) || (downloads[0] && downloads[0].audio) || null,
      audio_channels: (manual && manual.audioChannels) || (downloads[0] && downloads[0].audioChannels) || null,
      bit_depth: (manual && manual.bitDepth) || (downloads[0] && downloads[0].bitDepth) || null,
      size: (manual && manual.size) || (downloads[0] && downloads[0].size) || null,
    },
  };
  const hasMetadata = metadata.title || metadata.year || metadata.language || metadata.quality ||
    metadata.season != null || metadata.episode != null || metadata.downloads.length ||
    metadata.file.filename;
  return hasMetadata ? metadata : null;
}

function safeIsoDate(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(Number(value) * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function buildTelegramMessageRecord(msg, context) {
  context = context || {};
  const rawText = asString(msg && msg.message) || asString(msg && msg.caption);
  const buttons = getButtons(msg && msg.replyMarkup);
  const entities = getEntities(rawText, msg && msg.entities);
  const links = extractLinks(rawText, msg && msg.entities, buttons, msg && msg.media && msg.media.webpage && msg.media.webpage.url);
  const media = getMediaMetadata(msg && msg.media);
  const uniqueUrls = links.map(link => link.url);
  const legacyText = rawText + (uniqueUrls.length ? '\n' + uniqueUrls.filter(url => !rawText.includes(url)).join('\n') : '');
  const record = {
    id: msg && msg.id != null ? Number(msg.id) : null,
    type: 'message',
    channel_id: context.channelId != null ? Number(context.channelId) : null,
    channel_name: context.channelName || null,
    date: safeIsoDate(msg && msg.date),
    text: legacyText.trim(),
    raw_text: rawText,
    caption: media ? rawText : null,
    entities,
    links,
    buttons,
    media,
    grouped_media_id: msg && msg.groupedId != null ? asString(msg.groupedId) : null,
    forwarded: getForwardInfo(msg && msg.fwdFrom),
    reply_to: getReplyInfo(msg && msg.replyTo),
    sender: getPeerId(msg && msg.fromId),
    views: msg && msg.views != null ? Number(msg.views) : null,
    forwards: msg && msg.forwards != null ? Number(msg.forwards) : null,
    post_author: asString(msg && msg.postAuthor) || null,
    edited_at: msg && msg.editDate != null ? safeIsoDate(msg.editDate) : null,
    account: String(context.account || '1'),
  };
  record.classification = classifyMessage(record);
  record.content_metadata = extractContentMetadata(legacyText, links, media, record.classification, record.id);
  return record;
}

const RELATED_METADATA_FIELDS = [
  'title', 'raw_title', 'year', 'language', 'languages', 'content_type',
  'is_series', 'is_season_pack', 'season_start', 'season_end', 'season', 'episode', 'imdb_id', 'tmdb_id_hint',
];

function hasMetadataValue(value) {
  return value != null && value !== '' && !(Array.isArray(value) && value.length === 0);
}

function mergeRelatedMetadata(target, source, relation) {
  if (!source || !source.content_metadata) return false;
  if (!target.content_metadata) {
    target.content_metadata = {
      title: null,
      raw_title: null,
      year: null,
      language: '',
      languages: [],
      quality: null,
      content_type: null,
      is_series: null,
      season: null,
      episode: null,
      imdb_id: null,
      tmdb_id_hint: null,
      downloads: [],
      file: {
        filename: target.media && target.media.file_name ? target.media.file_name : null,
        codec: null,
        container: null,
        hdr: null,
        audio: null,
        size: null,
      },
    };
  }
  const destination = target.content_metadata;
  const sourceMetadata = source.content_metadata;
  let changed = false;

  RELATED_METADATA_FIELDS.forEach(key => {
    if (!hasMetadataValue(destination[key]) && hasMetadataValue(sourceMetadata[key])) {
      destination[key] = Array.isArray(sourceMetadata[key])
        ? sourceMetadata[key].slice()
        : sourceMetadata[key];
      changed = true;
    }
  });

  if (changed) {
    if (!Array.isArray(destination.related_sources)) destination.related_sources = [];
    const reference = {
      channel_id: source.channel_id,
      message_id: source.id,
      relation,
    };
    if (!destination.related_sources.some(item =>
      String(item.channel_id) === String(reference.channel_id) &&
      String(item.message_id) === String(reference.message_id) &&
      item.relation === relation
    )) destination.related_sources.push(reference);
  }
  return changed;
}

// Only explicit Telegram relationships are used. Titles/language/season data can
// flow through reply and album links; file-specific fields and download URLs never do.
function deriveRelatedTextMetadata(message) {
  if (!message) return null;
  const current = message.content_metadata || {};
  if (hasMetadataValue(current.title)) return current;

  const rawText = asString(message.raw_text) || asString(message.text);
  if (!rawText || (message.classification && message.classification.is_promotion && !message.classification.is_download)) return null;
  const hintRe = /\b(?:19\d{2}|20\d{2}|S\d{1,2}E\d{1,3}|Season\s*\d+|Episode\s*\d+|4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|4K|UHD|WEB[- .]?DL|WEBRip|BluRay|REMUX)\b/i;
  if (!hintRe.test(rawText)) return null;

  const lines = rawText.split(/\r?\n/).map(line => line.trim()).filter(line =>
    line && !/^https?:\/\//i.test(line) && hintRe.test(line)
  );
  for (const line of lines) {
    let parsed = null;
    try { parsed = parseManualInput(line); } catch (_) {}
    if (!parsed || !parsed.title || parsed.title.length < 2) continue;

    const metadata = {
      title: hasMetadataValue(current.title) ? current.title : parsed.title,
      raw_title: hasMetadataValue(current.raw_title) ? current.raw_title : parsed.raw,
      year: hasMetadataValue(current.year) ? current.year : parsed.year,
      language: hasMetadataValue(current.language) ? current.language : (parsed.language || ''),
      languages: hasMetadataValue(current.languages) ? current.languages.slice() : (parsed.language ? parsed.language.split(',').map(value => value.trim()).filter(Boolean) : []),
      quality: hasMetadataValue(current.quality) ? current.quality : (parsed.quality && parsed.quality !== 'HD' ? parsed.quality : null),
      content_type: hasMetadataValue(current.content_type) ? current.content_type : parsed.type,
      is_series: hasMetadataValue(current.is_series) ? current.is_series : (parsed.type === 'series' ? true : parsed.type === 'movie' ? false : null),
      season: hasMetadataValue(current.season) ? current.season : parsed.season,
      episode: hasMetadataValue(current.episode) ? current.episode : parsed.episode,
      imdb_id: current.imdb_id || null,
      tmdb_id_hint: current.tmdb_id_hint || null,
      downloads: Array.isArray(current.downloads) ? current.downloads : [],
      file: current.file || {
        filename: message.media && message.media.file_name ? message.media.file_name : null,
        codec: parsed.codec || null,
        container: parsed.container || null,
        hdr: parsed.hdr || null,
        audio: parsed.audio || null,
        audio_channels: null,
        bit_depth: null,
        size: parsed.size || null,
      },
      derived_from_text: true,
    };
    message.content_metadata = { ...current, ...metadata };
    return message.content_metadata;
  }
  return current;
}

function enrichRelatedMessageMetadata(messages) {
  if (!Array.isArray(messages) || !messages.length) return 0;
  const byChannelAndId = new Map();
  const albums = new Map();

  messages.forEach(message => {
    if (!message) return;
    byChannelAndId.set(String(message.channel_id) + ':' + String(message.id), message);
    if (message.grouped_media_id) {
      const key = String(message.channel_id) + ':' + String(message.grouped_media_id);
      if (!albums.has(key)) albums.set(key, []);
      albums.get(key).push(message);
    }
  });

  let enriched = 0;
  messages.forEach(message => {
    if (!message || !message.reply_to || message.reply_to.message_id == null) return;
    const replyPeer = message.reply_to.peer;
    const targetChannelId = replyPeer && replyPeer.type === 'channel' && replyPeer.id != null
      ? replyPeer.id
      : message.channel_id;
    const parent = byChannelAndId.get(String(targetChannelId) + ':' + String(message.reply_to.message_id)) ||
      byChannelAndId.get(String(message.channel_id) + ':' + String(message.reply_to.message_id));
    if (parent) deriveRelatedTextMetadata(parent);
    if (mergeRelatedMetadata(message, parent, 'reply')) enriched++;
  });

  albums.forEach(group => {
    if (group.length < 2) return;
    const sources = group.filter(message => hasMetadataValue(deriveRelatedTextMetadata(message) && deriveRelatedTextMetadata(message).title));
    if (!sources.length) return;
    // Use the first captioned/title-bearing item as the album metadata source.
    const source = sources[0];
    group.forEach(message => {
      if (message === source) return;
      if (mergeRelatedMetadata(message, source, 'album')) enriched++;
    });
  });
  return enriched;
}

function createExportArtifacts(messages, options) {
  options = options || {};
  const account = String(options.account || '1');
  const modeLabel = options.modeLabel || 'full';
  const exportedAt = options.exportedAt || new Date().toISOString();
  const scanStats = options.scanStats || {};
  const sourceMessages = Array.isArray(messages) ? messages : [];
  const promotions = sourceMessages.filter(message => message.classification && message.classification.is_promotion);
  const shortlinks = [];
  const review = [];
  let downloads = 0;
  let mixed = 0;
  let other = 0;
  let mediaCount = 0;
  const seenShortlinks = new Set();

  sourceMessages.forEach(message => {
    const classification = message.classification || {};
    if (classification.is_download) downloads++;
    if (classification.is_download && classification.is_promotion) mixed++;
    if (!classification.is_download && !classification.is_promotion && !classification.needs_review) other++;
    if (message.media) mediaCount++;
    if (classification.needs_review || (message.links || []).some(link => link.purpose === 'review' || link.purpose === 'unknown')) review.push(message);
    (message.links || []).forEach(link => {
      if (!link.is_shortlink) return;
      const key = String(message.channel_id) + ':' + String(message.id) + ':' + link.url;
      if (seenShortlinks.has(key)) return;
      seenShortlinks.add(key);
      shortlinks.push({
        channel_id: message.channel_id,
        channel_name: message.channel_name,
        message_id: message.id,
        date: message.date,
        account: message.account || account,
        url: link.url,
        host: link.host,
        host_class: link.host_class,
        sources: link.sources,
        labels: link.labels,
        purpose: link.purpose,
      });
    });
  });

  const main = {
    exported_at: exportedAt,
    scrape_mode: modeLabel,
    account,
    total_messages_collected: sourceMessages.length,
    messages: sourceMessages,
  };
  const shortlinkExport = {
    exported_at: exportedAt,
    account,
    total_shortlinks: shortlinks.length,
    note: 'Original shortlinks only. No redirect resolution or bypass is performed.',
    links: shortlinks,
  };
  // Review is an index into the canonical main export, not a second copy of
  // every full Telegram message. Keep the original message in main.messages
  // and retain only the fields needed to triage unresolved links.
  const reviewMessages = review.map(message => {
    const classification = message.classification || {};
    const reviewLinks = (message.links || [])
      .filter(link => link && ['review', 'unknown'].includes(link.purpose))
      .map(link => ({
        url: link.url,
        host: link.host,
        host_class: link.host_class,
        sources: link.sources,
        labels: link.labels,
        button_positions: link.button_positions,
        entity_types: link.entity_types,
        is_shortlink: !!link.is_shortlink,
        purpose: link.purpose,
      }));
    const reviewReasons = [];
    if (classification.needs_review) reviewReasons.push('classification_needs_review');
    if (reviewLinks.length) reviewReasons.push('unresolved_or_unknown_link');
    if (reviewLinks.some(link => link.is_shortlink)) reviewReasons.push('shortlink_requires_review');

    return {
      id: message.id,
      channel_id: message.channel_id,
      channel_name: message.channel_name,
      date: message.date,
      account: message.account || account,
      text: message.text || '',
      review_reasons: reviewReasons,
      classification,
      links: reviewLinks,
    };
  });
  const reviewExport = {
    exported_at: exportedAt,
    account,
    schema_version: 2,
    total_review_messages: reviewMessages.length,
    note: 'Compact review index. Use account + channel_id + message id to find the complete original message in telegram_export.json.',
    messages: reviewMessages,
  };
  const report = {
    exported_at: exportedAt,
    account,
    scrape_mode: modeLabel,
    scanned_messages: Number(scanStats.scanned || sourceMessages.length),
    captured_messages: sourceMessages.length,
    skipped_messages: Number(scanStats.skipped || 0),
    skipped_reasons: Array.isArray(scanStats.skippedReasons) ? scanStats.skippedReasons : [],
    downloads,
    promotions: promotions.length,
    mixed_download_and_promotion: mixed,
    review: review.length,
    other,
    media_attachments: mediaCount,
    related_metadata_enrichments: Number(scanStats.relatedMetadataEnrichments || 0),
    extracted_links: sourceMessages.reduce((sum, message) => sum + ((message.links || []).length), 0),
    shortlinks: shortlinks.length,
    channel_errors: Array.isArray(scanStats.channelErrors) ? scanStats.channelErrors : [],
    classification_note: 'Every Telegram message with a usable message ID is retained; classification never filters it out.',
  };

  return { main, shortlinks: shortlinkExport, review: reviewExport, report };
}

module.exports = {
  buildTelegramMessageRecord,
  getButtons,
  getEntities,
  extractLinks,
  getMediaMetadata,
  detectPromotion,
  classifyMessage,
  extractContentMetadata,
  enrichRelatedMessageMetadata,
  createExportArtifacts,
};
