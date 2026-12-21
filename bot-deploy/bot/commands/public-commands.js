'use strict';

const { ADMIN_IDS } = require('../../config/mongo-env');

const PUBLIC_COMMANDS = Object.freeze([
  { command: 'start', description: 'Open the main menu' },
  { command: 'menu', description: 'Open the main menu' },
  { command: 'b', description: 'Submit a link' },
  { command: 'verify', description: 'Verify a generated download link' },
  { command: 'info', description: 'Preview link metadata & servers' },
  { command: 'q', description: 'View recent jobs' },
  { command: 'cancel', description: 'Cancel a queued job' },
  { command: 'h', description: 'Help' },
  { command: 'config', description: 'Notification settings' },
  { command: 'ls', description: 'Supported sites' },
  { command: 'ac', description: 'Admin contact' },
]);

const ADMIN_ONLY_COMMANDS = Object.freeze([
  { command: 'admin', description: 'Admin: open dashboard & quick toggles' },
  { command: 'post', description: 'Admin: enter post & broadcast mode' },
  { command: 'cancelpost', description: 'Admin: exit post mode' },
  { command: 'maintenance', description: 'Admin: toggle maintenance mode & notice' },
  { command: 'broadcast', description: 'Admin: send announcement (From admin @Janigaduu)' },
  { command: 'chat', description: 'Admin: /chat clean all (clear non-admin user chats)' },
  { command: 'clearusers', description: 'Admin: clear non-admin user chats (keep admins)' },
  { command: 'adminconfig', description: 'Admin: view full bot configuration' },
  { command: 'requeue', description: 'Admin: recover stale processing jobs' },
  { command: 'addsite', description: 'Admin: add site to registry' },
  { command: 'remsite', description: 'Admin: disable site in registry' },
  { command: 'errorstatus', description: 'Admin: view 24h error summary' },
  { command: 'errorlog', description: 'Admin: view latest 10 errors' },
  { command: 'setcontact', description: 'Admin: set admin contact handle' },
  { command: 'setcommands', description: 'Admin: refresh user & admin command menus' },
  { command: 'setname', description: 'Admin: update bot profile name' },
  { command: 'setdescription', description: 'Admin: update bot description' },
  { command: 'setabout', description: 'Admin: update bot short bio' },
]);

const ADMIN_MENU_COMMANDS = Object.freeze([...ADMIN_ONLY_COMMANDS, ...PUBLIC_COMMANDS]);

async function resolveAdminIds(db, explicitAdminIds = []) {
  const ids = new Set(
    [...ADMIN_IDS, ...(Array.isArray(explicitAdminIds) ? explicitAdminIds : [])]
      .map(Number)
      .filter(Number.isSafeInteger)
  );
  if (db) {
    try {
      const records = await db.collection('admins')
        .find({ active: { $ne: false } }, { projection: { telegramId: 1 } })
        .toArray();
      for (const row of records) {
        const id = Number(row?.telegramId);
        if (Number.isSafeInteger(id)) ids.add(id);
      }
    } catch {
      // Keep env admin IDs if admins lookup fails.
    }
  }
  return [...ids];
}

async function syncCommandMenus(bot, db, options = {}) {
  await bot.telegram.setMyCommands([...PUBLIC_COMMANDS]);
  const adminIds = await resolveAdminIds(db, options.adminIds);
  const syncedAdmins = [];
  for (const adminId of adminIds) {
    try {
      await bot.telegram.setMyCommands([...ADMIN_MENU_COMMANDS], {
        scope: { type: 'chat', chat_id: adminId },
      });
      syncedAdmins.push(adminId);
    } catch {
      // Ignore admins who have not started a private chat with the bot yet.
    }
  }
  return { publicCount: PUBLIC_COMMANDS.length, adminIds: syncedAdmins };
}

module.exports = {
  PUBLIC_COMMANDS,
  ADMIN_ONLY_COMMANDS,
  ADMIN_MENU_COMMANDS,
  resolveAdminIds,
  syncCommandMenus,
};
