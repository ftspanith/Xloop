const { Markup } = require('telegraf');
const { enqueueJob, getRecentJobs } = require('../services/jobs');
const { branded } = require('../services/branding');
const { getSupportedSites } = require('../../resolver');

function mainMenu() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('Submit link', 'menu:submit'), Markup.button.callback('My jobs', 'menu:jobs')],
    [Markup.button.callback('Supported sites', 'menu:sites'), Markup.button.callback('Settings', 'menu:settings')],
    [Markup.button.callback('Admin contact', 'menu:contact')]
  ]);
}

function settingsKeyboard(enabled) {
  return Markup.inlineKeyboard([
    [Markup.button.callback(enabled ? 'Turn notifications OFF' : 'Turn notifications ON', 'prefs:toggle_notifications')],
    [Markup.button.callback('Back to menu', 'menu:home')]
  ]);
}

async function showJobs(ctx, db) {
  const jobs = await getRecentJobs(db, ctx.from.id);
  if (!jobs.length) return ctx.reply(branded('You have no submitted jobs yet. Select Submit link to begin.'));
  const lines = jobs.map((job, index) => {
    const date = job.createdAt ? new Date(job.createdAt).toLocaleString() : 'Unknown date';
    const detail = job.result?.optionLabel || job.result?.option || job.errorCode || '';
    return `${index + 1}. ${String(job.status || 'queued').toUpperCase()}${detail ? ` (${detail})` : ''}\nJob ID: ${job.jobId}\n${job.sourceUrl}\n${date}`;
  });
  return ctx.reply(branded(`Your recent jobs\n\n${lines.join('\n\n')}`));
}

async function showSites(ctx, db) {
  const configuredSites = await db.collection('sites')
    .find({ enabled: { $ne: false } }).sort({ name: 1 }).limit(40).toArray();
  const providerLines = getSupportedSites().map(site => {
    const domains = site.domains.join(', ');
    const options = site.options?.length ? `\n  Mirrors: ${site.options.join(', ')}` : '';
    return `• ${site.name} — ${site.category}\n  Hosts: ${domains}${options}`;
  });
  const customLines = configuredSites.map(site =>
    `• ${site.name || site.key || site.domain || 'Configured site'}${site.domain ? ` — ${site.domain}` : ''}`
  );
  const lines = [...providerLines, ...(customLines.length ? ['', 'Database site registry:', ...customLines] : [])];
  const text = branded(`Xloop resolver providers\n\n${lines.join('\n')}`);
  // Telegram text has a 4096-character limit; send this catalogue in safe chunks.
  for (let index = 0; index < text.length; index += 3800) {
    await ctx.reply(text.slice(index, index + 3800), { disable_web_page_preview: true });
  }
}

module.exports = function registerUserCommands(bot, db) {
  const helpText = branded(
    'Xloop\n\n' +
    '/start - Open the main menu\n' +
    '/menu - Open the main menu\n' +
    '/b URL - Submit a link\n' +
    '/q - View your recent jobs\n' +
    '/config - Notification settings\n' +
    '/ls - Supported sites\n' +
    '/ac - Admin contact\n' +
    '/id - Show your Telegram ID\n' +
    '/h - Help'
  );

  bot.start(ctx => ctx.reply(branded('Welcome to Xloop.\n\nUse the menu below to access available features.'), mainMenu()));
  bot.command('menu', ctx => ctx.reply(branded('Main menu'), mainMenu()));
  bot.command(['help', 'h'], ctx => ctx.reply(helpText));
  bot.command('id', ctx => ctx.reply(branded(`Your Telegram ID: ${ctx.from.id}`)));

  bot.action('menu:home', async ctx => {
    await ctx.answerCbQuery();
    return ctx.editMessageText(branded('Main menu'), mainMenu());
  });
  bot.action('menu:submit', async ctx => {
    await ctx.answerCbQuery();
    return ctx.reply(branded('Submit a link using:\n/b https://example.com/link'));
  });
  bot.action('menu:jobs', async ctx => {
    await ctx.answerCbQuery();
    return showJobs(ctx, db);
  });
  bot.action('menu:sites', async ctx => {
    await ctx.answerCbQuery();
    return showSites(ctx, db);
  });
  bot.action('menu:settings', async ctx => {
    await ctx.answerCbQuery();
    const user = await db.collection('users').findOne({ telegramId: ctx.from.id }, { projection: { preferences: 1 } });
    const enabled = user?.preferences?.notifications !== false;
    return ctx.reply(branded(`Notification preference: ${enabled ? 'ON' : 'OFF'}`), settingsKeyboard(enabled));
  });
  bot.action('menu:contact', async ctx => {
    await ctx.answerCbQuery();
    const contact = await db.collection('bot_config').findOne({ key: 'admin_contact' });
    return ctx.reply(branded(contact?.value ? `Admin contact: ${contact.value}` : 'Admin contact has not been configured.'));
  });

  bot.command('b', async ctx => {
    const maintenance = await db.collection('bot_config').findOne({ key: 'maintenance' });
    if (maintenance?.value?.enabled === true) {
      return ctx.reply(branded('The bot is currently under maintenance. Please try again later.'));
    }
    const input = (ctx.message.text || '').replace(/^\/b(?:@\w+)?\s*/i, '').trim();
    if (!input) return ctx.reply(branded('Usage: /b https://example.com/link'));

    let parsed;
    try {
      parsed = new URL(input);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Invalid URL');
    } catch {
      return ctx.reply(branded('Please send a valid HTTP or HTTPS URL.'));
    }

    try {
      const jobId = await enqueueJob(db, ctx, parsed.toString());
      return ctx.reply(
        branded(
          'Request added to the resolver queue.\n' +
          `Job ID: ${jobId}\n\n` +
          'Current status: QUEUED\n' +
          'I will send the verified download link here when processing finishes. Use /q to check status.'
        ),
        { disable_web_page_preview: true }
      );
    } catch (error) {
      throw Object.assign(error, { xloopStage: 'queue-submit' });
    }
  });

  bot.command('q', ctx => showJobs(ctx, db));
  bot.command('ls', ctx => showSites(ctx, db));

  bot.command('config', async ctx => {
    const user = await db.collection('users').findOne({ telegramId: ctx.from.id }, { projection: { preferences: 1 } });
    const enabled = user?.preferences?.notifications !== false;
    return ctx.reply(branded(`Notification preference: ${enabled ? 'ON' : 'OFF'}`), settingsKeyboard(enabled));
  });

  bot.action('prefs:toggle_notifications', async ctx => {
    const user = await db.collection('users').findOne({ telegramId: ctx.from.id }, { projection: { preferences: 1 } });
    const enabled = user?.preferences?.notifications !== false;
    const next = !enabled;
    await db.collection('users').updateOne(
      { telegramId: ctx.from.id },
      { $set: { 'preferences.notifications': next } },
      { upsert: true }
    );
    await ctx.answerCbQuery('Preference updated.');
    return ctx.editMessageText(branded(`Notification preference: ${next ? 'ON' : 'OFF'}`), settingsKeyboard(next));
  });

  bot.command('ac', async ctx => {
    const contact = await db.collection('bot_config').findOne({ key: 'admin_contact' });
    return ctx.reply(branded(contact?.value ? `Admin contact: ${contact.value}` : 'Admin contact has not been configured.'));
  });
};
