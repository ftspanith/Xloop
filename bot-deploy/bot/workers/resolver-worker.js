'use strict';

const { randomUUID } = require('node:crypto');
const { resolveUrl: defaultResolveUrl, verifyUrl: defaultVerifyUrl } = require('../../resolver');
const { branded } = require('../services/branding');
const {
  buildResultCardText,
  buildFailureCardText,
  buildResultButtons,
  buildProgressText,
  buildProgressReplyMarkup,
  formatHeadlineLine,
  createProgressAnimator,
  stripHtmlTags,
  withReplyTo,
  replyWithFallback,
} = require('../services/ui-progress');
const { AUTO_DELETE_DELAY_MS, createExpiryManager, trackChatMessage } = require('../services/message-expiry');

function persistableMetadata(result) {
  // Do not persist resolvedUrl, signed query strings, cookies, or provider tokens.
  const rawMirrors = Array.isArray(result.mirrors) ? result.mirrors : [];
  const safeMirrors = rawMirrors.slice(0, 5).map(mirror => ({
    optionLabel: String(mirror.optionLabel || mirror.server || 'Verified mirror').slice(0, 120),
    host: String(mirror.host || '').slice(0, 253),
    contentLength: Number(mirror.contentLength) > 0 ? Number(mirror.contentLength) : 0,
    sizeLabel: String(mirror.sizeLabel || '').slice(0, 40),
    speedMbps: Number(mirror.speedMbps) > 0 ? Number(mirror.speedMbps) : 0,
  }));
  const meta = result.releaseMeta || {};
  return {
    provider: String(result.sourceProvider || result.provider || '').slice(0, 80),
    option: String(result.option || '').slice(0, 80),
    optionLabel: String(result.optionLabel || '').slice(0, 120),
    via: String(result.via || '').slice(0, 120),
    host: String(result.host || '').slice(0, 253),
    verified: result.verified === true,
    filename: String(result.filename || '').slice(0, 240),
    contentLength: Number(result.contentLength) > 0 ? Number(result.contentLength) : 0,
    sizeLabel: String(result.sizeLabel || '').slice(0, 40),
    contentType: String(result.contentType || '').slice(0, 120),
    speedMbps: Number(result.speedMbps) > 0 ? Number(result.speedMbps) : 0,
    pagesVisited: Number(result.pagesVisited) || 0,
    candidatesChecked: Number(result.candidatesChecked) || 0,
    releaseMeta: {
      quality: String(meta.quality || '').slice(0, 20),
      codec: String(meta.codec || '').slice(0, 20),
      hdr: String(meta.hdr || '').slice(0, 30),
      audio: String(meta.audio || '').slice(0, 40),
      languages: Array.isArray(meta.languages) ? meta.languages.slice(0, 8).map(v => String(v).slice(0, 30)) : [],
    },
    mirrorCount: safeMirrors.length || (result.verified ? 1 : 0),
    mirrors: safeMirrors,
  };
}

function userFacingFailure(result) {
  if (result.status === 'INTERACTION_REQUIRED' || result.code === 'PROVIDER_INTERACTION_REQUIRED') {
    const base = 'This provider needs its normal verification / Generate Link step. Open the original source link, complete the provider step yourself, then submit the resulting link with /verify URL. Xloop does not bypass CAPTCHA, AdsGate, login, or consent steps.';
    const diagnostics = result.diagnostics && typeof result.diagnostics === 'object' ? result.diagnostics : {};
    if (String(diagnostics.provider || '').toLowerCase() === 'gplinks') {
      const rawStage = String(diagnostics.stage || '').toLowerCase();
      const stageLabel = rawStage === 'fakepe-progress'
        ? 'FakePE progress'
        : rawStage === 'rajcet-handoff'
          ? 'RAJCET handoff'
          : 'GPLinks browser step';
      const steps = Math.max(0, Math.min(20, Number(diagnostics.requiredSteps) || 0));
      const waitSeconds = Math.max(0, Math.min(600, Number(diagnostics.requiredWaitSeconds) || 0));
      const safeHost = String(diagnostics.sourceHost || '').toLowerCase().replace(/[^a-z0-9.-]/g, '').slice(0, 120);
      const details = [
        'GPLinks step: ' + stageLabel + (safeHost ? ' (' + safeHost + ')' : '') + '.',
        ...(steps ? [steps + ' steps · about ' + waitSeconds + ' seconds of provider countdown.'] : []),
        'Timer is not skipped; nonce and cookie values are not shown.',
      ];
      return base + '\n\n' + details.join(' ');
    }
    return base;
  }
  if (result.code === 'UNSUPPORTED_SOURCE_HOST') {
    return 'This link host is not connected to an Xloop resolver yet. If this is already a final/generated download link, submit it with /verify URL.';
  }
  if (result.code === 'REQUEST_TIMEOUT') return 'Link check timed out. Please try again later.';
  if (result.code === 'INVALID_URL') return 'The submitted URL is invalid.';
  return result.message || 'No verified direct download link was found for this source.';
}

function formatDeliveryDetails(result, metadata) {
  return buildResultCardText(result, metadata);
}

function createResolverWorker({
  db,
  bot,
  resolve = defaultResolveUrl,
  verify = defaultVerifyUrl,
  reportError = null,
  pollIntervalMs = 1500,
  leaseMs = 5 * 60 * 1000,
  concurrency = 1,
  autoDeleteDelayMs = AUTO_DELETE_DELAY_MS,
  allowBrowser = true,
  persistenceOnlyExpiry = false,
  onBrowserDeferred = null,
} = {}) {
  if (!db || !bot) throw new TypeError('Resolver worker requires db and bot.');

  const workerId = randomUUID();
  const controllers = new Set();
  const waiters = new Set();
  const expiryManager = createExpiryManager({
    db,
    bot,
    delayMs: autoDeleteDelayMs,
    persistenceOnly: persistenceOnlyExpiry,
  });
  let started = false;
  let stopped = false;
  let loops = [];

  function waitNextPoll(ms) {
    return new Promise(resolveWait => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        resolveWait();
      };
      const timer = setTimeout(done, ms);
      waiters.add(done);
    });
  }

  function poke() {
    for (const wake of [...waiters]) wake();
  }

  async function claimNext() {
    const now = new Date();
    const filter = {
      ...(allowBrowser ? {} : { workerTarget: { $ne: 'render' } }),
      $or: [
        { status: 'pending' },
        { status: 'processing', lockUntil: { $lt: now } },
      ],
    };
    const claimed = await db.collection('queue').findOneAndUpdate(
      filter,
      {
        $set: {
          status: 'processing',
          workerId,
          lockedAt: now,
          lockUntil: new Date(now.getTime() + leaseMs),
          updatedAt: now,
        },
        $inc: { attempts: 1 },
      },
      { sort: { priority: -1, createdAt: 1 }, returnDocument: 'after' }
    );
    // MongoDB driver versions differ: older releases wrap the document in .value.
    return claimed && Object.prototype.hasOwnProperty.call(claimed, 'value')
      ? claimed.value
      : claimed;
  }

  async function updateJob(jobId, set) {
    await db.collection('jobs').updateOne(
      { jobId },
      { $set: { ...set, updatedAt: new Date() } }
    );
  }

  async function updateQueue(jobId, set) {
    await db.collection('queue').updateOne(
      { jobId, workerId },
      { $set: { ...set, updatedAt: new Date() }, $unset: { lockUntil: '', lockedAt: '' } }
    );
  }

  async function deliverCard(job, text, replyMarkupVariants, { parseMode } = {}) {
    const targetChatId = job.chatId || job.telegramId;
    const messageId = job.statusMessageId;
    const variants = Array.isArray(replyMarkupVariants) && replyMarkupVariants.length
      ? replyMarkupVariants
      : [undefined];

    const attempts = parseMode
      ? [{ body: text, mode: parseMode }, { body: stripHtmlTags(text), mode: undefined }]
      : [{ body: text, mode: undefined }];

    for (const { body, mode } of attempts) {
      if (targetChatId && messageId && typeof bot.telegram.editMessageText === 'function') {
        let shouldRetryPlainEdit = false;
        for (const reply_markup of variants) {
          try {
            const edited = await bot.telegram.editMessageText(targetChatId, messageId, undefined, body, {
              disable_web_page_preview: true,
              ...(mode ? { parse_mode: mode } : {}),
              ...(reply_markup ? { reply_markup } : {}),
            });
            return {
              status: 'sent',
              chatId: targetChatId,
              messageId: Number(edited?.message_id || messageId) || null,
            };
          } catch (error) {
            const msg = String(error?.response?.description || error?.message || '');
            if (/message is not modified/i.test(msg)) {
              return { status: 'sent', chatId: targetChatId, messageId: Number(messageId) || null };
            }
            if (mode && /can't parse entities|unsupported/i.test(msg)) {
              shouldRetryPlainEdit = true;
              break;
            }
            if (/400|style|copy_text|reply_markup|inline_keyboard/i.test(msg)) continue;
            break;
          }
        }
        if (shouldRetryPlainEdit) continue;
      }

      let shouldRetryPlainSend = false;
      for (const reply_markup of variants) {
        try {
          const sendOpts = withReplyTo(job.sourceMessageId, {
            disable_web_page_preview: true,
            ...(mode ? { parse_mode: mode } : {}),
            ...(reply_markup ? { reply_markup } : {}),
          });
          const sent = await replyWithFallback(
            opts => bot.telegram.sendMessage(targetChatId, body, opts),
            sendOpts
          );
          return {
            status: 'sent',
            chatId: targetChatId,
            messageId: Number(sent?.message_id) || null,
          };
        } catch (error) {
          const msg = String(error?.response?.description || error?.message || '');
          if (mode && /can't parse entities|unsupported/i.test(msg)) {
            shouldRetryPlainSend = true;
            break;
          }
          if (/400|style|copy_text|reply_markup|inline_keyboard/i.test(msg)) continue;
          return {
            status: `failed: ${String(error?.code || error?.message || 'telegram_error').slice(0, 120)}`,
            chatId: targetChatId,
            messageId: null,
          };
        }
      }
      if (!shouldRetryPlainSend) break;
    }

    return { status: 'failed: telegram_button_fallback_exhausted', chatId: targetChatId, messageId: null };
  }

  async function notifyFailure(job, result) {
    const situation = (result.status === 'INTERACTION_REQUIRED' || result.code === 'PROVIDER_INTERACTION_REQUIRED')
      ? 'interaction_required'
      : result.code === 'UNSUPPORTED_SOURCE_HOST'
        ? 'unsupported'
        : 'failed';
    const quoteSeed = [...String(job.jobId || job.sourceUrl || '')]
      .reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const text = buildFailureCardText({
      reason: userFacingFailure(result),
      situation,
      quoteIndex: quoteSeed,
      itemLabel: job.batchLabel || '',
    });
    const providerButton = /^https:\/\//i.test(String(job.sourceUrl || ''))
      ? [{ inline_keyboard: [[{ text: 'Open Original Link', style: 'primary', url: job.sourceUrl }]] }, { inline_keyboard: [[{ text: 'Open Original Link', url: job.sourceUrl }]] }]
      : [undefined];
    const delivery = await deliverCard(job, text, providerButton, { parseMode: 'HTML' });
    return delivery.status;
  }

  async function processJob(job) {
    const controller = new AbortController();
    controllers.add(controller);
    const startedAt = Date.now();
    const jobId = job.jobId;
    const animator = createProgressAnimator({
      bot,
      chatId: job.chatId || job.telegramId,
      messageId: job.statusMessageId,
      jobId,
      mode: job.mode === 'verify' ? 'verify' : 'resolve',
      itemLabel: job.batchLabel || '',
    });

    try {
      await updateJob(jobId, { status: 'resolving', startedAt: new Date() });
      animator.start();

      const runner = job.mode === 'verify' ? verify : resolve;
      const result = await runner(job.sourceUrl, {
        signal: controller.signal,
        telegramId: job.telegramId,
        db,
        allowBrowser,
        onProgress: event => animator.reportStage(event),
      });
      const durationMs = Date.now() - startedAt;

      await animator.stop();

      if (!allowBrowser && result?.code === 'BROWSER_WORKER_REQUIRED') {
        await db.collection('queue').updateOne(
          { jobId, workerId },
          {
            $set: { status: 'pending', workerTarget: 'render', updatedAt: new Date() },
            $unset: { lockUntil: '', lockedAt: '', workerId: '' },
          }
        );
        await updateJob(jobId, {
          status: 'queued',
          workerTarget: 'render',
          deferredReason: 'browser-required',
        });
        if (job.chatId && job.statusMessageId && typeof bot?.telegram?.editMessageText === 'function') {
          let shortHost = 'shortlink';
          try { shortHost = new URL(job.sourceUrl).hostname; } catch {}
          const handoffSeed = [...String(jobId || '')].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
          const handoffText = buildProgressText({
            mode: job.mode === 'verify' ? 'verify' : 'resolve',
            stageIndex: 1,
            frameIndex: 2,
            jobCount: 1,
            quoteIndex: handoffSeed,
            itemLabel: job.batchLabel
              ? `${job.batchLabel} · Cloud Chrome`
              : `${shortHost} · Cloud Chrome`,
            stageOverride: {
              pct: 38,
              label: 'Cloud Chrome',
              status: `Opening ${shortHost} in Chrome to handle the timer & get your link...`,
              quoteKey: 'chrome_handoff',
            },
          });
          const handoffMarkup = buildProgressReplyMarkup([jobId], { includeStyles: true });
          await bot.telegram.editMessageText(
            job.chatId,
            job.statusMessageId,
            undefined,
            handoffText,
            {
              parse_mode: 'HTML',
              disable_web_page_preview: true,
              ...(handoffMarkup ? { reply_markup: handoffMarkup } : {}),
            }
          ).catch(() => {});
        }
        if (typeof onBrowserDeferred === 'function') {
          await Promise.resolve(onBrowserDeferred(job)).catch(() => {});
        }
        return;
      }

      if (result.status === 'SUCCESS' && result.verified === true && typeof result.resolvedUrl === 'string' && /^https:\/\//i.test(result.resolvedUrl)) {
        const metadata = persistableMetadata(result);
        const autoDeleteSeconds = autoDeleteDelayMs > 0 && (bot?.telegram?.deleteMessage || bot?.telegram?.deleteMessages)
          ? Math.max(1, Math.round(autoDeleteDelayMs / 1000))
          : 0;
        const text = buildResultCardText(result, { ...metadata, autoDeleteSeconds });
        const replyMarkupVariants = [
          buildResultButtons(result, { includeStyles: true, includeCopyText: true }),
          buildResultButtons(result, { includeStyles: false, includeCopyText: true }),
          buildResultButtons(result, { includeStyles: false, includeCopyText: false }),
        ];

        const delivery = await deliverCard(job, text, replyMarkupVariants, { parseMode: 'HTML' });
        const deliveryStatus = delivery.status;
        if (deliveryStatus === 'sent') {
          if (delivery.messageId) {
            void trackChatMessage(db, delivery.chatId, delivery.messageId, job.telegramId);
          }
          if (autoDeleteSeconds > 0) {
            await expiryManager.scheduleDeletion({
              chatId: delivery.chatId,
              messageIds: [job.statusMessageId, delivery.messageId],
              telegramId: job.telegramId,
              vanishMessageId: delivery.messageId,
              headline: formatHeadlineLine(result, metadata),
            });
          }
        }

        await updateJob(jobId, {
          status: deliveryStatus.startsWith('sent') ? 'resolved' : 'resolved_delivery_failed',
          result: metadata,
          deliveryStatus,
          durationMs,
          completedAt: new Date(),
        });
        await updateQueue(jobId, { status: 'completed', deliveryStatus, completedAt: new Date() });
        return;
      }

      if (stopped && controller.signal.aborted) {
        await updateJob(jobId, { status: 'cancelled', completedAt: new Date() });
        await updateQueue(jobId, { status: 'cancelled', completedAt: new Date() });
        return;
      }

      const isInteraction = result.status === 'INTERACTION_REQUIRED';
      const deliveryStatus = await notifyFailure(job, result);
      await updateJob(jobId, {
        status: isInteraction ? 'interaction_required' : 'failed',
        errorCode: String(result.code || 'RESOLVER_ERROR').slice(0, 100),
        errorMessage: userFacingFailure(result).slice(0, 500),
        ...(result.diagnostics && typeof result.diagnostics === 'object' ? { diagnostics: result.diagnostics } : {}),
        deliveryStatus,
        durationMs,
        completedAt: new Date(),
      });
      await updateQueue(jobId, { status: isInteraction ? 'interaction_required' : 'failed', deliveryStatus, completedAt: new Date() });
    } catch (error) {
      await animator.stop();
      const safeCode = String(error?.code || 'WORKER_ERROR').slice(0, 100);
      const safeMessage = userFacingFailure({ code: safeCode, message: 'The resolver worker encountered an internal error.' });
      try {
        await updateJob(jobId, {
          status: 'failed',
          errorCode: safeCode,
          errorMessage: safeMessage.slice(0, 500),
          completedAt: new Date(),
        });
        await updateQueue(jobId, { status: 'failed', errorCode: safeCode, completedAt: new Date() });
      } catch (dbError) {
        console.error('Resolver worker could not update job state:', dbError.message);
      }
      if (reportError) {
        try {
          await reportError({ db, bot, error, context: { stage: 'resolver-worker', jobId } });
        } catch (reportFailure) {
          console.error('Resolver worker error report failed:', reportFailure.message);
        }
      }
      try {
        await deliverCard(job, branded(`Could not process this request (${safeCode}). Please try again later.`), [undefined]);
      } catch { /* A blocked bot chat must not stop the queue worker. */ }
    } finally {
      await animator.stop().catch(() => {});
      controllers.delete(controller);
    }
  }

  async function processNext() {
    await expiryManager.sweepDue().catch(() => {});
    const job = await claimNext();
    if (!job) return false;
    await processJob(job);
    return true;
  }

  async function loop() {
    while (!stopped) {
      try {
        const processed = await processNext();
        if (!processed && !stopped) await waitNextPoll(pollIntervalMs);
      } catch (error) {
        console.error('Resolver worker loop error:', error.message);
        if (reportError) {
          try {
            await reportError({ db, bot, error, context: { stage: 'resolver-worker-loop' } });
          } catch { /* Keep polling even if alert persistence fails. */ }
        }
        if (!stopped) await waitNextPoll(Math.max(pollIntervalMs, 3000));
      }
    }
  }

  function start() {
    if (started) return;
    started = true;
    stopped = false;
    const count = Math.max(1, Math.min(4, Number(concurrency) || 1));
    loops = Array.from({ length: count }, () => loop());
    console.log(`Resolver worker started (${count} worker${count === 1 ? '' : 's'}).`);
  }

  async function stop() {
    stopped = true;
    expiryManager.stop();
    poke();
    for (const controller of controllers) controller.abort();
    await Promise.allSettled(loops);
    loops = [];
    started = false;
  }

  return { start, stop, processNext, poke };
}

module.exports = {
  createResolverWorker,
  persistableMetadata,
  userFacingFailure,
  formatDeliveryDetails,
};
