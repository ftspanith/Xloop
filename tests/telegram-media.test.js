'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractTelegramMediaMetadata, extractTelegramAlbumId } = require('../utils/telegram-media');

test('extracts MTProto document filename, MIME type, bytes, duration and video dimensions', () => {
  const message = {
    groupedId: { toString: () => '9876543210123' },
    media: {
      className: 'MessageMediaDocument',
      document: {
        className: 'Document',
        mimeType: 'video/x-matroska',
        size: { toString: () => '734003200' },
        attributes: [
          { className: 'DocumentAttributeFilename', fileName: 'Film.2026.1080p.mkv' },
          { className: 'DocumentAttributeVideo', duration: 7200, w: 1920, h: 1080 }
        ]
      }
    }
  };
  assert.deepEqual(extractTelegramMediaMetadata(message), {
    fileName: 'Film.2026.1080p.mkv',
    mimeType: 'video/x-matroska',
    mediaType: 'video',
    sizeBytes: 734003200,
    sizeLabel: '700 MB',
    durationSeconds: 7200,
    width: 1920,
    height: 1080,
    groupedId: '9876543210123'
  });
  assert.equal(extractTelegramAlbumId(message), '9876543210123');
});

test('extracts audio document details and treats unsupported empty media safely', () => {
  assert.deepEqual(extractTelegramMediaMetadata({
    media: { file_name: 'audio.m4a', mime_type: 'audio/mp4', size: 1024 }
  }), {
    fileName: 'audio.m4a', mimeType: 'audio/mp4', mediaType: 'audio',
    sizeBytes: 1024, sizeLabel: '1 KB', durationSeconds: null, width: null, height: null, groupedId: ''
  });
  assert.equal(extractTelegramMediaMetadata({ media: { className: 'MessageMediaEmpty' } }), null);
});

test('does not invent media size, duration or dimensions for incomplete metadata', () => {
  assert.deepEqual(extractTelegramMediaMetadata({
    media: { document: { mimeType: 'application/octet-stream', attributes: [] } }
  }), {
    fileName: '', mimeType: 'application/octet-stream', mediaType: 'document',
    sizeBytes: null, sizeLabel: '', durationSeconds: null, width: null, height: null, groupedId: ''
  });
});
