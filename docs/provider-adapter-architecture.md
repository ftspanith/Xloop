# Provider-specific download adapter architecture

## Objective

XLOOP stores durable source/share URLs in MongoDB and resolves temporary download destinations only when a visitor clicks the public Download button. Each supported provider must have its own adapter and an evidence-backed flow. A generic scraper must not guess provider endpoints, tokens, form fields, redirect patterns, or page structure.

## Separation of responsibilities

- **Import pipeline:** parse metadata and preserve the original provider URL. Auto Import, Manual Import, Telegram ingestion, Scraper, and the catalogue pipeline must not generate temporary provider URLs.
- **Provider adapter:** identify one provider's approved source hosts; inspect its own page structure; implement only the observed request, form, or redirect sequence; and return a candidate destination or a typed interaction/unsupported error.
- **Shared resolver engine:** enforce HTTPS, public DNS resolution, SSRF protections, request-size limits, cancellation, deadlines, bounded redirects, bounded concurrency, and final media-response verification.
- **Public watch UI:** invoke the existing `/api/downloads/resolve` route only after a Download click, show the existing generating overlay, and retain the original source URL as fallback.

An adapter contract should be small and explicit:

```js
{
  id: 'provider-id',
  matches(url),
  resolve(url, {
    requestPage,
    probeDownload,
    signal,
    deadline
  })
}
```

Adapters must not write to MongoDB, persist tokens/cookies, cache generated URLs, download full media files, or call another provider's undocumented API. The shared engine chooses the adapter by strict hostname matching and applies common verification to every candidate.

## Provider discovery and learning rules

1. Capture at least two or three real, authorized sample URLs per provider when possible, including different file sizes and a second host/route variant.
2. Inspect page title, metadata, link/button attributes, script references, request method, endpoint path, request content type, response shape, cookies, redirect chain, final MIME type, content disposition, file size, and Range behaviour.
3. Separate confirmed observations from assumptions. Do not generalize one sample's worker hostname, query shape, token format, or endpoint to an entire provider family until more samples confirm it.
4. Build a provider-specific fixture from sanitized structural HTML/JSON. Remove share tokens, signed URLs, cookies, and user data from fixtures.
5. Add adapter unit tests for normal flow, fallback, malformed/changed markup, expired token, error responses, redirects, wrong MIME, and unsupported/interactivity-required responses.
6. Keep provider-specific host allowlists strict. A provider label or substring in an unrelated hostname is not sufficient evidence.
7. A markup or API change should fail that adapter's tests without changing other adapters.

## Shared safety and verification

The shared resolver must validate every initial URL, intermediate URL, redirect target, and final destination. It must reject non-HTTPS URLs, credentials in URLs, private/reserved DNS addresses, redirect loops, excessive redirects, oversized HTML/JSON bodies, and timeouts. Only a bounded HTTP GET Range probe should be used to verify the final download. A valid file response may be HTTP 200 or 206; HEAD returning 405 is not by itself a failure. Verify MIME type, Content-Disposition, Content-Range, content length, and filename when available. Never fetch the complete media file during resolution.

Do not log or return signed query strings, provider tokens, cookies, or full temporary URLs. The API should return a generated URL only to the current public click response, with `Cache-Control: no-store`.

## Confirmed DriveNext sample observations (one O.M sample)

The tested source was an original share URL on `dl1.drivenext.cfd/dl/<share-token>`. Its first page exposed the MKV filename, a 3.82 GiB display size, MIME type, and a Generate Link control. The generated page exposed InstantDL v3, ZipDisk, and TG Cloud controls. TG Cloud is intentionally excluded from XLOOP's implementation.

- **ZipDisk:** the generated page exposed a direct ZipDisk worker URL. A bounded Range GET followed the redirect to `test.god-loki.workers.dev` and returned HTTP 206, `application/octet-stream`, attachment filename, and a 4,103,620,064-byte total file length.
- **InstantDL v3:** the DriveNext-generated page exposed an InstantDL control. The observed flow requested a DriveNext InstantDL endpoint, which returned an InstantDL worker page. That page ran a JSON POST to its own `/api/generate` endpoint and received a `dl_url`. The resulting URL responded with HTTP 200, `video/mkv`, attachment filename, and a 4,103,620,064-byte content length. The HEAD probe returned HTTP 405, so the successful bounded GET probe is the relevant verification.
- **Still unverified:** only one movie sample has been tested. The exact worker host, API response shape, routing pattern, and compatibility across other DriveNext samples are not yet established for the entire provider. Test additional samples before enabling broad host-pattern assumptions.

The observed DriveNext page wrapped Generate Link and provider-button actions with an `AdsGate.gateClick(...)` call. Do not bypass CAPTCHA, login, interactive verification, or provider-required authorization/consent. A server-side adapter must not silently skip a provider gate. If automated access is not permitted or the page requires a real user interaction, return a typed interaction-required result and keep the original provider page available for the user.

## Provider-specific adapter inventory

| Provider | Existing implementation state | Required approach |
| --- | --- | --- |
| GDFlix | Existing Instant DL / Cloud / Fast / Index extraction and page actions | Probe available options concurrently; choose the highest measured Mbps. Instant DL is the preferred tie-breaker, followed by Cloud R2, FSL V2, Direct Server MGT, Cloud, Fast DL, and Index |
| HubCloud / DriveHub | Dedicated mirror extraction including Instant 10Gbps, Cloudflare/R2/S3, CF Worker, FSL V2, FastDL, HubCDN, and other published servers | Probe all bounded candidates in parallel; highest measured Mbps wins. Instant 10Gbps is the preferred tie-breaker, then Cloudflare/R2/S3, CF Worker, FSL V2, FastDL, and remaining tiers |
| ItsFriday | Existing dedicated worker verification | Keep exact-host matching and direct media validation |
| DriveNext | Dedicated gate-aware adapter; InstantDL v3 is the first candidate and ZipDisk is the fallback | Probe both published direct-file URLs in parallel; highest measured Mbps wins, with InstantDL v3 winning a tie. `AdsGate`-wrapped controls still return `PROVIDER_INTERACTION_REQUIRED`; no provider gate is bypassed and non-file InstantDL landing pages are not treated as downloads |
| FilePress, FileBee, AppDrive, TMBCloud, and other imported hosts | Recognized by ingestion; not all need an intermediate resolver | Keep direct-provider behaviour unless a real multi-stage flow is observed; add a separate adapter only when its own pattern is captured |

## Live download selection

For GDFlix, HubCloud, and DriveNext, provider option names and advertised bandwidth claims establish the preferred tie-break order only. The resolver probes eligible published candidates concurrently with a bounded HTTP Range request, requires a verified file response, and compares the measured sample throughput (speedMbps). The fastest verified response wins; when measured speeds tie or are unavailable, the provider-specific preference order is used. This avoids selecting a slower link solely because its label says Cloudflare, 10Gbps, Instant, or another premium tier.

DriveNext InstantDL v3 is attempted before ZipDisk by preference, but its observed worker-page JSON generation flow is not synthesized from an assumed payload. If the link is not itself a verified direct file, ZipDisk remains eligible. A source page that requires an AdsGate interaction continues to return an interaction-required result so the visitor can complete the provider's own step.

## MongoDB and UI invariants

- MongoDB stores the original source/share URL and stable file metadata only.
- Never persist generated URLs, one-time tokens, session cookies, or redirect destinations.
- Every Download click performs a fresh resolution; no generated-link cache.
- Auto Import, Manual Import, Scraper, TMDB matching, download ordering, movie/series/episode records, and unrelated providers must remain unchanged.
- The public Download button continues using the existing watch-page overlay and resolver API. DriveNext is added to the same UI handoff, not to the import/save pipeline. The DriveNext adapter never calls `AdsGate.gateClick`, synthesizes interactive verification, or guesses the InstantDL API payload; when the provider requires that step, the UI opens the preserved source URL.


## Provider interaction handoff and mirror response types

Some providers expose a visible Generate Link control behind an AdsGate or other on-site interaction. The adapter must return PROVIDER_INTERACTION_REQUIRED when that step is required; it must not execute the provider's click handler, synthesize gate tokens, submit guessed POST requests, or visit advertiser URLs. The watch page keeps XLOOP open, opens the original provider page in a separate tab when the visitor chooses it, and accepts a URL the visitor copies after completing the provider's normal step. The generated-link API mode first routes known provider URLs through their adapter; for an unconfigured host it performs only the bounded direct-file probe and never fetches arbitrary HTML.

HubCloud mirrors can publish multiple buttons pointing to the same R2 origin. Probe those candidates sequentially and serialize probes by destination hostname so a parallel burst from one click does not trigger avoidable origin throttling. A single bounded retry may follow a short Retry-After response; repeated retry loops are not allowed.

The final-file probe must consider the response body signature as well as declared MIME and Content-Disposition. Providers sometimes label a real archive or media file generically (or incorrectly). Preserve the detected type in the result so an actual ZIP remains an archive rather than being presented as a playable MKV/MP4. A candidate is only a verified direct file after the bounded Range/body probe succeeds.
