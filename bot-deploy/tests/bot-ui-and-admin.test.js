'use strict';

require('./setup-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Telegram } = require('telegraf');
const { FOOTER, ADMIN_BYLINE, formatAnnouncement } = require('../bot/services/branding');
const {
  formatMaintenanceUserNotice,
  formatMaintenanceStartBroadcast,
  formatMaintenanceEndBroadcast,
} = require('../bot/services/maintenance');
const {
  MAX_COPY_TEXT_LENGTH,
  SITUATIONAL_QUOTES,
  renderProgressBar,
  renderAnimatedProgressBar,
  pickSituationQuote,
  buildProgressText,
  buildVanishFrames,
  formatHeadlineLine,
  buildResultCardText,
  buildFailureCardText,
  buildResultButtons,
  stripHtmlTags,
  splitTelegramChunks,
  safeReplyChunked,
  createProgressAnimator,
} = require('../bot/services/ui-progress');
const { createResolverWorker } = require('../bot/workers/resolver-worker');
const registerAdminCommands = require('../bot/commands/admin');
const registerUserCommands = require('../bot/commands/user');
const { createConfiguredBot } = require('../bot/app');
const { PUBLIC_COMMANDS, ADMIN_ONLY_COMMANDS, ADMIN_MENU_COMMANDS, syncCommandMenus } = require('../bot/commands/public-commands');
const { AUTO_DELETE_DELAY_MS, playVanishAnimation, clearNonAdminUserChats } = require('../bot/services/message-expiry');
const { retryTelegramCall, isTransientTelegramError } = require('../bot/http-helpers');

function matchFilter(doc, filter = {}) {
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$or') {
      if (!expected.some(branch => matchFilter(doc, branch))) return false;
      continue;
    }
    const actual = key.includes('.')
      ? key.split('.').reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), doc)
      : doc[key];
    if (expected && typeof expected === 'object' && !(expected instanceof RegExp) && !(expected instanceof Date)) {
      if ('$ne' in expected && actual === expected.$ne) return false;
      if ('$gte' in expected && !(actual >= expected.$gte)) return false;
      if ('$lt' in expected && !(actual < expected.$lt)) return false;
      continue;
    }
    if (expected instanceof RegExp) {
      if (!expected.test(String(actual || ''))) return false;
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

function setNested(doc, key, value) {
  const parts = key.split('.');
  let target = doc;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (!target[parts[i]] || typeof target[parts[i]] !== 'object') target[parts[i]] = {};
    target = target[parts[i]];
  }
  target[parts[parts.length - 1]] = value;
}

function applyUpdate(doc, update) {
  if (update.$set) {
    for (const [key, val] of Object.entries(update.$set)) {
      setNested(doc, key, val);
    }
  }
  if (update.$inc) {
    for (const [key, val] of Object.entries(update.$inc)) {
      doc[key] = (Number(doc[key]) || 0) + val;
    }
  }
  if (update.$unset) {
    for (const key of Object.keys(update.$unset)) delete doc[key];
  }
}

function createInMemoryDb(seed = {}) {
  let idSeq = 1;
  const stores = new Map();
  for (const name of new Set(['users', 'admins', 'bot_config', 'jobs', 'queue', 'sites', 'error_events', 'announcements', 'bot_messages', 'message_expiry', ...Object.keys(seed)])) {
    stores.set(name, (seed[name] || []).map(item => ({ ...item })));
  }

  function collection(name) {
    if (!stores.has(name)) stores.set(name, []);
    const list = stores.get(name);
    return {
      async findOne(filter) {
        return list.find(doc => matchFilter(doc, filter)) || null;
      },
      find(filter = {}) {
        let matched = list.filter(doc => matchFilter(doc, filter));
        const cursor = {
          sort(spec = {}) {
            const [[field, dir]] = Object.entries(spec);
            matched = [...matched].sort((a, b) => (a[field] > b[field] ? dir : a[field] < b[field] ? -dir : 0));
            return cursor;
          },
          limit(n) {
            matched = matched.slice(0, n);
            return cursor;
          },
          async toArray() { return matched.map(d => ({ ...d })); },
          async next() { return matched[0] ? { ...matched[0] } : null; },
          async *[Symbol.asyncIterator]() {
            for (const item of matched) yield { ...item };
          },
        };
        return cursor;
      },
      async countDocuments(filter = {}) {
        return list.filter(doc => matchFilter(doc, filter)).length;
      },
      async insertOne(doc) {
        const insertedId = doc._id || `${name}-${idSeq++}`;
        list.push({ _id: insertedId, ...doc });
        return { insertedId };
      },
      async updateOne(filter, update, options = {}) {
        const found = list.find(doc => matchFilter(doc, filter));
        if (!found) {
          if (options.upsert) {
            const fresh = { _id: `${name}-${idSeq++}`, ...filter };
            applyUpdate(fresh, update);
            if (update.$setOnInsert) Object.assign(fresh, update.$setOnInsert);
            list.push(fresh);
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
          }
          return { matchedCount: 0, modifiedCount: 0 };
        }
        applyUpdate(found, update);
        return { matchedCount: 1, modifiedCount: 1 };
      },
      async findOneAndUpdate(filter, update) {
        const found = list.find(doc => matchFilter(doc, filter));
        if (!found) return null;
        applyUpdate(found, update);
        return { ...found };
      },
      async deleteMany(filter = {}) {
        let deletedCount = 0;
        for (let i = list.length - 1; i >= 0; i -= 1) {
          if (matchFilter(list[i], filter)) {
            list.splice(i, 1);
            deletedCount += 1;
          }
        }
        return { deletedCount };
      },
    };
  }

  return { collection, stores };
}

function createFakeBot() {
  const commands = new Map();
  const actions = [];
  const messageHandlers = [];
  const sent = [];
  const copied = [];
  const edited = [];
  const deleted = [];
  let nextMsgId = 100;

  const bot = {
    sent,
    copied,
    edited,
    deleted,
    telegram: {
      async sendMessage(chatId, text, extra = {}) {
        const message_id = nextMsgId++;
        sent.push({ chatId, message_id, text, extra });
        return { message_id, chat: { id: chatId }, text };
      },
      async copyMessage(chatId, fromChatId, messageId) {
        copied.push({ chatId, fromChatId, messageId });
        if (chatId === 303) {
          const err = new Error('Forbidden: bot was blocked by the user');
          err.response = { error_code: 403, description: 'Forbidden: bot was blocked by the user' };
          throw err;
        }
        return { message_id: nextMsgId++ };
      },
      async editMessageText(chatId, messageId, _inlineId, text, extra = {}) {
        edited.push({ chatId, messageId, text, extra });
        return true;
      },
      async deleteMessage(chatId, messageId) {
        deleted.push({ chatId, messageId });
        return true;
      },
      async setMyCommands() {},
    },
    start(fn) { commands.set('start', fn); },
    command(name, fn) {
      const names = Array.isArray(name) ? name : [name];
      for (const n of names) commands.set(n, fn);
    },
    action(pattern, fn) { actions.push({ pattern, fn }); },
    on(event, fn) { if (event === 'message') messageHandlers.push(fn); },
    async dispatchCommand(cmd, ctxFields) {
      const handler = commands.get(cmd);
      assert.ok(handler, `Expected handler for /${cmd}`);
      const ctx = buildCtx(ctxFields);
      await handler(ctx);
      return ctx;
    },
    async dispatchAction(data, ctxFields) {
      const ctx = buildCtx(ctxFields);
      for (const entry of actions) {
        const m = typeof entry.pattern === 'string'
          ? (entry.pattern === data ? [data] : null)
          : entry.pattern.exec(data);
        if (m) {
          ctx.match = m;
          await entry.fn(ctx);
          return ctx;
        }
      }
      throw new Error(`No action matched: ${data}`);
    },
    async dispatchMessage(ctxFields) {
      const ctx = buildCtx(ctxFields);
      let idx = 0;
      const next = async () => {
        if (idx < messageHandlers.length) {
          const h = messageHandlers[idx++];
          await h(ctx, next);
        }
      };
      await next();
      return ctx;
    },
  };

  function buildCtx(fields) {
    const replies = [];
    const ctxEdits = [];
    const cbAnswers = [];
    const chatId = fields.chat?.id ?? fields.from.id;
    return {
      ...fields,
      chat: fields.chat || { id: chatId, type: 'private' },
      telegram: bot.telegram,
      replies,
      ctxEdits,
      cbAnswers,
      async reply(text, extra = {}) {
        const message_id = nextMsgId++;
        const item = { chatId, message_id, text, extra };
        replies.push(item);
        sent.push(item);
        return { message_id, chat: { id: chatId }, text };
      },
      async editMessageText(text, extra = {}) {
        const item = { chatId, messageId: fields.callbackQuery?.message?.message_id || 1, text, extra };
        ctxEdits.push(item);
        edited.push(item);
        return true;
      },
      async answerCbQuery(text = '') {
        cbAnswers.push(text);
      },
    };
  }

  return bot;
}

test('ui-progress renders single-line headline, animated scan bar, blue copy button, green download button, and @Janigaduu footer', () => {
  assert.equal(FOOTER, 'Powered by @Janigaduu');
  assert.equal(renderProgressBar(55, 10), '[▓▓▓▓▓▓░░░░] 55%');
  const scanFrameA = renderAnimatedProgressBar(55, 0);
  const scanFrameB = renderAnimatedProgressBar(55, 1);
  assert.notEqual(scanFrameA, scanFrameB);
  assert.ok(scanFrameA.includes('55%'));
  assert.ok(scanFrameB.includes('55%'));

  const progress = buildProgressText({
    mode: 'resolve',
    stageIndex: 2,
    frameIndex: 3,
    jobIds: ['12345678-aaaa-bbbb-cccc-1234567890ab'],
    quoteIndex: 1,
  });
  assert.ok(progress.includes('55%'));
  assert.ok(progress.includes('Scanning'));
  assert.ok(progress.includes('</blockquote>\n<b>Powered by @Janigaduu</b>'));
  assert.equal(progress.includes('<b>Powered by @Janigaduu</b></blockquote>'), false);
  assert.equal(progress.includes('Job:'), false);
  assert.equal(progress.includes('12345678'), false);

  const liveStageProgress = buildProgressText({
    mode: 'resolve',
    frameIndex: 1,
    itemLabel: 'gplinks.co',
    stageOverride: {
      pct: 62,
      label: 'Waiting Timer',
      status: 'Waiting for page timer on gplinks.co to unlock the link button...',
      quoteKey: 'shortlink',
    },
  });
  assert.ok(liveStageProgress.includes('62%'));
  assert.ok(liveStageProgress.includes('Waiting Timer'));
  assert.ok(liveStageProgress.includes('Waiting for page timer on gplinks.co'));
  assert.ok(liveStageProgress.includes('</blockquote>\n<b>Powered by @Janigaduu</b>'));

  const headline = formatHeadlineLine(
    { filename: 'Awesome\nMovie.2026.1080p.mkv', resolvedUrl: 'https://cdn.example/file.mkv' },
    { sizeLabel: '2.45 GB' }
  );
  assert.equal(headline, 'Awesome Movie.2026.1080p.mkv [2.45 GB]');
  assert.equal(headline.includes('\n'), false);

  const shortUrl = 'https://cdn.example/Awesome.Movie.2026.1080p.mkv?tok=abc';
  const cardText = buildResultCardText({
    resolvedUrl: shortUrl,
    filename: 'Awesome.Movie.2026.1080p.mkv',
    sizeLabel: '2.45 GB',
    optionLabel: 'Cloudflare R2',
    speedMbps: 95.4,
  }, { provider: 'hubcloud', optionLabel: 'Cloudflare R2', speedMbps: 95.4 });
  assert.ok(cardText.includes('<b>┌ Filename :</b> <code>Awesome.Movie.2026.1080p.mkv [2.45 GB]</code>'));
  assert.ok(cardText.includes('<b>│ Provider :</b> <i>hubcloud</i>'));
  assert.equal(cardText.includes('<b>└ Download Link :</b>\n\n'), false);
  assert.ok(cardText.includes('<b>└ Download Link :</b>\n<b>└─ Cloudflare R2</b> <i>(95.4 Mbps)</i>'));
  assert.ok(cardText.includes('<blockquote><i>“'));
  assert.ok(cardText.includes('</blockquote>\n<b>Powered by @Janigaduu</b>'));
  assert.equal(cardText.includes('<b>Powered by @Janigaduu</b></blockquote>'), false);
  assert.ok(cardText.includes(`<b><a href="${shortUrl}">Link</a></b>`));
  assert.equal(stripHtmlTags(cardText).includes(shortUrl), false);

  const buttons = buildResultButtons({ resolvedUrl: shortUrl, optionLabel: 'Cloudflare R2' });
  assert.equal(buttons.inline_keyboard[0][0].style, 'primary');
  assert.equal(buttons.inline_keyboard[0][0].copy_text.text, shortUrl);
  assert.equal(buttons.inline_keyboard[0][1].style, 'success');
  assert.equal(buttons.inline_keyboard[0][1].url, shortUrl);

  const longUrl = `https://cdn.example/download?token=${'x'.repeat(MAX_COPY_TEXT_LENGTH)}`;
  assert.ok(longUrl.length > MAX_COPY_TEXT_LENGTH);
  const longButtons = buildResultButtons({ resolvedUrl: longUrl, optionLabel: 'Cloud Resume Download' });
  assert.equal(longButtons.inline_keyboard[0].length, 1);
  assert.equal(longButtons.inline_keyboard[0][0].style, 'success');
  assert.equal(longButtons.inline_keyboard[0][0].url, longUrl);
  const longCardText = buildResultCardText({ resolvedUrl: longUrl, filename: 'Big.mkv', sizeLabel: '4 GB' });
  assert.ok(longCardText.includes('<b>┌ Filename :</b> <code>Big.mkv [4 GB]</code>\n<b>│</b>\n<b>└ Download Link :</b>\n'));
  assert.ok(longCardText.includes(`<b><a href="${longUrl}">Link</a></b>`));
  assert.equal(stripHtmlTags(longCardText).includes(longUrl), false);
});

test('/ls shows clean user-friendly supported site groups without technical internal jargon', async () => {
  const db = createInMemoryDb({
    sites: [{ name: 'Custom mirror', domain: 'custom.example', enabled: true }],
  });
  const bot = createFakeBot();
  registerUserCommands(bot, db);

  const ctx = await bot.dispatchCommand('ls', {
    from: { id: 7070 },
    message: { text: '/ls', message_id: 1 },
  });
  assert.equal(ctx.replies.length, 1);
  assert.equal(ctx.replies[0].extra.parse_mode, 'HTML');

  const output = ctx.replies[0].text;
  assert.ok(output.includes('<b>Xloop Supported Sites</b>'));
  assert.ok(output.includes('<b>[ Cloud &amp; File Hosts ]</b>'));
  assert.ok(output.includes('<b>[ Shortlinks &amp; Ad-Links ]</b>'));
  assert.ok(output.includes('<code>gdflix.*</code> (20)'));
  assert.ok(output.includes('<code>gdlink.dev</code>'));
  assert.ok(output.includes('<code>hubcloud.*</code> (23)'));
  assert.ok(output.includes('<code>drivehub.*</code> (6)'));
  assert.ok(output.includes('<code>4x4tools.cfd</code>'));
  assert.ok(output.includes('<code>drivenext.*</code> (2)'));
  assert.ok(output.includes('<code>itsfriday.apexes.workers.dev</code>'));
  assert.ok(output.includes('<code>busycdn.instadl.rest</code>'));
  assert.ok(output.includes('<code>fastdl-one.pages.dev</code>'));
  assert.ok(output.includes('Indian &amp; Global Shortlinks'));
  assert.ok(output.includes('<b>[ Custom Sites · 1 ]</b>'));
  assert.ok(output.includes('Custom mirror — <code>custom.example</code>'));
  assert.ok(output.includes('<b>Quick Commands</b>'));
  assert.ok(output.includes('<blockquote><i>'));
  assert.ok(output.includes('</blockquote>\n<b>Powered by @Janigaduu</b>'));
  assert.equal(output.includes('<b>Powered by @Janigaduu</b></blockquote>'), false);
  assert.ok(output.length < 3800, `expected /ls < 3800 chars, got ${output.length}`);
  assert.equal(output.includes('Admin Ad-Links'), false);
  assert.equal(/userscript|adblock test hooks|request spacing|handoff only|Exact host only|tmbcloud\./i.test(output), false);
});

test('situational quotes, live animator reportStage, and HTML failure cards match each scenario', async () => {
  for (const key of ['ls', 'queued', 'connecting', 'shortlink', 'chrome_handoff', 'scanning', 'speed_test', 'verifying', 'pack', 'success', 'interaction_required', 'unsupported', 'failed', 'vanished']) {
    assert.ok(Array.isArray(SITUATIONAL_QUOTES[key]) && SITUATIONAL_QUOTES[key].length >= 3, `expected >= 3 quotes for ${key}`);
    const picked = pickSituationQuote(key, 0);
    assert.ok(typeof picked === 'string' && picked.length > 10);
  }
  assert.ok(pickSituationQuote('interaction_required', 0).includes('/verify URL'));
  assert.ok(pickSituationQuote('ls', 0).includes('/verify URL'));

  const forbiddenCard = buildFailureCardText({
    reason: 'Provider: gdflix.dev · Code: UPSTREAM_STATUS · HTTP: 403 — Provider returned HTTP 403',
  });
  assert.ok(forbiddenCard.includes('HTTP 403 does not prove that the file expired or was deleted.'));
  assert.equal(forbiddenCard.includes('Expired or uploader-deleted files cannot be fetched'), false);

  const dnsCard = buildFailureCardText({
    reason: 'Provider: hubcloud.foo · Code: DNS_FAILED — Host could not be resolved',
  });
  assert.ok(dnsCard.includes('This is a DNS or domain issue, not proof that the file was deleted.'));

  const rateLimitedCard = buildFailureCardText({
    reason: 'Provider: gdflix.dev · Code: PROVIDER_RATE_LIMITED · HTTP: 429',
  });
  assert.ok(rateLimitedCard.includes('Wait before retrying; this does not mean the file was deleted.'));

  const interactionCard = buildFailureCardText({
    situation: 'interaction_required',
    reason: 'Open the original link and finish verification in your browser.',
  });
  assert.ok(interactionCard.includes('<b>Action Needed in Browser</b>'));
  assert.ok(interactionCard.includes('</blockquote>\n<b>Powered by @Janigaduu</b>'));
  assert.equal(interactionCard.includes('<b>Powered by @Janigaduu</b></blockquote>'), false);

  const edits = [];
  const animator = createProgressAnimator({
    bot: {
      telegram: {
        async editMessageText(_c, _m, _i, text) { edits.push(text); },
      },
    },
    chatId: 901,
    messageId: 77,
    jobId: 'job-live-step',
    minEditGapMs: 0,
    intervalMs: 5000,
    itemLabel: 'gdflix.dev',
  });
  animator.start();
  animator.reportStage({
    pct: 52,
    label: 'Checking Servers',
    status: 'Found 4 download options on gdflix.dev — testing speed & links...',
    quoteKey: 'scanning',
  });
  await new Promise(resolve => setTimeout(resolve, 15));
  await animator.stop();
  assert.ok(edits.some(text => text.includes('Found 4 download options on gdflix.dev')));
  assert.ok(edits.some(text => text.includes('52%')));

  // Worker passes live onProgress steps and delivers separated footer on interaction_required failure cards.
  const db = createInMemoryDb({
    queue: [{
      jobId: 'job-worker-live-1',
      telegramId: 902,
      chatId: 902,
      statusMessageId: 88,
      sourceUrl: 'https://gplinks.co/demo',
      status: 'pending',
      priority: 0,
      createdAt: new Date(),
    }],
    jobs: [{ jobId: 'job-worker-live-1', telegramId: 902, chatId: 902, statusMessageId: 88, status: 'queued' }],
  });
  const workerEdits = [];
  const worker = createResolverWorker({
    db,
    bot: {
      telegram: {
        async editMessageText(_c, _m, _i, text) { workerEdits.push(text); },
        async sendMessage(_c, text) { workerEdits.push(text); },
      },
    },
    pollIntervalMs: 5,
    resolve: async (_url, opts) => {
      opts.onProgress({
        pct: 64,
        label: 'Waiting Timer',
        status: 'Waiting for page timer on gplinks.co to unlock the link button...',
        quoteKey: 'shortlink',
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      return { status: 'INTERACTION_REQUIRED', code: 'PROVIDER_INTERACTION_REQUIRED' };
    },
  });
  worker.start();
  await new Promise(resolve => setTimeout(resolve, 60));
  await worker.stop();
  assert.ok(workerEdits.some(t => t.includes('Action Needed in Browser')));
  assert.ok(workerEdits.some(t => t.includes('</blockquote>\n<b>Powered by @Janigaduu</b>')));
});

test('splitTelegramChunks & safeReplyChunked split oversized replies cleanly under 3800 chars', async () => {
  const longText = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}: ` + 'x'.repeat(60)).join('\n');
  const chunks = splitTelegramChunks(longText, 3800);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every(chunk => chunk.length <= 3800));

  const sent = [];
  const fakeCtx = {
    async reply(text, extra) {
      sent.push({ text, extra });
      return { message_id: sent.length };
    },
  };
  await safeReplyChunked(fakeCtx, longText, [[{ text: 'Action', callback_data: 'x' }]], { parse_mode: 'HTML' });
  assert.equal(sent.length, chunks.length);
  assert.equal(sent[0].extra.reply_markup, undefined);
  assert.ok(sent[sent.length - 1].extra.reply_markup.inline_keyboard.length === 1);
});

test('expandPackSubmissions expands GDFlix /pack/ links up to 5 child files', async () => {
  const expanded = await registerUserCommands.expandPackSubmissions(
    ['https://gdflix.dev/pack/season1'],
    async () => ({
      status: 'SUCCESS',
      files: [
        'https://gdflix.dev/file/ep1',
        'https://gdflix.dev/file/ep2',
        'https://gdflix.dev/file/ep3',
        'https://gdflix.dev/file/ep4',
        'https://gdflix.dev/file/ep5',
        'https://gdflix.dev/file/ep6',
      ],
    })
  );
  assert.equal(expanded.length, 5);
  assert.deepEqual(expanded, [
    'https://gdflix.dev/file/ep1',
    'https://gdflix.dev/file/ep2',
    'https://gdflix.dev/file/ep3',
    'https://gdflix.dev/file/ep4',
    'https://gdflix.dev/file/ep5',
  ]);
});

test('worker updates statusMessageId in-place with animated completion card', async () => {
  const db = createInMemoryDb({
    queue: [{
      jobId: 'job-edit-1',
      telegramId: 500,
      chatId: 500,
      statusMessageId: 42,
      sourceUrl: 'https://hubcloud.foo/file/1',
      status: 'pending',
      priority: 0,
      createdAt: new Date(),
    }],
    jobs: [{
      jobId: 'job-edit-1',
      telegramId: 500,
      chatId: 500,
      statusMessageId: 42,
      status: 'queued',
    }],
  });

  const edited = [];
  const sent = [];
  const bot = {
    telegram: {
      async editMessageText(chatId, messageId, _inlineId, text, extra) {
        edited.push({ chatId, messageId, text, extra });
      },
      async sendMessage(chatId, text, extra) {
        sent.push({ chatId, text, extra });
      },
    },
  };

  const worker = createResolverWorker({
    db,
    bot,
    pollIntervalMs: 5,
    resolve: async () => {
      await new Promise(resolve => setTimeout(resolve, 15));
      return {
        status: 'SUCCESS',
        verified: true,
        resolvedUrl: 'https://cdn.example/Final.mkv?sig=1',
        sourceProvider: 'hubcloud',
        optionLabel: 'FSL V2',
        filename: 'Final.mkv',
        sizeLabel: '1.80 GB',
        speedMbps: 75.2,
      };
    },
  });

  worker.start();
  await new Promise(resolve => setTimeout(resolve, 50));
  await worker.stop();

  assert.equal(sent.length, 0);
  const finalEdit = edited[edited.length - 1];
  assert.equal(finalEdit.chatId, 500);
  assert.equal(finalEdit.messageId, 42);
  assert.ok(finalEdit.text.includes('Final.mkv [1.80 GB]'));
  assert.ok(finalEdit.text.includes('Powered by @Janigaduu'));
  assert.equal(finalEdit.extra.reply_markup.inline_keyboard[0][0].style, 'primary');
  assert.equal(finalEdit.extra.reply_markup.inline_keyboard[0][1].style, 'success');
});

test('maintenance mode blocks non-admins with custom notice while allowing admins, and users stay isolated', async () => {
  const db = createInMemoryDb({
    admins: [{ telegramId: 1001, isActive: true }],
    users: [
      { telegramId: 1001, isActive: true },
      { telegramId: 2001, isActive: true },
      { telegramId: 2002, isActive: true },
    ],
  });
  const bot = createFakeBot();
  registerAdminCommands(bot, db);
  registerUserCommands(bot, db);

  // User 2001 and User 2002 submit jobs before maintenance.
  await bot.dispatchCommand('b', { from: { id: 2001 }, message: { text: '/b https://gdflix.vip/file/u1', message_id: 10 } });
  await bot.dispatchCommand('b', { from: { id: 2002 }, message: { text: '/b https://gdflix.vip/file/u2', message_id: 11 } });

  const allJobs = db.stores.get('jobs');
  assert.equal(allJobs.length, 2);
  const u1Job = allJobs.find(j => j.telegramId === 2001);
  const u2Job = allJobs.find(j => j.telegramId === 2002);
  assert.ok(u1Job && u2Job);

  // User 2001 cannot cancel User 2002's job.
  const crossCancel = await bot.dispatchAction(`job:cancel:${u2Job.jobId}`, {
    from: { id: 2001 },
    callbackQuery: { message: { message_id: 100 } },
  });
  assert.equal(crossCancel.cbAnswers[0], 'Already processing or finished.');
  assert.equal(db.stores.get('jobs').find(j => j.jobId === u2Job.jobId).status, 'queued');

  // Admin turns maintenance mode ON with custom reason -> notifies all active users.
  const maintOnCtx = await bot.dispatchCommand('maintenance', {
    from: { id: 1001 },
    message: { text: '/maintenance on Upgrading servers for 10 mins', message_id: 12 },
  });
  assert.ok(maintOnCtx.replies[0].text.includes('Sent to: 3 user(s) (2 non-admin)'));
  assert.ok(bot.sent.some(m => m.chatId === 2001 && m.text.includes('Maintenance Mode Activated') && m.text.includes('Upgrading servers for 10 mins')));
  assert.ok(bot.sent.some(m => m.chatId === 2002 && m.text.includes('Maintenance Mode Activated')));

  // Non-admin 2001 is blocked with custom maintenance message.
  const blockedCtx = await bot.dispatchMessage({
    from: { id: 2001 },
    message: { text: 'https://gdflix.vip/file/blocked', message_id: 13 },
  });
  assert.ok(blockedCtx.replies[0].text.includes('Upgrading servers for 10 mins'));
  assert.equal(db.stores.get('jobs').length, 2);

  // Admin 1001 can still queue links during maintenance.
  await bot.dispatchMessage({
    from: { id: 1001 },
    message: { text: 'https://gdflix.vip/file/admintest', message_id: 14 },
  });
  assert.equal(db.stores.get('jobs').length, 3);
  assert.equal(db.stores.get('jobs')[2].telegramId, 1001);

  // Admin turns maintenance OFF -> broadcasts back-online message to all active users.
  const maintOffCtx = await bot.dispatchCommand('maintenance', {
    from: { id: 1001 },
    message: { text: '/maintenance off', message_id: 15 },
  });
  assert.ok(maintOffCtx.replies[0].text.includes('Sent to: 3 user(s) (2 non-admin)'));
  assert.ok(bot.sent.some(m => m.chatId === 2001 && m.text.includes('Bot Is Back Online')));
  assert.ok(bot.sent.some(m => m.chatId === 2002 && m.text.includes('Bot Is Back Online')));
});

test('admin post mode previews draft, broadcasts to all active users, deactivates blocked users, and exits post mode', async () => {
  const db = createInMemoryDb({
    admins: [{ telegramId: 1001, isActive: true }],
    users: [
      { telegramId: 1001, isActive: true },
      { telegramId: 201, isActive: true, preferences: { notifications: false } },
      { telegramId: 202, isActive: true },
      { telegramId: 303, isActive: true }, // simulated 403 blocked user
      { telegramId: 404, isActive: false }, // already inactive
    ],
  });
  const bot = createFakeBot();
  registerAdminCommands(bot, db);
  registerUserCommands(bot, db);

  // Admin enters post mode via /post.
  const postCtx = await bot.dispatchCommand('post', {
    from: { id: 1001 },
    message: { text: '/post', message_id: 20 },
  });
  assert.ok(postCtx.replies[0].text.includes('Admin Post Mode is ON'));

  // Admin sends a post containing a URL — Post Mode must intercept it (NOT queue as download job!).
  const draftReply = await bot.dispatchMessage({
    from: { id: 1001 },
    message: { text: 'New FastCloud update! Check https://gdflix.vip/file/demo', message_id: 21 },
  });
  assert.equal(db.stores.get('jobs').length, 0);
  const draftRows = draftReply.replies[0].extra.reply_markup.inline_keyboard;
  const templateData = draftRows[0][0].callback_data;
  const confirmData = draftRows[1][0].callback_data;
  assert.ok(templateData.startsWith('admin:broadcast_template:'));
  assert.equal(draftRows[0][0].style, 'primary');
  assert.ok(confirmData.startsWith('admin:broadcast_confirm:'));
  assert.equal(draftRows[1][0].style, 'success');
  assert.ok(draftRows[2][0].callback_data.startsWith('admin:broadcast_cancel:'));
  assert.equal(draftRows[2][0].style, 'danger');

  // Confirm broadcast.
  const confirmCtx = await bot.dispatchAction(confirmData, {
    from: { id: 1001 },
    callbackQuery: { message: { message_id: 22 } },
  });

  // Delivered to 1001, 201 (even with notifications:false), 202; 303 blocked & deactivated; 404 skipped.
  assert.deepEqual(bot.copied.map(c => c.chatId), [1001, 201, 202, 303]);
  const deactivated = db.stores.get('users').find(u => u.telegramId === 303);
  assert.equal(deactivated.isActive, false);
  const summary = confirmCtx.ctxEdits[confirmCtx.ctxEdits.length - 1].text;
  assert.ok(summary.includes('Admin Only'));
  assert.ok(summary.includes('<b>Sent to :</b> 3 user(s) <i>(2 non-admin)</i>'));
  assert.ok(summary.includes('<b>Blocked / Deactivated :</b> 1'));

  // Post mode exited automatically — admin's next link queues as normal job.
  await bot.dispatchMessage({
    from: { id: 1001 },
    message: { text: 'https://gdflix.vip/file/normaljob', message_id: 23 },
  });
  assert.equal(db.stores.get('jobs').length, 1);
});

test('real Telegraf createConfiguredBot processes /start, /post, and link submissions in correct middleware order', async () => {
  const db = createInMemoryDb({
    admins: [{ telegramId: 9103776756, active: true }],
    users: [{ telegramId: 9103776756, isActive: true }],
  });
  let woken = 0;
  const bot = await createConfiguredBot(db, {
    syncCommands: false,
    onEnqueue: () => { woken += 1; },
  });
  bot.botInfo = { id: 9003035864, is_bot: true, first_name: 'Xloop Bypass Bot', username: 'Xloop_BypassBot' };

  const apiCalls = [];
  let seq = 500;
  const origCallApi = Telegram.prototype.callApi;
  Telegram.prototype.callApi = async function mockedCallApi(method, payload) {
    apiCalls.push({ method, payload });
    if (method === 'sendMessage') {
      return { message_id: seq++, chat: { id: payload.chat_id, type: 'private' }, text: payload.text };
    }
    return true;
  };

  let updateId = 1;
  const sendTextUpdate = (fromId, text) => bot.handleUpdate({
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: fromId, type: 'private' },
      from: { id: fromId, is_bot: false, first_name: 'Admin', username: 'Janigaduu' },
      text,
      ...(text.startsWith('/') ? { entities: [{ offset: 0, length: text.split(/\s+/)[0].length, type: 'bot_command' }] } : {}),
    },
  });

  try {
    await sendTextUpdate(9103776756, '/start');
    const startCall = apiCalls.find(c => c.method === 'sendMessage');
    assert.ok(startCall);
    assert.ok(startCall.payload.text.includes('Welcome to Xloop'));

    // Enable /post mode, verify next URL message is captured as draft (not queued).
    await sendTextUpdate(9103776756, '/post');
    await sendTextUpdate(9103776756, 'https://gdflix.vip/file/draftlink');
    assert.equal(db.stores.get('jobs').length, 0);
    assert.equal(woken, 0);

    // Exit post mode and verify normal URL submission queues job + sends progress card.
    await sendTextUpdate(9103776756, '/cancelpost');
    await sendTextUpdate(9103776756, 'https://gdflix.vip/file/realjob');
    assert.equal(db.stores.get('jobs').length, 1);
    assert.equal(woken, 1);
    assert.ok(apiCalls.some(c => c.method === 'editMessageText' && c.payload.text.includes('Xloop Link Resolver')));
  } finally {
    Telegram.prototype.callApi = origCallApi;
  }
});

test('public commands exclude admin commands while syncCommandMenus scopes admin commands strictly to admin IDs', async () => {
  const publicNames = new Set(PUBLIC_COMMANDS.map(c => c.command));
  for (const adminCmd of ADMIN_ONLY_COMMANDS) {
    assert.equal(publicNames.has(adminCmd.command), false);
  }

  const db = createInMemoryDb({
    admins: [
      { telegramId: 9103776756, active: true },
      { telegramId: 999999, active: false },
    ],
  });
  const calls = [];
  const fakeBot = {
    telegram: {
      async setMyCommands(commands, extra = {}) {
        calls.push({ commands, extra });
      },
    },
  };

  const result = await syncCommandMenus(fakeBot, db);
  assert.equal(result.publicCount, PUBLIC_COMMANDS.length);
  assert.ok(result.adminIds.includes(9103776756));
  assert.equal(result.adminIds.includes(999999), false);

  assert.equal(calls[0].commands.length, PUBLIC_COMMANDS.length);
  assert.deepEqual(calls[0].extra, {});

  const adminCall = calls.find(c => c.extra?.scope?.type === 'chat' && c.extra?.scope?.chat_id === 9103776756);
  assert.ok(adminCall);
  assert.equal(adminCall.commands.length, ADMIN_MENU_COMMANDS.length);
  assert.ok(adminCall.commands.some(c => c.command === 'admin'));
  assert.ok(adminCall.commands.some(c => c.command === 'post'));
  assert.ok(adminCall.commands.some(c => c.command === 'maintenance'));

  // Non-admin vs admin /h output separation
  const harnessBot = createFakeBot();
  registerAdminCommands(harnessBot, db);
  registerUserCommands(harnessBot, db);

  const regularHelp = await harnessBot.dispatchCommand('h', { from: { id: 2001 }, message: { text: '/h', message_id: 30 } });
  assert.equal(regularHelp.replies[0].text.includes('/admin'), false);
  assert.equal(regularHelp.replies[0].text.includes('/post'), false);

  const adminHelp = await harnessBot.dispatchCommand('h', { from: { id: 9103776756 }, message: { text: '/h', message_id: 31 } });
  assert.ok(adminHelp.replies[0].text.includes('/admin'));
  assert.ok(adminHelp.replies[0].text.includes('/post'));
  assert.ok(adminHelp.replies[0].text.includes('/maintenance'));
});

test('real Telegraf global maintenance gate blocks ALL non-admin commands, messages, and buttons while admin keeps full access', async () => {
  const db = createInMemoryDb({
    admins: [{ telegramId: 9103776756, active: true }],
    users: [
      { telegramId: 9103776756, isActive: true },
      { telegramId: 55555, isActive: true },
    ],
  });
  const bot = await createConfiguredBot(db, { syncCommands: false });
  bot.botInfo = { id: 9003035864, is_bot: true, first_name: 'Xloop Bypass Bot', username: 'Xloop_BypassBot' };

  const apiCalls = [];
  let seq = 900;
  const origCallApi = Telegram.prototype.callApi;
  Telegram.prototype.callApi = async function mockedCallApi(method, payload) {
    apiCalls.push({ method, payload });
    if (method === 'sendMessage') {
      return { message_id: seq++, chat: { id: payload.chat_id, type: 'private' }, text: payload.text };
    }
    return true;
  };

  let updateId = 1;
  const sendText = (fromId, text, username = 'User') => bot.handleUpdate({
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: fromId, type: 'private' },
      from: { id: fromId, is_bot: false, first_name: username, username },
      text,
      ...(text.startsWith('/') ? { entities: [{ offset: 0, length: text.split(/\s+/)[0].length, type: 'bot_command' }] } : {}),
    },
  });
  const sendCallback = (fromId, data) => bot.handleUpdate({
    update_id: updateId++,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: fromId, is_bot: false, first_name: 'User', username: 'User' },
      chat_instance: 'ci-1',
      data,
      message: { message_id: 50, chat: { id: fromId, type: 'private' }, date: 1, text: 'Menu' },
    },
  });

  try {
    // Admin turns maintenance ON.
    await sendText(9103776756, '/maintenance on Deploying UI updates', 'Janigaduu');
    assert.ok(apiCalls.some(c => c.method === 'sendMessage' && c.payload.chat_id === 55555 && c.payload.text.includes('Maintenance Mode Activated')));

    const countBefore = apiCalls.length;
    // Non-admin tries /start, plain text "hi", /q, button click, and URL — ALL blocked!
    await sendText(55555, '/start');
    await sendText(55555, 'hello bot');
    await sendText(55555, '/q');
    await sendCallback(55555, 'menu:jobs');
    await sendText(55555, 'https://gdflix.vip/file/blocked');

    const userResponses = apiCalls.slice(countBefore).filter(c => c.method === 'sendMessage');
    assert.equal(userResponses.length, 5);
    assert.ok(userResponses.every(c => c.payload.text.includes('Maintenance Mode') && c.payload.text.includes('Deploying UI updates')));
    assert.equal(userResponses.some(c => c.payload.text.includes('Welcome to Xloop')), false);
    assert.equal(db.stores.get('jobs').length, 0);

    // Admin still has full access during maintenance (/start + link).
    await sendText(9103776756, '/start', 'Janigaduu');
    assert.ok(apiCalls.some(c => c.method === 'sendMessage' && c.payload.chat_id === 9103776756 && c.payload.text.includes('Welcome to Xloop')));
    await sendText(9103776756, 'https://gdflix.vip/file/admintest', 'Janigaduu');
    assert.equal(db.stores.get('jobs').length, 1);

    // Admin turns maintenance OFF -> notifies users and unblocks /start.
    await sendText(9103776756, '/maintenance off', 'Janigaduu');
    assert.ok(apiCalls.some(c => c.method === 'sendMessage' && c.payload.chat_id === 55555 && c.payload.text.includes('Bot Is Back Online')));

    const afterCount = apiCalls.length;
    await sendText(55555, '/start');
    assert.ok(apiCalls.slice(afterCount).some(c => c.method === 'sendMessage' && c.payload.chat_id === 55555 && c.payload.text.includes('Welcome to Xloop')));
  } finally {
    Telegram.prototype.callApi = origCallApi;
  }
});

test('clearNonAdminUserChats clears non-admin user messages while sparing admins and AUTO_DELETE_DELAY_MS defaults to 30s', async () => {
  assert.equal(AUTO_DELETE_DELAY_MS, 30000);
  const db = createInMemoryDb({
    admins: [{ telegramId: 9103776756, active: true }],
    users: [
      { telegramId: 9103776756, isActive: true },
      { telegramId: 2001, isActive: true },
      { telegramId: 2002, isActive: true },
    ],
    bot_messages: [
      { chatId: 9103776756, messageId: 10, createdAt: new Date() },
      { chatId: 2001, messageId: 11, createdAt: new Date() },
      { chatId: 2002, messageId: 12, createdAt: new Date() },
    ],
  });

  const batchCalls = [];
  const fakeBot = {
    telegram: {
      async deleteMessages(chatId, ids) { batchCalls.push({ chatId, ids }); },
      async deleteMessage(chatId, id) { batchCalls.push({ chatId, ids: [id] }); },
    },
  };

  const res = await clearNonAdminUserChats({
    db,
    bot: fakeBot,
    adminIds: [9103776756],
    maxSequentialId: 20,
  });

  assert.equal(res.usersCleared, 2);
  assert.equal(res.adminsSkipped, 1);
  assert.equal(batchCalls.some(c => c.chatId === 9103776756), false);
  assert.ok(batchCalls.some(c => c.chatId === 2001 && c.ids.includes(11)));
  assert.ok(batchCalls.some(c => c.chatId === 2002 && c.ids.includes(12)));
});

test('announcement template, maintenance broadcasts, /chat clean, and role-separated /h commands work without duplicate branding', async () => {
  assert.equal(ADMIN_BYLINE, 'From admin @Janigaduu');

  const formatted = formatAnnouncement('Server speed upgraded!\n\nfrom admin @Janigaduu\n\nPowered by @Janigaduu');
  assert.ok(formatted.includes('<b>Announcement</b>'));
  assert.ok(formatted.includes('Server speed upgraded!'));
  assert.ok(formatted.includes('</blockquote>\n<b>From admin @Janigaduu</b>'));
  assert.equal(formatted.includes('<b>From admin @Janigaduu</b></blockquote>'), false);
  assert.equal(formatted.includes(FOOTER), false);
  assert.equal((formatted.match(/Janigaduu/gi) || []).length, 1);

  const mStart = formatMaintenanceStartBroadcast({ message: 'Upgrading scrapers' });
  const mEnd = formatMaintenanceEndBroadcast('All systems live');
  const mUser = formatMaintenanceUserNotice({ message: 'Upgrading scrapers' });
  assert.ok(mStart.includes(ADMIN_BYLINE));
  assert.equal(mStart.includes(FOOTER), false);
  assert.ok(mEnd.includes(ADMIN_BYLINE));
  assert.equal(mEnd.includes(FOOTER), false);
  assert.ok(mUser.includes(FOOTER));
  assert.equal(mUser.includes(ADMIN_BYLINE), false);

  assert.ok(ADMIN_ONLY_COMMANDS.some(c => c.command === 'chat'));
  assert.equal(PUBLIC_COMMANDS.some(c => c.command === 'chat'), false);

  const db = createInMemoryDb({
    admins: [{ telegramId: 1001, isActive: true }],
    users: [
      { telegramId: 1001, isActive: true },
      { telegramId: 201, isActive: true },
    ],
    bot_messages: [
      { chatId: 1001, messageId: 10, createdAt: new Date() },
      { chatId: 201, messageId: 21, createdAt: new Date() },
    ],
  });
  const bot = createFakeBot();
  registerAdminCommands(bot, db);
  registerUserCommands(bot, db);

  const broadcastReply = await bot.dispatchCommand('broadcast', {
    from: { id: 1001 },
    message: { text: '/broadcast Server maintenance finished', message_id: 30 },
  });
  const sentToUser = bot.sent.find(m => m.chatId === 201);
  assert.ok(sentToUser);
  assert.ok(sentToUser.text.includes('<b>Announcement</b>'));
  assert.ok(sentToUser.text.includes('From admin @Janigaduu'));
  assert.equal(sentToUser.text.includes('Admin Only'), false);
  assert.equal(sentToUser.text.includes(FOOTER), false);
  assert.ok(broadcastReply.replies[0].text.includes('Admin Only'));
  assert.ok(broadcastReply.replies[0].text.includes('<b>Sent to :</b> 2 user(s) <i>(1 non-admin)</i>'));

  // /post template action delivers formatted Announcement HTML instead of copying raw text
  await bot.dispatchCommand('post', {
    from: { id: 1001 },
    message: { text: '/post', message_id: 31 },
  });
  const draftCtx = await bot.dispatchMessage({
    from: { id: 1001 },
    message: { text: 'Direct template post check', message_id: 32 },
  });
  const templateAction = draftCtx.replies[0].extra.reply_markup.inline_keyboard[0][0].callback_data;
  const beforeSentLen = bot.sent.length;
  await bot.dispatchAction(templateAction, {
    from: { id: 1001 },
    callbackQuery: { message: { message_id: 33 } },
  });
  const templatedBroadcast = bot.sent.slice(beforeSentLen).find(m => m.chatId === 201);
  assert.ok(templatedBroadcast);
  assert.ok(templatedBroadcast.text.includes('<b>Announcement</b>'));
  assert.ok(templatedBroadcast.text.includes('From admin @Janigaduu'));
  assert.equal(templatedBroadcast.text.includes(FOOTER), false);

  // /chat clean clears non-admin tracked messages and spares admin
  const cleanCtx = await bot.dispatchCommand('chat', {
    from: { id: 1001 },
    message: { text: '/chat clean', message_id: 34 },
  });
  assert.ok(cleanCtx.replies[0].text.includes('Users cleared: 1'));
  assert.equal(bot.deleted.some(d => d.chatId === 1001), false);
  assert.ok(bot.deleted.some(d => d.chatId === 201 && d.messageId === 21));

  // Non-admin /chat clean all is denied
  const deniedChat = await bot.dispatchCommand('chat', {
    from: { id: 201 },
    message: { text: '/chat clean all', message_id: 35 },
  });
  assert.ok(deniedChat.replies[0].text.includes('This command is available to administrators only.'));

  // /h role separation: admin sees admin + user commands; user sees only user commands
  const adminHelp = await bot.dispatchCommand('h', {
    from: { id: 1001 },
    message: { text: '/h', message_id: 36 },
  });
  const userHelp = await bot.dispatchCommand('h', {
    from: { id: 201 },
    message: { text: '/h', message_id: 37 },
  });
  assert.ok(adminHelp.replies[0].text.includes('/chat clean all'));
  assert.ok(adminHelp.replies[0].text.includes('/b URL - Resolve GDFlix'));
  assert.equal(userHelp.replies[0].text.includes('/chat clean all'), false);
  assert.equal(userHelp.replies[0].text.includes('/broadcast'), false);
  assert.ok(userHelp.replies[0].text.includes('/b URL - Resolve GDFlix'));
});

test('buildVanishFrames and playVanishAnimation animate dissolve progression without throwing on Telegram rate limits', async () => {
  const frames = buildVanishFrames({ headline: 'Test <Movie>.mkv [2 GB]' });
  assert.equal(frames.length, 4);
  assert.ok(frames[0].includes('80%'));
  assert.ok(frames[0].includes('Test &lt;Movie&gt;.mkv [2 GB]'));
  assert.ok(frames[0].includes(FOOTER));
  assert.ok(frames[1].includes('50%'));
  assert.ok(frames[2].includes('20%'));
  assert.ok(frames[3].includes('0%'));
  assert.ok(frames[3].includes('Vanished'));

  const seen = [];
  const okBot = {
    telegram: {
      async editMessageText(chatId, messageId, _inlineId, text, extra) {
        seen.push({ chatId, messageId, text, extra });
      },
    },
  };
  const edited = await playVanishAnimation({
    bot: okBot,
    chatId: 500,
    messageId: 77,
    headline: 'Clip.mkv [500 MB]',
    frameDelayMs: 0,
  });
  assert.equal(edited, true);
  assert.equal(seen.length, 4);
  assert.deepEqual(seen[0].extra.reply_markup, { inline_keyboard: [] });

  let calls = 0;
  const limitedBot = {
    telegram: {
      async editMessageText() {
        calls += 1;
        const err = new Error('Too Many Requests');
        err.response = { parameters: { retry_after: 5 }, description: 'Too Many Requests: retry after 5' };
        throw err;
      },
    },
  };
  const aborted = await playVanishAnimation({
    bot: limitedBot,
    chatId: 500,
    messageId: 78,
    frameDelayMs: 0,
  });
  assert.equal(aborted, false);
  assert.equal(calls, 1);
});

test('clearNonAdminUserChats claims deleted and admin IDs across users, uses watermark incrementally, and stops early on blocked users', async () => {
  const db = createInMemoryDb({
    admins: [{ telegramId: 9103776756, active: true }],
    users: [
      { telegramId: 9103776756, isActive: true, lastSeenAt: new Date(1000) },
      { telegramId: 3001, isActive: true, lastSeenAt: new Date(5000) },
      { telegramId: 3002, isActive: true, lastSeenAt: new Date(3000) },
      { telegramId: 3003, isActive: true, lastSeenAt: new Date(2000) },
    ],
    bot_messages: [
      { chatId: 9103776756, messageId: 95, createdAt: new Date() },
      { chatId: 3001, messageId: 98, createdAt: new Date() },
    ],
  });

  const probed = [];
  const fakeBot = {
    telegram: {
      async deleteMessage(chatId, id) {
        probed.push({ chatId, id });
        if (chatId === 3003) {
          const err = new Error('Forbidden: bot was blocked by the user');
          err.response = { error_code: 403, description: 'Forbidden: bot was blocked by the user' };
          throw err;
        }
        if (chatId === 3001 && (id === 98 || id === 92)) return true;
        const err = new Error('Bad Request: message to delete not found');
        err.response = { error_code: 400, description: 'Bad Request: message to delete not found' };
        throw err;
      },
    },
  };

  const first = await clearNonAdminUserChats({
    db,
    bot: fakeBot,
    adminIds: [9103776756],
    maxSequentialId: 100,
    minSequentialId: 85,
    useWatermark: true,
    batchDelayMs: 0,
  });

  assert.equal(first.usersCleared, 3);
  assert.equal(first.adminsSkipped, 1);
  assert.equal(first.messagesDeleted, 2);
  assert.equal(first.startSeq, 85);
  assert.equal(first.endSeq, 100);
  // Admin chat ID 95 is claimed upfront and never probed for 3001 or 3002;
  // ID 92 & 98 deleted for 3001 are claimed and skipped for 3002;
  // Blocked user 3003 stops after its first batch instead of scanning all IDs.
  assert.equal(probed.some(p => p.chatId === 9103776756), false);
  assert.equal(probed.some(p => p.chatId === 3002 && (p.id === 95 || p.id === 92 || p.id === 98)), false);
  assert.ok(probed.filter(p => p.chatId === 3003).length <= 6);

  // Subsequent watermark run only sweeps recent window (lastMaxId - 60 = 40..105) unless fullScan=true.
  const second = await clearNonAdminUserChats({
    db,
    bot: fakeBot,
    adminIds: [9103776756],
    maxSequentialId: 105,
    minSequentialId: 1,
    useWatermark: true,
    batchDelayMs: 0,
  });
  assert.equal(second.startSeq, 40);
  assert.equal(second.endSeq, 105);

  const deep = await clearNonAdminUserChats({
    db,
    bot: fakeBot,
    adminIds: [9103776756],
    maxSequentialId: 105,
    minSequentialId: 1,
    useWatermark: true,
    fullScan: true,
    batchDelayMs: 0,
  });
  assert.equal(deep.startSeq, 1);
  assert.equal(deep.endSeq, 105);
});

test('retryTelegramCall retries transient ECONNRESET startup errors and fails fast on 401', async () => {
  assert.equal(isTransientTelegramError({ code: 'ECONNRESET', message: 'read ECONNRESET' }), true);
  assert.equal(isTransientTelegramError({ response: { error_code: 401 }, message: 'Unauthorized' }), false);

  let calls = 0;
  const ok = await retryTelegramCall(async () => {
    calls += 1;
    if (calls < 3) {
      const err = new Error('request to https://api.telegram.org failed, reason: read ECONNRESET');
      err.code = 'ECONNRESET';
      throw err;
    }
    return { username: 'Xloop_BypassBot' };
  }, { attempts: 3, delayMs: 1 });
  assert.equal(calls, 3);
  assert.equal(ok.username, 'Xloop_BypassBot');

  let fatalCalls = 0;
  await assert.rejects(
    retryTelegramCall(async () => {
      fatalCalls += 1;
      const err = new Error('Unauthorized');
      err.response = { error_code: 401 };
      throw err;
    }, { attempts: 3, delayMs: 1 }),
    /Unauthorized/
  );
  assert.equal(fatalCalls, 1);
});

test('multi-link /b submissions tag the exact user message and label each queued card', async () => {
  const db = createInMemoryDb();
  const bot = createFakeBot();
  registerUserCommands(bot, db);

  const ctx = await bot.dispatchCommand('b', {
    from: { id: 888 },
    chat: { id: 888, type: 'private' },
    message: {
      text: '/b https://gdflix.dev/file/one123 https://hubcloud.foo/drive/two456',
      message_id: 777,
    },
  });

  assert.equal(ctx.replies.length, 2);
  assert.deepEqual(ctx.replies[0].extra.reply_parameters, {
    message_id: 777,
    allow_sending_without_reply: true,
  });
  assert.deepEqual(ctx.replies[1].extra.reply_parameters, {
    message_id: 777,
    allow_sending_without_reply: true,
  });
  assert.ok(ctx.replies[0].text.includes('[1/2] gdflix.dev'));
  assert.ok(ctx.replies[1].text.includes('[2/2] hubcloud.foo'));

  const jobs = await db.collection('jobs').find({}).toArray();
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].sourceMessageId, 777);
  assert.equal(jobs[0].batchLabel, '[1/2] gdflix.dev');
  assert.equal(jobs[1].batchLabel, '[2/2] hubcloud.foo');

  const { replyWithFallback } = require('../bot/services/ui-progress');
  const seenExtras = [];
  const res = await replyWithFallback(async extra => {
    seenExtras.push(extra);
    if (extra.reply_parameters) {
      const err = new Error('Bad Request: reply_parameters unsupported');
      err.response = { error_code: 400 };
      throw err;
    }
    return { message_id: 99 };
  }, { reply_parameters: { message_id: 555, allow_sending_without_reply: true }, parse_mode: 'HTML' });
  assert.equal(res.message_id, 99);
  assert.equal(seenExtras[1].reply_to_message_id, 555);
});
