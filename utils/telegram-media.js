'use strict';

function safePositiveNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  let number;
  try { number = Number(value.toString ? value.toString() : value); } catch (_) { return null; }
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function formatMediaSize(bytes) {
  const value = safePositiveNumber(bytes);
  if (value === null || value <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const amount = value / Math.pow(1024, exponent);
  const formatted = exponent === 0 ? String(Math.round(amount)) : String(Number(amount.toFixed(2)));
  return formatted + ' ' + units[exponent];
}

function safeIdentifier(value) {
  if (value === null || value === undefined || value === '') return '';
  try { return String(value.toString ? value.toString() : value).trim(); } catch (_) { return ''; }
}

function getTelegramDocument(message) {
  const media = message && message.media;
  if (!media) return null;
  return media.document || media.video || message.document ||
    (String(media.className || '').includes('Document') ? media : null);
}

function extractTelegramMediaMetadata(message) {
  const msg = message || {};
  const media = msg.media || {};
  const document = getTelegramDocument(msg);
  const attributes = Array.isArray(document && document.attributes) ? document.attributes : [];
  const filenameAttribute = attributes.find(attribute =>
    /DocumentAttributeFilename/i.test(String(attribute && (attribute.className || attribute.constructor?.name) || '')) ||
    (attribute && (attribute.fileName || attribute.file_name))
  );
  const videoAttribute = attributes.find(attribute =>
    /DocumentAttributeVideo/i.test(String(attribute && (attribute.className || attribute.constructor?.name) || '')) ||
    (attribute && (attribute.w || attribute.width) && (attribute.h || attribute.height))
  );

  const fileName = String(
    (filenameAttribute && (filenameAttribute.fileName || filenameAttribute.file_name)) ||
    (document && (document.fileName || document.file_name)) ||
    media.file_name || media.filename || msg.file_name || ''
  ).trim().slice(0, 240);
  const mimeType = String((document && (document.mimeType || document.mime_type)) || media.mimeType || media.mime_type || '').trim().slice(0, 120);
  const sizeBytes = safePositiveNumber(document && document.size != null ? document.size : media.size);
  const durationSeconds = safePositiveNumber(
    (videoAttribute && videoAttribute.duration) ||
    (document && document.duration) ||
    (media && media.duration)
  );
  const width = safePositiveNumber((videoAttribute && (videoAttribute.w || videoAttribute.width)) || media.width);
  const height = safePositiveNumber((videoAttribute && (videoAttribute.h || videoAttribute.height)) || media.height);
  const groupedId = safeIdentifier(msg.groupedId ?? msg.grouped_id ?? msg.groupedID);

  const mediaType = mimeType.startsWith('video/') || videoAttribute || /\.(?:mkv|mp4|m4v|avi|mov|m2ts|ts|webm|wmv|flv)$/i.test(fileName)
    ? 'video'
    : mimeType.startsWith('audio/') || /\.(?:mp3|m4a|aac|flac|ogg|opus|wav)$/i.test(fileName)
      ? 'audio'
      : document ? 'document'
        : media.photo || /Photo/i.test(String(media.className || '')) ? 'photo'
          : '';

  if (!fileName && !mimeType && sizeBytes === null && durationSeconds === null && width === null && height === null && !groupedId && !mediaType) return null;
  return { fileName, mimeType, mediaType, sizeBytes, sizeLabel: formatMediaSize(sizeBytes), durationSeconds, width, height, groupedId };
}

function extractTelegramAlbumId(message) {
  const metadata = extractTelegramMediaMetadata(message);
  return metadata && metadata.groupedId ? metadata.groupedId : '';
}

module.exports = {
  safePositiveNumber,
  formatMediaSize,
  safeIdentifier,
  getTelegramDocument,
  extractTelegramMediaMetadata,
  extractTelegramAlbumId,
};
