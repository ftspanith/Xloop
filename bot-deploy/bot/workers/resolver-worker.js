'use strict';

const { randomUUID } = require('node:crypto');
const { resolveUrl: defaultResolveUrl, verifyUrl: defaultVerifyUrl } = require('../../resolver');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function formatMirrorTag(mirror) {
  const parts = [];
  if (Number(mirror.speedMbps) > 0) parts.push(`${Number(mirror.speedMbps).toFixed(2)} Mbps`);
  if (mirror.sizeLabel) parts.push(mirror.sizeLabel);
  return parts.length ? ` (${parts.join(' | ')})` : '';
}

function formatDeliveryDetails(result, metadata) {
  const lines = ['✅ Xloop verified a download link.'];
  if (metadata.filename) lines.push(`File: ${metadata.filename}`);
  else if (result.pageTitle) lines.push(`Title: ${String(result.pageTitle).slice(0, 180)}`);
  if (metadata.sizeLabel) lines.push(`Size: ${metadata.sizeLabel}`);

  const meta = metadata.releaseMeta || {};
  const formatParts = [
    meta.quality,
    meta.codec,
    meta.hdr,
    meta.audio,
    Array.isArray(meta.languages) && meta.languages.length ? meta.languages.join(', ') : '',
  ].filter(Boolean);
  if (formatParts.length) lines.push(`Format: ${formatParts.join(' • ')}`);

  lines.push(`Provider: ${metadata.provider || 'Unknown'}`);
  lines.push(`Option: ${metadata.optionLabel || metadata.option || 'Verified mirror'}`);
  lines.push(`Speed sample: ${metadata.speedMbps ? `${metadata.speedMbps.toFixed(2)} Mbps` : 'Not available'}`);

  const altMirrors = (Array.isArray(result.mirrors) ? result.mirrors : [])
    .filter(item => item && typeof item.resolvedUrl === 'string' && /^https:\/\//i.test(item.resolvedUrl) && item.resolvedUrl !== result.resolvedUrl)
    .slice(0, 4);
  if (altMirrors.length) {
    lines.push('');
    lines.push('Other verified mirrors:');
    for (const mirror of altMirrors) {
      const label = mirror.server || mirror.optionLabel || mirror.host || 'Verified mirror';
      lines.push(`• ${label}${formatMirrorTag(mirror)}\n${mirror.resolvedUrl}`);
    }
  }

  return lines.join('\n');
}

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
    return 'This provider needs its normal verification / Generate Link step. Open the original source link, complete the provider step yourself, then submit the resulting link with /verify URL. Xloop does not bypass CAPTCHA, AdsGate, login, or consent steps.';
  }
  if (result.code === 'UNSUPPORTED_SOURCE_HOST') {
    return 'This link host is not connected to an Xloop resolver yet. If this is already a final/generated download link, submit it with /verify URL.';
  }
  if (result.code === 'REQUEST_TIMEOUT') return 'Link check timed out. Please try again later.';
  if (result.code === 'INVALID_URL') return 'The submitted URL is invalid.';
  return result.message || 'No verified direct download link was found for this source.';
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
} = {}) {
  if (!db || !bot) throw new TypeError('Resolver worker requires db and bot.');

  const workerId = randomUUID();
  const controllers = new Set();
  const waiters = new Set();
  let started = false;
  let stopped = false;
  let loops = [];

  function waitNextPoll(ms) {
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        resolve();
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
    const claimed = await db.collection('queue').findOneAndUpdate(
      {
        $or: [
          { status: 'pending' },
          { status: 'processing', lockUntil: { $lt: now } },
        ],
      },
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

  async function notifyFailure(job, result) {
    try {
      await bot.telegram.sendMessage(job.telegramId, `Xloop could not resolve this link.\n\n${userFacingFailure(result)}`, {
        disable_web_page_preview: true,
      });
      return 'sent';
    } catch (error) {
      return `failed: ${String(error?.code || error?.message || 'telegram_error').slice(0, 120)}`;
    }
  }

  async function sendInChunks(telegramId, text) {
    const payload = String(text || '');
    for (let offset = 0; offset < payload.length; offset += 3800) {
      await bot.telegram.sendMessage(telegramId, payload.slice(offset, offset + 3800), {
        disable_web_page_preview: true,
      });
    }
  }

  async function processJob(job) {
    const controller = new AbortController();
    controllers.add(controller);
    const startedAt = Date.now();
    const jobId = job.jobId;

    try {
      await updateJob(jobId, { status: 'resolving', startedAt: new Date() });
      const runner = job.mode === 'verify' ? verify : resolve;
      const result = await runner(job.sourceUrl, { signal: controller.signal });
      const durationMs = Date.now() - startedAt;

      if (result.status === 'SUCCESS' && result.verified === true && typeof result.resolvedUrl === 'string' && /^https:\/\//i.test(result.resolvedUrl)) {
        const metadata = persistableMetadata(result);
        let deliveryStatus = 'sent';
        try {
          // Deliver the one-time destination first; never write it to MongoDB.
          await bot.telegram.sendMessage(job.telegramId, result.resolvedUrl, { disable_web_page_preview: true });
          try {
            await sendInChunks(job.telegramId, formatDeliveryDetails(result, metadata));
          } catch {
            deliveryStatus = 'sent_link_only';
          }
        } catch (error) {
          deliveryStatus = `failed: ${String(error?.code || error?.message || 'telegram_error').slice(0, 120)}`;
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
        deliveryStatus,
        durationMs,
        completedAt: new Date(),
      });
      await updateQueue(jobId, { status: isInteraction ? 'interaction_required' : 'failed', deliveryStatus, completedAt: new Date() });
    } catch (error) {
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
        await bot.telegram.sendMessage(job.telegramId, `Xloop could not process this request (${safeCode}). Please try again later.`);
      } catch { /* A blocked bot chat must not stop the queue worker. */ }
    } finally {
      controllers.delete(controller);
    }
  }

  async function processNext() {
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
