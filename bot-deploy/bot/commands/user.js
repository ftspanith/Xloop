'use strict';

const { Markup } = require('telegraf');
const { enqueueJob, getRecentJobs, cancelPendingJob } = require('../services/jobs');
const { branded } = require('../services/branding');
const { getSupportedSites, inspectUrl } = require('../../resolver');

const MAX_BATCH_URLS = 5;

function mainMenu() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('Submit link', 'menu:submit'), Markup.button.callback('Verify generated', 'menu:verify')],
    [Markup.button.callback('My jobs', 'menu:jobs'), Markup.button.callback('Supported sites', 'menu:sites')],
    [Markup.button.callback('Settings', 'menu:settings'), Markup.button.callback('Admin contact', 'menu:contact')],
  ]);
}

function settingsKeyboard(enabled) {
  return Markup.inlineKeyboard([
    [Markup.button.callback(enabled ? 'Turn notifications OFF' : 'Turn notifications ON', 'prefs:toggle_notifications')],
    [Markup.button.callback('Back to menu', 'menu:home')],
  ]);
}

function extractSubmittedUrls(rawInput, limit = MAX_BATCH_URLS) {
  const matches = String(rawInput || '').trim().match(/https?:\/\/[^\s<>'"]+/gi) || [];
  const unique = [];
  const seen = new Set();
  for (const raw of matches) {
    const candidate = raw.replace(/[),.;]+$/, '');
    try {
      const parsed = new URL(candidate);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) continue;
      const href = parsed.toString();
      if (seen.has(href)) continue;
      seen.add(href);
      unique.push(href);
      if (unique.length >= limit) break;
    } catch {
      // Skip malformed tokens.
    }
  }
  return unique;
}

async function showJobs(ctx, db) {
  const jobs = await getRecentJobs(db, ctx.from.id);
  if (!jobs.length) return ctx.reply(branded('You have no submitted jobs yet. Select Submit link to begin.'));
  const lines = jobs.map((job, index) => {
    const date = job.createdAt ? new Date(job.createdAt).toLocaleString() : 'Unknown date';
    const parts = [
      job.result?.optionLabel || job.result?.option || job.errorCode || '',
      job.result?.sizeLabel || '',
      job.result?.mirrorCount > 1 ? `${job.result.mirrorCount} mirrors` : '',
    ].filter(Boolean);
    const detail = parts.length ? ` (${parts.join(' • ')})` : '';
    const fileLine = job.result?.filename ? `\nFile: ${job.result.filename}` : '';
    const modeTag = job.mode === 'verify' ? ' [VERIFY]' : '';
    return `${index + 1}. ${String(job.status || 'queued').toUpperCase()}${modeTag}${detail}${fileLine}\nJob ID: ${job.jobId}\n${job.sourceUrl}\n${date}`;
  });
  const text = branded(`Your recent jobs\n\n${lines.join('\n\n')}`);
  for (let offset = 0; offset < text.length; offset += 3800) {
    await ctx.reply(text.slice(offset, offset + 3800), { disable_web_page_preview: true });
  }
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

async function enqueueUserUrls(ctx, db, rawInput, mode = 'resolve') {
  const maintenance = await db.collection('bot_config').findOne({ key: 'maintenance' });
  if (maintenance?.value?.enabled === true) {
    return ctx.reply(branded('The bot is currently under maintenance. Please try again later.'));
  }

  const urls = extractSubmittedUrls(rawInput, MAX_BATCH_URLS);
  if (!urls.length) {
    const usage = mode === 'verify'
      ? 'Usage: /verify https://example.com/generated-link'
      : 'Usage: /b https://example.com/link';
    return ctx.reply(branded(`Please send a valid HTTP or HTTPS URL.\n${usage}`));
  }

  try {
    const jobIds = [];
    for (const url of urls) {
      jobIds.push(await enqueueJob(db, ctx, url, { mode }));
    }
    const label = mode === 'verify' ? 'verification' : 'resolver';
    const header = jobIds.length === 1
      ? `Request added to the ${label} queue.\nJob ID: ${jobIds[0]}`
      : `Added ${jobIds.length} requests to the ${label} queue:\n${jobIds.map((id, i) => `${i + 1}. ${id}`).join('\n')}`;

    return ctx.reply(
      branded(
        `${header}\n\n` +
        'Current status: QUEUED\n' +
        'I will send verified download links and mirrors here when processing finishes. Use /q to check status or /cancel to cancel.'
      ),
      { disable_web_page_preview: true }
    );
  } catch (error) {
    throw Object.assign(error, { xloopStage: 'queue-submit' });
  }
}

module.exports = function registerUserCommands(bot, db) {
  const helpText = branded(
    'Xloop\n\n' +
    '/start - Open the main menu\n' +
    '/menu - Open the main menu\n' +
    '/b URL - Resolve GDFlix, HubCloud, DriveNext, ItsFriday, or wrapper links (supports up to 5 links)\n' +
    '/verify URL - Verify a generated direct download link after a provider step\n' +
    '/info URL - Preview file metadata & detected server options\n' +
    '/q - View your recent jobs\n' +
    '/cancel [jobId] - Cancel a queued job\n' +
    '/config - Notification settings\n' +
    '/ls - Supported sites & mirrors\n' +
    '/ac - Admin contact\n' +
    '/id - Show your Telegram ID\n' +
    '/h - Help\n\n' +
    'Tip: In private chat you can also paste links directly.'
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
    return ctx.reply(branded('Submit provider link(s) using:\n/b https://example.com/link\n(Or paste links directly here.)'));
  });
  bot.action('menu:verify', async ctx => {
    await ctx.answerCbQuery();
    return ctx.reply(branded('After completing an on-page provider step, verify the resulting download link using:\n/verify https://example.com/generated-link'));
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
    const input = (ctx.message.text || '').replace(/^\/b(?:@\w+)?\s*/i, '').trim();
    if (!input) return ctx.reply(branded('Usage: /b https://example.com/link'));
    return enqueueUserUrls(ctx, db, input, 'resolve');
  });

  bot.command('verify', async ctx => {
    const input = (ctx.message.text || '').replace(/^\/verify(?:@\w+)?\s*/i, '').trim();
    if (!input) return ctx.reply(branded('Usage: /verify https://example.com/generated-link'));
    return enqueueUserUrls(ctx, db, input, 'verify');
  });

  bot.command('info', async ctx => {
    const input = (ctx.message.text || '').replace(/^\/info(?:@\w+)?\s*/i, '').trim();
    const [url] = extractSubmittedUrls(input, 1);
    if (!url) return ctx.reply(branded('Usage: /info https://example.com/link'));

    const info = await inspectUrl(url);
    if (info.status !== 'SUCCESS') {
      return ctx.reply(branded(`Could not inspect link: ${info.message || info.code}`));
    }
    const meta = info.releaseMeta || {};
    const format = [meta.quality, meta.codec, meta.hdr, meta.audio, ...(meta.languages || [])].filter(Boolean).join(' • ');
    const lines = [
      `Provider: ${info.provider} (${info.host})`,
      info.title ? `Title: ${info.title}` : '',
      info.sizeLabel ? `Size: ${info.sizeLabel}` : '',
      format ? `Format: ${format}` : '',
      info.options.length ? `Detected options:\n• ${info.options.join('\n• ')}` : 'Detected options: none published directly',
    ].filter(Boolean);
    return ctx.reply(branded(lines.join('\n')), { disable_web_page_preview: true });
  });

  bot.command('cancel', async ctx => {
    const prefix = (ctx.message.text || '').replace(/^\/cancel(?:@\w+)?\s*/i, '').trim();
    const cancelledId = await cancelPendingJob(db, ctx.from.id, prefix);
    if (!cancelledId) {
      return ctx.reply(branded('No matching pending job was found to cancel.'));
    }
    return ctx.reply(branded(`Cancelled queued job: ${cancelledId}`));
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

  // In private chat, accept direct link pastes without requiring /b.
  bot.on('text', async (ctx, next) => {
    if (ctx.chat?.type !== 'private') return next();
    const text = String(ctx.message?.text || '').trim();
    if (!text || text.startsWith('/')) return next();
    if (!/https?:\/\/[^\s<>'"]+/i.test(text)) return next();
    return enqueueUserUrls(ctx, db, text, 'resolve');
  });
};

module.exports.extractSubmittedUrls = extractSubmittedUrls;
