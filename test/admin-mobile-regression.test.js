'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const adminDir = path.join(root, 'public', 'admin');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('Admin pages do not contain empty buttons that hide mobile menu icons', () => {
  const pages = fs.readdirSync(adminDir).filter(name => name.endsWith('.html'));
  assert.ok(pages.length > 0, 'admin HTML pages should exist');

  for (const page of pages) {
    const html = fs.readFileSync(path.join(adminDir, page), 'utf8');
    assert.doesNotMatch(
      html,
      /<button\b[^>]*>\s*<\/button>/i,
      page + ' contains a button with no visible label or icon'
    );
  }
});

test('Content Manager search, modal close, and remove actions have visible controls', () => {
  const manager = read('public/admin/manager.html');

  assert.match(manager, /class="search-icon"[^>]*>[\s\S]*?<svg\b/i);
  assert.match(manager, /class="modal-close"[^>]*aria-label="Close edit window"[^>]*>[\s\S]*?<svg\b/i);
  assert.match(manager, /class="title-icon"[^>]*>[\s\S]*?<svg\b/i);
  assert.match(manager, /aria-label="Remove this link row"/i);
  assert.match(manager, /aria-label="Remove this download file"/i);
});

test('Content Manager reports metadata, create, edit, and delete failures in the UI', () => {
  const manager = read('public/admin/manager.html');

  assert.match(manager, /Metadata lookup failed/);
  assert.match(manager, /Could not save this content/);
  assert.match(manager, /Could not save changes/);
  assert.match(manager, /Could not delete this content/);
  assert.match(manager, /Failed to load recent contents/);
});

test('Dashboard supports selecting and validating both account exports before upload', () => {
  const dashboard = read('public/admin/dashboard.html');
  const startAt = dashboard.indexOf('async function startPipeline2');
  const endAt = dashboard.indexOf('// Single resilient stream connection manager', startAt);
  assert.notEqual(startAt, -1, 'startPipeline2 should exist');
  assert.notEqual(endAt, -1, 'startPipeline2 should have a clear end boundary');
  const startFunction = dashboard.slice(startAt, endAt);

  assert.match(dashboard, /class="account-source-grid"/);
  assert.match(dashboard, /\.account-source-grid\{grid-template-columns:1fr;\}/);
  assert.match(dashboard, /Upload Selected Account\(s\) &amp; Run/);
  assert.match(dashboard, /async function parseAccountExport\(file, account\)/);
  assert.match(startFunction, /preparedUploads\.acc1 = await parseAccountExport/);
  assert.match(startFunction, /preparedUploads\.acc2 = await parseAccountExport/);
  assert.ok(
    startFunction.indexOf('preparedUploads.acc2 = await parseAccountExport') <
      startFunction.indexOf("fetch('/api/scrape/save-extracted?account=1'"),
    'both selected files must be parsed before Account 1 can replace stored data'
  );
  assert.match(startFunction, /save-extracted\?account=1/);
  assert.match(startFunction, /save-extracted\?merge=true&account=2/);
  assert.match(startFunction, /api\/scrape\/upload-generation/);
  assert.match(startFunction, /new AbortController\(\)/);
  assert.match(startFunction, /signal:uploadController\.signal/);
  assert.match(startFunction, /uploadGeneration/);
  assert.match(startFunction, /stopButton\.disabled = false/);
  assert.match(dashboard, /controller\.abort\(\)/);
  assert.doesNotMatch(dashboard, /dashUploadBtn|dashUploadMsg|dashSafeClose|dashBothProgress/);
});

test('Account merge deduplicates canonical URLs within a chunk and against MongoDB', () => {
  const route = read('routes/scrape.js');
  assert.ok(route.includes("ExtractedLink.find({}, 'url').lean()"));
  assert.ok(route.includes('map(e => comparableUrl(e.url))'));
  assert.ok(route.includes('const seenIncoming = new Set()'));
  assert.ok(route.includes('existingUrls.has(key) || seenIncoming.has(key)'));
  assert.ok(route.includes('for (const link of uniqueLinks) existingUrls.add(comparableUrl(link.url))'));
});

test('Server tags extracted-link uploads with the selected source account', () => {
  const route = read('routes/scrape.js');
  const model = read('models/ExtractedLink.js');

  assert.match(route, /const sourceAccount = \['1', '2'\]/);
  assert.match(route, /if \(sourceAccount\) entry\.sourceAccount = sourceAccount/);
  assert.match(model, /sourceAccount:\s*\{\s*type:\s*String/);
});

test('Inline JavaScript on every admin page parses without syntax errors', () => {
  const pages = fs.readdirSync(adminDir).filter(name => name.endsWith('.html'));
  let checked = 0;

  for (const page of pages) {
    const html = fs.readFileSync(path.join(adminDir, page), 'utf8');
    const scripts = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];

    scripts.forEach((match, index) => {
      checked += 1;
      try {
        new vm.Script(match[1], { filename: page + ':inline-script-' + (index + 1) });
      } catch (error) {
        const stack = String(error && error.stack || error);
        const lineMatch = stack.match(/inline-script-\d+:(\d+):(\d+)/);
        const sourceLines = match[1].split('\n');
        const lineNumber = lineMatch ? Number(lineMatch[1]) : 0;
        const excerpt = lineNumber
          ? sourceLines.slice(Math.max(0, lineNumber - 3), Math.min(sourceLines.length, lineNumber + 2)).join('\n')
          : sourceLines.slice(0, 8).join('\n');
        throw new Error(page + ' inline script ' + (index + 1) + ' must parse: ' + stack + '\n' + excerpt);
      }
    });
  }

  assert.ok(checked > 0, 'inline scripts should be checked');
});

test('Skip Scraper reuses MongoDB extracted links and preserves existing Movies data', () => {
  const dashboard = read('public/admin/dashboard.html');
  const orchestratorUi = read('public/admin/orchestrator.html');
  const route = read('routes/orchestrator.js');
  const pipeline = read('pipeline_full.js');

  assert.match(dashboard, /Reuse saved MongoDB links — no Telegram scrape/);
  assert.match(orchestratorUi, /Reuse extracted links already saved in MongoDB/);
  assert.match(route, /noWipe:\s*!!skipScraper/);
  assert.match(pipeline, /ExtractedLink\.countDocuments\(\{\}\)/);
  assert.match(pipeline, /ExtractedLink\.find\(\{\}\)\.lean\(\)/);
  assert.match(pipeline, /Loaded \$\{clean\.length\} pre-extracted links from MongoDB/);
  assert.match(pipeline, /MongoDB is the persistent source of truth/);
  assert.match(pipeline, /else if \(IS_VERCEL\)/);
  assert.match(pipeline, /\[LINKS_FILE, EXPORT_FILE, SHORTLINKS_FILE\]/);
  assert.match(pipeline, /fs\.unlinkSync\(SHORTLINKS_FILE\)/);
  assert.ok(
    pipeline.indexOf('MongoDB is the persistent source of truth') <
      pipeline.indexOf('if (fs.existsSync(LINKS_FILE))'),
    'persistent MongoDB links must refresh the temp cache before it is read'
  );
  assert.match(pipeline, /else if \(fs\.existsSync\(EXPORT_FILE\)\)/);
});


test('Stop and Wipe use a persistent upload-generation abort across server instances', () => {
  const route = read('routes/scrape.js');
  const orchestrator = read('routes/orchestrator.js');
  const control = read('utils/upload-control.js');
  const cli = read('scrape-and-upload.js');

  assert.match(route, /router\.abortUploads = abortUploads/);
  assert.match(route, /router\.get\('\/upload-generation'/);
  assert.match(route, /isUploadGenerationCurrent/);
  assert.match(orchestrator, /await abortUpload\(\)/);
  assert.match(control, /_scrape_upload_control/);
  assert.match(control, /\$inc:\s*\{\s*count:\s*1\s*\}/);
  assert.match(cli, /api\/scrape\/upload-generation/);
  assert.match(cli, /uploadGeneration/);
});
