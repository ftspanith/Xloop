'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createByflashResolver,
  getByflashConfig,
} = require('../utils/byflash-client');

const env = {
  BYFLASH_API_URL: 'https://byflash.example',
  BYFLASH_API_KEY: 'byflash_pro_test-key',
};

function makeHttp(response) {
  const calls = [];
  return {
    calls,
    get: async (url, config) => {
      calls.push({ url, config });
      if (response instanceof Error) throw response;
      return response;
    },
  };
}

function makeResolver(dependencies = {}) {
  return createByflashResolver({
    env,
    httpClient: makeHttp({ status: 500, headers: {}, data: {} }),
    lookupPublicAddresses: async () => [{ address: '8.8.8.8', family: 4 }],
    ...dependencies,
  });
}

test('BY-FLASH stays disabled until both environment variables are present', async () => {
  assert.equal(getByflashConfig({}), null);
  const resolver = createByflashResolver({
    httpClient: makeHttp({}),
    env: {},
  });
  assert.equal(await resolver.resolveByflashLink('https://short.example/a'), null);
});

test('BY-FLASH config rejects incomplete credentials and insecure remote URLs', () => {
  assert.throws(() => getByflashConfig({
    BYFLASH_API_URL: 'https://byflash.example',
  }), { code: 'BYFLASH_CONFIG_MISSING' });

  assert.throws(() => getByflashConfig({
    BYFLASH_API_URL: 'http://byflash.example',
    BYFLASH_API_KEY: 'test-key',
  }), { code: 'BYFLASH_CONFIG_INVALID' });
});

test('BY-FLASH sends its key in a header and XLOOP independently verifies the returned URL', async () => {
  const destination = 'https://cdn.example/movie.mkv?token=fresh';
  const http = makeHttp({
    status: 200,
    headers: {},
    data: {
      success: true,
      status_code: 200,
      data: {
        provider: 'publicearn',
        bypassed_url: destination,
        cached: true,
      },
    },
  });
  const verifiedResult = {
    verified: true,
    resolvedUrl: destination,
    statusCode: 206,
    rangeSupported: true,
    filename: 'movie.mkv',
    contentLength: 1024,
    contentType: 'video/x-matroska',
  };
  let verifiedUrl = '';
  const resolver = makeResolver({ httpClient: http });
  const result = await resolver.resolveByflashLink('http://publicearn.example/abc', {
    signal: new AbortController().signal,
    verifyDownload: async url => {
      verifiedUrl = url;
      return verifiedResult;
    },
  });

  assert.equal(http.calls.length, 1);
  assert.equal(http.calls[0].url, 'https://byflash.example/api/resolve');
  assert.equal(http.calls[0].config.params.url, 'https://publicearn.example/abc');
  assert.equal(http.calls[0].config.headers['X-API-Key'], env.BYFLASH_API_KEY);
  assert.equal(http.calls[0].config.maxRedirects, 0);
  assert.equal(verifiedUrl, destination);
  assert.equal(result.verified, true);
  assert.equal(result.via, 'byflash-api');
  assert.equal(result.sourceProvider, 'publicearn');
  assert.equal(result.cached, true);
});

test('BY-FLASH rejects private or unresolved source hosts before making an API request', async () => {
  const http = makeHttp({
    status: 200,
    headers: {},
    data: { success: true, data: { bypassed_url: 'https://cdn.example/file.mkv' } },
  });
  const resolver = makeResolver({
    httpClient: http,
    lookupPublicAddresses: async () => {
      const error = new Error('Host resolves to a non-public address');
      error.code = 'BLOCKED_HOST';
      throw error;
    },
  });

  await assert.rejects(
    () => resolver.resolveByflashLink('https://internal.example/path', {
      verifyDownload: async () => null,
    }),
    { code: 'BLOCKED_HOST' }
  );
  assert.equal(http.calls.length, 0);
});

test('BY-FLASH 202 response is surfaced as an interactive verification requirement', async () => {
  const resolver = makeResolver({
    httpClient: makeHttp({
      status: 202,
      headers: {},
      data: { success: false, status_code: 202, message: 'Please solve captcha.' },
    }),
  });

  await assert.rejects(
    () => resolver.resolveByflashLink('https://publicearn.example/abc', {
      verifyDownload: async () => { throw new Error('must not verify'); },
    }),
    { code: 'PROVIDER_INTERACTION_REQUIRED' }
  );
});

test('BY-FLASH 429 response preserves its retry hint', async () => {
  const resolver = makeResolver({
    httpClient: makeHttp({
      status: 429,
      headers: { 'retry-after': '12' },
      data: { success: false, status_code: 429 },
    }),
  });

  await assert.rejects(
    () => resolver.resolveByflashLink('https://publicearn.example/abc', {
      verifyDownload: async () => null,
    }),
    error => error.code === 'PROVIDER_RATE_LIMITED' && error.retryAfterMs === 12_000
  );
});

test('BY-FLASH rejects an invalid API key without exposing it in the error', async () => {
  const resolver = makeResolver({
    httpClient: makeHttp({
      status: 401,
      headers: {},
      data: { detail: 'Invalid API key' },
    }),
  });

  await assert.rejects(
    () => resolver.resolveByflashLink('https://publicearn.example/abc', {
      verifyDownload: async () => null,
    }),
    error => error.code === 'BYFLASH_AUTH_FAILED'
      && !error.message.includes(env.BYFLASH_API_KEY)
  );
});

test('BY-FLASH destination is rejected when XLOOP local file verification fails', async () => {
  const resolver = makeResolver({
    httpClient: makeHttp({
      status: 200,
      headers: {},
      data: {
        success: true,
        status_code: 200,
        data: { provider: 'publicearn', bypassed_url: 'https://cdn.example/not-a-file' },
      },
    }),
  });

  await assert.rejects(
    () => resolver.resolveByflashLink('https://publicearn.example/abc', {
      verifyDownload: async () => ({ verified: false, resolvedUrl: '' }),
    }),
    { code: 'NO_WORKING_DOWNLOAD_LINK' }
  );
});

test('BY-FLASH unsupported-provider response preserves the native unsupported classification', async () => {
  const resolver = makeResolver({
    httpClient: makeHttp({
      status: 422,
      headers: {},
      data: {
        success: false,
        status_code: 422,
        message: 'Shortener bypass failed: Script not available',
        data: { provider: 'unsupported' },
      },
    }),
  });

  await assert.rejects(
    () => resolver.resolveByflashLink('https://unknown.example/abc', {
      verifyDownload: async () => null,
    }),
    { code: 'UNSUPPORTED_SOURCE_HOST' }
  );
});

test('stream resolution still rejects BY-FLASH archive destinations', async () => {
  const resolver = makeResolver({
    httpClient: makeHttp({
      status: 200,
      headers: {},
      data: {
        success: true,
        status_code: 200,
        data: { provider: 'publicearn', bypassed_url: 'https://cdn.example/movie.mkv.zip' },
      },
    }),
  });

  await assert.rejects(
    () => resolver.resolveByflashLink('https://publicearn.example/abc', {
      purpose: 'stream',
      verifyDownload: async url => ({
        verified: true,
        resolvedUrl: url,
        statusCode: 206,
        rangeSupported: true,
        filename: 'movie.mkv.zip',
        contentLength: 1024,
        contentType: 'application/zip',
      }),
    }),
    { code: 'NO_PLAYABLE_MEDIA_LINK' }
  );
});
