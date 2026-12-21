'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  filenameFromContentDisposition,
  extractFilenameCandidate,
  extractFilenameCandidatesFromHtml,
  buildReleaseMetadata,
  scrapeCloudLinkMetadata,
} = require('../utils/cloud-link-metadata');
const { parseMessageBlock } = require('../utils/parser');

const operationMoleFilename =
  'O.M.Operation.Mole.Udhiram.The.Blood.Wood.2026.1080p.NF.WEB-DL.TEL-HIN-TAM-KAN-MAL.DDP5.1.H.264-ALiEN.mkv';

test('content-disposition supports quoted and RFC 5987 encoded filenames', () => {
  assert.equal(
    filenameFromContentDisposition('attachment; filename="Film.2024.1080p.WEB-DL.mkv"'),
    'Film.2024.1080p.WEB-DL.mkv'
  );
  assert.equal(
    filenameFromContentDisposition("attachment; filename*=UTF-8''Operation%20Mole%202026%201080p.mkv"),
    'Operation Mole 2026 1080p.mkv'
  );
});

test('provider HTML filename extraction reads metadata, download attributes and file headings', () => {
  const html = [
    '<html><head><title>Movie.Page</title>',
    '<meta property="og:title" content="The.Real.Film.2024.1080p.NF.WEB-DL.mkv">',
    '</head><body><h1>Download file</h1>',
    '<a download="The.Real.Film.2024.1080p.NF.WEB-DL.mkv">Download</a>',
    '</body></html>',
  ].join('');

  const candidates = extractFilenameCandidatesFromHtml(html);
  assert.ok(candidates.includes('The.Real.Film.2024.1080p.NF.WEB-DL.mkv'));
  assert.equal(extractFilenameCandidate('/files/Film.2024.1080p.mkv?token=abc'), 'Film.2024.1080p.mkv');
  assert.equal(extractFilenameCandidate('Just a provider landing page'), '');
});

test('release filename metadata derives clean title, year, quality, size, codec and languages', () => {
  const metadata = buildReleaseMetadata(
    operationMoleFilename + ' [12.68 GB]',
    '12.68GB',
    'https://gdflix.dev/file/example'
  );

  assert.equal(metadata.title, 'Operation Mole Udhiram The Blood Wood');
  assert.equal(metadata.year, 2026);
  assert.equal(metadata.quality, '1080p');
  assert.equal(metadata.size, '12.68GB');
  assert.ok(metadata.languages.includes('Telugu'));
  assert.equal(metadata.filename, 'Operation Mole Udhiram The Blood Wood 2026 1080p NF WEB-DL TEL-HIN-TAM-KAN-MAL DDP5.1 H.264.mkv');
});

test('verified provider sizes below the legacy 40MB stale-size threshold are preserved', () => {
  const metadata = buildReleaseMetadata(
    'The.Small.Release.2024.1080p.WEB-DL.mkv',
    '5MB',
    'https://gdflix.vip/file/example',
    'verified-download-response'
  );
  assert.equal(metadata.size, '5MB');
});

test('cloud page scraper fetches only supported hosts and extracts a real filename', async () => {
  const calls = [];
  const result = await scrapeCloudLinkMetadata('https://gdflix.dev/file/example', {
    requestPage: async (url, method) => {
      calls.push({ url, method });
      if (method === 'HEAD') {
        return { status: 405, headers: { 'content-type': 'text/html' }, data: '' };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        data: '<html><head><title>' + operationMoleFilename + '</title></head><body>File Size: 12.68 GB</body></html>',
      };
    },
    resolveDownloadLink: async () => {
      throw new Error('Resolver should not run when the page exposes a filename');
    },
  });

  assert.equal(result.title, 'Operation Mole Udhiram The Blood Wood');
  assert.equal(result.filename, 'Operation Mole Udhiram The Blood Wood 2026 1080p NF WEB-DL TEL-HIN-TAM-KAN-MAL DDP5.1 H.264.mkv');
  assert.equal(result.quality, '1080p');
  assert.equal(result.size, '12.68GB');
  assert.deepEqual(calls.map(call => call.method), ['HEAD', 'GET']);
});

test('GDFlix resolver fallback can contribute its verified response filename', async () => {
  const result = await scrapeCloudLinkMetadata('https://gdflix.xyz/file/opaque-id', {
    requestPage: async (_url, method) => method === 'HEAD'
      ? { status: 405, headers: {}, data: '' }
      : { status: 200, headers: { 'content-type': 'text/html' }, data: '<html><body>Cloud download options</body></html>' },
    resolveDownloadLink: async () => ({
      resolvedUrl: 'https://cdn.example/opaque-file',
      filename: 'The.Real.Film.2024.1080p.WEB-DL.mkv',
      contentLength: 5 * 1024 * 1024,
    }),
  });

  assert.equal(result.title, 'The Real Film');
  assert.equal(result.year, 2024);
  assert.equal(result.filename, 'The Real Film 2024 1080p WEB-DL.mkv');
  assert.equal(result.size, '5MB');
  assert.equal(result.source, 'verified-download-response');
});

test('cloud scraper rejects unsupported destinations and refuses to guess missing filenames', async () => {
  await assert.rejects(
    () => scrapeCloudLinkMetadata('https://example.com/file/movie.mkv', {
      requestPage: async () => { throw new Error('must not fetch an unapproved host'); },
    }),
    error => error.code === 'UNSUPPORTED_CLOUD_LINK'
  );

  await assert.rejects(
    () => scrapeCloudLinkMetadata('https://hubcloud.one/file/opaque-id', {
      requestPage: async (_url, method) => ({
        status: method === 'HEAD' ? 405 : 200,
        headers: { 'content-type': 'text/html' },
        data: '<html><head><title>Welcome to Cloud Server</title></head><body>Choose your download option</body></html>',
      }),
    }),
    error => error.code === 'FILENAME_NOT_FOUND'
  );
});

test('scraped cloud filename is compatible with the existing bulk importer parser', async () => {
  const scraped = await scrapeCloudLinkMetadata('https://gdflix.dev/file/example', {
    requestPage: async (_url, method) => ({
      status: method === 'HEAD' ? 405 : 200,
      headers: { 'content-type': 'text/html' },
      data: '<html><head><title>' + operationMoleFilename + '</title></head><body>File Size: 12.68 GB</body></html>',
    }),
    resolveDownloadLink: async () => null,
  });

  const importText = scraped.filename + (scraped.size ? ' [' + scraped.size + ']' : '') + '\n' + scraped.url;
  const parsed = parseMessageBlock(importText, 902, '2026-12-18');
  assert.ok(parsed);
  assert.equal(parsed.title, 'Operation Mole Udhiram The Blood Wood');
  assert.equal(parsed.downloads.length, 1);
  assert.equal(parsed.downloads[0].quality, '1080p');
  assert.equal(parsed.downloads[0].size, '12.68GB');
  assert.equal(parsed.downloads[0].links[0].url, 'https://gdflix.dev/file/example');
});

test('Add Content expands a season pack into individual episode links and uses season artwork', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'public', 'admin', 'add-movie.html'), 'utf8');
  const route = fs.readFileSync(path.join(root, 'routes', 'import.js'), 'utf8');
  const moviesRoute = fs.readFileSync(path.join(root, 'routes', 'movies.js'), 'utf8');
  const manager = fs.readFileSync(path.join(root, 'public', 'admin', 'manager.html'), 'utf8');
  const flowStart = html.indexOf('async function scrapeAddContentCloudLink()');
  const flowEnd = html.indexOf('function cancelAddContentCloudPreview()', flowStart);
  const flow = html.slice(flowStart, flowEnd);
  const cloudRoute = route.slice(route.indexOf("router.post('/cloud-preview'"), route.indexOf("router.post('/fetch-meta'"));
  const bulkRoute = route.slice(route.indexOf("router.post('/bulk'"), route.indexOf("router.post('/preview'"));

  assert.ok(flowStart >= 0, 'Add Content cloud scraper is present');
  assert.ok(flowEnd > flowStart, 'Add Content cloud scraper has a bounded implementation');
  assert.match(html, /id="addContentCloudUrl"/);
  assert.match(html, /id="addContentCloudPreview"/);
  assert.match(html, /id="addContentCloudFilename"/);
  assert.match(html, /id="addContentCloudPoster"/);
  assert.match(html, /id="addContentCloudConfirmBtn"/);
  assert.match(html, /id="addContentCloudSuccess"/);
  assert.ok(flow.includes('/api/import/cloud-preview'));
  assert.ok(flow.includes('/api/import/fetch-meta'));
  assert.ok(flow.includes('Array.isArray(scraped?.entries)'));
  assert.ok(flow.includes('for (const entry of episodeEntries)'));
  assert.ok(flow.includes("packTitle: isPack ? scraped.title : ''"));
  assert.ok(flow.includes('meta?.seasonPoster'));
  assert.ok(html.includes('payload.refreshMetadata = true'));
  assert.ok(html.includes('payload.seasonPoster = cloudDraftAtSubmit.meta.seasonPoster ||'));
  assert.ok(flow.includes('isPack ?'));
  assert.ok(flow.includes('episodes'));
  assert.ok(html.includes('requestSubmit()'));
  assert.match(cloudRoute, /isGdflixPackUrl\(rawUrl\)/);
  assert.match(cloudRoute, /expandGdflixPackLink\(/);
  assert.match(cloudRoute, /episodeCount:\s*entries\.length/);
  assert.match(bulkRoute, /expandGdflixPackLink\(/);
  assert.match(bulkRoute, /_gdflixPackEntry/);
  assert.match(bulkRoute, /packStats/);
  assert.ok(bulkRoute.includes('const packContext = parsedBlock || {}'));
  assert.ok(bulkRoute.includes('packContext.contentType'));
  assert.match(route, /const explicitSeries = Boolean\(isSeries \|\| season != null\)/);
  assert.ok(route.includes('rawTitle: packTitle || rawTitle || title'));
  assert.ok(route.includes('packTitle: packTitle || null'));
  assert.match(route, /seasonPoster:\s*\(meta\.seasonPoster \|\| ''\)/);
  assert.ok(moviesRoute.includes('isSafeMetadataRefresh(doc, metaPatch)'));
  assert.ok(moviesRoute.includes('doc.tmdbId = String(metaPatch.tmdbId)'));
  assert.ok(moviesRoute.includes("['s' + seasonNumber]: seasonPoster"));
  assert.ok(manager.includes("sort: 'updatedAt'"));
  assert.ok(manager.includes('recently added or updated first'));
  assert.match(html, /@keyframes aciReveal/);
  assert.match(html, /@keyframes aciSuccess/);
  assert.match(html, /prefers-reduced-motion:\s*reduce/);
});

test('Add Content inline script parses after cloud preview integration', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'public', 'admin', 'add-movie.html'), 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]);
  const adminScript = scripts.find(source => source.includes('scrapeAddContentCloudLink'));

  assert.ok(adminScript, 'main Add Content script is present');
  assert.doesNotThrow(() => new vm.Script(adminScript));
});

test('Smart Add exposes a one-click cloud scrape and delegates final metadata import to bulk', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'public', 'admin', 'add-manual.html'), 'utf8');
  const route = fs.readFileSync(path.join(root, 'routes', 'import.js'), 'utf8');

  assert.match(html, /id="cloudLinkOnlyInput"/);
  assert.match(html, /onclick="scrapeAndImportCloudLink\(\)"/);
  assert.match(html, /\/api\/import\/cloud-preview/);
  assert.match(html, /\/api\/import\/bulk/);
  assert.match(route, /router\.post\('\/cloud-preview'/);
  assert.match(route, /scrapeCloudLinkMetadata\(rawUrl\)/);
  assert.match(route, /Nothing was imported/);
});
