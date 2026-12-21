'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDownloadLinkResolver } = require('../utils/download-link-resolver');
const {
  extractGdflixPageScriptUrls,
  extractGdflixScriptCandidates,
  extractGdflixInlineScriptCandidates,
  extractGdflixControlHints,
} = require('../utils/download-adapters/gdflix');

function htmlPage(body, contentType = 'text/html; charset=utf-8') {
  return { statusCode: 200, headers: { 'content-type': contentType }, body };
}

test('GDFlix script discovery accepts same-origin JS assets and excludes ad, analytics and third-party assets', () => {
  const html = [
    '<script src="/assets/gdflix-options.js"></script>',
    '<script src="/js/download-options.min.js?v=3"></script>',
    '<script src="/resource/ads.js"></script>',
    '<script src="/assets/analytics.js"></script>',
    '<script src="https://third-party.example/download.js"></script>',
    '<script src="https://doubleclick.example/ads.js"></script>',
  ].join('');
  assert.deepEqual(
    extractGdflixPageScriptUrls(html, 'https://new3.gdflix.io/file/sample'),
    [
      'https://new3.gdflix.io/assets/gdflix-options.js',
      'https://new3.gdflix.io/js/download-options.min.js?v=3',
    ]
  );
});

test('GDFlix first-party scripts classify Cloud R2, FSL V2 R2 and Direct Server MGT independently', () => {
  const script = [
    'const cloudDownloadR2 = "https://cdn.example/cloud/r2/movie";',
    'const fslV2R2 = "https://fsl.example/download/movie";',
    'const directServerMgt = "https://direct.example/dl/movie";',
    'const adUrl = "https://doubleclick.example/ads/click";',
  ].join('\n');
  const found = extractGdflixScriptCandidates(script, 'https://new3.gdflix.io/file/sample');
  assert.deepEqual(found.map(item => [item.optionType, item.href]), [
    ['cloud-r2', 'https://cdn.example/cloud/r2/movie'],
    ['fsl-v2-r2', 'https://fsl.example/download/movie'],
    ['direct-server-mgt', 'https://direct.example/dl/movie'],
  ]);
});

test('GDFlix inline scripts expose published worker URLs without executing JavaScript', () => {
  const html = [
    '<script>const directFileUrl = "https://cdn.example/download/movie.mkv";</script>',
    '<script type="application/ld+json">{"downloadUrl":"https://ignored.example/file/movie"}</script>',
    '<script>window.open("https://movie-worker.example.workers.dev/dl/movie.mkv");</script>',
  ].join('');
  const found = extractGdflixInlineScriptCandidates(html, 'https://new3.gdflix.io/file/sample');
  assert.equal(found.some(item => item.href === 'https://cdn.example/download/movie.mkv'), true);
  assert.equal(found.some(item => item.href === 'https://movie-worker.example.workers.dev/dl/movie.mkv'), true);
  assert.equal(found.some(item => item.href.includes('ignored.example')), false);
});

test('GDFlix control hints identify separate handlers without exposing form values or signed query strings', () => {
  const html = [
    '<form action="/cloud/action?token=secret" method="post">',
    '<input type="hidden" name="action_token" value="do-not-print">',
    '<button onclick="cloudDownloadR2(event)">Cloud Download R2</button>',
    '</form>',
    '<button onclick="startFslV2()">FSL V2 R2</button>',
    '<a href="/direct/server?signature=secret">Direct Server MGT</a>',
  ].join('');
  const hints = extractGdflixControlHints(html, 'https://new3.gdflix.io/file/sample');
  assert.deepEqual(hints.map(item => item.optionType), [
    'cloud-r2', 'fsl-v2-r2', 'direct-server-mgt',
  ]);
  assert.deepEqual(hints[0].handlers, ['cloudDownloadR2']);
  const serialized = JSON.stringify(hints);
  assert.equal(serialized.includes('do-not-print'), false);
  assert.equal(serialized.includes('secret'), false);
});

test('resolver fetches first-party GDFlix scripts and verifies their separately published mirror links', async () => {
  const pageUrl = 'https://new3.gdflix.io/file/synthetic-file';
  const scriptUrl = 'https://new3.gdflix.io/assets/gdflix-options.js';
  const script = [
    'const cloudDownloadR2 = "https://cloud.example/download/movie";',
    'const fslV2R2 = "https://fsl.example/download/movie";',
    'const directServerMgt = "https://direct.example/download/movie";',
  ].join('\n');
  const requests = [];
  const probes = [];
  const speed = {
    'https://cloud.example/download/movie': 32,
    'https://fsl.example/download/movie': 84,
    'https://direct.example/download/movie': 56,
  };
  const resolver = createDownloadLinkResolver({
    baseDomain: 'gdflix.io',
    lookupAddresses: async () => [{ address: '8.8.8.8', family: 4 }],
    requestPage: async (url, options = {}) => {
      requests.push({ url, method: options.method || 'GET' });
      if (url === pageUrl) return htmlPage('<script src="/assets/gdflix-options.js"></script>');
      if (url === scriptUrl) return htmlPage(script, 'application/javascript; charset=utf-8');
      throw new Error('Unexpected page request: ' + url);
    },
    probeDownload: async url => {
      probes.push(url);
      return {
        ok: true,
        resolvedUrl: url,
        host: new URL(url).hostname,
        redirects: 0,
        speedMbps: speed[url],
      };
    },
  });

  const result = await resolver.resolve(pageUrl);
  assert.equal(result.verified, true);
  assert.equal(result.resolvedUrl, 'https://fsl.example/download/movie');
  assert.equal(result.option, 'fsl-v2-r2');
  assert.deepEqual(requests, [
    { url: pageUrl, method: 'GET' },
    { url: scriptUrl, method: 'GET' },
  ]);
  assert.deepEqual([...probes].sort(), Object.keys(speed).sort());
  assert.equal(requests.some(item => item.method === 'POST'), false,
    'published external JS URLs are inspected, not executed or submitted');
});
