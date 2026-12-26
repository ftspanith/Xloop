'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../routes/scrape.js'), 'utf8');
const start = source.indexOf("router.post('/upload-export'");
const end = source.indexOf("// ── GET /api/scrape/export-status", start);
assert.ok(start >= 0 && end > start, 'expected the upload-export route');
const route = source.slice(start, end);

test('empty or fully-filtered export cannot delete previously stored extracted links', () => {
  const guard = route.indexOf('if (allLinks.length === 0)');
  const accountScopedReplace = route.indexOf('const replacementAccounts');
  assert.ok(guard >= 0, 'expected an explicit empty-import guard');
  assert.ok(accountScopedReplace > guard, 'empty-import guard must run before account-scoped cleanup');
  assert.match(route, /if \(!mergeMode && replacementAccounts\.length\)/);
  assert.match(route, /deleteMany\(\{\s*sourceAccount: \{ \$in: replacementAccounts \}/);
  assert.match(route, /No importable download links were found/);
  assert.match(route, /Existing stored links were left untouched/);
  assert.match(route, /countDocuments\(\{\}\)/);
});

test('chunked uploader still rejects empty chunks without replacing stored data', () => {
  const saveStart = source.indexOf("router.post('/save-extracted'");
  const saveEnd = source.indexOf('// ── Shared: build a flexible title regex', saveStart);
  const saveRoute = source.slice(saveStart, saveEnd);
  assert.match(saveRoute, /if \(links\.length === 0\)/);
  assert.match(saveRoute, /The links array is empty/);
});

test('chunked uploads validate image and manifest URLs and dedupe all canonical URLs', () => {
  const saveStart = source.indexOf("router.post('/save-extracted'");
  const saveEnd = source.indexOf('// ── Shared: build a flexible title regex', saveStart);
  const saveRoute = source.slice(saveStart, saveEnd);
  assert.match(saveRoute, /isJunkDownloadUrl\(entry\.url\)/);
  assert.match(saveRoute, /const incomingUrls = new Set\(\)/);
  assert.match(saveRoute, /const validLinks = \[\]/);
  assert.match(saveRoute, /incomingUrls\.has\(urlKey\)/);
  assert.match(saveRoute, /links\.splice\(0, links\.length, \.\.\.validLinks\)/);
  assert.match(saveRoute, /if \(uniqueLinks\.length > 0\)/);
});
