'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  classifyUrl,
  normalizeGdflixUrl,
  isKnownProviderHost,
} = require('../utils/parser');
const {
  normalizeTelegramUrl,
  isAllowedTelegramDownloadUrl,
} = require('../utils/telegram-ingestion');

test('DriveNext import normalization preserves the observed routing subdomain and token path', () => {
  const source = 'https://dl1.drivenext.cfd/dl/5ttug3e?CaseSensitive=AbC123';

  assert.equal(classifyUrl(source), 'DriveNext');
  assert.equal(isKnownProviderHost('dl1.drivenext.cfd'), true);
  assert.equal(normalizeGdflixUrl(source), source);
  assert.equal(normalizeTelegramUrl(source), source);
  assert.equal(isAllowedTelegramDownloadUrl(source), true);
});

test('DriveNext normalizer preserves approved root-domain links too', () => {
  const source = 'https://drivenext.store/dl/example-token';

  assert.equal(normalizeGdflixUrl(source), source);
  assert.equal(normalizeTelegramUrl(source), source);
  assert.equal(isAllowedTelegramDownloadUrl(source), true);
});

test('DriveNext provider matching rejects unapproved lookalike roots', () => {
  const lookalike = 'https://dl1.drivenext.attacker.example/dl/not-a-real-share';

  assert.equal(isKnownProviderHost('dl1.drivenext.attacker.example'), false);
  assert.equal(isAllowedTelegramDownloadUrl(lookalike), false);
});
