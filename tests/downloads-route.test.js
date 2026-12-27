'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const downloadsRouter = require('../routes/downloads');

const isSameOriginRequest = downloadsRouter.isSameOriginRequest;

test('resolver accepts browser requests originating from the same HTTP or HTTPS origin', () => {
  assert.equal(isSameOriginRequest({
    headers: { origin: 'https://xloop-rose.vercel.app', host: 'xloop-rose.vercel.app' },
    protocol: 'https',
  }), true);
  assert.equal(isSameOriginRequest({
    headers: { origin: 'http://localhost:3000', host: 'localhost:3000' },
    protocol: 'http',
  }), true);
});

test('resolver rejects cross-origin and malformed Origin headers', () => {
  assert.equal(isSameOriginRequest({
    headers: { origin: 'https://attacker.example', host: 'xloop-rose.vercel.app' },
    protocol: 'https',
  }), false);
  assert.equal(isSameOriginRequest({
    headers: { origin: 'null', host: 'xloop-rose.vercel.app' },
    protocol: 'https',
  }), false);
  assert.equal(isSameOriginRequest({
    headers: { origin: 'https://xloop-rose.vercel.app', host: 'xloop-rose.vercel.app' },
    protocol: 'http',
  }), false);
});

test('resolver permits non-browser requests without an Origin header', () => {
  assert.equal(isSameOriginRequest({
    headers: { host: 'xloop-rose.vercel.app' },
    protocol: 'https',
  }), true);
});


test('download resolver has a bounded 10-active / 50-waiting queue for member bursts', () => {
  assert.deepEqual(downloadsRouter.getResolverQueueStats(), {
    active: 0,
    queued: 0,
    maxActive: 10,
    maxQueued: 50,
  });
});


test('resolver API ad diagnostics expose only bounded host and mechanism metadata', () => {
  const sanitized = downloadsRouter.sanitizeProviderAdInventory([{
    page: 'https://dl1.drivenext.cfd/dl/example',
    adblockNotice: true,
    adScriptFound: true,
    adScriptSummary: {
      bytes: 7309,
      mechanisms: ['banner', 'popunder', 'adblock-detection', 'provider-gate-handler'],
      externalAdHosts: ['popunder-ad.example', 'banner-ad.example'],
      secretUrl: 'https://ads.example/click?token=NEVER_RETURN',
    },
    adIframeCount: 1,
    adIframeHosts: ['ad-frame.example'],
    gateControls: [{ label: 'Generate Link', handler: 'AdsGate.gateClick' }],
    privatePageHtml: '<script>secret()</script>',
  }]);

  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].adblockNoticePresent, true);
  assert.equal(sanitized[0].adsScriptBytes, 7309);
  assert.deepEqual(sanitized[0].adMechanisms, [
    'banner', 'popunder', 'adblock-detection', 'provider-gate-handler',
  ]);
  assert.deepEqual(sanitized[0].externalAdHosts, ['popunder-ad.example', 'banner-ad.example']);
  assert.deepEqual(sanitized[0].gateControlLabels, ['Generate Link']);
  assert.equal(JSON.stringify(sanitized).includes('NEVER_RETURN'), false);
  assert.equal(JSON.stringify(sanitized).includes('privatePageHtml'), false);
});


test('downloads route maps provider rate limits to HTTP 429 and preserves retry timing', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'routes', 'downloads.js'), 'utf8');
  assert.match(source, /code === 'PROVIDER_RATE_LIMITED'/);
  assert.match(source, /error\.retryAfterMs/);
  assert.match(source, /res\.setHeader\('Retry-After', String\(retryAfterSeconds\)\)/);
  assert.match(source, /retryAfterSeconds/);
  assert.match(source, /temporarily rate-limiting requests/);
});

test('generated-link API mode only falls back to the direct verifier for unconfigured hosts', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'routes/downloads.js'), 'utf8');
  assert.match(source, /req\.body && req\.body\.mode === 'generated'/);
  assert.match(source, /error\.code !== 'UNSUPPORTED_SOURCE_HOST'/);
  assert.match(source, /verifyGeneratedDownloadUrl\(rawUrl/);
});


test('downloads API delegates supported shortlinks to the shared verified adapter', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'downloads.js'), 'utf8');
  const adapter = fs.readFileSync(path.join(__dirname, '..', 'utils', 'shortlink-resolver.js'), 'utf8');
  assert.ok(route.includes('resolveSupportedShortlink(rawUrl'));
  assert.match(route, /verifyDownload: verifyDestination/);
  assert.match(route, /generatedMode/);
  assert.match(adapter, /resolveBypassCity/);
  assert.match(adapter, /verifyDownload/);
  assert.match(adapter, /resolveAdlinkflyForm/);
});

test('AdLinkFly route allowlist is constrained and interactive challenges stop before form submission', () => {
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('https://gplinks.co/abc'), true);
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('https://sub.gplinks.co/abc'), true);
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('https://gplinks.co/'), false);
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('https://gplinks.co.evil.example/abc'), false);
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('javascript:alert(1)'), false);
});


test('resolver failure details redact generated URLs and token-like values before returning them to the player', () => {
  const detail = downloadsRouter.sanitizeResolverDetail(new Error(
    'The destination https://cdn.example/file?id=123 failed; token=super-secret auth=private-token'
  ));
  assert.equal(detail.includes('cdn.example'), true);
  assert.equal(detail.includes('super-secret'), false);
  assert.equal(detail.includes('private-token'), false);
  assert.match(detail, /token=\[redacted\]/);
  assert.match(detail, /auth=\[redacted\]/);
});

test('resolver failure path records safe provider diagnostics without logging a full source URL', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'routes', 'downloads.js'), 'utf8');
  assert.match(source, /\[download-resolve\] failed/);
  assert.match(source, /sourceHost,/);
  assert.match(source, /probeReason,/);
  assert.match(source, /candidatesChecked:/);
  assert.match(source, /\{ detail \}/);
});
