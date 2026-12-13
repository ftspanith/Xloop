'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readExport, extractLinksFromMessages, isJunkUrl, applyImports } = require('../import-telegram-json-to-mongodb');

test('Telegram JSON validator accepts full account exports and checks message identity', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const file = path.join(os.tmpdir(), 'xloop-test-export-' + process.pid + '.json');
  try {
    fs.writeFileSync(file, JSON.stringify({
      exported_at: '2026-11-22T00:00:00.000Z',
      scrape_mode: 'full',
      total_messages_collected: 1,
      messages: [{ id: 1, channel_id: 123, text: 'Example' }],
    }));
    const result = readExport(file, '1');
    assert.equal(result.messageCount, 1);
    assert.equal(result.uniqueMessageCount, 1);
    assert.equal(result.scrapeMode, 'full');
  } finally {
    try { fs.unlinkSync(file); } catch (_) {}
  }
});

test('Telegram JSON validator rejects non-full and inconsistent exports', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const file = path.join(os.tmpdir(), 'xloop-test-export-' + process.pid + '.json');
  try {
    fs.writeFileSync(file, JSON.stringify({
      scrape_mode: 'new',
      total_messages_collected: 1,
      messages: [{ id: 1, channel_id: 123 }],
    }));
    assert.throws(() => readExport(file, '1'), /not a full scrape/);
    fs.writeFileSync(file, JSON.stringify({
      scrape_mode: 'full',
      total_messages_collected: 2,
      messages: [{ id: 1, channel_id: 123 }],
    }));
    assert.throws(() => readExport(file, '1'), /count does not match/);
  } finally {
    try { fs.unlinkSync(file); } catch (_) {}
  }
});

test('Telegram message extractor tags account source and deduplicates repeated message ids', () => {
  const messages = [
    { id: 10, channel_id: 123, text: 'Test Film (2024) 1080p [1.5GB]\nhttps://gdflix.dev/test-file' },
    { id: 10, channel_id: 123, text: 'Test Film (2024) 1080p [1.5GB]\nhttps://gdflix.dev/test-file' },
  ];
  const result = extractLinksFromMessages(messages, '2');
  assert.equal(result.uniqueMessages, 1);
  assert.ok(result.links.length > 0, 'sample Telegram post should produce at least one download link');
  for (const link of result.links) assert.equal(link.sourceAccount, '2');
});

test('promotion-only messages are excluded while mixed download promotions retain links', () => {
  const promoOnly = {
    id: 20, channel_id: 999, text: 'Join our channel https://t.me/xloop',
    classification: { is_promotion: true, is_download: false },
  };
  const mixed = {
    id: 21, channel_id: 999,
    text: 'Example Film 2026 1080p [1.5GB]\nhttps://gdflix.dev/example-file\nhttps://bit.ly/join-channel\nhttps://unknown.example/extra\nhttps://bit.ly/possibly-download',
    links: [
      { url: 'https://gdflix.dev/example-file', purpose: 'download' },
      { url: 'https://bit.ly/join-channel', purpose: 'promotion' },
      { url: 'https://unknown.example/extra', purpose: 'review' },
      { url: 'https://bit.ly/possibly-download', purpose: 'unknown' },
    ],
    classification: { is_promotion: true, is_download: true, needs_review: true },
  };
  const reviewOnly = {
    id: 22, channel_id: 999,
    text: 'Maybe useful: https://unknown.example/article',
    links: [{ url: 'https://unknown.example/article', purpose: 'review' }],
    classification: { is_promotion: false, is_download: false, needs_review: true },
  };
  const result = extractLinksFromMessages([promoOnly, mixed, reviewOnly], '1');
  assert.ok(result.links.length > 0, 'mixed download/promotion should retain its valid download URL');
  assert.ok(result.links.every(link => link.url.includes('gdflix.dev')));
  assert.equal(result.uniqueMessages, 3);
  assert.equal(result.skipped, 2);
});

test('link-purpose matching does not collapse case-sensitive URL IDs', () => {
  const msg = {
    id: 23,
    channel_id: 999,
    text: 'Example Movie 2026 1080p WEB-DL\nhttps://bit.ly/ABC123\nhttps://bit.ly/abc123',
    links: [
      { url: 'https://bit.ly/ABC123', purpose: 'promotion' },
      { url: 'https://bit.ly/abc123', purpose: 'download' },
    ],
    classification: { is_promotion: true, is_download: true, needs_review: false },
  };
  const result = extractLinksFromMessages([msg], '1');
  assert.ok(result.links.some(link => link.url.endsWith('/abc123')));
  assert.ok(result.links.every(link => !link.url.endsWith('/ABC123')));
});

test('CDN and image URLs are rejected while file hosts are retained', () => {
  assert.equal(isJunkUrl('https://example.com/poster/image.jpg'), true);
  assert.equal(isJunkUrl('https://cdn.cloudfront.net/video.m3u8'), true);
  assert.equal(isJunkUrl('https://gdflix.dev/file/123'), false);
  assert.equal(isJunkUrl('https://filepress.in/uploads/abc123'), false);
});

test('scraper requires an explicit channel allowlist for each Telegram account', () => {
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '..', 'scrape_api.js'), 'utf8');
  assert.match(source, /PROFILE === 2 \? 'TG_CHANNELS_2' : 'TG_CHANNELS_1'/);
  assert.match(source, /if \(!ACCOUNT_CHANNELS_ENV \|\| !ACCOUNT_CHANNELS_ENV\.trim\(\)\)/);
  assert.match(source, /refusing to scrape an implicit\/default list/);
  assert.doesNotMatch(source, /: ALL_CHANNEL_IDS/);
});


test('season packs survive Telegram message extraction into importer records', () => {
  const messages = [{
    id: 91,
    channel_id: 123,
    text: 'The Last Kingdom S01-S05 Complete 1080p WEB-DL\nhttps://gdflix.dev/file/last-kingdom-pack',
  }];
  const result = extractLinksFromMessages(messages, '1');
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].type, 'series');
  assert.equal(result.links[0].isSeasonPack, true);
  assert.equal(result.links[0].seasonStart, 1);
  assert.equal(result.links[0].seasonEnd, 5);
});


test('mixed messages import only download-purpose links and leave review links out', () => {
  const messages = [{
    id: 92,
    channel_id: 123,
    text: 'Example Film (2024) 1080p WEB-DL\nhttps://gdflix.dev/file/example-good\nhttps://unknown.example/redirect?id=maybe-trash',
    classification: { is_promotion: true, is_download: true, needs_review: true },
    links: [
      { url: 'https://gdflix.dev/file/example-good', purpose: 'download' },
      { url: 'https://unknown.example/redirect?id=maybe-trash', purpose: 'review' },
    ],
  }];
  const result = extractLinksFromMessages(messages, '1');
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].url, 'https://gdflix.dev/file/example-good');
});

test('JSON import canonicalizes URL identities for both accounts before merge writes', () => {
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '../import-telegram-json-to-mongodb.js'), 'utf8');
  assert.match(source, /const urlKey = comparableUrl\(entry\.url\)/);
  assert.match(source, /const cleanAccount1Links = normalizeEntries\(account1Links\)/);
  assert.match(source, /const cleanAccount2Links = normalizeEntries\(account2Links\)/);
  assert.match(source, /const existingCanonicalUrls = new Set\(existingUrlRows\.map\(doc => comparableUrl\(doc\.url\)\)\)/);
  assert.match(source, /existingCanonicalUrls\.add\(key\)/);
  assert.match(source, /isBareDomainUrl\(entry\.url\) \|\| isJunkDownloadUrl\(entry\.url\)/);
});

test('applyImports merges provider aliases across accounts into one canonical ExtractedLink row', async () => {
  const records = [];
  const ExtractedLink = {
    bulkWrite: async operations => {
      let upsertedCount = 0, modifiedCount = 0;
      for (const operation of operations) {
        const update = operation.updateOne;
        const existing = records.find(row => row.url === update.filter.url);
        if (existing) {
          Object.assign(existing, update.update.$set);
          modifiedCount++;
        } else {
          records.push({ ...update.update.$set });
          upsertedCount++;
        }
      }
      return { upsertedCount, modifiedCount };
    },
    deleteMany: async filter => {
      const before = records.length;
      const staleBatch = filter.uploadBatch.$ne;
      for (let i = records.length - 1; i >= 0; i--) {
        if (records[i].sourceAccount === filter.sourceAccount && records[i].uploadBatch !== staleBatch) records.splice(i, 1);
      }
      return { deletedCount: before - records.length };
    },
    find: () => ({ lean: async () => records.map(row => ({ url: row.url })) }),
    insertMany: async rows => { records.push(...rows.map(row => ({ ...row }))); return rows; },
    countDocuments: async () => records.length,
  };
  const PipelineCache = { findOneAndUpdate: async () => ({}) };
  const result = await applyImports(
    [{ url: 'https://gdflix.to/file/CaseID?token=KeepMe', title: 'Example', sourceAccount: '1' }],
    [{ url: 'https://gdflix.dev/file/CaseID?token=KeepMe', title: 'Example', sourceAccount: '2' }],
    ExtractedLink,
    PipelineCache
  );
  assert.equal(result.account1Upserts, 1);
  assert.equal(result.account2Inserted, 0);
  assert.equal(result.account2DuplicatesSkipped, 1);
  assert.equal(result.databaseTotal, 1);
  assert.equal(records[0].url, 'https://gdflix.dev/file/CaseID?token=KeepMe');
});

test('applyImports rejects invalid-only account exports before replacing prior account rows', async () => {
  let bulkWrites = 0, deletes = 0;
  const ExtractedLink = {
    bulkWrite: async () => { bulkWrites++; return { upsertedCount: 0, modifiedCount: 0 }; },
    deleteMany: async () => { deletes++; return { deletedCount: 0 }; },
  };
  const PipelineCache = { findOneAndUpdate: async () => ({}) };
  await assert.rejects(
    applyImports(
      [{ url: 'https://example.com/poster.jpg' }],
      [{ url: 'https://example.com/master.m3u8' }],
      ExtractedLink,
      PipelineCache
    ),
    /Account 1 produced zero valid download links/
  );
  assert.equal(bulkWrites, 0);
  assert.equal(deletes, 0);
});
