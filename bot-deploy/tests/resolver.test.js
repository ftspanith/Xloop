'use strict';

require('./setup-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveUrl, verifyUrl, inspectUrl, getSupportedSites, resolveThroughWebsite, isConfiguredSourceUrl } = require('../resolver');
const { enrichResolvedResult, formatBytes, extractReleaseTags } = require('../resolver/core/utils/link-metadata');
const { persistableMetadata, userFacingFailure } = require('../bot/workers/resolver-worker');
const { extractSubmittedUrls, extractMessageUrls } = require('../bot/commands/user');

test('resolver catalog exposes the integrated provider families', () => {
  const names = getSupportedSites().map(site => site.name);
  assert.ok(names.includes('GDFlix'));
  assert.ok(names.includes('HubCloud / DriveHub'));
  assert.ok(names.includes('DriveNext'));
  assert.ok(names.includes('ItsFriday'));
});

test('unsupported hosts fail closed without scraping arbitrary pages', async () => {
  const result = await resolveUrl('https://example.com/not-a-provider');
  assert.equal(result.status, 'FAILED');
  assert.equal(result.code, 'UNSUPPORTED_SOURCE_HOST');
});

test('resolver metadata never persists a generated destination URL', () => {
  const metadata = persistableMetadata({
    resolvedUrl: 'https://cdn.example/file?token=secret',
    sourceProvider: 'hubcloud',
    option: 'cloud-r2',
    optionLabel: 'Cloudflare R2',
    host: 'cdn.example',
    verified: true,
    contentLength: 1234,
  });
  assert.equal(metadata.provider, 'hubcloud');
  assert.equal(metadata.verified, true);
  assert.equal(Object.hasOwn(metadata, 'resolvedUrl'), false);
  assert.equal(JSON.stringify(metadata).includes('secret'), false);
});

test('interaction-required result explicitly preserves provider verification', () => {
  const message = userFacingFailure({ status: 'INTERACTION_REQUIRED', code: 'PROVIDER_INTERACTION_REQUIRED' });
  assert.match(message, /does not bypass CAPTCHA/i);
  assert.match(message, /\/verify URL/);
});

test('verifyUrl rejects unsupported private or malformed URLs cleanly', async () => {
  const invalid = await verifyUrl('ftp://example.com/file.mkv');
  assert.equal(invalid.status, 'FAILED');
  assert.equal(invalid.code, 'INVALID_URL');
});

test('metadata enrichment formats size and extracts release tags cleanly', () => {
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2 GB');
  assert.deepEqual(
    extractReleaseTags('Cool.Movie.2026.2160p.HEVC.HDR10+.DDP.5.1.Atmos.Telugu.Hindi.mkv'),
    {
      quality: '2160p',
      codec: 'HEVC',
      hdr: 'HDR10+',
      audio: 'DDP 5.1 Atmos',
      languages: ['Telugu', 'Hindi'],
    }
  );
  const enriched = enrichResolvedResult({
    resolvedUrl: 'https://cdn.example/Cool.Movie.2026.1080p.x264.mkv',
    filename: 'Cool.Movie.2026.1080p.x264.mkv',
    contentLength: 1024 * 1024 * 500,
    mirrors: [{ optionLabel: 'Mirror 1', contentLength: 1024 * 1024 * 500, speedMbps: 50 }],
  });
  assert.equal(enriched.sizeLabel, '500 MB');
  assert.equal(enriched.releaseMeta.quality, '1080p');
  assert.equal(enriched.mirrors[0].sizeLabel, '500 MB');
});

test('inspectUrl previews GDFlix metadata and options without probing downloads', async () => {
  const result = await inspectUrl('https://gdflix.dev/file/preview123', {
    requestPage: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: '<div id="file-name">Sample.2026.1080p.WEB-DL.Telugu.mkv</div><span>Size: 2.1 GB</span>' +
        '<a href="https://instant.example/1">Instant DL</a>' +
        '<a href="https://gdflix.dev/wfile/1">GD Index Links</a>',
    }),
  });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.provider, 'gdflix');
  assert.equal(result.title, 'Sample.2026.1080p.WEB-DL.Telugu.mkv');
  assert.equal(result.sizeLabel, '2.1GB');
  assert.deepEqual(result.releaseMeta.languages, ['Telugu']);
  assert.deepEqual(result.options, ['Instant DL', 'GD Index Links']);
});

test('extractSubmittedUrls deduplicates and caps batch submissions at 5 URLs', () => {
  const urls = extractSubmittedUrls(
    'check https://gdflix.dev/file/a, https://gdflix.dev/file/a https://hubcloud.mov/drive/b ' +
    'https://dl1.drivenext.cfd/dl/c https://itsfriday.apexes.workers.dev/dl/d ' +
    'https://gdflix.io/file/e https://gdflix.vip/file/f'
  );
  assert.equal(urls.length, 5);
  assert.equal(urls[0], 'https://gdflix.dev/file/a');
  assert.equal(urls[4], 'https://gdflix.io/file/e');
});

test('inspectUrl follows 302 redirects across rotating GDFlix hosts and detects MULTi language tag', async () => {
  const result = await inspectUrl('https://gdflix.dev/file/redirect123', {
    requestPage: async url => {
      if (url === 'https://gdflix.dev/file/redirect123') {
        return { statusCode: 302, headers: { location: 'https://new12.gdflix.io/file/redirect123' }, body: '' };
      }
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: '<title>Movie.2026.720p.NF.WEB-DL.MULTi.DDP5.1.H.264.mkv</title><span>Size: 4.53 GB</span>' +
          '<a href="https://r2.example/file" class="btn btn-outline-success">CLOUD DOWNLOAD [R2]</a>',
      };
    },
  });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.host, 'new12.gdflix.io');
  assert.equal(result.sizeLabel, '4.53GB');
  assert.ok(result.releaseMeta.languages.includes('MULTi'));
  assert.deepEqual(result.options, ['CLOUD DOWNLOAD [R2]']);
});

test('extractMessageUrls extracts forwarded caption, text_link, and inline button URLs and filters provider hosts', () => {
  const urls = extractMessageUrls({
    caption: 'Join https://t.me/promo_channel\nMovie Link',
    caption_entities: [{ type: 'text_link', url: 'https://gdflix.xyz/file/movie1' }],
    reply_markup: {
      inline_keyboard: [[{ text: 'Fast Mirror', url: 'https://hubcloud.mov/drive/abc123' }]],
    },
  });
  assert.deepEqual(urls, [
    'https://t.me/promo_channel',
    'https://gdflix.xyz/file/movie1',
    'https://hubcloud.mov/drive/abc123',
  ]);
  assert.deepEqual(urls.filter(isConfiguredSourceUrl), [
    'https://gdflix.xyz/file/movie1',
    'https://hubcloud.mov/drive/abc123',
  ]);
});

test('resolveThroughWebsite parses production site API JSON responses cleanly', async () => {
  const result = await resolveThroughWebsite('https://gdflix.dev/file/abc', {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          resolvedUrl: 'https://cdn.example/Film.2026.1080p.HEVC.MULTi.mkv',
          host: 'cdn.example',
          option: 'cloud',
          optionLabel: 'CLOUD DOWNLOAD [R2]',
          verified: true,
          filename: 'Film.2026.1080p.HEVC.MULTi.mkv',
          contentLength: 1024 * 1024 * 1024,
          speedMbps: 55.2,
        };
      },
    }),
  });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.sizeLabel, '1 GB');
  assert.ok(result.releaseMeta.languages.includes('MULTi'));
});

test('bot resolver catalog recognizes rotated GDFlix/HubCloud hosts and extracts worker options on inspectUrl', async () => {
  assert.equal(isConfiguredSourceUrl('https://gdflix.lol/file/abc'), true);
  assert.equal(isConfiguredSourceUrl('https://hubcloud.dad/drive/xyz'), true);

  const inspected = await inspectUrl('https://gdflix.lol/file/worker-inspect', {
    requestPage: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: '<div id="file-name">Worker.Test.2026.1080p.mkv</div>' +
        '<a href="https://edge-1.sample.workers.dev/dl/movie.mkv">Worker Link 1</a>' +
        '<a href="https://fsl.example/movie.mkv">FSL V2</a>',
    }),
  });
  assert.equal(inspected.status, 'SUCCESS');
  assert.deepEqual(inspected.options, ['Worker Link 1', 'FSL V2']);
});

test('bot resolver catalog recognizes 4x4DL and inspectUrl extracts GDFlix & 4x4DL pack episodes', async () => {
  const names = getSupportedSites().map(site => site.name);
  assert.ok(names.includes('4x4DL'));
  assert.equal(isConfiguredSourceUrl('https://dl.4x4tools.cfd/dl/vbe6rft'), true);
  assert.equal(isConfiguredSourceUrl('https://dl.4x4tools.cfd/packs/series1'), true);

  const gdPack = await inspectUrl('https://gdflix.dev/pack/b9Be8vz2nk', {
    requestPage: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: '<title>GDFlix | Season 1 Pack</title>' +
        '<a href="/file/ep01">S01E01</a>' +
        '<a href="/file/ep02">S01E02</a>',
    }),
  });
  assert.equal(gdPack.status, 'SUCCESS');
  assert.equal(gdPack.provider, 'gdflix-pack');
  assert.deepEqual(gdPack.files, [
    'https://gdflix.dev/file/ep01',
    'https://gdflix.dev/file/ep02',
  ]);

  const dl4x4 = await inspectUrl('https://dl.4x4tools.cfd/dl/vbe6rft', {
    requestPage: async url => ({
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Sample.2026.1080p.mkv',
        sizeBytes: 2147483648,
      }),
    }),
  });
  assert.equal(dl4x4.status, 'SUCCESS');
  assert.equal(dl4x4.provider, '4x4dl');
  assert.equal(dl4x4.title, 'Sample.2026.1080p.mkv');
  assert.equal(dl4x4.sizeLabel, '2 GB');

  const pack4x4 = await inspectUrl('https://dl.4x4tools.cfd/packs/pack1', {
    requestPage: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Show S01',
        items: [{ slug: 'ep1', title: 'Show.S01E01.mkv' }],
      }),
    }),
  });
  assert.equal(pack4x4.status, 'SUCCESS');
  assert.equal(pack4x4.provider, '4x4dl-pack');
  assert.deepEqual(pack4x4.files, ['https://dl.4x4tools.cfd/dl/ep1']);

  // Locally supported providers (like 4x4DL, or newly rotated hosts where the
  // remote site API returns HTTP 400 UNSUPPORTED_SOURCE_HOST) must resolve via
  // the synced local resolver instead of trusting the stale 400 error.
  let siteCalls = 0;
  const direct4x4 = await resolveUrl('https://dl.4x4tools.cfd/dl/vbe6rft', {
    fetchImpl: async () => {
      siteCalls += 1;
      throw new Error('4x4DL should resolve natively without hitting remote site API');
    },
    lookupAddresses: async () => [{ address: '8.8.8.8', family: 4 }],
    requestPage: async (url, reqOpts = {}) => {
      if (url === 'https://dl.4x4tools.cfd/api/dl/vbe6rft') {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Sample.2026.1080p.mkv', sizeBytes: 1024 * 1024 }),
        };
      }
      if (url === 'https://dl.4x4tools.cfd/api/dl/vbe6rft/ticket' && reqOpts.method === 'POST') {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ streamUrl: 'https://dl.4x4tools.cfd/api/dl/vbe6rft/stream?ticket=t1' }),
        };
      }
      throw new Error('Unexpected URL: ' + url);
    },
    probeDownload: async () => ({
      ok: true,
      resolvedUrl: 'https://cdn.4x4tools.cfd/Sample.2026.1080p.mkv',
      host: 'cdn.4x4tools.cfd',
      filename: 'Sample.2026.1080p.mkv',
      contentLength: 1024 * 1024,
      speedMbps: 50,
    }),
  });
  assert.equal(siteCalls, 0);
  assert.equal(direct4x4.status, 'SUCCESS');
  assert.equal(direct4x4.sourceProvider, '4x4dl');
  assert.equal(direct4x4.optionLabel, '4x4DL Direct');

  const fallbackPack = await resolveUrl('https://gdflix.dev/pack/localpack1', {
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      async json() {
        return { code: 'UNSUPPORTED_SOURCE_HOST', message: 'Host not supported on remote site' };
      },
    }),
    lookupAddresses: async () => [{ address: '8.8.8.8', family: 4 }],
    requestPage: async url => {
      if (url === 'https://gdflix.dev/pack/localpack1') {
        return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: '<a href="/file/ep1">Ep1</a>' };
      }
      if (url === 'https://gdflix.dev/file/ep1') {
        return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: '<a href="https://w.sample.workers.dev/ep1.mkv">Worker</a>' };
      }
      throw new Error('Unexpected URL: ' + url);
    },
    probeDownload: async () => ({
      ok: true,
      resolvedUrl: 'https://w.sample.workers.dev/ep1.mkv',
      host: 'w.sample.workers.dev',
      filename: 'ep1.mkv',
      contentLength: 1024 * 1024,
      speedMbps: 60,
    }),
  });
  assert.equal(fallbackPack.status, 'SUCCESS');
  assert.equal(fallbackPack.resolvedUrl, 'https://w.sample.workers.dev/ep1.mkv');
});

test('inspectUrl supports DriveNext packs, TMBCloud packs, and strips CSS classes from DriveNext Stage 2 labels', async () => {
  assert.equal(isConfiguredSourceUrl('https://tmbcloud.dev/drivepacks/D9350E'), true);

  const dnPack = await inspectUrl('https://drivenext.store/pack/cb64cb7df10f', {
    requestPage: async url => {
      if (url === 'https://drivenext.store/pack/cb64cb7df10f') {
        return { statusCode: 301, headers: { location: 'https://dl1.drivenext.cfd/pack/cb64cb7df10f' }, body: '' };
      }
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: '<title>Ben 10 Pack</title><a href="/dl/ep1">Download</a><a href="/dl/ep2">Download</a>',
      };
    },
  });
  assert.equal(dnPack.status, 'SUCCESS');
  assert.equal(dnPack.provider, 'drivenext-pack');
  assert.deepEqual(dnPack.files, ['https://dl1.drivenext.cfd/dl/ep1', 'https://dl1.drivenext.cfd/dl/ep2']);

  const dnStage2 = await inspectUrl('https://dl1.drivenext.cfd/dl/' + 'a'.repeat(48), {
    requestPage: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: '<title>Show.S01E01.mkv</title><a href="https://pub-1.r2.dev/Show.S01E01.mkv" class="dl-provider-btn r2 js-dl-provider-btn">DL Fast DL Server Cloud R2</a>',
    }),
  });
  assert.equal(dnStage2.status, 'SUCCESS');
  assert.equal(dnStage2.options[0], 'DL Fast DL Server Cloud R2');

  const tmbPack = await inspectUrl('https://tmbcloud.dev/drivepacks/D9350E', {
    requestPage: async url => {
      if (url === 'https://tmbcloud.dev/drivepacks/D9350E') {
        return { statusCode: 301, headers: { location: 'https://tmbcloud.lol/links/p1' }, body: '' };
      }
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: '<title>Rings Pack</title><a href="https://tmbcloud.lol/download/E1">Ep 1</a><a href="https://tmbcloud.lol/download/E2">Ep 2</a>',
      };
    },
  });
  assert.equal(tmbPack.status, 'SUCCESS');
  assert.equal(tmbPack.provider, 'tmbcloud-pack');
  assert.deepEqual(tmbPack.files, ['https://tmbcloud.lol/download/E1', 'https://tmbcloud.lol/download/E2']);

  const overrideJunk = await resolveUrl('https://hubcloud.mov/drive/junkoverride', {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          status: 'SUCCESS',
          resolvedUrl: 'https://www.gstatic.com/play/store/rar.webp',
          host: 'www.gstatic.com',
          optionLabel: 'Android · RAR',
          verified: true,
          contentLength: 942000,
        };
      },
    }),
    lookupAddresses: async () => [{ address: '8.8.8.8', family: 4 }],
    requestPage: async url => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: '<a href="https://r2-good.example.r2.dev/movie.mkv">FSL Server</a>',
    }),
    probeDownload: async () => ({
      ok: true,
      resolvedUrl: 'https://r2-good.example.r2.dev/movie.mkv',
      host: 'r2-good.example.r2.dev',
      filename: 'movie.mkv',
      contentLength: 2_000_000_000,
      speedMbps: 50,
    }),
  });
  assert.equal(overrideJunk.status, 'SUCCESS');
  assert.equal(overrideJunk.host, 'r2-good.example.r2.dev');
  assert.equal(overrideJunk.optionLabel, 'FSL Server');
});


test('website API 502 falls back to the synced local resolver and returns its verified GDFlix result', async () => {
  const sourceUrl = 'https://gdflix.dev/file/bot-site-fallback';
  const activeUrl = 'https://new12.gdflix.io/file/bot-site-fallback';
  const fileUrl = 'https://cdn.example/Bot.Fallback.720p.mkv';
  const requestedPages = [];
  const result = await resolveUrl(sourceUrl, {
    fetchImpl: async () => ({
      ok: false,
      status: 502,
      async json() {
        return { code: 'UPSTREAM_STATUS', message: 'Provider returned HTTP 403' };
      },
    }),
    lookupAddresses: async () => [{ address: '8.8.8.8', family: 4 }],
    requestPage: async url => {
      requestedPages.push(url);
      if (url === sourceUrl) {
        return { statusCode: 403, headers: { 'content-type': 'text/html' }, body: 'Forbidden' };
      }
      if (url === activeUrl) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'text/html' },
          body: '<a class="btn" href="' + fileUrl + '">Instant DL</a>',
        };
      }
      throw new Error('Unexpected resolver page: ' + url);
    },
    probeDownload: async url => url === fileUrl
      ? {
        ok: true,
        statusCode: 206,
        resolvedUrl: url,
        host: 'cdn.example',
        filename: 'Bot.Fallback.720p.mkv',
        contentLength: 4_194_304,
        contentType: 'video/x-matroska',
        speedMbps: 20,
      }
      : { ok: false, reason: 'not-a-file-response' },
  });

  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.option, 'instant');
  assert.equal(result.resolvedUrl, fileUrl);
  assert.deepEqual(requestedPages, [sourceUrl, activeUrl]);
});
