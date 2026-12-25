'use strict';

const { Markup } = require('telegraf');
const { isAdmin } = require('../services/access');
const { getMaintenanceState, formatMaintenanceUserNotice } = require('../services/maintenance');
const { enqueueJob, getRecentJobs, cancelPendingJob } = require('../services/jobs');
const { branded, FOOTER } = require('../services/branding');
const {
  buildProgressText,
  buildProgressReplyMarkup,
  pickSituationQuote,
  formatFooterBlockquote,
  escapeHtml,
  stripHtmlTags,
  safeReply,
  safeReplyChunked,
  safeEditMessage,
  withReplyTo,
  replyWithFallback,
} = require('../services/ui-progress');
const { getSupportedSites, inspectUrl, isConfiguredSourceUrl } = require('../../resolver');

const MAX_BATCH_URLS = 5;

function mainMenuRows() {
  return [
    [
      { text: 'Submit Link', callback_data: 'menu:submit', style: 'primary' },
      { text: 'Verify Generated', callback_data: 'menu:verify', style: 'success' },
    ],
    [
      Markup.button.callback('My Jobs', 'menu:jobs'),
      Markup.button.callback('Supported Sites', 'menu:sites'),
    ],
    [
      Markup.button.callback('Settings', 'menu:settings'),
      Markup.button.callback('Admin Contact', 'menu:contact'),
    ],
  ];
}

function settingsKeyboard(enabled) {
  return Markup.inlineKeyboard([
    [Markup.button.callback(enabled ? 'Turn notifications OFF' : 'Turn notifications ON', 'prefs:toggle_notifications')],
    [Markup.button.callback('Back to menu', 'menu:home')],
  ]);
}

function normalizeCandidateUrl(raw) {
  const candidate = String(raw || '').trim().replace(/[),.;]+$/, '');
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function extractSubmittedUrls(rawInput, limit = MAX_BATCH_URLS) {
  const matches = String(rawInput || '').trim().match(/https?:\/\/[^\s<>'"]+/gi) || [];
  const unique = [];
  const seen = new Set();
  for (const raw of matches) {
    const href = normalizeCandidateUrl(raw);
    if (!href || seen.has(href)) continue;
    seen.add(href);
    unique.push(href);
    if (unique.length >= limit) break;
  }
  return unique;
}

function extractMessageUrls(message, limit = MAX_BATCH_URLS) {
  if (!message || typeof message !== 'object') return [];
  const collected = [];
  const seen = new Set();
  const push = raw => {
    const href = normalizeCandidateUrl(raw);
    if (!href || seen.has(href)) return;
    seen.add(href);
    collected.push(href);
  };

  for (const raw of extractSubmittedUrls(message.text || '', limit * 2)) push(raw);
  for (const raw of extractSubmittedUrls(message.caption || '', limit * 2)) push(raw);

  for (const entity of [...(message.entities || []), ...(message.caption_entities || [])]) {
    if (entity && entity.type === 'text_link' && entity.url) push(entity.url);
  }

  for (const row of message.reply_markup?.inline_keyboard || []) {
    for (const btn of (Array.isArray(row) ? row : [])) {
      if (btn && btn.url) push(btn.url);
    }
  }

  return collected.slice(0, limit);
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
    return `${index + 1}. ${String(job.status || 'queued').toUpperCase()}${modeTag}${detail}${fileLine}\n${job.sourceUrl}\n${date}`;
  });
  const text = branded(`Your recent jobs\n\n${lines.join('\n\n')}`);
  await safeReplyChunked(ctx, text, undefined, { disable_web_page_preview: true });
}

function compactDomainFamilies(domains, { maxEntries = 0 } = {}) {
  const unique = [...new Set((Array.isArray(domains) ? domains : [])
    .map(domain => String(domain || '').trim().toLowerCase())
    .filter(Boolean))];
  const familyCounts = new Map();
  for (const domain of unique) {
    const family = domain.split('.')[0];
    familyCounts.set(family, (familyCounts.get(family) || 0) + 1);
  }

  const emitted = new Set();
  const labels = [];
  for (const domain of unique) {
    const family = domain.split('.')[0];
    const count = familyCounts.get(family) || 0;
    if (count > 1) {
      if (emitted.has(family)) continue;
      emitted.add(family);
      labels.push(`${family}.* (${count})`);
    } else {
      labels.push(domain);
    }
  }
  if (maxEntries > 0 && labels.length > maxEntries) {
    const hidden = labels.length - maxEntries;
    return `${labels.slice(0, maxEntries).join(' · ')} · +${hidden} more`;
  }
  return labels.join(' · ') || 'Not published';
}

function formatDomainCodeList(domains, { maxEntries = 0 } = {}) {
  const unique = [...new Set((Array.isArray(domains) ? domains : [])
    .map(domain => String(domain || '').trim().toLowerCase())
    .filter(Boolean))];
  const familyCounts = new Map();
  for (const domain of unique) {
    const family = domain.split('.')[0];
    familyCounts.set(family, (familyCounts.get(family) || 0) + 1);
  }

  const emitted = new Set();
  const parts = [];
  for (const domain of unique) {
    const family = domain.split('.')[0];
    const count = familyCounts.get(family) || 0;
    if (count > 1) {
      if (emitted.has(family)) continue;
      emitted.add(family);
      parts.push(`<code>${escapeHtml(family)}.*</code> (${count})`);
    } else {
      parts.push(`<code>${escapeHtml(domain)}</code>`);
    }
  }
  if (maxEntries > 0 && parts.length > maxEntries) {
    return `${parts.slice(0, maxEntries).join(', ')}, +${parts.length - maxEntries} more`;
  }
  return parts.join(', ') || '<code>Configured dynamically</code>';
}

function formatResolverProviders(sites, customSites = [], options = {}) {
  const entries = Array.isArray(sites) ? sites : [];
  const configuredSites = Array.isArray(customSites) ? customSites : [];
  const byName = new Map(entries.map(site => [site.name, site]));
  const totalHosts = [...new Set(entries.flatMap(site => site.domains || []))].length;
  const quoteSeed = Number.isInteger(options.quoteIndex) ? options.quoteIndex : 0;
  const lsTip = pickSituationQuote('ls', quoteSeed);

  const lines = [
    '<b>Xloop Supported Sites</b>',
    `<i>${totalHosts}+ domains active · paste any link or use <code>/b URL</code> (up to 5)</i>`,
    '',
    '<b>[ Cloud &amp; File Hosts ]</b>',
  ];

  const gdflix = byName.get('GDFlix');
  if (gdflix) {
    lines.push(
      `• <b>GDFlix</b> — ${formatDomainCodeList(gdflix.domains)} <i>(+subdomains)</i>`,
      '  └ <i>Files, season packs, Instant, Cloud &amp; Index mirrors</i>'
    );
  }

  const hubcloud = byName.get('HubCloud / DriveHub');
  if (hubcloud) {
    lines.push(
      `• <b>HubCloud / DriveHub</b> — ${formatDomainCodeList(hubcloud.domains)} <i>(+subdomains)</i>`,
      '  └ <i>10Gbps, R2/S3, CF Worker, FSL V2, FastDL, HubCDN</i>'
    );
  }

  const fourxfour = byName.get('4x4DL');
  if (fourxfour) {
    lines.push(
      `• <b>4x4DL</b> — ${formatDomainCodeList(fourxfour.domains)} <i>(+subdomains)</i>`,
      '  └ <i>Direct downloads &amp; episode packs</i>'
    );
  }

  const drivenext = byName.get('DriveNext');
  if (drivenext) {
    lines.push(
      `• <b>DriveNext</b> — ${formatDomainCodeList(drivenext.domains)} <i>(+subdomains)</i>`,
      '  └ <i>Cloud R2, ZipDisk, InstantDL, MEGA &amp; packs</i>'
    );
  }

  const itsfriday = byName.get('ItsFriday');
  const wrappers = byName.get('Known download wrappers');
  const wrapperHosts = [...new Set([...(itsfriday?.domains || []), ...(wrappers?.domains || [])])];
  if (wrapperHosts.length) {
    lines.push(
      '• <b>Direct Mirrors &amp; Wrappers</b>',
      `  └ ${formatDomainCodeList(wrapperHosts)}`
    );
  }

  const shortlinks = byName.get('Indian + global shortlinks');
  const bypassCity = byName.get('Bypass.City shortlinks');
  const bypassVip = byName.get('Bypass.VIP ad-links (admin-only)');
  if (shortlinks || bypassCity || bypassVip) {
    lines.push('', '<b>[ Shortlinks &amp; Ad-Links ]</b>');
  }
  if (shortlinks) {
    const count = (shortlinks.domains || []).length;
    lines.push(
      `• <b>Indian &amp; Global Shortlinks</b> · <i>${count} hosts</i>`,
      `  └ ${formatDomainCodeList(shortlinks.domains, { maxEntries: 9 })}`
    );
  }
  if (bypassCity) {
    const count = (bypassCity.domains || []).length;
    lines.push(
      `• <b>Global Ad-Links</b> · <i>${count} hosts</i>`,
      `  └ ${formatDomainCodeList(bypassCity.domains, { maxEntries: 8 })}`
    );
  }
  if (bypassVip) {
    const count = (bypassVip.domains || []).length;
    lines.push(
      `• <b>Admin Ad-Links</b> · <i>${count} hosts, admin only</i>`,
      `  └ ${formatDomainCodeList(bypassVip.domains, { maxEntries: 7 })}`
    );
  }

  if (configuredSites.length) {
    lines.push('', `<b>[ Custom Sites · ${configuredSites.length} ]</b>`);
    for (const site of configuredSites) {
      const name = String(site.name || site.key || site.domain || 'Configured site').trim();
      const domain = String(site.domain || '').trim();
      lines.push(`• ${escapeHtml(name)}${domain && domain !== name ? ` — <code>${escapeHtml(domain)}</code>` : ''}`);
    }
  }

  lines.push(
    '',
    '<b>Quick Commands</b>',
    '<code>/b URL</code> resolve · <code>/info URL</code> preview · <code>/verify URL</code> verify file · <code>/q</code> status',
    '',
    formatFooterBlockquote(lsTip, { quoted: false })
  );

  return lines.join('\n');
}

async function showSites(ctx, db) {
  const configuredSites = await db.collection('sites')
    .find({ enabled: { $ne: false } }).sort({ name: 1 }).limit(40).toArray();
  const admin = await isAdmin(ctx, db);
  const sites = getSupportedSites().filter(site => !site.adminOnly || admin);
  const msgSeed = Number(ctx?.message?.message_id) || Math.floor(Date.now() / 1000);
  const text = formatResolverProviders(sites, configuredSites, { quoteIndex: msgSeed });
  return safeReplyChunked(ctx, text, undefined, { parse_mode: 'HTML', disable_web_page_preview: true });
}

async function expandPackSubmissions(urls, inspectFn = inspectUrl) {
  const expanded = [];
  for (const url of urls) {
    let pathname = '';
    try { pathname = new URL(url).pathname || ''; } catch {}
    if (/^\/(?:packs?|drivepacks)\/[A-Za-z0-9_-]+/i.test(pathname)) {
      try {
        const info = await inspectFn(url);
        if (info?.status === 'SUCCESS' && Array.isArray(info.files) && info.files.length) {
          for (const child of info.files) {
            if (expanded.length >= MAX_BATCH_URLS) break;
            expanded.push(child);
          }
          continue;
        }
      } catch {
        // Fall through to single URL queuing on inspect failure.
      }
    }
    if (expanded.length < MAX_BATCH_URLS) expanded.push(url);
  }
  return expanded;
}

async function enqueueUrlList(ctx, db, urls, mode = 'resolve', onEnqueue = null) {
  const maintenance = await getMaintenanceState(db);
  if (maintenance.enabled && !(await isAdmin(ctx, db))) {
    const notice = formatMaintenanceUserNotice(maintenance);
    return safeReplyChunked(ctx, notice, undefined, { parse_mode: 'HTML', disable_web_page_preview: true });
  }

  try {
    const queueUrls = mode === 'resolve' ? await expandPackSubmissions(urls) : urls;
    const sourceMessageId = Number(ctx?.message?.message_id) || null;
    const created = [];
    for (let index = 0; index < queueUrls.length; index += 1) {
      const url = queueUrls[index];
      let urlHost = '';
      try { urlHost = new URL(url).hostname; } catch {}
      const batchLabel = queueUrls.length > 1
        ? `[${index + 1}/${queueUrls.length}] ${urlHost || 'link'}`
        : (urlHost || '');
      const quoteSeed = (Number(sourceMessageId) || 0) + index;
      const initialText = buildProgressText({
        mode,
        stageIndex: 0,
        frameIndex: 0,
        jobCount: 1,
        quoteIndex: quoteSeed,
        itemLabel: batchLabel,
      });
      const replyOpts = withReplyTo(sourceMessageId, {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
      const sent = await replyWithFallback(opts => ctx.reply(initialText, opts), replyOpts);
      let jobId;
      try {
        jobId = await enqueueJob(db, ctx, url, {
          mode,
          chatId: sent?.chat?.id ?? ctx.chat?.id ?? ctx.from.id,
          statusMessageId: sent?.message_id ?? null,
          sourceMessageId,
          batchLabel,
        });
      } catch (enqueueError) {
        if (sent?.chat?.id && sent?.message_id) {
          await ctx.telegram.editMessageText(
            sent.chat.id,
            sent.message_id,
            undefined,
            branded('Could not queue this link right now. Please try again.')
          ).catch(() => {});
        }
        throw enqueueError;
      }

      created.push({ jobId, sent, index });
      if (sent?.chat?.id && sent?.message_id && typeof ctx.telegram?.editMessageText === 'function') {
        const queuedText = buildProgressText({
          mode,
          stageIndex: 0,
          frameIndex: 1,
          jobCount: 1,
          jobIds: [jobId],
          quoteIndex: quoteSeed,
          itemLabel: batchLabel,
        });
        const markup = buildProgressReplyMarkup([jobId]);
        try {
          await ctx.telegram.editMessageText(sent.chat.id, sent.message_id, undefined, queuedText, {
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            ...(markup ? { reply_markup: markup } : {}),
          });
        } catch (editError) {
          if (/style|button|reply_markup|inline_keyboard/i.test(String(editError?.response?.description || editError?.message || ''))) {
            await ctx.telegram.editMessageText(sent.chat.id, sent.message_id, undefined, queuedText, {
              parse_mode: 'HTML',
              disable_web_page_preview: true,
              reply_markup: buildProgressReplyMarkup([jobId], { includeStyles: false }),
            }).catch(() => {});
          }
        }
      }
    }

    if (typeof onEnqueue === 'function') onEnqueue();
    return created.map(item => item.jobId);
  } catch (error) {
    throw Object.assign(error, { xloopStage: 'queue-submit' });
  }
}

async function enqueueUserUrls(ctx, db, rawInput, mode = 'resolve', onEnqueue = null) {
  const urls = extractSubmittedUrls(rawInput, MAX_BATCH_URLS);
  if (!urls.length) {
    const usage = mode === 'verify'
      ? 'Usage: /verify https://example.com/generated-link'
      : 'Usage: /b https://example.com/link';
    return safeReply(ctx, branded(`Please send a valid HTTP or HTTPS URL.\n${usage}`));
  }
  return enqueueUrlList(ctx, db, urls, mode, onEnqueue);
}

module.exports = function registerUserCommands(bot, db, options = {}) {
  const onEnqueue = typeof options.onEnqueue === 'function' ? options.onEnqueue : null;
  const helpBody =
    '<b>Xloop Commands</b>\n\n' +
    '/start - Open the main menu\n' +
    '/menu - Open the main menu\n' +
    '/b URL - Resolve GDFlix (/file & /pack), HubCloud, DriveNext, 4x4DL, ItsFriday, or shortlinks (up to 5)\n' +
    '/verify URL - Verify a generated direct download link after a provider step\n' +
    '/info URL - Preview file metadata &amp; detected server options\n' +
    '/q - View your recent jobs\n' +
    '/cancel - Cancel your latest queued request\n' +
    '/config - Notification settings\n' +
    '/ls - Supported sites &amp; mirrors\n' +
    '/ac - Admin contact\n' +
    '/id - Show your Telegram ID\n' +
    '/h - Help\n\n' +
    '<i>Tip: In private chat you can also paste links or forward movie posts directly.</i>';
  const htmlFooter = `\n\n<b>${escapeHtml(FOOTER)}</b>`;
  const helpText = `${helpBody}${htmlFooter}`;

  const adminHelpSuffix =
    '\n\n<b>Admin Commands</b>\n' +
    '/admin - Open admin dashboard\n' +
    '/post - Enter Admin Post Mode (broadcast any post)\n' +
    '/cancelpost - Exit Admin Post Mode\n' +
    '/chat clean all - Clear non-admin user chats (keep admins)\n' +
    '/chat clean all full - Deep clean full 48h history (1..Max)\n' +
    '/clearusers - Fast clear tracked user messages\n' +
    '/maintenance on|off [msg] - Toggle maintenance mode\n' +
    '/broadcast msg - Send formatted announcement (From admin @Janigaduu)\n' +
    '/adminconfig - View full configuration\n' +
    '/requeue, /addsite, /remsite, /setcontact, /setcommands, /setname, /setdescription, /setabout, /errorstatus, /errorlog';

  async function replyHtml(ctx, htmlText, rows) {
    return safeReplyChunked(ctx, htmlText, rows, { parse_mode: 'HTML', disable_web_page_preview: true });
  }

  bot.start(ctx => replyHtml(
    ctx,
    `<b>Welcome to Xloop.</b>\n\n<i>Paste a link or use the menu below to resolve verified high-speed downloads.</i>${htmlFooter}`,
    mainMenuRows()
  ));
  bot.command('menu', ctx => replyHtml(ctx, `<b>Main Menu</b>${htmlFooter}`, mainMenuRows()));
  bot.command(['help', 'h'], async ctx => {
    if (await isAdmin(ctx, db)) {
      return replyHtml(ctx, `${helpBody}${adminHelpSuffix}${htmlFooter}`);
    }
    return replyHtml(ctx, helpText);
  });
  bot.command('id', ctx => ctx.reply(branded(`Your Telegram ID: ${ctx.from.id}`)));

  bot.action('menu:home', async ctx => {
    await ctx.answerCbQuery();
    return safeEditMessage(ctx, branded('Main menu'), mainMenuRows());
  });
  bot.action('menu:submit', async ctx => {
    await ctx.answerCbQuery();
    return ctx.reply(branded('Submit provider link(s) using:\n/b https://example.com/link\n(Or paste links / forward posts directly here.)'));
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
    return enqueueUserUrls(ctx, db, input, 'resolve', onEnqueue);
  });

  bot.command('verify', async ctx => {
    const input = (ctx.message.text || '').replace(/^\/verify(?:@\w+)?\s*/i, '').trim();
    if (!input) return ctx.reply(branded('Usage: /verify https://example.com/generated-link'));
    return enqueueUserUrls(ctx, db, input, 'verify', onEnqueue);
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
    return safeReplyChunked(ctx, branded(lines.join('\n')), undefined, { disable_web_page_preview: true });
  });

  bot.command('cancel', async ctx => {
    const prefix = (ctx.message.text || '').replace(/^\/cancel(?:@\w+)?\s*/i, '').trim();
    const cancelledId = await cancelPendingJob(db, ctx.from.id, prefix);
    if (!cancelledId) {
      return ctx.reply(branded('No matching pending request was found to cancel.'));
    }
    return ctx.reply(branded('Cancelled your queued request.'));
  });

  bot.action(/^job:cancel:(.+)$/, async ctx => {
    const jobId = String(ctx.match[1] || '').trim();
    const cancelledId = await cancelPendingJob(db, ctx.from.id, jobId);
    if (!cancelledId) {
      await ctx.answerCbQuery('Already processing or finished.');
      return null;
    }
    await ctx.answerCbQuery('Cancelled');
    return safeEditMessage(
      ctx,
      branded('Request cancelled.'),
      []
    );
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

  // In private chat, accept direct link pastes and forwarded posts (text, caption,
  // text_link entities, and inline keyboard buttons) without requiring /b.
  bot.on('message', async (ctx, next) => {
    if (ctx.chat?.type !== 'private' || ctx.from?.is_bot) return next();
    const rawText = String(ctx.message?.text || '').trim();
    if (rawText.startsWith('/')) return next();

    const urls = extractMessageUrls(ctx.message, MAX_BATCH_URLS * 3);
    if (!urls.length) return next();

    const providerUrls = urls.filter(url => isConfiguredSourceUrl(url)).slice(0, MAX_BATCH_URLS);
    if (providerUrls.length) {
      return enqueueUrlList(ctx, db, providerUrls, 'resolve', onEnqueue);
    }

    const isForwarded = Boolean(ctx.message?.forward_origin || ctx.message?.forward_from || ctx.message?.forward_from_chat || ctx.message?.inline_keyboard || ctx.message?.reply_markup);
    if (!isForwarded && urls.length === 1 && rawText) {
      return enqueueUrlList(ctx, db, urls.slice(0, 1), 'resolve', onEnqueue);
    }
    return next();
  });
};

module.exports.formatResolverProviders = formatResolverProviders;
module.exports.compactDomainFamilies = compactDomainFamilies;
module.exports.extractSubmittedUrls = extractSubmittedUrls;
module.exports.extractMessageUrls = extractMessageUrls;
module.exports.expandPackSubmissions = expandPackSubmissions;
