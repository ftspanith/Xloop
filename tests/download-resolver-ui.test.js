'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const watchJs = fs.readFileSync(path.join(root, 'public/js/watch.js'), 'utf8');
const watchHtml = fs.readFileSync(path.join(root, 'public/watch.html'), 'utf8');
const watchCss = fs.readFileSync(path.join(root, 'public/css/watch.css'), 'utf8');

test('GDFlix, HubCloud, ItsFriday and DriveNext anchors retain their original URLs and opt into the resolver', () => {
  assert.match(watchJs, /normalizeDownloadHttpUrl\(link\.url\)/);
  assert.match(watchJs, /data-resolve-download="true"/);
  assert.ok(watchJs.includes('function isGdflixResolverUrl(value)'));
  assert.ok(watchJs.includes("'hubcloud.ist'"));
  assert.ok(watchJs.includes("'hubcloud.mov'"));
  assert.ok(watchJs.includes("'itsfriday.apexes.workers.dev'"));
  assert.ok(watchJs.includes("'drivenext.cfd'"));
  assert.ok(watchJs.includes("'drivenext.store'"));
  assert.ok(watchJs.includes('hostname.endsWith'));
  assert.doesNotMatch(watchJs, /labelMatches \|\| knownGdflixHost/);
  assert.match(watchJs, /target="_blank" rel="noopener noreferrer" class="dl-download-btn"/);
});

test('resolver prevents provider-page navigation first and runs even when no popup is available', () => {
  assert.match(watchJs, /event\.preventDefault\(\);[\s\S]*?if \(link\.dataset\.resolving === 'true'\)/);
  assert.doesNotMatch(watchJs, /if \(!popup\) return/);
  assert.doesNotMatch(watchJs, /popup\.location\.replace\(originalUrl\)/);
  assert.match(watchJs, /fetch\('\/api\/downloads\/resolve'/);
  assert.match(watchJs, /setDownloadResolveAction\('dlResolveOpenLink', resolvedUrl/);
  assert.doesNotMatch(watchJs, /dlResolveOriginalLink|Open original provider page manually/);
  assert.match(watchJs, /Automatic redirect and re-scraping could not verify a direct file/);
  assert.ok(!watchJs.includes('window.location.assign(originalUrl)'));
});

test('watch page exposes only automatic resolution and verified download actions', () => {
  assert.match(watchHtml, /id="dlResolveOverlay"/);
  assert.match(watchHtml, /id="dlResolveOpenLink"/);
  assert.match(watchHtml, /id="dlResolveDismiss"/);
  assert.doesNotMatch(watchHtml, /dlResolveOriginalLink|dlResolveManualStep|dlResolveGeneratedUrl|dlResolveGeneratedVerify/);
  assert.match(watchHtml, /aria-live="polite"/);
  assert.match(watchHtml, /watch\.js\?v=[^"]+/);
  assert.match(watchHtml, /watch\.css\?v=[^"]+/);
});

test('resolver animation respects reduced motion and action links are styled', () => {
  assert.match(watchCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(watchCss, /\.dl-resolve-overlay\.active/);
  assert.match(watchCss, /\.dl-download-btn\.dl-resolving/);
  assert.match(watchCss, /\.dl-resolve-action/);
  assert.match(watchCss, /\.dl-resolve-actions \[hidden\]/);
});

test('untrusted provider metadata is escaped before being emitted in download rows', () => {
  assert.match(watchJs, /function escapeDownloadAttribute\(value\)/);
  assert.match(watchJs, /const safeHost = escapeDownloadAttribute\(row\.host\)/);
  assert.match(watchJs, /const safeTechTags = escapeDownloadAttribute\(row\.techTags\)/);
  assert.match(watchJs, /data-copy-text="\$\{escapedCopy\}"/);
  assert.match(watchJs, /onclick="copyLink\(this,this\.dataset\.copyText\)"/);
});


test('DriveNext interaction never asks the user to open a provider page or paste another URL', () => {
  assert.doesNotMatch(watchHtml, /dlResolveManualStep|dlResolveGeneratedUrl|dlResolveGeneratedVerify|dlResolveOriginalLink/);
  assert.doesNotMatch(watchJs, /Paste the generated URL|paste the next generated URL|mode: 'generated'|dlResolveGeneratedUrl/);
  assert.doesNotMatch(watchJs, /dlResolveOriginalLink|Open original provider page manually/);
  assert.doesNotMatch(watchCss, /dl-resolve-manual/);
  assert.match(watchJs, /no unverified link was marked ready/);
});
