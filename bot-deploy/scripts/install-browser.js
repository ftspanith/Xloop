'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { existsSync } = require('node:fs');

const enabled = /^(?:1|true|yes)$/i.test(String(process.env.XLOOP_INSTALL_CHROME || '').trim());
if (!enabled) {
  console.log('[xloop] Skipping Chrome download; set XLOOP_INSTALL_CHROME=1 on Render to enable it.');
  process.exit(0);
}

let puppeteer;
try {
  puppeteer = require('puppeteer');
} catch (cause) {
  console.error('[xloop] Puppeteer is not installed; cannot install Chrome.', cause.message);
  process.exit(1);
}

let expectedPath = '';
try {
  expectedPath = puppeteer.executablePath();
} catch (_) {}

if (expectedPath && existsSync(expectedPath)) {
  console.log('[xloop] Pinned Chrome already exists:', expectedPath);
  process.exit(0);
}

const binName = process.platform === 'win32' ? 'puppeteer.cmd' : 'puppeteer';
const puppeteerCli = path.join(process.cwd(), 'node_modules', '.bin', binName);
if (!existsSync(puppeteerCli)) {
  console.error('[xloop] Puppeteer CLI is missing; cannot install Chrome.');
  process.exit(1);
}

console.log('[xloop] Installing the Chrome build pinned by Puppeteer...');
const result = spawnSync(puppeteerCli, ['browsers', 'install', 'chrome'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

if (result.error) {
  console.error('[xloop] Chrome installation failed:', result.error.message);
  process.exit(1);
}
if (result.status !== 0) {
  console.error('[xloop] Chrome installation failed with exit code:', result.status);
  process.exit(result.status || 1);
}

if (!expectedPath || !existsSync(expectedPath)) {
  console.error('[xloop] Chrome installer completed but the expected executable is still missing:', expectedPath);
  process.exit(1);
}
console.log('[xloop] Pinned Chrome is ready:', expectedPath);
