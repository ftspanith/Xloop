'use strict';

const { branded } = require('./branding');

const MAX_COPY_TEXT_LENGTH = 256;
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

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

function renderProgressBar(percent, width = 10) {
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const filled = Math.round((clamped / 100) * width);
  return `[${'▓'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}] ${clamped}%`;
}

function pickQuote(seed = 0) {
  const index = Math.abs(Number(seed) || 0) % QUOTES.length;
  return QUOTES[index];
}

function buildProgressText({
  mode = 'resolve',
  stageIndex = 0,
  frameIndex = 0,
  jobCount = 1,
  jobIds = [],
  quoteIndex = 0,
} = {}) {
  const stages = mode === 'verify' ? VERIFY_STAGES : RESOLVE_STAGES;
  const stage = stages[Math.max(0, Math.min(stages.length - 1, stageIndex))];
  const spinner = SPINNER_FRAMES[Math.abs(frameIndex) % SPINNER_FRAMES.length];
  const bar = renderProgressBar(stage.pct);
  const title = mode === 'verify' ? '🛡️ Xloop Link Verifier' : '⚡ Xloop Link Resolver';
  const quote = pickQuote(quoteIndex);
  const jobLine = jobCount > 1
    ? `Jobs: ${jobCount} queued`
    : (jobIds[0] ? `Job: #${String(jobIds[0]).slice(0, 8)}` : '');

  const lines = [
    title,
    '',
    `${spinner} ${bar} • ${stage.label}`,
    `${stage.status}`,
    '',
    `“${quote}”`,
    ...(jobLine ? ['', jobLine] : []),
  ];
  return branded(lines.join('\n'));
}

function buildProgressReplyMarkup(jobIds = [], { includeStyles = true } = {}) {
  if (!Array.isArray(jobIds) || jobIds.length !== 1 || !jobIds[0]) return undefined;
  return {
    inline_keyboard: [[
      {
        text: '✖ Cancel',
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

async function safeReply(ctx, text, replyMarkupOrRows, extra = {}) {
  const reply_markup = normalizeInlineKeyboard(replyMarkupOrRows);
  try {
    return await ctx.reply(text, { ...extra, ...(reply_markup ? { reply_markup } : {}) });
  } catch (error) {
    if (reply_markup && isStyleOrMarkupError(error)) {
      const stripped = stripMarkupStyles(reply_markup);
      return ctx.reply(text, { ...extra, ...(stripped ? { reply_markup: stripped } : {}) });
    }
    throw error;
  }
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
  return size ? `🎬 ${filename} [${size}]` : `🎬 ${filename}`;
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

  const infoParts = [];
  if (metadata.provider) infoParts.push(`Provider: ${metadata.provider}`);
  const optionName = metadata.optionLabel || metadata.option;
  if (optionName) infoParts.push(`Server: ${optionName}`);
  if (Number(metadata.speedMbps) > 0) infoParts.push(`Speed: ${Number(metadata.speedMbps).toFixed(2)} Mbps`);

  const lines = [headline];
  if (formatParts.length) lines.push(`🎞 ${formatParts.join(' • ')}`);
  if (infoParts.length) lines.push(`⚡ ${infoParts.join(' | ')}`);

  const mirrors = getDeliverableMirrors(result);
  if (mirrors.length > 1) {
    lines.push(`🪞 ${mirrors.length} verified mirrors ready below`);
  }

  const hasLongUrl = mirrors.some(item => item.resolvedUrl.length > MAX_COPY_TEXT_LENGTH);
  if (hasLongUrl) {
    lines.push('');
    lines.push('Long signed link(s) (tap to copy):');
    for (const item of mirrors) {
      if (item.resolvedUrl.length > MAX_COPY_TEXT_LENGTH) {
        lines.push(`${item.label}: ${item.resolvedUrl}`);
      }
    }
  }

  return branded(lines.join('\n')).slice(0, 4000);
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
    list.push({
      resolvedUrl: url,
      label: speed ? `${baseLabel} (${speed})` : baseLabel,
      shortLabel: baseLabel.slice(0, 24),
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
    const copyText = index === 0 ? '📋 Copy Link' : `📋 Copy ${index + 1}`;
    const downloadText = index === 0
      ? '⬇️ Download'
      : `⬇️ ${mirror.shortLabel}${mirror.speedMbps > 0 ? ` • ${mirror.speedMbps.toFixed(0)}M` : ''}`;

    if (copyAllowed) {
      row.push({
        text: copyText,
        ...(includeStyles ? { style: 'primary' } : {}),
        copy_text: { text: mirror.resolvedUrl },
      });
    }

    row.push({
      text: downloadText.slice(0, 48),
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
    });
    const reply_markup = buildProgressReplyMarkup([jobId], { includeStyles });
    try {
      await bot.telegram.editMessageText(chatId, messageId, undefined, text, {
        disable_web_page_preview: true,
        ...(reply_markup ? { reply_markup } : {}),
      });
    } catch (error) {
      if (includeStyles && isStyleOrMarkupError(error)) {
        includeStyles = false;
        const fallbackMarkup = buildProgressReplyMarkup([jobId], { includeStyles: false });
        try {
          await bot.telegram.editMessageText(chatId, messageId, undefined, text, {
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
  RESOLVE_STAGES,
  VERIFY_STAGES,
  renderProgressBar,
  pickQuote,
  buildProgressText,
  buildProgressReplyMarkup,
  resolveDisplayFilename,
  formatHeadlineLine,
  buildResultCardText,
  getDeliverableMirrors,
  buildResultButtons,
  stripMarkupStyles,
  safeReply,
  safeEditMessage,
  createProgressAnimator,
};
