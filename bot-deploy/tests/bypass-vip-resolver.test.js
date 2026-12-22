require('./setup-env');

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getBypassVipSupportedDomains,
  isBypassVipSourceUrl,
  resolveBypassVip,
  resetRateLimitForTests,
} = require('../resolver/bypass-vip');
const { resolveUrl, isConfiguredSourceUrl, getSupportedSites } = require('../resolver');

function fakeResponse(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return payload; } };
}

test('recognizes Bypass.VIP ad-link domains but rejects risky leak domains and lookalikes', () => {
  for (const url of [
    'https://cuty.io/abc123', 'https://www.cuty.io/abc123',
    'https://cety.io/slug', 'https://mendationforc.info/slug',
    'https://paster.so/slug', 'https://paster.gg/slug',
    'https://r.work.ink/slug', 'https://sub2unlock.net/slug',
    'https://sub4unlock.io/slug', 'https://subfinal.com/slug',
    'https://links.lootlabs.gg/s?x=abc', 'https://new.loot-links.com/s?x=abc',
  ]) assert.equal(isBypassVipSourceUrl(url), true, url);
  for (const url of [
    'https://nudeleaksteenz.com/slug', 'https://onlyfansmegafolder.com/slug',
    'https://free-leaks.com/slug', 'https://linkvertise.com.evil.example/slug',
    'https://publisher.linkvertise.com/slug', 'https://cuty.io/',
    'https://cuty.io:8443/slug', 'javascript:alert(1)',
  ]) assert.equal(isBypassVipSourceUrl(url), false, url);
  assert.ok(getBypassVipSupportedDomains().includes('cuty.io'));
  assert.equal(isConfiguredSourceUrl('https://cuty.io/slug'), true);
  assert.ok(getSupportedSites().some(site => site.name === 'Bypass.VIP ad-links (admin-only)' && site.adminOnly));
});

test('calls the official GET API and only returns a separately verified direct-file URL', async () => {
  resetRateLimitForTests();
  const calls = [];
  const result = await resolveBypassVip('https://cuty.io/abc123', {
    minIntervalMs: 0,
    fetchImpl: async (url, init) => {
      calls.push({ url: new URL(url), init });
      return fakeResponse({ status: 'success', result: 'https://cdn.example/video.mkv' });
    },
    verifyDownload: async (url, options) => {
      assert.equal(url, 'https://cdn.example/video.mkv');
      assert.equal(options.maxRedirects, 5);
      return { resolvedUrl: url, host: 'cdn.example', verified: true, filename: 'video.mkv' };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.origin, 'https://api.bypass.vip');
  assert.equal(calls[0].url.pathname, '/bypass');
  assert.equal(calls[0].url.searchParams.get('url'), 'https://cuty.io/abc123');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.provider, 'Bypass.VIP');
  assert.equal(result.verified, true);
});

test('rejects API destinations that fail direct-file verification', async () => {
  resetRateLimitForTests();
  await assert.rejects(
    resolveBypassVip('https://cuty.io/abc123', {
      minIntervalMs: 0,
      fetchImpl: async () => fakeResponse({ status: 'success', result: 'https://example.com/landing-page' }),
      verifyDownload: async () => ({ verified: false }),
    }),
    error => error?.code === 'NO_WORKING_DOWNLOAD_LINK'
  );
});

test('surfaces API rate limiting without retrying or hammering the service', async () => {
  resetRateLimitForTests();
  await assert.rejects(
    resolveBypassVip('https://cuty.io/abc123', {
      minIntervalMs: 0,
      fetchImpl: async () => fakeResponse({ status: 'error', message: 'rate limited' }, 429),
      verifyDownload: async () => null,
    }),
    error => error?.code === 'BYPASS_VIP_RATE_LIMITED'
  );
});

test('restricts the Bypass.VIP adapter to admins and allows admin tests', async () => {
  const db = {
    collection(name) {
      assert.equal(name, 'admins');
      return { async findOne(query) { return query.telegramId === 777 ? { telegramId: 777, active: true } : null; } };
    },
  };
  const blocked = await resolveUrl('https://cuty.io/abc123', {
    telegramId: 888, db,
    fetchImpl: async () => { throw new Error('Non-admin request must not reach Bypass.VIP.'); },
  });
  assert.equal(blocked.code, 'BYPASS_VIP_ADMIN_ONLY');

  const allowed = await resolveUrl('https://cuty.io/abc123', {
    telegramId: 777, db, minIntervalMs: 0,
    fetchImpl: async () => fakeResponse({ status: 'success', result: 'https://cdn.example/file.zip' }),
    verifyDownloadImpl: async url => ({ resolvedUrl: url, host: 'cdn.example', verified: true, filename: 'file.zip' }),
  });
  assert.equal(allowed.status, 'SUCCESS');
  assert.equal(allowed.provider, 'Bypass.VIP');
});
