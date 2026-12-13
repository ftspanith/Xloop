'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createDownloadLinkResolver,
  isPublicIpAddress,
  isHostWithinDomain,
  normalizeHttpsUrl,
} = require('../utils/download-link-resolver');

const publicLookup = async () => [{ address: '8.8.8.8', family: 4 }];

test('GDFlix rotating subdomains are accepted only inside the configured base domain', () => {
  assert.equal(isHostWithinDomain('new11.gdflix.io', 'gdflix.io'), true);
  assert.equal(isHostWithinDomain('gdflix.io', 'gdflix.io'), true);
  assert.equal(isHostWithinDomain('gdflix.io.evil.example', 'gdflix.io'), false);
  assert.equal(isHostWithinDomain('notgdflix.io', 'gdflix.io'), false);
});

test('private, loopback, link-local, reserved and non-IP DNS results are blocked', () => {
  for (const address of [
    '0.1.2.3', '10.0.0.1', '127.0.0.1', '169.254.1.1',
    '172.16.0.1', '192.168.1.1', '100.64.0.1', '224.0.0.1',
    '198.51.100.2', '203.0.113.5', '::1', 'fc00::1',
    'fe80::1', 'ff02::1', '2001:db8::1', '2001:0::1',
    '2002:7f00:1::1', '64:ff9b::7f00:1',
  ]) assert.equal(isPublicIpAddress(address), false, address);
  assert.equal(isPublicIpAddress('8.8.8.8'), true);
  assert.equal(isPublicIpAddress('1.1.1.1'), true);
  assert.equal(isPublicIpAddress('2001:4860:4860::8888'), true);
});

test('HTTP source URLs are upgraded to HTTPS and credentials/non-standard ports are rejected', () => {
  assert.equal(normalizeHttpsUrl('http://new11.gdflix.io/file/abc').href, 'https://new11.gdflix.io/file/abc');
  assert.throws(() => normalizeHttpsUrl('https://user:pass@new11.gdflix.io/file'));
  assert.throws(() => normalizeHttpsUrl('https://new11.gdflix.io:8443/file'));
  assert.throws(() => normalizeHttpsUrl('javascript:alert(1)'));
});

test('resolver follows rotating GDFlix subdomains and extracts a supported Drive destination', async () => {
  const requested = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    finalDomains: ['drive.google.com'],
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requested.push(url);
      if (url === 'https://new11.gdflix.io/file/abc') {
        return { statusCode: 302, headers: { location: 'https://new12.gdflix.io/continue/abc' }, body: '' };
      }
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: '<html><a class="download-btn" href="https://drive.google.com/file/d/123/view">Download Drive</a></html>',
      };
    },
  });

  const result = await resolver.resolve('http://new11.gdflix.io/file/abc');
  assert.equal(result.resolvedUrl, 'https://drive.google.com/file/d/123/view');
  assert.equal(result.host, 'drive.google.com');
  assert.equal(result.via, 'anchor');
  assert.equal(result.redirects, 2);
  assert.deepEqual(requested, [
    'https://new11.gdflix.io/file/abc',
    'https://new12.gdflix.io/continue/abc',
  ]);
});

test('resolver returns an allowed final HTTP redirect without fetching the destination file', async () => {
  let requestCount = 0;
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    finalDomains: ['drive.google.com'],
    lookupAddresses: publicLookup,
    requestPage: async () => {
      requestCount += 1;
      return { statusCode: 302, headers: { location: 'https://drive.google.com/uc?id=abc' }, body: '' };
    },
  });
  const result = await resolver.resolve('https://new11.gdflix.io/file/abc');
  assert.equal(result.resolvedUrl, 'https://drive.google.com/uc?id=abc');
  assert.equal(requestCount, 1);
});

test('resolver never follows an unapproved external redirect', async () => {
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    finalDomains: ['drive.google.com'],
    lookupAddresses: publicLookup,
    requestPage: async () => ({
      statusCode: 302,
      headers: { location: 'https://127.0.0.1/admin' },
      body: '',
    }),
  });
  await assert.rejects(resolver.resolve('https://new11.gdflix.io/file/abc'), { code: 'UNSUPPORTED_REDIRECT_HOST' });
});

test('resolver follows a supported HubCloud interstitial and extracts the final Drive URL', async () => {
  const requested = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    finalDomains: ['drive.google.com'],
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requested.push(url);
      if (url === 'https://new11.gdflix.io/file/xyz') {
        return { statusCode: 302, headers: { location: 'https://hubcloud.foo/drive/xyz' }, body: '' };
      }
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: '<a class="btn" href="https://drive.google.com/file/d/xyz/view">Download File</a>',
      };
    },
  });

  const result = await resolver.resolve('https://new11.gdflix.io/file/xyz');
  assert.equal(result.resolvedUrl, 'https://drive.google.com/file/d/xyz/view');
  assert.deepEqual(requested, [
    'https://new11.gdflix.io/file/xyz',
    'https://hubcloud.foo/drive/xyz',
  ]);
});

test('an already-aborted request does not start an upstream fetch', async () => {
  let requestCount = 0;
  const controller = new AbortController();
  controller.abort();
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async () => { requestCount += 1; return {}; },
  });

  await assert.rejects(
    resolver.resolve('https://new11.gdflix.io/file/abc', { signal: controller.signal }),
    { code: 'REQUEST_ABORTED' }
  );
  assert.equal(requestCount, 0);
});

test('resolver rejects a source URL outside the configured base domain before making a request', async () => {
  let requestCount = 0;
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async () => { requestCount += 1; return {}; },
  });
  await assert.rejects(resolver.resolve('https://gdflix.io.evil.example/file'), { code: 'UNSUPPORTED_SOURCE_HOST' });
  assert.equal(requestCount, 0);
});

test('resolver detects redirect loops and caps traversal', async () => {
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async url => ({
      statusCode: 302,
      headers: { location: url },
      body: '',
    }),
  });
  await assert.rejects(resolver.resolve('https://new11.gdflix.io/file/abc'), { code: 'REDIRECT_LOOP' });
});

test('resolver reports missing public-page destinations without executing page scripts', async () => {
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: '<html><script>window.location="https://drive.google.com/file/d/123"</script><p>JavaScript required</p></html>',
    }),
  });
  await assert.rejects(resolver.resolve('https://new11.gdflix.io/file/abc'), { code: 'NO_DOWNLOAD_LINK' });
});

test('meta refresh destination is parsed relative to the resolved GDFlix page', async () => {
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    finalDomains: ['drive.google.com'],
    lookupAddresses: publicLookup,
    requestPage: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: '<meta http-equiv="refresh" content="0; url=https://drive.google.com/file/d/456/view">',
    }),
  });
  const result = await resolver.resolve('https://new11.gdflix.io/file/abc');
  assert.equal(result.resolvedUrl, 'https://drive.google.com/file/d/456/view');
  assert.equal(result.via, 'meta-refresh');
});
