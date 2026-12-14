# GDFlix on-demand download resolution

Xloop keeps the original GDFlix file page as the durable source URL. It does not save a generated Fast DL, Instant DL or Cloud URL in MongoDB.

## Click flow

1. A Telegram scrape stores the GDFlix source URL exactly as supplied. Rotating hostnames are not rewritten on the download record.
2. Only when a user clicks that file's Download button, Xloop fetches that one GDFlix page.
3. The resolver extracts only links whose visible/accessible label identifies **Cloud**, **Fast DL**, or **Instant DL**. Generic index, mirror and unrelated links are ignored.
4. Candidates are tried in the configured order (default: Cloud, Fast DL, Instant DL).
5. Each candidate is checked with a bounded HTTP Range GET (\`bytes=0-1023\`). The resolver follows a limited HTTPS redirect chain, verifies public DNS addresses and rejects HTML/JSON error, login or challenge pages. It does not fetch the complete media file.
6. A verified destination is returned to the browser for that click only. If none verifies, the API responds with \`NO_WORKING_DOWNLOAD_LINK\` and the watch page opens the original saved GDFlix page.

There is no generated-link cache and no generated URL is written back to the database. A later click repeats the scrape and verification, so expired links are not reused.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| \`GDFLIX_BASE_DOMAINS\` | Comma-separated exact GDFlix base domains, including permitted rotating subdomains | Built-in known domains, including \`gdflix.vip\` and \`gdflix.io\` |
| \`GDFLIX_BASE_DOMAIN\` | Backwards-compatible single-base-domain setting | Not required |
| \`GDFLIX_INTERMEDIATE_DOMAINS\` | Permitted provider interstitial domains | Known HubCloud/DriveHub/TMBCloud domains |
| \`GDFLIX_REDIRECT_DOMAINS\` | Optional comma-separated allowlist for destination hosts behind the three supported option types | Empty |
| \`GDFLIX_DOWNLOAD_PREFERENCE\` | Option order, using \`cloud,fast,instant\` | \`cloud,fast,instant\` |

\`GDFLIX_REDIRECT_DOMAINS\` takes hostnames, not button labels. When configured, each option URL and every redirect in its download chain must stay within that allowlist. If it is empty, candidates still must originate from a recognized Cloud/Fast/Instant option on the GDFlix page, use HTTPS, resolve only to public IP addresses and pass the file-response probe.

The resolver explicitly rejects Google Drive, Gofile and PixelDrain as final destinations for this flow. There are no default generic Drive/Gofile/PixelDrain destination entries.

## Boundaries

The resolver reads public page HTML and normal HTTP redirects only. It does not execute provider JavaScript, submit login forms, solve CAPTCHAs, bypass authentication or evade access controls. If a provider changes its markup or requires an interactive session, Xloop falls back to the original GDFlix page rather than guessing a destination.

## Lightweight manual browser handoff

For a page that requires an interactive browser check, run this optional local command:

`npm run gdflix:manual-browser -- https://gdflix.example/file/ID`

It reuses the repository's existing Puppeteer dependency and loads it only when the command is run. It opens an installed Chrome/Chromium window, pauses for the user to complete any normal verification, then inspects the accessible page using the existing Cloud/Fast DL/Instant DL label parser. It does not solve challenges, modify browser fingerprints, rotate proxies, reuse saved browser profiles, or bypass access controls.

To reuse an already-installed browser without downloading another browser build, set `PUPPETEER_EXECUTABLE_PATH` to its executable path. For an already-open local Chrome/Chromium with its debugging interface bound to loopback, set `PUPPETEER_BROWSER_URL=http://127.0.0.1:9222`; the helper opens a tab and disconnects without closing the user's browser. Never expose the debugging port to the LAN or the public internet. Keep Chromium sandboxing enabled where supported; `PUPPETEER_NO_SANDBOX=1` is an explicit local-only fallback for environments that cannot start sandboxed Chromium.

This helper is intentionally local and interactive. It is not called by the Vercel/API resolver: a hosted server cannot display a browser window to the user, and its HTTP session does not inherit cookies from the user's Chrome. On a Termux installation without a graphical display and installed Chromium, this helper will not run; do not install a large browser stack just for this feature.
