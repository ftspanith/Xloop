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
const { analyzeVariantSet } = require('../utils/variant-intelligence');
const { getUploadGeneration, abortUploads, isUploadGenerationCurrent } = require('../utils/upload-control');
const { getLinkPurposeMap, shouldSkipMessageForImport, isImportableLink } = require('../utils/message-filter');
const { normalizeDownloadUrl, comparableUrl, isBareDomainUrl, isJunkDownloadUrl } = require('../utils/link-normalization');
const { resolveTelegramImportData } = require('../utils/telegram-import');
const { resolveMissingSizes } = require('../utils/link-size-scraper');
// Expose the shared abort action to routes/orchestrator.js.
router.abortUploads = abortUploads;

const ROOT          = path.join(__dirname, '..');
const SCRAPE_SCRIPT = path.join(ROOT, 'scrape_api.js');
const os = require('os');
const EXPORT_FILE   = process.env.VERCEL ? path.join(os.tmpdir(), 'telegram_export.json') : path.join(ROOT, 'telegram_export.json');

/**
 * Resolve sizes only for a small, bounded set of recognized file-host pages.
 * The helper rejects non-provider hosts and private/reserved IP destinations.
 * Links that cannot be inspected are still retained by the importer.
 */
router.post('/resolve-missing-sizes', auth, async (req, res) => {
  try {
    const links = req.body && req.body.links;
    if (!Array.isArray(links)) {
      return res.status(400).json({ error: 'links must be an array', results: [] });
    }
    if (links.length > 100) {
      return res.status(413).json({ error: 'A maximum of 100 links can be checked per request.', results: [] });
    }
    const result = await resolveMissingSizes(links, { limit: 20, concurrency: 5 });
    return res.json({ ok: true, ...result });
  } catch (error) {
    return res.status(500).json({ error: 'Could not inspect missing file sizes.', results: [] });
  }
});


// ── Sync status helpers — stored in MongoDB so they persist on Vercel ────────
const SYNC_CACHE_KEY = '_scrape_sync_status';

async function getSyncStatus() {
  try {
    const PipelineCache = require('../models/PipelineCache');
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1)
      await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000, family: 4 });
    const doc = await PipelineCache.findOne({ key: SYNC_CACHE_KEY }).lean();
    return doc && doc.data ? doc.data : {};
  } catch { return {}; }
}

async function saveSyncStatus(history) {
  try {
    const PipelineCache = require('../models/PipelineCache');
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1)
      await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000, family: 4 });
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
    const data = await getSyncStatus();
    res.json(data);
  } catch (e) {
    res.json({});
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
  res.json({
    // Account 1 channels
    channels: [
      2121685058, 1460307412, 3854487392, 3649684713,
      2676653332, 4234578006, 3619204173, 2785355990,
      3374719986, 2271910467, 3927502894, 3354192797,
      3579217190, 3952255152, 2640824484, 4355201143,
      2252012526, 4372491493, 3881216988, 4430701213,
    ],
    // Account 2 channels — rare/high-quality content (25 channels)
    channels2: [
      3891693982, 3967038425, 4338151063, 3756853704,
      2527964888, 3726186044, 3343698175, 3969393145,
      3082945471, 3059521452, 3055056854, 2271910467,
      2450674815, 3525397380, 1938120386, 2315546515,
      2534024342, 2178445230, 3902323266, 3221104139,
      3834971910, 3426472755, 1688511757, 3943432706,
      3167107720,
    ],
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
    const { parseMessageBlock, classifyUrl, isJunkTitle } = require('../utils/parser');

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ message: 'No files received. Use multipart/form-data with field name "files".' });
    }

    // Parse all uploaded files as JSON and merge into one list
    let allExports = [];
    for (const file of req.files) {
      let parsed;
      try {
        parsed = JSON.parse(file.buffer.toString('utf8'));
      } catch(e) {
        return res.status(400).json({ message: `File "${file.originalname}" is invalid JSON: ${e.message}` });
      }
      allExports.push(parsed);
    }

    // Flatten: single export or array of exports
    const data = allExports.length === 1 ? allExports[0] : allExports;

    // Support single OR multiple export files:
    //   Single: { messages: [...] }  OR  [...]
    //   Multi:  [ { messages: [...] }, { messages: [...] }, ... ]
    let allMessages;
    if (Array.isArray(data)) {
      // Could be array of messages OR array of export objects
      if (data.length > 0 && data[0] && typeof data[0] === 'object' && Array.isArray(data[0].messages)) {
        // Array of exports → merge all
        allMessages = data.flatMap(d => d.messages || []);
      } else {
        // Raw array of messages
        allMessages = data;
      }
    } else if (data.messages && Array.isArray(data.messages)) {
      allMessages = data.messages;
    } else {
      return res.status(400).json({ message: 'Invalid format. Expected { messages:[...] }, an array of messages, or an array of exports.' });
    }

    // Global dedup by channel_id:message_id (handles overlapping files)
    const msgMap = new Map();
    for (const m of allMessages) {
      const key = `${m.channel_id || '0'}:${m.id}`;
      if (!msgMap.has(key)) msgMap.set(key, m);
    }
    const messages = [...msgMap.values()];
    const rawCount = allMessages.length;
    const dedupCount = rawCount - messages.length;

    // ── Run extraction inline (same logic as extract_links.js) ───────────────
    // We extract here instead of storing raw JSON (raw JSON = 50MB+ > MongoDB 16MB limit)
    const HOST_PRIORITY = ['GDFlix','HubCloud','FilePress','DTFlix','TMBCloud','Direct','Download'];
    // MAX_HOSTS removed — store ALL URLs per file, not just 3 per host type.
    // The collection master needs every available cloud link for a given movie.
    const hostRank = h => { const i = HOST_PRIORITY.indexOf(h); return i === -1 ? 99 : i; };
    const isJunkUrl = isJunkDownloadUrl;
        const slotKey = e => {
      const sz = (e.size||'').replace(/\s/g,'').toLowerCase();
      const fn = (e.filename||'').toLowerCase().trim().slice(0,80);
      let d = '';
      if (!sz && !fn) { try { d = new URL(e.url).hostname.replace('www.',''); } catch { d = e.url.slice(0,40); } }
      return `${(e.quality||'HD').toLowerCase()}|${sz}|${fn}|${(e.language||'').toLowerCase()}|${e.season??''}|${e.episode??''}|${e.isSeasonPack?'pack':'episode'}|${e.seasonStart??''}|${e.seasonEnd??''}|${d}`;
    };

    const extracted = []; const shortlinks = [];
    const seenUrls = new Set();
    let skipped = 0;

    for (const msg of messages) {
      if (shouldSkipMessageForImport(msg)) { skipped++; continue; }
      const linkPurposes = getLinkPurposeMap(msg);
      const { rawText, parsed, parserConfirmedUrls } = resolveTelegramImportData(msg, parseMessageBlock);
      if (!rawText.trim() || !parsed) { skipped++; continue; }

      const msgSlots = new Map();
      const messageSeenUrls = new Set();
      for (const dl of parsed.downloads) {
        const lang = dl.language || parsed.language || '';
        if (!dl.size && !dl.filename && !lang && dl.season === null && !parsed.title) continue;
        for (const link of dl.links) {
          const url = normalizeDownloadUrl(link.url);
          const urlKey = comparableUrl(url);
          if (!isImportableLink(url, linkPurposes, { parserConfirmed: parserConfirmedUrls.has(String(link.url).trim()) }) || isBareDomainUrl(url) || isJunkUrl(url) || seenUrls.has(urlKey) || messageSeenUrls.has(urlKey)) continue;
          const urlType = classifyUrl(url);
          if (urlType === 'Ignore' || urlType === 'Paste') continue;
          const entry = { messageId: parsed.messageId, title: parsed.title, year: parsed.year,
            contentType: parsed.contentType, isSeries: parsed.isSeries,
            season: dl.season??parsed.season, episode: dl.episode??parsed.episode,
            isSeasonPack: !!(dl.isSeasonPack || parsed.isSeasonPack),
            seasonStart: dl.seasonStart ?? parsed.seasonStart ?? null,
            seasonEnd: dl.seasonEnd ?? parsed.seasonEnd ?? null,
            language: lang, quality: dl.quality, size: dl.size, filename: dl.filename,
            container: dl.container || '', codec: dl.codec || '', hdr: dl.hdr || '', audio: dl.audio || '', bitDepth: dl.bitDepth || '', audioChannels: dl.audioChannels || '', source: dl.source || '',
            host: urlType, url, bypassedUrl: null,
            isFast: /gdflix|hubcloud|gdlink|tmbcloud|fpgo|filebee/i.test(url),
            imdbId: parsed.imdbId||null, tmdbIdHint: parsed.tmdbIdHint||null };
          messageSeenUrls.add(urlKey);
          if (urlType === 'Shortlink') { shortlinks.push(entry); seenUrls.add(urlKey); continue; }
          const sk = slotKey(entry);
          if (msgSlots.has(sk)) {
            // Allow ALL URLs for the same file slot — same file can have multiple GDFlix/HubCloud links.
            // Only skip true duplicates (already seen by global seenUrls check above).
            msgSlots.get(sk).push(entry);
          } else { msgSlots.set(sk, [entry]); }
        }
      }
      for (const sl of msgSlots.values()) {
        sl.sort((a,b)=>hostRank(a.host)-hostRank(b.host));
        for (const e of sl) { seenUrls.add(comparableUrl(e.url)); extracted.push(e); }
      }
    }

    // Merge shortlinks in
    const allLinks = [...extracted, ...shortlinks];

    // ── Save to ExtractedLink collection (one doc per link — no 16MB limit) ──
    // Each upload gets a batch ID so we can atomically replace the previous batch.
    const ExtractedLink = require('../models/ExtractedLink');

    // Safety: never let an empty/fully-filtered export erase the current collection.
    // In replace mode the old implementation reached deleteMany() even when parsing
    // produced zero links, wiping every previously imported batch.
    if (allLinks.length === 0) {
      const existingCount = await ExtractedLink.countDocuments({}).catch(() => 0);
      return res.status(422).json({
        message: 'No importable download links were found. Existing stored links were left untouched.',
        count: 0,
        totalCount: existingCount,
        messages: messages.length,
        rawMessages: rawCount,
        skipped,
        mergeMode: req.query.merge === 'true',
      });
    }

    const mergeMode = req.query.merge === 'true'; // ?merge=true = add to existing (multi-account)
    const batchId = `batch_${Date.now()}`;

    // In merge mode: filter out URLs already stored in any existing batch
    // This prevents exact-duplicate URLs from being saved twice across accounts.
    // Different URL for same file (mirror on different host) IS kept — pipeline handles slot merge.
    let linksToSave = allLinks;
    if (mergeMode) {
      // Get all URLs already stored so we can skip exact duplicates
      const existingUrls = new Set(
        (await ExtractedLink.find({}, 'url').lean()).map(d => comparableUrl(d.url))
      );
      const before = linksToSave.length;
      linksToSave = linksToSave.filter(e => !existingUrls.has(comparableUrl(e.url)));
      const skippedDupes = before - linksToSave.length;
      if (skippedDupes > 0) console.log(`[merge] Skipped ${skippedDupes} exact-duplicate URLs from previous account`);
    }

    // Tag all entries with this batch ID
    linksToSave.forEach(e => { e.uploadBatch = batchId; });

    // Insert new batch in chunks of 500
    const CHUNK = 500;
    for (let i = 0; i < linksToSave.length; i += CHUNK) {
      await ExtractedLink.insertMany(linksToSave.slice(i, i + CHUNK), { ordered: false });
    }

    // In REPLACE mode (default): delete all previous batches — fresh start
    // In MERGE mode: keep all existing batches — accumulate across accounts
    if (!mergeMode) {
      await ExtractedLink.deleteMany({ uploadBatch: { $ne: batchId } });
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
      fs.writeFileSync(path.join(os.tmpdir(), 'links_for_bypasser.json'), JSON.stringify(linksToSave));
      fs.writeFileSync(path.join(os.tmpdir(), 'shortlinks_report.json'), JSON.stringify(shortlinks));
    } catch(_) {}

    // ── Write telegram_export.json to disk for json-search-links endpoint ──────
    // In REPLACE mode: overwrite with new messages only
    // In MERGE mode: load existing messages, merge new ones in (dedup by channel:msgId)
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

    const dedupNote = dedupCount > 0 ? ` (${dedupCount} duplicate messages removed across files)` : '';
    const modeNote  = mergeMode ? ` [MERGE MODE — total across all accounts: ${totalCount} links]` : '';
    res.json({
      message: `[DONE] Extracted ${linksToSave.length} new links from ${messages.length} messages (${skipped} skipped)${dedupNote}${modeNote}. Saved to MongoDB. Run Full Pipeline now.`,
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
    const available = realCount > 0 || tmpExists;
    res.json({
      available,
      source: realCount > 0 ? 'mongodb' : tmpExists ? 'tmp' : 'none',
      count: realCount > 0 ? realCount : (cache?.count || 0),
      savedAt: cache ? cache.savedAt : null,
    });
  } catch (err) {
    res.json({ available: false, source: 'error', error: err.message });
  }
});

// ── POST /api/scrape/save-extracted — save pre-extracted links from client-side parsing ──
// Supports chunked uploads: client sends 400 links at a time with the same batchId.
// On isFinal=true, cleans up old batches and updates PipelineCache.
// ── GET /api/scrape/upload-generation — start a generation-bound upload session ──
router.get('/upload-generation', auth, async (req, res) => {
  try {
    res.json({ uploadGeneration: await getUploadGeneration() });
  } catch (err) {
    res.status(503).json({ message: `Could not start upload session: ${err.message}` });
  }
});

// ── POST /api/scrape/save-extracted — save pre-extracted links from client-side parsing ──
// Every chunk carries the generation token issued before the first chunk.
// Stop/Wipe increments the MongoDB generation and invalidates all existing chunks.
router.post('/save-extracted', auth, express.json({ limit: '4mb' }), async (req, res) => {
  try {
    const {
      links,
      batchId: incomingBatchId,
      uploadGeneration: incomingUploadGeneration,
      isFinal,
      messageCount,
      skipped,
    } = req.body || {};

    if (!Array.isArray(links)) {
      return res.status(400).json({ message: 'No links array provided.' });
    }
    if (links.length === 0) {
      return res.status(400).json({ message: 'The links array is empty. Nothing was saved.' });
    }

    const ExtractedLink = require('../models/ExtractedLink');
    const PipelineCache = require('../models/PipelineCache');
    const currentGeneration = await getUploadGeneration();

    // Every first and subsequent chunk must belong to the current upload session.
    // This rejects delayed requests that arrive after Stop/Wipe as well.
    if (!isUploadGenerationCurrent(incomingUploadGeneration, currentGeneration)) {
      let cleanupError = null;
      if (incomingBatchId) {
        try {
          await ExtractedLink.deleteMany({ uploadBatch: incomingBatchId });
        } catch (err) {
          cleanupError = err.message;
        }
      }
      return res.status(409).json({
        aborted: true,
        message: 'Upload session expired or was cancelled. Start a new upload.',
        batchId: incomingBatchId || null,
        cleanupError,
      });
    }

    const uploadGeneration = Number(incomingUploadGeneration);
    const batchId = incomingBatchId || `batch_${Date.now()}`;
    const mergeMode = req.query.merge === 'true';
    const sourceAccount = ['1', '2'].includes(String(req.query.account || ''))
      ? String(req.query.account)
      : '';

    const isAborted = async () => {
      const latestGeneration = await getUploadGeneration();
      return !isUploadGenerationCurrent(uploadGeneration, latestGeneration);
    };

    const abortResponse = async () => {
      let cleanupError = null;
      try {
        // Remove only this upload's partial batch; prior batches remain untouched.
        await ExtractedLink.deleteMany({ uploadBatch: batchId });
      } catch (err) {
        cleanupError = err.message;
      }
      return res.status(409).json({
        aborted: true,
        message: 'Upload was cancelled. Please start a new upload.',
        batchId,
        cleanupError,
      });
    };

    if (await isAborted()) return await abortResponse();

    // Normalize and validate every link before either merge or replace mode writes it.
    const incomingUrls = new Set();
    const validLinks = [];
    for (const entry of links) {
      if (!entry || typeof entry !== 'object') continue;
      entry.url = normalizeDownloadUrl(entry.url);
      const urlKey = comparableUrl(entry.url);
      if (!entry.url || isBareDomainUrl(entry.url) || isJunkDownloadUrl(entry.url) || incomingUrls.has(urlKey)) continue;
      incomingUrls.add(urlKey);
      entry.uploadBatch = batchId;
      if (sourceAccount) entry.sourceAccount = sourceAccount;
      validLinks.push(entry);
    }
    links.splice(0, links.length, ...validLinks);
    if (!links.length) return res.status(422).json({ message: 'No valid full download URLs remain after validation. Existing links were left untouched.' });

    const CHUNK = 500;
    // Load the existing URL set once; repeated full-collection scans per chunk
    // become quadratic for large exports.
    const existingUrls = mergeMode
      ? new Set((await ExtractedLink.find({}, 'url').lean()).map(e => comparableUrl(e.url)))
      : new Set();

    for (let i = 0; i < links.length; i += CHUNK) {
      if (await isAborted()) return await abortResponse();

      const slice = links.slice(i, i + CHUNK);
      if (mergeMode) {
        // Merge mode: compare exact canonical URL identities against the loaded set.
        if (await isAborted()) return await abortResponse();
        const seenIncoming = new Set();
        const uniqueLinks = slice.filter(l => {
          const key = comparableUrl(l.url);
          if (!l.url || isBareDomainUrl(l.url) || existingUrls.has(key) || seenIncoming.has(key)) return false;
          seenIncoming.add(key);
          return true;
        });
        if (uniqueLinks.length > 0) {
          await ExtractedLink.insertMany(uniqueLinks, { ordered: false });
          for (const link of uniqueLinks) existingUrls.add(comparableUrl(link.url));
        }
      } else {
        // Replace mode: insert everything.
        await ExtractedLink.insertMany(slice, { ordered: false });
      }

      if (await isAborted()) return await abortResponse();
    }

    // Only finalize on the last chunk.
    if (isFinal) {
      if (await isAborted()) return await abortResponse();

      if (!mergeMode) {
        // Replace mode: delete all other batches only after the complete upload arrived.
        await ExtractedLink.deleteMany({ uploadBatch: { $ne: batchId } });
      }

      // In merge mode, keep all existing batches and count the total across all.
      const totalCount = mergeMode
        ? await ExtractedLink.countDocuments()
        : await ExtractedLink.countDocuments({ uploadBatch: batchId });

      await PipelineCache.findOneAndUpdate(
        { key: 'extracted_links' },
        {
          key: 'extracted_links',
          data: { batchId, count: totalCount, mergeMode, uploadGeneration },
          count: totalCount,
          savedAt: new Date(),
        },
        { upsert: true, new: true }
      );

      try { fs.unlinkSync(path.join(os.tmpdir(), 'links_for_bypasser.json')); } catch(_) {}
      try { fs.unlinkSync(path.join(os.tmpdir(), 'shortlinks_report.json')); } catch(_) {}
      const modeNote = mergeMode ? ` [MERGE — total across all accounts: ${totalCount}]` : '';
      return res.json({
        message: `[DONE] Extracted ${totalCount} links from ${messageCount || '?'} messages (${skipped || 0} skipped)${modeNote}. Saved to MongoDB. Run Full Pipeline now.`,
        count: totalCount,
        batchId,
        uploadGeneration,
        mergeMode,
      });
    }

    // Intermediate chunk — the client reuses both values on every subsequent chunk.
    if (await isAborted()) return await abortResponse();
    return res.json({ batchId, uploadGeneration, inserted: links.length });
  } catch (err) {
    res.status(500).json({ message: `Save failed: ${err.message}` });
  }
});

// ── Shared: build a flexible title regex that matches both space- and dot-separated formats ──
// "Hi Nanna" → /^Hi[\s.]+Nanna(?=[\s.\(\[\-_0-9]|$)/i
// "Iron Man" → /^Iron[\s.]+Man(?=[\s.\(\[\-_0-9]|$)/i
// "RRR"      → /^RRR(?=[\s.\(\[\-_0-9]|$)/i
// This handles both "Hi Nanna (2023) 4K..." and "Hi.Nanna.2023.2160p..." (torrent filenames).
function buildTitleRegex(q, { strict = true } = {}) {
  const parts = q.trim().split(/\s+/).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const body  = parts.join('[\\s._\\-]+');   // space, dot, underscore, or hyphen between words
  const tail  = strict ? '(?=[\\s._\\-(\\[0-9]|$)' : '';  // word-boundary: "Hi" ≠ "Hichki"
  return new RegExp('^' + body + tail, 'i');
}

function buildContentTypeMatch(contentType) {
  if (!contentType) return {};
  const fallbackType = contentType === 'anime' ? 'series' : contentType;
  return { $or: [{ contentType }, { contentType: { $in: ['', null] }, type: fallbackType }] };
}

// ── JSON Cache — parse telegram_export.json once, reuse for all collection requests ──
// Prevents reading & parsing 50MB+ file on every collection title lookup.
// Cache is invalidated automatically when the file changes (mtime check).
let _jsonCache = null;  // { messages: [], mtime: Number }

async function getJsonMessages() {
  try {
    const stat  = await fs.promises.stat(EXPORT_FILE);
    const mtime = stat.mtimeMs;
    if (_jsonCache && _jsonCache.mtime === mtime) return _jsonCache.messages; // cache hit
    const raw   = await fs.promises.readFile(EXPORT_FILE, 'utf8');
    const data  = JSON.parse(raw);
    let msgs = [];
    if (Array.isArray(data)) {
      msgs = Array.isArray(data[0]?.messages) ? data.flatMap(d => d.messages || []) : data;
    } else if (data.messages) {
      msgs = data.messages;
    }
    // Dedup by channel_id:message_id
    const seen = new Set(); const deduped = [];
    for (const m of msgs) {
      const k = `${m.channel_id||'0'}:${m.id}`;
      if (!seen.has(k)) { seen.add(k); deduped.push(m); }
    }
    _jsonCache = { messages: deduped, mtime };
    return deduped;
  } catch(_) { return null; }
}

// ── Shared shortener filter — used by both json-search-links and collection-links-fuzzy ──
const SHORTENER_FILTER_RE = /fpgo\.xyz|filepress\.|bit\.ly|tinyurl\.com|gplinks\.co|vplink\.in|dtflix\.ink|dd-stream\.vercel\.app|driveleech\.|linkshost\.|shareus\.|ouo\.io|adf\.ly|youtu\.be|youtube\.com|t\.me|instafily\.|link\.sharechat/i;

// ── GET /api/scrape/collection-search — search ExtractedLink by title (from uploaded JSON) ──
// Returns distinct title groups matching the query, ordered by title.
router.get('/collection-search', auth, async (req, res) => {
  try {
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'DB not connected', results: [] });
    const ExtractedLink = require('../models/ExtractedLink');
    const q    = (req.query.q    || '').trim();
    const year = (req.query.year || '').trim();
    const contentType = (req.query.type || '').trim().toLowerCase();
    if (!q) return res.json({ results: [] });

    // Use flexible regex: handles space- AND dot-separated title formats
    const regex    = buildTitleRegex(q, { strict: true });
    const yearNum  = year && /^\d{4}$/.test(year) ? parseInt(year, 10) : null;
    const matchStg = { title: regex, ...(yearNum ? { year: yearNum } : {}), ...buildContentTypeMatch(contentType) };

    // Fallback: if strict matches nothing, try non-strict (substring)
    let groups = await ExtractedLink.aggregate([
      { $match: matchStg },
      { $group: {
        _id: { title: '$title', year: '$year', contentType: '$contentType' },
        title:       { $first: '$title' }, year: { $first: '$year' },
        contentType: { $first: '$contentType' },
        isSeries:    { $first: '$isSeries' },
        isSeasonPack:{ $max: '$isSeasonPack' },
        linkCount:   { $sum: 1 },
        qualities:   { $addToSet: '$quality' },
        languages:   { $addToSet: '$language' },
      }},
      { $sort: { title: 1 } },
      { $limit: 200 },  // increased from 50 — wide queries return more title groups
    ]).option({ maxTimeMS: 12000 });
    if (!groups.length) {
      // Strict DB search found nothing — fall back to loose substring search
      const looseRegex = buildTitleRegex(q, { strict: false });
      const looseMatch  = { title: looseRegex, ...(yearNum ? { year: yearNum } : {}), ...buildContentTypeMatch(contentType) };
      groups = await ExtractedLink.aggregate([
        { $match: looseMatch },
        { $group: {
          _id: { title: '$title', year: '$year', contentType: '$contentType' },
          title: { $first: '$title' }, year: { $first: '$year' },
          contentType: { $first: '$contentType' }, isSeries: { $first: '$isSeries' },
          isSeasonPack: { $max: '$isSeasonPack' },
          linkCount: { $sum: 1 }, qualities: { $addToSet: '$quality' }, languages: { $addToSet: '$language' },
        }},
        { $sort: { title: 1 } },
        { $limit: 200 },
      ]).option({ maxTimeMS: 12000 });
    }

    // If DB has nothing — also scan JSON directly so batch import doesn't say "not found"
    // when the title exists in the JSON but not yet in the DB (e.g. DB was never re-uploaded).
    if (!groups.length) {
      try {
        const msgs = await getJsonMessages();
        if (msgs) {
          const { parseMessageBlock, isJunkTitle } = require('../utils/parser');
          const strictRe = buildTitleRegex(q, { strict: true });
          const looseRe2 = buildTitleRegex(q, { strict: false });
          const jsonGroups = new Map();
          for (const msg of msgs) {
            let rawText = '';
            if (typeof msg.text === 'string') rawText = msg.text;
            else if (Array.isArray(msg.text)) rawText = msg.text.map(p =>
              typeof p === 'string' ? p : (p.type === 'text_link' && p.href ? `${p.text}\n${p.href}\n` : p.text||'')).join('');
            if (!rawText.trim()) continue;
            let parsed; try { parsed = parseMessageBlock(rawText, msg.id); } catch(_) { continue; }
            if (!parsed || !parsed.title || isJunkTitle(parsed.title) || !parsed.downloads?.length) continue;
            if (!strictRe.test(parsed.title) && !looseRe2.test(parsed.title)) continue;
            // Year filter — only apply if both query year and parsed year are known
            if (yearNum && parsed.year !== yearNum) continue;
            if (contentType && (parsed.contentType || 'movie') !== contentType) continue;
            const groupKey = [parsed.title, parsed.year || '', parsed.contentType || 'movie'].join('|');
            if (!jsonGroups.has(groupKey)) {
              jsonGroups.set(groupKey, { _id: groupKey, title: parsed.title, year: parsed.year,
                contentType: parsed.contentType || 'movie', isSeries: parsed.isSeries || false,
                isSeasonPack: !!parsed.isSeasonPack, linkCount: 0,
                qualities: [], languages: [], _fromJson: true });
            }
            const g = jsonGroups.get(groupKey);
            g.linkCount += parsed.downloads.reduce((a,d) => a + (d.links||[]).length, 0);
          }
          groups = [...jsonGroups.values()].sort((a,b) => a.title.localeCompare(b.title)).slice(0, 200);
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
    const year = (req.query.year || '').trim();
    const contentType = (req.query.type || '').trim().toLowerCase();
    if (!title) return res.json({ links: [] });

    const regex = new RegExp('^' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i');
    const filter = { title: regex };
    if (/^\d{4}$/.test(year)) filter.year = Number(year);
    Object.assign(filter, buildContentTypeMatch(contentType));
    const links = await ExtractedLink.find(filter)
      .select('title year quality size filename language host url bypassedUrl isSeries season episode isSeasonPack seasonStart seasonEnd contentType codec hdr audio bitDepth audioChannels sourceAccount')
      .sort({ quality: -1, size: -1 })
      .maxTimeMS(8000)
      .lean();

    const variantAnalysis = analyzeVariantSet(links.map(link => ({ ...link, source: require('../utils/parser').detectSource(link.filename || '') })));
    res.json({ title, count: links.length, links, variantAnalysis });
  } catch (err) {
    res.status(500).json({ error: err.message, links: [] });
  }
});

// ── GET /api/scrape/collection-links-fuzzy — ALL links for a keyword across all quality variants ──
// Searches ExtractedLink titles by PREFIX regex (index-efficient) — since Telegram titles
// always start with the movie name (e.g. "Iron Man (2008) 2160p BLURAY..." starts with "Iron Man").
// Returns ALL matching links across every quality/format variant for the given title.
router.get('/collection-links-fuzzy', auth, async (req, res) => {
  try {
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'DB not connected', links: [] });
    const ExtractedLink = require('../models/ExtractedLink');
    const q    = (req.query.q || '').trim();
    const year = (req.query.year || '').trim();
    const contentType = (req.query.type || '').trim().toLowerCase();
    if (!q) return res.json({ links: [] });

    // Build flexible regex: "Hi Nanna" matches both "Hi Nanna (2023) 4K..." AND "Hi.Nanna.2023.2160p..."
    // Strategy 1: strict (word-boundary after title) — prevents "Hi" matching "Hichki"
    const strictRegex = buildTitleRegex(q, { strict: true });
    // Search BOTH title and filename fields.
    // title = clean movie name ("Hi Nanna"). filename = full torrent string ("Hi.Nanna.2023.2160p...").
    // A single message can have the movie name in title but its individual files listed under filename.
    let titleFilter = { title: strictRegex };
    let fileFilter  = { filename: strictRegex };
    if (year && /^\d{4}$/.test(year)) {
      const yr = parseInt(year, 10);
      titleFilter.year = yr;
      fileFilter.year  = yr;
    }
    Object.assign(titleFilter, buildContentTypeMatch(contentType));
    Object.assign(fileFilter, buildContentTypeMatch(contentType));

    const [titleLinks, fileLinks] = await Promise.all([
      ExtractedLink.find(titleFilter)
        .select('title year quality size filename language host url bypassedUrl isSeries season episode isSeasonPack seasonStart seasonEnd contentType codec hdr audio bitDepth audioChannels sourceAccount')
        .lean(),
      ExtractedLink.find(fileFilter)
        .select('title year quality size filename language host url bypassedUrl isSeries season episode isSeasonPack seasonStart seasonEnd contentType codec hdr audio bitDepth audioChannels sourceAccount')
        .lean(),
    ]);
    const seenInit = new Set(titleLinks.map(l => l.url));
    let links = [...titleLinks, ...fileLinks.filter(l => !seenInit.has(l.url))];

    // Strategy 2: if combined result <3, retry with loose regex (no word-boundary)
    if (links.length < 3) {
      const looseRegex = buildTitleRegex(q, { strict: false });
      const looseFilter = { $or: [{ title: looseRegex }, { filename: looseRegex }] };
      if (year && /^\d{4}$/.test(year)) looseFilter.year = parseInt(year, 10);
      if (contentType) looseFilter.$and = [buildContentTypeMatch(contentType)];
      const looseLinks = await ExtractedLink.find(looseFilter)
        .select('title year quality size filename language host url bypassedUrl isSeries season episode isSeasonPack seasonStart seasonEnd contentType codec hdr audio bitDepth audioChannels sourceAccount')
        .lean();
      const seen2 = new Set(links.map(l => l.url));
      links = [...links, ...looseLinks.filter(l => !seen2.has(l.url))];
    }

    // ── Filter out shortener/redirector links — keep only real cloud storage ──
    // Filter shorteners using shared SHORTENER_RE constant
    links = links.filter(l => {
      const u = (l.bypassedUrl || l.url || '');
      return u && !SHORTENER_RE.test(u);
    });

    // Deduplicate by URL
    const seenUrls = new Set();
    links = links.filter(l => {
      const u = l.bypassedUrl || l.url || '';
      if (!u || seenUrls.has(u)) return false;
      seenUrls.add(u);
      return true;
    });

    // Build a clean display title: pick the shortest title (most likely the clean base title)
    const titles = [...new Set(links.map(l => l.title).filter(Boolean))];
    const displayTitle = titles.sort((a, b) => a.length - b.length)[0] || q;

    const variantAnalysis = analyzeVariantSet(links.map(link => ({ ...link, source: require('../utils/parser').detectSource(link.filename || '') })));
    res.json({ query: q, year, displayTitle, count: links.length, links, variantAnalysis });
  } catch (err) {
    res.status(500).json({ error: err.message, links: [] });
  }
});


// ── GET /api/scrape/json-search-links — search telegram_export.json DIRECTLY ──
// Bypasses DB — reads raw JSON, parses with real parser, returns ALL matching links.
// Uses module-level cache (getJsonMessages) — JSON only read/parsed when file changes.
router.get('/json-search-links', auth, async (req, res) => {
  try {
    const q    = (req.query.q    || '').trim();
    const year = (req.query.year || '').trim();
    const contentType = (req.query.type || '').trim().toLowerCase();
    if (!q) return res.json({ links: [], source: 'json' });

    // Check file exists without blocking
    try { await fs.promises.access(EXPORT_FILE); }
    catch(_) { return res.json({ links: [], source: 'none', error: 'telegram_export.json not found. Upload via Scraper.' }); }

    // Get cached messages (async, non-blocking)
    const allMessages = await getJsonMessages();
    if (!allMessages) return res.status(500).json({ links: [], source: 'json', error: 'Failed to read JSON file.' });

    const { parseMessageBlock, isJunkTitle } = require('../utils/parser');

    // Use shared buildTitleRegex for consistent matching logic
    const strictRe = buildTitleRegex(q, { strict: true });
    const looseRe  = buildTitleRegex(q, { strict: false });
    const yearNum  = year && /^\d{4}$/.test(year) ? parseInt(year, 10) : null;

    const links    = [];
    const seenUrls = new Set();

    for (const msg of allMessages) {
      // Extract raw text from message (same logic as upload-export route)
      let rawText = '';
      if (typeof msg.text === 'string') rawText = msg.text;
      else if (Array.isArray(msg.text)) rawText = msg.text.map(p => {
        if (typeof p === 'string') return p;
        if (p.type === 'text_link' && p.href) return `${p.text}\n${p.href}\n`;
        return p.text || '';
      }).join('');
      if (msg.reply_markup?.inline_keyboard) {
        for (const row of msg.reply_markup.inline_keyboard)
          for (const btn of (row||[])) if (btn.url) rawText += `\n${btn.url}`;
      }
      if (!rawText.trim()) continue;

      let parsed;
      try { parsed = parseMessageBlock(rawText, msg.id); } catch(_) { continue; }
      if (!parsed || !parsed.title || isJunkTitle(parsed.title) || !parsed.downloads?.length) continue;

      // Title must match query (strict first, loose fallback)
      if (!strictRe.test(parsed.title) && !looseRe.test(parsed.title)) continue;
      // Year filter: only filter if BOTH query year AND parsed year are known
      if (yearNum && parsed.year !== yearNum) continue;
      if (contentType && (parsed.contentType || 'movie') !== contentType) continue;

      // Collect ALL links from all download slots — no host cap
      for (const dl of (parsed.downloads || [])) {
        for (const lk of (dl.links || [])) {
          const url = (lk.url || '').trim();
          if (!url || seenUrls.has(url) || SHORTENER_RE.test(url)) continue;
          seenUrls.add(comparableUrl(url));
          links.push({
            title:       parsed.title,
            year:        parsed.year   || null,
            quality:     dl.quality   || '',
            size:        dl.size      || '',
            filename:    dl.filename  || parsed.title || '',
            language:    dl.language  || parsed.language || '',
            host:        lk.host     || '',
            url,
            bypassedUrl: null,   // raw JSON has no bypassed URLs — they come from pipeline bypass step
            isSeries:    parsed.isSeries   || false,
            contentType: parsed.contentType || 'movie',
            isSeasonPack: !!(dl.isSeasonPack || parsed.isSeasonPack),
            seasonStart: dl.seasonStart ?? parsed.seasonStart ?? null,
            seasonEnd:   dl.seasonEnd ?? parsed.seasonEnd ?? null,
            season:      dl.season   ?? parsed.season  ?? null,
            episode:     dl.episode  ?? parsed.episode ?? null,
          });
        }
      }
    }

    const displayTitle = links.length ? links[0].title : q;
    res.json({ query: q, year, displayTitle, count: links.length, links, source: 'json' });
  } catch (err) {
    res.status(500).json({ error: err.message, links: [], source: 'json' });
  }
});

module.exports = router;
