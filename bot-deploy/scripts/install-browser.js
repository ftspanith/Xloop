'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { existsSync } = require('node:fs');

async function main() {
  const enabled = /^(?:1|true|yes)$/i.test(String(process.env.XLOOP_INSTALL_CHROME || '').trim());
  if (!enabled) {
    console.log('[xloop] Skipping Chrome download; set XLOOP_INSTALL_CHROME=1 on Render to enable it.');
    return;
  }

  let puppeteer;
  try {
    puppeteer = require('puppeteer');
  } catch (cause) {
    throw new Error('[xloop] Puppeteer is not installed; cannot install Chrome.', { cause });
  }

  let expectedPath = '';
  try {
    expectedPath = await puppeteer.executablePath();
  } catch (_) {}

  if (expectedPath && existsSync(expectedPath)) {
    console.log('[xloop] Pinned Chrome already exists:', expectedPath);
    return;
  }

  const binName = process.platform === 'win32' ? 'puppeteer.cmd' : 'puppeteer';
  const puppeteerCli = path.join(process.cwd(), 'node_modules', '.bin', binName);
  if (!existsSync(puppeteerCli)) {
    throw new Error('[xloop] Puppeteer CLI is missing; cannot install Chrome.');
  }

  console.log('[xloop] Installing the Chrome build pinned by Puppeteer...');
  const result = spawnSync(puppeteerCli, ['browsers', 'install', 'chrome'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  if (result.error) throw new Error('[xloop] Chrome installation failed.', { cause: result.error });
  if (result.status !== 0) {
    throw new Error('[xloop] Chrome installation failed with exit code: ' + String(result.status));
  }

  // Puppeteer 25 returns a Promise from executablePath(), so await it before
  // checking that the downloaded binary is actually present.
  expectedPath = await puppeteer.executablePath();
  if (!expectedPath || !existsSync(expectedPath)) {
    throw new Error('[xloop] Chrome installer completed but the expected executable is still missing: ' + String(expectedPath));
  }
  console.log('[xloop] Pinned Chrome is ready:', expectedPath);
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
