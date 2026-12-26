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
  assert.ok(watchJs.includes("'linkvertise.com'"));
  assert.ok(watchJs.includes("'gplinks.co'"));
  assert.ok(watchJs.includes("'lootdest.info'"));
  assert.ok(watchJs.includes("'adfoc.us'"));
  assert.ok(watchJs.includes("'gplinks.co'"));
  assert.ok(watchJs.includes("'shrinkme.io'"));
  assert.ok(watchJs.includes("'ouo.io'"));
  assert.ok(watchJs.includes('hostname.endsWith'));
  assert.doesNotMatch(watchJs, /labelMatches \|\| knownGdflixHost/);
  assert.match(watchJs, /target="_blank" rel="noopener noreferrer" class="dl-download-btn"/);
});

test('stream picker displays provider rate-limit timing instead of a generic source failure', () => {
  assert.match(watchJs, /error\.retryAfterSeconds = Number\(payload\.retryAfterSeconds\)/);
  assert.match(watchJs, /error\.code === "PROVIDER_RATE_LIMITED"/);
  assert.match(watchJs, /Provider rate limit/);
  assert.match(watchJs, /Retry in/);
});

test('resolver prevents provider-page navigation first and runs even when no popup is available', () => {
  assert.match(watchJs, /event\.preventDefault\(\);[\s\S]*?if \(link\.dataset\.resolving === 'true'\)/);
  assert.doesNotMatch(watchJs, /if \(!popup\) return/);
  assert.doesNotMatch(watchJs, /popup\.location\.replace\(originalUrl\)/);
  assert.match(watchJs, /fetch\('\/api\/downloads\/resolve'/);
  assert.match(watchJs, /setDownloadResolveAction\('dlResolveOpenLink', resolvedUrl/);
  assert.ok(watchJs.includes("'dlResolveOriginalLink'") && watchJs.includes('originalUrl'));
  assert.match(watchJs, /Direct link could not be verified/);
  assert.match(watchJs, /original provider page/);
  assert.ok(!watchJs.includes('window.location.assign(originalUrl)'));
});

test('watch page exposes automatic GDFlix fallback status and an emergency link in the loading overlay', () => {
  assert.match(watchHtml, /id="dlResolveOverlay"/);
  assert.match(watchHtml, /id="dlResolveOpenLink"/);
  assert.match(watchHtml, /id="dlResolveOriginalLink"/);
  assert.match(watchHtml, /Open original provider page manually/);
  assert.match(watchHtml, /id="dlResolveDismiss"/);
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


test('DriveNext interaction keeps XLOOP open and supports manual generated-link verification', () => {
  assert.match(watchHtml, /id="dlResolveManualStep"/);
  assert.match(watchHtml, /id="dlResolveGeneratedUrl"/);
  assert.match(watchHtml, /id="dlResolveGeneratedVerify"/);
  assert.ok(watchJs.includes("mode: 'generated'"));
  assert.ok(watchJs.includes('showVerifiedDownload(payload)'));
  assert.ok(watchJs.includes('will not automate ad clicks or bypass the gate'));
  assert.ok(watchCss.includes('.dl-resolve-manual-input'));
});
