'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync(require('node:path').join(__dirname, '../routes/search.js'), 'utf8');

test('public search falls back to live title/description queries when text index returns no hits', () => {
  assert.match(source, /\$text:\s*\{\s*\$search:\s*clean\s*\}/);
  assert.match(source, /if\s*\(!results\.length\)\s*\{/);
  assert.match(source, /Movie\.find\(regexFilter\)/);
  assert.match(source, /Movie\.countDocuments\(regexFilter\)/);
  assert.match(source, /title:\s*\{\s*\$regex:\s*escaped/);
  assert.match(source, /description:\s*\{\s*\$regex:\s*escaped/);
  assert.match(source, /results\s*=\s*regexDocs;\s*total\s*=\s*regexCount;/);
  assert.match(source, /const titleFilter = \{ \.\.\.filter, title:/);
  assert.match(source, /for \(const doc of titleDocs\) merged\.set/);
});
