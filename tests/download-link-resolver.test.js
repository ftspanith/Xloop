'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createDownloadLinkResolver,
  isPublicIpAddress,
  isHostWithinDomain,
  normalizeHttpsUrl,
  canonicalizeKnownProviderUrl,
  extractDownloadOptions,
  extractIndexCandidates,
  classifyDownloadOption,
  extractFilenameFromUrl,
  extractPageMediaMeta,
  responseLooksLikeDownload,
  sniffContentTypeFromSample,
  verifyGeneratedDownloadUrl,
  probeFinalDownloadUrl,
  extractHubCloudDownloadPageLink,
  extractHubCloudServerLinks,
  getHubCloudServerPriority,
  isHubCloudHost,
  isTmbCloudHost,
  isItsFridayHost,
  isFourXFourHost,
  extractGdflixPackLinks,
  extractFourXFourPackLinks,
  extractDriveNextPackLinks,
  extractTmbCloudPackLinks,
  classifyResolverSource,
  parseRetryAfterMs,
  createUpstreamResponseError,
  isPlayableMediaResult,
} = require('../utils/download-link-resolver');

const publicLookup = async () => [{ address: '8.8.8.8', family: 4 }];
const exampleSource = 'https://gdflix.vip/file/JImtuXAGIbxLjY9';

function htmlPage(body) {
  return {
    statusCode: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body,
  };
}

test('rotating GDFlix source domains and subdomains are accepted without lookalike suffixes', () => {
  assert.equal(isHostWithinDomain('new11.gdflix.io', 'gdflix.io'), true);
  assert.equal(isHostWithinDomain('new18.gdflix.vip', 'gdflix.vip'), true);
  assert.equal(isHostWithinDomain('gdflix.vip', 'gdflix.vip'), true);
  assert.equal(isHostWithinDomain('gdflix.vip.evil.example', 'gdflix.vip'), false);
  assert.equal(isHostWithinDomain('notgdflix.vip', 'gdflix.vip'), false);
});

test('Retry-After accepts seconds and HTTP dates without unbounded waits', () => {
  const now = Date.parse('2026-12-27T00:00:00.000Z');
  assert.equal(parseRetryAfterMs({ 'retry-after': '12' }, now), 12_000);
  assert.equal(parseRetryAfterMs({ 'Retry-After': 'Sun, 27 Dec 2026 00:00:20 GMT' }, now), 20_000);
  assert.equal(parseRetryAfterMs({ 'retry-after': '99999' }, now), 15 * 60_000);
  assert.equal(parseRetryAfterMs({}, now), 0);
});

test('provider HTTP 429 is surfaced as PROVIDER_RATE_LIMITED with its retry hint', () => {
  const error = createUpstreamResponseError('GDFlix returned', {
    statusCode: 429,
    headers: { 'retry-after': '18' },
  });
  assert.equal(error.code, 'PROVIDER_RATE_LIMITED');
  assert.equal(error.statusCode, 429);
  assert.equal(error.retryAfterMs, 18_000);
  assert.match(error.message, /429/);
});

test('non-rate-limit upstream status retains the generic upstream classification', () => {
  const error = createUpstreamResponseError('HubCloud returned', {
    statusCode: 503,
    headers: {},
  });
  assert.equal(error.code, 'UPSTREAM_STATUS');
  assert.equal(error.statusCode, 503);
  assert.equal(error.retryAfterMs, undefined);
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
  assert.throws(() => normalizeHttpsUrl('https://user:pass@gdflix.vip/file'));
  assert.throws(() => normalizeHttpsUrl('https://gdflix.vip:8443/file'));
  assert.throws(() => normalizeHttpsUrl('javascript:alert(1)'));
});

test('Instant DL, Fast DL, Cloud and Index options are extracted as separate types', () => {
  const html = [
    '<a href="https://index.example/file/1">Index</a>',
    '<a class="btn" href="https://instant.example/file/1">Instant DL</a>',
    '<a class="btn" href="https://fast.example/file/1">Fast DL</a>',
    '<a class="btn" href="https://cloud.example/file/1">Quick Cloud Download</a>',
    '<a class="btn" href="https://drive.google.com/file/1">Google Drive</a>',
  ].join('');
  const found = extractDownloadOptions(html, exampleSource);
  assert.deepEqual(found.map(item => item.optionType), ['index', 'instant', 'fast', 'cloud']);
  assert.equal(found.some(item => /drive\.google/.test(item.href)), false);
  assert.equal(classifyDownloadOption('Instant Download'), 'instant');
  assert.equal(classifyDownloadOption('Insta DL'), 'instant');
  assert.equal(classifyDownloadOption('Fast Download'), 'fast');
  assert.equal(classifyDownloadOption('Cloud Download'), 'cloud');
  assert.equal(classifyDownloadOption('Index Link'), 'index');
  assert.equal(classifyDownloadOption('Cloud Download R2'), 'cloud-r2');
  assert.equal(classifyDownloadOption('FSL V2 R2'), 'fsl-v2-r2');
  assert.equal(classifyDownloadOption('Direct Server MGT'), 'direct-server-mgt');
});

test('GDFlix option parser prefers a published data target when href is a placeholder', () => {
  const found = extractDownloadOptions(
    '<a href="#" data-href="/wfile/index-one" class="btn">GD Index Links</a>',
    'https://gdflix.dev/file/sample'
  );
  assert.equal(found.length, 1);
  assert.equal(found[0].optionType, 'index');
  assert.equal(found[0].href, 'https://gdflix.dev/wfile/index-one');
});

test('GDFlix index parser reads data-download-url and onclick targets behind placeholder hrefs', () => {
  const found = extractIndexCandidates([
    '<a href="#" data-download-url="/files/Movie.2026.mkv">Movie.2026.mkv</a>',
    '<button href="#" onclick="window.open(\'/files/Episode.2026.mkv\')">Episode.2026.mkv</button>',
  ].join(''), 'https://gdflix.dev/wfile/index-one');
  assert.deepEqual(found.map(item => item.href), [
    'https://gdflix.dev/files/Movie.2026.mkv',
    'https://gdflix.dev/files/Episode.2026.mkv',
  ]);
});

test('GDFlix Index listing with href placeholders resolves a published, verified file', async () => {
  const requestedPages = [];
  const probed = [];
  const sourceUrl = 'https://gdflix.dev/file/index-placeholder';
  const indexUrl = 'https://gdflix.dev/wfile/index-one';
  const fileUrl = 'https://gdflix.dev/files/Movie.2026.1080p.HEVC.mkv';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.dev',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requestedPages.push(url);
      if (url === sourceUrl) {
        return htmlPage('<a href="#" data-href="/wfile/index-one" class="btn">GD Index Links</a>');
      }
      if (url === indexUrl) {
        return htmlPage('<a href="#" data-download-url="/files/Movie.2026.1080p.HEVC.mkv" class="file-entry">Movie.2026.1080p.HEVC.mkv</a>');
      }
      throw new Error('Unexpected provider page: ' + url);
    },
    probeDownload: async url => {
      probed.push(url);
      assert.equal(url, fileUrl);
      return {
        ok: true,
        statusCode: 206,
        resolvedUrl: 'https://cdn.example/Movie.2026.1080p.HEVC.mkv?token=temporary',
        host: 'cdn.example',
        filename: 'Movie.2026.1080p.HEVC.mkv',
        contentLength: 3_000_000_000,
        contentType: 'video/x-matroska',
        speedMbps: 42,
      };
    },
  });

  const result = await resolver.resolve(sourceUrl);
  assert.equal(result.verified, true);
  assert.equal(result.option, 'index');
  assert.equal(result.resolvedUrl, 'https://cdn.example/Movie.2026.1080p.HEVC.mkv?token=temporary');
  assert.deepEqual(requestedPages, [
    sourceUrl,
    indexUrl,
    indexUrl + '?type=2',
    indexUrl + '?type=3',
  ]);
  assert.deepEqual(probed, [fileUrl]);
});

test('the sample GDFlix .vip link resolves only a selected, verified page option', async () => {
  const requestedPages = [];
  const probed = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requestedPages.push(url);
      return htmlPage([
        '<a href="https://index.example/entry">Index</a>',
        '<a href="https://instant.example/file/movie">Instant DL</a>',
        '<a href="https://fast.example/file/movie">Fast DL</a>',
        '<a href="https://cloud.example/file/movie">Cloud Download</a>',
      ].join(''));
    },
    probeDownload: async url => {
      probed.push(url);
      if (url.includes('cloud.example')) return { ok: false, reason: 'not-a-file-response' };
      if (url.includes('fast.example')) {
        return { ok: true, resolvedUrl: url, host: 'fast.example', redirects: 1 };
      }
      return { ok: false, reason: 'not-a-file-response' };
    },
  });

  const result = await resolver.resolve(exampleSource);
  assert.equal(result.resolvedUrl, 'https://fast.example/file/movie');
  assert.equal(result.option, 'fast');
  assert.equal(result.verified, true);
  assert.equal(requestedPages.length, 1);
  assert.deepEqual([...probed].sort(), [
    'https://cloud.example/file/movie',
    'https://fast.example/file/movie',
    'https://index.example/entry',
    'https://instant.example/file/movie',
  ].sort());
});


test('FAST CLOUD generator submits the fresh page key/token and verifies its new result', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/sample-cloud';
  const cloudUrl = 'https://new11.gdflix.io/cloud/123/sample-cloud';
  const generatedUrl = 'https://busycdn.instadl.rest/generated-cloud-file';
  const cloudHtml = `<script>
    const cf_token = "fresh-cloud-token";
    async function taskaction(action = "cloud") {
      const formData = new FormData();
      formData.append("action", action);
      formData.append("key", "fresh-cloud-key");
      formData.append("action_token", cf_token);
      const response = await fetch("", { method: "POST", body: formData });
      return response.json();
    }
  </script>`;
  const postRequests = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async (url, options = {}) => {
      if (options.method === 'POST') {
        postRequests.push({ url, headers: options.headers, body: Buffer.from(options.body).toString('utf8') });
        return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ visit_url: generatedUrl }) };
      }
      if (url === pageUrl) return {
        ...htmlPage('<a href="' + cloudUrl + '">FAST CLOUD / ZIPDISK</a>'),
        headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': ['gd_root=root-cookie; Path=/; Secure'] },
      };
      if (url === cloudUrl) {
        assert.match(options.headers.cookie, /gd_root=root-cookie/);
        return {
          ...htmlPage(cloudHtml),
          headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': ['gd_session=fresh; Path=/; Secure'] },
        };
      }
      throw new Error('Unexpected page request: ' + url);
    },
    probeDownload: async url => url === generatedUrl
      ? { ok: true, resolvedUrl: url, host: 'busycdn.instadl.rest', redirects: 0 }
      : { ok: false, reason: 'not-a-file-response' },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.option, 'cloud');
  assert.equal(result.resolvedUrl, generatedUrl);
  assert.equal(postRequests.length, 1);
  assert.equal(postRequests[0].url, cloudUrl);
  assert.match(postRequests[0].body, /fresh-cloud-key/);
  assert.match(postRequests[0].body, /fresh-cloud-token/);
  assert.equal(postRequests[0].headers['x-token'], 'new11.gdflix.io');
  assert.match(postRequests[0].headers.cookie, /gd_session=fresh/);
  assert.match(postRequests[0].headers.cookie, /gd_root=root-cookie/);
});

test('Cloud page published Cloud Resume Download worker link is probed before interactive generation', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/sample-cloud-resume';
  const cloudUrl = 'https://new11.gdflix.io/cloud/1797237054/sample-cloud-resume';
  const workerUrl = 'https://cloud-dl.example.workers.dev/opaque/file-token';
  const requested = [];
  const probed = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async (url, options = {}) => {
      requested.push({ url, method: options.method || 'GET' });
      if (url === pageUrl) {
        return htmlPage('<a href="' + cloudUrl + '">FAST CLOUD / ZIPDISK</a>');
      }
      if (url === cloudUrl) {
        return htmlPage('<a class="btn btn-success" href="' + workerUrl + '">Cloud Resume Download</a>');
      }
      throw new Error('Unexpected page request: ' + url);
    },
    probeDownload: async url => {
      probed.push(url);
      return url === workerUrl
        ? { ok: true, resolvedUrl: url, host: 'cloud-dl.example.workers.dev', redirects: 0 }
        : { ok: false, reason: 'not-a-file-response' };
    }
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.option, 'cloud');
  assert.equal(result.resolvedUrl, workerUrl);
  assert.deepEqual(probed, [workerUrl]);
  assert.deepEqual(requested, [
    { url: pageUrl, method: 'GET' },
    { url: cloudUrl, method: 'GET' }
  ]);
});

test('Observed GDFlix generate() Cloud action accepts Quick_url response', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/sample-generate-cloud';
  const cloudUrl = 'https://new11.gdflix.io/cloud/1797237054/sample-generate-cloud';
  const generatedUrl = 'https://busycdn.instadl.rest/generated-quick-cloud';
  const cloudHtml = `<script>
    let cf_token = "fresh-generate-token";
    async function generate(action = "cloud") {
      const formData = new FormData();
      formData.append("action", action);
      formData.append("key", "fresh-generate-key");
      formData.append("action_token", cf_token);
      const response = await fetch(window.location.pathname, {
        method: "POST",
        headers: { "x-token": window.location.hostname },
        body: formData
      });
      return response.json();
    }
  </script>`;
  let posted = null;
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async (url, options = {}) => {
      if (options.method === 'POST') {
        posted = {
          url,
          headers: options.headers,
          body: Buffer.from(options.body).toString('utf8')
        };
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ Quick_url: generatedUrl })
        };
      }
      if (url === pageUrl) {
        return htmlPage('<a href="' + cloudUrl + '">FAST CLOUD / ZIPDISK</a>');
      }
      if (url === cloudUrl) return htmlPage(cloudHtml);
      throw new Error('Unexpected page request: ' + url);
    },
    probeDownload: async url => url === generatedUrl
      ? { ok: true, resolvedUrl: url, host: 'busycdn.instadl.rest', redirects: 0 }
      : { ok: false, reason: 'not-a-file-response' }
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.option, 'cloud');
  assert.equal(result.resolvedUrl, generatedUrl);
  assert.equal(posted.url, cloudUrl);
  assert.equal(posted.headers['x-token'], 'new11.gdflix.io');
  assert.match(posted.body, /fresh-generate-key/);
  assert.match(posted.body, /fresh-generate-token/);
});

test('Instant generator uses a fresh action token and posts to the observed /mfile/ path', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/sample-instant';
  const generatedUrl = 'https://busycdn.instadl.rest/generated-instant-file';
  const pageHtml = `<script>
    var cf_token = "fresh-instant-token";
    async function taskaction(action = "instant") {
      const currentPath = window.location.pathname;
      const newPath = currentPath.replace('file', 'mfile');
      const formData = new FormData();
      formData.append("action", action);
      formData.append("key", "instant-page-key");
      formData.append("action_token", cf_token);
      const response = await fetch(newPath, { method: "POST", body: formData });
      return response.json();
    }
  </script>`;
  let posted = null;
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async (url, options = {}) => {
      if (options.method === 'POST') {
        posted = { url, body: Buffer.from(options.body).toString('utf8') };
        return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: generatedUrl }) };
      }
      return htmlPage(pageHtml);
    },
    probeDownload: async url => ({ ok: true, resolvedUrl: url, host: new URL(url).hostname, redirects: 0 }),
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.option, 'instant');
  assert.equal(result.resolvedUrl, generatedUrl);
  assert.equal(posted.url, 'https://new11.gdflix.io/mfile/sample-instant');
  assert.match(posted.body, /fresh-instant-token/);
});

test('Index link opens its listing page and verifies a file link found there', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/sample-index';
  const indexUrl = 'https://new11.gdflix.io/wfile/sample-index';
  const fileUrl = 'https://files.example/downloads/sample.mkv';
  const requested = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requested.push(url);
      if (url === pageUrl) return htmlPage('<a href="' + indexUrl + '">GD Index Links</a>');
      if (url === indexUrl) return htmlPage('<a href="' + fileUrl + '">sample.mkv</a>');
      throw new Error('Unexpected page request: ' + url);
    },
    probeDownload: async url => url === fileUrl
      ? { ok: true, resolvedUrl: url, host: 'files.example', redirects: 0 }
      : { ok: false, reason: 'not-a-file-response' },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.option, 'index');
  assert.equal(result.resolvedUrl, fileUrl);
  assert.deepEqual(requested, [
    pageUrl,
    indexUrl,
    indexUrl + '?type=2',
    indexUrl + '?type=3',
  ]);
});

test('verified Instant DL is preferred over a faster Index result and returns its final redirect URL', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/sample-index-instant';
  const instantUrl = 'https://busycdn.instadl.rest/redirect/sample-token';
  const indexUrl = 'https://new11.gdflix.io/wfile/sample-index-instant';
  const indexFileUrl = 'https://files.example/downloads/sample.mkv';
  const instantFinalUrl = 'https://cdn.example/files/sample-final.mkv';
  const probed = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === pageUrl) {
        return htmlPage(
          '<a href="' + instantUrl + '">Insta DL</a>' +
          '<a href="' + indexUrl + '">GD Index Links</a>'
        );
      }
      if (url === indexUrl) return htmlPage('<a href="' + indexFileUrl + '">sample.mkv</a>');
      throw new Error('Unexpected page request: ' + url);
    },
    probeDownload: async url => {
      probed.push(url);
      if (url === indexFileUrl) {
        return { ok: true, resolvedUrl: indexFileUrl, host: 'files.example', redirects: 0 };
      }
      if (url === instantUrl) {
        await new Promise(resolve => setTimeout(resolve, 40));
        return { ok: true, resolvedUrl: instantFinalUrl, host: 'cdn.example', redirects: 2 };
      }
      return { ok: false, reason: 'not-a-file-response' };
    },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.option, 'instant');
  assert.equal(result.resolvedUrl, instantFinalUrl);
  assert.equal(result.host, 'cdn.example');
  assert.equal(result.redirects, 2);
  assert.equal(result.verified, true);
  assert.deepEqual([...probed].sort(), [instantUrl, indexFileUrl].sort());
});

test('a click performs a fresh scrape and probe; generated URLs are never cached', async () => {
  let scrapeCount = 0;
  let probeCount = 0;
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async () => {
      scrapeCount += 1;
      return htmlPage('<a href="https://fast.example/file/' + scrapeCount + '">Fast DL</a>');
    },
    probeDownload: async url => {
      probeCount += 1;
      return { ok: true, resolvedUrl: url, host: 'fast.example', redirects: 0 };
    },
  });

  const first = await resolver.resolve(exampleSource);
  const second = await resolver.resolve(exampleSource);
  assert.equal(first.resolvedUrl, 'https://fast.example/file/1');
  assert.equal(second.resolvedUrl, 'https://fast.example/file/2');
  assert.equal(scrapeCount, 2);
  assert.equal(probeCount, 2);
});

test('when every option fails verification the resolver returns a manual-page fallback error', async () => {
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async () => htmlPage([
      '<a href="https://cloud.example/file/1">Cloud Download</a>',
      '<a href="https://fast.example/file/1">Fast DL</a>',
      '<a href="https://instant.example/file/1">Instant DL</a>',
    ].join('')),
    probeDownload: async () => ({ ok: false, reason: 'not-a-file-response' }),
  });

  await assert.rejects(resolver.resolve(exampleSource), { code: 'NO_WORKING_DOWNLOAD_LINK' });
});

test('resolver follows rotating GDFlix source redirects before scraping that one page', async () => {
  const requested = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requested.push(url);
      if (url === exampleSource) {
        return { statusCode: 302, headers: { location: 'https://new11.gdflix.io/file/JImtuXAGIbxLjY9' }, body: '' };
      }
      return htmlPage('<a href="https://cloud.example/file/1">Cloud Download</a>');
    },
    probeDownload: async url => ({ ok: true, resolvedUrl: url, host: 'cloud.example', redirects: 0 }),
  });

  const result = await resolver.resolve(exampleSource);
  assert.equal(result.option, 'cloud');
  assert.deepEqual(requested, [
    exampleSource,
    'https://new11.gdflix.io/file/JImtuXAGIbxLjY9',
  ]);
});

test('resolver refuses a source URL outside the configured GDFlix domains before fetching', async () => {
  let requestCount = 0;
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async () => { requestCount += 1; return htmlPage(''); },
  });
  await assert.rejects(
    resolver.resolve('https://gdflix.vip.evil.example/file/abc'),
    { code: 'UNSUPPORTED_SOURCE_HOST' }
  );
  assert.equal(requestCount, 0);
});

test('an already-aborted request does not start an upstream fetch', async () => {
  let requestCount = 0;
  const controller = new AbortController();
  controller.abort();
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async () => { requestCount += 1; return htmlPage(''); },
  });

  await assert.rejects(
    resolver.resolve(exampleSource, { signal: controller.signal }),
    { code: 'REQUEST_ABORTED' }
  );
  assert.equal(requestCount, 0);
});


test('GDFlix option buttons using literal onclick URLs are extracted without executing JavaScript', () => {
  const html = [
    '<button class="btn cloud" onclick="window.open(\'https://cloud.example/file/1\')">Cloud</button>',
    '<button class="btn fast" onclick="location.href=\'https://fast.example/file/1\'">Fast</button>',
    '<a href="https://instant.example/file/1">Instant Download</a>',
    '<a href="https://index.example/file/1">Index</a>',
  ].join('');
  const found = extractDownloadOptions(html, exampleSource);
  assert.deepEqual(found.map(item => item.optionType), ['cloud', 'fast', 'instant', 'index']);
  assert.deepEqual(found.map(item => item.href), [
    'https://cloud.example/file/1',
    'https://fast.example/file/1',
    'https://instant.example/file/1',
    'https://index.example/file/1',
  ]);
});

test('download verification accepts chunked binary file bodies without Content-Length', () => {
  assert.equal(responseLooksLikeDownload(200, {
    'content-type': 'application/octet-stream',
    'transfer-encoding': 'chunked',
  }, Buffer.alloc(1024, 1)), true);
  assert.equal(responseLooksLikeDownload(200, {
    'content-type': 'video/mp4',
    'transfer-encoding': 'chunked',
  }, Buffer.alloc(1024, 1)), false, 'inline media without a range response is not eligible');

  const mp4Sample = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  assert.equal(responseLooksLikeDownload(206, {
    'content-type': 'video/mp4',
    'content-range': 'bytes 0-11/1200000',
    'content-length': '12',
  }, mp4Sample), true, 'inline MP4 with a valid Content-Range should pass');

  const webmSample = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x86, 0x81]);
  assert.equal(responseLooksLikeDownload(206, {
    'content-type': 'video/webm',
    'content-range': 'bytes 0-7/1200000',
    'content-length': '8',
    'content-disposition': 'inline; filename="movie.webm"',
  }, webmSample), true, 'inline WebM with a valid Content-Range should pass');

  assert.equal(responseLooksLikeDownload(206, {
    'content-type': 'video/mp4',
    'content-range': 'bytes 0-11/1200000',
    'content-length': '12',
  }, Buffer.from('<html>error')), false, 'HTML bodies must not pass as ranged media');
  assert.equal(responseLooksLikeDownload(200, {
    'content-type': 'video/mp4',
    'content-disposition': 'attachment; filename="movie.mkv"',
    'transfer-encoding': 'chunked',
  }, Buffer.alloc(1024, 1)), true);
});

test('download verification accepts binary/ranged file responses and rejects HTML or JSON error pages', () => {
  assert.equal(responseLooksLikeDownload(206, {
    'content-type': 'video/x-matroska',
    'content-disposition': 'attachment; filename="movie.mkv"',
    'content-range': 'bytes 0-1023/500000',
    'content-length': '1024',
  }, Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), true);

  assert.equal(responseLooksLikeDownload(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': '300',
  }, Buffer.from('<!doctype html><html><body>Not found</body></html>')), false);

  assert.equal(responseLooksLikeDownload(200, {
    'content-type': 'application/json',
    'content-length': '40',
  }, Buffer.from('{"error":"file unavailable"}')), false);
});

test('download verification blocks private destination DNS before making a request', async () => {
  await assert.rejects(
    probeFinalDownloadUrl('https://fast.example/file/1', {
      lookupAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    }),
    { code: 'BLOCKED_HOST' }
  );
});

test('Google Drive, Gofile and PixelDrain are rejected as final destinations', async () => {
  const forbidden = [
    'https://drive.google.com/file/d/123/view',
    'https://drive.usercontent.google.com/download?id=123',
    'https://docs.google.com/uc?id=123',
    'https://gofile.io/d/abc123',
    'https://pixeldrain.com/u/abc123',
  ];
  let dnsCalls = 0;
  for (const url of forbidden) {
    const result = await probeFinalDownloadUrl(url, {
      lookupAddresses: async () => {
        dnsCalls += 1;
        throw new Error('blocked destination must not be resolved');
      },
    });
    assert.equal(result.ok, false, url);
    assert.equal(result.reason, 'unsupported-final-provider', url);
  }
  assert.equal(dnsCalls, 0, 'forbidden destinations must be rejected before DNS lookup');
});

test('configured final domains can narrow destinations without old Drive/Gofile/PixelDrain defaults', () => {
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    finalDomains: ['fast.example', 'instant.example', 'cloud.example'],
    lookupAddresses: publicLookup,
    requestPage: async () => htmlPage(''),
  });
  assert.deepEqual(resolver.finalDomains.sort(), ['cloud.example', 'fast.example', 'instant.example']);
});


test('live GDFlix file-page markup classifies FAST CLOUD correctly and falls through to the static Instant DL URL', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/JImtuXAGIbxLjY9';
  // Deliberately fake: never commit a live, expiring signed CDN URL.
  const instantHref = 'https://busycdn.instadl.rest/fixture-signed-url?bytes=30890118117';
  const cloudHref = 'https://gdflix.vip/cloud/1797229654/JImtuXAGIbxLjY9';
  const indexHref = 'https://gdflix.vip/wfile/JImtuXAGIbxLjY9';
  const html = [
    '<a href="' + instantHref + '" class="btn btn-danger"><b>Instant DL [10GBPS]</b></a>',
    '<a href="' + cloudHref + '" class="btn btn-secondary"><b>FAST CLOUD / ZIPDISK</b></a>',
    '<a href="' + indexHref + '" class="btn btn-outline-success">GD Index Links</a>',
    '<a href="https://gdflix.vip/login?ref=/file/JImtuXAGIbxLjY9" class="btn btn-primary">Login To DL [10GBPS]</a>',
    '<a href="https://filesgram.xyz/?start=fixture" class="btn btn-info">Telegram File</a>',
    '<a href="https://goflix.sbs/en/mirror/fixture" class="btn btn-outline-info">GoFile [Multiup]</a>',
  ].join('');

  const extracted = extractDownloadOptions(html, pageUrl);
  assert.deepEqual(
    extracted.map(item => ({ optionType: item.optionType, href: item.href })),
    [
      { optionType: 'instant', href: instantHref },
      { optionType: 'cloud', href: cloudHref },
      { optionType: 'index', href: 'https://gdflix.vip/wfile/JImtuXAGIbxLjY9' },
    ]
  );
  assert.equal(classifyDownloadOption('FAST CLOUD / ZIPDISK'), 'cloud');

  const probed = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === cloudHref || url === indexHref) return htmlPage('<p>Provider page fixture</p>');
      return htmlPage(html);
    },
    probeDownload: async url => {
      probed.push(url);
      if (url === instantHref) {
        return {
          ok: true,
          resolvedUrl: instantHref,
          host: 'busycdn.instadl.rest',
          redirects: 0,
        };
      }
      return { ok: false, reason: 'not-a-file-response' };
    },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.option, 'instant');
  assert.equal(result.resolvedUrl, instantHref);
  assert.deepEqual([...probed].sort(), [cloudHref, instantHref, indexHref].sort());
});


test('resolver checks up to seven discovered options concurrently and redirects to the fastest verified file', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/sample-fastest';
  const options = [
    { label: 'Cloud Download R2', href: 'https://cloud-r2.example/file/a', delay: 190 },
    { label: 'FSL V2 R2', href: 'https://fsl-r2.example/file/b', delay: 145 },
    { label: 'Direct Server MGT', href: 'https://direct-mgt.example/file/c', delay: 105 },
    { label: 'Fast DL', href: 'https://fast.example/file/d', delay: 165 },
    { label: 'Instant DL', href: 'https://instant.example/file/e', delay: 65 },
    { label: 'GD Index Links', href: 'https://index.example/file/f', delay: 125 },
    { label: 'Cloud Download', href: 'https://cloud.example/file/g', delay: 85 },
  ];
  const html = options.map(item =>
    '<a href="' + item.href + '">' + item.label + '</a>'
  ).join('');
  const started = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async () => htmlPage(html),
    probeDownload: async url => {
      started.push(url);
      const item = options.find(option => option.href === url);
      await new Promise(resolve => setTimeout(resolve, item.delay));
      return {
        ok: true,
        resolvedUrl: url,
        host: new URL(url).hostname,
        redirects: 0,
      };
    },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(started.length, 7, 'all seven extracted options should be checked');
  assert.equal(new Set(started).size, 7, 'each option should be checked once');
  assert.equal(result.resolvedUrl, 'https://instant.example/file/e');
  assert.equal(result.option, 'instant');
  assert.equal(result.verified, true);
  assert.equal(result.probeDurationMs, undefined, 'internal timing must not leak into the public result');
});





test('GDFlix selects the fastest measured direct response even when Instant DL has first preference', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/live-speed-choice';
  const instant = 'https://instant.example/movie.mkv';
  const cloud = 'https://cloud.example/movie.mkv';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async () => htmlPage(
      '<a href="' + instant + '">Instant DL</a>' +
      '<a href="' + cloud + '">Cloud Download</a>'
    ),
    probeDownload: async url => ({
      ok: true,
      resolvedUrl: url,
      host: new URL(url).hostname,
      redirects: 0,
      speedMbps: url === instant ? 18 : 240,
    }),
  });
  const result = await resolver.resolve(pageUrl);
  assert.equal(result.resolvedUrl, cloud);
  assert.equal(result.option, 'cloud');
  assert.equal(result.speedMbps, 240);
});

test('GDFlix Instant DL is the preferred tie-breaker when live speeds match', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/instant-tie-choice';
  const instant = 'https://instant.example/movie.mkv';
  const cloud = 'https://cloud.example/movie.mkv';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async () => htmlPage(
      '<a href="' + instant + '">Instant DL</a>' +
      '<a href="' + cloud + '">Cloud Download</a>'
    ),
    probeDownload: async url => ({
      ok: true,
      resolvedUrl: url,
      host: new URL(url).hostname,
      redirects: 0,
      speedMbps: 72,
    }),
  });
  const result = await resolver.resolve(pageUrl);
  assert.equal(result.resolvedUrl, instant);
  assert.equal(result.option, 'instant');
});

test('fastest option ranking includes the time spent opening provider intermediate pages', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/sample-end-to-end';
  const cloudPageUrl = 'https://new11.gdflix.io/cloud/123/sample-end-to-end';
  const cloudWorkerUrl = 'https://cloud-worker.example/download/sample';
  const instantUrl = 'https://instant.example/download/sample';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === pageUrl) {
        return htmlPage(
          '<a href="' + cloudPageUrl + '">Cloud Download</a>' +
          '<a href="' + instantUrl + '">Instant DL</a>'
        );
      }
      if (url === cloudPageUrl) {
        await new Promise(resolve => setTimeout(resolve, 110));
        return htmlPage('<a href="' + cloudWorkerUrl + '">Cloud Resume Download</a>');
      }
      throw new Error('Unexpected provider page: ' + url);
    },
    probeDownload: async url => {
      await new Promise(resolve => setTimeout(resolve, url === cloudWorkerUrl ? 5 : 45));
      return {
        ok: true,
        resolvedUrl: url,
        host: new URL(url).hostname,
        redirects: 0,
      };
    },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.resolvedUrl, instantUrl,
    'the direct Instant option should win because Cloud intermediate-page time is included');
});


test('verified Cloud response carries Content-Disposition filename and content length through the resolver', async () => {
  const pageUrl = 'https://new11.gdflix.io/file/sample-file-metadata';
  const directUrl = 'https://cdn.example/files/opaque-id';
  const filename = 'The.Real.Film.2024.1080p.WEB-DL.mkv';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: publicLookup,
    requestPage: async () => htmlPage('<a href="' + directUrl + '">Instant DL</a>'),
    probeDownload: async url => url === directUrl
      ? {
          ok: true,
          resolvedUrl: directUrl,
          host: 'cdn.example',
          redirects: 0,
          filename,
          contentLength: 5 * 1024 * 1024,
          contentType: 'video/x-matroska',
        }
      : { ok: false, reason: 'not-a-file-response' },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.filename, filename);
  assert.equal(result.contentLength, 5 * 1024 * 1024);
  assert.equal(result.contentType, 'video/x-matroska');
});




test('HubCloud resolves the real /drive page script link and extracts the published download mirrors', () => {
  const source = 'https://hubcloud.ist/drive/Qulfiz41zzz0gq1';
  const secondStage = 'https://hubcloud.ist/vcloud/Qulfiz41zzz0gq1';
  const doubleEncoded = Buffer.from(Buffer.from(secondStage, 'utf8').toString('base64'), 'utf8').toString('base64');
  const scriptPage = '<script>var vcloudLink = atob(atob("' + doubleEncoded + '"));</script>';
  assert.equal(extractHubCloudDownloadPageLink(scriptPage, source), secondStage);

  const plainEncoded = Buffer.from(secondStage, 'utf8').toString('base64');
  assert.equal(
    extractHubCloudDownloadPageLink('<script>var url = "https://hubcloud.ist/?r=' + plainEncoded + '";</script>', source),
    secondStage
  );
  assert.equal(
    extractHubCloudDownloadPageLink('<a href="/vcloud/Qulfiz41zzz0gq1"><i class="fa fa-file-download fa-lg"></i></a>', source),
    secondStage
  );
  assert.equal(isHubCloudHost('hubcloud.ist'), true);
  assert.equal(isHubCloudHost('hubcloud.mov'), true);
  assert.equal(isHubCloudHost('cdn.hubcloud.ist'), true);
  assert.equal(isHubCloudHost('hubcloud.ist.evil.example'), false);
  assert.equal(isItsFridayHost('itsfriday.apexes.workers.dev'), true);
  assert.equal(isItsFridayHost('notitsfriday.apexes.workers.dev'), false);
  assert.equal(classifyResolverSource('hubcloud.ist', ['gdflix.vip'], ['hubcloud.ist']), 'hubcloud');
  assert.equal(classifyResolverSource('hubcloud.mov', ['gdflix.vip'], ['hubcloud.mov']), 'hubcloud');
  assert.equal(classifyResolverSource('itsfriday.apexes.workers.dev', ['gdflix.vip'], ['hubcloud.ist']), 'itsfriday');
});

test('HubCloud recognizes 10Gbps Cloud labels and gives them first-priority tie-break preference', () => {
  const page = 'https://hubcloud.ist/vcloud/10gbpscloud';
  const html = '<div class="card"><div class="card-body"><h2>10Gbps Cloud</h2><a href="https://10gbpscloud.example/file/movie.mkv">Download File</a></div></div>';
  const items = extractHubCloudServerLinks(html, page);
  assert.ok(items.some(item => item.optionType === '10gbps-cloud' && item.label === '10Gbps Cloud'));
  assert.equal(getHubCloudServerPriority('10Gbps Cloud'), 0);
  assert.equal(getHubCloudServerPriority('Cloud 10 Gbps'), 0);
});

test('HubCloud identifies FastZip as a verified mirror option without treating it as a new source host', () => {
  const page = 'https://hubcloud.ist/vcloud/fastzip';
  const html = [
    '<div class="card"><div class="card-body"><h2>FastZip</h2><a class="btn btn-success" href="https://fastzip.example/file/movie.mp4">Download File</a></div></div>',
    '<div class="card"><div class="card-body"><h2>Instant 10Gbps</h2><a href="https://instant10.example/file/movie.mp4">Download File</a></div></div>',
  ].join('');
  const items = extractHubCloudServerLinks(html, page);
  assert.ok(items.some(item => item.optionType === 'fastzip' && item.label === 'FastZip'));
  assert.ok(items.some(item => item.optionType === 'instant-10gbps'));
  assert.equal(getHubCloudServerPriority('FastZip'), 4);
});

test('HubCloud download page exposes S3, Cloudflare Storage, CF Worker, FSLv2, FastDL and HubCDN mirrors', () => {
  const html = [
    '<div class="card"><div class="card-body"><h2>Instant 10Gbps</h2><a class="btn btn-success btn-lg h6" href="https://instant10.example/file/movie">Download File</a></div></div>',
    '<div class="card"><div class="card-body"><h2>S3 Server</h2><a class="btn btn-success btn-lg h6" href="https://s3.example/file/movie">Download File</a></div></div>',
    '<div class="card"><div class="card-body"><h2>Cloudflare Storage</h2><a class="btn btn-success btn-lg h6" href="https://cloudflarestorage.example/movie">Download File</a></div></div>',
    '<div class="card"><div class="card-body"><h2>CF Worker</h2><a class="btn btn-success btn-lg h6" href="https://worker.example.dev/dl/movie">Download File</a></div></div>',
    '<div class="card"><div class="card-body"><h2>FSL V2</h2><a class="btn btn-success btn-lg h6" href="https://fslv2.example/file/movie">Download File</a></div></div>',
    '<div class="card"><div class="card-body"><h2>FastDL</h2><a class="btn btn-success btn-lg h6" href="https://fastdl.example/file/movie">Download File</a></div></div>',
    '<div class="card"><div class="card-body"><h2>HubCDN</h2><a class="btn btn-success btn-lg h6" href="https://hubcdn.example/file/movie">Download File</a></div></div>',
  ].join('');
  const links = extractHubCloudServerLinks(html, 'https://hubcloud.ist/vcloud/123');
  assert.deepEqual(links.map(item => item.optionType), ['instant-10gbps', 's3', 'cf-storage', 'cf-worker', 'fsl-v2', 'fastdl', 'hubcdn']);
  assert.equal(links[1].server.includes('S3 Server'), true, 'server name is read from the surrounding card heading');
  assert.equal(getHubCloudServerPriority('Instant 10Gbps'), 0);
  assert.equal(getHubCloudServerPriority('Cloudflare Storage'), 1);
  assert.equal(getHubCloudServerPriority('CF Worker'), 2);
  assert.equal(getHubCloudServerPriority('FSL V2'), 3);
});

test('HubCloud speed-tests all published mirrors and chooses the fastest verified file', async () => {
  const source = 'https://hubcloud.ist/drive/sample123';
  const linksPage = 'https://hubcloud.ist/vcloud/sample123';
  const s3 = 'https://s3.example/movie.mkv';
  const fsl = 'https://fsl.example/movie.mkv';
  const cfWorker = 'https://worker.example.dev/dl/movie';
  const indexPage = 'https://hubcloud.ist/index/sample123';
  const indexFile = 'https://indexcdn.example/movie.mkv';
  const secondStage = Buffer.from(Buffer.from(linksPage, 'utf8').toString('base64'), 'utf8').toString('base64');
  const requests = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    intermediateDomains: ['hubcloud.ist'],
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requests.push(url);
      if (url === source) return htmlPage('<script>var url = atob(atob("' + secondStage + '"));</script>');
      if (url === linksPage) return htmlPage([
        '<div class="card"><div class="card-body"><h2>S3 Server</h2><a href="' + s3 + '">Download File</a></div></div>',
        '<div class="card"><div class="card-body"><h2>FSL V2</h2><a href="' + fsl + '">Download File</a></div></div>',
        '<a href="' + indexPage + '">Index Link</a>',
      ].join(''));
      if (url === indexPage) return htmlPage('<a href="' + indexFile + '">movie.mkv</a>');
      throw new Error('Unexpected HubCloud page: ' + url);
    },
    probeDownload: async url => {
      const speed = url === s3 ? 30 : (url === fsl ? 45 : (url === indexFile ? 90 : 0));
      return speed
        ? { ok: true, resolvedUrl: url, host: new URL(url).hostname, redirects: 0, speedMbps: speed }
        : { ok: false, reason: 'not-a-file-response' };
    },
  });
  const result = await resolver.resolve(source);
  assert.equal(result.option, 'hubcloud');
  assert.equal(result.resolvedUrl, indexFile, 'the measured 90 Mbps Index file beats slower S3 and FSL mirrors');
  assert.equal(result.speedMbps, 90);
  assert.ok(requests.includes(source));
  assert.ok(requests.includes(linksPage));
  assert.ok(requests.includes(indexPage));
});

test('HubCloud chooses the fastest measured route even when its static tier preference is lower', async () => {
  const source = 'https://hubcloud.ist/drive/sample456';
  const linksPage = 'https://hubcloud.ist/vcloud/sample456';
  const r2 = 'https://r2.example/movie.mkv';
  const fsl = 'https://fsl.example/movie.mkv';
  const secondStage = Buffer.from(Buffer.from(linksPage, 'utf8').toString('base64'), 'utf8').toString('base64');
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    intermediateDomains: ['hubcloud.ist'],
    lookupAddresses: publicLookup,
    requestPage: async url => url === source
      ? htmlPage('<script>var url = atob(atob("' + secondStage + '"));</script>')
      : htmlPage([
          '<div class="card"><div class="card-body"><h2>Cloudflare Storage</h2><a href="' + r2 + '">Download File</a></div></div>',
          '<div class="card"><div class="card-body"><h2>FSL V2</h2><a href="' + fsl + '">Download File</a></div></div>',
        ].join('')),
    probeDownload: async url => ({
      ok: true, resolvedUrl: url, host: new URL(url).hostname, redirects: 0,
      speedMbps: url === r2 ? 12 : 80,
    }),
  });
  const result = await resolver.resolve(source);
  assert.equal(result.resolvedUrl, fsl, '80 Mbps FSL wins over the slower 12 Mbps Cloudflare/R2 route');
  assert.equal(result.speedMbps, 80);
});



test('HubCloud Instant 10Gbps is the preferred tie-breaker when real-time speeds are equal', async () => {
  const source = 'https://hubcloud.ist/drive/instant-10gbps';
  const linksPage = 'https://hubcloud.ist/vcloud/instant-10gbps';
  const instant = 'https://instant10.example/movie.mkv';
  const cloudflare = 'https://r2.example/movie.mkv';
  const encoded = Buffer.from(Buffer.from(linksPage, 'utf8').toString('base64'), 'utf8').toString('base64');
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    intermediateDomains: ['hubcloud.ist'],
    lookupAddresses: publicLookup,
    requestPage: async url => url === source
      ? htmlPage('<script>var url = atob(atob("' + encoded + '"));</script>')
      : htmlPage([
          '<div class="card"><div class="card-body"><h2>Instant 10Gbps</h2><a href="' + instant + '">Download File</a></div></div>',
          '<div class="card"><div class="card-body"><h2>Cloudflare Storage</h2><a href="' + cloudflare + '">Download File</a></div></div>',
        ].join('')),
    probeDownload: async url => ({
      ok: true, resolvedUrl: url, host: new URL(url).hostname, redirects: 0, speedMbps: 50,
    }),
  });
  const result = await resolver.resolve(source);
  assert.equal(result.resolvedUrl, instant);
  assert.equal(result.via, 'hubcloud-instant-10gbps');
});

test('ItsFriday worker /dl URL is verified as a direct redirecting download and never cached', async () => {
  const source = 'https://itsfriday.apexes.workers.dev/dl/161j0ia';
  const finalUrl = 'https://cdn.example/movie.mkv';
  let probes = 0;
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    probeDownload: async url => {
      probes += 1;
      assert.equal(url, source);
      return { ok: true, resolvedUrl: finalUrl, host: 'cdn.example', redirects: 1, speedMbps: 72 };
    },
  });
  const result = await resolver.resolve(source);
  assert.equal(result.option, 'itsfriday');
  assert.equal(result.via, 'itsfriday-worker');
  assert.equal(result.resolvedUrl, finalUrl);
  assert.equal(result.speedMbps, 72);
  await resolver.resolve(source);
  assert.equal(probes, 2);
});


test('HubCloud follows its exact gamerxyt generator page and verifies PixelServer, FSL R2 and Buzz Server options', async () => {
  const source = 'https://hubcloud.mov/drive/iwakigzxbftx2it';
  const generator = 'https://gamerxyt.com/hubcloud.php?host=hubcloud&id=sample&token=fixture';
  const pixel = 'https://pixeldrain.dev/u/negn6f';
  const fsl = 'https://89849b04be0098bb9cdf4caa3b1d92ee.r2.cloudflarestorage.com/hub/sample-fsl?X-Amz-Algorithm=fixture';
  const buzz = 'https://fuckingfast.net/qls7pjmpu0ej';
  const requests = [];
  const probes = [];
  const generatorHtml = '<div class="card"><div class="card-body"><h2>'
    + ('Kabali 2016 long release title '.repeat(12) + 'Buzz Server') + '</h2>' + [
      '<a id="pxl-1" class="btn btn-success btn-lg h6" href="' + pixel + '">Download [PixelServer : 2]</a>',
      '<a id="fsl" class="btn btn-success btn-lg h6" href="' + fsl + '">Download [FSL Server]</a>',
      '<a class="btn btn-success btn-lg h6" href="' + buzz + '">Download [Buzz Server]</a>',
      '<a href="https://one.one.one.one/">VPN</a>',
      '<a href="https://play4u.pages.dev/?u=x">Watch Online</a>',
    ].join('') + '</div></div>';
  const extractedMirrors = extractHubCloudServerLinks(generatorHtml, generator)
    .filter(item => !item.pageCandidate)
    .map(item => item.server)
    .sort();
  assert.deepEqual(extractedMirrors, ['Buzz Server', 'FSL Server', 'PixelServer']);
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    intermediateDomains: ['hubcloud.mov'],
    lookupAddresses: publicLookup,
    requestPage: async (url, options = {}) => {
      requests.push({ url, options });
      if (url === source) return htmlPage('<a id="download" href="' + generator + '">Download</a>');
      if (url === generator) return htmlPage(generatorHtml);
      throw new Error('Unexpected HubCloud page: ' + url);
    },
    probeDownload: async url => {
      probes.push(url);
      const speedMbps = url === pixel ? 18 : (url === fsl ? 26 : (url === buzz ? 42 : 0));
      return speedMbps ? {
        ok: true, resolvedUrl: url, host: new URL(url).hostname, redirects: 0, speedMbps,
      } : { ok: false, reason: 'not-a-file-response' };
    },
  });

  const result = await resolver.resolve(source);
  const generatorRequest = requests.find(item => item.url === generator);
  assert.ok(generatorRequest, 'the published gamerxyt generator page is fetched');
  assert.equal(generatorRequest.options.headers.referer, source);
  assert.deepEqual(new Set(probes), new Set([pixel, fsl, buzz]));
  assert.equal(probes.length, 3, 'VPN and watch/ad links are not treated as download mirrors');
  assert.equal(result.resolvedUrl, buzz);
  assert.equal(result.via, 'hubcloud-buzz');
  assert.equal(result.server, 'Buzz Server', 'option labels stay link-specific instead of inheriting the shared card filename');
});


test('DriveNext discovers unfamiliar server labels and follows successive HTML download stages', async () => {
  const source = 'https://dl1.drivenext.cfd/dl/multi-hop-start';
  const stage = 'https://stage.example/continue';
  const slowFile = 'https://slowsrv.example/files/movie.mkv?token=SLOW_SECRET';
  const fastFile = 'https://novasrv.example/dl/movie.mkv?sig=FAST_SECRET';
  const requests = [];
  const probes = [];
  const sourceHtml = '<div class="card"><h3>Instant DL v3</h3><a href="' + stage + '">Continue Download</a></div>'
    + '<a href="https://t.me/example">Telegram group</a>'
    + '<a href="https://ads.example/redirect">Watch Online</a>';
  const stageHtml = '<div class="card"><h3>SlowSrv Mirror</h3><a href="' + slowFile + '">Download file</a></div>'
    + '<div class="card"><h3>NovaSrv Mirror</h3><a href="' + fastFile + '">Download file</a></div>';

  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requests.push(url);
      if (url === source) return htmlPage(sourceHtml);
      if (url === stage) return htmlPage(stageHtml);
      throw new Error('Unexpected page fetch: ' + url);
    },
    probeDownload: async url => {
      probes.push(url);
      if (url === slowFile) return {
        ok: true, resolvedUrl: slowFile, host: 'slowsrv.example',
        contentType: 'video/x-matroska', filename: 'movie.mkv', speedMbps: 3.5,
      };
      if (url === fastFile) return {
        ok: true, resolvedUrl: fastFile, host: 'novasrv.example',
        contentType: 'video/x-matroska', filename: 'movie.mkv', speedMbps: 21.4,
      };
      return { ok: false, reason: 'html-intermediate' };
    },
  });

  const result = await resolver.resolve(source);
  assert.equal(result.verified, true);
  assert.equal(result.host, 'novasrv.example');
  assert.equal(result.speedMbps, 21.4);
  assert.ok(result.optionLabel.includes('NovaSrv'));
  assert.equal(result.pagesVisited, 2);
  assert.equal(result.candidatesChecked, 3);
  assert.deepEqual(requests, [source, stage]);
  assert.ok(probes.includes(slowFile));
  assert.ok(probes.includes(fastFile));
  assert.equal(JSON.stringify(result.resolutionTrace).includes('FAST_SECRET'), false);
  assert.equal(JSON.stringify(result.resolutionTrace).includes('SLOW_SECRET'), false);
});

test('DriveNext multi-hop scraper detects page cycles and stops cleanly', async () => {
  const source = 'https://dl1.drivenext.cfd/dl/cycle-source';
  const next = 'https://stage.example/cycle-next';
  const requests = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requests.push(url);
      if (url === source) return htmlPage('<a href="' + next + '">Continue Download</a>');
      if (url === next) return htmlPage('<a href="' + source + '">Download again</a>');
      throw new Error('Unexpected cycle page: ' + url);
    },
    probeDownload: async () => ({ ok: false, reason: 'html-intermediate' }),
  });

  await assert.rejects(resolver.resolve(source), error => {
    assert.equal(error.code, 'NO_WORKING_DOWNLOAD_LINK');
    assert.equal(error.pagesVisited, 2);
    assert.equal(error.candidatesChecked, 2);
    return true;
  });
  assert.deepEqual(requests, [source, next]);
});

test('ItsFriday follows its published redirect into DriveNext and reports a real AdsGate handoff', async () => {
  const source = 'https://itsfriday.apexes.workers.dev/dl/chain-test';
  const drivenext = 'https://dl1.drivenext.cfd/dl/chain-test';
  const requests = [];
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requests.push(url);
      if (url === source) return { statusCode: 302, headers: { location: drivenext }, body: '' };
      if (url === drivenext) {
        return htmlPage('<button onclick="AdsGate.gateClick(this)">Generate Link</button><span>Instant DL v3</span>');
      }
      throw new Error('Unexpected page fetch: ' + url);
    },
    probeDownload: async () => ({ ok: false, reason: 'html-not-a-file' }),
  });

  await assert.rejects(resolver.resolve(source), error => {
    assert.equal(error.code, 'PROVIDER_INTERACTION_REQUIRED');
    assert.match(error.message, /ItsFriday redirects to a DriveNext page/);
    assert.equal(error.pagesVisited, 2);
    return true;
  });
  assert.deepEqual(requests, [source, drivenext]);
});

test('ItsFriday redirect captures DriveNext ad inventory without visiting advertiser URLs', async () => {
  const source = 'https://itsfriday.apexes.workers.dev/dl/ad-inventory';
  const drivenext = 'https://dl1.drivenext.cfd/dl/ad-inventory';
  const adsAsset = 'https://dl1.drivenext.cfd/resource/ads.js';
  const requests = [];
  const adsScript = [
    "const popunderUrl = 'https://popunder-ad.example/campaign/open';",
    "const bannerUrl = 'https://banner-ad.example/creative/load';",
    'function loadDeferredPopunders() {}',
    'function injectOne() {}',
    "const bait = 'adsbox adblock';",
    'const gateClick = window.AdsGate;',
  ].join('\n');
  const html = [
    '<div id="adblockNotice" class="alert error">Ad blocker detected. Ads keep this free service running.</div>',
    '<script src="/resource/ads.js?v=1"></script>',
    '<iframe src="https://ad-frame.example/slot/1" title="sponsored"></iframe>',
    '<button id="genBtn" onclick="AdsGate.gateClick(\'generate-link\', generateLink)">Generate Link</button>',
  ].join('');

  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requests.push(url);
      if (url === source) return { statusCode: 302, headers: { location: drivenext }, body: '' };
      if (url === drivenext) return htmlPage(html);
      if (url === adsAsset) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8' },
          body: adsScript,
        };
      }
      throw new Error('Unexpected external asset navigation: ' + url);
    },
    probeDownload: async () => ({ ok: false, reason: 'not-a-direct-file' }),
  });

  await assert.rejects(resolver.resolve(source), error => {
    assert.equal(error.code, 'PROVIDER_INTERACTION_REQUIRED');
    assert.match(error.message, /ItsFriday redirects to a DriveNext page/);
    assert.equal(error.adInventory.length, 1);
    const inventory = error.adInventory[0];
    assert.equal(inventory.adblockNotice, true);
    assert.equal(inventory.adScriptFound, true);
    assert.equal(inventory.adIframeCount, 1);
    assert.deepEqual(inventory.adScriptSummary.mechanisms, [
      'popunder', 'banner', 'adblock-detection', 'provider-gate-handler',
    ]);
    assert.deepEqual(inventory.adScriptSummary.externalAdHosts.sort(), [
      'banner-ad.example', 'popunder-ad.example',
    ]);
    assert.ok(error.resolutionTrace.some(item => item.type === 'provider-ad-inventory'));
    return true;
  });

  assert.deepEqual(requests, [source, drivenext, adsAsset]);
  assert.equal(requests.some(url => /popunder-ad|banner-ad|ad-frame/.test(url)), false);
});

test('ItsFriday to DriveNext to intermediate pages resolves a new server to its verified final file', async () => {
  const source = 'https://itsfriday.apexes.workers.dev/dl/full-chain';
  const drivenext = 'https://dl1.drivenext.cfd/dl/full-chain';
  const intermediate = 'https://go.example/step-two';
  const finalFile = 'https://newmirror.example/downloads/movie.mkv?token=DO_NOT_LOG';
  const requests = [];
  const probes = [];

  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async (url, options = {}) => {
      requests.push({ url, referer: options.headers && options.headers.referer || '' });
      if (url === source) return { statusCode: 302, headers: { location: drivenext }, body: '' };
      if (url === drivenext) {
        return htmlPage('<div><h2>Instant DL v3</h2><a href="' + intermediate + '">Continue Download</a></div>');
      }
      if (url === intermediate) {
        return htmlPage('<div class="server-card"><h3>NewMirror</h3><a href="' + finalFile + '">Download file</a></div>');
      }
      throw new Error('Unexpected page fetch: ' + url);
    },
    probeDownload: async url => {
      probes.push(url);
      if (url === finalFile) return {
        ok: true,
        resolvedUrl: finalFile,
        host: 'newmirror.example',
        contentType: 'video/x-matroska',
        filename: 'movie.mkv',
        contentLength: 123456789,
        speedMbps: 18.6,
      };
      return { ok: false, reason: 'html-intermediate' };
    },
  });

  const result = await resolver.resolve(source);
  assert.equal(result.verified, true);
  assert.equal(result.host, 'newmirror.example');
  assert.equal(result.speedMbps, 18.6);
  assert.equal(result.pagesVisited, 3);
  assert.equal(result.candidatesChecked, 2);
  assert.deepEqual(result.providerChain, ['itsfriday', 'drivenext']);
  assert.deepEqual(requests.map(item => item.url), [source, drivenext, intermediate]);
  assert.equal(requests[1].referer, source);
  assert.equal(requests[2].referer, drivenext);
  assert.ok(probes.includes(finalFile));
  assert.equal(JSON.stringify(result.resolutionTrace).includes('DO_NOT_LOG'), false);
});


test('DriveNext records same-origin ad asset and public ad inventory without visiting advertiser URLs', async () => {
  const source = 'https://dl1.drivenext.cfd/dl/ad-inventory';
  const adsAsset = 'https://dl1.drivenext.cfd/resource/ads.js';
  const requests = [];
  const adsScript = [
    "const popunderUrl = 'https://popunder-ad.example/campaign/open';",
    "const bannerUrl = 'https://banner-ad.example/creative/load';",
    'function loadDeferredPopunders() {}',
    'function injectOne() {}',
    "const bait = 'adsbox adblock';",
    'const gateClick = window.AdsGate;',
  ].join('\n');
  const html = [
    '<div id="adblockNotice" class="alert error">Ad blocker detected. Ads keep this free service running.</div>',
    '<script src="/resource/ads.js?v=1"></script>',
    '<script src="https://www.googletagmanager.com/gtag/js?id=G-EXAMPLE"></script>',
    '<iframe src="https://ad-frame.example/slot/1" title="sponsored"></iframe>',
    '<button id="genBtn" onclick="AdsGate.gateClick(event, this)">Generate Link</button>',
  ].join('');

  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requests.push(url);
      if (url === source) return htmlPage(html);
      if (url === adsAsset) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8' },
          body: adsScript,
        };
      }
      throw new Error('Unexpected external asset navigation: ' + url);
    },
    probeDownload: async () => ({ ok: false, reason: 'not-a-direct-file' }),
  });

  await assert.rejects(resolver.resolve(source), error => {
    assert.equal(error.code, 'PROVIDER_INTERACTION_REQUIRED');
    assert.equal(error.adInventory.length, 1);
    const inventory = error.adInventory[0];
    assert.equal(inventory.adblockNotice, true);
    assert.equal(inventory.adScriptFound, true);
    assert.equal(inventory.adIframeCount, 1);
    assert.equal(inventory.adScriptSummary.asset, '/resource/ads.js');
    assert.deepEqual(inventory.adScriptSummary.mechanisms, [
      'popunder', 'banner', 'adblock-detection', 'provider-gate-handler',
    ]);
    assert.deepEqual(inventory.adScriptSummary.externalAdHosts.sort(), [
      'banner-ad.example', 'popunder-ad.example',
    ]);
    assert.ok(error.resolutionTrace.some(item => item.type === 'provider-ad-inventory'));
    return true;
  });

  assert.deepEqual(requests, [source, adsAsset]);
  assert.equal(requests.some(url => /popunder-ad|banner-ad/.test(url)), false);
});


test('HubCloud mirror probes to the same R2 host are serialized across concurrent resolver requests', async () => {
  const source = 'https://hubcloud.mov/drive/serial-test';
  const generator = 'https://gamerxyt.com/hubcloud.php?host=hubcloud&id=serial-test';
  const r2 = 'https://one-bucket.r2.cloudflarestorage.com/movie/object?signature=fixture';
  let inFlight = 0;
  let maxInFlight = 0;
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    intermediateDomains: ['hubcloud.mov'],
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === source) return htmlPage('<a id="download" href="' + generator + '">Download</a>');
      if (url === generator) return htmlPage('<a class="btn btn-success btn-lg h6" href="' + r2 + '">Download [FSL Server]</a>');
      throw new Error('Unexpected HubCloud page');
    },
    probeDownload: async url => {
      assert.equal(new URL(url).hostname, 'one-bucket.r2.cloudflarestorage.com');
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 25));
      inFlight -= 1;
      return { ok: true, resolvedUrl: 'https://cdn.example/kabali.mkv', host: 'cdn.example',
        filename: 'kabali.mkv', contentLength: 123456, contentType: 'video/x-matroska', speedMbps: 2.1 };
    },
  });
  const results = await Promise.all([resolver.resolve(source), resolver.resolve(source)]);
  assert.equal(maxInFlight, 1);
  assert.equal(results.every(result => result.verified && result.via === 'hubcloud-fsl'), true);
});

test('HubCloud retries one 429 mirror response after its short Retry-After cooldown', async () => {
  const source = 'https://hubcloud.mov/drive/retry-test';
  const generator = 'https://gamerxyt.com/hubcloud.php?host=hubcloud&id=retry-test';
  const r2 = 'https://one-bucket.r2.cloudflarestorage.com/movie/retry?signature=fixture';
  let probes = 0;
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    intermediateDomains: ['hubcloud.mov'],
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === source) return htmlPage('<a id="download" href="' + generator + '">Download</a>');
      if (url === generator) return htmlPage('<a class="btn btn-success btn-lg h6" href="' + r2 + '">Download [FSL Server]</a>');
      throw new Error('Unexpected HubCloud page');
    },
    probeDownload: async url => {
      probes += 1;
      assert.equal(new URL(url).hostname, 'one-bucket.r2.cloudflarestorage.com');
      if (probes === 1) return { ok: false, statusCode: 429, retryAfterMs: 5, reason: 'http-status' };
      return { ok: true, resolvedUrl: 'https://cdn.example/retried-kabali.mkv', host: 'cdn.example',
        filename: 'retried-kabali.mkv', contentLength: 123456, contentType: 'video/x-matroska', speedMbps: 3.4 };
    },
  });
  const result = await resolver.resolve(source);
  assert.equal(probes, 2);
  assert.equal(result.verified, true);
  assert.equal(result.via, 'hubcloud-fsl');
});

test('download verifier sniffs Matroska media when a provider mislabels it as ZIP', () => {
  const ebml = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x86, 0x81]);
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00]);
  const rar = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);
  const sevenZip = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
  assert.equal(sniffContentTypeFromSample(ebml, 'movie.mkv'), 'video/x-matroska');
  assert.equal(sniffContentTypeFromSample(zip, 'movie.mkv'), 'application/zip');
  assert.equal(sniffContentTypeFromSample(rar, 'movie.mkv'), 'application/vnd.rar');
  assert.equal(sniffContentTypeFromSample(sevenZip, 'movie.mkv'), 'application/x-7z-compressed');
  assert.equal(responseLooksLikeDownload(206, { 'content-type': 'application/x-zip',
    'content-disposition': 'attachment; filename="movie.mkv"', 'content-range': 'bytes 0-7/1000' }, ebml), true);
  assert.equal(responseLooksLikeDownload(206, { 'content-type': 'application/x-zip',
    'content-disposition': 'attachment; filename="movie.mkv"', 'content-range': 'bytes 0-7/1000' }, zip), false);
});

test('manual generated-link verification only returns a URL after a positive file probe', async () => {
  const calls = [];
  const result = await verifyGeneratedDownloadUrl('https://published.example/generated?id=42', {
    lookupAddresses: publicLookup,
    probeDownload: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, resolvedUrl: 'https://cdn.example/final.mkv', host: 'cdn.example',
        redirects: 1, filename: 'final.mkv', contentLength: 4096, contentType: 'video/x-matroska', speedMbps: 12 };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://published.example/generated?id=42');
  assert.equal(result.verified, true);
  assert.equal(result.via, 'manual-generated-link');
  assert.equal(result.resolvedUrl, 'https://cdn.example/final.mkv');
  await assert.rejects(
    verifyGeneratedDownloadUrl('https://published.example/not-a-file', {
      probeDownload: async () => ({ ok: false, reason: 'not-a-file-response', statusCode: 200 }),
    }),
    error => error.code === 'NO_WORKING_DOWNLOAD_LINK'
  );
});

test('GDFlix button pointing to HubCloud resolves nested mirrors and preserves page metadata', async () => {
  const pageUrl = 'https://new12.gdflix.io/file/nested-hubcloud';
  const hubDrive = 'https://hubcloud.mov/drive/sample-nested';
  const hubGen = 'https://gamerxyt.com/hubcloud.php?host=hubcloud&id=nested';
  const r2 = 'https://bucket.r2.cloudflarestorage.com/Sample.Movie.2026.1080p.WEB-DL.mkv';
  const fsl = 'https://fsl.example/Sample.Movie.2026.1080p.WEB-DL.mkv';

  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    intermediateDomains: ['hubcloud.mov'],
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === pageUrl) {
        return htmlPage(
          '<div class="file-name">Sample.Movie.2026.1080p.WEB-DL.mkv</div>' +
          '<p>Size: 2.45 GB</p>' +
          '<div class="card"><h3>Cloud Download R2</h3><a href="' + hubDrive + '">Download</a></div>'
        );
      }
      if (url === hubDrive) return htmlPage('<a id="download" href="' + hubGen + '">Download</a>');
      if (url === hubGen) {
        return htmlPage([
          '<div class="card"><div class="card-body"><h2>Cloudflare Storage</h2><a href="' + r2 + '">Download File</a></div></div>',
          '<div class="card"><div class="card-body"><h2>FSL V2</h2><a href="' + fsl + '">Download File</a></div></div>',
        ].join(''));
      }
      throw new Error('Unexpected page request: ' + url);
    },
    probeDownload: async url => {
      if (url === r2 || url === fsl) {
        return {
          ok: true,
          resolvedUrl: url,
          host: new URL(url).hostname,
          redirects: 0,
          statusCode: 206,
          rangeSupported: true,
          filename: 'Sample.Movie.2026.1080p.WEB-DL.mkv',
          contentLength: 2_630_667_468,
          contentType: 'video/x-matroska',
          speedMbps: url === r2 ? 95.5 : 42.1,
        };
      }
      return { ok: false, reason: 'not-a-file-response' };
    },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.verified, true);
  assert.equal(result.resolvedUrl, r2);
  assert.equal(result.filename, 'Sample.Movie.2026.1080p.WEB-DL.mkv');
  assert.equal(result.pageSize, '2.45GB');
  assert.ok(Array.isArray(result.mirrors) && result.mirrors.length === 1);
  assert.equal(result.mirrors[0].resolvedUrl, fsl);
});

test('GDFlix propagates PROVIDER_INTERACTION_REQUIRED when nested DriveNext hits AdsGate', async () => {
  const pageUrl = 'https://gdflix.dev/file/nested-drivenext-gate';
  const driveNextUrl = 'https://dl1.drivenext.cfd/dl/gated-item';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.dev',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === pageUrl) return htmlPage('<a href="' + driveNextUrl + '">Direct DL</a>');
      if (url === driveNextUrl) return htmlPage('<button onclick="AdsGate.gateClick(this)">Generate Link</button>');
      throw new Error('Unexpected request: ' + url);
    },
    probeDownload: async () => ({ ok: false, reason: 'not-a-file-response' }),
  });

  await assert.rejects(
    resolver.resolve(pageUrl),
    error => error && error.code === 'PROVIDER_INTERACTION_REQUIRED'
  );
});

test('GDFlix /zfile/ index pages expand and HubCloud single-atob links decode safely', async () => {
  const pageUrl = 'https://gdflix.dev/file/zfile-index';
  const zfileUrl = 'https://gdflix.dev/zfile/zfile-index';
  const finalFile = 'https://cdn.example/files/Episode.01.720p.mkv';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.dev',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === pageUrl) return htmlPage('<a href="' + zfileUrl + '">GD Index Links</a>');
      if (url === zfileUrl) return htmlPage('<a href="' + finalFile + '">Server 1</a>');
      throw new Error('Unexpected request: ' + url);
    },
    probeDownload: async url => url === finalFile
      ? { ok: true, resolvedUrl: url, host: 'cdn.example', redirects: 0, speedMbps: 30 }
      : { ok: false, reason: 'not-a-file-response' },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.option, 'index');
  assert.equal(result.resolvedUrl, finalFile);
  assert.equal(result.filename, 'Episode.01.720p.mkv');

  const singleTarget = 'https://hubcloud.ist/vcloud/single123';
  const singleEncoded = Buffer.from(singleTarget, 'utf8').toString('base64');
  assert.equal(
    extractHubCloudDownloadPageLink('<script>const next = atob("' + singleEncoded + '");</script>', 'https://hubcloud.ist/drive/single123'),
    singleTarget
  );
  assert.equal(extractFilenameFromUrl('https://cdn.example/path/Movie%202026.mkv?sig=1'), 'Movie 2026.mkv');
  assert.deepEqual(
    extractPageMediaMeta('<div id="file-name">Test.Film.mkv</div><span>Size: 1.8 GB</span>'),
    { title: 'Test.Film.mkv', pageSize: '1.8GB' }
  );
  assert.deepEqual(
    extractPageMediaMeta('<h3>File Information</h3><title>Movie.2026.mkv - GDFlix</title>'),
    { title: 'Movie.2026.mkv', pageSize: '' }
  );
  const cleanOptions = extractDownloadOptions(
    '<a href="https://r2.example/dl" class="btn btn-outline-success">CLOUD DOWNLOAD [R2]</a>',
    'https://gdflix.xyz/file/abc'
  );
  assert.equal(cleanOptions[0].label, 'CLOUD DOWNLOAD [R2]');
  assert.equal(cleanOptions[0].optionType, 'cloud');
  assert.equal(classifyResolverSource('gdflix.xyz', createDownloadLinkResolver().baseDomains, []), 'gdflix');
});

test('GDFlix extracts workers.dev links, inline script worker URLs, and extra server labels beyond 7 candidates', async () => {
  const pageUrl = 'https://gdflix.lol/file/many-workers';
  const w1 = 'https://worker-one.sample.workers.dev/dl/film.mkv';
  const w2 = 'https://worker-two.sample.workers.dev/dl/film.mkv';
  const scriptWorker = 'https://cdn-script.sample.workers.dev/dl/film.mkv';
  const fslSrv = 'https://fsl-srv.example/film.mkv';
  const html = [
    `<a href="https://instant.example/1">Instant DL</a>`,
    `<a href="https://fast.example/1">Fast DL</a>`,
    `<a href="https://cloud.example/1">Cloud Download</a>`,
    `<a href="https://direct.example/1">Direct DL</a>`,
    `<a href="${w1}">Worker Link 1</a>`,
    `<a href="${w2}">Server 2</a>`,
    `<a href="${fslSrv}">FSL Server</a>`,
    `<a href="https://hubcdn.example/1">HubCDN</a>`,
    `<a href="https://telegram.me/joinchat/ignored">Telegram</a>`,
    `<script>const hiddenMirror = "${scriptWorker}";</script>`,
  ].join('');

  const extracted = extractDownloadOptions(html, pageUrl);
  assert.ok(extracted.some(item => item.href === w1 && item.optionType === 'worker'));
  assert.ok(extracted.some(item => item.href === w2 && item.optionType === 'worker'));
  assert.ok(extracted.some(item => item.href === scriptWorker && item.optionType === 'worker'));
  assert.ok(extracted.some(item => item.href === fslSrv && item.optionType === 'server'));
  assert.equal(extracted.some(item => /telegram\.me/.test(item.href)), false);

  const probed = [];
  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async () => htmlPage(html),
    probeDownload: async url => {
      probed.push(url);
      if (url === scriptWorker) {
        return { ok: true, resolvedUrl: url, host: 'cdn-script.sample.workers.dev', redirects: 0, speedMbps: 88.4 };
      }
      return { ok: false, reason: 'not-a-file-response' };
    },
  });

  const result = await resolver.resolve(pageUrl);
  assert.ok(probed.length >= 9, 'checks more than the legacy 7-candidate limit');
  assert.equal(result.resolvedUrl, scriptWorker);
  assert.equal(result.option, 'worker');
});

test('GDFlix 302 into rotated HubCloud delegates cleanly and HubCloud force-scrapes intermediate HTML mirror pages', async () => {
  const gdUrl = 'https://gdflix.click/file/redirect-to-hub';
  const hubUrl = 'https://hubcloud.dad/drive/force123';
  const hubGen = 'https://hub.gamerxyt.com/hubcloud.php?host=hubcloud&id=force123';
  const mirrorLanding = 'https://mirror-wrap.sample.workers.dev/view/force123';
  const finalWorker = 'https://pub-force.sample.r2.dev/Forced.Movie.2026.1080p.mkv';

  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === gdUrl) return { statusCode: 302, headers: { location: hubUrl }, body: '' };
      if (url === hubUrl) return htmlPage(`<a id="download" href="${hubGen}">Continue</a>`);
      if (url === hubGen) {
        return htmlPage(`<div class="card"><a href="${mirrorLanding}">Worker Link 1</a></div>`);
      }
      if (url === mirrorLanding) {
        return htmlPage(`<a class="btn btn-success" href="${finalWorker}">Download Direct</a>`);
      }
      throw new Error('Unexpected page: ' + url);
    },
    probeDownload: async url => {
      if (url === mirrorLanding) return { ok: false, statusCode: 200, reason: 'not-a-file-response' };
      if (url === finalWorker) {
        return { ok: true, resolvedUrl: url, host: 'pub-force.sample.r2.dev', redirects: 0, speedMbps: 72.1 };
      }
      return { ok: false, reason: 'not-a-file-response' };
    },
  });

  const result = await resolver.resolve(gdUrl);
  assert.equal(result.verified, true);
  assert.equal(result.resolvedUrl, finalWorker);
  assert.equal(result.filename, 'Forced.Movie.2026.1080p.mkv');
});

test('GDFlix /wfile/ index expands ?type=1 subtabs with clean CF Worker labels and strips GDFlix | / HubCloud wrapper titles', async () => {
  const pageUrl = 'https://new12.gdflix.io/file/wfile-subtab';
  const wfileUrl = 'https://new12.gdflix.io/wfile/wfile-subtab';
  const type1Url = 'https://new12.gdflix.io/wfile/wfile-subtab?type=1';
  const deadWorker = 'https://dead-w.sample.workers.dev/hash/new12.gdflix.io/Movie.mkv';
  const liveWorker = 'https://live-w.sample.workers.dev/hash/new12.gdflix.io/Movie.mkv';

  const gdMeta = extractPageMediaMeta(
    '<html><head><title>GDFlix | Clean.Film.2026.mkv</title></head><body><h3>File Information</h3></body></html>'
  );
  assert.equal(gdMeta.title, 'Clean.Film.2026.mkv');

  const hubMeta = extractPageMediaMeta(
    '<h2><div class="card"><div class="card-header">Clean.Hub.2026.mkv</div><div class="card-body">File Size 12.5 GB</div></div></h2>'
  );
  assert.equal(hubMeta.title, 'Clean.Hub.2026.mkv');
  assert.equal(hubMeta.pageSize, '12.5GB');

  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === pageUrl) return htmlPage(`<a href="${wfileUrl}">GD Index Links</a>`);
      if (url === wfileUrl) {
        return htmlPage([
          `<a class="btn btn-outline-info" href="${type1Url}">Server 1</a>`,
          `<a class="btn btn-success" href="${deadWorker}">Download</a>`,
        ].join(''));
      }
      if (url === type1Url) {
        return htmlPage(`<a class="btn btn-success" href="${liveWorker}">Download</a>`);
      }
      throw new Error('Unexpected URL: ' + url);
    },
    probeDownload: async url => {
      if (url === liveWorker) {
        return { ok: true, resolvedUrl: url, host: 'live-w.sample.workers.dev', redirects: 0, speedMbps: 50.5 };
      }
      return { ok: false, statusCode: 403, reason: 'http-status' };
    },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.resolvedUrl, liveWorker);
  assert.equal(result.optionLabel, 'CF Worker');
});

test('HubCloud reports downloadQuotaExceeded explicitly when direct workers return HTTP 403 quota limit', async () => {
  const hubUrl = 'https://hubcloud.mov/video/quota123';
  const genUrl = 'https://gamerxyt.com/hubcloud.php?host=hubvid&id=quota123';
  const workerUrl = 'https://quota.sample.workers.dev/hash/Film.mkv';

  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === hubUrl) return htmlPage(`<a href="${genUrl}">Generate Direct Download Link</a>`);
      if (url === genUrl) return htmlPage(`<a href="${workerUrl}">Download File [10 GB]</a>`);
      throw new Error('Unexpected URL: ' + url);
    },
    probeDownload: async () => ({ ok: false, statusCode: 403, reason: 'download-quota-exceeded' }),
  });

  await assert.rejects(
    resolver.resolve(hubUrl),
    err => err && err.code === 'NO_WORKING_DOWNLOAD_LINK' && /quota exceeded/i.test(err.message)
  );
});

test('4x4DL resolves /dl/<slug> via ticket API and /packs/<slug> expands episode list', async () => {
  assert.equal(isFourXFourHost('dl.4x4tools.cfd'), true);
  assert.equal(isFourXFourHost('fake-4x4tools.cfd'), false);

  const packLinks = extractFourXFourPackLinks({
    items: [
      { slug: 'ep01slug', title: 'Show.S01E01.1080p.mkv' },
      { slug: 'ep02slug', title: 'Show.S01E02.1080p.mkv' },
    ],
  }, 'https://dl.4x4tools.cfd/packs/pack1');
  assert.deepEqual(packLinks.map(item => item.href), [
    'https://dl.4x4tools.cfd/dl/ep01slug',
    'https://dl.4x4tools.cfd/dl/ep02slug',
  ]);

  const dlUrl = 'https://dl.4x4tools.cfd/dl/vbe6rft';
  const streamUrl = 'https://dl.4x4tools.cfd/api/dl/vbe6rft/stream?ticket=tk-123';
  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async (url, reqOpts = {}) => {
      if (url === 'https://dl.4x4tools.cfd/api/packs/pack1') {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ items: [{ slug: 'vbe6rft', title: 'Show.S01E01.mkv' }] }),
        };
      }
      if (url === 'https://dl.4x4tools.cfd/api/dl/vbe6rft') {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Show.S01E01.mkv', sizeBytes: 104857600, mimeType: 'video/x-matroska' }),
        };
      }
      if (url === 'https://dl.4x4tools.cfd/api/dl/vbe6rft/ticket' && reqOpts.method === 'POST') {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ streamUrl }),
        };
      }
      throw new Error('Unexpected 4x4DL URL: ' + url);
    },
    probeDownload: async url => {
      if (url === streamUrl) {
        return {
          ok: true,
          resolvedUrl: 'https://cdn-edge.4x4tools.cfd/files/Show.S01E01.mkv',
          host: 'cdn-edge.4x4tools.cfd',
          filename: 'Show.S01E01.mkv',
          contentLength: 104857600,
          contentType: 'video/x-matroska',
          speedMbps: 84.2,
        };
      }
      return { ok: false, reason: 'not-a-file-response' };
    },
  });

  const directResult = await resolver.resolve(dlUrl);
  assert.equal(directResult.verified, true);
  assert.equal(directResult.sourceProvider, '4x4dl');
  assert.equal(directResult.filename, 'Show.S01E01.mkv');

  const packResult = await resolver.resolve('https://dl.4x4tools.cfd/packs/pack1');
  assert.equal(packResult.verified, true);
  assert.deepEqual(packResult.packFiles, ['https://dl.4x4tools.cfd/dl/vbe6rft']);
});

test('GDFlix /pack/<id> expands /file/ links and /cloud/ Turnstile reports PROVIDER_INTERACTION_REQUIRED', async () => {
  const packUrl = 'https://gdflix.dev/pack/b9Be8vz2nk';
  const ep1 = 'https://gdflix.dev/file/ep1FileId';
  const cloudPageUrl = 'https://gdflix.dev/cloud/ep1FileId';
  const directWorker = 'https://worker-ep1.sample.workers.dev/ep1.mkv';

  const extracted = extractGdflixPackLinks(
    `<div class="list-group"><a href="/file/ep1FileId">Episode 1</a><a href="/file/ep2FileId">Episode 2</a></div>`,
    packUrl
  );
  assert.deepEqual(extracted.map(item => item.href), [
    'https://gdflix.dev/file/ep1FileId',
    'https://gdflix.dev/file/ep2FileId',
  ]);

  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === packUrl) return htmlPage(`<a href="/file/ep1FileId">Ep 1</a>`);
      if (url === ep1) return htmlPage(`<a href="${directWorker}">Fast Cloud DL</a>`);
      if (url === 'https://gdflix.dev/file/gated123') return htmlPage(`<a href="${cloudPageUrl}">Cloud Download</a>`);
      if (url === cloudPageUrl) {
        return htmlPage(`
          <html><head><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></head>
          <body><div class="cf-turnstile" data-sitekey="0x4AAA"></div><script>const cf_token = "";</script></body></html>
        `);
      }
      throw new Error('Unexpected URL: ' + url);
    },
    probeDownload: async url => url === directWorker
      ? { ok: true, resolvedUrl: url, host: 'worker-ep1.sample.workers.dev', filename: 'ep1.mkv', speedMbps: 42 }
      : { ok: false, reason: 'not-a-file-response' },
  });

  const packRes = await resolver.resolve(packUrl);
  assert.equal(packRes.resolvedUrl, directWorker);
  assert.deepEqual(packRes.packFiles, [ep1]);

  await assert.rejects(
    resolver.resolve('https://gdflix.dev/file/gated123'),
    err => err && err.code === 'PROVIDER_INTERACTION_REQUIRED' && /Turnstile/i.test(err.message)
  );
});

test('HubCloud TBOX extracts JSON-escaped workers and play4u R2 URLs while skipping app-store links', async () => {
  const hubUrl = 'https://hubcloud.mov/drive/tbox1';
  const genUrl = 'https://gamerxyt.com/hubcloud.php?host=hubcloud&id=tbox1';
  const tboxUrl = 'https://hubcloud.mov/drive/zd/tboxtok';
  const r2Url = 'https://pub-r2.example.r2.dev/movie.mkv';
  const tboxWorker = 'https://ddl2.tbox-test.workers.dev/hash/movie.mkv.zip';
  const play4uB64 = Buffer.from(r2Url, 'utf8').toString('base64');
  const probedUrls = [];

  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === hubUrl) return htmlPage(`<a href="${genUrl}">Generate Direct Download Link</a>`);
      if (url === genUrl) {
        return htmlPage([
          `<a href="${tboxUrl}">Download [TBOX Server]</a>`,
          `<a href="https://hubcloud.mov/play4u/index.html?u=${encodeURIComponent(play4uB64)}">Watch Online</a>`,
        ].join(''));
      }
      if (url === tboxUrl) {
        return htmlPage([
          `<a href="https://play.google.com/store/apps/details?id=com.rarlab.rar">Android · RAR</a>`,
          `<a href="https://www.win-rar.com/download.html">Windows · WinRAR</a>`,
          `<script>var S = {"state":"ready","link":"${tboxWorker.replace(/\//g, '\\/')}"};</script>`,
        ].join(''));
      }
      throw new Error('Unexpected page: ' + url);
    },
    probeDownload: async url => {
      probedUrls.push(url);
      if (url === tboxWorker) {
        return { ok: true, resolvedUrl: url, host: 'ddl2.tbox-test.workers.dev', filename: 'movie.mkv.zip', speedMbps: 88 };
      }
      if (url === r2Url) {
        return { ok: true, resolvedUrl: url, host: 'pub-r2.example.r2.dev', filename: 'movie.mkv', speedMbps: 65 };
      }
      return { ok: false, reason: 'not-a-file-response' };
    },
  });

  const result = await resolver.resolve(hubUrl);
  assert.equal(result.verified, true);
  assert.equal(result.resolvedUrl, tboxWorker);
  assert.equal(probedUrls.some(u => /play\.google\.com|win-rar\.com/.test(u)), false);
  assert.ok(probedUrls.includes(r2Url));
});

test('GDFlix /wfile/ rotates to ?type=2 when initial & ?type=1 workers return HTTP 403', async () => {
  const pageUrl = 'https://new12.gdflix.io/file/rotate1';
  const wfileUrl = 'https://new12.gdflix.io/wfile/rotate1';
  const type1Url = 'https://new12.gdflix.io/wfile/rotate1?type=1';
  const type2Url = 'https://new12.gdflix.io/wfile/rotate1?type=2';
  const dead0 = 'https://w0.sample.workers.dev/film.mkv';
  const dead1 = 'https://w1.sample.workers.dev/film.mkv';
  const live2 = 'https://w2.sample.workers.dev/film.mkv';

  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === pageUrl) return htmlPage(`<a href="${wfileUrl}">GD Index Links</a>`);
      if (url === wfileUrl) return htmlPage(`<a href="${type1Url}">Server 1</a><a href="${dead0}">Download</a>`);
      if (url === type1Url) return htmlPage(`<a href="${dead1}">Download</a>`);
      if (url === type2Url) return htmlPage(`<a href="${live2}">Download</a>`);
      throw new Error('Unexpected URL: ' + url);
    },
    probeDownload: async url => url === live2
      ? { ok: true, resolvedUrl: url, host: 'w2.sample.workers.dev', filename: 'film.mkv', speedMbps: 75 }
      : { ok: false, statusCode: 403, reason: 'http-status' },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.resolvedUrl, live2);
});

test('TMBCloud /drivepacks/ extracts /download/ episodes and Turnstile files report PROVIDER_INTERACTION_REQUIRED', async () => {
  assert.equal(isTmbCloudHost('tmbcloud.dev'), true);
  assert.equal(isTmbCloudHost('tmbcloud.lol'), true);
  assert.equal(isTmbCloudHost('not-tmbcloud.dev'), false);

  const packHtml = `<a href="https://tmbcloud.lol/download/EP01">Ep 1</a><a href="https://tmbcloud.lol/download/EP02">Ep 2</a>`;
  assert.deepEqual(
    extractTmbCloudPackLinks(packHtml, 'https://tmbcloud.lol/links/pack1').map(x => x.href),
    ['https://tmbcloud.lol/download/EP01', 'https://tmbcloud.lol/download/EP02']
  );

  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === 'https://tmbcloud.dev/drivepacks/P1') return { statusCode: 302, headers: { location: 'https://tmbcloud.lol/links/pack1' }, body: '' };
      if (url === 'https://tmbcloud.lol/links/pack1') return htmlPage(packHtml);
      if (url === 'https://tmbcloud.lol/download/EP01' || url === 'https://tmbcloud.lol/download/EP02') {
        return htmlPage(`<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script><script>let cf_turnstile_response="";</script>`);
      }
      throw new Error('Unexpected URL: ' + url);
    },
    probeDownload: async () => ({ ok: false }),
  });

  await assert.rejects(
    resolver.resolve('https://tmbcloud.dev/drivepacks/P1'),
    err => err && err.code === 'PROVIDER_INTERACTION_REQUIRED' && /TMBCloud/i.test(err.message)
  );
});


test('fastest same-file range mirrors are retained while different files and non-range options are rejected', () => {
  const { sameVerifiedMediaFile, collectCompatibleMirrors, fastestWithCompatibleMirrors } = require('../utils/download-link-resolver');
  const primary = { resolvedUrl: 'https://cdn-a.example/movie-token', verified: true, statusCode: 206, rangeSupported: true, filename: 'Movie.2026.1080p.mkv', contentLength: 4096, contentType: 'application/octet-stream', etag: 'etag-movie', speedMbps: 30 };
  const fastBackup = { resolvedUrl: 'https://cdn-b.example/movie-token', verified: true, statusCode: 206, rangeSupported: true, filename: 'Movie.2026.1080p.mkv', contentLength: 4096, contentType: 'application/octet-stream', etag: 'etag-movie', speedMbps: 75 };
  const secondBackup = { resolvedUrl: 'https://cdn-c.example/movie-token', verified: true, statusCode: 206, rangeSupported: true, filename: 'Movie.2026.1080p.mkv', contentLength: 4096, contentType: 'application/octet-stream', etag: 'etag-movie', speedMbps: 50 };
  const wrongFile = { ...fastBackup, resolvedUrl: 'https://cdn-d.example/other', filename: 'Other.Movie.mkv', etag: 'etag-other', speedMbps: 120 };
  const noRange = { ...fastBackup, resolvedUrl: 'https://cdn-e.example/no-range', statusCode: 200, rangeSupported: false, speedMbps: 100 };
  assert.equal(sameVerifiedMediaFile(primary, fastBackup), true);
  assert.equal(sameVerifiedMediaFile(primary, wrongFile), false);
  assert.equal(sameVerifiedMediaFile(primary, noRange), false);
  assert.deepEqual(collectCompatibleMirrors(primary, [wrongFile, secondBackup, noRange, fastBackup]).map(x => x.resolvedUrl), [fastBackup.resolvedUrl, secondBackup.resolvedUrl]);
  const ranked = fastestWithCompatibleMirrors([primary, secondBackup, fastBackup, wrongFile]);
  assert.equal(ranked.resolvedUrl, fastBackup.resolvedUrl);
  assert.deepEqual(ranked.mirrors.map(x => x.resolvedUrl), [secondBackup.resolvedUrl, primary.resolvedUrl].filter(Boolean));
});


test('DIRECT SERVER [MGT] labels normalize and the playable MGT destination wins over a faster ZIP mirror for streams', async () => {
  assert.equal(classifyDownloadOption('DIRECT SERVER [MGT]'), 'direct-server-mgt');

  const sourceUrl = 'https://gdflix.dev/file/stream-mgt-test';
  const cloudUrl = 'https://gdflix.dev/cloud/123/stream-mgt-test';
  const archiveUrl = 'https://cloud-dl.example.workers.dev/opaque/archive-token';
  const mgtUrl = 'https://west.indexserver.shop/generated/Movie.2026.1080p.mkv';
  const page = [
    '<a href="' + cloudUrl + '">FAST CLOUD / QUICK DL</a>',
    '<a href="' + mgtUrl + '">DIRECT SERVER [MGT]</a>',
  ].join('');
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.dev',
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === sourceUrl) return htmlPage(page);
      if (url === cloudUrl) return htmlPage('<a class="btn" href="' + archiveUrl + '">Cloud Resume Download</a>');
      throw new Error('Unexpected GDFlix page: ' + url);
    },
    probeDownload: async url => {
      if (url === archiveUrl) return {
        ok: true, resolvedUrl: url, host: 'cloud-dl.example.workers.dev',
        statusCode: 206, filename: 'Movie.2026.1080p.mkv.zip',
        contentLength: 5000, contentType: 'application/zip', speedMbps: 90,
      };
      if (url === mgtUrl) return {
        ok: true, resolvedUrl: url, host: 'west.indexserver.shop',
        statusCode: 206, filename: 'Movie.2026.1080p.mkv',
        contentLength: 4000, contentType: 'video/x-matroska', speedMbps: 25,
      };
      return { ok: false, statusCode: 200, reason: 'not-a-file-response' };
    },
  });

  const downloadResult = await resolver.resolve(sourceUrl);
  assert.equal(downloadResult.contentType, 'application/zip', 'normal download flow may still return an archive');
  const streamResult = await resolver.resolve(sourceUrl, { purpose: 'stream' });
  assert.equal(streamResult.option, 'direct-server-mgt');
  assert.equal(streamResult.resolvedUrl, mgtUrl);
  assert.equal(streamResult.contentType, 'video/x-matroska');
  assert.equal(isPlayableMediaResult(streamResult), true);
  assert.equal(isPlayableMediaResult({ filename: 'Movie.mkv.zip', contentType: 'application/zip' }), false);
  assert.equal(isPlayableMediaResult({ filename: 'Movie.mkv', contentType: 'application/zip' }), false, 'archive MIME wins over a misleading MKV filename');
});

test('Transfer.it MGT pages remain a manual-interaction handoff instead of being treated as files', async () => {
  const sourceUrl = 'https://gdflix.dev/file/transfer-it-mgt';
  const transferUrl = 'https://transfer.it/t/sample-transfer';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.dev',
    lookupAddresses: publicLookup,
    requestPage: async url => url === sourceUrl
      ? htmlPage('<a href="' + transferUrl + '">DIRECT SERVER [MGT]</a>')
      : htmlPage('<html>provider source</html>'),
    probeDownload: async url => url === transferUrl
      ? { ok: false, statusCode: 200, reason: 'not-a-file-response' }
      : { ok: false, statusCode: 200, reason: 'not-a-file-response' },
  });

  await assert.rejects(
    () => resolver.resolve(sourceUrl, { purpose: 'stream' }),
    error => error.code === 'PROVIDER_INTERACTION_REQUIRED'
      && /Transfer\.it/.test(error.message)
  );
});

test('HubCloud stream purpose ignores TBOX/worker ZIP mirrors and keeps the verified FSL MKV', async () => {
  const source = 'https://hubcloud.ist/drive/sample-stream';
  const generator = 'https://gamerxyt.com/hubcloud.php';
  const fsl = 'https://r2.example/hub/movie.mkv';
  const workerZip = 'https://edge.workers.dev/download/movie.mkv.zip';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    intermediateDomains: ['hubcloud.ist'],
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === source) return htmlPage('<a href="' + generator + '">Generate Direct Download Link</a>');
      if (url === generator) return htmlPage([
        '<div class="card"><div class="card-body"><h2>FSL Server</h2><a class="btn btn-success btn-lg h6" href="' + fsl + '">Download File</a></div></div>',
        '<div class="card"><div class="card-body"><h2>CF Worker</h2><a class="btn btn-success btn-lg h6" href="' + workerZip + '">Download File</a></div></div>',
      ].join(''));
      throw new Error('Unexpected HubCloud page: ' + url);
    },
    probeDownload: async url => {
      if (url === fsl) return {
        ok: true, resolvedUrl: url, host: 'r2.example', statusCode: 206,
        filename: 'Inkokkadu.2016.2160p.mkv', contentLength: 14_000,
        contentType: 'video/x-matroska', speedMbps: 35,
      };
      if (url === workerZip) return {
        ok: true, resolvedUrl: url, host: 'edge.workers.dev', statusCode: 206,
        filename: 'Inkokkadu.2016.2160p.mkv', contentLength: 8_000,
        contentType: 'application/zip', speedMbps: 120,
      };
      return { ok: false, statusCode: 200, reason: 'not-a-file-response' };
    },
  });

  const result = await resolver.resolve(source, { purpose: 'stream' });
  assert.equal(result.optionLabel, 'FSL Server');
  assert.equal(result.resolvedUrl, fsl);
  assert.equal(result.contentType, 'video/x-matroska');
  assert.deepEqual(result.mirrors, []);
});

test('HubCloud stream purpose reports archive-only pages as no playable media', async () => {
  const source = 'https://hubcloud.ist/drive/archive-only';
  const generator = 'https://gamerxyt.com/hubcloud.php';
  const workerZip = 'https://edge.workers.dev/download/movie.zip';
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.vip',
    intermediateDomains: ['hubcloud.ist'],
    lookupAddresses: publicLookup,
    requestPage: async url => {
      if (url === source) return htmlPage('<a href="' + generator + '">Generate Direct Download Link</a>');
      if (url === generator) return htmlPage('<div class="card"><div class="card-body"><h2>CF Worker</h2><a class="btn btn-success btn-lg h6" href="' + workerZip + '">Download File</a></div></div>');
      throw new Error('Unexpected HubCloud page: ' + url);
    },
    probeDownload: async url => url === workerZip
      ? { ok: true, resolvedUrl: url, host: 'edge.workers.dev', statusCode: 206, filename: 'movie.zip', contentLength: 8000, contentType: 'application/zip', speedMbps: 50 }
      : { ok: false, statusCode: 200, reason: 'not-a-file-response' },
  });

  await assert.rejects(
    () => resolver.resolve(source, { purpose: 'stream' }),
    error => error.code === 'NO_PLAYABLE_MEDIA_LINK'
  );
});


test('stale provider entry domains canonicalize to currently published active hosts before DNS', () => {
  const gdflix = canonicalizeKnownProviderUrl('https://gdflix.dev/file/AbC123?e=token');
  assert.equal(gdflix.href, 'https://new12.gdflix.io/file/AbC123?e=token');

  const hubcloud = canonicalizeKnownProviderUrl('https://hubcloud.foo/drive/abc123?from=share');
  assert.equal(hubcloud.href, 'https://hubcloud.mov/drive/abc123?from=share');

  const stillReachableHubCloud = canonicalizeKnownProviderUrl('https://hubcloud.ist/drive/abc123');
  assert.equal(stillReachableHubCloud.href, 'https://hubcloud.ist/drive/abc123');

  const custom = canonicalizeKnownProviderUrl('https://gdflix.dev/file/AbC123', {
    gdflixActiveDomain: 'new18.gdflix.net',
  });
  assert.equal(custom.href, 'https://new18.gdflix.net/file/AbC123');
});

test('GDFlix redirect-domain links resolve from the official active host without requesting the blocked redirect host', async () => {
  const sourceUrl = 'https://gdflix.dev/file/domain-rotation-test';
  const activeUrl = 'https://new12.gdflix.io/file/domain-rotation-test';
  const fileUrl = 'https://cdn.example/domain-rotation-test.mkv';
  const requested = [];
  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requested.push(url);
      if (url === sourceUrl) return { statusCode: 403, headers: { 'content-type': 'text/html' }, body: 'Forbidden' };
      if (url === activeUrl) return htmlPage('<a class="btn" href="' + fileUrl + '">Instant DL</a>');
      throw new Error('Unexpected page request: ' + url);
    },
    probeDownload: async url => url === fileUrl
      ? { ok: true, statusCode: 206, resolvedUrl: url, host: 'cdn.example', filename: 'domain-rotation-test.mkv', contentLength: 4096, contentType: 'video/x-matroska', speedMbps: 30 }
      : { ok: false, reason: 'not-a-file-response' },
  });

  const result = await resolver.resolve(sourceUrl, { purpose: 'stream' });
  assert.equal(result.verified, true);
  assert.equal(result.option, 'instant');
  assert.equal(result.resolvedUrl, fileUrl);
  assert.deepEqual(requested, [sourceUrl, activeUrl]);
});

test('HubCloud .foo shares canonicalize to hubcloud.mov before the DNS lookup', async () => {
  const sourceUrl = 'https://hubcloud.foo/drive/domain-rotation-test';
  const activeUrl = 'https://hubcloud.mov/drive/domain-rotation-test';
  const fileUrl = 'https://r2.example/domain-rotation-test.mkv';
  const requested = [];
  const resolver = createDownloadLinkResolver({
    lookupAddresses: publicLookup,
    requestPage: async url => {
      requested.push(url);
      if (url === activeUrl) return htmlPage(
        '<div class="card"><div class="card-body"><h2>FSL Server</h2><a class="btn" href="' + fileUrl + '">Download File</a></div></div>'
      );
      throw new Error('Unexpected HubCloud page: ' + url);
    },
    probeDownload: async url => url === fileUrl
      ? { ok: true, statusCode: 206, resolvedUrl: url, host: 'r2.example', filename: 'domain-rotation-test.mkv', contentLength: 8192, contentType: 'video/x-matroska', speedMbps: 25 }
      : { ok: false, reason: 'not-a-file-response' },
  });

  const result = await resolver.resolve(sourceUrl, { purpose: 'stream' });
  assert.equal(result.verified, true);
  assert.equal(result.optionLabel, 'FSL Server');
  assert.equal(result.resolvedUrl, fileUrl);
  assert.deepEqual(requested, [activeUrl]);
});
