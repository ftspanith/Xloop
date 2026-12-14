'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  isUploadGenerationCurrent,
  UPLOAD_CONTROL_KEY,
} = require('../utils/upload-control');

test('upload generation accepts only the current session token', () => {
  assert.equal(isUploadGenerationCurrent(0, 0), true);
  assert.equal(isUploadGenerationCurrent('7', 7), true);
  assert.equal(isUploadGenerationCurrent(6, 7), false);
  assert.equal(isUploadGenerationCurrent(undefined, 0), false);
  assert.equal(isUploadGenerationCurrent(null, 0), false);
  assert.equal(isUploadGenerationCurrent('not-a-number', 0), false);
});

test('upload control uses a dedicated PipelineCache key', () => {
  assert.equal(UPLOAD_CONTROL_KEY, '_scrape_upload_control');
});

test('scrape router exposes the persistent abort action after module export', () => {
  const scrapeRouter = require('../routes/scrape');
  assert.equal(typeof scrapeRouter.abortUploads, 'function');
});
