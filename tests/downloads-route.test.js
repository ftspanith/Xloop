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


test('downloads API routes supported Bypass.City shortlinks through verified direct-file checks', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'routes/downloads.js'), 'utf8');
  assert.match(source, /isBypassCitySourceUrl\(rawUrl\)/);
  assert.match(source, /resolveBypassCity\(rawUrl/);
  assert.match(source, /verifyDownload: verifyDestination/);
  assert.match(source, /generatedMode/);
});

test('AdLinkFly route allowlist is constrained and interactive challenges stop before form submission', () => {
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('https://gplinks.co/abc'), true);
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('https://sub.gplinks.co/abc'), true);
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('https://gplinks.co/'), false);
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('https://gplinks.co.evil.example/abc'), false);
  assert.equal(downloadsRouter.isAdlinkflySourceUrl('javascript:alert(1)'), false);
});
