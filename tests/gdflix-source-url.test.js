'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseMessageBlock } = require('../utils/parser');

test('GDFlix source URLs are stored exactly as supplied for manual fallback', () => {
  const originalUrl = 'https://gdflix.vip/file/JImtuXAGIbxLjY9';
  const message = [
    'Sample Film (2024)',
    '1080p WEB-DL HEVC 10bit Telugu DDP 5.1 2.00 GB',
    originalUrl,
  ].join('\n');

  const parsed = parseMessageBlock(message, 1);
  assert.ok(parsed, 'the Telegram message should parse');
  assert.ok(Array.isArray(parsed.downloads) && parsed.downloads.length > 0);
  assert.equal(parsed.downloads[0].links[0].host, 'GDFlix');
  assert.equal(parsed.downloads[0].links[0].url, originalUrl);
});
