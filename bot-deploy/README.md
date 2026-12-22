# Xloop Telegram Bot — Advanced Resolver Build

Standalone Telegraf bot with MongoDB queue processing and the same provider-aware download resolver used by the Xloop application.

## Connected resolver flows

- **GDFlix:** Instant DL, Cloud, Fast DL, and Index option discovery/verification using the shared Xloop resolver.
- **HubCloud / DriveHub:** published mirror discovery and bounded verification, including Instant 10Gbps, Cloudflare/R2/S3, CF Worker, FSL V2, FastDL, HubCDN, and other published mirrors.
- **DriveNext:** provider-specific multi-hop scraper, with InstantDL v3 / ZipDisk candidate logic and strict file-response checks.
- **ItsFriday:** exact-host worker/direct-file handling and DriveNext handoff.
- **Known wrappers:** only the exact wrapper hosts already defined by the Xloop source adapter.

FilePress, FileBee, AppDrive, and TMBCloud are not advertised as automated resolver adapters: the source project currently recognizes them during ingestion but does not supply a verified multi-stage resolver flow for them.

## Queue behaviour

1. `/b URL` creates a durable job and queue item in MongoDB.
2. The background worker atomically claims pending work, applies a short lease, and resolves with the shared Xloop engine.
3. Only verified HTTPS file destinations are sent to the Telegram user who submitted the job.
4. The generated/signed destination is **not stored in MongoDB**. Only non-secret metadata such as provider, option, hostname, size, and verification status is stored.
5. `/q` shows job status; `/ls` lists built-in adapters and configured database sites.
6. Worker failures use the existing admin-only error monitor. Provider-specific failures are reported to the requesting user and are not broadcast to all users.

The worker uses atomic MongoDB claims and can recover stale `processing` queue entries after a worker crash. Default concurrency is one. Set `RESOLVER_WORKER_CONCURRENCY` to 2–4 only after verifying the limits of your MongoDB/network/provider setup.

## Safety and provider interaction

The resolver uses bounded requests, redirect limits, public-IP/SSRF checks, file-response verification, and strict provider host matching from the Xloop core. It does not execute provider page JavaScript, replay AdsGate click handlers, synthesize CAPTCHA/Turnstile tokens, bypass login, or skip consent/verification. If a provider requires a real interaction, the bot returns `INTERACTION_REQUIRED` and tells the user to complete that step on the original provider page.

Temporary URLs, signed query strings, cookies, and provider tokens are never written to the jobs or queue records. Do not add unverified domains to resolver allowlists.

## Termux setup

```bash
cd ~/Xloop-TelegramBot
cp .env.example .env
nano .env
npm install
npm run check
npm test
npm start
```

Keep `.env` private; it is excluded from the integration archive. Hosting credentials are supplied through private service environment variables.

## Commands

User: `/start`, `/menu`, `/b URL`, `/verify URL`, `/info URL`, `/q`, `/cancel [jobId]`, `/ls`, `/h`, `/config`, `/ac`, `/id` (plus direct/batch link pastes in private chat).

Admin: `/admin`, `/adminconfig`, `/maintenance`, `/setcontact`, `/setcommands`, `/addsite`, `/remsite`, `/requeue`, `/broadcast`, `/errorstatus`, and `/errorlog` commands retain their admin checks.

## Root Workspace & Cluster Scripts

From the repository root:

- `npm run bot:sync-resolver` — syncs `utils/download-link-resolver.js` and `utils/download-adapters/drivenext.js` into `bot-deploy/resolver/core/utils/`
- `npm run bot:setup` (`bot:setup:recover`) — ensures MongoDB indexes, syncs `BOT_ADMIN_IDS`, and optionally recovers stale queue locks
- `npm run bot:health` — verifies 2nd-cluster MongoDB connectivity, collection counts, and Telegram bot token/webhook status
- `npm run bot:sync-commands` — updates `@Xloop_BypassBot` slash command menu via Telegram `setMyCommands`
- `npm run bot:check` / `npm run bot:test` — runs syntax and unit checks
- `npm run bot:start` / `npm run bot:server` / `npm run bot:worker` — starts polling mode, Render webhook server, or standalone queue worker (safe alongside Vercel webhook)

Set `BOT_MONGODB_URI` (or `MONGODB_URI_2` / `MONGODB_URI`) and `MONGODB_DB=xloop_telegram` in `bot-deploy/.env`, Vercel, or Render environment variables. Both Vercel serverless (`api/telegram.js`, `api/health.js`, `vercel.json`) and Render (`render.yaml`, `bot/server.js`) are supported.

## Render deployment

`bot/server.js` runs the bot as a webhook-backed Node service and starts the MongoDB resolver worker. It exposes `GET /health` for host checks and uses `TELEGRAM_WEBHOOK_SECRET` to authenticate Telegram updates. The original `npm start` polling entry point remains available for Termux.

For Render, use this directory as a Node web service with build command `npm install --omit=dev --no-audit --no-fund && npm run install:chrome && npm run check && npm test`, start command `node bot/server.js`, and health check path `/health`. Configure `BOT_TOKEN`, `MONGODB_URI`, `MONGODB_DB=xloop_telegram`, `BOT_ADMIN_IDS`, and `TELEGRAM_WEBHOOK_SECRET` as private environment variables. Free Render web services may spin down after 15 minutes without inbound traffic, so they can have cold starts; a paid always-on instance is needed for uninterrupted availability.

## Extending shortlink support

The built-in list covers the current Indian and global shortlink families. To add a newly discovered host without editing code, set `XLOOP_SHORTLINK_HOSTS` to a comma-separated list of verified provider domains (for example, `short.example,redirect.example`). These domains use the generic static-page and browser extractor, and every extracted destination still passes Xloop's public-host and direct-file verification checks. A host with a custom API, new page workflow, or consent/CAPTCHA requirement may need an individual adapter. Xloop does not manufacture CAPTCHA or Turnstile tokens.

## Render browser setup

The Render build runs the package `postinstall` hook (and `npm run install:chrome`) to install the Chrome version pinned by Puppeteer. Set `XLOOP_INSTALL_CHROME=1` on Render; local/Termux installs skip this large browser download by default. Set `PUPPETEER_CACHE_DIR=/opt/render/project/.puppeteer` in the Render service so the same browser cache is used at build and runtime, and `PUPPETEER_NO_SANDBOX=1` for the hosted Linux worker. The package-lock currently needs to be refreshed by `npm install`, so the Render build command uses `npm install --omit=dev` before installing Chrome.
