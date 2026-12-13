'use strict';

function appendUniqueLine(text, value) {
  const candidate = String(value || '').trim();
  if (!candidate || text.includes(candidate)) return text;
  return text ? text + '\n' + candidate : candidate;
}

function collectTelegramImportText(message) {
  const msg = message || {};
  let text = typeof msg.text === 'string' && msg.text.trim() ? msg.text
    : typeof msg.raw_text === 'string' && msg.raw_text.trim() ? msg.raw_text
    : Array.isArray(msg.text) && msg.text.length ? msg.text.map(part => {
      if (typeof part === 'string') return part;
      if (part && part.type === 'text_link' && part.href) return String(part.text || '') + '\n' + part.href;
      return part && part.text ? String(part.text) : '';
    }).join('') : '';

  if (!text && typeof msg.raw_text === 'string') text = msg.raw_text;
  if (!text && Array.isArray(msg.entities)) text = String(msg.text || '');
  if (!text && Array.isArray(msg.text)) text = msg.text.map(part => part && part.text ? String(part.text) : '').join('');

  for (const entity of (Array.isArray(msg.entities) ? msg.entities : [])) {
    const url = entity && (entity.url || entity.href || (entity.type === 'text_link' ? entity.url : ''));
    if (url) text = appendUniqueLine(text, url);
  }
  const mediaFilename = msg.media && msg.media.file_name;
  const metadataFilename = msg.content_metadata && msg.content_metadata.file && msg.content_metadata.file.filename;
  text = appendUniqueLine(text, mediaFilename || metadataFilename || '');

  for (const link of (Array.isArray(msg.links) ? msg.links : [])) {
    if (link && link.url) text = appendUniqueLine(text, link.url);
  }
  for (const button of (Array.isArray(msg.buttons) ? msg.buttons : [])) {
    if (button && button.url) text = appendUniqueLine(text, button.url);
  }
  const rows = msg.reply_markup && (msg.reply_markup.inline_keyboard || msg.reply_markup.rows);
  for (const row of (Array.isArray(rows) ? rows : [])) {
    for (const button of (row || [])) if (button && button.url) text = appendUniqueLine(text, button.url);
  }
  const canonicalDownloads = msg.content_metadata && msg.content_metadata.downloads;
  for (const download of (Array.isArray(canonicalDownloads) ? canonicalDownloads : [])) {
    for (const link of (download && Array.isArray(download.links) ? download.links : [])) {
      const url = typeof link === 'string' ? link : link && link.url;
      if (url) text = appendUniqueLine(text, url);
    }
  }
  return text.trim();
}

function normalizeCanonicalDownloads(downloads) {
  if (!Array.isArray(downloads)) return [];
  return downloads.map(download => {
    if (!download || typeof download !== 'object') return null;
    const links = (Array.isArray(download.links) ? download.links : [])
      .map(link => typeof link === 'string' ? { url: link } : link)
      .filter(link => link && typeof link.url === 'string' && link.url.trim());
    if (!links.length && typeof download.url === 'string' && download.url.trim()) links.push({ url: download.url });
    return links.length ? { ...download, links } : null;
  }).filter(Boolean);
}

function resolveTelegramImportData(message, parseMessageBlock) {
  const rawText = collectTelegramImportText(message);
  let parsed = null;
  if (rawText && typeof parseMessageBlock === 'function') {
    try { parsed = parseMessageBlock(rawText, message && message.id); } catch (_) {}
  }

  const metadata = message && message.content_metadata;
  const downloads = normalizeCanonicalDownloads(metadata && metadata.downloads);
  if (metadata && downloads.length) {
    parsed = {
      ...(parsed || {}),
      title: metadata.title || (parsed && parsed.title) || '',
      rawTitle: metadata.raw_title || (parsed && parsed.rawTitle) || '',
      year: metadata.year != null ? metadata.year : (parsed && parsed.year) || null,
      language: metadata.language || (parsed && parsed.language) || '',
      languages: Array.isArray(metadata.languages) && metadata.languages.length ? metadata.languages : (parsed && parsed.languages) || [],
      quality: metadata.quality || (parsed && parsed.quality) || '',
      contentType: metadata.content_type || (parsed && parsed.contentType) || 'movie',
      isSeries: metadata.is_series != null ? !!metadata.is_series : !!(parsed && parsed.isSeries),
      isSeasonPack: metadata.is_season_pack != null ? !!metadata.is_season_pack : !!(parsed && parsed.isSeasonPack),
      seasonStart: metadata.season_start != null ? metadata.season_start : (parsed && parsed.seasonStart) ?? null,
      seasonEnd: metadata.season_end != null ? metadata.season_end : (parsed && parsed.seasonEnd) ?? null,
      season: metadata.season != null ? metadata.season : (parsed && parsed.season) ?? null,
      episode: metadata.episode != null ? metadata.episode : (parsed && parsed.episode) ?? null,
      imdbId: metadata.imdb_id || (parsed && parsed.imdbId) || null,
      tmdbIdHint: metadata.tmdb_id_hint || (parsed && parsed.tmdbIdHint) || null,
      messageId: message && message.id != null ? message.id : (parsed && parsed.messageId),
      downloads,
    };
  }

  const parserConfirmedUrls = new Set();
  for (const download of (parsed && Array.isArray(parsed.downloads) ? parsed.downloads : [])) {
    for (const link of (download.links || [])) if (link && link.url) parserConfirmedUrls.add(String(link.url).trim());
  }
  return { rawText, parsed, parserConfirmedUrls };
}

module.exports = { collectTelegramImportText, normalizeCanonicalDownloads, resolveTelegramImportData };
