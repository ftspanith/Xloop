# Xloop OTT RADAR

A Telegram-first OTT catalogue intelligence bot for India + worldwide coverage.

## Current notification layout

Each alert includes the poster when available, title/original title, IMDb and TMDB IDs, region, availability type, and clickable provider tags for every current OTT provider detected for that title in that territory.

- When a provider-specific title URL is available from Watchmode (`web_url`), the tag opens that official provider title page (for example, a Prime Video or JioHotstar title URL).
- TMDB's Watch Provider endpoint does **not** provide per-provider deep links. It supplies a territory-specific JustWatch/TMDB availability page. If that is the only evidence source, provider tags are marked `JustWatch` and open that availability page. The bot never invents a provider URL from a movie title.

## Isolated data

The bot connects to the existing MongoDB Atlas cluster but hard-requires `MONGODB_DATABASE=ott_radar`. It never accesses XLOOP's existing `xloop_telegram` database. Current collections: `titles`, `availability`, `changes`, `watchlists`, `source_runs`, `source_evidence`, and `ingestion_state`.

## Required secrets

Set these as Render environment variables (never commit `.env`):

- `TELEGRAM_BOT_TOKEN` — create a new bot using @BotFather; set its display name to **Xloop OTT RADAR**.
- `MONGODB_URI` — the existing Atlas cluster URI, stored only as a private Render secret.
- `MONGODB_DATABASE=ott_radar`
- `TMDB_READ_ACCESS_TOKEN` — TMDB API Read Access Token.

Optional:

- `ADMIN_TELEGRAM_IDS` — comma-separated Telegram numeric user IDs allowed to approve evidence reports.
- `WATCHMODE_API_KEY` — optional source for provider-specific `web_url` title links and broader streaming catalog data.
- `WATCHMODE_DISCOVERY_SCAN=true` — enables Watchmode catalogue scans; review plan credits and region coverage first.
- `WATCHMODE_REGIONS=IN,US,GB` — regions enabled by the selected Watchmode plan.
- `WATCHMODE_PAID_FEATURES=false` by default. Watchmode change-source and streaming release-calendar endpoints must only be enabled with a plan that includes them.

## Run locally

```bash
mkdir -p app && tar -xzf source.tar.gz -C app
cat notification-patch-01.b64 notification-patch-02.b64 | base64 -d | gzip -d > /tmp/notification-metadata.patch
patch -p1 -d app < /tmp/notification-metadata.patch
base64 -d platform-links.patch.gz.b64 | gzip -d > /tmp/platform-links.patch
patch -p1 -d app < /tmp/platform-links.patch
cd app
cp .env.example .env
# fill .env locally, then:
npm install
npm test
npm start
```

## Render deployment

Create a **new Background Worker**; do not change either existing XLOOP service.

- Repository: `ftspanith/Xloop`
- Branch: `feat/xloop-ott-radar`
- Root directory: `ott-radar`
- Runtime: Docker
- Dockerfile path: `Dockerfile`

Add the required secrets above. Keep `MONGODB_DATABASE` exactly `ott_radar`. Start with optional Watchmode disabled until its API key, plan coverage, and credit limits are confirmed.

## Data coverage and verification

There is no single public/official data feed that comprehensively exposes every OTT service, region, historical catalogue, dubbed audio track, and director's cut. TMDB/JustWatch provider snapshots identify where a title is available; they do not certify its audio languages or exact edition. Dub and extended-cut reports therefore enter a review queue and require an admin to approve evidence before alerts are broadcast. First snapshots establish a baseline and do not generate false “new arrival” alerts.

Watchmode link and catalogue coverage depends on subscription, region entitlements, and credits. Review the chosen plan before enabling wide-region discovery or paid change feeds.

## Attribution

TMDB watch-provider availability requires JustWatch attribution. Follow current TMDB, JustWatch, and Watchmode terms and branding requirements.
