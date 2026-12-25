const { ObjectId } = require('mongodb');
const { isAdmin } = require('../services/access');
const {
  getMaintenanceState,
  formatMaintenanceStartBroadcast,
  formatMaintenanceEndBroadcast,
} = require('../services/maintenance');
const { branded, FOOTER, formatAnnouncement } = require('../services/branding');
const { safeReply, safeReplyChunked, safeEditMessage, escapeHtml, stripHtmlTags } = require('../services/ui-progress');
const { clearNonAdminUserChats, trackChatMessage } = require('../services/message-expiry');
const { ADMIN_IDS } = require('../../config/mongo-env');
const { recoverStaleQueueJobs } = require('../../database/mongo');
const { syncCommandMenus } = require('./public-commands');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const valueAfterCommand = ctx => (ctx.message?.text || ctx.message?.caption || '').replace(/^\/\w+(?:@\w+)?\s*/i, '').trim();

function isPermanentDeliveryError(error) {
  const code = error?.response?.error_code || error?.code;
  const desc = String(error?.response?.description || error?.description || error?.message || '');
  return code === 403 || /bot was blocked|user is deactivated|chat not found/i.test(desc);
}

module.exports = function registerAdminCommands(bot, db) {
  async function checkAdmin(ctx) {
    if (await isAdmin(ctx, db)) return true;
    await ctx.reply(branded('This command is available to administrators only.'));
    return false;
  }

  async function saveConfig(key, value, ctx) {
    await db.collection('bot_config').updateOne(
      { key },
      { $set: { value, updatedAt: new Date(), updatedBy: ctx.from.id } },
      { upsert: true }
    );
  }

  async function setPostMode(userId, active) {
    await db.collection('bot_config').updateOne(
      { key: `admin_post_mode_${userId}` },
      { $set: { value: { active, updatedAt: new Date() }, updatedAt: new Date(), updatedBy: userId } },
      { upsert: true }
    );
  }

  async function renderAdminDashboard() {
    const [users, jobs, pending, processing, errors, maintenance] = await Promise.all([
      db.collection('users').countDocuments({ isActive: { $ne: false } }),
      db.collection('jobs').countDocuments({}),
      db.collection('queue').countDocuments({ status: 'pending' }),
      db.collection('queue').countDocuments({ status: 'processing' }),
      db.collection('error_events').countDocuments({ createdAt: { $gte: new Date(Date.now() - 86400000) } }),
      db.collection('bot_config').findOne({ key: 'maintenance' })
    ]);
    const maintEnabled = Boolean(maintenance?.value?.enabled);
    const maintMsg = maintenance?.value?.message ? `\nMaintenance notice: ${maintenance.value.message}` : '';

    const text = branded(
      'Xloop Admin Dashboard\n\n' +
      `Active users: ${users}\n` +
      `Total jobs: ${jobs}\n` +
      `Pending queue: ${pending}\n` +
      `Processing now: ${processing}\n` +
      `Errors (24h): ${errors}\n` +
      `Maintenance mode: ${maintEnabled ? 'ON' : 'OFF'}${maintMsg}\n\n` +
      'Commands: /post, /maintenance, /broadcast, /adminconfig'
    );

    const inlineKeyboard = [
      [{ text: 'Post Announcement', callback_data: 'admin:post_mode', style: 'primary' }],
      [{
        text: maintEnabled ? 'Maintenance: ON (Turn OFF)' : 'Maintenance: OFF (Turn ON)',
        callback_data: 'admin:toggle_maintenance',
        style: maintEnabled ? 'danger' : 'success'
      }],
      [
        { text: 'Configuration', callback_data: 'admin:config' },
        { text: 'Requeue Stale', callback_data: 'admin:requeue' }
      ],
      [{ text: 'Error Status', callback_data: 'admin:errors' }]
    ];

    return { text, inlineKeyboard };
  }

  async function getAdminIdSet() {
    const adminSet = new Set(ADMIN_IDS.map(Number).filter(Number.isSafeInteger));
    try {
      const dbAdmins = await db.collection('admins')
        .find({ active: { $ne: false } }, { projection: { telegramId: 1 } })
        .toArray();
      for (const adm of dbAdmins) {
        const id = Number(adm?.telegramId);
        if (Number.isSafeInteger(id)) adminSet.add(id);
      }
    } catch {
      // Fall back to static ADMIN_IDS list.
    }
    return adminSet;
  }

  function formatAdminDeliveryReport(title, summary = {}) {
    const delivered = Number(summary.delivered) || 0;
    const nonAdminDelivered = Number.isFinite(summary.nonAdminDelivered)
      ? Number(summary.nonAdminDelivered)
      : delivered;
    const failed = Number(summary.failed) || 0;
    const blocked = Number(summary.blocked) || 0;
    return [
      `<b>${escapeHtml(title)} (Admin Only)</b>`,
      '',
      `<b>Sent to :</b> ${delivered} user(s) <i>(${nonAdminDelivered} non-admin)</i>`,
      `<b>Failed :</b> ${failed}`,
      `<b>Blocked / Deactivated :</b> ${blocked}`,
      '',
      `<blockquote><i>Delivery summary visible to admin only.</i>\n<b>${escapeHtml(FOOTER)}</b></blockquote>`,
    ].join('\n');
  }

  async function notifyAdminOnly(ctx, htmlText) {
    const targetAdminId = ctx?.from?.id;
    if (!targetAdminId) return null;
    if (!(await isAdmin(ctx, db))) return null;
    try {
      return await bot.telegram.sendMessage(targetAdminId, htmlText, {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
    } catch {
      return bot.telegram.sendMessage(targetAdminId, stripHtmlTags(htmlText), {
        disable_web_page_preview: true,
      }).catch(() => null);
    }
  }

  async function broadcastToAllUsers({ sourceChatId, sourceMessageId, textMessage, htmlMessage }) {
    let delivered = 0;
    let nonAdminDelivered = 0;
    let failed = 0;
    let blocked = 0;
    const adminSet = await getAdminIdSet();
    const users = db.collection('users').find(
      { isActive: { $ne: false } },
      { projection: { telegramId: 1 } }
    );

    const sendOne = async (id) => {
      let res;
      if (sourceChatId && sourceMessageId) {
        res = await bot.telegram.copyMessage(id, sourceChatId, sourceMessageId);
      } else if (htmlMessage) {
        try {
          res = await bot.telegram.sendMessage(id, htmlMessage, {
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          });
        } catch (htmlError) {
          const msg = String(htmlError?.response?.description || htmlError?.message || '');
          if (/can't parse entities/i.test(msg)) {
            res = await bot.telegram.sendMessage(id, stripHtmlTags(htmlMessage), { disable_web_page_preview: true });
          } else {
            throw htmlError;
          }
        }
      } else {
        res = await bot.telegram.sendMessage(id, branded(textMessage));
      }
      if (res?.message_id) void trackChatMessage(db, id, res.message_id, id);
      return res;
    };

    for await (const user of users) {
      const id = Number(user.telegramId);
      if (!Number.isSafeInteger(id)) continue;
      try {
        await sendOne(id);
        delivered++;
        if (!adminSet.has(id)) nonAdminDelivered++;
      } catch (error) {
        const retryAfter = error?.response?.parameters?.retry_after || error?.parameters?.retry_after;
        if (retryAfter) {
          await sleep((Number(retryAfter) + 1) * 1000);
          try {
            await sendOne(id);
            delivered++;
            if (!adminSet.has(id)) nonAdminDelivered++;
          } catch (retryError) {
            if (isPermanentDeliveryError(retryError)) {
              blocked++;
              await db.collection('users').updateOne(
                { telegramId: id },
                { $set: { isActive: false, blockedAt: new Date() } }
              );
            } else {
              failed++;
            }
          }
        } else if (isPermanentDeliveryError(error)) {
          blocked++;
          await db.collection('users').updateOne(
            { telegramId: id },
            { $set: { isActive: false, blockedAt: new Date() } }
          );
        } else {
          failed++;
        }
      }
      await sleep(50);
    }

    return { delivered, nonAdminDelivered, failed, blocked };
  }

  async function applyMaintenanceChange({ enabled, customMessage = '', ctx }) {
    const prev = await getMaintenanceState(db);
    const trimmed = String(customMessage || '').trim();
    const storedMessage = enabled ? (trimmed || prev.message) : prev.message;
    await saveConfig('maintenance', { enabled, message: storedMessage }, ctx);

    const shouldNotify = prev.enabled !== enabled || Boolean(trimmed);
    let summary = null;
    if (shouldNotify) {
      const htmlMessage = enabled
        ? formatMaintenanceStartBroadcast({ enabled: true, message: storedMessage })
        : formatMaintenanceEndBroadcast(trimmed);
      const saved = await db.collection('announcements').insertOne({
        kind: enabled ? 'maintenance_on' : 'maintenance_off',
        message: stripHtmlTags(htmlMessage),
        createdBy: ctx.from.id,
        createdAt: new Date(),
        status: 'sending',
        delivered: 0,
        failed: 0,
        blocked: 0,
      });
      summary = await broadcastToAllUsers({ htmlMessage });
      await db.collection('announcements').updateOne(
        { _id: saved.insertedId },
        { $set: { ...summary, status: 'completed', completedAt: new Date() } }
      );
    }

    return { prev, storedMessage, summary };
  }

  bot.command('admin', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const { text, inlineKeyboard } = await renderAdminDashboard();
    return safeReply(ctx, text, inlineKeyboard);
  });

  bot.action('admin:toggle_maintenance', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const current = await getMaintenanceState(db);
    const nextEnabled = !current.enabled;
    await ctx.answerCbQuery(`Maintenance mode: ${nextEnabled ? 'ON' : 'OFF'}`);
    const { summary } = await applyMaintenanceChange({ enabled: nextEnabled, ctx });
    const { text, inlineKeyboard } = await renderAdminDashboard();
    await safeEditMessage(ctx, text, inlineKeyboard);
    if (summary) {
      await notifyAdminOnly(
        ctx,
        formatAdminDeliveryReport(`Maintenance Mode ${nextEnabled ? 'ON' : 'OFF'}`, summary)
      );
    }
    return null;
  });

  bot.action('admin:requeue', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const recovered = await recoverStaleQueueJobs(db);
    await ctx.answerCbQuery(`Recovered ${recovered} stale job(s)`);
    const { text, inlineKeyboard } = await renderAdminDashboard();
    return safeEditMessage(ctx, text, inlineKeyboard);
  });

  bot.action('admin:config', async ctx => {
    if (!await checkAdmin(ctx)) return;
    await ctx.answerCbQuery();
    const [maintenance, contact] = await Promise.all([
      db.collection('bot_config').findOne({ key: 'maintenance' }),
      db.collection('bot_config').findOne({ key: 'admin_contact' })
    ]);
    return ctx.reply(branded(
      `Maintenance: ${maintenance?.value?.enabled ? 'ON' : 'OFF'}` +
      `${maintenance?.value?.message ? `\nMaintenance notice: ${maintenance.value.message}` : ''}\n` +
      `Admin contact: ${contact?.value || 'Not set'}\n\n` +
      'Profile commands: /setname, /setdescription, /setabout, /setcommands\n' +
      'Broadcast & maintenance: /post, /cancelpost, /broadcast, /maintenance, /chat clean all\n' +
      'Other commands: /setcontact, /addsite, /remsite, /requeue, /clearusers, /errorstatus, /errorlog'
    ));
  });

  bot.action('admin:errors', async ctx => {
    if (!await checkAdmin(ctx)) return;
    await ctx.answerCbQuery();
    const since = new Date(Date.now() - 86400000);
    const [total, recent] = await Promise.all([
      db.collection('error_events').countDocuments({ createdAt: { $gte: since } }),
      db.collection('error_events').find({ createdAt: { $gte: since } }).sort({ createdAt: -1 }).limit(5).toArray()
    ]);
    const lines = recent.map((item, i) => `${i + 1}. ${item.stage}: ${item.message}`);
    return ctx.reply(branded(`Errors in 24 hours: ${total}\n\n${lines.join('\n') || 'No errors recorded.'}`));
  });

  bot.command('adminconfig', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const [maintenance, contact, name, description, about] = await Promise.all([
      db.collection('bot_config').findOne({ key: 'maintenance' }),
      db.collection('bot_config').findOne({ key: 'admin_contact' }),
      db.collection('bot_config').findOne({ key: 'profile_name' }),
      db.collection('bot_config').findOne({ key: 'profile_description' }),
      db.collection('bot_config').findOne({ key: 'profile_about' })
    ]);
    return ctx.reply(branded(
      'Admin configuration\n\n' +
      `Maintenance: ${maintenance?.value?.enabled ? 'ON' : 'OFF'}` +
      `${maintenance?.value?.message ? ` (${maintenance.value.message})` : ''}\n` +
      `Admin contact: ${contact?.value || 'Not set'}\n` +
      `Bot name: ${name?.value || 'Telegram default'}\n` +
      `Description: ${description?.value || 'Telegram default'}\n` +
      `About: ${about?.value || 'Telegram default'}\n\n` +
      '/maintenance on [custom message]\n/maintenance off\n/post (Admin Post Mode)\n/cancelpost\n/broadcast Message\n/chat clean all\n/clearusers\n/setname New bot name\n/setdescription Description\n/setabout Short bio\n/setcontact @username\n/setcommands\n/addsite Name | domain.com\n/remsite NameOrDomain\n/requeue\n/errorstatus\n/errorlog'
    ));
  });

  bot.command('setname', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const name = valueAfterCommand(ctx);
    if (!name || name.length > 64) return ctx.reply(branded('Usage: /setname New bot name (1–64 characters).'));
    await bot.telegram.setMyName(name);
    await saveConfig('profile_name', name, ctx);
    return ctx.reply(branded('Bot profile name updated.'));
  });

  bot.command('setdescription', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const description = valueAfterCommand(ctx);
    if (description.length > 512) return ctx.reply(branded('Description must be 512 characters or fewer.'));
    await bot.telegram.setMyDescription(description);
    await saveConfig('profile_description', description, ctx);
    return ctx.reply(branded('Bot description updated.'));
  });

  bot.command('setabout', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const about = valueAfterCommand(ctx);
    if (about.length > 120) return ctx.reply(branded('About text must be 120 characters or fewer.'));
    await bot.telegram.setMyShortDescription(about);
    await saveConfig('profile_about', about, ctx);
    return ctx.reply(branded('Bot about text updated.'));
  });

  bot.command('setcommands', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const { publicCount, adminIds } = await syncCommandMenus(bot, db, { adminIds: [ctx.from.id] });
    return ctx.reply(branded(
      `Command menus refreshed.\nPublic commands: ${publicCount}\nAdmin menu synced for ${adminIds.length} admin ID(s).`
    ));
  });

  bot.command('maintenance', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const raw = valueAfterCommand(ctx);
    const current = await getMaintenanceState(db);
    if (!raw) {
      return safeReply(
        ctx,
        branded(
          `Maintenance mode is currently ${current.enabled ? 'ON' : 'OFF'}.` +
          `${current.message ? `\nCurrent message: ${current.message}` : ''}\n\n` +
          'Usage:\n/maintenance on [optional custom message]\n/maintenance off [optional back-online message]'
        ),
        [[{
          text: current.enabled ? 'Turn Maintenance OFF' : 'Turn Maintenance ON',
          callback_data: 'admin:toggle_maintenance',
          style: current.enabled ? 'success' : 'danger'
        }]]
      );
    }

    const match = raw.match(/^(on|off)(?:\s+([\s\S]+))?$/i);
    if (!match) {
      return ctx.reply(branded('Usage: /maintenance on [optional message] OR /maintenance off [optional message]'));
    }

    const enabled = match[1].toLowerCase() === 'on';
    const customMsg = (match[2] || '').trim();
    const { storedMessage, summary } = await applyMaintenanceChange({ enabled, customMessage: customMsg, ctx });
    const notifyLine = summary
      ? `\nSent to: ${summary.delivered} user(s) (${summary.nonAdminDelivered} non-admin) | Failed: ${summary.failed} | Blocked: ${summary.blocked}`
      : '';
    return ctx.reply(branded(
      `Maintenance mode: ${enabled ? 'ON' : 'OFF'}` +
      `${enabled && storedMessage ? `\nNotice shown to users: ${storedMessage}` : ''}` +
      notifyLine
    ));
  });

  bot.command('setcontact', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const contact = valueAfterCommand(ctx);
    if (!contact) return ctx.reply(branded('Usage: /setcontact @username'));
    await saveConfig('admin_contact', contact, ctx);
    return ctx.reply(branded('Admin contact updated.'));
  });

  bot.command('addsite', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const raw = valueAfterCommand(ctx);
    const parts = raw.split('|').map(v => v.trim()).filter(Boolean);
    if (parts.length < 2) {
      return ctx.reply(branded('Usage: /addsite Site Name | example.com'));
    }
    const [name, rawDomain] = parts;
    const domain = rawDomain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
    await db.collection('sites').updateOne(
      { domain },
      { $set: { name, domain, enabled: true, updatedAt: new Date(), updatedBy: ctx.from.id }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
    return ctx.reply(branded(`Site saved to registry: ${name} — ${domain}`));
  });

  bot.command('remsite', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const query = valueAfterCommand(ctx).toLowerCase();
    if (!query) return ctx.reply(branded('Usage: /remsite domain.com (or site name)'));
    const res = await db.collection('sites').updateMany(
      { $or: [{ domain: query }, { name: new RegExp('^' + query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') }] },
      { $set: { enabled: false, updatedAt: new Date(), updatedBy: ctx.from.id } }
    );
    return ctx.reply(branded(res.modifiedCount ? `Disabled ${res.modifiedCount} site(s) matching "${query}".` : `No matching site found for "${query}".`));
  });

  bot.command('requeue', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const recovered = await recoverStaleQueueJobs(db);
    const [pending, processing] = await Promise.all([
      db.collection('queue').countDocuments({ status: 'pending' }),
      db.collection('queue').countDocuments({ status: 'processing' }),
    ]);
    return ctx.reply(branded(`Queue check complete.\nRecovered stale locks: ${recovered}\nPending: ${pending}\nProcessing: ${processing}`));
  });

  bot.command('errorstatus', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const since = new Date(Date.now() - 86400000);
    const [total, latest] = await Promise.all([
      db.collection('error_events').countDocuments({ createdAt: { $gte: since } }),
      db.collection('error_events').find({}).sort({ createdAt: -1 }).limit(1).next()
    ]);
    return ctx.reply(branded(`Errors in last 24 hours: ${total}\nLatest: ${latest ? `${latest.stage} — ${latest.message}` : 'No recorded errors.'}`));
  });

  bot.command('errorlog', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const items = await db.collection('error_events').find({}).sort({ createdAt: -1 }).limit(10).toArray();
    const lines = items.map((item, i) => `${i + 1}. ${item.createdAt?.toISOString() || ''}\n${item.stage}\n${String(item.message || '').slice(0, 300)}`);
    return safeReplyChunked(ctx, branded(lines.join('\n\n') || 'No recorded errors.'), undefined, { disable_web_page_preview: true });
  });

  async function startChatCleanAll(ctx, { fullScan = false, minSequentialId = 1 } = {}) {
    const triggerId = Number(ctx.message?.message_id) || Number(ctx.callbackQuery?.message?.message_id) || 0;
    const trackedMax = Number(bot._maxSeenMessageId) || 0;
    const dynamicCeiling = Math.max(triggerId + 30, trackedMax + 30, 600);

    await safeReply(
      ctx,
      [
        '<b>Chat Cleanup Started (Admin Only)</b>',
        '',
        `<i>Clearing non-admin user chats (${fullScan ? 'full 1-' + dynamicCeiling : 'tracked + recent'} scan, admin chats kept intact)...</i>`,
        `<blockquote><b>${escapeHtml(FOOTER)}</b></blockquote>`,
      ].join('\n'),
      [],
      { parse_mode: 'HTML' }
    ).catch(() => ctx.reply(branded('Started clearing all non-admin user chats (admin chats kept intact).')));

    const run = clearNonAdminUserChats({
      db,
      bot,
      adminIds: [...ADMIN_IDS, ctx.from.id],
      maxSequentialId: dynamicCeiling,
      minSequentialId,
      useWatermark: true,
      fullScan,
    }).then(stats =>
      notifyAdminOnly(
        ctx,
        [
          '<b>Chat Cleanup Report (Admin Only)</b>',
          '',
          `<b>Users cleared :</b> ${stats.usersCleared}`,
          `<b>Admins spared :</b> ${stats.adminsSkipped}`,
          `<b>Messages deleted :</b> ${stats.messagesDeleted}`,
          `<b>IDs checked :</b> ${stats.startSeq}-${stats.endSeq}`,
          '',
          `<blockquote><i>All non-admin chat history cleared cleanly.</i>\n<b>${escapeHtml(FOOTER)}</b></blockquote>`,
        ].join('\n')
      )
    ).catch(err =>
      notifyAdminOnly(
        ctx,
        branded(`Chat cleanup finished with error: ${err?.message || 'Unknown error'}`)
      )
    );
    return run;
  }

  bot.command('chat', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const raw = valueAfterCommand(ctx).toLowerCase().replace(/\s+/g, ' ');
    if (raw === 'clean all full' || raw === 'wipe full') {
      void startChatCleanAll(ctx, { fullScan: true });
      return null;
    }
    if (raw === 'clean all' || raw === 'wipe') {
      void startChatCleanAll(ctx, { fullScan: false });
      return null;
    }
    if (raw === 'clean') {
      const stats = await clearNonAdminUserChats({
        db,
        bot,
        adminIds: [...ADMIN_IDS, ctx.from.id],
        maxSequentialId: 0,
      });
      return ctx.reply(branded(
        'Tracked non-admin user messages cleared.\n\n' +
        `Users cleared: ${stats.usersCleared}\n` +
        `Admins skipped: ${stats.adminsSkipped}\n` +
        `Messages deleted: ${stats.messagesDeleted}`
      ));
    }
    return safeReply(
      ctx,
      branded(
        'Chat Management (Admin Only)\n\n' +
        '/chat clean all - Fast clean tracked + recent non-admin user chats\n' +
        '/chat clean all full - Deep clean entire 48h history (1..Max)\n' +
        '/chat clean - Instant clear tracked messages'
      ),
      [
        [{ text: 'Clean Recent + Tracked', callback_data: 'admin:chat_clean_all', style: 'primary' }],
        [{ text: 'Deep Clean Full History', callback_data: 'admin:chat_clean_full', style: 'danger' }],
      ]
    );
  });

  bot.action('admin:chat_clean_all', async ctx => {
    if (!await checkAdmin(ctx)) return;
    await ctx.answerCbQuery('Starting fast chat cleanup...');
    await safeEditMessage(ctx, branded('Starting cleanup of tracked + recent non-admin user chats (admin chats spared)...'), []);
    void startChatCleanAll(ctx, { fullScan: false });
    return null;
  });

  bot.action('admin:chat_clean_full', async ctx => {
    if (!await checkAdmin(ctx)) return;
    await ctx.answerCbQuery('Starting full 48h chat cleanup...');
    await safeEditMessage(ctx, branded('Starting full cleanup of all non-admin user chats (admin chats spared)...'), []);
    void startChatCleanAll(ctx, { fullScan: true });
    return null;
  });

  bot.command('clearusers', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const raw = valueAfterCommand(ctx);
    const maxSequentialId = Math.max(0, Math.min(500, Number(raw) || 0));
    await ctx.reply(branded('Clearing non-admin user chat history (admin chats kept intact)...'));
    const stats = await clearNonAdminUserChats({
      db,
      bot,
      adminIds: [...ADMIN_IDS, ctx.from.id],
      maxSequentialId,
    });
    return ctx.reply(branded(
      'User chat cleanup finished.\n\n' +
      `Users cleared: ${stats.usersCleared}\n` +
      `Admins skipped: ${stats.adminsSkipped}\n` +
      `Messages deleted: ${stats.messagesDeleted ?? stats.batchesSent}`
    ));
  });

  async function enterPostMode(ctx) {
    await setPostMode(ctx.from.id, true);
    const text = branded(
      'Admin Post Mode is ON\n\n' +
      'Send your next message here (text, photo, video, document, or forwarded post).\n' +
      'You will get a preview with confirmation buttons before sending it to every active user.'
    );
    return safeReply(ctx, text, [
      [{ text: 'Exit Post Mode', callback_data: 'admin:post_cancel', style: 'danger' }]
    ]);
  }

  bot.command(['post', 'announce'], async ctx => {
    if (!await checkAdmin(ctx)) return;
    return enterPostMode(ctx);
  });

  bot.action('admin:post_mode', async ctx => {
    if (!await checkAdmin(ctx)) return;
    await ctx.answerCbQuery('Admin Post Mode enabled');
    return enterPostMode(ctx);
  });

  bot.command('cancelpost', async ctx => {
    if (!await checkAdmin(ctx)) return;
    await setPostMode(ctx.from.id, false);
    return ctx.reply(branded('Admin Post Mode exited.'));
  });

  bot.action('admin:post_cancel', async ctx => {
    if (!await checkAdmin(ctx)) return;
    await setPostMode(ctx.from.id, false);
    await ctx.answerCbQuery('Exited Post Mode');
    return safeEditMessage(ctx, branded('Admin Post Mode exited.'), []);
  });

  bot.command('broadcast', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const message = valueAfterCommand(ctx);
    if (!message) return enterPostMode(ctx);
    if (message.length > 3600) return ctx.reply(branded('Message is too long. Keep it under 3600 characters.'));
    const htmlMessage = formatAnnouncement(message);
    const saved = await db.collection('announcements').insertOne({
      message: stripHtmlTags(htmlMessage),
      createdBy: ctx.from.id,
      createdAt: new Date(),
      status: 'sending',
      delivered: 0,
      failed: 0,
      blocked: 0
    });
    const summary = await broadcastToAllUsers({ htmlMessage });
    await db.collection('announcements').updateOne(
      { _id: saved.insertedId },
      { $set: { delivered: summary.delivered, nonAdminDelivered: summary.nonAdminDelivered, failed: summary.failed, blocked: summary.blocked, status: 'completed', completedAt: new Date() } }
    );
    const reportHtml = formatAdminDeliveryReport('Announcement Broadcast', summary);
    return ctx.reply(reportHtml, { parse_mode: 'HTML', disable_web_page_preview: true }).catch(
      () => ctx.reply(stripHtmlTags(reportHtml))
    );
  });

  async function finalizeDraftBroadcast(ctx, draftId, { useTemplate = false } = {}) {
    if (!await checkAdmin(ctx)) return;
    const queryId = ObjectId.isValid(draftId) ? new ObjectId(draftId) : draftId;
    const draft = await db.collection('announcements').findOne({ _id: queryId });
    if (!draft) {
      await ctx.answerCbQuery('Draft not found');
      return safeEditMessage(ctx, branded('Announcement draft could not be found.'), []);
    }
    if (draft.status !== 'draft') {
      await ctx.answerCbQuery(`Already ${draft.status}`);
      return;
    }

    const claim = await db.collection('announcements').updateOne(
      { _id: queryId, status: 'draft' },
      { $set: { status: 'sending', startedAt: new Date() } }
    );
    if (!claim.modifiedCount) {
      await ctx.answerCbQuery('Already being sent');
      return;
    }

    await setPostMode(ctx.from.id, false);
    await ctx.answerCbQuery('Broadcasting to all users...');
    await safeEditMessage(ctx, branded('Sending announcement to all active users...'), []);

    const payload = useTemplate && draft.rawText
      ? { htmlMessage: formatAnnouncement(draft.rawText) }
      : { sourceChatId: draft.chatId, sourceMessageId: draft.messageId };

    const summary = await broadcastToAllUsers(payload);

    await db.collection('announcements').updateOne(
      { _id: queryId },
      { $set: { delivered: summary.delivered, nonAdminDelivered: summary.nonAdminDelivered, failed: summary.failed, blocked: summary.blocked, status: 'completed', completedAt: new Date() } }
    );

    const reportHtml = formatAdminDeliveryReport('Announcement Broadcast', summary);
    return safeEditMessage(
      ctx,
      reportHtml,
      [],
      { parse_mode: 'HTML', disable_web_page_preview: true }
    ).catch(() => safeEditMessage(ctx, stripHtmlTags(reportHtml), []));
  }

  bot.action(/^admin:broadcast_template:(.+)$/, ctx => finalizeDraftBroadcast(ctx, ctx.match[1], { useTemplate: true }));
  bot.action(/^admin:broadcast_confirm:(.+)$/, ctx => finalizeDraftBroadcast(ctx, ctx.match[1], { useTemplate: false }));

  bot.action(/^admin:broadcast_cancel:(.+)$/, async ctx => {
    if (!await checkAdmin(ctx)) return;
    const rawId = ctx.match[1];
    const queryId = ObjectId.isValid(rawId) ? new ObjectId(rawId) : rawId;
    await db.collection('announcements').updateOne(
      { _id: queryId, status: 'draft' },
      { $set: { status: 'cancelled', cancelledAt: new Date() } }
    );
    await setPostMode(ctx.from.id, false);
    await ctx.answerCbQuery('Cancelled');
    return safeEditMessage(ctx, branded('Draft cancelled and Admin Post Mode exited.'), []);
  });

  bot.on('message', async (ctx, next) => {
    if (!ctx.from || !ctx.chat) return next();
    const text = ctx.message?.text || '';
    if (text.startsWith('/')) return next();

    const admin = await isAdmin(ctx, db);
    if (!admin) return next();

    const mode = await db.collection('bot_config').findOne({ key: `admin_post_mode_${ctx.from.id}` });
    if (!mode?.value?.active) return next();

    const saved = await db.collection('announcements').insertOne({
      kind: 'post_draft',
      chatId: ctx.chat.id,
      messageId: ctx.message.message_id,
      rawText: text.slice(0, 3600),
      previewText: (text || ctx.message?.caption || '[Media / Attachment]').slice(0, 300),
      createdBy: ctx.from.id,
      createdAt: new Date(),
      status: 'draft',
      delivered: 0,
      failed: 0,
      blocked: 0
    });

    const draftId = String(saved.insertedId);
    const activeCount = await db.collection('users').countDocuments({ isActive: { $ne: false } });
    const rows = text
      ? [
          [{ text: 'Send Announcement Template (From admin @Janigaduu)', callback_data: `admin:broadcast_template:${draftId}`, style: 'primary' }],
          [{ text: 'Send Exact Post', callback_data: `admin:broadcast_confirm:${draftId}`, style: 'success' }],
          [{ text: 'Cancel Draft', callback_data: `admin:broadcast_cancel:${draftId}`, style: 'danger' }],
        ]
      : [
          [{ text: 'Send to Everyone', callback_data: `admin:broadcast_confirm:${draftId}`, style: 'success' }],
          [{ text: 'Cancel Draft', callback_data: `admin:broadcast_cancel:${draftId}`, style: 'danger' }],
        ];
    return safeReply(
      ctx,
      branded(
        `Ready to broadcast this post to ${activeCount} active user(s).\n\n` +
        'Confirm below or cancel to exit Post Mode.'
      ),
      rows,
      { reply_to_message_id: ctx.message.message_id }
    );
  });
};
