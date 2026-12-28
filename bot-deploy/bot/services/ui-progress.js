'use strict';

const { FOOTER, branded } = require('./branding');

const MAX_COPY_TEXT_LENGTH = 256;
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const PROGRESS_PULSE_FRAMES = Object.freeze(['▸', '◆', '◇', '▹']);

const SITUATIONAL_QUOTES = Object.freeze({
  ls: Object.freeze([
    'Have a manual verification link? Complete it in browser, then send the final URL with /verify URL.',
    'Want file size, quality tags, and server names without waiting? Preview first with /info URL.',
    'You can send up to 5 links in one message, or paste a /pack/ link to auto-expand episodes.',
    'In private chat, paste links directly or forward a movie post without typing /b.',
    'Got multiple servers after resolving? Try the next Download button if one host feels slow.',
  ]),
  queued: Object.freeze([
    'Your link is lined up and starting in a moment. You can tap Cancel anytime while waiting.',
    'Tip: You can send up to 5 links together in a single message or forward movie posts directly.',
    'Next time, check file size and available servers beforehand using /info URL.',
    'Season /pack/ links expand automatically to queue up to 5 episode files for you.',
  ]),
  connecting: Object.freeze([
    'Opening the clean host page and skipping popup ads for you.',
    'Many hosts change domains automatically — following the active mirror behind the link.',
    'Reading the real file name, size, and server list from the provider page.',
    'Hang tight — checking where this link leads so you get the real file directly.',
  ]),
  shortlink: Object.freeze([
    'Shortlink pages often run a real countdown timer before unlocking the next button.',
    'Running timer and unlock steps inside our clean cloud browser so ads stay off your screen.',
    'If a page shows a human CAPTCHA or Cloudflare check, Xloop stops cleanly so you can finish it with /verify.',
    'Watching the page live until the real Get Link destination appears.',
  ]),
  chrome_handoff: Object.freeze([
    'This shortlink uses a browser timer or JS check — our cloud Chrome worker is opening it now.',
    'Direct cloud links finish in under a second; timer shortlinks run live in background Chrome.',
    'Stay in this chat — this status card updates automatically as soon as Chrome unlocks the link.',
    'Need it right away manually? Open Original Link in your browser and send the final link with /verify URL.',
  ]),
  scanning: Object.freeze([
    'Hosts often keep backup servers (Instant, Cloud, R2, FSL, Index) — checking them all.',
    'Checking all discovered servers together so dead or quota-limited links are skipped.',
    'Filtering out fake Play or App links and testing only real file mirrors.',
    'Checking backup server tabs so you get reliable alternate Download buttons too.',
  ]),
  speed_test: Object.freeze([
    'Testing real download speed on working mirrors so the fastest server comes first.',
    'Checking that the destination returns a real file — not an expired webpage.',
    'Verifying file name, exact file size, and resume support before delivering buttons.',
    'Almost ready — locking in your fastest verified link and backup mirrors.',
  ]),
  verifying: Object.freeze([
    'Testing your link directly to make sure it opens a real downloadable file.',
    'Once verified, you will get instant Copy + Download buttons with live speed stats.',
    'If your browser only copied a waiting redirect page, open the real file link and run /verify again.',
    'Checking resume support and exact file size so large downloads go smoothly.',
  ]),
  pack: Object.freeze([
    'Season pack detected — reading the episode links inside to queue up to 5 files.',
    'Each episode resolves into its own live card right under your message.',
    'Big pack? You can also copy a single episode URL anytime and send it with /b.',
  ]),
  success: Object.freeze([
    'Tap Copy Link to copy fast, or Download to start before the 30s auto-clear.',
    'Slow speed on the first server? Try the backup mirror button right below it.',
    'Download cards auto-clear after 30s for chat privacy — resend the link anytime.',
    'Preview file quality, languages, and server options anytime using /info URL.',
    'Have more links ready? Send up to 5 links at once or forward a post directly.',
  ]),
  interaction_required: Object.freeze([
    'Have a manual verification link? Complete it in browser, then send the final URL with /verify URL.',
    'Tap Open Original Link below, pass the quick check yourself, then send /verify <final link>.',
    'After clicking Generate Link in Chrome, copy the resulting download URL and paste it with /verify.',
    'Xloop respects CAPTCHA and human checks — finish it once in browser and /verify handles the rest.',
  ]),
  unsupported: Object.freeze([
    'Use /ls anytime to see all 340+ supported cloud hosts and shortlink sites.',
    'Already got a final direct download URL from Chrome? Test it with /verify URL.',
    'If that page links to GDFlix, HubCloud, or DriveNext, paste the mirror link directly.',
  ]),
  failed: Object.freeze([
    'Temporary server hiccup or quota limit? Try again shortly or send another mirror with /b.',
    'Run /info URL to see whether any server options are currently visible on the page.',
    'If it works in your browser and gives a download URL, paste that final URL after /verify.',
    'Only a confirmed missing-file response means a fresh mirror may be needed.',
  ]),
  vanished: Object.freeze([
    'Links cleared automatically for privacy — send the source link again anytime.',
    'Chat kept clean. Paste up to 5 new links anytime to start another download.',
    'Session closed cleanly. Send /ls anytime to view supported sites.',
  ]),
});

const QUOTES = Object.freeze([
  ...SITUATIONAL_QUOTES.connecting,
  ...SITUATIONAL_QUOTES.scanning,
  ...SITUATIONAL_QUOTES.speed_test,
]);

const RESOLVE_STAGES = Object.freeze([
  { pct: 12, label: 'In Queue', quoteKey: 'queued', status: 'Your link is queued and starting in a moment...' },
  { pct: 28, label: 'Opening Page', quoteKey: 'connecting', status: 'Opening the link page and reading file name & size...' },
  { pct: 55, label: 'Scanning Servers', quoteKey: 'scanning', status: 'Looking for working download servers and backup mirrors...' },
  { pct: 76, label: 'Testing Speed', quoteKey: 'speed_test', status: 'Testing working servers to pick the fastest link...' },
  { pct: 92, label: 'Almost Ready', quoteKey: 'speed_test', status: 'Confirming real file download link and building buttons...' },
]);

const VERIFY_STAGES = Object.freeze([
  { pct: 18, label: 'In Queue', quoteKey: 'queued', status: 'Your link is queued for direct file check...' },
  { pct: 55, label: 'Checking Link', quoteKey: 'verifying', status: 'Opening link to confirm it downloads a real file...' },
  { pct: 86, label: 'Testing Speed', quoteKey: 'speed_test', status: 'Checking file name, file size, and download speed...' },
]);

const VANISH_STAGES = Object.freeze([
  { pct: 80, label: 'Vanishing', trail: '▓▓▓▓▓▓▓▓░░', note: SITUATIONAL_QUOTES.vanished[0] },
  { pct: 50, label: 'Fading', trail: '▓▒░ · · · ░▒▓', note: SITUATIONAL_QUOTES.vanished[1] },
  { pct: 20, label: 'Dissolving', trail: '░ · . · . · ░', note: SITUATIONAL_QUOTES.vanished[2] },
  { pct: 0, label: 'Vanished', trail: '· . . ·', note: '' },
]);

function pickSituationQuote(situation = 'queued', seed = 0) {
  const key = String(situation || '').trim();
  const list = SITUATIONAL_QUOTES[key] || QUOTES;
  const index = Math.abs(Math.trunc(Number(seed) || 0)) % list.length;
  return list[index];
}

function formatFooterBlockquote(tipOrQuote, { quoted = false, footer = FOOTER, extraLine = '' } = {}) {
  const inner = quoted ? `“${tipOrQuote}”` : String(tipOrQuote || '');
  return [
    `<blockquote><i>${escapeHtml(inner)}</i></blockquote>`,
    ...(extraLine ? [extraLine] : []),
    `<b>${escapeHtml(footer)}</b>`,
  ].join('\n');
}

function buildVanishFrames({ headline = '', label = '' } = {}) {
  const displayHeadline = sanitizeSingleLine(headline || label);
  return VANISH_STAGES.map((stage, index) => {
    const bar = renderProgressBar(stage.pct);
    if (index === VANISH_STAGES.length - 1) {
      return [
        `<code>${escapeHtml(bar)}</code> • <b>${escapeHtml(stage.label)}</b>`,
        `<i>${stage.trail}</i>`,
      ].join('\n');
    }
    if (index === 0) {
      return [
        '<b>Xloop Link Expired</b>',
        '',
        `<code>${escapeHtml(bar)}</code> • <b>${escapeHtml(stage.label)}...</b>`,
        ...(displayHeadline ? [`<code>${escapeHtml(displayHeadline)}</code>`] : []),
        '',
        formatFooterBlockquote(stage.note, { quoted: false }),
      ].join('\n');
    }
    return [
      '<b>Xloop Link Expired</b>',
      '',
      `<code>${escapeHtml(bar)}</code> • <b>${escapeHtml(stage.label)}...</b>`,
      `<i>${stage.trail}</i>`,
      '',
      formatFooterBlockquote(stage.note, { quoted: false }),
    ].join('\n');
  });
}

function renderProgressBar(percent, width = 10) {
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const filled = Math.round((clamped / 100) * width);
  return `[${'▓'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}] ${clamped}%`;
}

function renderAnimatedProgressBar(percent, frameIndex = 0, width = 10) {
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const barWidth = Math.max(1, Math.min(40, Math.floor(Number(width) || 10)));
  const filled = Math.round((clamped / 100) * barWidth);
  const cells = Array.from({ length: barWidth }, (_, index) => index < filled ? '▓' : '░');
  const frame = Math.abs(Math.trunc(Number(frameIndex) || 0));

  // Keep the numeric percentage truthful; only animate the active scan marker
  // across the remaining track while the resolver works.
  if (filled < barWidth) {
    const remaining = barWidth - filled;
    const markerIndex = filled + (frame % remaining);
    cells[markerIndex] = PROGRESS_PULSE_FRAMES[frame % PROGRESS_PULSE_FRAMES.length];
  }
  return `[${cells.join('')}] ${clamped}%`;
}

function pickQuote(situationOrSeed = 0, seed = 0) {
  if (typeof situationOrSeed === 'string' && Object.prototype.hasOwnProperty.call(SITUATIONAL_QUOTES, situationOrSeed)) {
    return pickSituationQuote(situationOrSeed, seed);
  }
  const index = Math.abs(Math.trunc(Number(situationOrSeed) || 0)) % QUOTES.length;
  return QUOTES[index];
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

function stripHtmlTags(html) {
  return String(html || '')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function buildProgressText({
  mode = 'resolve',
  stageIndex = 0,
  frameIndex = 0,
  jobCount = 1,
  quoteIndex = 0,
  itemLabel = '',
  stageOverride = null,
  quoteKey = '',
} = {}) {
  const stages = mode === 'verify' ? VERIFY_STAGES : RESOLVE_STAGES;
  const baseStage = stages[Math.max(0, Math.min(stages.length - 1, stageIndex))];
  const stage = stageOverride && typeof stageOverride === 'object'
    ? {
      pct: Number.isFinite(Number(stageOverride.pct)) ? Math.max(0, Math.min(99, Math.round(Number(stageOverride.pct)))) : baseStage.pct,
      label: String(stageOverride.label || baseStage.label).trim() || baseStage.label,
      status: String(stageOverride.status || baseStage.status).trim() || baseStage.status,
      quoteKey: String(stageOverride.quoteKey || quoteKey || baseStage.quoteKey || 'connecting'),
    }
    : {
      ...baseStage,
      quoteKey: String(quoteKey || baseStage.quoteKey || 'connecting'),
    };
  const spinner = SPINNER_FRAMES[Math.abs(frameIndex) % SPINNER_FRAMES.length];
  const bar = renderProgressBar(stage.pct);
  const title = mode === 'verify' ? 'Xloop Link Verifier' : 'Xloop Link Resolver';
  const quote = pickSituationQuote(stage.quoteKey, quoteIndex);
  const queueNote = jobCount > 1 ? `Queue: ${jobCount} links` : '';
  const safeItemLabel = String(itemLabel || '').replace(/\s+/g, ' ').trim().slice(0, 80);

  const lines = [
    `<b>${escapeHtml(title)}</b>`,
    ...(safeItemLabel ? [`<code>${escapeHtml(safeItemLabel)}</code>`] : []),
    '',
    `${spinner} <code>${escapeHtml(bar)}</code> • <b>${escapeHtml(stage.label)}</b>`,
    `<i>${escapeHtml(stage.status)}</i>`,
    ...(queueNote ? ['', `<i>${escapeHtml(queueNote)}</i>`] : []),
    '',
    formatFooterBlockquote(quote, { quoted: true }),
  ];
  return lines.join('\n');
}

function buildProgressReplyMarkup(jobIds = [], { includeStyles = true } = {}) {
  if (!Array.isArray(jobIds) || jobIds.length !== 1 || !jobIds[0]) return undefined;
  return {
    inline_keyboard: [[
      {
        text: 'Cancel',
        ...(includeStyles ? { style: 'danger' } : {}),
        callback_data: `job:cancel:${String(jobIds[0]).slice(0, 36)}`,
      },
    ]],
  };
}

function normalizeInlineKeyboard(replyMarkupOrRows) {
  if (!replyMarkupOrRows) return undefined;
  if (Array.isArray(replyMarkupOrRows)) {
    return replyMarkupOrRows.length ? { inline_keyboard: replyMarkupOrRows } : undefined;
  }
  if (Array.isArray(replyMarkupOrRows.inline_keyboard)) {
    return replyMarkupOrRows.inline_keyboard.length ? replyMarkupOrRows : undefined;
  }
  return undefined;
}

function stripMarkupStyles(replyMarkupOrRows) {
  const normalized = normalizeInlineKeyboard(replyMarkupOrRows);
  if (!normalized) return undefined;
  return {
    ...normalized,
    inline_keyboard: normalized.inline_keyboard.map(row =>
      row.map(({ style, ...rest }) => rest)
    ),
  };
}

function isStyleOrMarkupError(error) {
  const desc = String(error?.response?.description || error?.description || error?.message || '');
  return /style|button|reply_markup|inline_keyboard/i.test(desc);
}

function extractReplyMessageId(ctxOrId) {
  if (typeof ctxOrId === 'number' || typeof ctxOrId === 'string') {
    const id = Number(ctxOrId);
    return Number.isSafeInteger(id) && id > 0 ? id : 0;
  }
  const id = Number(ctxOrId?.message?.message_id ?? ctxOrId?.message_id);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function withReplyTo(ctxOrId, extra = {}) {
  if (extra.reply_parameters || extra.reply_to_message_id) return extra;
  const messageId = extractReplyMessageId(ctxOrId);
  if (!messageId) return extra;
  return {
    ...extra,
    reply_parameters: {
      message_id: messageId,
      allow_sending_without_reply: true,
    },
  };
}

function isReplyParamError(error) {
  const desc = String(error?.response?.description || error?.description || error?.message || '');
  return /reply_parameters|message to be replied not found|reply_to_message_id/i.test(desc);
}

async function replyWithFallback(sendFn, extra = {}) {
  try {
    return await sendFn(extra);
  } catch (error) {
    if (extra?.reply_parameters && isReplyParamError(error)) {
      const { reply_parameters, ...rest } = extra;
      const legacyId = Number(reply_parameters.message_id);
      if (Number.isSafeInteger(legacyId) && legacyId > 0) {
        try {
          return await sendFn({ ...rest, reply_to_message_id: legacyId });
        } catch (legacyErr) {
          if (isReplyParamError(legacyErr)) {
            return sendFn(rest);
          }
          throw legacyErr;
        }
      }
      return sendFn(rest);
    }
    throw error;
  }
}

async function safeReply(ctx, text, replyMarkupOrRows, extra = {}) {
  const reply_markup = normalizeInlineKeyboard(replyMarkupOrRows);
  const fullExtra = withReplyTo(ctx, { ...extra, ...(reply_markup ? { reply_markup } : {}) });
  try {
    return await replyWithFallback(opts => ctx.reply(text, opts), fullExtra);
  } catch (error) {
    if (reply_markup && isStyleOrMarkupError(error)) {
      const stripped = stripMarkupStyles(reply_markup);
      const strippedExtra = withReplyTo(ctx, { ...extra, ...(stripped ? { reply_markup: stripped } : {}) });
      return replyWithFallback(opts => ctx.reply(text, opts), strippedExtra);
    }
    throw error;
  }
}

function splitTelegramChunks(text, maxLen = 3800) {
  const raw = String(text || '');
  if (!raw) return [''];
  const limit = Math.max(200, Math.min(4000, Number(maxLen) || 3800));
  if (raw.length <= limit) return [raw];

  const chunks = [];
  let remaining = raw;
  while (remaining.length > limit) {
    let sliceAt = remaining.lastIndexOf('\n', limit);
    if (sliceAt < Math.floor(limit * 0.4)) {
      sliceAt = remaining.lastIndexOf(' ', limit);
    }
    if (sliceAt < Math.floor(limit * 0.3)) {
      sliceAt = limit;
    }
    chunks.push(remaining.slice(0, sliceAt).trimEnd());
    remaining = remaining.slice(sliceAt).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks.filter(Boolean);
}

async function safeReplyChunked(ctx, text, replyMarkupOrRows, extra = {}) {
  const chunks = splitTelegramChunks(text, 3800);
  let last = null;
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const markup = i === chunks.length - 1 ? replyMarkupOrRows : undefined;
    try {
      last = await safeReply(ctx, chunk, markup, extra);
    } catch (error) {
      const msg = String(error?.response?.description || error?.message || '');
      if (extra?.parse_mode && /can't parse entities|unsupported/i.test(msg)) {
        const { parse_mode, ...plainExtra } = extra;
        last = await safeReply(ctx, stripHtmlTags(chunk), markup, plainExtra);
      } else {
        throw error;
      }
    }
  }
  return last;
}

async function safeEditMessage(ctx, text, replyMarkupOrRows, extra = {}) {
  const reply_markup = normalizeInlineKeyboard(replyMarkupOrRows);
  const emptyFallback = replyMarkupOrRows ? { reply_markup: { inline_keyboard: [] } } : {};
  try {
    return await ctx.editMessageText(text, {
      ...extra,
      ...(reply_markup ? { reply_markup } : emptyFallback),
    });
  } catch (error) {
    const desc = String(error?.response?.description || error?.description || error?.message || '');
    if (/message is not modified/i.test(desc)) return null;
    if (reply_markup && isStyleOrMarkupError(error)) {
      try {
        const stripped = stripMarkupStyles(reply_markup);
        return await ctx.editMessageText(text, {
          ...extra,
          ...(stripped ? { reply_markup: stripped } : {}),
        });
      } catch (retryError) {
        if (/message is not modified/i.test(String(retryError?.message || ''))) return null;
        throw retryError;
      }
    }
    throw error;
  }
}

function sanitizeSingleLine(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function filenameFromUrl(rawUrl) {
  try {
    const pathname = new URL(String(rawUrl || '')).pathname || '';
    const segment = decodeURIComponent(pathname.split('/').filter(Boolean).pop() || '');
    const cleaned = sanitizeSingleLine(segment);
    if (cleaned && /\.[a-z0-9]{2,5}$/i.test(cleaned)) return cleaned;
  } catch {
    // Ignore malformed URLs.
  }
  return '';
}

function formatBytesLabel(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = num;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const formatted = unitIndex === 0 ? String(Math.round(value)) : value.toFixed(2).replace(/\.00$/, '');
  return `${formatted} ${units[unitIndex]}`;
}

function resolveDisplayFilename(result, metadata = {}) {
  const raw = sanitizeSingleLine(
    metadata.filename || result?.filename || result?.pageTitle || filenameFromUrl(result?.resolvedUrl)
  );
  if (raw) return raw;
  const host = sanitizeSingleLine(metadata.host || result?.host);
  return host ? `Verified file (${host})` : 'Verified download file';
}

function formatHeadlineLine(result, metadata = {}) {
  const filename = resolveDisplayFilename(result, metadata);
  const size = sanitizeSingleLine(
    metadata.sizeLabel || result?.sizeLabel || formatBytesLabel(metadata.contentLength || result?.contentLength)
  );
  return size ? `${filename} [${size}]` : filename;
}

function compactServerLabel(rawLabel, maxLen = 18) {
  let label = sanitizeSingleLine(rawLabel)
    .replace(/\bdownload\b/gi, '')
    .replace(/[\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!label) label = sanitizeSingleLine(rawLabel) || 'Mirror';
  if (label.length <= maxLen) return label;
  return `${label.slice(0, Math.max(1, maxLen - 1)).trim()}…`;
}

function buildResultCardText(result, metadata = {}) {
  const headline = formatHeadlineLine(result, metadata);
  const meta = metadata.releaseMeta || result?.releaseMeta || {};
  const formatParts = [
    meta.quality,
    meta.codec,
    meta.hdr,
    meta.audio,
    Array.isArray(meta.languages) && meta.languages.length ? meta.languages.join(', ') : '',
  ].filter(Boolean);

  const providerName = String(metadata.provider || '').trim();
  const showProvider = providerName && !/^unknown$/i.test(providerName);

  const allMirrors = getDeliverableMirrors(result);
  const quoteSeed = [...String(headline || result?.resolvedUrl || '')]
    .reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const quote = pickSituationQuote('success', Number.isInteger(metadata.quoteIndex) ? metadata.quoteIndex : quoteSeed);
  const expiryLine = Number(metadata.autoDeleteSeconds) > 0
    ? `<i>Auto-deletes in ${Math.round(Number(metadata.autoDeleteSeconds))}s</i>`
    : '';
  const quoteFooter = formatFooterBlockquote(quote, { quoted: true, extraLine: expiryLine });

  const formatTree = mirrorSlice => {
    const headerLines = [
      `<b>┌ Filename :</b> <code>${escapeHtml(headline)}</code>`,
    ];
    if (formatParts.length) {
      headerLines.push(`<b>│ Format :</b> <i>${escapeHtml(formatParts.join(' • '))}</i>`);
    }
    if (showProvider) {
      headerLines.push(`<b>│ Provider :</b> <i>${escapeHtml(providerName)}</i>`);
    }
    if (!formatParts.length && !showProvider) {
      headerLines.push('<b>│</b>');
    }
    headerLines.push(mirrorSlice.length > 1 ? '<b>└ Download Links :</b>' : '<b>└ Download Link :</b>');

    const branchLines = mirrorSlice.map((item, idx) => {
      const branch = idx === mirrorSlice.length - 1 ? '└─' : '├─';
      const speedText = item.speedMbps > 0 ? ` <i>(${item.speedMbps.toFixed(1)} Mbps)</i>` : '';
      return `<b>${branch} ${escapeHtml(item.displayLabel)}</b>${speedText} : <b><a href="${escapeHtmlAttr(item.resolvedUrl)}">Link</a></b>`;
    });

    return [...headerLines, ...branchLines, '', quoteFooter].join('\n');
  };

  for (let count = allMirrors.length; count >= 1; count -= 1) {
    const candidate = formatTree(allMirrors.slice(0, count));
    if (candidate.length <= 4000) return candidate;
  }

  // Extremely rare ultra-long URLs: omit inline hrefs so HTML tags never get sliced mid-tag.
  const minimal = [
    `<b>┌ Filename :</b> <code>${escapeHtml(headline)}</code>`,
    '<b>│</b>',
    '<b>└ Download Link :</b> <i>Use button below</i>',
    '',
    quoteFooter,
  ].join('\n');
  return minimal.slice(0, 4000);
}

function pickFailureQuote(reason, seed = 0) {
  const detail = String(reason || '').toLowerCase();
  if (/\\bdns_failed\\b|host could not be resolved|dns.*(?:failed|resolve)|enotfound/.test(detail)) {
    return 'The provider hostname could not be resolved. This is a DNS or domain issue, not proof that the file was deleted.';
  }
  if (/\\bupstream_status\\b|http\\s*403|\\bforbidden\\b/.test(detail)) {
    return 'The provider refused this request. HTTP 403 does not prove that the file expired or was deleted.';
  }
  if (/\\b(?:429|rate.?limit(?:ed|ing)?)\\b/.test(detail)) {
    return 'The provider is rate-limiting requests. Wait before retrying; this does not mean the file was deleted.';
  }
  return pickSituationQuote('failed', seed);
}

function buildFailureCardText({ reason = '', situation = 'failed', quoteIndex = 0, itemLabel = '' } = {}) {
  const title = situation === 'interaction_required'
    ? 'Action Needed in Browser'
    : situation === 'unsupported'
      ? 'Host Not Supported Yet'
      : 'Could Not Resolve Link';
  const safeReason = String(reason || '').trim() || 'No working direct download link was found.';
  const quote = situation === 'failed'
    ? pickFailureQuote(safeReason, quoteIndex)
    : pickSituationQuote(situation, quoteIndex);
  const safeItemLabel = String(itemLabel || '').replace(/\s+/g, ' ').trim().slice(0, 80);

  return [
    `<b>${escapeHtml(title)}</b>`,
    ...(safeItemLabel ? [`<code>${escapeHtml(safeItemLabel)}</code>`] : []),
    '',
    escapeHtml(safeReason),
    '',
    formatFooterBlockquote(quote, { quoted: false }),
  ].join('\n');
}

function getDeliverableMirrors(result) {
  const list = [];
  const seen = new Set();
  const push = (entry, fallbackLabel) => {
    const url = String(entry?.resolvedUrl || '').trim();
    if (!/^https:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    const speed = Number(entry?.speedMbps) > 0 ? `${Number(entry.speedMbps).toFixed(1)} Mbps` : '';
    const baseLabel = String(entry?.server || entry?.optionLabel || fallbackLabel || 'Mirror').trim();
    const compact = compactServerLabel(baseLabel, 14);
    list.push({
      resolvedUrl: url,
      displayLabel: compactServerLabel(baseLabel, 24),
      label: speed ? `${baseLabel} (${speed})` : baseLabel,
      shortLabel: compact,
      speedMbps: Number(entry?.speedMbps) || 0,
    });
  };

  push(result, result?.optionLabel || result?.option || 'Fastest Mirror');
  if (Array.isArray(result?.mirrors)) {
    for (const mirror of result.mirrors) {
      push(mirror, mirror?.optionLabel || mirror?.host || 'Mirror');
      if (list.length >= 4) break;
    }
  }
  return list;
}

function buildResultButtons(result, { includeStyles = true, includeCopyText = true } = {}) {
  const mirrors = getDeliverableMirrors(result);
  const inline_keyboard = [];

  for (let index = 0; index < mirrors.length; index += 1) {
    const mirror = mirrors[index];
    const row = [];
    const copyAllowed = includeCopyText && mirror.resolvedUrl.length <= MAX_COPY_TEXT_LENGTH;
    const copyText = index === 0 ? 'Copy Link' : `Copy ${mirror.shortLabel}`;
    const speedTag = mirror.speedMbps > 0 ? ` (${mirror.speedMbps.toFixed(0)}M)` : '';
    const downloadText = index === 0
      ? `Download${speedTag}`
      : `${mirror.shortLabel}${speedTag}`;

    if (copyAllowed) {
      row.push({
        text: copyText.slice(0, 24),
        ...(includeStyles ? { style: 'primary' } : {}),
        copy_text: { text: mirror.resolvedUrl },
      });
    }

    row.push({
      text: downloadText.slice(0, 28),
      ...(includeStyles ? { style: 'success' } : {}),
      url: mirror.resolvedUrl,
    });

    inline_keyboard.push(row);
  }

  return { inline_keyboard };
}

function createProgressAnimator({
  bot,
  chatId,
  messageId,
  jobId,
  mode = 'resolve',
  intervalMs = 2400,
  minEditGapMs = 1500,
  itemLabel = '',
} = {}) {
  if (!bot?.telegram?.editMessageText || !chatId || !messageId) {
    return { start() {}, reportStage() {}, update() {}, async stop() {} };
  }

  let timer = null;
  let flushTimer = null;
  let stopped = false;
  let started = false;
  let tick = 0;
  let lastEditAt = 0;
  let lastRenderedKey = '';
  let liveStage = null;
  let includeStyles = true;
  let inflight = Promise.resolve();
  const seed = [...String(jobId || '')].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);

  const stages = mode === 'verify' ? VERIFY_STAGES : RESOLVE_STAGES;

  async function renderTick({ force = false } = {}) {
    if (stopped) return;
    tick += 1;
    const stageIndex = Math.min(stages.length - 1, Math.max(1, tick));
    const currentSignature = liveStage
      ? `${liveStage.pct}|${liveStage.label}|${liveStage.status}|${tick % SPINNER_FRAMES.length}`
      : `default|${stageIndex}|${tick % SPINNER_FRAMES.length}`;
    if (!force && currentSignature === lastRenderedKey) return;

    const text = buildProgressText({
      mode,
      stageIndex,
      frameIndex: tick,
      jobCount: 1,
      jobIds: [jobId],
      quoteIndex: seed + (liveStage ? 0 : Math.floor(tick / 2)),
      itemLabel,
      stageOverride: liveStage,
    });
    const reply_markup = buildProgressReplyMarkup([jobId], { includeStyles });
    lastEditAt = Date.now();
    lastRenderedKey = currentSignature;
    try {
      await bot.telegram.editMessageText(chatId, messageId, undefined, text, {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(reply_markup ? { reply_markup } : {}),
      });
    } catch (error) {
      if (includeStyles && isStyleOrMarkupError(error)) {
        includeStyles = false;
        const fallbackMarkup = buildProgressReplyMarkup([jobId], { includeStyles: false });
        try {
          await bot.telegram.editMessageText(chatId, messageId, undefined, text, {
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            ...(fallbackMarkup ? { reply_markup: fallbackMarkup } : {}),
          });
        } catch {
          // Ignore benign Telegram edit errors (not modified, deleted, rate-limit).
        }
      }
      // Ignore benign Telegram edit errors (not modified, deleted, rate-limit).
    }
  }

  function scheduleFlush(delayMs) {
    if (stopped || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (!stopped) inflight = inflight.then(() => renderTick({ force: true }), () => renderTick({ force: true }));
    }, Math.max(20, delayMs));
  }

  function reportStage(event = {}) {
    if (stopped || !event || typeof event !== 'object') return;
    const prevStage = liveStage;
    const nextLabel = String(event.label || prevStage?.label || '').trim();
    const nextStatus = String(event.status || prevStage?.status || '').trim();
    if (!nextLabel && !nextStatus) return;

    const nextPct = Number.isFinite(Number(event.pct))
      ? Math.max(0, Math.min(99, Math.round(Number(event.pct))))
      : (prevStage?.pct ?? 28);
    const nextQuoteKey = String(event.quoteKey || prevStage?.quoteKey || 'connecting').trim();
    const changed = !prevStage
      || prevStage.label !== nextLabel
      || prevStage.status !== nextStatus
      || prevStage.pct !== nextPct;

    liveStage = {
      pct: nextPct,
      label: nextLabel || prevStage?.label || 'Working',
      status: nextStatus || prevStage?.status || 'Working on your link...',
      quoteKey: nextQuoteKey,
    };

    if (!started || !changed) return;
    const elapsed = Date.now() - lastEditAt;
    if (elapsed >= Math.max(0, Number(minEditGapMs) || 0)) {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      inflight = inflight.then(() => renderTick({ force: true }), () => renderTick({ force: true }));
    } else {
      scheduleFlush((Number(minEditGapMs) || 0) - elapsed);
    }
  }

  function start() {
    if (stopped || started) return;
    started = true;
    inflight = renderTick({ force: true });
    timer = setInterval(() => {
      if (!stopped) inflight = inflight.then(() => renderTick(), () => renderTick());
    }, Math.max(1500, intervalMs));
  }

  async function stop() {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    await inflight.catch(() => {});
  }

  return { start, stop, reportStage, update: reportStage };
}

module.exports = {
  MAX_COPY_TEXT_LENGTH,
  QUOTES,
  SITUATIONAL_QUOTES,
  SPINNER_FRAMES,
  PROGRESS_PULSE_FRAMES,
  RESOLVE_STAGES,
  VERIFY_STAGES,
  VANISH_STAGES,
  renderProgressBar,
  renderAnimatedProgressBar,
  pickQuote,
  pickSituationQuote,
  formatFooterBlockquote,
  buildProgressText,
  buildProgressReplyMarkup,
  buildVanishFrames,
  resolveDisplayFilename,
  formatHeadlineLine,
  buildResultCardText,
  buildFailureCardText,
  getDeliverableMirrors,
  buildResultButtons,
  compactServerLabel,
  escapeHtml,
  stripHtmlTags,
  stripMarkupStyles,
  withReplyTo,
  replyWithFallback,
  safeReply,
  splitTelegramChunks,
  safeReplyChunked,
  safeEditMessage,
  createProgressAnimator,
};
