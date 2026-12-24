# Xloop OTT RADAR

A Telegram-first OTT catalogue intelligence bot for India + worldwide coverage.

## Project status

The base project code is in `source.tar.gz`. The two `notification-patch-*.b64` files contain a compressed patch applied during Docker builds and local setup. The notification upgrade adds poster cards, original titles, and clickable IMDb/TMDB identifiers. The worker is not live until its private environment variables are configured in Render.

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
- `WATCHMODE_API_KEY` — optional secondary catalogue source key.
- `WATCHMODE_PAID_FEATURES=false` by default. Watchmode paid change-source and streaming release-calendar endpoints must only be enabled with a plan that includes them.

## Run locally

```bash
# inside this folder
mkdir -p app && tar -xzf source.tar.gz -C app
cat notification-patch-01.b64 notification-patch-02.b64 | base64 -d | gzip -d > notification-metadata.patch
cd app
patch -p1 < ../notification-metadata.patch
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

Add the required secrets above. Keep `MONGODB_DATABASE` exactly `ott_radar`. Start with optional Watchmode paid features disabled.

## Data coverage and verification

There is no single public/official data feed that comprehensively exposes every OTT service, region, historical catalogue, dubbed audio track, and director's cut. TMDB/JustWatch provider snapshots identify where a title is available; they do not certify its audio languages or exact edition. Dub and extended-cut reports therefore enter a review queue and require an admin to approve evidence before alerts are broadcast. First snapshots establish a baseline and do not generate false “new arrival” alerts.

Watchmode coverage depends on subscription and credits. Its Developer/free leaving preview is limited; paid plans are required for the full source-change feed and streaming release calendar. `WATCHMODE_REGIONS=ALL` requires a plan with access to all regions.

## Attribution

TMDB watch-provider availability requires JustWatch attribution. Follow current TMDB, JustWatch, and Watchmode terms and branding requirements.
