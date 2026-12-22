# GDFlix on-demand download resolution

Xloop keeps the original GDFlix file page as the durable source URL. It does not save generated Fast DL, Instant DL, Cloud or Index destination URLs in MongoDB.

## Click flow

1. A Telegram scrape stores the original GDFlix source URL. Rotating source hostnames are followed at click time and are not rewritten on the download record.
2. Only when a user clicks that file's Download button, Xloop fetches that one GDFlix page with a fresh request.
3. The resolver extracts Instant DL, Fast DL, FAST CLOUD / ZIPDISK and GD Index Links options from the page.
4. A direct Fast/Instant URL is checked with a small HTTP Range request.
5. A Cloud option that points to the provider's `/cloud/` page is opened once. Xloop first extracts and verifies a published `Cloud Resume Download` link from that page. If no published link verifies, it may submit the page's own `taskaction` or `generate` POST only when fresh, non-empty `key` and `action_token` values are present. The resulting `visit_url`, `url`, or `Quick_url` is then checked.
6. An Index option that points to `/wfile/` is opened once. Xloop extracts file-like/download anchors from that listing and verifies each candidate in a bounded set.
7. If the static Instant URL is unavailable or fails, Xloop may submit the page's own Instant action to the matching `/mfile/` path using the fresh `key` and `action_token` from that same page response.
8. Up to seven extracted options are checked concurrently using a bounded `Range: bytes=0-65535` request. The resolver follows a limited HTTPS redirect chain, verifies public DNS addresses and rejects HTML/JSON error, login or challenge responses. It never downloads the full media file.
9. When multiple candidates verify, the option with the shortest end-to-end verification time wins, including any Cloud or Index intermediate-page fetch; the configured option preference breaks ties only. A verified destination is returned to the browser for that click only. If nothing verifies, the API responds with `NO_WORKING_DOWNLOAD_LINK` and the watch page automatically navigates to the preserved original GDFlix file URL. The user can then use GDFlix's normal page controls and complete any provider verification there; an emergency manual link remains in the overlay if same-tab navigation is unavailable.

All provider page data, cookies, action tokens and generated URLs remain in request memory only. They are not cached or written to MongoDB. A later click repeats the entire flow, so expired URLs and tokens are not reused.

## Concurrency

The API uses an in-memory FIFO limiter per serverless instance: at most 10 upstream resolutions run at once and up to 50 additional requests wait. The queue is intentionally transient and is not written to MongoDB. The API accepts up to 60 resolver requests per minute per client IP to allow a 50-member burst from a shared network. Browser requests wait up to 75 seconds for their slot and cancel the upstream work if the visitor closes the request.

Vercel may run multiple isolated instances. Their in-memory queues are independent; this is a per-instance concurrency guard, not a globally coordinated queue. Real throughput still depends on Vercel's available function concurrency and GDFlix's upstream limits. A 50-request burst can be queued, but that does not guarantee that the provider will successfully serve 50 links.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `GDFLIX_BASE_DOMAINS` | Comma-separated GDFlix base domains, including permitted rotating subdomains | Built-in known domains, including `gdflix.vip` and `gdflix.io` |
| `GDFLIX_BASE_DOMAIN` | Backwards-compatible single base-domain setting | Not required |
| `GDFLIX_INTERMEDIATE_DOMAINS` | Permitted provider interstitial domains | Known HubCloud/DriveHub/TMBCloud domains |
| `GDFLIX_REDIRECT_DOMAINS` | Optional comma-separated destination-host allowlist | Empty |
| `GDFLIX_DOWNLOAD_PREFERENCE` | Tie-break order when verified candidates have equal probe times | `cloud-r2,fsl-v2-r2,direct-server-mgt,cloud,fast,instant,index` |

`GDFLIX_REDIRECT_DOMAINS` takes hostnames, not button labels. When configured, each option URL and every redirect in its download chain must stay within that allowlist. With the default empty setting, candidates must still originate from a recognized provider option, use HTTPS, resolve only to public IP addresses and pass the file-response probe.

Google Drive, Gofile and PixelDrain remain explicitly rejected as final destinations for this flow.

## Boundaries

Xloop does not run a stealth browser, solve CAPTCHAs, generate missing tokens or defeat an interactive Cloudflare challenge. It only reads page HTML that the provider normally returns and submits the provider page's own documented-in-page POST action when the current response contains the required values. If the page is blocked, requires interactive verification, omits the action token, or changes its markup, resolution stops and the original GDFlix page remains available.

## Lightweight manual browser handoff

For a page that requires an interactive browser check, run this optional local command:

`npm run gdflix:manual-browser -- https://gdflix.vip/file/ID`

It reuses the repository's existing Puppeteer dependency and loads it only when the command is run. It opens an installed Chrome/Chromium window, pauses for the user to complete any normal verification, then inspects the accessible page using the existing Cloud/Fast/Instant/Index label parser. It does not solve challenges, modify browser fingerprints, rotate proxies, reuse saved browser profiles, or bypass access controls.

To reuse an already-installed browser without downloading another browser build, set `PUPPETEER_EXECUTABLE_PATH` to its executable path. For an already-open local Chrome/Chromium with its debugging interface bound to loopback, set `PUPPETEER_BROWSER_URL=http://127.0.0.1:9222`; the helper opens a tab and disconnects without closing the user's browser. Never expose the debugging port to the LAN or the public internet. Keep Chromium sandboxing enabled where supported; `PUPPETEER_NO_SANDBOX=1` is an explicit local-only fallback for environments that cannot start sandboxed Chromium.

This helper is intentionally local and interactive. It is not called by the Vercel/API resolver: a hosted server cannot display a browser window to the user, and its HTTP session does not inherit cookies from the user's Chrome. On a Termux installation without a graphical display and installed Chromium, this helper will not run; do not install a large browser stack just for this feature.



## Capturing the three additional provider controls

The 14 December 2026 sample capture shows a `Cloud Resume Download` anchor on the `/cloud/` page, plus a `generate(action = "cloud")` script. Its `cf_token` variable is initially an empty literal and the page references Cloudflare Turnstile. A plain HTTP fetch therefore does not provide the runtime verification token; Xloop does not synthesize or bypass that token. The separately named controls **Cloud Download R2**, **FSL V2 R2**, and **Direct Server MGT** were not present in the inspected sample file, cloud, or index HTML, so their provider form contracts remain unverified. When a future accessible page exposes one of these labels with a literal `href`, `data-href`, `data-url`, `data-download-url`, `data-link`, or static `onclick` URL, the resolver recognizes it as a candidate and applies the same direct-file probe. Form-only controls without a literal destination remain unsupported until their real action contract is captured. GitHub-hosted requests to the sample file page returned HTTP 403, so this repository does not treat guessed form names, endpoint paths, JavaScript actions, or hidden fields as provider facts.

To inspect a page that is already accessible in a normal local browser session, run:

`npm run gdflix:manual-browser -- https://gdflix.vip/file/ID`

After completing any normal verification manually, the helper prints structural diagnostics for those exact labels when present: element attributes, form action route, method, encoding type, field names/types, and referenced inline handler names. Within the diagnostic block, input values and URL query values are redacted. The helper does not execute page JavaScript or submit the forms.

The checked-in `provider-controls.synthetic.html` file is explicitly a parser test fixture, not a captured GDFlix page. Its tests prove only that the diagnostic parser reports form structure safely. Do not implement or enable a form-submission handler from that synthetic fixture. Any form-based production handler must be based on a real accessible page capture with the actual fields and action semantics confirmed.


## HubCloud and ItsFriday provider support

HubCloud source URLs are resolved on demand when a user clicks Download. XLOOP requests the public `/drive/<id>` page and extracts the second-stage URL from the page's literal JavaScript data (nested `atob(atob(...))` or the `url?r=<base64>` form). If those are not present, it checks the page's file-download icon parent link and then the regular Download anchor. The URL is decoded as data only; provider JavaScript is never executed.

For a HubCloud-hosted second-stage page, XLOOP inspects published server buttons and their surrounding card headings. Supported mirror families include Cloudflare Storage/R2, S3, CF Worker, FSL V2, FastDL, FSL, HubCDN, BuzzServer, Mega and direct Download File links. A published Index/listing link is followed and file-like links on that page are extracted separately. The implementation does not invent a BuzzServer route or submit hidden forms; it only checks URLs actually published in the page.

Server-family preference is applied before the short throughput sample: Cloudflare Storage/R2/S3 first, CF Worker/Googleusercontent second, then FSL V2, FastDL, FSL, HubCDN and other published servers. Each candidate still needs to pass a bounded HTTP Range file-response verification. The 256 KiB sample is used to compare links within the same tier; it is an initial signal, not a sustained-speed or Gbps guarantee. No provider button label is treated as a published bandwidth specification.

ItsFriday `https://itsfriday.apexes.workers.dev/dl/<id>` URLs are treated as worker-issued download endpoints. XLOOP follows a limited HTTPS redirect chain and returns only a verified binary/attachment response. The worker URL and any resulting destination are not cached; each click repeats verification.

HubCloud host rotations include `hubcloud.ist`. The ItsFriday worker host is matched exactly, not by an untrusted substring. If a page requires interactive verification, returns a challenge, or does not expose a supported download response, XLOOP stops and leaves the original provider link available. It does not solve CAPTCHAs or bypass access controls.

## Updated GDFlix and cloud mirror discovery

The resolver also reads inline GDFlix script text and up to five same-origin first-party JavaScript assets (each bounded to 250 KB) to collect statically published mirror URLs. It recognizes the separately labelled Cloud Download R2, FSL V2 R2, Direct Server MGT, Worker, Instant, Fast, Cloud and Index candidates. The script parser reads string literals and published navigation URLs only; it does not execute provider JavaScript or fetch third-party advertising, tracking or analytics scripts. Option pages are only expanded when the provider page itself publishes a supported URL.

HubCloud/DriveHub discovery includes additional rotated hostnames and published mirror families such as Instant 10Gbps, Cloudflare R2/Storage, S3, CF Worker, FSL V2, FastDL, FSL, HubCDN, Buzz Server, Mega, Download File and Index. Candidate exploration is bounded; mirrors on distinct hosts are tested in small parallel batches, while repeated probes to the same host are serialized and a single short 429 retry may be attempted. The fastest verified binary response wins, with provider tier used only as a tie-breaker.

These upgrades do not bypass CAPTCHA, Cloudflare Turnstile, AdsGate, login, consent, or any provider-required interactive verification. If the provider requires a human step or does not publish a usable URL, XLOOP preserves the original source page for the visitor.

