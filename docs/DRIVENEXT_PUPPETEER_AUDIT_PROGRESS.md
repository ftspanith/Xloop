# DriveNext Puppeteer audit handoff

Checkpoint: 2026-12-19

## Purpose

This branch adds a read-only Puppeteer observer so DriveNext page behaviour can be tested before changing the production resolver. It is separate from the provider adapter; Puppeteer is not yet integrated into the public download route.

## Repository checkpoint

- Repository: ftspanith/Xloop
- Base commit: f0245a938de9d4ed97136316312e35367e31736f
- Audit branch: audit/drivenext-puppeteer-observation
- The production DriveNext adapter, shared resolver, ItsFriday chain, and other providers are unchanged by this audit branch.
- The nine share IDs are intentionally not stored in this public repository document. Reuse the nine URLs supplied by the user in the conversation.

## Confirmed sample findings

Eight newly supplied URLs were fetched from DriveNext and all eight returned HTTP 200 with text/html; charset=UTF-8. Their saved decompressed HTML files were approximately 11.2 KB. A ninth sample had been supplied earlier for resolver tests.

The first 2160p H.265 sample was inspected in detail:

- The page contains a server-rendered filename, file size (16.3 GB) and MIME type (video/x-matroska).
- Page-load JavaScript issues GET /dl/zipdisk_request.php?token=... with credentials set to same-origin and cache set to no-store.
- That GET returned HTTP 200 JSON with only status: success (20 bytes); it did not return a destination URL. The page comment says ZipDisk is prepared in shared cache for a later page/stage.
- Generate Link is a separate POST to /dl/generate_link.php?token=..., called only by the AdsGate-wrapped button handler. The client code expects JSON and navigates to data.url on success. This protected interactive action has not been replayed.
- Existing adapter extraction against that sample returned 0 HTML candidates, 0 inline-script candidates, 0 first-party script URLs (the ads script is deliberately excluded), and AdsGate was detected.

## Existing test and runtime state

- tests/drivenext-download-resolver.test.js passed 12/12 in the user's Termux.
- Normal npm ci failed while compiling optional native utf-8-validate and bufferutil packages. node-gyp reported undefined android_ndk_path on Termux / Android arm64.
- npm ci --ignore-scripts installed JS dependencies and enabled the existing DriveNext tests.
- Puppeteer is already a dependency at ^25.9.0; no new dependency was added.
- Existing scripts/gdflix-manual-browser.js already supports PUPPETEER_EXECUTABLE_PATH and loopback-only PUPPETEER_BROWSER_URL.
- Since npm ci --ignore-scripts skips lifecycle scripts, the Puppeteer-managed browser download may be missing. The observer checks for an installed browser and does not install one automatically.

## Files added on this audit branch

- scripts/drivenext-browser-audit.js: visits supplied DriveNext share IDs sequentially in isolated browser contexts. Captures main status, page metadata, DOM visibility changes, same-origin request/response summaries, cookie names only, ZipDisk GET JSON keys/status, and Cloudflare challenge indicators.
- tests/drivenext-browser-audit.test.js: five unit tests for ID validation, URL/token redaction, request policy, JSON response redaction, and loopback browser-debug URL validation.

## Observer safety limits

- No provider controls are clicked.
- Generate Link endpoint is blocked. All non-GET/HEAD requests are blocked.
- Cloudflare challenge-flow endpoints are not automated; challenge evidence is recorded only.
- The provider ads script and all off-origin requests are blocked during observation.
- Query values, share IDs, cookie values and signed destinations are not written to the report. Cookie names and query parameter names only are recorded.
- The observer does not download or probe any media file.

## Termux commands

Fetch and switch to the isolated audit branch:

    git fetch origin audit/drivenext-puppeteer-observation
    git switch -c audit/drivenext-puppeteer-observation FETCH_HEAD

Run audit-script unit tests:

    node --check scripts/drivenext-browser-audit.js
    node --test tests/drivenext-browser-audit.test.js

Check whether Puppeteer has a usable browser binary:

    node -e "const p=require('puppeteer'); const fs=require('fs'); let x=''; try{x=p.executablePath()}catch(e){}; console.log('Puppeteer',require('puppeteer/package.json').version); console.log('Bundled browser',x || 'none', x && fs.existsSync(x));"
    command -v chromium chromium-browser google-chrome chrome 2>/dev/null || true

After identifying a compatible installed browser, set PUPPETEER_EXECUTABLE_PATH if needed and run the observer with the nine share IDs from the conversation:

    node scripts/drivenext-browser-audit.js SHARE_ID_1 SHARE_ID_2 SHARE_ID_3 SHARE_ID_4 SHARE_ID_5 SHARE_ID_6 SHARE_ID_7 SHARE_ID_8 SHARE_ID_9

The report is written under the Termux home directory as drivenext-browser-audit-*.json. Sample requests run sequentially with a delay between samples.

## Termux browser availability update

- The user's Termux environment is Android arm64. Puppeteer's bundled Chrome-for-Testing executable is unavailable for this platform; `puppeteer.executablePath()` rejects with an unsupported-platform error.
- Fixed the observer to await `puppeteer.executablePath()` and catch that unsupported-platform rejection cleanly.
- A compatible Chromium package is available in the Termux X11 repository on current Termux package builds. Check free space and package availability before installing; the Chromium package is large.
- Suggested local setup: `pkg install x11-repo`, then `pkg search chromium`; inspect available storage before `pkg install chromium`. Once installed, locate `chromium-browser` and set `PUPPETEER_EXECUTABLE_PATH` to that binary.
- The previous test output from the user's device confirms the new observer safety tests pass 5/5. The live browser run remains pending until a compatible local browser is present.

## Integration decision gate

Do not integrate Puppeteer into the production DriveNext resolver until the browser is available and the nine sample reports are reviewed. Establish whether normal page-load JavaScript and ZipDisk preparation are consistently observable, whether Cloudflare challenge responses occur, and whether any independently published destination is available without replaying the protected Generate Link action.

If the browser experiment is useful, propose the smallest DriveNext-specific change, add sanitized fixtures and regression tests, retain the HTTP resolver as the fast path, and preserve the ItsFriday and other provider flows.

## Memory / continuation note

Project chat memory is disabled, so a conversational memory save is unavailable. This committed handoff document is the durable checkpoint for the next chat. Resume by opening this branch and reading this file.
