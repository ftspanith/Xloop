'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'watch.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'xloop-player.css'), 'utf8');
const watch = fs.readFileSync(path.join(root, 'public', 'js', 'watch.js'), 'utf8');

test('watch player overlays are outside the below-content stacking context', () => {
  const belowStart = html.indexOf('<div class="wp-below" id="wpBelow">');
  const belowCloseMarker = '\\n</div>\\n\\n<!-- Global overlays: keep outside #wpBelow stacking context. -->';
  const belowClose = html.indexOf(belowCloseMarker, belowStart);
  const overlayMarker = html.indexOf('<!-- Global overlays: keep outside #wpBelow stacking context. -->');
  const playerModal = html.indexOf('id="watchPlayerModal"');
  const streamPicker = html.indexOf('id="wpStreamPicker"');
  assert.ok(belowStart >= 0 && belowClose > belowStart, 'watch content wrapper closes before global overlays');
  assert.ok(overlayMarker > belowClose, 'global overlays start after #wpBelow closes');
  assert.ok(playerModal > overlayMarker, 'player modal is a body-level overlay');
  assert.ok(streamPicker > overlayMarker, 'stream picker is a body-level overlay');
});

test('mobile picker keeps its action footer visible while the file list scrolls', () => {
  assert.match(css, /\.wp-stream-file-list\s*\{[^}]*flex:\s*1 1 auto/s);
  assert.match(css, /\.wp-stream-file-list\s*\{[^}]*min-height:\s*0/s);
  assert.match(css, /\.wp-stream-dialog-header,\s*\.wp-stream-search-wrap,\s*\.wp-stream-dialog-footer\s*\{[^}]*flex:\s*0 0 auto/s);
  assert.match(css, /#wpStreamStart\s*\{[^}]*min-height:\s*48px/s);
});

test('mobile picker and player layers render above the Cinejoy bottom dock', () => {
  assert.match(css, /\.wp-player-modal\s*\{[^}]*z-index:\s*12010/s);
  assert.match(css, /\.wp-stream-picker\s*\{[^}]*z-index:\s*12020/s);
});

test('stream start reports a visible error instead of silently returning when the player is missing', () => {
  assert.match(watch, /The XLOOP player script did not load/);
  assert.match(watch, /Choose a file before starting the stream/);
  assert.match(watch, /The stream controls did not load correctly/);
});
