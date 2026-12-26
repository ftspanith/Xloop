'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const loginHtml = fs.readFileSync(path.join(root, 'public/admin/login.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const scraperUploadSrc = fs.readFileSync(path.join(root, 'scrape-and-upload.js'), 'utf8');

test('admin login page exposes accessible animated eye toggle and refined UI states', () => {
  assert.match(loginHtml, /<button[^>]*type="button"[^>]*id="togglePassword"/i);
  assert.match(loginHtml, /aria-pressed="false"/);
  assert.match(loginHtml, /aria-label="Show password"/);
  assert.match(loginHtml, /class="pw-eye-slash"/);
  assert.match(loginHtml, /class="pw-eye-orbit"/);
  assert.match(loginHtml, /classList\.toggle\('is-visible'/);
  assert.match(loginHtml, /classList\.add\('is-blinking'\)/);
  assert.match(loginHtml, /passInput\.type = reveal \? 'text' : 'password'/);
  assert.doesNotMatch(loginHtml, /Protected Console/i);
  assert.doesNotMatch(loginHtml, /login-aurora/);
});

test('stylesheet styles the eye blink animation, UI polish, and reduced-motion fallbacks', () => {
  assert.match(css, /@keyframes xloopEyeBlink/);
  assert.match(css, /@keyframes xloopLoginShake/);
  assert.doesNotMatch(css, /@keyframes xloopAuroraFloat/);
  assert.match(css, /\.pw-eye-btn\.is-visible \.pw-eye-slash/);
  assert.match(css, /\.pw-eye-btn\.is-blinking \.pw-eye-orbit/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.pw-eye-btn\.is-blinking \.pw-eye-orbit/);
});

test('admin password is supplied through environment and never has a built-in fallback', () => {
  assert.doesNotMatch(serverSrc, /xloop@admin123|janigaduu@xloop/);
  assert.doesNotMatch(scraperUploadSrc, /xloop@admin123|janigaduu@xloop/);
  assert.match(serverSrc, /const defaultPass = process\.env\.ADMIN_PASSWORD \|\| ''/);
  assert.match(serverSrc, /if \(!defaultPass\)[\s\S]*?skipping initial admin creation/);
  assert.match(scraperUploadSrc, /const ADMIN_PASS\s*=\s*process\.env\.ADMIN_PASSWORD\s*\|\|\s*''/);
  assert.match(scraperUploadSrc, /if \(!ADMIN_PASS\) throw new Error\(/);
});
