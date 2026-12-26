'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('scraper exports document metadata, grouped identity and periodic recovery checkpoints', () => {
  const scraper = read('scrape_api.js');
  assert.ok(scraper.includes('extractTelegramMediaMetadata(msg)'));
  assert.ok(scraper.includes('media: mediaMetadata'));
  assert.ok(scraper.includes('grouped_id: mediaMetadata.groupedId'));
  assert.ok(scraper.includes('onBatch: async channelMessages'));
  assert.ok(scraper.includes('fetchedBatches % 10'));
  assert.ok(scraper.includes('maxFloodWaits = 12'));
});

test('extracted-link and catalogue download schemas retain source-channel and media-file evidence', () => {
  const extracted = read('models/ExtractedLink.js');
  const movie = read('models/Movie.js');
  for (const field of ['sourceChannelId','sourceChannelTitle','sourceMessageIds','sourceGroupedId','mediaFileName','mediaMimeType','mediaType','mediaSizeBytes','mediaDurationSeconds','mediaWidth','mediaHeight']) {
    assert.match(extracted, new RegExp(field + ':'));
    assert.match(movie, new RegExp(field + ':'));
  }
});

test('save-extracted normalizes and refreshes provenance without replacing cloud link size', () => {
  const routes = read('routes/scrape.js');
  assert.ok(routes.includes('sourceChannelId: safeNum(rawEntry.sourceChannelId)'));
  assert.ok(routes.includes('mediaSizeBytes: safeNum(rawEntry.mediaSizeBytes)'));
  assert.match(routes, /'sourceChannelId', 'sourceChannelIds', 'sourceChannelTitle', 'sourceMessageIds'/);
  assert.match(routes, /'sourceGroupedId', 'sourceGroupedIds', 'sourceAccounts'/);
  assert.match(routes, /'mediaFileName', 'mediaMimeType', 'mediaType', 'mediaSizeBytes'/);
  assert.ok(routes.includes('size: String(sanitizeExtractedSize'));
});

test('importer preserves Telegram origin and exact attachment bytes on each download record', () => {
  const pipeline = read('pipeline_full.js');
  assert.ok(pipeline.includes('sourceChannelId: item.sourceChannelId || null'));
  assert.ok(pipeline.includes('mediaSizeBytes: Number(item.mediaSizeBytes) || null'));
  assert.ok(pipeline.includes('sourceMessageIds: Array.isArray(item.sourceMessageIds)'));
  assert.ok(pipeline.includes('telegramMessageIds: [...new Set('));
});

test('poster repair scan can include the entire current catalogue and optionally filter missing artwork', () => {
  const movies = read('routes/movies.js');
  assert.ok(movies.includes("req.query.limit || '20000'"));
  assert.ok(movies.includes("req.query.missingOnly === 'true'"));
  assert.ok(movies.includes('hasMore: total > movies.length'));
});


test('replace-mode uploads are account-scoped and preserve shared cross-account URLs', () => {
  const routes = read('routes/scrape.js');
  assert.match(routes, /sourceAccount,\s+uploadBatch: \{ \$ne: batchId \},\s+sourceAccounts: \{ \$not: \{ \$elemMatch: \{ \$ne: sourceAccount \} \} \}/);
  assert.match(routes, /const replacementAccounts = \[\.\.\.new Set\(allLinks\.flatMap/);
  assert.match(routes, /sourceAccounts: \{ \$not: \{ \$elemMatch: \{ \$nin: replacementAccounts \} \} \}/);
  assert.doesNotMatch(routes, /deleteMany\(\{ uploadBatch: \{ \$ne: batchId \} \}\)/);
});

test('deduplicated provider URLs keep all authorized channel and account origins', () => {
  const ingestion = read('utils/telegram-ingestion.js');
  assert.match(ingestion, /sourceChannelIds:/);
  assert.match(ingestion, /sourceAccounts:/);
  assert.match(ingestion, /sourceGroupedIds:/);
  assert.match(ingestion, /linkIndexByUrl/);
  const pipeline = read('pipeline_full.js');
  assert.match(pipeline, /sourceChannelIds: Array\.isArray\(item\.sourceChannelIds\)/);
  assert.match(pipeline, /sourceAccounts: Array\.isArray\(item\.sourceAccounts\)/);
});
