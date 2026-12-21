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

function formatAnnouncement(message) {
  const cleaned = stripDuplicateAttribution(message);
  return [
    '<b>Announcement</b>',
    '',
    escapeBrandingHtml(cleaned || String(message || '').trim()),
    '',
    `<blockquote>${escapeBrandingHtml(ADMIN_BYLINE)}</blockquote>`,
  ].join('\n');
}

module.exports = {
  FOOTER,
  ADMIN_BYLINE,
  branded,
  formatAnnouncement,
};
