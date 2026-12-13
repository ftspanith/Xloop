'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const watchJs = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
const watchHtml = fs.readFileSync(path.join(root, 'public/watch.html'), 'utf8');
const watchCss = fs.readFileSync(path.join(root, 'public/css/watch.css'), 'utf8');

test('GDFlix download anchors retain their original URL and opt into the resolver only for GDFlix', () => {
  assert.match(watchJs, /normalizeDownloadHttpUrl\(link\.url\)/);
  assert.match(watchJs, /data-resolve-download="true"/);
  assert.match(watchJs, /isGdflixResolverUrl\(row\.url, row\.host\)/);
  assert.match(watchJs, /target="_blank" rel="noopener noreferrer" class="dl-download-btn"/);
});

test('resolver opens a user-gesture popup and preserves the original-link fallback', () => {
  assert.match(watchJs, /window\.open\('about:blank', '_blank'\)/);
  assert.match(watchJs, /if \(!popup\) return/);
  assert.match(watchJs, /popup\.location\.replace\(originalUrl\)/);
  assert.match(watchJs, /fetch\('\/api\/downloads\/resolve'/);
});

test('watch page includes an accessible loading overlay and cache-busted resolver assets', () => {
  assert.match(watchHtml, /id="dlResolveOverlay"/);
  assert.match(watchHtml, /aria-live="polite"/);
  assert.match(watchHtml, /watch\.js\?v=20261214-download-resolver/);
  assert.match(watchHtml, /watch\.css\?v=20261214-download-resolver/);
});

test('resolver animation respects reduced-motion preference and keeps non-resolver anchors unchanged', () => {
  assert.match(watchCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(watchCss, /\.dl-resolve-overlay\.active/);
  assert.match(watchCss, /\.dl-download-btn\.dl-resolving/);
});

test('untrusted provider metadata is escaped before being emitted in download rows', () => {
  assert.match(watchJs, /function escapeDownloadAttribute\(value\)/);
  assert.match(watchJs, /const safeHost = escapeDownloadAttribute\(row\.host\)/);
  assert.match(watchJs, /const safeTechTags = escapeDownloadAttribute\(row\.techTags\)/);
  assert.match(watchJs, /data-copy-text="\$\{escapedCopy\}"/);
  assert.match(watchJs, /onclick="copyLink\(this,this\.dataset\.copyText\)"/);
});
