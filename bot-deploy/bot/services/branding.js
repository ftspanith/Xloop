'use strict';

const FOOTER = 'Powered by @Janigaduu';
const ADMIN_BYLINE = 'From admin @Janigaduu';

function branded(text) {
  return `${text}\n\n${FOOTER}`;
}

function escapeBrandingHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function stripDuplicateAttribution(text) {
  return String(text || '')
    .replace(/(?:\r?\n)+\s*(?:[-–—•]?\s*)?(?:from admin\s+@janigaduu|powered by\s+@?janigaduu?)\s*$/gim, '')
    .trim();
}

function formatAnnouncement(message, { title = 'Announcement' } = {}) {
  const cleaned = stripDuplicateAttribution(message);
  return [
    `<b>${escapeBrandingHtml(title)}</b>`,
    '',
    escapeBrandingHtml(cleaned || String(message || '').trim()),
    '',
    '<blockquote><i>Official update</i></blockquote>',
    `<b>${escapeBrandingHtml(ADMIN_BYLINE)}</b>`,
  ].join('\n');
}

module.exports = {
  FOOTER,
  ADMIN_BYLINE,
  branded,
  formatAnnouncement,
};
