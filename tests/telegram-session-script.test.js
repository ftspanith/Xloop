'use strict';

const assert = require('assert');
const { test } = require('node:test');
const {
  parseCliOptions,
  resolveSessionEnvKeys,
  upsertEnvVars,
} = require('../scripts/create-telegram-session');

test('parseCliOptions defaults to Account 2 session creation', () => {
  const opts = parseCliOptions([]);
  assert.deepStrictEqual(opts, {
    account: 2,
    verifyOnly: false,
    noSave: false,
    help: false,
  });
});

test('parseCliOptions parses account, verify, and no-save flags', () => {
  const opts = parseCliOptions(['--account=1', '--verify', '--no-save']);
  assert.deepStrictEqual(opts, {
    account: 1,
    verifyOnly: true,
    noSave: true,
    help: false,
  });
});

test('parseCliOptions rejects invalid account numbers', () => {
  assert.throws(() => parseCliOptions(['--account=3']), /Invalid --account/);
});

test('resolveSessionEnvKeys maps Account 1 and Account 2 env keys accurately', () => {
  assert.deepStrictEqual(resolveSessionEnvKeys(1), {
    apiIdKey: 'TG_API_ID',
    apiHashKey: 'TG_API_HASH',
    sessionKey: 'TG_SESSION',
    channelsKey: 'TG_CHANNELS_1',
  });
  assert.deepStrictEqual(resolveSessionEnvKeys(2), {
    apiIdKey: 'TG_API_ID_2',
    apiHashKey: 'TG_API_HASH_2',
    sessionKey: 'TG_SESSION_2',
    channelsKey: 'TG_CHANNELS_2',
  });
});

test('upsertEnvVars updates existing keys in place without clobbering unrelated entries', () => {
  const input = [
    '# Primary',
    'MONGODB_URI=mongodb://example',
    'TG_API_ID_2=',
    'TG_API_HASH_2=',
    'TG_SESSION_2=',
    'TG_CHANNELS_2=123,456',
    '',
  ].join('\n');

  const out = upsertEnvVars(input, {
    TG_API_ID_2: '998877',
    TG_API_HASH_2: 'hashvalue',
    TG_SESSION_2: '1BQANotenExample',
  });

  assert.strictEqual(
    out,
    [
      '# Primary',
      'MONGODB_URI=mongodb://example',
      'TG_API_ID_2=998877',
      'TG_API_HASH_2=hashvalue',
      'TG_SESSION_2=1BQANotenExample',
      'TG_CHANNELS_2=123,456',
      '',
    ].join('\n')
  );
});

test('upsertEnvVars appends missing keys cleanly', () => {
  const out = upsertEnvVars('MONGODB_URI=mongodb://example', {
    TG_SESSION_2: 'abc123',
  });
  assert.strictEqual(out, 'MONGODB_URI=mongodb://example\n\nTG_SESSION_2=abc123\n');
});
