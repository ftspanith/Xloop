'use strict';

const { FOOTER, ADMIN_BYLINE } = require('./branding');
const { escapeHtml } = require('./ui-progress');

async function getMaintenanceState(db) {
  const record = await db.collection('bot_config').findOne({ key: 'maintenance' });
  return {
    enabled: Boolean(record?.value?.enabled),
    message: String(record?.value?.message || '').trim(),
  };
}

function formatMaintenanceUserNotice(state = {}) {
  const detail = state.message
    ? escapeHtml(state.message)
    : 'Xloop Bypass Bot is currently in maintenance mode for upgrades and testing. Commands are restricted to administrators until maintenance finishes.';
  return [
    '<b>Maintenance Mode</b>',
    '',
    detail,
    '',
    '<blockquote><i>You will be notified here as soon as the bot is back online.</i></blockquote>',
    `<b>${escapeHtml(FOOTER)}</b>`,
  ].join('\n');
}

function formatMaintenanceStartBroadcast(state = {}) {
  const detail = state.message
    ? escapeHtml(state.message)
    : 'Xloop Bypass Bot is entering maintenance mode for upgrades and testing. User commands are temporarily paused.';
  return [
    '<b>Maintenance Mode Activated</b>',
    '',
    detail,
    '',
    '<blockquote><i>We will send a notice here as soon as the bot is back online.</i></blockquote>',
    `<b>${escapeHtml(ADMIN_BYLINE)}</b>`,
  ].join('\n');
}

function formatMaintenanceEndBroadcast(customMessage = '') {
  const msg = String(customMessage || '').trim();
  const detail = msg
    ? escapeHtml(msg)
    : 'Maintenance is complete. Xloop Bypass Bot is back online and ready to use.';
  return [
    '<b>Maintenance Complete - Bot Is Back Online</b>',
    '',
    detail,
    '',
    '<blockquote><i>Send any supported link or use /b to resolve downloads.</i></blockquote>',
    `<b>${escapeHtml(ADMIN_BYLINE)}</b>`,
  ].join('\n');
}

module.exports = {
  getMaintenanceState,
  formatMaintenanceUserNotice,
  formatMaintenanceStartBroadcast,
  formatMaintenanceEndBroadcast,
};
