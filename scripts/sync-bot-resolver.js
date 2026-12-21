#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PAIRS = [
  [
    path.join(ROOT, 'utils', 'download-link-resolver.js'),
    path.join(ROOT, 'bot-deploy', 'resolver', 'core', 'utils', 'download-link-resolver.js'),
  ],
  [
    path.join(ROOT, 'utils', 'download-adapters', 'drivenext.js'),
    path.join(ROOT, 'bot-deploy', 'resolver', 'core', 'utils', 'download-adapters', 'drivenext.js'),
  ],
  [
    path.join(ROOT, 'utils', 'download-adapters', 'gdflix.js'),
    path.join(ROOT, 'bot-deploy', 'resolver', 'core', 'utils', 'download-adapters', 'gdflix.js'),
  ],
];

const CHECK_ONLY = process.argv.includes('--check');
let drifted = 0;
let updated = 0;

for (const [src, dest] of PAIRS) {
  if (!fs.existsSync(src)) {
    console.error(`[sync-bot-resolver] Missing source file: ${src}`);
    process.exit(1);
  }
  const srcText = fs.readFileSync(src, 'utf8');
  const destText = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
  if (srcText === destText) continue;

  if (CHECK_ONLY) {
    console.error(`[sync-bot-resolver] Out of sync: ${path.relative(ROOT, dest)} != ${path.relative(ROOT, src)}`);
    drifted += 1;
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, srcText, 'utf8');
    console.log(`[sync-bot-resolver] Synced ${path.relative(ROOT, src)} -> ${path.relative(ROOT, dest)}`);
    updated += 1;
  }
}

if (CHECK_ONLY && drifted > 0) process.exit(1);
if (CHECK_ONLY) console.log('[sync-bot-resolver] Bot resolver core matches Xloop site utils.');
else if (!updated) console.log('[sync-bot-resolver] Already up to date.');
