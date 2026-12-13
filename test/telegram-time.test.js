'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { toUnixSeconds } = require('../utils/telegram-time');

test('converts Telegram Date values from milliseconds to Unix seconds', () => {
  assert.equal(toUnixSeconds(new Date('2026-12-13T00:00:00.000Z')), 1797120000);
});

test('accepts numeric seconds, numeric milliseconds and ISO strings', () => {
  assert.equal(toUnixSeconds(1797120000), 1797120000);
  assert.equal(toUnixSeconds(1797120000000), 1797120000);
  assert.equal(toUnixSeconds('2026-12-13T00:00:00.000Z'), 1797120000);
});

test('invalid or missing dates do not trigger range boundaries', () => {
  assert.equal(toUnixSeconds(null), 0);
  assert.equal(toUnixSeconds('not-a-date'), 0);
});
