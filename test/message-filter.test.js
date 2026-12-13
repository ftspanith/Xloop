'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { comparableUrl, getLinkPurposeMap, shouldSkipMessageForImport, isImportableLink } = require('../utils/message-filter');

test('normalizes URLs consistently across Telegram entities and parsed URLs', () => {
  assert.equal(comparableUrl('http://EXAMPLE.com/file/'), 'https://example.com/file/');
});

test('promotion-only posts are skipped but ambiguous review-only posts reach the parser', () => {
  assert.equal(shouldSkipMessageForImport({ classification: { is_download: false, is_promotion: true } }), true);
  assert.equal(shouldSkipMessageForImport({ classification: { is_download: false, is_promotion: false, needs_review: true } }), false);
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

test('promotion classification does not skip canonical metadata, hidden buttons or text URLs', () => {
  assert.equal(shouldSkipMessageForImport({
    classification: { is_download: false, is_promotion: true },
    content_metadata: { downloads: [{ links: [{ url: 'https://gdflix.dev/file/ABC' }] }] },
  }), false);
  assert.equal(shouldSkipMessageForImport({
    classification: { is_download: false, is_promotion: true },
    reply_markup: { inline_keyboard: [[{ url: 'https://hubcloud.one/file/XYZ' }]] },
  }), false);
  assert.equal(shouldSkipMessageForImport({
    classification: { is_download: false, is_promotion: true },
    text: 'Movie post https://files.example/download/movie?id=ABC',
  }), false);
});

test('promotion-only Telegram/social posts without file media remain skippable', () => {
  assert.equal(shouldSkipMessageForImport({
    classification: { is_download: false, is_promotion: true },
    text: 'Join https://t.me/example',
    links: [{ url: 'https://t.me/example', purpose: 'promotion' }],
  }), true);
});

test('legacy exports without classification remain eligible for parser validation', () => {
  assert.equal(shouldSkipMessageForImport({ text: 'legacy post' }), false);
  assert.equal(isImportableLink('https://files.example/x', new Map()), true);
});


test('parser-confirmed review links survive uncertain classifier labels but promo links remain blocked', () => {
  const purposes = getLinkPurposeMap({ links: [
    { url: 'https://files.example/uploads/film?id=abc', purpose: 'review' },
    { url: 'https://t.me/joinchat/promo', purpose: 'promotion' },
  ] });
  assert.equal(isImportableLink('https://files.example/uploads/film?id=abc', purposes, { parserConfirmed: true }), true);
  assert.equal(isImportableLink('https://files.example/uploads/film?id=abc', purposes), false);
  assert.equal(isImportableLink('https://t.me/joinchat/promo', purposes, { parserConfirmed: true }), false);
});

test('parser-confirmed review links require a file-like URL', () => {
  const purposes = getLinkPurposeMap({ links: [
    { url: 'https://unknown.example/uploads/film?id=abc', purpose: 'review' },
    { url: 'https://unknown.example/redirect?id=abc', purpose: 'review' },
    { url: 'https://unknown.example/article', purpose: 'review' },
  ] });
  assert.equal(isImportableLink('https://unknown.example/uploads/film?id=abc', purposes, { parserConfirmed: true }), true);
  assert.equal(isImportableLink('https://unknown.example/redirect?id=abc', purposes, { parserConfirmed: true }), false);
  assert.equal(isImportableLink('https://unknown.example/article', purposes, { parserConfirmed: true }), false);
});

test('unknown-purpose parser-confirmed links still need file evidence', () => {
  const purposes = getLinkPurposeMap({ links: [
    { url: 'https://bit.ly/possibly-download', purpose: 'unknown' },
    { url: 'https://files.example/uploads/movie?id=ABC', purpose: 'unknown' },
  ] });
  assert.equal(isImportableLink('https://bit.ly/possibly-download', purposes, { parserConfirmed: true }), false);
  assert.equal(isImportableLink('https://files.example/uploads/movie?id=ABC', purposes, { parserConfirmed: true }), true);
});

test('review-only messages reach the parser instead of being discarded before parsing', () => {
  assert.equal(shouldSkipMessageForImport({
    classification: { is_download: false, is_promotion: false, needs_review: true },
    links: [{ url: 'https://unknown.example/file?id=x', purpose: 'review' }],
  }), false);
  assert.equal(shouldSkipMessageForImport({
    classification: { is_download: false, is_promotion: true },
    links: [{ url: 'https://t.me/joinchat/promo', host: 't.me', purpose: 'promotion' }],
  }), true);
});

test('promotion labels on hidden entities, inline buttons and canonical metadata links are enforced', () => {
  const purposes = getLinkPurposeMap({
    entities: [{ url: 'https://files.example/uploads/entity', purpose: 'promotion' }],
    reply_markup: { inline_keyboard: [[{ url: 'https://files.example/download/button', purpose: 'promotion' }]] },
    content_metadata: { downloads: [{ links: [
      { url: 'https://gdflix.to/file/HiddenPromo', purpose: 'promotion' },
      { url: 'https://gdflix.dev/file/RealDownload', purpose: 'download' },
    ] }] },
  });
  assert.equal(isImportableLink('https://files.example/uploads/entity', purposes, { parserConfirmed: true }), false);
  assert.equal(isImportableLink('https://files.example/download/button', purposes, { parserConfirmed: true }), false);
  assert.equal(isImportableLink('https://gdflix.dev/file/HiddenPromo', purposes, { parserConfirmed: true }), false);
  assert.equal(isImportableLink('https://gdflix.to/file/RealDownload', purposes, { parserConfirmed: true }), true);
});
