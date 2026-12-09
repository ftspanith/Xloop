'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { comparableUrl, getLinkPurposeMap, shouldSkipMessageForImport, isImportableLink } = require('../utils/message-filter');

test('normalizes URLs consistently across Telegram entities and parsed URLs', () => {
  assert.equal(comparableUrl('http://EXAMPLE.com/file/'), 'https://example.com/file');
});

test('promotion-only and review-only messages do not enter the download importer', () => {
  assert.equal(shouldSkipMessageForImport({ classification: { is_download: false, is_promotion: true } }), true);
  assert.equal(shouldSkipMessageForImport({ classification: { is_download: false, is_promotion: false, needs_review: true } }), true);
});

test('mixed messages remain importable while their promotional links are excluded', () => {
  const message = { classification: { is_download: true, is_promotion: true, needs_review: true }, links: [
    { url: 'https://files.example/movie.mkv', purpose: 'download' },
    { url: 'https://t.me/joinchat/example', purpose: 'promotion' },
    { url: 'https://unknown.example/x', purpose: 'review' },
  ] };
  const purposes = getLinkPurposeMap(message);
  assert.equal(shouldSkipMessageForImport(message), false);
  assert.equal(isImportableLink('https://files.example/movie.mkv', purposes), true);
  assert.equal(isImportableLink('https://t.me/joinchat/example', purposes), false);
  assert.equal(isImportableLink('https://unknown.example/x', purposes), false);
  assert.equal(isImportableLink('https://unannotated.example/x', purposes), false);
});

test('legacy exports without classification remain eligible for parser validation', () => {
  assert.equal(shouldSkipMessageForImport({ text: 'legacy post' }), false);
  assert.equal(isImportableLink('https://files.example/x', new Map()), true);
});
