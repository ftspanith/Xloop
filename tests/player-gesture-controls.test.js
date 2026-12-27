'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const player = fs.readFileSync(path.join(root, 'public', 'js', 'xloop-player.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'xloop-player.css'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public', 'watch.html'), 'utf8');

test('player includes animated brightness and volume gesture HUD', () => {
  assert.match(player, /data-gesture-hud/);
  assert.match(player, /kind === 'brightness'/);
  assert.match(player, /video\.style\.filter = 'brightness\('/);
  assert.match(player, /video\.volume = value/);
  assert.match(player, /pointerdown/);
  assert.match(player, /pointermove/);
  assert.match(css, /\.xlp-gesture-hud\.is-visible/);
  assert.match(css, /@keyframes xlp-hud-in/);
});

test('skip controls show animated ten-second feedback', () => {
  assert.match(player, /data-skip-flash/);
  assert.match(player, /showSkipFeedback\(-10\)/);
  assert.match(player, /showSkipFeedback\(10\)/);
  assert.match(css, /\.xlp-skip-flash\.is-visible/);
  assert.match(css, /@keyframes xlp-skip-pop/);
});

test('buffered grey rail is rendered separately beneath the seek track', () => {
  assert.match(player, /<div class="xlp-buffered"><span><\/span><\/div>/);
  assert.match(player, /state\.buffered\.style\.width/);
  assert.match(css, /\.xlp-buffered span[\s\S]*?background: rgba\(205,208,214/);
});

test('watch page busts player JS and CSS caches together', () => {
  assert.match(html, /xloop-fastest-standby-controls-20261228-1/);
  assert.match(html, /xloop-fastest-mirrors-controls-20261228-1/);
});
