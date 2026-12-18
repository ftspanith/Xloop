'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  isAllowedSizeScrapeHost,
  isPublicIp,
  normalizeSizeToken,
  extractFileSize,
  formatContentLength,
  resolveMissingSizes
} = require('../utils/link-size-scraper');

test('size lookup only accepts explicit supported provider hosts', () => {
  assert.equal(isAllowedSizeScrapeHost('gdflix.to'), true);
  assert.equal(isAllowedSizeScrapeHost('gdflix.vip'), true);
  assert.equal(isAllowedSizeScrapeHost('sub.gdflix.vip'), true);
  assert.equal(isAllowedSizeScrapeHost('gdflix.life'), true);
  assert.equal(isAllowedSizeScrapeHost('gdflix.rest'), true);
  assert.equal(isAllowedSizeScrapeHost('gdflix.me'), true);
  assert.equal(isAllowedSizeScrapeHost('gdflix.xyz'), true);
  assert.equal(isAllowedSizeScrapeHost('sub.gdflix.to'), true);
  assert.equal(isAllowedSizeScrapeHost('new11.gdflix.io'), true);
  assert.equal(isAllowedSizeScrapeHost('cdn.hubcloud.one.'), true);
  assert.equal(isAllowedSizeScrapeHost('files.example.com'), false);
  assert.equal(isAllowedSizeScrapeHost('localhost'), false);
  assert.equal(isAllowedSizeScrapeHost('gdflix.to.attacker.example'), false);
});

test('public IP guard rejects private, loopback, link-local and reserved addresses', () => {
  assert.equal(isPublicIp('8.8.8.8'), true);
  assert.equal(isPublicIp('1.1.1.1'), true);
  assert.equal(isPublicIp('127.0.0.1'), false);
  assert.equal(isPublicIp('10.0.0.2'), false);
  assert.equal(isPublicIp('172.20.0.1'), false);
  assert.equal(isPublicIp('192.168.1.1'), false);
  assert.equal(isPublicIp('169.254.1.1'), false);
  assert.equal(isPublicIp('100.64.0.1'), false);
  assert.equal(isPublicIp('8.8.8.999'), false);
  assert.equal(isPublicIp('2001:4860:4860::8888'), true);
  assert.equal(isPublicIp('::1'), false);
  assert.equal(isPublicIp('2001:db8::1'), false);
});

test('size tokens normalize common units and decimal comma sizes', () => {
  assert.equal(normalizeSizeToken('1.5 TB'), '1536GB');
  assert.equal(normalizeSizeToken('1,45 GB'), '1.45GB');
  assert.equal(normalizeSizeToken('1,024 MB'), '1024MB');
  assert.equal(normalizeSizeToken('512 KB'), '0.5MB');
  assert.equal(normalizeSizeToken('0 MB'), '');
  assert.equal(normalizeSizeToken('1080p'), '');
});

test('HTML size extraction only trusts explicit size labels', () => {
  assert.equal(extractFileSize('File Size: 1.45 GB'), '1.45GB');
  assert.equal(extractFileSize('<span>Size:</span><b>700 MB</b>'), '700MB');
  assert.equal(extractFileSize('<div data-file-size="2.25 GB"></div>'), '2.25GB');
  assert.equal(extractFileSize('<script>var title = "1080p";</script>1080p WEB-DL'), '');
});

test('GDFlix landing-page HTML exposes the explicit file size', () => {
  const page = [
    '<meta property="og:description" content="Download chintakayalaRavi.2008.TELUGU.DVD9.UNTOUCHED.DD5.1-SJ.iso - 7.14GB"/>',
    '<title>GDFlix | chintakayalaRavi.2008.TELUGU.DVD9.UNTOUCHED.DD5.1-SJ.iso</title>',
    '<li class="list-group-item">Name : chintakayalaRavi.2008.TELUGU.DVD9.UNTOUCHED.DD5.1-SJ.iso</li>',
    '<li class="list-group-item">Size : 7.14GB | Views : 0</li>'
  ].join('\n');
  assert.equal(extractFileSize(page), '7.14GB');
});

test('Content-Length values are formatted as binary MB, GB or TB', () => {
  assert.equal(formatContentLength(1024 * 1024), '1MB');
  assert.equal(formatContentLength(1024 * 1024 * 1024), '1GB');
  assert.equal(formatContentLength(1024 * 1024 * 1024 * 1024), '1TB');
  assert.equal(formatContentLength(0), '');
});

test('resolver ignores unsupported links without making network requests', async () => {
  const result = await resolveMissingSizes([
    'https://unknown.example/file/abc',
    'http://gdflix.to/file/abc',
    'https://gdflix.to:8443/file/abc',
    'https://gdflix.to/',
    'not-a-url'
  ]);
  assert.deepEqual(result, { results: [], eligible: 0, checked: 0, remaining: 0 });
});
