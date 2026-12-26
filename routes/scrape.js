/**
 * /api/scrape — Telegram Scraper API
 * Runs scrape.js as a child process and streams stdout via SSE
 * Also handles channel list for the picker UI
 */

const express  = require('express');
const router   = express.Router();
const { spawn } = require('child_process');
const path     = require('path');
const fs       = require('fs');
const auth     = require('../middleware/auth');
const {
  getUploadGeneration,
  abortUploads,
  isUploadGenerationCurrent,
} = require('../utils/upload-control');
const { analyzeVariantSet, rankVariantsForDisplay } = require('../utils/variant-intelligence');
const { formatMediaSize } = require('../utils/telegram-media');
const {
  isAllowedTelegramDownloadUrl,
  normalizeTelegramUrl,
  telegramMessageText,
} = require('../utils/telegram-ingestion');
const { buildMissingMetadataUpdate } = require('../utils/extractedLinkMerge');
const { normalizeDownloadUrl, isJunkDownloadUrl } = require('../utils/link-normalization');
const { isGdflixPackUrl, expandGdflixPackLink } = require('../utils/gdflix-pack-import');
const { cleanEntries, cleanRawText } = require('../utils/filenameCleaner');
const {
  classifyUrl,
  normalizeQuality,
  extractSize,
  sanitizeExtractedSize,
  detectCodec,
  detectHDR,
  extractAudio,
  detectSource,
  detectContainer,
  detectBitDepth,
  detectAudioChannels,
  detectAllLanguages,
  classifyLanguages,
  detectReleaseMetadata,
  extractMediaMetadata,
  extractYear,
  extractSeasonEpisode,
  detectSeasonPack,
  parseMessageBlock,
  splitMultiTitleMessage,
  isJunkTitle,
  isGenericTitleCandidate,
  cleanTitleForApi,
  normalizeReleaseFilename,
} = require('../utils/parser');

function safeNum(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Normalize and enrich an incoming link submitted to /save-extracted so both
 * CLI/Termux extractors and lighter browser uploaders store identical metadata.
 */
function enrichSubmittedLink(rawEntry, sourceAccountOverride = '', batchId = '') {
  if (!rawEntry || typeof rawEntry !== 'object') return null;
  const normalizedUrl = normalizeTelegramUrl(rawEntry.url);
  if (!normalizedUrl || !isAllowedTelegramDownloadUrl(normalizedUrl)) return null;

  const host = classifyUrl(normalizedUrl);
  const filename = normalizeReleaseFilename(String(rawEntry.filename || rawEntry.mediaFileName || '').trim());
  const title = String(rawEntry.title || '').trim();
  const rawTitle = String(rawEntry.rawTitle || title).trim();
  const contextText = [filename, rawTitle, title].filter(Boolean).join(' ');

  const se = filename ? extractSeasonEpisode(filename) : { season: null, episode: null };
  const seasonPackMeta = detectSeasonPack(contextText);
  const releaseMeta = contextText ? detectReleaseMetadata(contextText) : { isRepack: false, releaseType: 'Original' };
  const mediaMeta = contextText ? extractMediaMetadata(contextText) : {};

  const parsedQuality = filename ? normalizeQuality(filename) : 'HD';
  const quality = (rawEntry.quality && rawEntry.quality !== 'HD')
    ? rawEntry.quality
    : (parsedQuality !== 'HD' ? parsedQuality : (rawEntry.quality || normalizeQuality(contextText) || 'HD'));

  const detectedLangs = detectAllLanguages(contextText);
  const langInfo = classifyLanguages(rawEntry.language || detectedLangs, contextText);
  const language = String(rawEntry.language || '').trim()
    || (langInfo.languages.length ? langInfo.languages.join(', ') : langInfo.languageType || '');

  const isRepack = !!rawEntry.isRepack || /repack|rerip/i.test(String(rawEntry.releaseType || '')) || !!releaseMeta.isRepack;
  const releaseType = isRepack
    ? 'Repack'
    : (rawEntry.releaseType || releaseMeta.releaseType || 'Original');

  const audioTracks = Array.isArray(rawEntry.audioTracks)
    ? rawEntry.audioTracks
      .slice(0, 8)
      .filter(track => track && typeof track.codec === 'string' && track.codec.trim())
      .map(track => ({
        codec: track.codec.trim().slice(0, 80),
        channels: typeof track.channels === 'string' ? track.channels.slice(0, 40) : '',
        language: typeof track.language === 'string' ? track.language.slice(0, 80) : '',
      }))
    : [];

  const fileYear = safeNum(rawEntry.fileYear) ?? (filename ? extractYear([filename]) : null);
  const season = safeNum(rawEntry.season) ?? se.season ?? seasonPackMeta.seasonStart ?? null;
  const episode = safeNum(rawEntry.episode) ?? se.episode ?? null;
  const isSeasonPack = !!rawEntry.isSeasonPack || !!seasonPackMeta.isSeasonPack;
  const isSeries = !!(rawEntry.isSeries || rawEntry.contentType === 'series' || rawEntry.contentType === 'anime' || season != null || isSeasonPack);
  const resolvedSourceAccount = sourceAccountOverride
    || (['1', '2'].includes(String(rawEntry.sourceAccount)) ? String(rawEntry.sourceAccount) : '');

  return {
    ...rawEntry,
    url: normalizedUrl,
    host,
    title: title || cleanTitleForApi(filename) || '',
    rawTitle,
    sourceChannelId: safeNum(rawEntry.sourceChannelId),
    sourceChannelIds: Array.isArray(rawEntry.sourceChannelIds)
      ? [...new Set(rawEntry.sourceChannelIds.map(safeNum).filter(value => Number.isSafeInteger(value) && value > 0))].slice(0, 20)
      : (safeNum(rawEntry.sourceChannelId) > 0 ? [safeNum(rawEntry.sourceChannelId)] : []),
    sourceChannelTitle: String(rawEntry.sourceChannelTitle || '').trim().slice(0, 160),
    sourceMessageIds: Array.isArray(rawEntry.sourceMessageIds)
      ? [...new Set(rawEntry.sourceMessageIds.map(safeNum).filter(value => Number.isSafeInteger(value) && value > 0))].slice(0, 20)
      : [],
    sourceGroupedId: String(rawEntry.sourceGroupedId || '').trim().slice(0, 80),
    sourceGroupedIds: [...new Set([
      ...(Array.isArray(rawEntry.sourceGroupedIds) ? rawEntry.sourceGroupedIds : []),
      rawEntry.sourceGroupedId,
    ].map(value => String(value || '').trim()).filter(Boolean))].slice(0, 20),
    sourceAccounts: [...new Set([
      ...(Array.isArray(rawEntry.sourceAccounts) ? rawEntry.sourceAccounts : []),
      resolvedSourceAccount,
    ].map(value => String(value || '').trim()).filter(value => ['1', '2'].includes(value)))],
    mediaFileName: String(rawEntry.mediaFileName || filename).trim().slice(0, 240),
    mediaMimeType: String(rawEntry.mediaMimeType || '').trim().slice(0, 120),
    mediaType: String(rawEntry.mediaType || '').trim().slice(0, 30),
    mediaSizeBytes: safeNum(rawEntry.mediaSizeBytes),
    mediaSizeLabel: String(rawEntry.mediaSizeLabel || formatMediaSize(rawEntry.mediaSizeBytes)).trim().slice(0, 40),
    mediaDurationSeconds: safeNum(rawEntry.mediaDurationSeconds),
    mediaWidth: safeNum(rawEntry.mediaWidth),
    mediaHeight: safeNum(rawEntry.mediaHeight),
    year: safeNum(rawEntry.year) ?? (contextText ? extractYear([contextText]) : null),
    messageYear: safeNum(rawEntry.messageYear),
    yearCandidates: Array.isArray(rawEntry.yearCandidates)
      ? rawEntry.yearCandidates.map(Number).filter(y => Number.isInteger(y) && y >= 1900 && y <= 2099).slice(0, 12)
      : [],
    quality,
    size: String(sanitizeExtractedSize(rawEntry.size, filename, rawTitle) || (filename ? extractSize(filename) : '') || '').trim(),
    language,
    languages: [...new Set([
      ...(Array.isArray(rawEntry.languages) ? rawEntry.languages : []),
      ...langInfo.languages,
    ].map(value => String(value || '').trim()).filter(value => value && !/^(?:single|dual|multi)(?:\\s+audio)?$/i.test(value)))].slice(0, 12),
    languageType: rawEntry.languageType || langInfo.languageType || '',
    languageCount: safeNum(rawEntry.languageCount) ?? langInfo.languageCount ?? 0,
    season,
    episode,
    isSeasonPack,
    seasonStart: safeNum(rawEntry.seasonStart) ?? seasonPackMeta.seasonStart ?? (isSeasonPack ? season : null),
    seasonEnd: safeNum(rawEntry.seasonEnd) ?? seasonPackMeta.seasonEnd ?? (isSeasonPack ? season : null),
    fileYear,
    type: rawEntry.type || (rawEntry.contentType === 'anime' ? 'anime' : isSeries ? 'series' : 'movie'),
    contentType: rawEntry.contentType || (isSeries ? 'series' : 'movie'),
    isSeries,
    filename,
    codec: rawEntry.codec || detectCodec(contextText) || '',
    hdr: rawEntry.hdr || detectHDR(contextText) || '',
    audio: rawEntry.audio || extractAudio(contextText) || '',
    source: rawEntry.source || detectSource(contextText) || '',
    container: rawEntry.container || detectContainer(filename) || '',
    bitDepth: rawEntry.bitDepth || detectBitDepth(contextText) || '',
    audioChannels: rawEntry.audioChannels || detectAudioChannels(contextText) || '',
    audioTracks: audioTracks.length >= 2 ? audioTracks : [],
    isRepack,
    releaseType,
    isIMAX: !!rawEntry.isIMAX || !!mediaMeta.isIMAX,
    aspectRatio: rawEntry.aspectRatio || mediaMeta.aspectRatio || '',
    runtimeMinutes: safeNum(rawEntry.runtimeMinutes) ?? mediaMeta.runtimeMinutes ?? null,
    duration: rawEntry.duration || mediaMeta.duration || '',
    certification: rawEntry.certification || mediaMeta.certification || '',
    bypassedUrl: rawEntry.bypassedUrl ? normalizeTelegramUrl(rawEntry.bypassedUrl) : '',
    isFast: /gdflix|hubcloud|gdlink|tmbcloud|fpgo|filebee|filepress|drivenext|appdrive|dtflix/i.test(normalizedUrl),
    sourceAccount: resolvedSourceAccount,
    uploadBatch: batchId || rawEntry.uploadBatch || '',
  };
}

const ROOT          = path.join(__dirname, '..');
const SCRAPE_SCRIPT = path.join(ROOT, 'scrape_api.js');
const os = require('os');
const EXPORT_FILE   = process.env.VERCEL ? path.join(os.tmpdir(), 'telegram_export.json') : path.join(ROOT, 'telegram_export.json');

// Shared across serverless instances; Stop/Wipe invalidates every in-flight upload generation.
router.abortUploads = abortUploads;

// ── Sync status helpers — stored in MongoDB so they persist on Vercel ────────
const SYNC_CACHE_KEY = '_scrape_sync_status';

async function ensureDbConnected(timeoutMs = 5000) {
  const mongoose = require('mongoose');
  if (mongoose.connection.readyState === 1) return;
  if (mongoose.connection.readyState === 2) {
    await mongoose.connection.asPromise();
    return;
  }
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: timeoutMs, family: 4 });
}

async function getSyncStatus() {
  try {
    const PipelineCache = require('../models/PipelineCache');
    await ensureDbConnected(5000);
    const doc = await PipelineCache.findOne({ key: SYNC_CACHE_KEY }).lean();
    return doc && doc.data ? doc.data : {};
  } catch { return {}; }
}

async function saveSyncStatus(history) {
  try {
    const PipelineCache = require('../models/PipelineCache');
    await ensureDbConnected(5000);
    await PipelineCache.findOneAndUpdate(
      { key: SYNC_CACHE_KEY },
      { $set: { data: history, updatedAt: new Date() } },
      { upsert: true }
    );
  } catch { /* non-critical */ }
}

// ── GET /api/scrape/sync-status — return last sync timestamps (public, read-only) ────────────────
router.get('/sync-status', async (req, res) => {
  try {
    const history = await getSyncStatus();
    const ExtractedLink = require('../models/ExtractedLink');
    const grouped = await ExtractedLink.aggregate([
      {
        $group: {
          _id: { $ifNull: ['$sourceAccount', ''] },
          count: { $sum: 1 },
          latestUpdatedAt: { $max: { $ifNull: ['$updatedAt', '$createdAt'] } }
        }
      }
    ]);

    const byAccount = new Map(grouped.map(item => [String(item._id || ''), item]));
    const acc1Stats = byAccount.get('1') || { count: 0, latestUpdatedAt: null };
    const acc2Stats = byAccount.get('2') || { count: 0, latestUpdatedAt: null };
    const unassignedStats = byAccount.get('') || { count: 0, latestUpdatedAt: null };
    const totalLinks = grouped.reduce((sum, item) => sum + Number(item.count || 0), 0);
    const latestUpdatedAt = grouped.reduce((latest, item) => {
      const date = item.latestUpdatedAt ? new Date(item.latestUpdatedAt) : null;
      return date && (!latest || date > latest) ? date : latest;
    }, null);

    const makeAccountStatus = (stats, previous) => {
      // Legacy imports may not have sourceAccount tags. If the account-specific
      // aggregate is empty but the collection has records, show the real latest
      // database activity instead of leaving an obsolete cached date (e.g. Oct 9).
      const updatedAt = stats.latestUpdatedAt
        ? new Date(stats.latestUpdatedAt)
        : (totalLinks > 0 && latestUpdatedAt ? new Date(latestUpdatedAt) : null);
      if (!stats.count && !updatedAt) return previous || null;
      return {
        ...(previous || {}),
        source: 'database',
        links: Number(stats.count || 0),
        date: updatedAt ? updatedAt.toISOString() : previous?.date || null,
        dateHuman: updatedAt
          ? updatedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
          : previous?.dateHuman || 'Imported into MongoDB'
      };
    };

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      acc1: makeAccountStatus(acc1Stats, history.acc1),
      acc2: makeAccountStatus(acc2Stats, history.acc2),
      database: {
        totalLinks,
        account1Links: Number(acc1Stats.count || 0),
        account2Links: Number(acc2Stats.count || 0),
        unassignedLinks: Number(unassignedStats.count || 0),
        latestUpdatedAt: latestUpdatedAt ? latestUpdatedAt.toISOString() : null
      }
    });
  } catch (e) {
    res.status(500).json({ error: 'Could not read live sync data' });
  }
});


// ── POST /api/scrape/mark-sync — record a sync event ─────────────────────────
router.post('/mark-sync', auth, async (req, res) => {
  try {
    const { account = '1', source = 'manual', links = 0 } = req.body || {};
    const history = await getSyncStatus();
    const now = new Date();
    history[`acc${account}`] = {
      date: now.toISOString(),
      dateHuman: now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }),
      source, // 'auto' | 'manual'
      links: Number(links),
    };
    await saveSyncStatus(history);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/scrape/channels — return channel list (auth required) ────────
router.get('/channels', auth, (req, res) => {
  const { resolveAccountChannelList } = require('../utils/telegramChannels');
  const acc1 = resolveAccountChannelList(1, process.env);
  const acc2 = resolveAccountChannelList(2, process.env, { fallbackAcc2ToDefaults: true });
  res.json({
    channels: acc1.ids,
    channels2: acc2.ids,
  });
});

// ── POST /api/scrape/start — start scraping (SSE stream, auth required) ────
// Body: { mode: 1|2|3|4, channels?: number[], startDate?: string, endDate?: string }
router.post('/start', auth, (req, res) => {
  const { mode, channels, startDate, endDate } = req.body;

  // SSE headers
  res.setHeader('Content-Type',  'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection',    'keep-alive');
  res.flushHeaders();

  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

  send({ type: 'start', message: `Starting Mode ${mode} scrape...` });

  // Build args to pass to the non-interactive scrape_api.js
  const args = [
    `--mode=${mode}`,
    channels && channels.length ? `--channels=${channels.join(',')}` : '--channels=all',
  ];
  
  if (startDate) args.push(`--start-date=${startDate}`);
  if (endDate)   args.push(`--end-date=${endDate}`);

  const child = spawn('node', [SCRAPE_SCRIPT, ...args], {
    cwd: ROOT,
    env: { ...process.env },
  });

  child.stdout.on('data', (data) => {
    const lines = data.toString().split('\n').filter(l => l.trim());
    lines.forEach(line => send({ type: 'log', message: line }));
  });

  child.stderr.on('data', (data) => {
    const lines = data.toString().split('\n').filter(l => l.trim());
    lines.forEach(line => send({ type: 'error', message: line }));
  });

  child.on('close', (code) => {
    let fileSize = '';
    try {
      if (fs.existsSync(EXPORT_FILE)) {
        const mb = (fs.statSync(EXPORT_FILE).size / 1024 / 1024).toFixed(2);
        fileSize = `${mb} MB`;
      }
    } catch(_) {}

    send({
      type:     code === 0 ? 'done' : 'fail',
      message:  code === 0 ? ' Scrape complete! telegram_export.json is ready.' : ` Scraper exited with code ${code}`,
      fileSize,
    });
    res.end();
  });

  req.on('close', () => child.kill());
});

// ── POST /api/scrape/upload-export — upload telegram_export.json from local PC ──
// On Vercel, scrape_api.js cannot run. Instead, user uploads the JSON file
// generated by the local Telegram scraper.
// Uses multer multipart upload — works reliably with large files on all browsers.
const multer = require('multer');
const upload  = multer({ storage: multer.memoryStorage(), limits: { fileSize: 300 * 1024 * 1024 } }); // 300MB

router.post('/upload-export', auth, upload.array('files', 10), async (req, res) => {
  try {
    const PipelineCache = require('../models/PipelineCache');
    const { extractTelegramLinks } = require('../utils/telegram-ingestion');

    // Accept both browser multipart uploads and the CLI JSON payload.
    let allMessages = [];
    if (req.files && req.files.length) {
      const allExports = [];
      for (const file of req.files) {
        let parsed;
        try {
          parsed = JSON.parse(file.buffer.toString('utf8'));
        } catch (e) {
          return res.status(400).json({ message: `File "${file.originalname}" is invalid JSON: ${e.message}` });
        }
        const fileAccount = /(?:account|acc)[_-]?2|telegram_export_2/i.test(file.originalname)
          ? '2'
          : String(req.body?.account || '1');
        if (Array.isArray(parsed)) {
          parsed = parsed.map(item => {
            if (item && Array.isArray(item.messages)) {
              return { ...item, messages: item.messages.map(message => ({ ...message, sourceAccount: message.sourceAccount || fileAccount })) };
            }
            return item && typeof item === 'object'
              ? { ...item, sourceAccount: item.sourceAccount || fileAccount }
              : item;
          });
        } else if (parsed && Array.isArray(parsed.messages)) {
          parsed.messages = parsed.messages.map(message => ({ ...message, sourceAccount: message.sourceAccount || fileAccount }));
        }
        allExports.push(parsed);
      }
      const data = allExports.length === 1 ? allExports[0] : allExports;
      if (Array.isArray(data)) {
        if (data.length > 0 && data[0] && typeof data[0] === 'object' && Array.isArray(data[0].messages)) {
          allMessages = data.flatMap(item => item.messages || []);
        } else {
          allMessages = data;
        }
      } else if (data && Array.isArray(data.messages)) {
        allMessages = data.messages;
      } else {
        return res.status(400).json({ message: 'Invalid format. Expected { messages:[...] }, an array of messages, or an array of exports.' });
      }
    } else if (req.body && Array.isArray(req.body.messages)) {
      allMessages = req.body.messages;
    } else if (Array.isArray(req.body)) {
      allMessages = req.body;
    } else {
      return res.status(400).json({ message: 'No Telegram messages received. Send multipart files or JSON { messages: [...] }.' });
    }

    // Global dedup by channel_id:message_id (handles overlapping files)
    const msgMap = new Map();
    for (const m of allMessages) {
      if (!m || typeof m !== 'object' || m.id == null) continue;
      const key = `${m.channel_id || '0'}:${m.id}`;
      if (!msgMap.has(key)) msgMap.set(key, m);
    }
    const messages = [...msgMap.values()];
    const rawCount = allMessages.length;
    const dedupCount = rawCount - messages.length;

    // ── Shared extraction engine: identical to scrape-and-upload.js ──
    const account = String(req.body?.account || req.query.account || '1');
    const mergeMode = req.query.merge === 'true'; // ?merge=true = add to existing (multi-account)
    const indexOnly = req.query.indexOnly === 'true'; // ?indexOnly=true = refresh search JSON only (ExtractedLink already saved by /save-extracted)

    // ── Write telegram_export.json to disk for json-search-links endpoint ──────
    // In REPLACE mode: overwrite with new messages only
    // In MERGE mode: load existing messages, merge new ones in (dedup by channel:msgId)
    const writeSearchExportFile = () => {
      try {
        let finalMessages = messages;
        if (mergeMode && fs.existsSync(EXPORT_FILE)) {
          try {
            const existing = JSON.parse(fs.readFileSync(EXPORT_FILE, 'utf8'));
            const existingMsgs = existing.messages || [];
            // Build dedup map from existing messages
            const existingKeys = new Map();
            for (const m of existingMsgs) {
              existingKeys.set(`${m.channel_id||'0'}:${m.id}`, m);
            }
            // Add new messages not already present
            let addedCount = 0;
            for (const m of messages) {
              const k = `${m.channel_id||'0'}:${m.id}`;
              if (!existingKeys.has(k)) { existingKeys.set(k, m); addedCount++; }
            }
            finalMessages = [...existingKeys.values()];
            console.log(`[merge] telegram_export.json: ${existingMsgs.length} existing + ${addedCount} new = ${finalMessages.length} total messages`);
          } catch(readErr) {
            console.warn('[merge] Could not read existing telegram_export.json, overwriting:', readErr.message);
          }
        }
        fs.writeFileSync(EXPORT_FILE, JSON.stringify({ messages: finalMessages }));
        _jsonCache = null; // invalidate cache so next json-search-links reads fresh file
      } catch(writeErr) {
        console.warn('[upload-export] Could not write telegram_export.json:', writeErr.message);
      }
    };

    if (indexOnly) {
      writeSearchExportFile();
      return res.json({
        ok: true,
        indexOnly: true,
        messages: messages.length,
        rawMessages: rawCount,
        duplicatesRemoved: dedupCount,
        mergeMode,
        message: `[DONE] Search index updated (${messages.length} unique messages).`,
      });
    }

    const extraction = extractTelegramLinks(messages, account);
    const allLinks = extraction.links;
    if (allLinks.length === 0) {
      const existingCount = await require('../models/ExtractedLink').countDocuments({});
      return res.status(400).json({
        message: 'No importable download links were found. Existing stored links were left untouched.',
        existingCount,
      });
    }
    const shortlinks = allLinks.filter(link => link.host === 'Shortlink');
    const skipped = extraction.stats.skippedMessages;

    // ── Save to ExtractedLink collection (one doc per link — no 16MB limit) ──
    // Each upload gets a batch ID so we can atomically replace the previous batch.
    const ExtractedLink = require('../models/ExtractedLink');
    const batchId = `batch_${Date.now()}`;

    // In merge mode: filter out URLs already stored in any existing batch
    // This prevents exact-duplicate URLs from being saved twice across accounts.
    // Different URL for same file (mirror on different host) IS kept — pipeline handles slot merge.
    let linksToSave = allLinks;
    let refreshedDuplicateCount = 0;
    if (mergeMode) {
      // Existing URLs are not re-inserted, but their parsed filename/title metadata
      // must be refreshed. This repairs old batches where a multi-movie Telegram
      // post was previously assigned its first title for every extracted link.
      const existingDocs = await ExtractedLink.find(
        { url: { $in: allLinks.map(entry => entry.url) } }
      ).lean();
      const existingByUrl = new Map(existingDocs.map(doc => [doc.url, doc]));
      const refreshOps = [];
      const refreshFields = [
        'messageId', 'host', 'title', 'rawTitle', 'year', 'messageYear', 'yearCandidates',
        'quality', 'size', 'language', 'season', 'episode', 'type', 'filename', 'codec',
        'hdr', 'audio', 'source', 'container', 'bitDepth', 'audioChannels', 'fileYear',
        'audioTracks', 'isRepack', 'releaseType', 'isIMAX', 'aspectRatio', 'languageType',
        'languageCount', 'runtimeMinutes', 'duration', 'certification', 'isSeries',
        'contentType', 'date', 'imdbId', 'tmdbIdHint', 'sourceAccount',
        'sourceChannelId', 'sourceChannelIds', 'sourceChannelTitle', 'sourceMessageIds',
        'sourceGroupedId', 'sourceGroupedIds', 'sourceAccounts',
        'mediaFileName', 'mediaMimeType', 'mediaType', 'mediaSizeBytes',
        'mediaDurationSeconds', 'mediaWidth', 'mediaHeight'
      ];
      for (const incoming of allLinks) {
        const existing = existingByUrl.get(incoming.url);
        if (!existing) continue;
        const set = {};
        const unionFields = new Set(['sourceMessageIds', 'sourceChannelIds', 'sourceAccounts', 'sourceGroupedIds']);
        const preserveFirstSourceFields = new Set(['sourceChannelId', 'sourceChannelTitle', 'sourceGroupedId', 'sourceAccount']);
        for (const field of refreshFields) {
          const value = incoming[field];
          if (value === undefined || value === null || value === '') continue;
          if (unionFields.has(field)) {
            const legacyPrimary = field === 'sourceMessageIds' ? existing.messageId
              : field === 'sourceChannelIds' ? existing.sourceChannelId
              : field === 'sourceAccounts' ? existing.sourceAccount
              : existing.sourceGroupedId;
            const merged = [...new Set([
              ...(Array.isArray(existing[field]) ? existing[field] : []),
              legacyPrimary,
              ...(Array.isArray(value) ? value : []),
            ].filter(item => item !== null && item !== undefined && item !== ''))].slice(0, 20);
            if (JSON.stringify(existing[field] || []) !== JSON.stringify(merged)) set[field] = merged;
            continue;
          }
          if (preserveFirstSourceFields.has(field) && existing[field] != null && existing[field] !== '') continue;
          if (Array.isArray(value) && value.length === 0) continue;
          if (JSON.stringify(existing[field] ?? null) !== JSON.stringify(value)) set[field] = value;
        }
        if (Object.keys(set).length) {
          refreshOps.push({ updateOne: { filter: { _id: existing._id }, update: { $set: set } } });
        }
      }
      const WRITE_CHUNK = 500;
      for (let index = 0; index < refreshOps.length; index += WRITE_CHUNK) {
        await ExtractedLink.bulkWrite(refreshOps.slice(index, index + WRITE_CHUNK), { ordered: false });
      }
      refreshedDuplicateCount = refreshOps.length;
      const existingUrls = new Set(existingByUrl.keys());
      const before = linksToSave.length;
      linksToSave = linksToSave.filter(entry => !existingUrls.has(entry.url));
      const skippedDupes = before - linksToSave.length;
      if (skippedDupes > 0) console.log(`[merge] Refreshed ${refreshedDuplicateCount} existing link records; skipped ${skippedDupes} exact-duplicate inserts.`);
    }

    // Tag all entries with this batch ID
    linksToSave.forEach(e => { e.uploadBatch = batchId; });

    // Insert new batch in chunks of 500
    const CHUNK = 500;
    for (let i = 0; i < linksToSave.length; i += CHUNK) {
      await ExtractedLink.insertMany(linksToSave.slice(i, i + CHUNK), { ordered: false });
    }

    // In REPLACE mode, only refresh account(s) present in this export.
    // Shared URLs with provenance from the other account are preserved.
    const replacementAccounts = [...new Set(allLinks.flatMap(entry => [
      ...(Array.isArray(entry.sourceAccounts) ? entry.sourceAccounts : []),
      entry.sourceAccount || account,
    ]).map(value => String(value || '')).filter(value => ['1', '2'].includes(value)))];
    if (!mergeMode && replacementAccounts.length) {
      await ExtractedLink.deleteMany({
        sourceAccount: { $in: replacementAccounts },
        uploadBatch: { $ne: batchId },
        sourceAccounts: { $not: { $elemMatch: { $nin: replacementAccounts } } },
      });
    }

    // Update PipelineCache with total link count (across ALL batches in merge mode)
    const totalCount = mergeMode
      ? await ExtractedLink.countDocuments()
      : linksToSave.length;
    await PipelineCache.findOneAndUpdate(
      { key: 'extracted_links' },
      { key: 'extracted_links', data: { batchId, count: totalCount, mergeMode }, count: totalCount, savedAt: new Date() },
      { upsert: true, new: true }
    );

    // Write links_for_bypasser.json to /tmp for immediate same-Lambda pipeline use
    try {
      fs.writeFileSync(path.join(os.tmpdir(), 'links_for_bypasser.json'), JSON.stringify(mergeMode ? allLinks : linksToSave));
      fs.writeFileSync(path.join(os.tmpdir(), 'shortlinks_report.json'), JSON.stringify(shortlinks));
    } catch(_) {}

    writeSearchExportFile();

    const dedupNote = dedupCount > 0 ? ` (${dedupCount} duplicate messages removed across files)` : '';
    const modeNote  = mergeMode ? ` [MERGE MODE — total across all accounts: ${totalCount} links]` : '';
    res.json({
      message: `[DONE] Extracted ${linksToSave.length} new links and refreshed ${refreshedDuplicateCount} existing links from ${messages.length} messages (${skipped} skipped)${dedupNote}${modeNote}. Saved to MongoDB. Run Full Pipeline now.`,
      count: linksToSave.length, totalCount, messages: messages.length, rawMessages: rawCount, duplicatesRemoved: dedupCount, skipped, mergeMode,
    });
  } catch (err) {
    res.status(500).json({ message: `Upload failed: ${err.message}` });
  }
});

// ── GET /api/scrape/export-status — check if extracted links are available ────
router.get('/export-status', auth, async (req, res) => {
  try {
    const PipelineCache  = require('../models/PipelineCache');
    const ExtractedLink  = require('../models/ExtractedLink');

    // Always count the real collection — PipelineCache can be stale after a wipe
    const realCount = await ExtractedLink.countDocuments({});
    const cache     = await PipelineCache.findOne({ key: 'extracted_links' }, 'count savedAt').lean();

    // Auto-heal stale metadata: if PipelineCache says links exist but collection is empty, reset it
    if (cache && cache.count > 0 && realCount === 0) {
      await PipelineCache.updateOne({ key: 'extracted_links' }, { $set: { count: 0, 'data.count': 0 } });
    }

    const tmpExists = fs.existsSync(path.join(os.tmpdir(), 'links_for_bypasser.json'));
    const latestLink = realCount > 0
      ? await ExtractedLink.findOne({}).sort({ updatedAt: -1, createdAt: -1 }).select('updatedAt createdAt').lean()
      : null;
    const savedAt = latestLink?.updatedAt || latestLink?.createdAt || cache?.savedAt || null;
    const available = realCount > 0 || tmpExists;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      available,
      source: realCount > 0 ? 'mongodb' : tmpExists ? 'tmp' : 'none',
      count: realCount > 0 ? realCount : (cache?.count || 0),
      savedAt,
    });
  } catch (err) {
    res.json({ available: false, source: 'error', error: err.message });
  }
});

// ── Termux Telegram sync: stage, verify, then atomically swap collections ──
const TELEGRAM_SYNC_CURRENT_KEY = '_telegram_sync_current';

async function saveTelegramSyncState(PipelineCache, state) {
  await PipelineCache.findOneAndUpdate(
    { key: TELEGRAM_SYNC_CURRENT_KEY },
    { $set: { data: state, updatedAt: new Date() } },
    { upsert: true, new: true }
  );
}

router.get('/telegram-sync/status', async (_req, res) => {
  try {
    const PipelineCache = require('../models/PipelineCache');
    const current = await PipelineCache.findOne({ key: TELEGRAM_SYNC_CURRENT_KEY }).lean();
    res.json(current && current.data ? current.data : { status: 'idle' });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

router.post('/telegram-sync/start', auth, async (req, res) => {
  const mongoose = require('mongoose');
  const PipelineCache = require('../models/PipelineCache');
  try {
    const { syncId, expectedTotal, account1Count, account2Count } = req.body || {};
    if (typeof syncId !== 'string' || !/^[a-zA-Z0-9_-]{8,64}$/.test(syncId)) {
      return res.status(400).json({ message: 'Invalid syncId.' });
    }
    const a1 = Number(account1Count), a2 = Number(account2Count), total = Number(expectedTotal);
    if (!Number.isInteger(a1) || !Number.isInteger(a2) || !Number.isInteger(total) ||
        a1 < 1 || a2 < 1 || total !== a1 + a2 || total > 150000) {
      return res.status(400).json({ message: 'Invalid expected account counts.' });
    }

    const currentDoc = await PipelineCache.findOne({ key: TELEGRAM_SYNC_CURRENT_KEY }).lean();
    const current = currentDoc && currentDoc.data;
    if (current && current.status === 'uploading') {
      return res.status(409).json({ message: 'Another Telegram sync is already uploading.', current });
    }

    const suffix = syncId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 32);
    const stageCollection = 'extractedlinks_stage_' + suffix;
    const db = mongoose.connection.db;
    const exists = await db.listCollections({ name: stageCollection }, { nameOnly: true }).hasNext();
    if (exists) return res.status(409).json({ message: 'This syncId already exists. Generate a new syncId.' });

    await db.createCollection(stageCollection);
    const stage = db.collection(stageCollection);
    await stage.createIndex({ url: 1 }, { unique: true });
    await stage.createIndex({ sourceAccount: 1 });
    await stage.createIndex({ uploadBatch: 1 });

    const state = {
      syncId, status: 'uploading', source: 'termux',
      expected: { account1: a1, account2: a2, total },
      received: { account1: 0, account2: 0, total: 0 },
      startedAt: new Date().toISOString(),
      stageCollection,
    };
    await PipelineCache.findOneAndUpdate(
      { key: '_telegram_sync_' + syncId },
      { $set: { data: state, updatedAt: new Date() } },
      { upsert: true, new: true }
    );
    await saveTelegramSyncState(PipelineCache, state);
    res.json({ ok: true, syncId, chunkSize: 300, expected: state.expected });
  } catch (err) {
    res.status(500).json({ message: 'Telegram sync start failed: ' + err.message });
  }
});

router.post('/telegram-sync/chunk', auth, express.json({ limit: '3mb' }), async (req, res) => {
  try {
    const { syncId, links } = req.body || {};
    if (typeof syncId !== 'string' || !Array.isArray(links) || !links.length || links.length > 300) {
      return res.status(400).json({ message: 'Provide syncId and 1–300 links per chunk.' });
    }
    const PipelineCache = require('../models/PipelineCache');
    const mongoose = require('mongoose');
    const sessionDoc = await PipelineCache.findOne({ key: '_telegram_sync_' + syncId }).lean();
    const state = sessionDoc && sessionDoc.data;
    if (!state || state.status !== 'uploading') return res.status(409).json({ message: 'Sync session is not accepting chunks.' });

    const stage = mongoose.connection.db.collection(state.stageCollection);
    const batch = 'telegram_' + syncId;
    const now = new Date();
    const allowedString = (v, max = 500) => typeof v === 'string' ? v.slice(0, max) : '';
    const ops = [];
    for (const item of links) {
      if (!item || typeof item.url !== 'string' || !/^https?:\/\//i.test(item.url) ||
          !['1', '2'].includes(String(item.sourceAccount))) {
        return res.status(400).json({ message: 'Every link needs a valid http(s) URL and sourceAccount 1 or 2.' });
      }
      const incomingAudioTracks = Array.isArray(item.audioTracks)
        ? item.audioTracks.slice(0, 8).map(track => ({
            codec: allowedString(track && track.codec, 80),
            channels: allowedString(track && track.channels, 40),
            language: allowedString(track && track.language, 80),
          })).filter(track => track.codec)
        : [];
      const doc = {
        url: item.url.trim(),
        host: allowedString(item.host, 80) || 'Other',
        // ── Identity ──
        title: allowedString(item.title, 500),
        rawTitle: allowedString(item.rawTitle, 500),
        messageId: safeNum(item.messageId),
        year: safeNum(item.year),
        messageYear: safeNum(item.messageYear),
        yearCandidates: Array.isArray(item.yearCandidates)
          ? item.yearCandidates.map(Number).filter(y => Number.isInteger(y) && y >= 1900 && y <= 2099).slice(0, 12)
          : [],
        // ── File metadata ──
        quality: allowedString(item.quality, 40) || 'HD',
        size: allowedString(item.size, 40),
        language: allowedString(item.language, 80),
        season: safeNum(item.season),
        episode: safeNum(item.episode),
        fileYear: safeNum(item.fileYear),
        type: allowedString(item.type, 30) || 'movie',
        filename: normalizeReleaseFilename(allowedString(item.filename, 1000)),
        codec: allowedString(item.codec, 80),
        hdr: allowedString(item.hdr, 80),
        audio: allowedString(item.audio, 120),
        source: allowedString(item.source, 80),
        container: allowedString(item.container, 40),
        bitDepth: allowedString(item.bitDepth, 40),
        audioChannels: allowedString(item.audioChannels, 40),
        audioTracks: incomingAudioTracks.length >= 2 ? incomingAudioTracks : [],
        // ── Release flags ──
        isRepack: !!item.isRepack,
        releaseType: allowedString(item.releaseType, 40) || 'Original',
        isIMAX: !!item.isIMAX,
        aspectRatio: allowedString(item.aspectRatio, 20),
        // ── Language classification ──
        languageType: ['Single', 'Dual', 'Multi', ''].includes(item.languageType) ? item.languageType : '',
        languageCount: safeNum(item.languageCount) ?? 0,
        // ── Runtime / certification ──
        runtimeMinutes: safeNum(item.runtimeMinutes),
        duration: allowedString(item.duration, 40),
        certification: allowedString(item.certification, 40),
        // ── Type flags ──
        isSeries: !!item.isSeries,
        contentType: allowedString(item.contentType, 40),
        // ── Link metadata ──
        bypassedUrl: allowedString(item.bypassedUrl, 2000),
        date: allowedString(item.date, 100),
        imdbId: allowedString(item.imdbId, 40),
        tmdbIdHint: safeNum(item.tmdbIdHint),
        sourceAccount: String(item.sourceAccount),
        uploadBatch: batch,
        createdAt: now,
        updatedAt: now,
      };
      ops.push({ updateOne: { filter: { url: doc.url }, update: { $setOnInsert: doc }, upsert: true } });
    }
    await stage.bulkWrite(ops, { ordered: false });

    const grouped = await stage.aggregate([
      { $group: { _id: '$sourceAccount', count: { $sum: 1 } } }
    ]).toArray();
    const counts = { account1: 0, account2: 0 };
    for (const row of grouped) {
      if (row._id === '1') counts.account1 = row.count;
      if (row._id === '2') counts.account2 = row.count;
    }
    counts.total = counts.account1 + counts.account2;
    state.received = counts;
    state.updatedAt = new Date().toISOString();
    await PipelineCache.findOneAndUpdate(
      { key: '_telegram_sync_' + syncId },
      { $set: { data: state, updatedAt: new Date() } }
    );
    await saveTelegramSyncState(PipelineCache, state);
    res.json({ ok: true, received: counts, expected: state.expected });
  } catch (err) {
    res.status(500).json({ message: 'Telegram sync chunk failed: ' + err.message });
  }
});

router.post('/telegram-sync/finalize', auth, async (req, res) => {
  const mongoose = require('mongoose');
  const PipelineCache = require('../models/PipelineCache');
  let state = null;
  let swapped = false;
  let syncId = '';
  try {
    syncId = (req.body || {}).syncId || '';
    const sessionDoc = await PipelineCache.findOne({ key: '_telegram_sync_' + syncId }).lean();
    state = sessionDoc && sessionDoc.data;
    if (!state || !['uploading', 'replace_failed'].includes(state.status)) {
      return res.status(409).json({ message: 'Sync session is not ready to finalize.' });
    }

    const db = mongoose.connection.db;
    const stage = db.collection(state.stageCollection);
    const [total, a1, a2] = await Promise.all([
      stage.countDocuments({}),
      stage.countDocuments({ sourceAccount: '1' }),
      stage.countDocuments({ sourceAccount: '2' }),
    ]);
    const expected = state.expected;
    if (total !== expected.total || a1 !== expected.account1 || a2 !== expected.account2) {
      state.status = 'uploading';
      state.received = { account1: a1, account2: a2, total };
      state.verificationError = 'Uploaded counts do not match expected counts. Live data was not changed. Upload remaining chunks and retry finalize.';
      await PipelineCache.findOneAndUpdate(
        { key: '_telegram_sync_' + syncId },
        { $set: { data: state, updatedAt: new Date() } }
      );
      await saveTelegramSyncState(PipelineCache, state);
      return res.status(409).json({ message: state.verificationError, expected, received: state.received });
    }

    state.status = 'finalizing';
    state.received = { account1: a1, account2: a2, total };
    await saveTelegramSyncState(PipelineCache, state);

    const dbName = db.databaseName;
    await db.admin().command({
      renameCollection: dbName + '.' + state.stageCollection,
      to: dbName + '.extractedlinks',
      dropTarget: true,
    });
    swapped = true;

    const now = new Date();
    const uploadBatch = 'telegram_' + syncId;
    await PipelineCache.findOneAndUpdate(
      { key: 'extracted_links' },
      {
        $set: {
          key: 'extracted_links',
          data: { batchId: uploadBatch, count: total, mergeMode: false, source: 'termux-telegram-sync' },
          count: total,
          savedAt: now,
        },
      },
      { upsert: true, new: true }
    ).catch(err => console.error('[telegram-sync] PipelineCache update failed after atomic swap:', err.message));

    const history = await getSyncStatus();
    for (const [account, count] of [['1', a1], ['2', a2]]) {
      history['acc' + account] = {
        date: now.toISOString(),
        dateHuman: now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }),
        source: 'termux',
        links: count,
      };
    }
    await saveSyncStatus(history);

    state.status = 'completed';
    state.completedAt = now.toISOString();
    state.received = { account1: a1, account2: a2, total };
    await PipelineCache.findOneAndUpdate(
      { key: '_telegram_sync_' + syncId },
      { $set: { data: state, updatedAt: now } }
    );
    await saveTelegramSyncState(PipelineCache, state);
    res.json({ ok: true, status: 'completed', counts: state.received });
  } catch (err) {
    console.error('[telegram-sync] finalize failed:', err);
    if (state && syncId) {
      state.status = swapped ? 'completed' : 'replace_failed';
      if (swapped) state.completedAt = state.completedAt || new Date().toISOString();
      else state.verificationError = 'Atomic collection replacement failed; existing live links remain active.';
      try {
        await PipelineCache.findOneAndUpdate(
          { key: '_telegram_sync_' + syncId },
          { $set: { data: state, updatedAt: new Date() } }
        );
        await saveTelegramSyncState(PipelineCache, state);
      } catch (_) {}
    }
    if (swapped) {
      return res.json({ ok: true, status: 'completed', counts: state && state.received, warning: 'Collection replacement succeeded; a follow-up status write failed.' });
    }
    res.status(500).json({
      message: 'Telegram sync finalize failed; existing live links were not replaced: ' + err.message
    });
  }
});

// ── GET /api/scrape/upload-generation — acquire a token for a new upload session ──
router.get('/upload-generation', auth, async (req, res) => {
  try {
    return res.json({ uploadGeneration: await getUploadGeneration() });
  } catch (err) {
    return res.status(503).json({ message: `Could not start upload session: ${err.message}` });
  }
});

// ── POST /api/scrape/save-extracted — save pre-extracted links from client-side parsing ──
// Every chunk carries the same Mongo-backed generation token. Stop/Wipe increments it.
router.post('/save-extracted', auth, express.json({ limit: '4mb' }), async (req, res) => {
  try {
    const {
      links: submittedLinks,
      batchId: incomingBatchId,
      uploadGeneration: incomingUploadGeneration,
      isFinal,
      messageCount,
      skipped,
      sourceAccount: incomingSourceAccount,
    } = req.body || {};
    if (!Array.isArray(submittedLinks)) {
      return res.status(400).json({ message: 'No links array provided.' });
    }
    const links = submittedLinks;
    if (links.length === 0) {
      return res.status(400).json({ message: 'The links array is empty. Existing stored links were left untouched.' });
    }

    const ExtractedLink = require('../models/ExtractedLink');
    const PipelineCache = require('../models/PipelineCache');
    const batchId = incomingBatchId || `batch_${Date.now()}`;

    // Remove only this partial batch when Stop/Wipe invalidated its generation.
    const rejectIfAborted = async () => {
      const currentGeneration = await getUploadGeneration();
      if (isUploadGenerationCurrent(incomingUploadGeneration, currentGeneration)) return false;
      try {
        await ExtractedLink.deleteMany({ uploadBatch: batchId });
      } catch (cleanupErr) {
        console.error('[upload-abort] Could not clean cancelled batch:', cleanupErr.message);
      }
      if (!res.headersSent) {
        res.status(409).json({
          aborted: true,
          message: 'Upload session expired or was cancelled. Please start a new upload.',
        });
      }
      return true;
    };

    if (await rejectIfAborted()) return;
    const mergeMode = req.query.merge === 'true';
    const sourceAccount = ['1', '2'].includes(String(incomingSourceAccount))
      ? String(incomingSourceAccount)
      : '';

    // Expand GDFlix pack folders before applying the normal provider validation and
    // MongoDB deduplication path. The /pack URL itself is never saved as a media file.
    const packStats = { packs: 0, expanded: 0, found: 0, skipped: 0, errors: [] };
    const expandedInputLinks = [];
    for (const entry of links) {
      if (!entry || !isGdflixPackUrl(entry.url)) {
        expandedInputLinks.push(entry);
        continue;
      }
      packStats.packs++;
      const expanded = await expandGdflixPackLink(entry);
      packStats.expanded += expanded.links.length;
      packStats.found += expanded.found || 0;
      packStats.skipped += expanded.skipped || 0;
      if (expanded.error) {
        packStats.errors.push({ url: entry.url, message: expanded.error });
        console.warn('[gdflix-pack] ' + entry.url + ': ' + expanded.error);
      }
      expandedInputLinks.push(...expanded.links);
      if (await rejectIfAborted()) return;
    }
    links.splice(0, links.length, ...expandedInputLinks);
    if (packStats.packs) {
      console.log('[gdflix-pack] Expanded ' + packStats.expanded + ' episode links from ' + packStats.packs + ' pack page(s).');
    }

    const incomingCount = links.length;
    const incomingUrls = new Set();
    const validLinks = [];
    for (const entry of links) {
      if (!entry || typeof entry.url !== 'string' || isJunkDownloadUrl(entry.url)) continue;
      const urlKey = normalizeDownloadUrl(entry.url);
      if (!urlKey || incomingUrls.has(urlKey)) continue;
      const enriched = enrichSubmittedLink(entry, sourceAccount, batchId);
      if (!enriched) continue;
      incomingUrls.add(urlKey);
      validLinks.push(enriched);
    }
    links.splice(0, links.length, ...validLinks);
    const rejectedLinks = incomingCount - links.length;
    const uniqueLinks = links;
    if (rejectedLinks > 0) {
      console.log(`[provider-filter] Rejected ${rejectedLinks} unsupported website/provider links.`);
    }

    let insertedThisRequest = 0;
    let enrichedThisRequest = 0;
    if (uniqueLinks.length > 0) {
      const CHUNK = 500;
      for (let i = 0; i < uniqueLinks.length; i += CHUNK) {
        const slice = uniqueLinks.slice(i, i + CHUNK);
        const incomingUrls = [...new Set(slice.map(link => link.url).filter(Boolean))];
        const existingFilter = { url: { $in: incomingUrls } };
        // In replace mode, only de-duplicate/enrich records already written to this upload batch.
        // In merge mode, match every existing account/batch so the source URL remains unique.
        if (!mergeMode) existingFilter.uploadBatch = batchId;
        const existingDocs = await ExtractedLink.find(existingFilter).lean();
        if (await rejectIfAborted()) return;
        const existingByUrl = new Map();
        for (const doc of existingDocs) {
          const group = existingByUrl.get(doc.url) || [];
          group.push(doc);
          existingByUrl.set(doc.url, group);
        }

        const seenInChunk = new Set();
        const inserts = [];
        const updates = [];
        for (const link of slice) {
          if (!link.url || seenInChunk.has(link.url)) continue;
          seenInChunk.add(link.url);
          const matchingDocs = existingByUrl.get(link.url) || [];
          if (!matchingDocs.length) {
            inserts.push(link);
            continue;
          }

          // Fill missing metadata only. Never replace a complete value with a weaker parse.
          for (const existingDoc of matchingDocs) {
            const set = buildMissingMetadataUpdate(existingDoc, link);
            if (Object.keys(set).length) {
              updates.push({ updateOne: { filter: { _id: existingDoc._id }, update: { $set: set } } });
            }
          }
        }

        if (inserts.length) {
          await ExtractedLink.insertMany(inserts, { ordered: false });
          insertedThisRequest += inserts.length;
          if (await rejectIfAborted()) return;
        }
        if (updates.length) {
          await ExtractedLink.bulkWrite(updates, { ordered: false });
          enrichedThisRequest += updates.length;
          if (await rejectIfAborted()) return;
        }
      }
    }
    // Only finalize on the last chunk. Re-check immediately before destructive replace cleanup.
    if (isFinal) {
      if (await rejectIfAborted()) return;
      if (!mergeMode) {
        // Never wipe the previous extracted-link set when the submitted batch
        // contains no approved provider URLs after filtering.
        const approvedBatchCount = await ExtractedLink.countDocuments({ uploadBatch: batchId });
        if (approvedBatchCount === 0) {
          return res.status(422).json({
            message: 'No approved GDFlix, HubCloud or TMBCloud links found; existing extracted links were preserved.',
            rejectedLinks,
            packStats,
          });
        }
        // Replace only the selected account's exclusive records. Records whose
        // sourceAccounts array also includes the other account are retained.
        if (sourceAccount) {
          await ExtractedLink.deleteMany({
            sourceAccount,
            uploadBatch: { $ne: batchId },
            sourceAccounts: { $not: { $elemMatch: { $ne: sourceAccount } } },
          });
        }
      }
      // In merge mode: keep all existing batches — just count total across all
      const totalCount = mergeMode
        ? await ExtractedLink.countDocuments()
        : await ExtractedLink.countDocuments({ uploadBatch: batchId });
      if (await rejectIfAborted()) return;
      await PipelineCache.findOneAndUpdate(
        { key: 'extracted_links' },
        { key: 'extracted_links', data: { batchId, count: totalCount, mergeMode }, count: totalCount, savedAt: new Date() },
        { upsert: true, new: true }
      );
      if (await rejectIfAborted()) return;
      try { fs.unlinkSync(path.join(os.tmpdir(), 'links_for_bypasser.json')); } catch(_) {}
      try { fs.unlinkSync(path.join(os.tmpdir(), 'shortlinks_report.json')); } catch(_) {}
      const modeNote = mergeMode ? ` [MERGE — total across all accounts: ${totalCount}]` : '';
      const filterNote = rejectedLinks ? ` Rejected ${rejectedLinks} unsupported website/provider links in this chunk.` : '';
      const packNote = packStats.packs
        ? ` Expanded ${packStats.expanded} episode links from ${packStats.packs} GDFlix pack(s); ${packStats.skipped} unclassified file link(s).`
        : '';
      return res.json({
        message: `[DONE] Extracted ${totalCount} links from ${messageCount || '?'} messages (${skipped || 0} skipped)${modeNote}.${packNote}${filterNote} Saved to MongoDB. Run Full Pipeline now.`,
        count: totalCount, batchId, mergeMode, rejectedLinks, packStats,
      });
    }

    // Intermediate chunk — return batchId so client reuses it
    return res.json({ batchId, uploadGeneration: Number(incomingUploadGeneration), inserted: insertedThisRequest, enriched: enrichedThisRequest, packStats });
  } catch (err) {
    res.status(500).json({ message: `Save failed: ${err.message}` });
  }
});

// ── Shared: build a flexible title regex that matches both space- and dot-separated formats ──
function buildTitleRegex(q, { strict = true } = {}) {
  const parts = q.trim().split(/\s+/).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const body  = parts.join('[\\s._\\-]+');
  const tail  = strict ? '(?=[\\s._\\-(\\[0-9]|$)' : '';
  return new RegExp('^' + body + tail, 'i');
}

// ── JSON Cache — parse telegram_export.json once, reuse for all collection requests ──
let _jsonCache = null;

async function getJsonMessages() {
  try {
    const stat  = await fs.promises.stat(EXPORT_FILE);
    const mtime = stat.mtimeMs;
    if (_jsonCache && _jsonCache.mtime === mtime) return _jsonCache.messages;
    const raw   = await fs.promises.readFile(EXPORT_FILE, 'utf8');
    const data  = JSON.parse(raw);
    let msgs = [];
    if (Array.isArray(data)) {
      msgs = Array.isArray(data[0]?.messages) ? data.flatMap(d => d.messages || []) : data;
    } else if (data.messages) {
      msgs = data.messages;
    }
    const seen = new Set(); const deduped = [];
    for (const m of msgs) {
      if (!m || typeof m !== 'object') continue;
      const k = `${m.channel_id||'0'}:${m.id}`;
      if (!seen.has(k)) { seen.add(k); deduped.push(m); }
    }
    _jsonCache = { messages: deduped, mtime };
    return deduped;
  } catch(_) { return null; }
}

// ── Shared shortener filter — used by both json-search-links and collection-links-fuzzy ──
const SHORTENER_FILTER_RE = /gdtot\.|extralink\.|neolinks\.|gtlinks\.|bit\.ly|tinyurl\.com|gplinks\.co|vplink\.in|dtflix\.ink|dd-stream\.vercel\.app|driveleech\.|linkshost\.|shareus\.|ouo\.io|adf\.ly|youtu\.be|youtube\.com|t\.me|instafily\.|link\.sharechat/i;
const SHORTENER_RE = SHORTENER_FILTER_RE;

const COLLECTION_LINK_SELECT = 'title rawTitle year messageYear yearCandidates quality size filename fileYear language languageType languageCount host url bypassedUrl isSeries isSeasonPack seasonStart seasonEnd season episode contentType codec hdr audio source container bitDepth audioChannels audioTracks isRepack releaseType isIMAX aspectRatio runtimeMinutes duration certification sourceAccount';

// ── GET /api/scrape/collection-search — search ExtractedLink by title (from uploaded JSON) ──
router.get('/collection-search', auth, async (req, res) => {
  try {
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'DB not connected', results: [] });
    const ExtractedLink = require('../models/ExtractedLink');
    const q    = (req.query.q    || '').trim();
    const year = (req.query.year || '').trim();
    if (!q) return res.json({ results: [] });

    const regex    = buildTitleRegex(q, { strict: true });
    const yearNum  = year && /^\d{4}$/.test(year) ? parseInt(year, 10) : null;
    const matchStg = yearNum ? { title: regex, year: yearNum } : { title: regex };

    let groups = await ExtractedLink.aggregate([
      { $match: matchStg },
      { $group: {
        _id: '$title',
        title:       { $first: '$title' },
        year:        { $first: '$year' },
        contentType: { $first: '$contentType' },
        isSeries:    { $first: '$isSeries' },
        linkCount:   { $sum: 1 },
        qualities:   { $addToSet: '$quality' },
        languages:   { $addToSet: '$language' },
      }},
      { $sort: { title: 1 } },
      { $limit: 200 },
    ]).option({ maxTimeMS: 12000 });
    if (!groups.length) {
      const looseRegex = buildTitleRegex(q, { strict: false });
      const looseMatch  = yearNum ? { title: looseRegex, year: yearNum } : { title: looseRegex };
      groups = await ExtractedLink.aggregate([
        { $match: looseMatch },
        { $group: {
          _id: '$title', title: { $first: '$title' }, year: { $first: '$year' },
          contentType: { $first: '$contentType' }, isSeries: { $first: '$isSeries' },
          linkCount: { $sum: 1 }, qualities: { $addToSet: '$quality' }, languages: { $addToSet: '$language' },
        }},
        { $sort: { title: 1 } },
        { $limit: 200 },
      ]).option({ maxTimeMS: 12000 });
    }

    if (!groups.length) {
      try {
        const msgs = await getJsonMessages();
        if (msgs) {
          const strictRe = buildTitleRegex(q, { strict: true });
          const looseRe2 = buildTitleRegex(q, { strict: false });
          const jsonGroups = new Map();
          for (const msg of msgs) {
            const rawText = telegramMessageText(msg);
            if (!rawText) continue;
            for (const block of splitMultiTitleMessage(rawText)) {
              let parsed; try { parsed = parseMessageBlock(block, msg.id, msg.date || null); } catch(_) { continue; }
              if (!parsed || !parsed.title || isJunkTitle(parsed.title) || !parsed.downloads?.length) continue;
              if (!strictRe.test(parsed.title) && !looseRe2.test(parsed.title)) continue;
              if (yearNum && parsed.year && parsed.year !== yearNum) continue;
              if (!jsonGroups.has(parsed.title)) {
                jsonGroups.set(parsed.title, {
                  _id: parsed.title, title: parsed.title, year: parsed.year,
                  contentType: parsed.contentType || 'movie', isSeries: parsed.isSeries || false,
                  linkCount: 0, qualities: [], languages: [], _fromJson: true,
                });
              }
              const g = jsonGroups.get(parsed.title);
              g.linkCount += parsed.downloads.reduce((a, d) =>
                a + (d.links || []).filter(lk => isAllowedTelegramDownloadUrl(normalizeTelegramUrl(lk && lk.url))).length, 0);
            }
          }
          groups = [...jsonGroups.values()].filter(g => g.linkCount > 0).sort((a, b) => a.title.localeCompare(b.title)).slice(0, 200);
        }
      } catch(_) { /* JSON scan failed silently */ }
    }

    res.json({ results: groups });
  } catch (err) {
    res.status(500).json({ error: err.message, results: [] });
  }
});

// ── GET /api/scrape/collection-links — fetch all download links for a title from ExtractedLink ──
router.get('/collection-links', auth, async (req, res) => {
  try {
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'DB not connected', links: [] });
    const ExtractedLink = require('../models/ExtractedLink');
    const title = (req.query.title || '').trim();
    if (!title) return res.json({ links: [] });

    const regex = new RegExp('^' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i');
    const links = await ExtractedLink.find({ title: regex })
      .select(COLLECTION_LINK_SELECT)
      .sort({ quality: -1, size: -1 })
      .maxTimeMS(8000)
      .lean();

    const enrichedLinks = links.map(link => ({ ...link, source: link.source || detectSource(link.filename || '') }));
    const variantAnalysis = analyzeVariantSet(enrichedLinks);
    const rankedLinks = rankVariantsForDisplay(enrichedLinks, { sizeTolerance: 0.08 });
    res.json({ title, count: rankedLinks.length, links: rankedLinks, variantAnalysis });
  } catch (err) {
    res.status(500).json({ error: err.message, links: [] });
  }
});

// ── GET /api/scrape/collection-links-fuzzy — ALL links for a keyword across all quality variants ──
router.get('/collection-links-fuzzy', auth, async (req, res) => {
  try {
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'DB not connected', links: [] });
    const ExtractedLink = require('../models/ExtractedLink');
    const q    = (req.query.q || '').trim();
    const year = (req.query.year || '').trim();
    if (!q) return res.json({ links: [] });

    const strictRegex = buildTitleRegex(q, { strict: true });
    let titleFilter = { title: strictRegex };
    let fileFilter  = { filename: strictRegex };
    if (year && /^\d{4}$/.test(year)) {
      const yr = parseInt(year, 10);
      titleFilter.year = yr;
      fileFilter.year  = yr;
    }

    const [titleLinks, fileLinks] = await Promise.all([
      ExtractedLink.find(titleFilter).select(COLLECTION_LINK_SELECT).lean(),
      ExtractedLink.find(fileFilter).select(COLLECTION_LINK_SELECT).lean(),
    ]);
    const seenInit = new Set(titleLinks.map(l => l.url));
    let links = [...titleLinks, ...fileLinks.filter(l => !seenInit.has(l.url))];

    if (links.length < 3) {
      const looseRegex = buildTitleRegex(q, { strict: false });
      const looseFilter = { $or: [{ title: looseRegex }, { filename: looseRegex }] };
      if (year && /^\d{4}$/.test(year)) looseFilter.year = parseInt(year, 10);
      const looseLinks = await ExtractedLink.find(looseFilter).select(COLLECTION_LINK_SELECT).lean();
      const seen2 = new Set(links.map(l => l.url));
      links = [...links, ...looseLinks.filter(l => !seen2.has(l.url))];
    }

    links = links.filter(l => {
      const u = normalizeTelegramUrl(l.bypassedUrl || l.url || '');
      return u && !SHORTENER_RE.test(u);
    });

    const seenUrls = new Set();
    links = links.filter(l => {
      const u = normalizeTelegramUrl(l.bypassedUrl || l.url || '');
      if (!u || seenUrls.has(u)) return false;
      seenUrls.add(u);
      return true;
    });

    const titles = [...new Set(links.map(l => l.title).filter(Boolean))];
    const displayTitle = titles.sort((a, b) => a.length - b.length)[0] || q;

    const enrichedLinks = links.map(link => ({ ...link, source: link.source || detectSource(link.filename || '') }));
    const variantAnalysis = analyzeVariantSet(enrichedLinks);
    const rankedLinks = rankVariantsForDisplay(enrichedLinks, { sizeTolerance: 0.08 });
    res.json({ query: q, year, displayTitle, count: rankedLinks.length, links: rankedLinks, variantAnalysis });
  } catch (err) {
    res.status(500).json({ error: err.message, links: [] });
  }
});

// ── GET /api/scrape/json-search-links — search telegram_export.json DIRECTLY ──
router.get('/json-search-links', auth, async (req, res) => {
  try {
    const q    = (req.query.q    || '').trim();
    const year = (req.query.year || '').trim();
    if (!q) return res.json({ links: [], source: 'json' });

    try { await fs.promises.access(EXPORT_FILE); }
    catch(_) { return res.json({ links: [], source: 'none', error: 'telegram_export.json not found. Upload via Scraper.' }); }

    const allMessages = await getJsonMessages();
    if (!allMessages) return res.status(500).json({ links: [], source: 'json', error: 'Failed to read JSON file.' });

    const strictRe = buildTitleRegex(q, { strict: true });
    const looseRe  = buildTitleRegex(q, { strict: false });
    const yearNum  = year && /^\d{4}$/.test(year) ? parseInt(year, 10) : null;

    const links    = [];
    const seenUrls = new Set();

    for (const msg of allMessages) {
      const rawText = telegramMessageText(msg);
      if (!rawText) continue;

      for (const block of splitMultiTitleMessage(rawText)) {
        let parsed;
        try { parsed = parseMessageBlock(block, msg.id, msg.date || null); } catch(_) { continue; }
        if (!parsed || !parsed.title || isJunkTitle(parsed.title) || !parsed.downloads?.length) continue;
        if (!strictRe.test(parsed.title) && !looseRe.test(parsed.title)) continue;
        if (yearNum && parsed.year && parsed.year !== yearNum) continue;

        for (const dl of (parsed.downloads || [])) {
          for (const lk of (dl.links || [])) {
            const url = normalizeTelegramUrl(lk && lk.url);
            if (!url || seenUrls.has(url) || SHORTENER_RE.test(url) || !isAllowedTelegramDownloadUrl(url)) continue;
            seenUrls.add(url);
            links.push({
              title:          parsed.title,
              rawTitle:       parsed.rawTitle || parsed.title,
              year:           parsed.year || null,
              messageYear:    parsed.messageYear ?? null,
              fileYear:       dl.fileYear || null,
              quality:        dl.quality || '',
              size:           dl.size || '',
              filename:       dl.filename || parsed.title || '',
              language:       dl.language || parsed.language || '',
              languageType:   dl.languageType || parsed.languageType || '',
              languageCount:  dl.languageCount ?? parsed.languageCount ?? 0,
              codec:          dl.codec || '',
              hdr:            dl.hdr || '',
              audio:          dl.audio || '',
              source:         dl.source || detectSource(dl.filename || ''),
              container:      dl.container || '',
              bitDepth:       dl.bitDepth || '',
              audioChannels:  dl.audioChannels || '',
              audioTracks:    Array.isArray(dl.audioTracks) && dl.audioTracks.length >= 2 ? dl.audioTracks : [],
              isRepack:       !!dl.isRepack,
              releaseType:    dl.releaseType || 'Original',
              isIMAX:         !!dl.isIMAX || !!parsed.isIMAX,
              aspectRatio:    dl.aspectRatio || parsed.aspectRatio || '',
              runtimeMinutes: parsed.runtimeMinutes ?? null,
              duration:       parsed.duration || '',
              certification:  parsed.certification || '',
              host:           lk.host || classifyUrl(url),
              url,
              bypassedUrl:    null,
              isSeries:       !!parsed.isSeries,
              contentType:    parsed.contentType || 'movie',
              season:         dl.season ?? parsed.season ?? null,
              episode:        dl.episode ?? parsed.episode ?? null,
              sourceAccount:  String(msg.sourceAccount || ''),
            });
          }
        }
      }
    }

    const displayTitle = links.length ? links[0].title : q;
    res.json({ query: q, year, displayTitle, count: links.length, links, source: 'json' });
  } catch (err) {
    res.status(500).json({ error: err.message, links: [], source: 'json' });
  }
});

// ── POST /api/scrape/filename-cleaner ──────────────────────────────────────
// Input:  { rawText: "..." }  OR  { entries: [{ filename, size?, urls: ['https://...'] }] }
// Output: { title, year, contentType, cleanedFilenames: ['...'], json: [...], markdownOutput }
router.post('/filename-cleaner', auth, (req, res) => {
  try {
    const rawText = typeof req.body?.rawText === 'string' ? req.body.rawText.trim() : '';
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];

    if (!rawText && !entries.length) {
      return res.status(400).json({ error: 'Provide rawText or entries array' });
    }

    const result = rawText ? cleanRawText(rawText) : cleanEntries(entries);
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
