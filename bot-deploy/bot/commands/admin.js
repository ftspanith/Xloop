const { isAdmin } = require('../services/access');
const { branded } = require('../services/branding');
const { recoverStaleQueueJobs } = require('../../database/mongo');
const { PUBLIC_COMMANDS } = require('./public-commands');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const valueAfterCommand = ctx => (ctx.message.text || '').replace(/^\/\w+(?:@\w+)?\s*/i, '').trim();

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

  bot.command('admin', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const [users, jobs, pending, processing, errors] = await Promise.all([
      db.collection('users').countDocuments({ isActive: { $ne: false } }),
      db.collection('jobs').countDocuments({}),
      db.collection('queue').countDocuments({ status: 'pending' }),
      db.collection('queue').countDocuments({ status: 'processing' }),
      db.collection('error_events').countDocuments({ createdAt: { $gte: new Date(Date.now() - 86400000) } })
    ]);
    return ctx.reply(
      branded(
        'Xloop Admin Dashboard\n\n' +
        `Active users: ${users}\nTotal jobs: ${jobs}\nPending queue: ${pending}\nProcessing now: ${processing}\nErrors in 24 hours: ${errors}\n\n` +
        'Use /adminconfig to manage settings.'
      ),
      require('telegraf').Markup.inlineKeyboard([
        [require('telegraf').Markup.button.callback('Configuration', 'admin:config')],
        [require('telegraf').Markup.button.callback('Error status', 'admin:errors')]
      ])
    );
  });

  bot.action('admin:config', async ctx => {
    if (!await checkAdmin(ctx)) return;
    await ctx.answerCbQuery();
    const [maintenance, contact] = await Promise.all([
      db.collection('bot_config').findOne({ key: 'maintenance' }),
      db.collection('bot_config').findOne({ key: 'admin_contact' })
    ]);
    return ctx.reply(branded(
      `Maintenance: ${maintenance?.value?.enabled ? 'ON' : 'OFF'}\n` +
      `Admin contact: ${contact?.value || 'Not set'}\n\n` +
      'Profile commands: /setname, /setdescription, /setabout, /setcommands\n' +
      'Other commands: /maintenance, /setcontact, /addsite, /remsite, /requeue, /broadcast, /errorstatus, /errorlog'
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
      `Maintenance: ${maintenance?.value?.enabled ? 'ON' : 'OFF'}\n` +
      `Admin contact: ${contact?.value || 'Not set'}\n` +
      `Bot name: ${name?.value || 'Telegram default'}\n` +
      `Description: ${description?.value || 'Telegram default'}\n` +
      `About: ${about?.value || 'Telegram default'}\n\n` +
      '/maintenance on|off\n/setname New bot name\n/setdescription Description\n/setabout Short bio\n/setcontact @username\n/setcommands\n/addsite Name | domain.com\n/remsite NameOrDomain\n/requeue\n/broadcast Message\n/errorstatus\n/errorlog'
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
    await bot.telegram.setMyCommands([...PUBLIC_COMMANDS]);
    return ctx.reply(branded('Public command menu refreshed.'));
  });

  bot.command('maintenance', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const value = valueAfterCommand(ctx).toLowerCase();
    if (!['on', 'off'].includes(value)) return ctx.reply(branded('Usage: /maintenance on OR /maintenance off'));
    const enabled = value === 'on';
    await saveConfig('maintenance', { enabled }, ctx);
    return ctx.reply(branded(`Maintenance mode: ${enabled ? 'ON' : 'OFF'}`));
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
    const lines = items.map((item, i) => `${i + 1}. ${item.createdAt?.toISOString() || ''}\n${item.stage}\n${item.message}`);
    return ctx.reply(branded(lines.join('\n\n') || 'No recorded errors.'));
  });

  bot.command('broadcast', async ctx => {
    if (!await checkAdmin(ctx)) return;
    const message = valueAfterCommand(ctx);
    if (!message) return ctx.reply(branded('Usage: /broadcast Your announcement message'));
    if (message.length > 4000) return ctx.reply(branded('Message is too long. Keep it under 4000 characters.'));
    const saved = await db.collection('announcements').insertOne({
      message, createdBy: ctx.from.id, createdAt: new Date(),
      status: 'sending', delivered: 0, failed: 0
    });
    let delivered = 0;
    let failed = 0;
    const users = db.collection('users').find(
      { isActive: { $ne: false }, 'preferences.notifications': { $ne: false } },
      { projection: { telegramId: 1 } }
    );
    for await (const user of users) {
      const id = Number(user.telegramId);
      if (!Number.isSafeInteger(id)) continue;
      try {
        await bot.telegram.sendMessage(id, branded(message));
        delivered++;
      } catch (error) {
        const retryAfter = error?.response?.parameters?.retry_after || error?.parameters?.retry_after;
        if (retryAfter) {
          await sleep((Number(retryAfter) + 1) * 1000);
          try { await bot.telegram.sendMessage(id, branded(message)); delivered++; }
          catch { failed++; }
        } else failed++;
      }
      await sleep(60);
    }
    await db.collection('announcements').updateOne(
      { _id: saved.insertedId },
      { $set: { delivered, failed, status: 'completed', completedAt: new Date() } }
    );
    return ctx.reply(branded(`Broadcast completed.\nDelivered: ${delivered}\nFailed: ${failed}`));
  });
};
