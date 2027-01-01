'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createShortlinkResolver,
  isAdlinkflySourceUrl,
} = require('../utils/shortlink-resolver');

test('AdLinkFly host matching accepts configured roots and subdomains, not lookalikes', () => {
  assert.equal(isAdlinkflySourceUrl('https://gplinks.co/abc'), true);
  assert.equal(isAdlinkflySourceUrl('https://sub.gplinks.co/abc'), true);
  assert.equal(isAdlinkflySourceUrl('https://gplinks.co./abc'), true);
  assert.equal(isAdlinkflySourceUrl('https://gplinks.co/'), false);
  assert.equal(isAdlinkflySourceUrl('https://gplinks.co.evil.example/abc'), false);
  assert.equal(isAdlinkflySourceUrl('https://user:pass@gplinks.co/abc'), false);
  assert.equal(isAdlinkflySourceUrl('https://gplinks.co:8443/abc'), false);
  assert.equal(isAdlinkflySourceUrl('javascript:alert(1)'), false);
});

test('shared dispatcher routes Bypass.City through a mandatory direct-file verifier', async () => {
  let passedOptions;
  const verified = {
    verified: true,
    resolvedUrl: 'https://new12.gdflix.io/file/verified',
    statusCode: 206,
    rangeSupported: true,
  };
  const resolver = createShortlinkResolver({
    isBypassCitySourceUrl: url => url.includes('bypass-city.example'),
    resolveBypassCity: async (_url, options) => {
      passedOptions = options;
      return options.verifyDownload('https://new12.gdflix.io/file/candidate');
    },
  });
  const verifyDownload = async url => {
    assert.equal(url, 'https://new12.gdflix.io/file/candidate');
    return verified;
  };
  const result = await resolver.resolveSupportedShortlink(
    'https://bypass-city.example/short',
    { verifyDownload }
  );
  assert.equal(passedOptions.verifyDownload, verifyDownload);
  assert.equal(result, verified);
});

test('AdLinkFly normal form is delegated to the common adapter and its verifier', async () => {
  let received;
  const verified = {
    verified: true,
    resolvedUrl: 'https://new12.gdflix.io/file/adlinkfly',
  };
  const resolver = createShortlinkResolver({
    requestHtmlPage: async url => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: '<html>normal provider page</html>',
      url,
    }),
    resolveAdlinkflyForm: async (url, page, options) => {
      received = { url, page, options };
      return verified;
    },
  });
  const result = await resolver.resolveSupportedShortlink('https://gplinks.co/abc', {
    verifyDownload: async () => verified,
    signal: new AbortController().signal,
  });
  assert.equal(result, verified);
  assert.equal(received.url, 'https://gplinks.co/abc');
  assert.equal(received.page.statusCode, 200);
  assert.equal(typeof received.options.verifyDownload, 'function');
});

test('Turnstile and other interactive challenges stop before AdLinkFly form handling', async () => {
  let formHandlerCalled = false;
  let providerFallbackCalled = false;
  const resolver = createShortlinkResolver({
    requestHtmlPage: async () => ({
      statusCode: 200,
      headers: {},
      body: '<html><div class="cf-turnstile"></div></html>',
    }),
    resolveAdlinkflyForm: async () => {
      formHandlerCalled = true;
      return null;
    },
    resolveDownloadLink: async () => {
      providerFallbackCalled = true;
      return null;
    },
  });
  await assert.rejects(
    () => resolver.resolveSupportedShortlink('https://gplinks.co/needs-human'),
    error => error.code === 'PROVIDER_INTERACTION_REQUIRED'
  );
  assert.equal(formHandlerCalled, false);
  assert.equal(providerFallbackCalled, false);
});

test('shared dispatcher never returns an unverified direct destination', async () => {
  const resolver = createShortlinkResolver({
    isBypassCitySourceUrl: () => false,
    resolveDownloadLink: async () => ({
      verified: false,
      resolvedUrl: 'https://new12.gdflix.io/file/unverified',
    }),
  });
  await assert.rejects(
    () => resolver.resolveSupportedShortlink('https://provider.example/file/abc'),
    error => error.code === 'NO_WORKING_DOWNLOAD_LINK'
  );
});


test('already-resolved provider file routes are verified directly before page parsing', async () => {
  const { isLikelyDirectProviderFileUrl } = require('../utils/shortlink-resolver');
  assert.equal(isLikelyDirectProviderFileUrl('https://new12.gdflix.io/file/G0bnS91p7D1rUKu'), true);
  assert.equal(isLikelyDirectProviderFileUrl('https://new12.gdflix.io/video/movie.mkv'), true);
  assert.equal(isLikelyDirectProviderFileUrl('https://gplinks.co/abc'), false);
  assert.equal(isLikelyDirectProviderFileUrl('https://untrusted.example/file/G0bnS91p7D1rUKu'), false);

  let pageResolverCalled = false;
  const verified = {
    verified: true,
    resolvedUrl: 'https://new12.gdflix.io/file/G0bnS91p7D1rUKu',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.2026.1080p.WEB-DL.mkv',
    contentLength: 2048,
    contentType: 'application/octet-stream',
  };
  const resolver = createShortlinkResolver({
    resolveDownloadLink: async () => {
      pageResolverCalled = true;
      throw new Error('A final file URL must not be parsed as a landing page.');
    },
  });
  const result = await resolver.resolveSupportedShortlink(verified.resolvedUrl, {
    verifyDownload: async url => {
      assert.equal(url, verified.resolvedUrl);
      return verified;
    },
  });
  assert.equal(result, verified);
  assert.equal(pageResolverCalled, false);
});

test('a provider file-shaped URL falls back to its page adapter when direct-file verification fails', async () => {
  let pageResolverCalled = false;
  const verified = {
    verified: true,
    resolvedUrl: 'https://new12.gdflix.io/file/final',
    statusCode: 206,
  };
  const resolver = createShortlinkResolver({
    resolveDownloadLink: async () => {
      pageResolverCalled = true;
      return verified;
    },
  });
  const result = await resolver.resolveSupportedShortlink('https://new12.gdflix.io/file/landing-page', {
    verifyDownload: async () => {
      const error = new Error('HTML landing page, not a file response');
      error.code = 'NO_WORKING_DOWNLOAD_LINK';
      throw error;
    },
  });
  assert.equal(pageResolverCalled, true);
  assert.equal(result, verified);
});


test('stream purpose is carried through the shared provider dispatcher and rejects archive results', async () => {
  let receivedPurpose = '';
  const video = {
    verified: true,
    resolvedUrl: 'https://cdn.example/Movie.2026.mkv',
    statusCode: 206,
    rangeSupported: true,
    filename: 'Movie.2026.mkv',
    contentLength: 4096,
    contentType: 'video/x-matroska',
  };
  const resolver = createShortlinkResolver({
    resolveDownloadLink: async (_url, options) => {
      receivedPurpose = options.purpose;
      return video;
    },
  });
  const result = await resolver.resolveSupportedShortlink('https://provider.example/landing', { purpose: 'stream' });
  assert.equal(receivedPurpose, 'stream');
  assert.equal(result, video);

  const archiveResolver = createShortlinkResolver({
    resolveDownloadLink: async (_url, options) => ({
      verified: true,
      resolvedUrl: 'https://cdn.example/Movie.2026.mkv.zip',
      statusCode: 206,
      rangeSupported: true,
      filename: 'Movie.2026.mkv.zip',
      contentLength: 4096,
      contentType: 'application/zip',
      purpose: options.purpose,
    }),
  });
  await assert.rejects(
    () => archiveResolver.resolveSupportedShortlink('https://provider.example/archive', { purpose: 'stream' }),
    error => error.code === 'NO_PLAYABLE_MEDIA_LINK'
  );
});


test('BY-FLASH is used only after the native resolver reports an unsupported source host', async () => {
  const verified = {
    verified: true,
    resolvedUrl: 'https://cdn.example/movie.mkv',
    statusCode: 206,
    rangeSupported: true,
    filename: 'movie.mkv',
    contentLength: 1024,
    contentType: 'video/x-matroska',
    via: 'byflash-api',
  };
  let byflashCalls = 0;
  const resolver = createShortlinkResolver({
    resolveDownloadLink: async () => {
      const error = new Error('Unsupported host');
      error.code = 'UNSUPPORTED_SOURCE_HOST';
      throw error;
    },
    resolveByflashLink: async (_url, options) => {
      byflashCalls += 1;
      assert.equal(typeof options.verifyDownload, 'function');
      return verified;
    },
  });
  const result = await resolver.resolveSupportedShortlink('https://publicearn.example/abc');
  assert.equal(result, verified);
  assert.equal(byflashCalls, 1);
});

test('BY-FLASH is not used to retry native provider rate limits or verification gates', async () => {
  for (const code of ['PROVIDER_RATE_LIMITED', 'PROVIDER_INTERACTION_REQUIRED', 'NO_WORKING_DOWNLOAD_LINK']) {
    let byflashCalls = 0;
    const resolver = createShortlinkResolver({
      resolveDownloadLink: async () => {
        const error = new Error('Native provider failure');
        error.code = code;
        throw error;
      },
      resolveByflashLink: async () => {
        byflashCalls += 1;
        return null;
      },
    });
    await assert.rejects(
      () => resolver.resolveSupportedShortlink('https://known.example/abc'),
      { code }
    );
    assert.equal(byflashCalls, 0, code);
  }
});

test('an unconfigured BY-FLASH client preserves the native unsupported-host error', async () => {
  const original = new Error('Unsupported host');
  original.code = 'UNSUPPORTED_SOURCE_HOST';
  const resolver = createShortlinkResolver({
    resolveDownloadLink: async () => { throw original; },
    resolveByflashLink: async () => null,
  });
  await assert.rejects(
    () => resolver.resolveSupportedShortlink('https://unknown.example/abc'),
    error => error === original
  );
});
