'use strict';

const assert = require('assert');
const { test } = require('node:test');
const {
  DEFAULT_ACC1_CHANNELS,
  normalizeChannelId,
  parseChannelIdList,
  resolveAccountChannelList,
  mergeChannelIds,
} = require('../utils/telegramChannels');
const {
  parseArgs,
  parsePickSelection,
} = require('../scripts/manage-telegram-channels');

test('normalizeChannelId handles positive IDs, -100 / unsigned 100 prefixed IDs, and t.me/c links', () => {
  assert.strictEqual(normalizeChannelId('2121685058'), 2121685058);
  assert.strictEqual(normalizeChannelId('-1002121685058'), 2121685058);
  assert.strictEqual(normalizeChannelId('1002395554043'), 2395554043);
  assert.strictEqual(normalizeChannelId('1001234567'), 1001234567); // real 10-digit channel ID starting with 100 is preserved
  assert.strictEqual(normalizeChannelId('https://t.me/c/2121685058/42'), 2121685058);
  assert.strictEqual(normalizeChannelId('t.me/c/3854487392'), 3854487392);
  assert.strictEqual(normalizeChannelId('not-a-channel'), null);
  assert.strictEqual(normalizeChannelId('0'), null);
  assert.strictEqual(normalizeChannelId('-99'), null);
});

test('parseChannelIdList deduplicates normalized entries and tracks invalid tokens', () => {
  const result = parseChannelIdList('2121685058, -1002121685058, https://t.me/c/1460307412/99, bad_token');
  assert.deepStrictEqual(result.ids, [2121685058, 1460307412]);
  assert.deepStrictEqual(result.invalid, ['bad_token']);
});

test('resolveAccountChannelList uses defaults for Account 1 only when TG_CHANNELS_1 is unset', () => {
  const acc1Default = resolveAccountChannelList(1, {});
  assert.deepStrictEqual(acc1Default.ids, DEFAULT_ACC1_CHANNELS);

  const acc1Custom = resolveAccountChannelList(1, { TG_CHANNELS_1: '-100111222333,444555666' });
  assert.deepStrictEqual(acc1Custom.ids, [111222333, 444555666]);

  const acc2Unset = resolveAccountChannelList(2, {});
  assert.deepStrictEqual(acc2Unset.ids, []);
});

test('mergeChannelIds appends new private IDs without dropping existing defaults', () => {
  const res = mergeChannelIds(DEFAULT_ACC1_CHANNELS, '-100999888777, 2121685058, https://t.me/c/888777666/12');
  assert.deepStrictEqual(res.added, [999888777, 888777666]);
  assert.deepStrictEqual(res.alreadyPresent, [2121685058]);
  assert.strictEqual(res.merged.length, DEFAULT_ACC1_CHANNELS.length + 2);
  assert.deepStrictEqual(res.invalid, []);
});

test('manage-telegram-channels parsePickSelection handles ranges, indices, all-new, and raw IDs', () => {
  const items = [
    { id: 1001, configured: true },
    { id: 1002, configured: false },
    { id: 1003, configured: false },
    { id: 1004, configured: true },
  ];
  assert.deepStrictEqual(parsePickSelection('2-3, 1999888777', items), [1002, 1003, '1999888777']);
  assert.deepStrictEqual(parsePickSelection('all-new', items), [1002, 1003]);
  assert.deepStrictEqual(parseArgs(['--account=2', '--pick', '--search=telugu']), {
    account: 2,
    addRaw: '',
    search: 'telugu',
    pick: true,
    listConfiguredOnly: false,
    help: false,
  });
});
