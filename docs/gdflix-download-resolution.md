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

## Observed GDFlix page variants

Some GDFlix file pages expose a static **Instant DL** URL directly in the page HTML, while **FAST CLOUD / ZIPDISK** points to a Cloud generator route. The latter may return an HTML page whose button submits a separate POST using page/session challenge state. Xloop classifies that label as Cloud, but it does not replay interactive generator POSTs or manufacture/submit Cloudflare challenge tokens. If the Cloud route does not return a verifiable file response, the resolver continues to the static Instant DL candidate. Login, index, Telegram and external mirror links remain outside this resolver flow.

Signed CDN URLs are treated as click-time candidates only. They are verified with a bounded Range request and are never written to MongoDB or cached for later clicks.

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
