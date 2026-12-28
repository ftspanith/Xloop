require('./setup-env');

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isIndianShortlinkSourceUrl,
  isIndianShortlinkHost,
  getIndianShortlinkSupportedDomains,
  extractDestinationFromUrl,
  extractEmbeddedUrls,
  extractUrlsFromObject,
  extractPageCandidates,
  solveMathChallenge,
  solveDigitOrderChallenge,
  classifyChallengeFromHtml,
  buildPageConfig,
  installPageHooksInContext,
  runPageAutomationStep,
  resolveIndianShortlink,
  getBrowser,
  resetBrowserForTests,
} = require('../resolver/indian-shortlinks');
const { resolveUrl, isConfiguredSourceUrl, getSupportedSites } = require('../resolver');

function fakeVerified(url) {
  return {
    resolvedUrl: url,
    host: new URL(url).hostname,
    verified: true,
    filename: url.split('/').pop() || 'download.bin',
    contentLength: 1024,
    contentType: 'application/octet-stream',
  };
}

test('recognizes public shortlink and Indian network hosts with strict host boundaries', () => {
  for (const url of [
    'https://gplinks.co/abc',
    'https://api.gplinks.com/?url=x',
    'https://droplink.co/st?api=x&url=y',
    'https://shrinkme.io/abc',
    'https://rocklinks.in/abc',
    'https://vplink.in/abc',
    'https://techmint.in/studyinsurances/abc',
    'https://tpi.li/abc',
    'https://srnky.com/abc',
    'https://ouo.io/abc',
    'https://linkspy.cc/abc',
    'https://1short.io/abc',
    'https://surl.li/abc',
    'https://shareus.io/go?sid=abc',
    'https://lksfy.com/abc',
    'https://jioupload.com/file/abc',
  ]) assert.equal(isIndianShortlinkSourceUrl(url), true, url);

  for (const url of [
    'https://gplinks.co.evil.example/abc',
    'https://notgplinks.co/abc',
    'https://gplinks.co:8443/abc',
    'https://user:pass@gplinks.co/abc',
    'javascript:alert(1)',
    'ftp://gplinks.co/abc',
    'https://nudeleaksteenz.com/abc',
    'https://example.com/abc',
  ]) assert.equal(isIndianShortlinkSourceUrl(url), false, url);

  assert.ok(getIndianShortlinkSupportedDomains().includes('gplinks.co'));
  assert.equal(isConfiguredSourceUrl('https://vplink.in/abc'), true);
  assert.ok(getSupportedSites().some(site => site.name === 'Indian + global shortlinks'));
});


test('accepts additional generic shortlink domains from configuration with strict host boundaries', () => {
  const previous = process.env.XLOOP_SHORTLINK_HOSTS;
  process.env.XLOOP_SHORTLINK_HOSTS = 'fresh-short.test, *.redirector.test, https://go.short-host.test/path, 127.0.0.1, localhost, invalid_host';

  try {
    assert.equal(isIndianShortlinkSourceUrl('https://fresh-short.test/abc'), true);
    assert.equal(isIndianShortlinkSourceUrl('https://one.redirector.test/abc'), true);
    assert.equal(isIndianShortlinkSourceUrl('https://go.short-host.test/abc'), true);
    assert.equal(isIndianShortlinkHost('evilfresh-short.test'), false);
    assert.equal(isIndianShortlinkSourceUrl('https://fresh-short.test.evil.example/abc'), false);
    assert.equal(isIndianShortlinkSourceUrl('https://example.com/abc'), false);
    assert.equal(buildPageConfig('fresh-short.test').site, 'generic');
    assert.ok(buildPageConfig('fresh-short.test').selectors.includes('a[href*="redirect"]'));
    assert.ok(getIndianShortlinkSupportedDomains().includes('fresh-short.test'));
    assert.ok(!getIndianShortlinkSupportedDomains().includes('127.0.0.1'));
  } finally {
    if (previous === undefined) delete process.env.XLOOP_SHORTLINK_HOSTS;
    else process.env.XLOOP_SHORTLINK_HOSTS = previous;
  }
});

test('resolves a destination embedded in a newly configured shortlink without launching Chrome', async () => {
  const previous = process.env.XLOOP_SHORTLINK_HOSTS;
  process.env.XLOOP_SHORTLINK_HOSTS = 'new-short.test';
  try {
    const result = await resolveIndianShortlink('https://new-short.test/?url=https%3A%2F%2Fcdn.example%2Ffile.mkv', {
      verifyDownload: async url => url === 'https://cdn.example/file.mkv' ? fakeVerified(url) : null,
      requestPage: async () => { throw new Error('Static page should not be needed for a verified embedded destination.'); },
      browserFactory: async () => { throw new Error('Chrome should not be launched after a verified destination is found.'); },
    });
    assert.equal(result.status, 'SUCCESS');
    assert.equal(result.resolvedUrl, 'https://cdn.example/file.mkv');
  } finally {
    if (previous === undefined) delete process.env.XLOOP_SHORTLINK_HOSTS;
    else process.env.XLOOP_SHORTLINK_HOSTS = previous;
  }
});

test('extracts OUO, Google redirect, query-string and base64 redirect destinations', () => {
  assert.deepEqual(
    extractDestinationFromUrl('https://ouo.io/?s=https%3A%2F%2Fcdn.example%2Ffile.mkv'),
    ['https://cdn.example/file.mkv']
  );
  assert.deepEqual(
    extractDestinationFromUrl('https://www.google.com/url?q=https%3A%2F%2Fcdn.example%2Fvideo.mkv'),
    ['https://cdn.example/video.mkv']
  );
  const encoded = Buffer.from('https://cdn.example/package.zip').toString('base64');
  assert.deepEqual(
    extractDestinationFromUrl('https://triggeredplay.com/#url=' + encodeURIComponent(encoded)),
    ['https://cdn.example/package.zip']
  );
});

test('extracts embedded LinkSpy base64 URLs and recursive API JSON destinations', () => {
  const encoded = Buffer.from('https://cdn.example/film.mkv').toString('base64');
  assert.deepEqual(extractEmbeddedUrls('redirect=' + encoded), ['https://cdn.example/film.mkv']);
  assert.deepEqual(
    extractUrlsFromObject({ status: 'success', data: { result: { destination: 'https://cdn.example/file.zip' } } }),
    ['https://cdn.example/file.zip']
  );
});

test('extracts static anchors, form actions, meta redirects and published script URLs', () => {
  const html = [
    '<a href="https://cdn.example/movie.mkv" class="btn download">Download</a>',
    '<form action="https://cdn.example/archive.zip"><button>Continue</button></form>',
    '<meta http-equiv="refresh" content="2;url=https://cdn.example/next/file.mp4">',
    '<script>window.location.href="https://cdn.example/package.apk";</script>',
  ].join('');
  const values = extractPageCandidates(html, 'https://gplinks.co/abc');
  const urls = values.map(item => item.href);
  assert.ok(urls.includes('https://cdn.example/movie.mkv'));
  assert.ok(urls.includes('https://cdn.example/archive.zip'));
  assert.ok(urls.includes('https://cdn.example/next/file.mp4'));
  assert.ok(urls.includes('https://cdn.example/package.apk'));
});

test('does not expose ad-tracker URLs as download candidates', () => {
  const html = [
    '<a href="https://cdn.example/movie.mkv">Download</a>',
    '<a href="https://doubleclick.net/ads/file.mkv">Download</a>',
    '<a href="https://google-analytics.com/collect">Download</a>',
  ].join('');
  const values = extractPageCandidates(html, 'https://droplink.co/abc');
  assert.deepEqual(values.map(item => item.href), ['https://cdn.example/movie.mkv']);
});

test('solves arithmetic and square-root challenges without evaluating arbitrary code', () => {
  assert.equal(solveMathChallenge('5 + 3 = ?'), 8);
  assert.equal(solveMathChallenge('What is 9 × 7?'), 63);
  assert.equal(solveMathChallenge('sqrt(81)'), 9);
  assert.equal(solveMathChallenge('2 ** 5'), 32);
  assert.equal(solveMathChallenge('1 / 0'), null);
  assert.equal(solveMathChallenge('process.exit()'), null);
  assert.equal(solveMathChallenge('1 + 2; globalThis.pwned = true'), null);
});

test('solves digit-order challenge by sorting the source padding offsets', () => {
  assert.equal(solveDigitOrderChallenge([
    { digit: '8', paddingLeft: '30px' },
    { digit: '1', paddingLeft: '0px' },
    { digit: '4', paddingLeft: '15px' },
  ]), '148');
  assert.equal(solveDigitOrderChallenge([{ digit: 'A', paddingLeft: '0px' }]), '');
});

test('detects Turnstile, hCaptcha and reCAPTCHA completion without fabricating provider tokens', () => {
  assert.deepEqual(classifyChallengeFromHtml('<div class="cf-turnstile"></div><input name="cf-turnstile-response">'), {
    required: true, solved: false, kind: 'turnstile',
  });
  assert.deepEqual(classifyChallengeFromHtml('<div class="h-captcha"></div><textarea name="h-captcha-response"></textarea>'), {
    required: true, solved: false, kind: 'hcaptcha',
  });
  assert.deepEqual(classifyChallengeFromHtml('<iframe title="reCAPTCHA"></iframe><textarea name="g-recaptcha-response"></textarea>'), {
    required: true, solved: false, kind: 'recaptcha',
  });
  assert.equal(classifyChallengeFromHtml('<input name="cf-turnstile-response" value="valid-token">').solved, true);
  assert.equal(classifyChallengeFromHtml('<div>ordinary page</div>').required, false);
});

test('selects site-specific rules and includes timer/date configuration for file hosts', () => {
  assert.equal(buildPageConfig('vplink.in').site, 'vplink');
  assert.equal(buildPageConfig('tpi.li').site, 'tpi-turnstile');
  assert.equal(buildPageConfig('jioupload.com').mathCaptchaInput, '#captcha');
  assert.equal(buildPageConfig('rapidgator.net').hookDate, true);
  assert.equal(buildPageConfig('gplinks.co').hookTimers, true);
  assert.equal(buildPageConfig('gplinks.pro').site, 'gplinks');
  assert.equal(buildPageConfig('gplinks.com').site, 'gplinks');
  assert.ok(buildPageConfig('gplinks.co').selectors.includes('#btn'));
  assert.ok(buildPageConfig('gplinks.co').selectors.includes('.VerifyBtn'));
  assert.ok(buildPageConfig('gplinks.co').selectors.includes('#tp-snp2'));
  assert.ok(buildPageConfig('gplinks.co').selectors.includes('#vipForm a[href]'));
  assert.equal(isIndianShortlinkSourceUrl('https://gplinks.pro/abc'), true);
  assert.equal(isIndianShortlinkSourceUrl('https://gplinks.com/abc'), true);
});


test('does not classify a script-only reCAPTCHA reference as a pending challenge', () => {
  const scriptOnly = classifyChallengeFromHtml(
    '<script src="https://www.google.com/recaptcha/api.js"></script><p>Generate Link</p>'
  );
  assert.deepEqual(scriptOnly, { required: false, solved: true, kind: '' });

  const actualWidget = classifyChallengeFromHtml(
    '<div class="g-recaptcha" data-sitekey="public-site-key"></div>' +
    '<textarea name="g-recaptcha-response"></textarea>'
  );
  assert.deepEqual(actualWidget, { required: true, solved: false, kind: 'recaptcha' });

  const completedWidget = classifyChallengeFromHtml(
    '<div class="g-recaptcha"></div>' +
    '<textarea name="g-recaptcha-response" value="provider-issued-token"></textarea>'
  );
  assert.deepEqual(completedWidget, { required: true, solved: true, kind: 'recaptcha' });
});

test('clicks GPLinks Verify controls instead of treating the label as a wait state', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const attributes = {};
  let clickCount = 0;
  const button = {
    id: 'btn',
    tagName: 'BUTTON',
    innerText: 'Verify',
    disabled: false,
    classList: { contains: () => false },
    style: { removeProperty() {} },
    getAttribute(name) { return attributes[name] || null; },
    setAttribute(name, value) { attributes[name] = String(value); },
    click() { clickCount += 1; },
  };

  global.window = {
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  };
  global.document = {
    querySelector(selector) { return selector === '#btn' ? button : null; },
    querySelectorAll(selector) {
      return selector === 'a,button,input[type="submit"],[role="button"]' ? [button] : [];
    },
  };

  try {
    const config = buildPageConfig('gplinks.co');
    const first = await runPageAutomationStep(config);
    assert.equal(first.status, 'clicked');
    assert.equal(first.label, 'Verify');
    assert.equal(clickCount, 1);

    const second = await runPageAutomationStep(config);
    assert.equal(second.status, 'waiting');
    assert.equal(clickCount, 1);
  } finally {
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
  }
});

test('GPLinks browser lane preserves the provider-owned countdown instead of accelerating its timer', async () => {
  const destination = 'https://cdn.example/gplinks-timer-check.mkv';
  let installedConfig = null;
  let closed = false;
  const page = {
    setDefaultNavigationTimeout() {},
    async evaluateOnNewDocument(_fn, config) { installedConfig = config; },
    async setRequestInterception() {},
    on() {},
    async goto() {},
    url() { return 'https://gplinks.co/timer-check'; },
    async content() {
      return '<a href="' + destination + '" class="download">Download</a>';
    },
    async close() { closed = true; },
  };
  const browser = {
    async newPage() { return page; },
    async close() {},
  };

  const result = await resolveIndianShortlink('https://gplinks.co/timer-check', {
    timeoutMs: 5000,
    requestPage: async () => ({ statusCode: 200, body: '<html><body>waiting</body></html>' }),
    browserFactory: async () => browser,
    lookupAddresses: async () => [{ address: '93.184.216.34', family: 4 }],
    verifyDownload: async url => url === destination ? fakeVerified(url) : null,
  });

  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.resolvedUrl, destination);
  assert.ok(installedConfig);
  assert.equal(installedConfig.hookTimers, false);
  assert.equal(closed, true);
});

test('continues polling a GPLinks page when Generate Link updates the same URL', async () => {
  let clicked = false;
  let closed = false;
  let evaluateCount = 0;
  const page = {
    setDefaultNavigationTimeout() {},
    async evaluateOnNewDocument() {},
    async setRequestInterception() {},
    on() {},
    async goto() {},
    url() { return 'https://gplinks.co/hvsZjJH'; },
    async content() {
      return clicked
        ? '<a href="https://cdn.example/gplinks-final.zip" class="download">Download</a>'
        : '<html><body><button id="btn">Verify</button></body></html>';
    },
    async evaluate() {
      evaluateCount += 1;
      if (!clicked) {
        clicked = true;
        return { status: 'clicked', label: 'Verify' };
      }
      return { status: 'waiting' };
    },
    async close() { closed = true; },
  };
  const browser = {
    async newPage() { return page; },
    async close() {},
  };
  const result = await resolveIndianShortlink('https://gplinks.co/hvsZjJH', {
    timeoutMs: 5000,
    requestPage: async () => ({ statusCode: 200, body: '<html><body>shortlink</body></html>' }),
    browserFactory: async () => browser,
    lookupAddresses: async () => [{ address: '93.184.216.34', family: 4 }],
    verifyDownload: async url => url === 'https://cdn.example/gplinks-final.zip' ? fakeVerified(url) : null,
  });

  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.resolvedUrl, 'https://cdn.example/gplinks-final.zip');
  assert.equal(evaluateCount, 1);
  assert.equal(closed, true);
});

test('page bootstrap contains the authorized timer and anti-adblock test hooks', () => {
  const source = installPageHooksInContext.toString();
  assert.match(source, /setTimeout/);
  assert.match(source, /setInterval/);
  assert.match(source, /Date\.now/);
  assert.match(source, /adBlockDetected/);
  assert.match(source, /FuckAdBlock/);
  assert.match(source, /MutationObserver/);
});


test('awaits the asynchronous Puppeteer executablePath before launching Chrome', async () => {
  const previousExecutable = process.env.PUPPETEER_EXECUTABLE_PATH;
  const previousChromeBin = process.env.CHROME_BIN;
  delete process.env.PUPPETEER_EXECUTABLE_PATH;
  delete process.env.CHROME_BIN;
  resetBrowserForTests();

  let launchOptions = null;
  const fakeBrowser = {};
  try {
    const result = await getBrowser({
      puppeteer: {
        async executablePath() {
          await Promise.resolve();
          return process.execPath;
        },
        async launch(options) {
          launchOptions = options;
          return fakeBrowser;
        },
      },
    });
    assert.equal(result.browser, fakeBrowser);
    assert.equal(launchOptions.executablePath, process.execPath);
  } finally {
    resetBrowserForTests();
    if (previousExecutable === undefined) delete process.env.PUPPETEER_EXECUTABLE_PATH;
    else process.env.PUPPETEER_EXECUTABLE_PATH = previousExecutable;
    if (previousChromeBin === undefined) delete process.env.CHROME_BIN;
    else process.env.CHROME_BIN = previousChromeBin;
  }
});

test('uses a source-page static destination only after direct-file verification', async () => {
  const result = await resolveIndianShortlink('https://gplinks.co/abc', {
    verifyDownload: async url => url === 'https://cdn.example/movie.mkv' ? fakeVerified(url) : null,
    requestPage: async () => ({
      statusCode: 200,
      body: '<a href="https://cdn.example/movie.mkv" class="download">Download</a>',
    }),
    browserFactory: async () => { throw new Error('Browser should not be launched after a verified direct URL is found.'); },
  });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.verified, true);
  assert.equal(result.resolvedUrl, 'https://cdn.example/movie.mkv');
  assert.equal(result.provider, 'Indian Shortlinks');
});

test('uses Rekonise public response data and still verifies the direct file', async () => {
  const result = await resolveIndianShortlink('https://rekonise.com/social-unlocks/abc', {
    fetchImpl: async url => ({
      ok: true,
      async json() { return { url: 'https://cdn.example/rekonise.zip' }; },
    }),
    verifyDownload: async url => url === 'https://cdn.example/rekonise.zip' ? fakeVerified(url) : null,
    requestPage: async () => ({ statusCode: 200, body: '<html></html>' }),
    browserFactory: async () => { throw new Error('Browser should not be launched after the API result is verified.'); },
  });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.resolvedUrl, 'https://cdn.example/rekonise.zip');
  assert.equal(result.via, 'indian-shortlink-verified');
});

test('uses the page browser fallback when static HTML does not publish a destination', async () => {
  let installedHooks = false;
  let closed = false;
  const page = {
    setDefaultNavigationTimeout() {},
    async evaluateOnNewDocument(fn) { installedHooks = fn === installPageHooksInContext; },
    async setRequestInterception() {},
    on() {},
    async goto() {},
    url() { return 'https://lksfy.com/abc'; },
    async content() { return '<a href="https://cdn.example/browser.mkv" class="download">Download</a>'; },
    async evaluate() { return { status: 'waiting' }; },
    async close() { closed = true; },
  };
  const browser = {
    async newPage() { return page; },
    async close() {},
  };
  const result = await resolveIndianShortlink('https://lksfy.com/abc', {
    timeoutMs: 5000,
    requestPage: async () => ({ statusCode: 200, body: '<html><body>wait</body></html>' }),
    browserFactory: async () => browser,
    lookupAddresses: async () => [{ address: '93.184.216.34', family: 4 }],
    verifyDownload: async url => url === 'https://cdn.example/browser.mkv' ? fakeVerified(url) : null,
  });
  assert.equal(installedHooks, true);
  assert.equal(closed, true);
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.resolvedUrl, 'https://cdn.example/browser.mkv');
});

test('resolver routes Indian shortlink domains to the new adapter and preserves normal URL validation', async () => {
  const invalid = await resolveUrl('javascript:alert(1)');
  assert.equal(invalid.code, 'INVALID_URL');
  assert.equal(isConfiguredSourceUrl('https://vplink.in/abc'), true);
});


test('GPLinks clicks a later visible control when the first matching selector is hidden', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  let visibleClicks = 0;
  const makeButton = ({ label, hidden = false }) => ({
    tagName: 'BUTTON',
    innerText: label,
    disabled: false,
    classList: { contains: () => false },
    style: { removeProperty() {} },
    getAttribute() { return null; },
    setAttribute() {},
    getBoundingClientRect: () => hidden ? ({ width: 0, height: 0 }) : ({ width: 100, height: 30 }),
    click() { if (!hidden) visibleClicks += 1; },
  });
  const hiddenButton = makeButton({ label: 'Verify', hidden: true });
  const visibleButton = makeButton({ label: 'Verify' });
  global.window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }), location: { href: 'https://gplinks.co/test?secret=must-not-leak' } };
  global.document = {
    title: 'GPLinks',
    forms: [],
    querySelector(selector) { return null; },
    querySelectorAll(selector) {
      if (selector === '.VerifyBtn') return [hiddenButton, visibleButton];
      if (selector === 'a,button,input[type="submit"],[role="button"]') return [hiddenButton, visibleButton];
      return [];
    },
  };
  try {
    const result = await runPageAutomationStep(buildPageConfig('gplinks.co'));
    assert.equal(result.status, 'clicked');
    assert.equal(visibleClicks, 1);
    assert.equal(result.diagnostics.host, 'gplinks.co');
    assert.equal(result.diagnostics.path, '/test');
    assert.equal(JSON.stringify(result.diagnostics).includes('must-not-leak'), false);
  } finally {
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
  }
});

test('waits for the official invisible reCAPTCHA API result and never stores its token', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  let clicks = 0;
  const responseField = { value: '', dispatchEvent() {} };
  const badge = {};
  const submitButton = {
    tagName: 'BUTTON',
    innerText: 'Generate Link',
    disabled: false,
    classList: { contains: () => false },
    style: { removeProperty() {} },
    getAttribute() { return null; },
    setAttribute() {},
    click() { clicks += 1; },
  };
  global.window = {
    location: { href: 'https://gplinks.co/test?token=private' },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    grecaptcha: {
      async execute() { await Promise.resolve(); return 'provider-issued-secret-token'; },
      getResponse() { return responseField.value; },
    },
    setTimeout,
    clearTimeout,
  };
  global.document = {
    title: 'GPLinks',
    forms: [],
    querySelector(selector) {
      if (selector === '.grecaptcha-badge') return badge;
      if (selector === 'textarea[name="g-recaptcha-response"],input[name="g-recaptcha-response"]') return responseField;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'a,button,input[type="submit"],[role="button"]') return [submitButton];
      return [];
    },
  };
  try {
    const result = await runPageAutomationStep(buildPageConfig('gplinks.co'));
    assert.equal(result.status, 'clicked');
    assert.equal(clicks, 1);
    assert.equal(result.tokenReady, true);
    assert.equal(result.diagnostics.recaptchaExecution, 'provider-token-ready');
    assert.equal(JSON.stringify(result.diagnostics).includes('provider-issued-secret-token'), false);
    assert.equal(JSON.stringify(result.diagnostics).includes('private'), false);
  } finally {
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
  }
});


test('retains redacted GPLinks page diagnostics when no direct URL is published', async () => {
  const previousTimeout = global.setTimeout;
  const fakeDiagnostics = {
    site: 'gplinks',
    host: 'gplinks.co',
    path: '/test',
    title: 'GPLinks',
    controls: [{ tag: 'button', id: 'btn', label: 'Open', visible: true, disabled: false }],
    forms: [{ id: 'go-link', method: 'post', actionPath: '/links/go', fields: [{ name: 'token', type: 'hidden', disabled: false }] }],
    markers: ['#go-link'],
  };
  const page = {
    setDefaultNavigationTimeout() {},
    async evaluateOnNewDocument() {},
    async setRequestInterception() {},
    on() {},
    async goto() {},
    url() { return 'https://gplinks.co/test?secret=do-not-persist'; },
    async content() { return '<html><body>GPLinks</body></html>'; },
    async evaluate() { return { status: 'waiting', diagnostics: fakeDiagnostics }; },
    async close() {},
  };
  const browser = {
    async newPage() { return page; },
    async close() {},
  };
  global.setTimeout = callback => { callback(); return 0; };
  try {
    await assert.rejects(
      resolveIndianShortlink('https://gplinks.co/test?secret=do-not-persist', {
        timeoutMs: 5000,
        requestPage: async () => ({ statusCode: 200, body: '<html><body>GPLinks</body></html>' }),
        browserFactory: async () => browser,
        lookupAddresses: async () => [{ address: '93.184.216.34', family: 4 }],
        verifyDownload: async () => null,
      }),
      error => {
        assert.equal(error.code, 'NO_WORKING_DOWNLOAD_LINK');
        assert.equal(error.diagnostics.host, 'gplinks.co');
        assert.equal(error.diagnostics.path, '/test');
        assert.equal(error.diagnostics.browserStep, 10);
        assert.equal(error.diagnostics.lastAction.status, 'waiting');
        assert.equal(JSON.stringify(error.diagnostics).includes('do-not-persist'), false);
        return true;
      }
    );
  } finally {
    global.setTimeout = previousTimeout;
  }
});


test('integrates the AdLinkFly form lane before launching the browser fallback', async () => {
  const pageHtml = '<html><body><form id="go-link" method="post" action="/links/go">'
    + '<input type="hidden" name="_token" value="session">'
    + '<input type="hidden" name="link" value="payload">'
    + '</form></body></html>';
  let browserLaunched = false;
  const result = await resolveIndianShortlink('https://gplinks.co/test-form', {
    waitMs: 0,
    requestPage: async (url, options = {}) => {
      if (options.method === 'POST') {
        assert.equal(url, 'https://gplinks.co/links/go');
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'success', url: 'https://cdn.example/adlinkfly-final.mkv' }),
        };
      }
      return { statusCode: 200, headers: {}, body: pageHtml };
    },
    verifyDownload: async url => url === 'https://cdn.example/adlinkfly-final.mkv' ? fakeVerified(url) : null,
    browserFactory: async () => {
      browserLaunched = true;
      throw new Error('Browser should not launch after the AdLinkFly HTTP lane succeeds.');
    },
  });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.provider, 'AdLinkFly');
  assert.equal(result.via, 'adlinkfly-form-post');
  assert.equal(result.resolvedUrl, 'https://cdn.example/adlinkfly-final.mkv');
  assert.equal(browserLaunched, false);
});

test('recognizes arolinks.com & pipefitter.in and traverses multi-hop static shortlinks before launching Chrome', async () => {
  assert.equal(isIndianShortlinkSourceUrl('https://arolinks.com/k8eh'), true);
  assert.equal(isIndianShortlinkSourceUrl('https://pipefitter.in/step2'), true);

  let browserLaunched = false;
  const result = await resolveIndianShortlink('https://arolinks.com/k8eh', {
    waitMs: 0,
    requestPage: async (url, options = {}) => {
      if (url === 'https://arolinks.com/k8eh') {
        return {
          statusCode: 200,
          headers: {},
          body: '<html><body><a href="https://pipefitter.in/step2">Continue</a></body></html>',
        };
      }
      if (url === 'https://pipefitter.in/step2' && options.method !== 'POST') {
        return {
          statusCode: 200,
          headers: {},
          body: '<html><body><form id="go-link" method="post" action="/links/go">'
            + '<input type="hidden" name="_token" value="tok2">'
            + '<input type="hidden" name="link" value="pay2">'
            + '</form></body></html>',
        };
      }
      if (url === 'https://pipefitter.in/links/go' && options.method === 'POST') {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'success', url: 'https://cdn.example/arolinks-hop.mkv' }),
        };
      }
      throw new Error('Unexpected URL: ' + url);
    },
    verifyDownload: async url => url === 'https://cdn.example/arolinks-hop.mkv' ? fakeVerified(url) : null,
    browserFactory: async () => {
      browserLaunched = true;
      throw new Error('Browser should not launch after static multi-hop resolution succeeds.');
    },
  });

  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.provider, 'AdLinkFly');
  assert.equal(result.resolvedUrl, 'https://cdn.example/arolinks-hop.mkv');
  assert.equal(browserLaunched, false);
});

test('allowBrowser=false throws BROWSER_WORKER_REQUIRED instead of launching Chrome on serverless', async () => {
  let browserLaunched = false;
  await assert.rejects(
    resolveIndianShortlink('https://gplinks.co/js-only', {
      allowBrowser: false,
      requestPage: async () => ({ statusCode: 200, headers: {}, body: '<html><body><div id="wait">Please wait</div></body></html>' }),
      verifyDownload: async () => null,
      browserFactory: async () => {
        browserLaunched = true;
        throw new Error('Must not launch Chrome when allowBrowser=false');
      },
    }),
    err => err && err.code === 'BROWSER_WORKER_REQUIRED'
  );
  assert.equal(browserLaunched, false);
});
