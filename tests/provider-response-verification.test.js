'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  responseLooksLikeDownload,
  sniffContentTypeFromSample,
} = require('../utils/download-link-resolver');

test('provider HTML, login and challenge pages are never accepted as file responses', () => {
  for (const body of [
    '<!doctype html><html><title>Not found</title></html>',
    '<html><body>Sign in to continue</body></html>',
    '<html><body>Cloudflare challenge</body></html>',
    '{"error":"captcha required"}',
  ]) {
    assert.equal(
      responseLooksLikeDownload(200, { 'content-type': 'text/html' }, body),
      false,
      body
    );
  }
});

test('HTTP errors and plain media 200 responses are not treated as verified stream sources', () => {
  const headers = { 'content-type': 'video/mp4', 'content-length': '1024' };
  assert.equal(responseLooksLikeDownload(403, headers, Buffer.from('data')), false);
  assert.equal(responseLooksLikeDownload(404, headers, Buffer.from('data')), false);
  assert.equal(responseLooksLikeDownload(200, headers, Buffer.from('data')), false);
});

test('a bounded 206 media response with a valid Content-Range is accepted', () => {
  const sample = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  assert.equal(sniffContentTypeFromSample(sample), 'video/mp4');
  assert.equal(responseLooksLikeDownload(206, {
    'content-type': 'video/mp4',
    'content-range': 'bytes 0-11/9000000000',
    'content-length': '12',
  }, sample), true);
});

test('binary attachment responses can be accepted without Content-Length when bytes exist', () => {
  assert.equal(responseLooksLikeDownload(200, {
    'content-type': 'application/octet-stream',
    'content-disposition': 'attachment; filename="movie.mkv"',
  }, Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), true);
});

test('a media filename does not override a contradictory archive signature', () => {
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  assert.equal(responseLooksLikeDownload(200, {
    'content-type': 'application/octet-stream',
    'content-disposition': 'attachment; filename="movie.mkv"',
  }, zip), false);
});
