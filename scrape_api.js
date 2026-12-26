/**
 * scrape_api.js — Intelligent Telegram Scraper Engine v3.0
 *
 * Intelligence features:
 *   - FloodWait auto-handling (waits exactly as long as Telegram says)
 *   - Crash recovery (saves per-channel progress to .scrape_progress.json)
 *   - Smart message filtering (only keeps messages with actual download content)
 *   - Link extraction from hyperlink entities AND reply-markup buttons
 *   - Message grouping (consecutive messages from same post are merged)
 *   - Exponential backoff on connection errors
 *   - Global deduplication by (channel_id + message_id) before writing
 *   - Parallel channel scraping (up to 3 at once, with rate-limit awareness)
 *   - Periodic auto-save every 5 channels so nothing is lost on crash
 *   - Relevance scoring — low-quality messages are flagged and skipped
 *
 * Args:
 *   --mode=1|2|3|4
 *   --channels=all | --channels=2121685058,1460307412,...
 *   --days=N
 */

const { TelegramClient } = require('telegram');
const { StringSession }  = require('telegram/sessions');
const { Api }            = require('telegram');
const { extractTelegramMediaMetadata } = require('./utils/telegram-media');
const fs                 = require('fs');
const path               = require('path');
require('dotenv').config();

// ── Config ───────────────────────────────────────────────────
const os = require('os');
const accountArg     = process.argv.find(a => a.startsWith('--account='));
const account        = accountArg ? accountArg.split('=')[1] : '1';
if (!['1', '2'].includes(account)) throw new Error('Invalid --account. Use 1 or 2.');
const exportFileName = account === '2' ? 'telegram_export_2.json' : 'telegram_export.json';
const EXPORT_FILE    = process.env.VERCEL ? path.join(os.tmpdir(), exportFileName) : path.join(__dirname, exportFileName);
const PROGRESS_FILE  = process.env.VERCEL ? path.join(os.tmpdir(), `.scrape_progress_acc${account}.json`) : path.join(__dirname, `.scrape_progress_acc${account}.json`);
let BASE_EXPORT_SIGNATURE = 'missing';
try { const st = fs.statSync(EXPORT_FILE); BASE_EXPORT_SIGNATURE = `${st.size}:${st.mtimeMs}`; } catch (_) {}
const BATCH_SIZE     = 100;
const PARALLEL_LIMIT = 3;      // max concurrent channels
const INTER_BATCH_DELAY  = 300;   // ms between batches in same channel
const INTER_CHAN_DELAY   = 1500;  // ms between parallel groups
const AUTOSAVE_EVERY     = 5;     // save to disk every N channels

const {
  DEFAULT_ACC1_CHANNELS: ALL_CHANNEL_IDS,
  parseChannelIdList,
} = require('./utils/telegramChannels');

// ── Download relevance indicators ────────────────────────────
const DOWNLOAD_PATTERNS = [
  /\.(mkv|mp4|avi|mov|m2ts|ts|wmv|iso|tar|7z)\b/i,
  /\b(gdflix|hubcloud|tmbcloud|gdlink|drivehub|filepress|fpgo|filebee|drivenext|appdrive|gplinks|nowshort|shorturl|aroralinks)\b/i,
  /(?:gdflix|hubcloud|tmbcloud|gdlink|drivehub|filepress|fpgo|filebee|drivenext|appdrive)\.[a-z]{2,}/i,
  /https?:\/\/[^\s]+/,
  /[\[(]\d+\.?\d*\s?(?:GB|MB|GiB|MiB)[\])]/i,
  /\b(8K|4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|4K|2K|QHD|UHD|BluRay|BD50|BD25|BDMV|WEB[-.]?DL|WEBRip|DVDRip|REMUX|REPACK|HEVC|x265|x264|AV1|H\.264|H\.265)\b/i,
];

const SKIP_PATTERNS = [
  /^(join|subscribe|follow|click here|telegram|channel|group)\b/i,
  /^[0-9\s\/\.\-]{1,15}$/,  // just numbers/dates
];

// ── Helpers ──────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    return [k, rest.join('=')];
  })
);

const MODE         = args.mode === undefined ? 4 : Number(args.mode);
const DAYS         = args.days === undefined ? 1 : Number(args.days);
const START_DATE   = args['start-date'];
const END_DATE     = args['end-date'];
if (!Number.isInteger(MODE) || MODE < 1 || MODE > 4) throw new Error('--mode must be 1, 2, 3, or 4.');
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 3650) throw new Error('--days must be an integer between 1 and 3650.');
if (START_DATE && Number.isNaN(Date.parse(START_DATE))) throw new Error('Invalid --start-date. Use YYYY-MM-DD.');
if (END_DATE && Number.isNaN(Date.parse(END_DATE))) throw new Error('Invalid --end-date. Use YYYY-MM-DD.');
if (START_DATE && END_DATE && Date.parse(END_DATE) < Date.parse(START_DATE)) throw new Error('--end-date must be on or after --start-date.')

// ── Pick credentials based on profile ────────────────────────────────────────
// Accept --account=2 (from scrape-and-upload.js) OR --profile=2 (legacy)
const _accountArg  = parseInt(args.account) || parseInt(args.profile) || 1;
const PROFILE      = _accountArg;  // 1 = primary, 2 = secondary
if (![1, 2].includes(PROFILE)) throw new Error('Invalid account profile. Use 1 or 2.');
const ACCOUNT_NAME = args['account-name'] || `acc${PROFILE}`;
const TG_API_ID   = PROFILE === 2 ? process.env.TG_API_ID_2   : process.env.TG_API_ID;
const TG_API_HASH = PROFILE === 2 ? process.env.TG_API_HASH_2 : process.env.TG_API_HASH;
const TG_SESSION  = PROFILE === 2 ? process.env.TG_SESSION_2  : process.env.TG_SESSION;



// Each account can have its own channel list (TG_CHANNELS_1 / TG_CHANNELS_2=id1,id2,...)
// Accepts raw IDs, -100... Bot API IDs, or https://t.me/c/<id>/<msg> links.
const ACCOUNT_CHANNELS_ENV = PROFILE === 2 ? process.env.TG_CHANNELS_2 : process.env.TG_CHANNELS_1;
if (PROFILE === 2 && !ACCOUNT_CHANNELS_ENV) throw new Error('TG_CHANNELS_2 is required for account 2; refusing to scrape the primary account channel list by mistake.');
const envChannelsParsed = ACCOUNT_CHANNELS_ENV
  ? parseChannelIdList(ACCOUNT_CHANNELS_ENV)
  : { ids: ALL_CHANNEL_IDS, invalid: [] };
if (!envChannelsParsed.ids.length || envChannelsParsed.invalid.length) throw new Error('Invalid Telegram channel ID list in environment.');
const ACCOUNT_CHANNEL_IDS = envChannelsParsed.ids;
const RAW_CHANNELS = args.channels || 'all';
const cliChannelsParsed = RAW_CHANNELS === 'all'
  ? { ids: [...ACCOUNT_CHANNEL_IDS], invalid: [] }
  : parseChannelIdList(RAW_CHANNELS);
if (!cliChannelsParsed.ids.length || cliChannelsParsed.invalid.length) throw new Error('No valid channels selected.');
const TARGET_CHANNELS = cliChannelsParsed.ids;

let logFn = (msg) => process.stdout.write(msg + '\n');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ── Smart message relevance check ────────────────────────────
function isRelevant(text, msg) {
  // Keep direct media uploads unconditionally
  if (msg && msg.media) return true;

  const trimmed = String(text || '').trim();
  if (!trimmed || trimmed.length < 2) return false;

  // Never discard real movie/series posts merely because line 1 starts with "Join ..." / "Channel ..."
  if (DOWNLOAD_PATTERNS.some(p => p.test(trimmed))) return true;
  if (SKIP_PATTERNS.some(p => p.test(trimmed))) return false;
  return false;
}

// Inject hyperlink entities right after the line they belong to so multi-variant
// posts don't detach links from their filenames, then append inline button URLs.
function buildMessageTextWithEntities(msg) {
  const rawText = String(msg?.message || '');
  const positioned = [];
  if (Array.isArray(msg?.entities)) {
    for (const ent of msg.entities) {
      if (ent && ent.url && Number.isInteger(ent.offset) && Number.isInteger(ent.length) && ent.offset >= 0) {
        positioned.push({ end: ent.offset + ent.length, url: String(ent.url).trim() });
      }
    }
  }

  let out = rawText;
  if (positioned.length && rawText) {
    const insertions = new Map();
    for (const { end, url } of positioned) {
      if (!url || rawText.includes(url)) continue;
      const nextNl = rawText.indexOf('\n', end);
      const insertAt = nextNl === -1 ? rawText.length : nextNl;
      if (!insertions.has(insertAt)) insertions.set(insertAt, []);
      const list = insertions.get(insertAt);
      if (!list.includes(url)) list.push(url);
    }
    const sortedOffsets = [...insertions.keys()].sort((a, b) => b - a);
    for (const offset of sortedOffsets) {
      const inject = '\n' + insertions.get(offset).join('\n');
      out = out.slice(0, offset) + inject + out.slice(offset);
    }
  }

  const remaining = [];
  for (const url of extractUrls(msg)) {
    if (url && !out.includes(url) && !remaining.includes(url)) remaining.push(url);
  }
  if (remaining.length > 0) out += '\n' + remaining.join('\n');
  return out;
}

// ── Extract all URLs from a message (entities + buttons) ─────
function extractUrls(msg) {
  const urls = [];
  // Hyperlink entities (MessageEntityTextUrl)
  if (msg.entities) {
    for (const ent of msg.entities) {
      if (ent.url) urls.push(ent.url);
    }
  }
  // Inline keyboard buttons (ReplyInlineMarkup)
  if (msg.replyMarkup && msg.replyMarkup.rows) {
    for (const row of msg.replyMarkup.rows) {
      for (const btn of (row.buttons || [])) {
        if (btn.url) urls.push(btn.url);
      }
    }
  }
  return urls;
}

// ── Load / save crash-recovery progress ──────────────────────
function loadProgress() {
  try {
    if (fs.existsSync(PROGRESS_FILE)) {
      const saved = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
      const sameRun = saved.profile === PROFILE && saved.mode === MODE && saved.baseExportSignature === BASE_EXPORT_SIGNATURE && JSON.stringify(saved.targetChannels) === JSON.stringify(TARGET_CHANNELS);
      if (sameRun && Array.isArray(saved.completedChannels) && Array.isArray(saved.partialMessages)) return saved;
      logFn('[Recovery] Ignoring stale progress from a different account, mode, export, or channel selection.');
    }
  } catch(_) { logFn('[Recovery] Progress file is invalid; starting clean.'); }
  return { completedChannels: [], partialMessages: [] };
}
function saveProgress(completedChannels, partialMessages) {
  const tmp = `${PROGRESS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ savedAt: new Date().toISOString(), profile: PROFILE, mode: MODE, baseExportSignature: BASE_EXPORT_SIGNATURE, targetChannels: TARGET_CHANNELS, completedChannels, partialMessages }, null, 2));
  fs.renameSync(tmp, PROGRESS_FILE);
}

function clearProgress() {
  try { fs.unlinkSync(PROGRESS_FILE); } catch(_) {}
}

function isChannelInaccessibleError(err) {
  const msg = (err && (err.message || err.errorMessage)) || '';
  const code = (err && err.errorMessage) || '';
  return (
    msg.includes('CHANNEL_INVALID') || msg.includes('CHANNEL_PRIVATE') ||
    msg.includes('USERNAME_INVALID') || msg.includes('input entity') ||
    msg.includes('CHANNEL_PUBLIC_GROUP_NA') ||
    code.includes('CHANNEL_INVALID') || code.includes('CHANNEL_PRIVATE') ||
    code.includes('USERNAME_INVALID') || code.includes('CHANNEL_PUBLIC_GROUP_NA')
  );
}

// ── Exponential backoff wrapper ───────────────────────────────
async function withRetry(fn, maxRetries = 4, maxFloodWaits = 12) {
  let transientAttempts = 0;
  let floodWaits = 0;
  let delay = 1000;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const msg = String(err && (err.message || err.errorMessage) || '');
      const floodMatch = msg.match(/FLOOD_WAIT_?(\d+)/i) || msg.match(/wait(?: of)?\s+(\d+)\s+seconds?/i);
      if (floodMatch || /FLOOD_WAIT/i.test(msg)) {
        floodWaits++;
        if (floodWaits > maxFloodWaits) {
          err.message = msg + ` (FloodWait retry limit ${maxFloodWaits} reached)`;
          throw err;
        }
        const waitSeconds = Math.max(1, Number(floodMatch && floodMatch[1]) || Number(err.seconds || err.secondsLeft) || 30);
        logFn(`   [FloodWait ${floodWaits}/${maxFloodWaits}] Telegram rate limit — waiting ${waitSeconds}s...`);
        await sleep(waitSeconds * 1000 + 750);
        continue; // FloodWait does not consume the transient network retry budget.
      }
      if (isChannelInaccessibleError(err)) throw err;
      if (transientAttempts >= maxRetries) throw err;
      transientAttempts++;
      logFn(`   [Retry ${transientAttempts}/${maxRetries}] ${msg.slice(0,80)} — retrying in ${delay/1000}s`);
      await sleep(delay);
      delay = Math.min(delay * 2, 30000);
    }
  }
}

// ── Core channel scraper ──────────────────────────────────────
async function scrapeChannel(client, channelId, { minId = 0, minDate = 0, maxDate = 0, onBatch = null } = {}) {
  const peer = `-100${channelId}`;
  let inputPeer = peer;
  let channelName = `channel_${channelId}`;
  let scanned = 0, collected = 0, skipped = 0, offsetId = 0, fetchedBatches = 0;
  const msgs_out = [];

  // Resolve channel name
  try {
    const entity = await withRetry(() => client.getEntity(peer));
    channelName = entity.title || entity.username || channelName;
    logFn(`   Name: ${channelName}`);
  } catch(_) {
    logFn(`   Could not resolve name, using ID: ${channelId}`);
  }

  while (true) {
    let batch;
    try {
      batch = await withRetry(() => client.invoke(
        new Api.messages.GetHistory({
          peer: inputPeer, offsetId,
          offsetDate: 0, addOffset: 0,
          limit: BATCH_SIZE, maxId: 0,
          minId, hash: BigInt(0),
        })
      ));
    } catch(err) {
      throw new Error(`Channel ${channelId} fetch failed: ${err.message}`);
    }

    const msgs = batch.messages;
    if (!msgs || msgs.length === 0) break;

    let hitBoundary = false;

    for (const msg of msgs) {
      // Date boundary check
      if (minDate > 0 && msg.date < minDate) { hitBoundary = true; break; }
      if (maxDate > 0 && msg.date > maxDate) { scanned++; continue; }
      scanned++;

      // Build full text including button URLs
      const text = buildMessageTextWithEntities(msg);

      // Relevance filter — skip junk messages
      if (!isRelevant(text, msg)) { skipped++; continue; }

      const mediaMetadata = extractTelegramMediaMetadata(msg);
      msgs_out.push({
        id: msg.id,
        type: 'message',
        channel_id: channelId,
        channel_name: channelName,
        sourceAccount: String(PROFILE),
        date: new Date(msg.date * 1000).toISOString(),
        text: text.trim(),
        ...(mediaMetadata ? {
          media: mediaMetadata,
          ...(mediaMetadata.groupedId ? { grouped_id: mediaMetadata.groupedId } : {}),
        } : {}),
      });
      collected++;
    }

    offsetId = msgs[msgs.length - 1].id;
    fetchedBatches++;
    logFn(`   Scanned ${scanned} | Collected ${collected} | Skipped ${skipped}`);
    if (onBatch && (fetchedBatches % 10 === 0 || hitBoundary || msgs.length < BATCH_SIZE)) {
      try { await onBatch(msgs_out.slice(), { scanned, collected, skipped, offsetId }); }
      catch (checkpointError) {
        logFn(`   [WARN] Progress checkpoint could not be saved: ${checkpointError.message}`);
      }
    }
    if (hitBoundary || msgs.length < BATCH_SIZE) break;
    await sleep(INTER_BATCH_DELAY);
  }

  logFn(`   Done: ${scanned} scanned → ${collected} kept (${skipped} irrelevant filtered)`);
  return msgs_out;
}

// ── Parallel pool executor ────────────────────────────────────
async function runInParallel(tasks, concurrency) {
  const results = new Array(tasks.length);
  let idx = 0;

  async function worker() {
    while (idx < tasks.length) {
      const i = idx++;
      results[i] = await tasks[i]();
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, worker);
  const settled = await Promise.allSettled(workers);
  const failed = settled.find(x => x.status === 'rejected');
  if (failed) throw failed.reason;
  return results;
}

// ── Global dedup by channel_id + message_id ──────────────────
function deduplicateMessages(messages) {
  const seen = new Set();
  return messages.filter(m => {
    const key = `${m.channel_id}:${m.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ── Save output ───────────────────────────────────────────────
function saveOutput(newMessages, modeLabel, existingMessages = []) {
  const merged = deduplicateMessages([...existingMessages, ...newMessages]);
  // Sort by date descending (newest first)
  merged.sort((a, b) => new Date(b.date) - new Date(a.date));

  const exportedAt = new Date().toISOString();
  const exportData = {
    exported_at:              exportedAt,
    account:                  PROFILE,
    sourceAccount:            String(PROFILE),
    scrape_mode:              modeLabel,
    total_messages_collected: merged.length,
    messages:                 merged,
  };

  const json = JSON.stringify(exportData, null, 2);

  // ── Human-readable filename → saved to ~/Downloads for easy access
  const dateStr      = exportedAt.slice(0, 10); // YYYY-MM-DD
  const fileName     = `xloop_${modeLabel}_${ACCOUNT_NAME}_${dateStr}_${merged.length}msgs.json`;
  const downloadsDir = path.join(os.homedir(), 'Downloads');
  const readableFile = path.join(downloadsDir, fileName);

  // Write to ~/Downloads/ (easy to find + upload)
  try {
    fs.writeFileSync(readableFile, json);
    logFn(`   Saved to       : ~/Downloads/${fileName}`);
  } catch(_) {
    // Fallback to project root if Downloads not writable
    fs.writeFileSync(path.join(__dirname, fileName), json);
    logFn(`   Saved to       : ${fileName} (project folder)`);
  }
  // Also write telegram_export.json in project root for pipeline compatibility
  const exportTmp = `${EXPORT_FILE}.tmp`;
  fs.writeFileSync(exportTmp, json);
  fs.renameSync(exportTmp, EXPORT_FILE);
  return merged.length;
}

// ── MAIN ─────────────────────────────────────────────────────
let client;
let completedCleanly = false;
process.on('beforeExit', () => {
  if (!completedCleanly && !process.exitCode) {
    logFn('[FATAL] Scraper event loop drained before completing all channels; refusing exit code 0.');
    process.exitCode = 1;
  }
});
(async () => {
 try {
  const apiId   = Number(TG_API_ID);
  const apiHash = TG_API_HASH;

  if (!apiId || !apiHash) {
    logFn(`TG_API_ID${PROFILE>1?'_'+PROFILE:''} or TG_API_HASH${PROFILE>1?'_'+PROFILE:''} missing from .env.`);
    throw new Error(`TG_API_ID${PROFILE>1?'_'+PROFILE:''} or TG_API_HASH${PROFILE>1?'_'+PROFILE:''} missing from .env.`);
  }
  if (!TG_SESSION) {
    logFn(`TG_SESSION${PROFILE>1?'_'+PROFILE:''} missing from .env. Authenticate first.`);
    throw new Error(`TG_SESSION${PROFILE>1?'_'+PROFILE:''} missing from .env. Authenticate first.`);
  }

  logFn(`\n▶  Account: ${ACCOUNT_NAME} (Profile ${PROFILE}) | Channels: ${TARGET_CHANNELS.length}`);

  client = new TelegramClient(
    new StringSession(TG_SESSION),
    apiId, apiHash,
    { connectionRetries: 8, retryDelay: 2000 }
  );
  client.setLogLevel('none');

  logFn('Connecting to Telegram...');
  await withRetry(() => client.connect());
  logFn('Connected!\n');
  // Warm entity cache so private channels resolve access_hash cleanly on bare StringSessions.
  await client.getDialogs({ limit: 500 }).catch(() => {});

  // ── Mode setup ──────────────────────────────────────────
  let minDate = 0;
  let maxDate = 0;
  let modeLabel = ['full', 'selective', 'daily', 'new'][MODE - 1];
  let existingMessages = [];
  const minIdMap = {};

  if (MODE === 3) {
    if (START_DATE) {
      minDate = Math.floor(new Date(START_DATE).getTime() / 1000);
      if (END_DATE) {
        maxDate = Math.floor(new Date(END_DATE).getTime() / 1000);
        // Ensure maxDate includes the end of the day by adding 24 hours
        maxDate += 86400; 
      }
      logFn(`Mode 3: Fetching date range ${START_DATE} to ${END_DATE || 'Now'}\n`);
    } else {
      minDate = Math.floor(Date.now() / 1000) - DAYS * 86400;
      logFn(`Mode 3: Fetching last ${DAYS} day(s)\n`);
    }
  }

  if (MODE === 4) {
    if (fs.existsSync(EXPORT_FILE)) {
      const existing = JSON.parse(fs.readFileSync(EXPORT_FILE, 'utf8'));
      if (!existing || !Array.isArray(existing.messages)) throw new Error(`Existing export ${EXPORT_FILE} has an invalid format; refusing to overwrite it.`);
      existingMessages = existing.messages;
      for (const m of existingMessages) {
        if (!minIdMap[m.channel_id] || m.id > minIdMap[m.channel_id]) {
          minIdMap[m.channel_id] = m.id;
        }
      }
      logFn(`Mode 4: Found ${existingMessages.length} existing messages. Will only fetch newer ones.\n`);
    } else {
      logFn('No existing export found. Running full scrape.\n');
      modeLabel = 'full';
    }
  }

  // ── Check for crash recovery ─────────────────────────────
  const progress = loadProgress();
  const alreadyDone = new Set(progress.completedChannels || []);
  const survivedMessages = progress.partialMessages || [];

  if (alreadyDone.size > 0) {
    logFn(`[Recovery] Found interrupted session. ${alreadyDone.size} channels already scraped.`);
    logFn(`[Recovery] ${survivedMessages.length} messages already collected. Resuming...\n`);
  }

  logFn(`Starting ${modeLabel.toUpperCase()} scrape`);
  logFn(`Channels: ${TARGET_CHANNELS.length} | Parallel: ${PARALLEL_LIMIT} at a time`);
  logFn(`Smart filter: ON | FloodWait handling: ON | Crash recovery: ON\n`);

  // ── Split channels into parallel groups ──────────────────
  const allNew = [...survivedMessages];
  const completedChannels = [...alreadyDone];
  const partialByChannel = new Map();

  const channelsToRun = TARGET_CHANNELS.filter(id => !alreadyDone.has(id));
  const totalChannels = TARGET_CHANNELS.length;
  let globalIdx = alreadyDone.size;

  // Process in groups of PARALLEL_LIMIT
  for (let i = 0; i < channelsToRun.length; i += PARALLEL_LIMIT) {
    const group = channelsToRun.slice(i, i + PARALLEL_LIMIT);

    const tasks = group.map((channelId) => async () => {
      globalIdx++;
      logFn(`\n[${globalIdx}/${totalChannels}] Channel: ${channelId}`);
      try {
        const msgs = await scrapeChannel(client, channelId, {
          minId: minIdMap[channelId] || 0,
          minDate, maxDate,
          onBatch: async channelMessages => {
            partialByChannel.set(String(channelId), channelMessages);
            const partialSnapshot = deduplicateMessages([
              ...allNew,
              ...[...partialByChannel.values()].flat(),
            ]);
            saveProgress(completedChannels, partialSnapshot);
          },
        });
        return { channelId, msgs };
      } catch (err) {
        if (isChannelInaccessibleError(err)) {
          logFn(`   [WARN] Skipping inaccessible channel ${channelId}: ${(err.message || '').split('\n')[0]}`);
          return { channelId, msgs: [] };
        }
        throw err;
      }
    });

    const results = await runInParallel(tasks, PARALLEL_LIMIT);

    for (const result of results) {
      if (!result) continue;
      allNew.push(...result.msgs);
      partialByChannel.delete(String(result.channelId));
      completedChannels.push(result.channelId);
    }

    // Auto-save progress after every group
    saveProgress(completedChannels, allNew);
    logFn(`\n[AutoSave] Progress saved. ${allNew.length} messages collected so far.`);

    // Delay between groups to respect rate limits
    if (i + PARALLEL_LIMIT < channelsToRun.length) {
      logFn(`[Throttle] Waiting ${INTER_CHAN_DELAY}ms before next group...`);
      await sleep(INTER_CHAN_DELAY);
    }
  }

  // ── Final save ───────────────────────────────────────────
  const totalInFile = saveOutput(allNew, modeLabel, existingMessages);
  completedCleanly = true;
  clearProgress(); // remove crash recovery file since we're done

  const mb = (fs.statSync(EXPORT_FILE).size / 1024 / 1024).toFixed(2);

  logFn(`\nSCRAPE COMPLETE`);
  logFn(`   Mode           : ${modeLabel.toUpperCase()}`);
  logFn(`   New messages   : ${allNew.length}`);
  logFn(`   Total in file  : ${totalInFile}`);
  logFn(`   File size      : ${mb} MB`);
  logFn(`   Saved to       : ${EXPORT_FILE}`);

 } finally {
  if (client) {
    try { await client.disconnect(); } catch (disconnectErr) { logFn(`[WARN] Telegram disconnect issue: ${disconnectErr.message}`); }
  }
 }
})().catch(err => {
  logFn(`[FATAL] ${err.stack || err.message || err}`);
  process.exitCode = 1;
});
