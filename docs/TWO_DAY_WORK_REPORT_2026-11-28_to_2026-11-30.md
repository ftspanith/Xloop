# Xloop Two-Day Work & Reference Report (28–29 Nov 2026)

**Report generated:** 30 November 2026 (`03:54 +05:30`)  
**Repository:** [ftspanith/Xloop](https://github.com/ftspanith/Xloop)  
**Base code commit covered (`main` HEAD at report time):** `a72ddc38`  
**Commits documented:** 32 commits across **28 Nov 2026** (`e7e44427` → `1c91f525`) and **29 Nov 2026** (`b4db6c46` → `a72ddc38`)  
**Latest verified test status:** **211 / 211 passed** (`0` failed, `0` skipped)

> This document is written as an easy future reference for what was fixed, where the logic lives, and which exact commands to run when operating or troubleshooting Xloop.

---

## 1. Quick Commands Cheat Sheet (Copy-Paste Ready)

> **Important Mac note:** If bare `node` fails with `zsh: command not found: node` (`exit code 127`), this machine currently has Node `v22.11.0` at `/tmp/node-v22.11.0-darwin-arm64/bin/node`. Export `PATH` in your terminal session first:
> ```bash
> export PATH="/tmp/node-v22.11.0-darwin-arm64/bin:$PATH"
> ```

| What you want to do | Command |
|---|---|
| **Refresh MongoDB `ExtractedLink` from already-scraped local exports + clean site import** *(~1 min, NO Telegram re-scrape)* | `node scrape-and-upload.js --account=both --upload-only --no-pipeline && node pipeline_full.js --from-mongodb --clean-catalogue` |
| **Rebuild site `Movie` catalogue only from current MongoDB `ExtractedLink`** *(wipes `Movie` only, keeps `ExtractedLink`)* | `node pipeline_full.js --from-mongodb --clean-catalogue` |
| **Full fresh scrape (Account 1 + Account 2) + upload + clean catalogue rebuild** *(hours)* | `node scrape-and-upload.js --mode=1 --account=both --no-pipeline && node pipeline_full.js --from-mongodb --clean-catalogue` |
| **Daily / new messages only (both accounts) + import** | `npm run scrape:both` *(or `node scrape-and-upload.js --mode=4 --account=both`)* |
| **Incremental MongoDB import (keep existing cards)** | `npm run import:db` (`node pipeline_full.js --from-mongodb`) |
| **Run full test suite** | `npm test` (`node --test tests/*.test.js test/*.test.js`) |
| **Check system / DB / link health** | `npm run health` / `npm run validate:filesize` / `npm run test:search` |
| **Manage Telegram Account 1 / 2 sessions & channels** | `npm run tg:verify`, `npm run tg:verify:acc2`, `npm run tg:channels`, `npm run tg:channels:acc2` |

---

## 2. Current Database & Code State (As Last Checked)

- **Main branch code (`a72ddc38`)** contains all parser, TMDB matcher, Add Content UI, real link finder, series/anime classifier, and file-size bitrate fixes.
- **Test suite:** All **211 / 211 tests pass** (`node --test tests/*.test.js test/*.test.js`).
- **MongoDB (`29 Nov 2026 18:15 +05:30` inspection):**
  - `ExtractedLink`: **`90,073`** documents preserved. Notice those docs came from the upload *before* commit `a72ddc38`, so `2,363` legacy `KB` bitrate sizes (e.g., *Gargi* `7395KB`, *Boy Kills World* `6.10Mb`) are still inside `ExtractedLink`.
  - `Movie` (public site catalogue): **`0`** documents (cleaned).
  - Running `node pipeline_full.js --from-mongodb --clean-catalogue` right away will safely strip fake `7395KB` / `6.10Mb` values (leaving body-only sizes blank). Running the `--upload-only` command in the table above first refreshes `ExtractedLink` in ~1 minute so *Gargi* gets `7.08GB`, *Boy Kills World* gets `4.71GB`, and recovered titles (*Opus*, *1923*, *Shinchan*, Japanese titles) all enter MongoDB cleanly.

---

## 3. Day 1 Summary — 28 November 2026 (`e7e44427` → `1c91f525`)

### A. Core Engine Upgrades, Health Checks & CI
- **`e7e44427`** — Upgraded title search, Telegram ingestion, and variant intelligence engines (`utils/tmdbSearch.js`, `utils/telegram-ingestion.js`, `utils/variant-intelligence.js`); added `utils/fileMetadata.js`, `scripts/health-check.js`, `scripts/test-title-search.js`, and `scripts/validate-filesize.js`.
- **`a505ccce`** — Guarded `closePlayerBtn?.addEventListener` in [public/js/watch.js](public/js/watch.js) against `null` in test environments.
- **`b0a68567`** — Added master CI workflow (`.github/workflows/ci.yml`) and upgraded `package.json` npm scripts (`scrape:*`, `upload:*`, `import:*`, `health`, `validate:filesize`, `test:*`).

### B. UI/UX v2, Search Improvements & Link Normalization UI
- **`aa5d7193`** — Mobile zoom viewport fixes across all public & admin HTML pages, search motion refinements in [public/css/style.css](public/css/style.css), and upgraded ranking/search behavior in [routes/search.js](routes/search.js).
- **`01e76c59`** — Added the **Normalize Links** management UI to [public/admin/dashboard.html](public/admin/dashboard.html).
- **`2efd8212`** — Removed distracting badge sweep animation, refined card transitions, and strengthened title detection.

### C. Dual-Account Telegram Scraping & Pipeline Sync
- **`f7bd3156`** — Synced the scraper → uploader → importer pipeline (`routes/scrape.js`, `routes/orchestrator.js`, `routes/import.js`, `scrape_api.js`, `scrape-and-upload.js`, `scripts/telegram-sync-upload.js`, `scripts/normalize-links.js`, `fix_existing_db.js`), backed by `tests/pipeline-sync.test.js`.
- **`753b0f46`** — Added interactive Telegram session creator/verifier (`scripts/create-telegram-session.js`) with Account 1 & Account 2 support.
- **`55e5b542` & `a885693a`** — Added per-account Telegram channel ID discovery/manager (`scripts/manage-telegram-channels.js`, `utils/telegramChannels.js`) and normalized unsigned `-100`-prefixed Telegram channel IDs.
- **`f70b30dc` & `1c91f525`** — Switched scraper child process launch in `scrape-and-upload.js` to `process.execPath`, optimized DB import speed in `pipeline_full.js`, and hardened Account 2 scraping in `scrape_api.js`.

### D. Filename Cleaner, Provider Allowlist & Parser v7+/v8
- **`e5a6f76d` & `f74ef952`** — Built the **Filename Cleaner + XLOOP JSON Generator** (`public/admin/cleaner.html`, `utils/filenameCleaner.js`), shared client cleaner helpers (`public/js/cleaner-autopaste.js`), and expanded video codec/source/variant detection (`utils/variant-intelligence.js`).
- **`ed525639` & `962a66d8`** — Classified `gdtot`, `extralink`, `neolinks`, and `gtlinks` strictly as `Shortlink` (not `GDFlix`), while approving **FilePress** (including `rt.filepress.baby`), **FileBee**, **DriveNext**, and **AppDrive** alongside **GDFlix** (`gdlink`), **HubCloud** (`drivehub`), and **TMBCloud**. Kept lookalikes, wrappers (`workers.dev`, `pages.dev`, `filesdl.in`), and unapproved hosts blocked.
- **`a9fe4e04`, `ffd46517`, `bbf0e2e0`, `d040dfe9`** — Rebuilt parser resilience across `28k+` Telegram messages (`utils/parser.js` + `tests/pipeline-accuracy.test.js`):
  - Fixed `Hhttps` URL typos and stripped MediaInfo/`PVT`/`AHA`/`Premium Direct Links` headers and website watermarks.
  - Removed destructive ALL-CAPS/CamelCase wildcard strippers, merged line-wrapped filenames, preserved `Mc`/`Mac` surnames, and blocked video resolutions like `1920x1080` from being mistaken for release years.

---

## 4. Day 2 Summary — 29 November 2026 (`b4db6c46` → `a72ddc38`)

### A. Unified Add Content UI, Dedup & Visual Polish
- **`b4db6c46`** — Prevented infinite reconnect loops on intentional pipeline disconnects (`pipeline_full.js`).
- **`59183db0`, `3308906c`, `731b14e2`** — Polished admin login (`public/admin/login.html`), added animated password visibility eye toggle, removed badge/backdrop clutter, and removed the inner rectangular focus outline inside the search pill (`public/search.html`, `public/css/style.css`).
- **`549004fe`, `edf35ce7`, `58ab77f9`** — Unified Add Content into [public/admin/add-movie.html](public/admin/add-movie.html) + [public/js/cleaner-autopaste.js](public/js/cleaner-autopaste.js) + [utils/nearTitleMatch.js](utils/nearTitleMatch.js):
  - Auto-detects Movie / Series / Anime, provides structured download link editing, removes raw JSON input, and merges duplicate entries by near-title or rotated download URL (`routes/movies.js`, `routes/import.js`).
  - Removed excess icons, unified dark-glass buttons, and minimized verbose explanatory text across the Add Content workflow (`public/admin/manager.html`, `public/css/style.css`).

### B. Multi-Content Splitting, Skipped Links & Batch Pairing (`dbdc0b58`)
- Fixed Telegram posts that contain **multiple different movies, series, or mixed sizes/types in one message**:
  - Updated `splitMultiTitleMessage`, `distributeUrlRunAcrossPendingFiles`, and `parseMessageBlock` in [utils/parser.js](utils/parser.js) so separate movies in one post split into distinct cards, while multi-quality variants/mirrors of the same release stay paired cleanly 1-to-1 with their correct filenames and sizes.
  - Synced multi-block parsing across `scrape_api.js`, `pipeline_full.js`, `routes/import.js`, and `fix_existing_db.js`.

### C. TMDB Matching Accuracy & Importer Grouping (`f69d9758`, `313c1b9a`)
- **`utils/tmdbSearch.js`**:
  - Added retry handling for transient `ECONNRESET` network drops during large batch imports.
  - Improved phonetic/transliteration keys (`toPhoneticKey`), sequel/Roman-numeral matching, South-Indian & Hindi vowel variants, parenthesized alt-title handling, and prefix-slice guards (resolving titles like **Aadarsha Kutumbam House No 47** and preventing short `Mr`/`Mrs` or cross-decade false hijacks).
- **`pipeline_full.js`, `routes/import.js`, `routes/orchestrator.js`**:
  - Used `normalizeTitleForMatch` canonical keys so punctuation/hyphen/spacing variants (e.g., *Adarsha Kutumbam House No 47 AK47* vs *Aadarsha Kutumbam...*) group together instead of creating split/missing cards.
  - Blocked subtitle/channel domains (`OpenSubtitles`, `Subscene`, etc.) and header junk from hijacking titles.

### D. Series / Movie / Show / Anime Detections, Junk Filtering & Real Link Finder (`8a2d9638`)
Audited against all **`83,115` unique raw messages** across both Telegram exports (`28,434` Account 1 + `55,483` Account 2):
1. **Series / Show / Anime Classification** (`utils/parser.js`, `pipeline_full.js`):
   - Added delimiter-tolerant detection for `SEASON:1`, `Season.2`, `Season-01`, `Season - 1+2+3`, `EP.01-94`, `S1940`, `Show:- ...`, `Mini Series`, `TV Series`, `All Episodes`, `Shinchan.E046...` (3-digit zero-padded episodes, ignoring UUID hex tokens like `-e745-`), and leading-year series (`1923.S01`).
   - Protected genuine films from false series classification: `Open Season 2` (`2008`), `Open Season 3` (`2010`), `Killing Season`, `Love Season`, `Hunting Season`, `S3` (`2017`), `Butcher Crossing` stay `movie`.
   - Separated **anime movies** (*Your Name*, *Spirited Away*, *Demon Slayer Infinity Castle*) so `isSeries` stays `false` and TMDB searches `/search/movie` instead of `/search/tv`; guarded English titles (*Call Me by Your Name*, *The Hit List*) against false anime matching; allowed TMDB-verified live-action results to override stale `anime` tags in `pipeline_full.js`.
2. **Real Title Recovery & Junk Removal** (`utils/parser.js`, `utils/telegram-ingestion.js`):
   - Preserved real releases previously dropped as codecs/generic words/kanji fragments: `Opus (2025)`, `Video (2026)`, `TEST (2025)`, `3 (2012)`, `Torrente (1998)`, `Hoichoi Unlimited (2018)`, `1923`, and full NFC Japanese titles (`マガディーラ 勇者転生`, `マッスル 踊る稲妻`, `ジュライー 放浪者`) while keeping broken fragments (`踊稲妻`) rejected.
   - Blocked non-movie spam: `.txt` account dumps (`Crunchyroll premium ... Account's ...txt`), PC game packs (`[Pre-Installed] Forza-Horizon`), `1.43 IMAX VERSION!!`, `GD PACK`, `MA WEBRIP`, `HUBCLOUD UPLINKS`, `#REQUESTED -DL`, `Season-06 Added`, and tagline headings.
3. **Real Link Finder** (`utils/telegram-ingestion.js`, `utils/parser.js`):
   - `normalizeTelegramUrl` strips trailing sentence/bracket punctuation (`]`, `.`, `)`).
   - `isJunkTelegramUrl` drops bare provider homepage links (`https://gdflix.dev/`, `https://gdlink.dev/`) with no path/query while keeping the 7-provider security allowlist unchanged (`Weird extracted URL shapes: 0` in the 83k export audit).
   - Recovered prefix/multi-line movie blocks (such as *Batman begins* and 2-line split *KGF - Chapter 1*) appearing before split anchors.

### E. File Size Extraction Fix — Stop Showing `KB` / `Mb` Bitrates for `GB` Files (`a72ddc38`)
- **Root bug fixed (matching the `Gargi · 4K · 7395KB` screenshot):**
  - `extractSize` (`utils/parser.js`) and `extractExactSize` (`utils/filenameCleaner.js`) used to grab bitrate numbers like `~7395Kb/s` (*Gargi*), `~6.10 Mb/s` (*Boy Kills World*), `~3.39 Mb/s` (*I Nobody*), `34.5 Mbps` (*Baahubali*), `448 kb-s` (*Boss*), and channel-glued `DDP.5.1.192Kb` → `1.192KB` (*Avatar*) ahead of real `[40.35GB]` / `[42.81GB]` / `Size : 7.08 GB` values, reducing false `KB` hits in the 83k dataset from **`2,444`** down to **`5`** (all 5 being genuine `.en` / `Subs.zip` subtitle packs).
  - Stripped URLs inside `extractSize` so random link hashes like `https://gdflix.dev/pack/9MBoJQsY9M` never parse as `9MB` (*Lassie*).
  - Updated `isMetadataLine`, `isSizeLine`, `resolveFileSizeNear`, and line-based quality lookup in `parseMessageBlock` so `┌ Video : ...` / `└ User : ...` and interleaved `https://t.me/...` lines never steal `├ Size : ... GB` onto `katb.in` links.
  - Added `sanitizeExtractedSize` (`utils/parser.js`) and wired it into `pipeline_full.js`, `routes/import.js`, `routes/orchestrator.js`, `routes/scrape.js`, and `utils/extractedLinkMerge.js` so stale `KB` / mixed-case `Mb` / sub-40MB bitrate sizes in MongoDB `ExtractedLink` are repaired automatically.

---

## 5. Future Case Troubleshooting Guide

| Symptom | Likely Cause | Fix / Command |
|---|---|---|
| `zsh: command not found: node` | `/tmp/node-v22.11.0-darwin-arm64/bin` not in `$PATH` | Run `export PATH="/tmp/node-v22.11.0-darwin-arm64/bin:$PATH"` first |
| Site shows old `7395KB` / `6.10Mb` or missing sizes | Old `ExtractedLink` docs in MongoDB were uploaded before `a72ddc38` | Run `node scrape-and-upload.js --account=both --upload-only --no-pipeline && node pipeline_full.js --from-mongodb --clean-catalogue` |
| Want to wipe **only website cards**, keep Telegram links | Never drop `ExtractedLink`; only wipe `Movie` | Run `node pipeline_full.js --from-mongodb --clean-catalogue` |
| TMDB skips or mismatches a newly posted South-Indian title | Test local search candidates & phonetic key first | Run `node scripts/test-title-search.js "Your Title"` |
| Check database / link integrity or suspicious file sizes | Stale or malformed link records | Run `npm run health` and `npm run validate:filesize` |
| Verify Account 1 or Account 2 Telegram login / channel IDs | Session expired or channel ID format changed (`-100...`) | Run `npm run tg:verify`, `npm run tg:verify:acc2`, or `npm run tg:channels:acc2` |

---

## 6. Key Files Modified Across 28–29 Nov 2026

- **Parsing, Ingestion & Search:** `utils/parser.js`, `utils/telegram-ingestion.js`, `utils/tmdbSearch.js`, `utils/nearTitleMatch.js`, `utils/filenameCleaner.js`, `utils/extractedLinkMerge.js`, `utils/variant-intelligence.js`, `utils/fileMetadata.js`, `utils/telegramChannels.js`
- **Scrapers, Importers & Maintenance Scripts:** `scrape-and-upload.js`, `scrape_api.js`, `pipeline_full.js`, `fix_existing_db.js`, `heal_db.js`, `scripts/create-telegram-session.js`, `scripts/manage-telegram-channels.js`, `scripts/normalize-links.js`, `scripts/health-check.js`, `scripts/test-title-search.js`, `scripts/validate-filesize.js`, `scripts/telegram-sync-upload.js`
- **Backend Routes & Frontend / Admin UI:** `server.js`, `routes/import.js`, `routes/orchestrator.js`, `routes/scrape.js`, `routes/movies.js`, `routes/search.js`, `public/admin/add-movie.html`, `public/admin/dashboard.html`, `public/admin/login.html`, `public/admin/manager.html`, `public/admin/cleaner.html`, `public/js/cleaner-autopaste.js`, `public/js/watch.js`, `public/css/style.css`, `public/search.html`
- **Test Suites & CI (211 passing tests):** `.github/workflows/ci.yml`, `tests/multi-content-and-skip-fixes.test.js`, `tests/tmdb-search-shared.test.js`, `tests/telegram-ingestion.test.js`, `tests/pipeline-accuracy.test.js`, `tests/extracted-link-merge.test.js`, `tests/filename-cleaner.test.js`, `tests/add-content-dedup.test.js`, `tests/admin-login-ui.test.js`, `tests/pipeline-sync.test.js`, `tests/telegram-channels.test.js`, `tests/telegram-session-script.test.js`
