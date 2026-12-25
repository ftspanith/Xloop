'use strict';

const { FOOTER, branded } = require('./branding');

const MAX_COPY_TEXT_LENGTH = 256;
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const PROGRESS_PULSE_FRAMES = Object.freeze(['▸', '◆', '◇', '▹']);

const QUOTES = Object.freeze([
  'Good things take a second, great speeds take two.',
  'Scanning every mirror so you only get the fastest lane.',
  'Zero ads, zero clutter — straight to the file.',
  'Quality matters: checking headers before you click download.',
  'Real speed is measured, never guessed.',
  'Hunting down the cleanest direct CDN route for you...',
  'Every mirror tested, only verified links delivered.',
]);

const RESOLVE_STAGES = Object.freeze([
  { pct: 15, label: 'Queued', status: 'Warming up resolver engines...' },
  { pct: 32, label: 'Connecting', status: 'Following provider redirects & metadata...' },
  { pct: 55, label: 'Scanning', status: 'Discovering Cloud, Instant, Index & server mirrors...' },
  { pct: 76, label: 'Speed Test', status: 'Benchmarking mirrors for fastest download speed...' },
  { pct: 92, label: 'Verifying', status: 'Verifying direct file headers & range support...' },
]);

const VERIFY_STAGES = Object.freeze([
  { pct: 20, label: 'Queued', status: 'Preparing direct file verification...' },
  { pct: 55, label: 'Probing', status: 'Checking SSL, redirects & binary file headers...' },
  { pct: 85, label: 'Verifying', status: 'Confirming filename, size & transfer speed...' },
]);

const VANISH_STAGES = Object.freeze([
  { pct: 80, label: 'Vanishing', trail: '▓▓▓▓▓▓▓▓░░', note: 'Links cleared automatically for privacy.' },
  { pct: 50, label: 'Fading', trail: '▓▒░ · · · ░▒▓', note: 'Closing download session...' },
  { pct: 20, label: 'Dissolving', trail: '░ · . · . · ░', note: 'Removing message from chat...' },
  { pct: 0, label: 'Vanished', trail: '· . . ·', note: '' },
]);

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
        `<blockquote><i>${escapeHtml(stage.note)}</i>\n<b>${escapeHtml(FOOTER)}</b></blockquote>`,
      ].join('\n');
    }
    return [
      '<b>Xloop Link Expired</b>',
      '',
      `<code>${escapeHtml(bar)}</code> • <b>${escapeHtml(stage.label)}...</b>`,
      `<i>${stage.trail}</i>`,
      '',
      `<blockquote><i>${escapeHtml(stage.note)}</i>\n<b>${escapeHtml(FOOTER)}</b></blockquote>`,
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

function pickQuote(seed = 0) {
  const index = Math.abs(Number(seed) || 0) % QUOTES.length;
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
} = {}) {
  const stages = mode === 'verify' ? VERIFY_STAGES : RESOLVE_STAGES;
  const stage = stages[Math.max(0, Math.min(stages.length - 1, stageIndex))];
  const spinner = SPINNER_FRAMES[Math.abs(frameIndex) % SPINNER_FRAMES.length];
  const bar = renderProgressBar(stage.pct);
  const title = mode === 'verify' ? 'Xloop Link Verifier' : 'Xloop Link Resolver';
  const quote = pickQuote(quoteIndex);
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
    `<blockquote><i>“${escapeHtml(quote)}”</i>\n<b>${escapeHtml(FOOTER)}</b></blockquote>`,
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
  const quote = pickQuote(Number.isInteger(metadata.quoteIndex) ? metadata.quoteIndex : quoteSeed);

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

    const footerLine = Number(metadata.autoDeleteSeconds) > 0
      ? `<i>Auto-deletes in ${Math.round(Number(metadata.autoDeleteSeconds))}s</i> • <b>${escapeHtml(FOOTER)}</b>`
      : `<b>${escapeHtml(FOOTER)}</b>`;
    const quoteFooter = `<blockquote><i>“${escapeHtml(quote)}”</i>\n${footerLine}</blockquote>`;
    return [...headerLines, ...branchLines, '', quoteFooter].join('\n');
  };

  for (let count = allMirrors.length; count >= 1; count -= 1) {
    const candidate = formatTree(allMirrors.slice(0, count));
    if (candidate.length <= 4000) return candidate;
  }

  // Extremely rare ultra-long URLs: omit inline hrefs so HTML tags never get sliced mid-tag.
  const fallbackFooter = Number(metadata.autoDeleteSeconds) > 0
    ? `<i>Auto-deletes in ${Math.round(Number(metadata.autoDeleteSeconds))}s</i> • <b>${escapeHtml(FOOTER)}</b>`
    : `<b>${escapeHtml(FOOTER)}</b>`;
  const minimal = [
    `<b>┌ Filename :</b> <code>${escapeHtml(headline)}</code>`,
    '<b>│</b>',
    '<b>└ Download Link :</b> <i>Use button below</i>',
    '',
    `<blockquote><i>“${escapeHtml(quote)}”</i>\n${fallbackFooter}</blockquote>`,
  ].join('\n');
  return minimal.slice(0, 4000);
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
  intervalMs = 2600,
  itemLabel = '',
} = {}) {
  if (!bot?.telegram?.editMessageText || !chatId || !messageId) {
    return { start() {}, async stop() {} };
  }

  let timer = null;
  let stopped = false;
  let tick = 0;
  let includeStyles = true;
  let inflight = Promise.resolve();
  const seed = [...String(jobId || '')].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);

  const stages = mode === 'verify' ? VERIFY_STAGES : RESOLVE_STAGES;

  async function renderTick() {
    if (stopped) return;
    tick += 1;
    const stageIndex = Math.min(stages.length - 1, Math.max(1, tick));
    const text = buildProgressText({
      mode,
      stageIndex,
      frameIndex: tick,
      jobCount: 1,
      jobIds: [jobId],
      quoteIndex: seed + Math.floor(tick / 2),
      itemLabel,
    });
    const reply_markup = buildProgressReplyMarkup([jobId], { includeStyles });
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

  function start() {
    if (stopped || timer) return;
    inflight = renderTick();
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
    await inflight.catch(() => {});
  }

  return { start, stop };
}

module.exports = {
  MAX_COPY_TEXT_LENGTH,
  QUOTES,
  SPINNER_FRAMES,
  PROGRESS_PULSE_FRAMES,
  RESOLVE_STAGES,
  VERIFY_STAGES,
  VANISH_STAGES,
  renderProgressBar,
  renderAnimatedProgressBar,
  pickQuote,
  buildProgressText,
  buildProgressReplyMarkup,
  buildVanishFrames,
  resolveDisplayFilename,
  formatHeadlineLine,
  buildResultCardText,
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
