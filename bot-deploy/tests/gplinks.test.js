require('./setup-env');

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  isGplinksFlowHost,
  inspectGplinksStepFlow,
  inspectGplinksRuntimeInPage,
  createGplinksStepInteractionError,
} = require('../resolver/gplinks');
const { resolveIndianShortlink } = require('../resolver/indian-shortlinks');

test('recognizes GPLinks flow hosts with strict hostname boundaries', () => {
  assert.equal(isGplinksFlowHost('gplinks.co'), true);
  assert.equal(isGplinksFlowHost('www.gplinks.co'), true);
  assert.equal(isGplinksFlowHost('sub.fakepe.com'), true);
  assert.equal(isGplinksFlowHost('rajcet.com'), true);
  assert.equal(isGplinksFlowHost('gplinks.co.evil.example'), false);
  assert.equal(isGplinksFlowHost('notgplinks.co'), false);
  assert.equal(isGplinksFlowHost('example.com'), false);
});

test('detects the published GPLinks nonce/step contract without returning secret values', () => {
  const html = [
    '<script>',
    'window.gpfConfig = { nonce: "private-nonce-value-123", steps: 3 };',
    'fetch("/wp-json/gpf/v1/advance")',
    '</script>',
  ].join('');

  const result = inspectGplinksStepFlow('https://fakepe.com/landing', html);
  assert.deepEqual(result, {
    provider: 'gplinks',
    host: 'fakepe.com',
    requiresStepFlow: true,
    stepCount: 3,
    estimatedWaitSeconds: 90,
  });
  assert.equal(JSON.stringify(result).includes('private-nonce-value-123'), false);
});

test('does not flag non-GPLinks sites or pages without an active nonce and step count', () => {
  const html = '<script>window.gpfConfig = { steps: 2 };</script>';
  assert.equal(inspectGplinksStepFlow('https://example.com/page', html), null);
  assert.equal(inspectGplinksStepFlow('https://gplinks.co/page', '<p>ordinary landing page</p>'), null);
  assert.equal(inspectGplinksStepFlow('not a URL', html), null);
});

test('runtime detector reads only safe GPLinks step metadata from the page context', () => {
  const context = {
    window: {
      location: { hostname: 'fakepe.com' },
      gpfConfig: { nonce: 'do-not-export-this', steps: '2' },
    },
  };
  const result = vm.runInNewContext(
    '(' + inspectGplinksRuntimeInPage.toString() + ')()',
    context
  );
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    provider: 'gplinks',
    host: 'fakepe.com',
    requiresStepFlow: true,
    stepCount: 2,
    estimatedWaitSeconds: 60,
  });
  assert.equal(JSON.stringify(result).includes('do-not-export-this'), false);
});

test('manual GPLinks step errors are explicit and do not expose nonce or cookie values', () => {
  const error = createGplinksStepInteractionError({
    stepCount: 2,
    nonce: 'private-nonce-value-123',
    cookies: 'lid=private; vid=private',
  });
  assert.equal(error.code, 'PROVIDER_INTERACTION_REQUIRED');
  assert.equal(error.provider, 'gplinks');
  assert.equal(error.reason, 'GPLINKS_STEP_FLOW_REQUIRED');
  assert.equal(error.requiredSteps, 2);
  assert.equal(error.estimatedWaitSeconds, 60);
  assert.deepEqual(error.diagnostics, {
    provider: 'gplinks',
    reason: 'GPLINKS_STEP_FLOW_REQUIRED',
    requiredSteps: 2,
    estimatedWaitSeconds: 60,
  });
  assert.match(error.message, /does not submit synthetic ad-impression counts/i);
  assert.match(error.message, /erase provider cookies/i);
  assert.equal(error.message.includes('private-nonce-value-123'), false);
  assert.equal(error.message.includes('lid=private'), false);
});

test('Telegram resolver stops at a GPLinks-managed step instead of posting fabricated ad impressions', async () => {
  let browserStarted = false;
  let advanceEndpointCalls = 0;
  let pageRequests = 0;
  const html = '<script>window.gpfConfig = { nonce: "private-nonce-value-123", steps: 2 };' +
    'fetch("/wp-json/gpf/v1/advance");</script>';

  await assert.rejects(
    () => resolveIndianShortlink('https://gplinks.co/abc123', {
      requestPage: async () => {
        pageRequests += 1;
        return {
          statusCode: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: html,
        };
      },
      verifyDownload: async () => null,
      fetchImpl: async url => {
        if (String(url).includes('/wp-json/gpf/v1/advance')) advanceEndpointCalls += 1;
        throw new Error('No external provider API should be called in this test.');
      },
      browserFactory: async () => {
        browserStarted = true;
        throw new Error('The browser should not start after a GPLinks step gate was detected.');
      },
    }),
    error => {
      assert.equal(error.code, 'PROVIDER_INTERACTION_REQUIRED');
      assert.equal(error.provider, 'gplinks');
      assert.equal(error.requiredSteps, 2);
      return true;
    }
  );

  assert.equal(pageRequests, 1);
  assert.equal(advanceEndpointCalls, 0);
  assert.equal(browserStarted, false);
});

test('a directly published verified destination wins before the GPLinks step-gate handoff', async () => {
  const destination = 'https://cdn.example/public-movie.mkv';
  const html = '<script>window.gpfConfig = { nonce: "private-nonce-value-123", steps: 2 };</script>' +
    '<a href="' + destination + '">Download</a>';
  const result = await resolveIndianShortlink('https://gplinks.co/abc123', {
    requestPage: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: html,
    }),
    verifyDownload: async url => url === destination ? {
      verified: true,
      resolvedUrl: destination,
      host: 'cdn.example',
      filename: 'public-movie.mkv',
      contentLength: 4096,
      contentType: 'video/x-matroska',
      statusCode: 206,
      rangeSupported: true,
    } : null,
    browserFactory: async () => { throw new Error('Browser should not be needed.'); },
  });

  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.resolvedUrl, destination);
});
