# Scraper pipeline: source-by-source documentation

## Quick run: full pipeline copy-paste

Each command starts from the project root. The scripts read the repo-root `.env` (`--env-file=../.env` from `backend/`), which must hold `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
Steps 5.1, 5.2 and 5.9 also need the `claude` CLI installed.

```bash
# Step 1: Scrape raw data (all sources → per-source tables)
cd backend && node --env-file=../.env scripts/run-scrapers.js

# Step 1 (single source only):
cd backend && node --env-file=../.env scripts/run-scrapers.js --only czasomierzyk

# Step 2: Merge into scraper_all (cross-source dedup). Dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-merge.js
cd backend && node --env-file=../.env scripts/run-merge.js --apply

# Step 2.5: Dedup scraper_all. Dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-dedup.js
cd backend && node --env-file=../.env scripts/run-dedup.js --apply

# Step 3: Geocode missing voivodeships/coordinates. Dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-geocode.js
cd backend && node --env-file=../.env scripts/run-geocode.js --apply

# Step 4: Enrich flags (types, kids, distances from the name). Dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-enrich-flags.js
cd backend && node --env-file=../.env scripts/run-enrich-flags.js --apply

# Step 4.5: Normalize voivodeships, event types and distances. Dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-normalize.js
cd backend && node --env-file=../.env scripts/run-normalize.js --apply

### Steps 1 to 4.5 in one line, run from backend/
node --env-file=../.env scripts/run-scrapers.js && node --env-file=../.env scripts/run-merge.js --apply && node --env-file=../.env scripts/run-dedup.js --apply && node --env-file=../.env scripts/run-geocode.js --apply && node --env-file=../.env scripts/run-enrich-flags.js --apply && node --env-file=../.env scripts/run-normalize.js --apply
###

# Step 5: Enrich via the Python enricher (local LLM, the primary tool)
cd enricher && source .venv/bin/activate
docker compose up -d searxng  # SearXNG: the search fallback when BRAVE_SEARCH_API_KEY is unset
python -m enricher run --limit 5 --dry-run  # Test first
python -m enricher run  # Full run

# If the enricher hangs (e.g. stuck on LLM warm-up):
#   1. Ctrl+C to kill the native process
#   2. Kill any stale Docker enricher containers (scheduler may have launched one):
#        docker ps --filter name=enricher          # check
#        docker rm -f <container-id>               # kill it
#   3. The warm-up loads the enricher model and can wait for Ollama to swap out
#      another loaded model (~4 min for qwen2.5:72b). If such a model is loaded
#      and you don't want to wait, unload it first:
#        curl -s -X POST http://localhost:11434/api/generate \
#          -d '{"model":"qwen2.5:72b-instruct-q4_0","prompt":"","stream":false,"keep_alive":0}'
#      Then re-run. The warm-up will be instant.

# Step 5.1: Find missing source URLs via web search (Claude CLI).
# Locates ONLY registration_url + regulamin_url. No field extraction.
cd backend && node --env-file=../.env scripts/run-enrich-search.js --limit 5
cd backend && node --env-file=../.env scripts/run-enrich-search.js --apply

# Step 5.2: Extract fields from the regulamin (Claude CLI). Runs AFTER 5.1
# so it can read the regulamin_url that step found. Pulls distances, event types,
# is_kids, prices, deadline, location, voivodeship straight from the rules document.
# Picks up every un-mined row for a race still to come, whenever it last merged.
# It has no dry run: every run writes scraper_all.
cd backend && node --env-file=../.env scripts/run-enrich-from-regulamin.js

# Step 5.5: Re-run dedup, flags and normalize, because the AI steps can add
# duplicates and raw values
cd backend && node --env-file=../.env scripts/run-dedup.js --apply && node --env-file=../.env scripts/run-enrich-flags.js --apply && node --env-file=../.env scripts/run-normalize.js --apply

# Step 5.7: PZLA course atest. Reads the taddziek.pl register of certified courses
# into atest_register, matches it with each race's regulamin claim (step 5.2) and
# writes scraper_all.atest; prints a review list of what it did not write.
# See .claude/skills/calendar-pipeline/atest.md.
cd backend && node --env-file=../.env scripts/run-atest.js
cd backend && node --env-file=../.env scripts/run-atest.js --apply

# Step 5.9: Review what is about to publish. One agent per event that would
# publish without enough data, tracing the missing field down to the code that
# dropped it. Report-only by default; --apply lets the fix agents open and merge
# pull requests, then re-scrapes the sources they fixed.
# See .claude/skills/auditing-event-data/SKILL.md.
cd backend && node --env-file=../.env scripts/run-prepublish-review.js
cd backend && node --env-file=../.env scripts/run-prepublish-review.js --apply

# Step 6: Publish to calendar_events. Dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-publish.js
cd backend && node --env-file=../.env scripts/run-publish.js --apply

# Step 6.5: Approve complete pending events dated today or later (isReadyToAccept,
# not snoozed; exceptions in backend/src/lib/autoApprove.js). The rest stay in
# "Do przeglądu". Dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-auto-approve.js
cd backend && node --env-file=../.env scripts/run-auto-approve.js --apply

# Revert a publish run's INSERTS only (created pending rows). Dry run first, then --apply.
# Reads the logs/publish-<ts>.json run log; matches back by source+source_id.
# Only touches rows still in status='pending'. Admin-approved/rejected rows are skipped.
#   (no flag)            → most recent publish log (≈ today's run)
#   --log <file>         → a specific publish-<ts>.json
#   --since today|DATE   → every publish log on/after that UTC date
#   (default)            → DELETE the row (re-added on next publish, good for a clean re-run)
#   --reject             → set status='rejected' instead (permanent; never re-added)
cd backend && node --env-file=../.env scripts/run-revert-publish.js
cd backend && node --env-file=../.env scripts/run-revert-publish.js --apply

# Step 7: Publish the kalendarz manifest + OG images and the /listy manifest to Supabase
# Storage (buckets calendar-manifests, private, and calendar-og, public). Dry run first, then --apply.
# Needs SUPABASE_SERVICE_ROLE_KEY. --apply stamps public/data-version.json.
cd backend && node --env-file=../.env scripts/publish-event-pages.js
cd backend && node --env-file=../.env scripts/publish-event-pages.js --apply && node --env-file=../.env scripts/publish-landing-pages.js --apply
# Use --regen-og to regenerate ALL OG images (e.g. after changing the OG template)

# Step 8a: Local Postgres backup (race-timing data: events, participants, results, gate_events, …)
# Manual backup. --verbose streams progress; final `ls -lh` confirms size. The scheduled one is
# scripts/daily-backup.sh (daily at 11:00): it writes ~/backups/leszyrun-daily and ~/backups/leszyrun-supabase.
f=~/backups/leszyrun/leszyrun_$(date +%Y%m%d_%H%M).dump && \
  docker exec leszyrun-db-1 pg_dump -U leszyrun -d leszyrun --format=custom --verbose > "$f" && \
  ls -lh "$f"

# Step 8b: Supabase backup (calendar_events, scraper_*, event_secrets, checkins, …)
# One-time setup: add SUPABASE_DB_URL to /Users/derberg/Documents/GitHub/BeepBeep/.env.
# MUST be the Session pooler URL (port 5432). The Direct URL needs IPv6 (the container has none),
# and the Transaction pooler (port 6543) breaks pg_dump (no session features).
# Get it from Supabase Dashboard → green "Connect" button → "Session pooler" tab. Format:
#   SUPABASE_DB_URL=postgresql://postgres.<ref>:<password>@aws-1-<region>.pooler.supabase.com:5432/postgres
# Password is passed via PGPASSWORD (not embedded in URL flags) to avoid URL-encoding pitfalls.
mkdir -p ~/backups/leszyrun && \
  f=~/backups/leszyrun/supabase_$(date +%Y%m%d_%H%M).dump && \
  set -a && source /Users/derberg/Documents/GitHub/BeepBeep/.env && set +a && \
  PGPASSWORD=$(python3 -c "
import re, urllib.parse, os
url = os.environ.get('SUPABASE_DB_URL', '')
m = re.search(r'://[^:]+:([^@]+)@', url)
if not m: raise SystemExit('no password in SUPABASE_DB_URL')
print(urllib.parse.unquote(m.group(1)), end='')
") && \
  [ -n "$PGPASSWORD" ] || { echo "ERROR: couldn't extract password from SUPABASE_DB_URL" >&2; false; } && \
  docker run --rm -e PGPASSWORD="$PGPASSWORD" postgres:17 \
    pg_dump --host=aws-1-eu-west-1.pooler.supabase.com --port=5432 \
            --username=postgres.kojoxazlnxncrpxmnxiq --dbname=postgres \
            --format=custom --verbose --no-owner --no-privileges > "$f" && \
  ls -lh "$f"
```

After publishing, review the new events that stayed pending in the leszy.run admin (`leszy-admin/`, http://127.0.0.1:3003): `/calendar-events` → "Do przeglądu" tab.
After step 7, commit `public/data-version.json`: that commit deploys the site, and the Vercel build downloads the manifests from Storage (`public/scripts/fetch-manifests.js`). The manifests and images are no longer in git.

## Run logs

The scripts below write a JSON summary to disk, so you can see what happened in past runs and which failures are persistent and which are new. `run-scrapers.js` (which has no `--apply`) and `run-auto-approve.js` write one on every run, the others only with `--apply`.

| Script | Log location |
|---|---|
| `run-scrapers.js` | `backend/logs/scrapers-<ts>.json` |
| `run-merge.js` | `backend/logs/merge-<ts>.json` |
| `run-dedup.js` | `backend/logs/dedup-<ts>.json` |
| `run-geocode.js` | `backend/logs/geocode-<ts>.json` |
| `run-enrich-flags.js` | `backend/logs/enrich-flags-<ts>.json` |
| `run-normalize.js` | `backend/logs/normalize-<ts>.json` |
| `run-enrich-search.js` | `backend/logs/enrich-search-<ts>.json` |
| `run-atest.js` | `backend/logs/atest-<ts>.json` |
| `run-publish.js` | `backend/logs/publish-<ts>.json` |
| `run-auto-approve.js` | `backend/logs/auto-approve-<ts>.json` |
| `run-revert-publish.js` | `backend/logs/revert-publish-<ts>.json` |
| `publish-event-pages.js` | `backend/logs/publish-event-pages-<ts>.json` |
| `python -m enricher run` | `enricher/logs/run-<ts>.jsonl` (per-event JSONL) |
| `python -m enricher sync` | `enricher/logs/sync-<ts>.json` |
| `python -m enricher audit` | `enricher/logs/audit-<ts>.jsonl` |

`run-geocode.js` also compares failures against the previous run's log and tags each as `[NEW]` or `[PERSISTENT]`. It skips events that are already `rejected` in `calendar_events` (unless `--include-rejected`), so previously rejected events don't keep showing up as failures.

Quick inspection:
```bash
ls -t backend/logs | head -10                 # latest runs
jq '.failures' backend/logs/geocode-*.json    # all failure histories
```

## Restoring from backup

Backups produced by Step 8 are PostgreSQL custom-format dumps. The cleanest restore pattern is `docker run --rm postgres:17` with `~/backups/leszyrun` volume-mounted to `/dumps`, so the container can read the file by name. Both steps below follow that pattern. To restore a dump from `scripts/daily-backup.sh`, mount `~/backups/leszyrun-daily` or `~/backups/leszyrun-supabase` instead.

### Restore the local Postgres dump (Step 8a)

Step 8a dumps are produced by leszyrun-db-1 (Postgres 16). To restore them, use a Postgres 16 client container: the same major version is required.

```bash
# Inspect the dump's table-of-contents first (read-only, no changes)
docker run --rm -v ~/backups/leszyrun:/dumps:ro postgres:16 \
  pg_restore -l /dumps/leszyrun_<TIMESTAMP>.dump | less

# Pull the local DB password from docker-compose.yml so we don't hardcode it
LOCAL_PG_PASSWORD=$(grep -E '^\s*POSTGRES_PASSWORD:' /Users/derberg/Documents/GitHub/BeepBeep/docker-compose.yml | head -1 | sed -E 's/.*POSTGRES_PASSWORD:\s*//; s/\s*$//; s/"//g')

# Full restore. DESTRUCTIVE: drops every table in the local DB before reloading.
# A sibling container joins the leszyrun_default network so it can reach leszyrun-db-1 as host "db".
docker run --rm --network=leszyrun_default \
  -v ~/backups/leszyrun:/dumps:ro \
  -e PGPASSWORD="$LOCAL_PG_PASSWORD" postgres:16 \
  pg_restore --host=db --port=5432 --username=leszyrun --dbname=leszyrun \
             --clean --if-exists --no-owner --no-privileges --verbose \
             /dumps/leszyrun_<TIMESTAMP>.dump
```

Notes on the restore:
- `--network=leszyrun_default` joins the docker-compose network so the sibling container can resolve `db` to `leszyrun-db-1`. Verify with `docker network ls | grep leszyrun` if it ever differs.
- The compose file lives at the project root and defines `POSTGRES_PASSWORD`. The snippet above pulls it.

Single-table restore (e.g. accidentally-truncated `results`):

```bash
LOCAL_PG_PASSWORD=$(grep -E '^\s*POSTGRES_PASSWORD:' /Users/derberg/Documents/GitHub/BeepBeep/docker-compose.yml | head -1 | sed -E 's/.*POSTGRES_PASSWORD:\s*//; s/\s*$//; s/"//g')

docker run --rm --network=leszyrun_default \
  -v ~/backups/leszyrun:/dumps:ro \
  -e PGPASSWORD="$LOCAL_PG_PASSWORD" postgres:16 \
  pg_restore --host=db --port=5432 --username=leszyrun --dbname=leszyrun \
             --table=results --data-only --verbose \
             /dumps/leszyrun_<TIMESTAMP>.dump
```

### Restore the Supabase dump (Step 8b)

The Supabase dump contains the full database: the `public` schema (calendar_events, all scraper_*, event_secrets, geocode_cache, dismissed_duplicates, etc.) plus the Supabase-internal schemas (`auth`, `storage`, `realtime`, `extensions`, `vault`, …). The internal schemas reference Supabase-specific roles (`supabase_admin`, `authenticator`, …) that don't exist in vanilla Postgres, so some errors during restore are normal. Table data in `public` still loads.

A) Inspect the dump locally (safe, no production touched). Load it into a throwaway Postgres 17 container so you can run SELECTs against it:

```bash
# Start a temporary Postgres 17 with the dump volume-mounted
docker run -d --name supabase-restore-tmp \
  -e POSTGRES_PASSWORD=tmp -e POSTGRES_DB=supabase_restore \
  -v ~/backups/leszyrun:/dumps:ro -p 5433:5432 postgres:17

# Wait for it to be ready
until docker exec supabase-restore-tmp pg_isready -U postgres; do sleep 1; done

# Restore, limited to the public schema to skip the failing internal-schema objects.
# Some errors will still print (extensions, missing roles); ignore unless data tables fail.
docker exec supabase-restore-tmp pg_restore \
  -U postgres -d supabase_restore \
  -n public --no-owner --no-privileges --verbose \
  /dumps/supabase_<TIMESTAMP>.dump

# Query: confirm the tables loaded
docker exec -it supabase-restore-tmp \
  psql -U postgres -d supabase_restore \
       -c "SELECT COUNT(*) AS calendar_events FROM calendar_events;"

# Tear down when done
docker rm -f supabase-restore-tmp
```

B) Restore back into Supabase production. This is destructive, so do it only as a last resort. Supabase has built-in Point-in-Time Recovery (Dashboard → Database → Backups), which is safer for full restores. A manual `pg_restore` into Supabase often leaves orphaned grants and RLS policies, because the dump was taken with `--no-owner --no-privileges`.

```bash
# DESTRUCTIVE: overwrites every table in the Supabase 'public' schema.
# Strongly consider PITR via the Supabase Dashboard instead.
set -a && source /Users/derberg/Documents/GitHub/BeepBeep/.env && set +a && \
  PGPASSWORD=$(python3 -c "
import re, urllib.parse, os
url = os.environ.get('SUPABASE_DB_URL', '')
m = re.search(r'://[^:]+:([^@]+)@', url)
if not m: raise SystemExit('no password in SUPABASE_DB_URL')
print(urllib.parse.unquote(m.group(1)), end='')
") && \
  docker run --rm -e PGPASSWORD="$PGPASSWORD" \
    -v ~/backups/leszyrun:/dumps:ro postgres:17 \
    pg_restore --host=aws-1-eu-west-1.pooler.supabase.com --port=5432 \
               --username=postgres.kojoxazlnxncrpxmnxiq --dbname=postgres \
               -n public --clean --if-exists \
               --no-owner --no-privileges --verbose \
               /dumps/supabase_<TIMESTAMP>.dump
```

Single-table restore to Supabase (much less destructive, reloads just one table):

```bash
# Replaces just calendar_events. Drops the table first, then reloads its data.
# Use this for surgical recovery rather than a full restore.
set -a && source /Users/derberg/Documents/GitHub/BeepBeep/.env && set +a && \
  PGPASSWORD=$(python3 -c "
import re, urllib.parse, os
url = os.environ.get('SUPABASE_DB_URL', '')
m = re.search(r'://[^:]+:([^@]+)@', url)
if not m: raise SystemExit('no password in SUPABASE_DB_URL')
print(urllib.parse.unquote(m.group(1)), end='')
") && \
  docker run --rm -e PGPASSWORD="$PGPASSWORD" \
    -v ~/backups/leszyrun:/dumps:ro postgres:17 \
    pg_restore --host=aws-1-eu-west-1.pooler.supabase.com --port=5432 \
               --username=postgres.kojoxazlnxncrpxmnxiq --dbname=postgres \
               --table=calendar_events --clean --if-exists \
               --no-owner --no-privileges --verbose \
               /dumps/supabase_<TIMESTAMP>.dump
```

### General tips

- List a dump's TOC: `docker run --rm -v ~/backups/leszyrun:/d postgres:17 pg_restore -l /d/<file>.dump | less` shows every TABLE, INDEX, SEQUENCE and other object inside.
- Data-only restore (skip schema): add `--data-only`, for when the schema is already correct.
- Schema-only restore: add `--schema-only`, to inspect structure without loading data.
- Selective restore via a TOC list: `pg_restore -l <file> > toc.list`, edit it (comment out unwanted lines with `;`), then `pg_restore -L toc.list <file>`.
- Limit to the public schema: add `-n public`. This skips the Supabase-internal schemas that fail with permission errors.

## Running the pipeline (detailed)

All commands run from the project root and need `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the repo-root `.env`.
The backend scripts need no running backend server and no Docker: they talk to Supabase directly.

### Step 1: Scrape raw data

Fetches events from every source and stores them in per-source tables (`scraper_dostartu`, `scraper_timekeeper`, etc.).

```bash
cd backend && node --env-file=../.env scripts/run-scrapers.js

# Force re-scrape specific sources (clears their table first)
cd backend && node --env-file=../.env scripts/run-scrapers.js --force dostartu
cd backend && node --env-file=../.env scripts/run-scrapers.js --force dostartu,elektronicznezapisy
```

### Step 2: Dedup and merge into `scraper_all`

Reads the raw rows not merged yet (`merged_at IS NULL`), deduplicates them across sources, and merges them into `scraper_all` with priority-based field resolution. Sources are merged in priority order, so dostartu data wins over all others.

Priority comes from `SOURCE_PRIORITY` in `backend/src/scrapers/dedup.js`, where a lower number wins: dostartu (1) > the timing-company sources at 3 (timekeeper, lumisport, protiming24, bgtimesport, rajsportactive, kepasport, inessport, foxter, herkules, zapisyvaldano, pomiaryczasu, pifsport, egepard, timesport, plustiming, chronotex, raxero, botaniczna5, ststiming, ultimasport, catchtime, zapisyinfo, etiming) > elektronicznezapisy, zapisyonline (4) > supersport (5) > zmierzymyczas, biegiwlkp (6) > datasport (7) > b4sport, raatiming, sporttime, wbtiming, czasomierzyk, aleczas, maratonczykpomiarczasu, timing4u, biegnijmy, motivato, biegigorskie (8) > maratonypolskie (9) > superczas (10).

```bash
cd backend && node --env-file=../.env scripts/run-merge.js
cd backend && node --env-file=../.env scripts/run-merge.js --apply
```

After this, review `scraper_all` in Supabase to check data quality before going on.

### Step 3: Fill missing voivodeships

Fills `voivodeship` and `lat`/`lng` on `scraper_all` rows that lack either. Rows whose `calendar_events` record is rejected are skipped unless you pass `--include-rejected`. A row that already has coordinates gets its voivodeship from the city map, then from a reverse geocode of its own coordinates. Any other row asks Nominatim (rate-limited to one request per 1.1 s, answers cached in `geocode_cache`), retries with the first word of the city, and falls back to the city map for the voivodeship. A name that matches settlements in several voivodeships gets no answer unless Nominatim ranks one far above the rest (`importance` margin 0.1: Szczecin answers, Chwałowice does not). A cached answer is returned before that check, so entries cached before it can be wrong: `scripts/recheck-geocode-cache.js` re-asks Nominatim for every cached name and lists the ambiguous and moved ones with the future rows that carry them (dry run by default; `--apply` deletes only the moved cache rows, and an ambiguous one is deleted by hand once proven wrong). `--recheck` re-derives the voivodeship of rows that already have one, report-only unless `--apply` is also passed.

```bash
cd backend && node --env-file=../.env scripts/run-geocode.js
```

Output: `G` = Nominatim answer with coordinates, `.` = voivodeship filled without new coordinates (city map, reverse geocode, or a Nominatim answer without coordinates). Rows it cannot resolve are listed at the end, each tagged `[NEW]` or `[PERSISTENT]`.

### Step 4: Enrich flags (types, kids, distances)

Enriches `scraper_all` rows merged today (`--all` takes every row) from event name keywords:
- Event types: classifies from the name when the row has no type yet (górski, nocny, ocr, nordic walking, ultra, charytatywny, uliczny; a kids-only race never gets górski). Adds `charytatywny` to rows that already have types, and `ultra` when any distance is over 50 km.
- Distances: extracts from the name when missing (półmaraton → 21.1 km, maraton → 42.2 km, dycha/dyszka/dziesiątka → 10 km, piątka → 5 km, explicit N km, and N h / N-godzinny when nothing else matched).
- Kids flag: sets `is_kids=true` when any distance is 1 km (1000 m) or less, or the name carries a kids keyword (dzieci, kids, junior, młodzież, przedszkolak, fun run, …).

```bash
cd backend && node --env-file=../.env scripts/run-enrich-flags.js
```

Output: one line per changed row (`WOULD` in a dry run, `✓` with `--apply`) listing the types, `is_kids` and distances it sets.

### Step 4.5: Normalize voivodeships, event types and distances

Normalizes `scraper_all` data before the AI enrichment steps, so the LLM sees clean type names instead of raw scraper values.
- Voivodeship → Title-Case (`dolnośląskie` → `Dolnośląskie`, `Śląsk` → `Śląskie`). An unknown value is logged and left alone.
- Event types: merges `event_type` (dostartu) and `event_types` (scrapers that emit an array) into one normalized `event_types` array, then clears `event_type`.
- Distances: canonical unit and spacing (`normalizeDistances` in `backend/scripts/lib/distances.js`).

Type mapping:
| Raw | Normalized |
|-----|-----------|
| `trail`, `Górski`, `przełajowy`, `Przełaj/Cross`, `przełaj`, `cross` | `trail` |
| `Uliczny` | `uliczny` |
| `NW`, `nordic`, `nordic-walking` | `nordic walking` |
| `Z przeszkodami`, `ocr` | `ocr` |
| `Charytatywny` | `charytatywny` |
| `nocny` | `nocny` |
| `ultra` | `ultra` |
| `Na orientację` | `na orientację` |
| `dzieci` | `dzieci` |
| `bieg`, `Inny` | dropped (generic) |

```bash
cd backend && node --env-file=../.env scripts/run-normalize.js
```

Output: one line per changed row (`WOULD` in a dry run, `✓` with `--apply`) with the voivodeship, types and distances before and after.

### Step 5: Enrich via the Python enricher (local LLM, recommended)

The primary enrichment tool. It uses local Ollama (qwen3.6:27b), Brave Search (SearXNG when `BRAVE_SEARCH_API_KEY` is unset), Crawl4AI and pypdf for PDF extraction. It costs nothing to run. By default it processes un-enriched rows for races dated today or later. It also re-reads an enriched row whose pending or active calendar event still misses a required field, once the last enrichment is 7 days old (`select_rechecks()` in `enricher/enricher/pipeline.py`). `--incomplete` re-reads only enriched rows still missing an enrichable field, and `--force` re-reads every enriched row.

```bash
cd enricher && source .venv/bin/activate

# Start SearXNG (the search fallback when BRAVE_SEARCH_API_KEY is unset)
docker compose up -d searxng

# Dry-run first 5 events
python -m enricher run --limit 5 --dry-run

# Process all un-enriched future events
python -m enricher run

# Force re-enrich already-processed events (e.g., after fixing bugs)
python -m enricher run --force --limit 10
```

What it fills:
- `registration_url`: the LLM extracts it from page content, with a search as fallback.
- `regulamin_url`: the LLM extracts it from page content or PDF links, with a search as fallback.
- `website`: only an empty one, from a verified registration search hit that is a site root (never a platform or aggregator).
- `distances`: from regulamin PDFs (via pypdf), registration pages or website content (crawled via Crawl4AI). An empty field is filled from any of them; a longer list replaces the scraper's only when it came from a regulamin.
- `event_types`: `[trail, uliczny, nocny, ocr, nordic walking, ultra, charytatywny]`, written only when the enricher read a regulamin.
- `price_from` / `price_to`: entry fees in PLN ("opłata startowa" is the fee it looks for).
- `registration_deadline`: from the regulamin or the registration page (YYYY-MM-DD), kept only when it falls on the race day or up to 120 days before it.
- `voivodeship`: only fills an empty one, never overwrites the scraper's geocoded value.
- `is_kids`: true if any distance is ≤ 1 km or a dedicated children's race or category exists.

Performance: about 2 min per event.

See [enricher/README.md](../enricher/README.md) for full documentation.

### Step 5.1: Find missing source URLs via web search (Claude CLI)

Locates the two source-of-truth URLs, `registration_url` and `regulamin_url`, and nothing else. It extracts no fields: distances, prices, types and the deadline stay as they are. Organizer websites are not searched. Whatever regulamin this step finds is what Step 5.2 then reads.

```bash
# Dry-run first 5 events
cd backend && node --env-file=../.env scripts/run-enrich-search.js --limit 5

# Apply results to DB (writes only registration_url / regulamin_url)
cd backend && node --env-file=../.env scripts/run-enrich-search.js --apply
```

Requires the `claude` CLI installed locally. Uses `--model sonnet` with web search, and waits 2 s after each Claude call. Before searching, it tries three free ways to get a regulamin: dostartu's `statute_files` address, a my.raceresult.com "Regulamin" tab, and a file linked from the known registration page.

By default it takes `scraper_all` rows merged today (`--merged-since <YYYY-MM-DD>` moves the start, `--pending-only` and `--all-incomplete` widen the scope), for races not yet run, never searched before (`enriched_search_at` is empty), and missing `registration_url` or `regulamin_url`. Rows that already have both are skipped.

### Step 5.2: Extract fields from the regulamin (Claude CLI)

The specialized field extractor. Reads each event's `regulamin_url` and pulls distances, event types, is_kids, price_from/price_to, registration_deadline, location and voivodeship straight from the rules. Distances replace the scraper's value (the regulamin is authoritative), except when the regulamin's set only drops distances the scraper had (`dropsDistances()` in `backend/scripts/lib/distances.js`). Event types from the regulamin replace the scraper's, except that when the regulamin drops a trail, ocr, charytatywny or nordic walking type the scraper had, the two sets are merged instead (`mergeEventTypes()`). Run it after Step 5.1 so the regulamin URLs it found are available.

The `regulamin_url` does not have to be a PDF. `acquireRegulamin()` accepts PDF, `.docx`, a plain HTML page, and a public Google Drive folder or file (a folder of per-distance regulamins is downloaded in full, each file extracted, and the text concatenated). PDFs are read natively by Claude; `.docx` is converted with `textutil`, HTML with cheerio (`htmlToText`; `textutil` dropped most of some pages), Drive PDFs with `pdftotext`, and a my.raceresult.com tab is read from its `/config`. A document that is not a regulamin is never kept: `huntRegulamin()` looks two clicks around it for the one that is (it must state the race's date) and replaces the URL, or the URL is cleared.

```bash
cd backend && node --env-file=../.env scripts/run-enrich-from-regulamin.js
cd backend && node --env-file=../.env scripts/run-enrich-from-regulamin.js --limit 20
```

The step selects every row that has a `regulamin_url`, has never been mined
(`enriched_regulamin_at IS NULL`) and belongs to a race that has not happened yet,
soonest race first. It does not gate on `merged_at`, because nothing schedules this
step: it runs when you run it, and a merge-day scope abandons every row you do not
mine that same day. On 2026-09-29 that had left 124 future rows from 17 sources
un-mined, the oldest merged six months earlier.

`--limit <n>` bounds a catch-up run. `--merged-since <YYYY-MM-DD>` narrows the
selection to rows merged on or after that date, for when you want only the rows a
particular merge produced. `--all` also drops the event-date floor and mines
races that have already happened, which was 1465 rows against 124 for the default, so
pair it with `--limit`. `--only <source>:<source_id>` (repeatable) mines exactly those
rows, whatever their date and `enriched_regulamin_at`.

Requires the `claude` CLI installed locally (plus `textutil` and `pdftotext`; `textutil` ships with macOS). Uses `--model haiku` against the acquired document. It complements the Python enricher (Step 5) rather than replacing it. The enricher remains the primary, cost-free tool, and reads `.docx` files and Google Drive folders too, via `enricher/enricher/steps/docs.py`.

### Step 5.5: Dedup scraper_all

Finds duplicate rows within `scraper_all` (same date + similar name / same city, and no conflicting kids, distance or style tags) and merges each pair. Two rows of one date with the same dostartu sign-up number (`…-v<id>`) merge whatever their names and towns say, unless they conflict outright: a kids race, another stated distance, edition or style (`mergesBySignup`). The older row (by `created_at`, source priority breaking a tie) is kept and the newer one deleted. The loser's source links are added to the winner, and empty fields on the winner are backfilled from the loser.

```bash
# Dry-run (default): shows all matches, changes nothing
cd backend && node --env-file=../.env scripts/run-dedup.js

# Apply: merges winners, deletes losers
cd backend && node --env-file=../.env scripts/run-dedup.js --apply
```

Output: each pair shows its Jaccard (`j=`) and Levenshtein (`l=`) scores, whether the cities match, the kept and deleted row with their sources, and which fields the merge would copy. A "Possible duplicates — NOT merged" list follows, for the admin "Duplikaty" tab. With `--apply`, `M` marks each merged pair.

### Step 6: Publish to `calendar_events`

Pushes `scraper_all` rows into the public `calendar_events` table. No normalization needed: the data is already clean from the previous steps.

- A row is matched to an existing `calendar_events` row by `source`+`source_id` (its own record or any entry in `source_links`). A rejected row is never touched. A `scraper_all` row with both a rejected and a live source updates the live event (`resolveRow`); one with only rejected sources is skipped.
- A matched row is updated field by field (`buildUpdateRow` in `src/scrapers/index.js`): `registration_url`, `website`, location, voivodeship, coordinates and the deadline only fill empty fields; `regulamin_url`, prices and `atest` follow the row's own record; distances and `event_type` only grow. `locked_fields` is always respected.
- The date moves when the race moved (`src/lib/publishDateMove.js`). A matched row takes its scraper_all row's new date only if: `date` is in neither `locked_fields` nor `community_locked_fields`; the row is not rejected or cancelled; the scraper_all row carries the record the CE row was published from (its primary `source`+`source_id`), not just a link stitched on by a name match; every scraper_all row matched to that CE row agrees on the date; the new date is not in the past (Warsaw); a row whose date has passed moves only up to 183 days later (a postponement; a year on is the next edition of a source that reuses its ids, and the past row is history); and no other CE row on the new date fuzzy-matches it, pending rows included (that would be two rows of one race; inserts still compare only with active, rejected and cancelled rows). The registration deadline follows a move: the scraper_all row's deadline when it is on or before the new date, otherwise none, unless `registration_deadline` is locked. Every move, made or refused with its reason, and the deadline change are listed in the "Date moves" section of the report and in the run log's `date_moves`.
- A moved date changes the row's `/kalendarz/<name>-<date>` address. `publish-event-pages.js` keeps every address an event had in its manifest entry (`former_slugs`, matched by event id against the published manifest and carried forward), and `generate-event-pages.js` writes a redirect stub at each (canonical + meta refresh + JS, like a renamed club's), so run `publish-event-pages.js --apply` after a publish that moved rows.
- Known limitation: the dry run does not refresh its in-memory copy of an updated row, so a second scraper_all row matched to the same CE row can be reported as writing the same values again; `--apply` writes them once. A moved row is re-filed under its new date in both modes.
- Unmatched rows that fuzzy-match a live CE row on the same date (similar name, same city) are skipped and stitched into its `source_links`.
- New rows get `status = 'pending'`. `run-auto-approve.js` (step 6.5) approves the complete ones; the rest wait for an admin in "Do przeglądu" before they appear on the public kalendarz.
- Duplicates that slip through are caught by the Duplikaty tab in the admin calendar view (`/calendar-events`).

```bash
cd backend && node --env-file=../.env scripts/run-publish.js
```

## Supabase `calendar_events` table schema

Built from `supabase/migrations/20260717053838_remote_schema.sql` and the later migrations that add columns.

| Column | Type | Nullable | Default | Notes |
|--------|------|----------|---------|-------|
| id | uuid | NO | gen_random_uuid() | PK |
| name | text | NO | | Event name |
| date | date | NO | | Start date |
| location | text | YES | | City or venue |
| voivodeship | text | YES | | Polish region |
| lat | numeric(9,6) | YES | | Latitude |
| lng | numeric(9,6) | YES | | Longitude |
| event_type | text[] | YES | | Normalized types (`trail`, `uliczny`, `nocny`, `ocr`, `nordic walking`, `ultra`, `charytatywny`, `na orientację`), plus `dzieci` when the scraper_all row has `is_kids` |
| distances | text[] | YES | | `["5 km", "10 km", "21.1 km"]` or `["4h", "6h"]` |
| distances_copied_from | uuid | YES | | Set when the distances were copied from the previous edition's row |
| registration_url | text | YES | | Link to sign up |
| regulamin_url | text | YES | | Rules document |
| registration_deadline | date | YES | | |
| price_from | integer | YES | | PLN |
| price_to | integer | YES | | PLN |
| website | text | YES | | Official event site |
| atest | jsonb | YES | | PZLA course atest, from `scraper_all.atest` |
| source | text | NO | | Scraper name |
| source_url | text | YES | | Source page URL |
| source_id | text | YES | | ID within that source |
| source_links | jsonb | YES | '[]' | Other sources' records merged into this row |
| leszyrun_event_id | uuid | YES | | Links to local events table |
| status | text | YES | 'pending' | `pending` / `active` / `rejected` / `cancelled` |
| snoozed_at | timestamptz | YES | | Set by PÓŹNIEJ in "Do przeglądu" |
| locked_fields | text[] | NO | '{}' | Fields an admin edit or an accepted user report changed; the pipeline does not overwrite them |
| community_locked_fields | text[] | NO | '{}' | Read by run-publish for `name`, `date`, `regulamin_url` and distances only (the other fields check `locked_fields` alone); no code in the repo writes it |
| submitted_by | uuid | YES | | Community submitter (FK to `profiles`) |
| last_verified_at | timestamptz | YES | now() | Set by run-publish when it inserts or updates the row |
| scraped_at | timestamptz | YES | now() | First scrape |
| updated_at | timestamptz | YES | now() | Last modification |
| created_at | timestamptz | YES | now() | Row creation |
| enriched_at | timestamptz | YES | | LLM enrichment timestamp |

## Source tables (Supabase)

Each scraper writes raw data into its own table. These are the raw scraper outputs, with no normalization and no dedup. Every table below also has a `merged_at` column, which the merge step sets; `source_id` has a unique index.

### `scraper_maratonypolskie`
| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | date | NOT NULL |
| location | text | City from listing |
| distances | text | Distance(s) from the listing's city cell (e.g., "21.097 km, 5 km") |
| source_id | text | UNIQUE, code param or name-date |
| source_url | text | The listing (search) URL |
| scraped_at | timestamptz | |

### `scraper_datasport`
| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | date | NOT NULL |
| location | text | From listing |
| distances | text | From h4 headings (e.g., "10 km, 5 km") or the stats JSON |
| registration_url | text | The liveds.datasport.pl `/queue/?redirect_url=…` sign-up link |
| regulamin_url | text | PDF link |
| price_from, price_to | numeric | Lowest and highest fee of the first fee table under each heading |
| registration_deadline | date | End of the last fee tier; empty when a tier ends after the race |
| source_id | text | UNIQUE, zawody number |
| source_url | text | Per-event detail page |
| scraped_at | timestamptz | |

### `scraper_elektronicznezapisy`
| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | date | NOT NULL |
| location | text | From detail page |
| distances | text | From Cennik pricing section, else the description |
| registration_url | text | Signup link |
| regulamin_urls | text[] | Event-specific download links |
| regulamin_url | text | From dostartu API enrichment |
| price_from / price_to | integer | From the Cennik prices, else dostartu API enrichment |
| registration_deadline | date | "Zamknięcie rejestracji" on the detail page, else dostartu API enrichment |
| is_kids | boolean | Default false |
| website | text | From dostartu API enrichment |
| lat / lng | numeric | From dostartu API enrichment |
| external_website | text | From description content or the signup page |
| known_source_link | text | If external link is a known source domain |
| source_id | text | UNIQUE, event number |
| source_url | text | |
| scraped_at | timestamptz | |

### `scraper_biegiwpolsce`
No longer written: the scraper was removed on 2026-11-04 (see Source 4). The table and its rows stay.

| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | date | NOT NULL |
| location | text | City from detail page |
| voivodeship | text | From detail page |
| distances | text | Extracted from tags: `5 km`, `10 km`, `21.1 km`, `42.2 km`, `ultra` |
| registration_url | text | Zapisy button link |
| regulamin_url | text | Regulamin button link (PDF or page) |
| event_types | text[] | Pure types only (e.g. `Przełaj/Cross`, `Uliczny`, `Górski`), with distance and kids tags split out |
| is_kids | boolean | NOT NULL, default false. True when tagged `Dla dzieci` |
| known_source_link | text | If reg URL is a known source domain |
| source_id | text | UNIQUE, URL slug |
| source_url | text | Per-event detail page URL |
| scraped_at | timestamptz | |

### `scraper_dostartu`
| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | date | NOT NULL |
| end_date | date | Column exists, but the scraper does not write it: the API's `endDate` was null on all 800 competitions read on 2026-12-20 |
| location | text | From API |
| lat | numeric | From API |
| lng | numeric | From API |
| distances | text | From classifications API (see distance formats below) |
| event_type | text | Mapped from numeric type |
| registration_url | text | dostartu permalink |
| regulamin_url | text | statuteLinkPl, else statuteFilePl; either can be a bare `statute_files/<id>_pl.pdf` path, which `statuteUrl()` prefixes with `https://dostartu.pl/` |
| website | text | websitePl (the organizer's site) |
| price_from / price_to | numeric | Min and max adult price tier; 0 when every classification is free |
| registration_deadline | date | Latest price tier end, else provisionTime, else endDate |
| is_kids | boolean | NOT NULL, default false. True when all classifications are kids-only |
| source_id | text | UNIQUE, API id |
| source_url | text | dostartu permalink (`/permalink-v{id}`) |
| scraped_at | timestamptz | |

### `scraper_timekeeper`
| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | text | NOT NULL, `YYYY-MM-DD` |
| location | text | City from detail page |
| distances | text | Always empty: the site states no distance (see Source 6) |
| registration_url | text | Detail page URL on timekeeper.pl |
| regulamin_url | text | PDF download link (`/download/{id}`) |
| website | text | Organizer website from sidebar |
| source_id | text | UNIQUE, URL slug |
| source_url | text | Per-event detail page URL |
| merged_at | timestamptz | Set by merge step |
| created_at | timestamptz | |

## Source 1: maratonypolskie.pl

URL: `https://maratonypolskie.pl/mp_index.php?dzial=3&action=1&grp=13&trgr=1&bieganie&wyswietl=Tekstowo&region=Polska`
Method: Playwright (headless browser), required because month/year selection is a `<select>` with `onchange` form submission. Retries 3 times on failure and logs a loud error if all attempts fail.
Encoding: UTF-8 via Playwright
Rate limit: 1.5 s after each month selection (1 s after a year change)
Events/year: 500+

### What it scrapes

Listing pages (12 months ahead):
Parses HTML `<td>` cells in a table. Looks for the "wyszukane" marker, then reads triplets of cells:
1. Cell 1: Date (`DD.MM.YYYY`). Past dates are skipped, and so are rows whose discipline icon (the cell before the date) is `ik_19.gif`, cross-country skiing.
2. Cell 2: City, with the distances in a nested `<p>` (`Spała` + `21.097 km, 5 km`). Without the `<p>`, one distance is peeled off the end of the text (`Kraków10 km`).
3. Cell 3: Event name (from `<a>` link)

Detail pages are read only for a name the listing cut at 40 characters with "...". The full name comes from the page's heading, about ten reads a month. The rest of the detail page is not used.

### Raw output fields
```
{ name, date, location, distances (from the listing's city cell, or empty),
  registration_url: null,
  source: 'maratonypolskie', source_url (the listing URL), source_id (code param or name-date) }
```

### Known issues
- `source_id` falls back to `name-date` when there is no `code=` param in the href (unstable key)
- No registration URL from this source (always null)
- Distances come from the listing only; many rows list just one
- Requires Playwright (heavy dependency)

### Flow diagram
```
┌──────────────────────────────┐
│  Launch Playwright browser   │
│  (retry up to 3 times)       │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  For each month (12 ahead):  │
│  Select year → Select month  │◄─── onchange triggers page reload
│  Parse HTML table cells      │
│  Extract: date, city+dist,   │
│  name                        │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Detail page only for names  │
│  cut with "..." (full name)  │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Return array of raw events  │
└──────────────────────────────┘
```

## Source 2: datasport.pl (liveds.datasport.pl)

URL: `https://liveds.datasport.pl/lista.html`
Method: HTTP fetch + Cheerio (listing) → fetch + Cheerio (detail pages)
Encoding: Windows-1250
Rate limit: 1.1 s between detail page fetches
Events/year: 200+

### What it scrapes

Phase 1, listing page (single page, all events):
Parses `.event-list-box` elements:
- Name: `h5 a` text
- Date: first `YYYY-MM-DD` match in box text
- Location: first `<li>` text
- Source ID: `zawodyNNN` from href (else `name-date`)

Phase 2, detail pages:
Fetches `zawody_files/zawodyNNN.html` for each new event, and again for a known future event that still has no distances, regulamin, fee or deadline.
- Finds `<section id="features">` (buttons area), then reads `<h4>` headings in the next `<section>`. These are race category names (e.g., "Bieg 10km", "Półmaraton 21,0975 km", "Nordic Walking 10 km")
- Extracts km from heading text, metres ("Bieg 1963 m"), named distances (półmaraton → 21.1, maraton → 42.2) and time durations (e.g., "4h"). A number after a multiplier ("4x5km") is a relay leg and is not read.
- A "Panel zapisów" page has no headings; its categories come from `/statcont/statystyki{id}.json`, read for digits only.
- Regulamin: the link whose href contains `regulaminy/regulamin_{eventId}.pdf`. A re-read that finds no such link keeps the stored URL.
- Fee and deadline: the first fee table under each heading. A row for some birth years only is skipped, unless the range takes in every adult ("1900 - 2010"). A children's fee counts only when there is no other. The deadline is the end of the last tier, empty when a tier ends after the race. A re-read page with no fee table keeps the stored values.
- Distances, fee and deadline are `fillOnlyFields`: a re-merge fills them in `scraper_all` when empty and never replaces a value the regulamin gave. `is_kids` is one too: datasport never states it, and the merge's default `false` must not erase a stored `true`.
- Registration URL: `https://liveds.datasport.pl/queue/?redirect_url=` + the encoded `https://online.datasport.pl/zapisy/portal/form/?zawody={id}&co=form`, the link datasport's own "Zapisz się na zawody" button uses.

### Raw output fields
```
{ name, date, location, distances (comma string from h4 headings or stats JSON),
  registration_url (queue link), regulamin_url (PDF link),
  price_from, price_to, registration_deadline (fee tables),
  source: 'datasport', source_url (per-event detail page), source_id (event number) }
```

### Known issues
- Single listing page, no pagination: may miss events if the page structure changes
- A known row whose detail page cannot be read is not written that run, so a fetch failure never erases stored values

### Flow diagram
```
┌──────────────────────────────┐
│  Fetch lista.html            │
│  Decode Windows-1250         │
│  Parse .event-list-box       │
│  Extract: name, date, loc    │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  For each new/re-checked     │
│  event:                      │
│  Fetch zawody_files/NNN.html │
│  Decode Windows-1250         │
│  Find section after #features│
│  Parse <h4> race categories  │
│  (else stats JSON)           │
│  Extract km / m / named / h  │
│  Extract regulamin PDF URL   │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Return array of raw events  │
└──────────────────────────────┘
```

## Source 3: elektronicznezapisy.pl

URL: one listing per running/NW discipline, `https://elektronicznezapisy.pl/<id>/<slug>.html` (`CATEGORY_URLS`: 1 bieg, 2 nordic walking, 14, 19, 23, 28, 32, 37, 48, 52, 57, 62, 64, 65, 71)
Method: HTTP fetch + Cheerio (listing) → fetch + Cheerio (detail pages)
Encoding: UTF-8
Rate limit: 1.1 s between listing fetches and between detail page fetches
Events/year: 300-500

### What it scrapes

Phase 1, listing pages (15 discipline pages):
The organizer picks the disciplines, and many running events are filed only under a narrower one (bieg przełajowy, ULTRA, bieg górski, Bieg Niepodległości, biegi dla dzieci). Until 2026-11-08 only `/1/` and `/2/` were read and those events never reached us. An event in several listings is fetched once.
Parses `<tr>` rows with 4+ `<td>` cells:
- Event ID: from href `/event/NNN`
- Date: `YYYY-MM-DD` from 3rd cell
- Signup link: from `a[href*="signup"]`

Phase 2, detail pages:
Fetches `/event/NNN/strona.html` for every new event, and again for a known event whose stored row is future-dated and still has no distances or no price. The source declares `knownColumns: 'source_id, date, distances, price_from'` so `needsDetail()` can read those stored values back. Without that re-read, a Cennik that opens after the first scrape is never seen. Reads:
- Name: `<h1>` text
- Location: from `<a href="/m/city">` or "Miejsce:" in `li.list-group-item`
- Date: from "Początek imprezy:" in list-group-item, fallback to body text
- Registration deadline: from "Zamknięcie rejestracji:" (dropped when it equals "Otwarcie rejestracji:", a placeholder)
- Distances and prices: from the Cennik (or "Opłaty startowe") pricing section. Reads `<td>` cells in pricing tables: km from category names like "5 km - dorośli", "21 km - open", named distances (półmaraton), time durations, and the PLN price from the second cell. Deduplicates. A kids word in a category name sets `is_kids`.
- Distances, fallback: from the description, and only when the Cennik yields none. An event announced before registration opens has an empty price table and states its races in prose instead. `distancesFromDescription()` accepts a figure only when a race word (`bieg`, `dystans`, `maraton`, `półmaraton`, `marsz`, `ultra`) introduces it within 60 characters, and takes only the first figure after that word, because a description also states the course: "2 km asfaltu" and "dwie pętle, 2 km oraz 3 km" are not races. Kilometres, plus a metres figure of at least 1000 m when it is the first number after the race word. A kids race named in the prose sets `is_kids`, and an event whose name says it is for kids takes its metre distances (`kidsDistancesFromDescription()`).
- Regulamin: event-specific PDF download links from the "Regulamin" `list-group` section (e.g., `download/xxxx/open`)
- External website: the first link in the description content area (social media and payment links skipped). If the link is to a known scraper source domain (datasport, dostartu, etc.), it's flagged as `known_source_link`: saved, not processed further.

Phase 3, signup page fallback (sparse events only):
When the detail page has no distances, fetches `/event/NNN/signup.html` to find an external registration link. Many elektronicznezapisy events are just stubs that redirect signups to external platforms (dostartu.pl, zapisy.mktime.pl, etc.). That link becomes the `registration_url`, and the external website when the description had none.

Phase 4, dostartu API enrichment (dostartu-like external links only):
If the external website (from the description, else the signup page) points to a dostartu-like domain (`dostartu.pl` or a white-label host from `WHITE_LABEL_HOSTS`), extracts the competition ID from the `-v{id}` / `-vc{id}` / `/zawody/{id}` URL pattern and calls the dostartu API (`api.dostartu.pl/competitions/{id}` + `/classifications`). The API's distances and location replace the detail page's when the API returns them. Prices and the deadline come from the detail page, and from the API only when the page has none. Coordinates, regulamin and website come only from the API. These sites all share the same backend API.

### Raw output fields
```
{ name, date, location, distances (from Cennik, description or dostartu API enrichment),
  registration_url: external signup link or elektronicznezapisy signup page,
  regulamin_urls: [download links], regulamin_url, external_website, known_source_link,
  price_from, price_to, registration_deadline, website, is_kids, lat, lng,
  source: 'elektronicznezapisy', source_url (detail page), source_id (event number) }
```

### Known issues
- The Cennik section is not always on the detail page (some events link to a separate `pricelist.html`)
- An empty Cennik also means no price. The description fallback recovers distances and `is_kids` only, so those rows wait for the organizer to open the price list and for the next re-read
- Has registration URLs, from signup links or external redirects
- Has regulamin PDFs: the merge takes the first `regulamin_urls` entry as `scraper_all.regulamin_url` when the row has no `regulamin_url`, and step 5.2 mines it
- Dostartu API enrichment works only for the `-v{id}`, `-vc{id}` and `/zawody/{id}` URL patterns

### Flow diagram
```
┌──────────────────────────────┐
│  Fetch 15 discipline pages:  │
│  /1/bieg.html,               │
│  /2/nordic-walking.html, …   │
│  Parse <tr> rows → event IDs │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  For each new/re-checked     │
│  event:                      │
│  Fetch /event/NNN/strona.html│
│  Extract: name, location     │
│  Distances + prices (Cennik) │
│  else from the description   │
│  Regulamin download links    │
│  External website links      │
│  (flag known source domains) │
└──────────┬───────────────────┘
           │
           ▼ (if no distances)
┌──────────────────────────────┐
│  Fetch /event/NNN/signup.html│
│  Find external signup link   │
│  (e.g., zapisy.mktime.pl)    │
└──────────┬───────────────────┘
           │
           ▼ (if dostartu-like URL)
┌──────────────────────────────┐
│  Extract competition ID from │
│  -v{id} URL pattern          │
│  GET api.dostartu.pl/        │
│    competitions/{id}         │
│  GET .../classifications     │
│  Fill: distances, location,  │
│  lat/lng, prices, deadline   │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Return array of raw events  │
└──────────────────────────────┘
```

## Source 4: biegiwpolsce.pl (removed)

Removed on 2026-11-04: the site blocks automated clients (a „Brak dostępu” page), its robots.txt disallows bulk scraping and its terms (§6, from 2026-10-23) forbid automated bulk download. The scraper had returned nothing since 2026-09-02. Rows already in `scraper_biegiwpolsce` and `scraper_all` stay.

## Removed: pomiarczasuatelier.pl

The dostartu.pl API covers the same events with better data (structured distances, coordinates, event types). The pomiarczasuatelier scraper used brittle Bricks Builder CSS selectors and only provided ~20-30 events with no distances.

## Source 5: dostartu.pl (API)

URL: `https://api.dostartu.pl/competitions`
Method: REST API (JSON), no HTML scraping
Encoding: UTF-8/JSON
Rate limit: 0.5 s between listing pages and between classification fetches
Events/year: 250+ (running-related)

### What it scrapes

Phase 1, paginated event listing:
Queries `/competitions` with filters:
- `dateSince`: the current time (ISO)
- `types[]`: `[1, 6, 16, 21]` (running, mountain_running, ocr, nordic_walking)
- `itemsPerPage: 100`

Fields read from each competition: `{ id, name, startedTime, permaLink, location, locationLat, locationLng, websitePl, type, statuteLinkPl, statuteFilePl, provisionTime, endDate, descriptionPl }`

Every competition is read again on every run, known ids included: organizers fill in fee tiers, deadlines and classifications after they first publish.

Phase 1b, unlisted competitions (`panel=1`):
The public listing returns only competitions with `mainPromo = true`, the switch an
operator or dostartu's admin uses to show a competition on the dostartu.pl front page.
A competition with it off is published, has a working registration page and answers
`/competitions/{id}` in full, yet no listing shows it, not even the operator's own
white-label front page (`operator=<id>` applies the same filter). These are mostly races
of clubs working with a timing operator, reached through links such as
`zapisy.domtel-sport.pl/...-v16402`. Measured 2026-11-08: 427 of 943 running
competitions since 2026-06-01 were unlisted, among them 16402 (Mały Memoriał Żylewicza)
and 16182 (Grand Prix Stargardu); 17 future ones, 15 of them absent from
`calendar_events`.
The same query with `panel=1` (what the organizer panel sends; it answers without a
session) drops the filter. The scraper runs it as a second pass with the same
`dateSince` and `types[]`, keeps the ids the public pass did not return, and drops
placeholders (`isPlaceholderCompetition()`): `deleted` rows, dostartu's own test
organizer 643, the onboarding competition „Moje pierwsze zawody”, names starting or
ending with „Test” (a Cooper test excepted), „… - KOPIA” copies and templates. Rows are
emitted exactly like the listed ones (`source: 'dostartu'`, `source_id` = competition
id), so no new table. A failure of this pass is logged and the listed rows still go out.

White-label hosts (`WHITE_LABEL_HOSTS` in `backend/src/scrapers/sources/dostartu.js`): dostartu operators
serve the same SPA under their own brand and redirect the root to `/<name>-op<operator id>`:
`zapisy.personalbest.pl` (op4), `zapisy.domtel-sport.pl` (op5), `zapisy.mktime.pl` (op7),
plus `zapisy.o-timing.pl`, which no longer resolves. They are not scraped as HTML (their
data is the same API, and zapisy.domtel-sport.pl's robots.txt disallows `/api/`); the list
feeds `isDostartuLikeUrl()` so links to them are API-enriched. `GET /operators/{id}` names
an operator but not its host, so a new host is found only by seeing it in our data.

Phase 2, classifications (distances, prices, deadline, kids detection):
For each event, fetches `/competitions/{id}/classifications`.
Each classification has: `distance` (numeric km), `namePl` (category name), `classificationSetting.playerType` (`"adults"` or `"kids"`), `classificationSetting.isPay` and `classificationPrices` (price tiers with `endedTime`).

The `parseClassifications()` function extracts distances using this priority:
1. API `distance` field: if `> 0`, use as `{distance} km` (most events)
2. Time-based: classification name contains an `"N H"` pattern → stored as `"4h"`, `"6h"` etc. Also detects `"backyard"` (last-man-standing format, no fixed distance)
3. Meter distances: name contains `"200m"`, `"800m"` etc → stored as `"200m"` (under 1 km) or converted to km (≥1000 m)
4. Named distances: `"mila"` → `"1 mila"`, `"półmaraton"` → `"21.1 km"`, `"maraton"` → `"42.2 km"`, `"cooper"` → `"test coopera"`

Kids detection: `is_kids = true` when every classification is a kids one (`playerType: "kids"`, or a name matching `dzieci`, `młodzież`, `junior`, `kid`), or when the event name matches those words. In a mixed event the kids classifications are left out of the distances and prices. A kids event whose classifications give no distance takes them from `descriptionPl` ("dystans 250 m").

Prices: min and max of the adult price tiers; 0/0 when every classification is marked free (`isPay: false`) and no tier exists. Registration deadline: the latest tier `endedTime`, else `provisionTime`, else `endDate`.

### Raw output fields
```
{ name, date, location, distances (comma string, see formats above),
  registration_url (dostartu permalink), website (websitePl),
  regulamin_url (statuteLinkPl, else statuteFilePl),
  price_from, price_to, registration_deadline,
  source: 'dostartu', source_url (dostartu permalink), source_id (numeric),
  lat, lng, event_type (from TYPE_MAP), is_kids (boolean) }
```

### Distance format examples
| API data | Stored `distances` |
|---|---|
| `distance: 10`, `distance: 5` | `10 km, 5 km` |
| `namePl: "Bieg 4 H"`, `"Bieg 6 H"` | `4h, 6h` |
| `namePl: "BACKYARD"` | `backyard` |
| `namePl: "200m, dzieci do 6 lat"`, `"800m"` | `200m, 800m` |
| `namePl: "Mila"` | `1 mila` |
| `namePl: "test Coopera"` | `test coopera` |

### Data quality assessment
- Structured data from a real API, not HTML scraping
- Has registration URLs: the dostartu permalink (the organizer's `websitePl` goes to `website`)
- Has coordinates: `locationLat` / `locationLng` from the API
- Has event types, mapped from numeric type codes
- Has prices and registration deadlines from the price tiers
- Has a kids flag, from classification playerType + name keywords
- No end dates: `scraper_dostartu.end_date` is not written, because the API's `endDate` is empty (null on all 800 competitions read on 2026-12-20). Do not map it without changing `rowDeadline()` first: the merge reads a raw `end_date` as the registration deadline
- Distances are structured: from the classification API, handling km, time-based, meter, and named formats
- Only running-related events, filtered by type codes

### Known issues
- Event names differ a lot from other sources (e.g., "Leśny Lament Trail Run 2026" vs "II Leśny Lament"), so the cross-source name match can miss the pair

### Flow diagram
```
┌──────────────────────────────┐
│  GET /competitions           │
│  ?dateSince=now              │
│  &types[]=1,6,16,21          │
│  &itemsPerPage=100           │
│  Paginate until a short page │
│  Then again with panel=1     │
│  (unlisted, no placeholders) │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  For each competition:       │
│  GET /competitions/{id}/     │
│    classifications           │
│  parseClassifications():     │
│  1. distance > 0 → "N km"    │
│  2. name "N H" → "Nh",       │
│     backyard                 │
│  3. name "Nm" → meters/km    │
│  4. named: mila, półmaraton, │
│     maraton, cooper          │
│  Prices + deadline from tiers│
│  Detect is_kids from         │
│  playerType + name keywords  │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Build result with:          │
│  name, date, loc, lat/lng    │
│  distances, type, is_kids    │
│  prices, deadline, website   │
│  registration_url and        │
│  source_url (permalink)      │
└──────────────────────────────┘
```

## Source 6: timekeeper.pl

URL: `https://competitions.timekeeper.pl/`
Method: HTTP fetch + Cheerio (listing) → fetch + Cheerio (detail pages)
Encoding: UTF-8
Rate limit: 1.1 s between detail page fetches
Events/year: 50-150

### What it scrapes

Phase 1, listing page (single page, all events):
Parses `section.container div.row.py-4.border-bottom` blocks:
- Name: `<a>` inside desktop div (`d-none d-md-block`)
- Location: `div.text-danger` with `font-size: 20px`
- Date fallback: day number from `<h2>` + Polish month from `div.miesiac` (the current year)
- "Więcej informacji" button href determines internal vs external
- Names with a cycling word (MTB, rowerowy, kolarski, …) are skipped

External events (href starts with `http`) are skipped entirely. They link to raceresult.com or other platforms and have no timekeeper detail page.

Phase 2, detail pages (new internal events only):
Fetches `/<slug>` for each internal event not yet in the table:
- Date: `YYYY-MM-DD` from `p.text-primary.h3` under the "Data zawodów" heading
- Location: city name from under the "Lokalizacja" heading
- Prices: the fee beside each start in the "Koszt uczestnictwa" card. They are read but not stored, because `scraper_timekeeper` has no price columns.
- Regulamin: PDF download link from `a.btn.btn-success[href*="/download/"]`
- Organizer website: link inside the "Organizator zawodów" card
- No distances: the start labels in the cost card are ticket names, not distances, so `distances` stays empty

### Raw output fields
```
{ name, date, location,
  distances: '' (always empty),
  price_from, price_to (dropped by mapRow),
  registration_url (detail page URL on timekeeper.pl),
  regulamin_url (PDF download link),
  website (organizer URL),
  source: 'timekeeper', source_url (detail page), source_id (URL slug) }
```

### Data quality assessment
- Good structured dates: detail pages use the `YYYY-MM-DD` format
- Has regulamin PDFs, downloadable from `/download/{id}`
- Has organizer websites, from the sidebar card
- Has registration URLs: the detail page itself is the registration page
- No distances: step 5.2 and the enricher fill them from the regulamin
- No coordinates: the geocoder fills these in

### Known issues
- External events are skipped (no detail page on timekeeper.pl)
- A known event is never re-read, so a later change on its page does not reach the table
- `source_id` is the URL slug (e.g., `19-polmaraton-rzeszowski`): stable but verbose

### Flow diagram
```
┌──────────────────────────────┐
│  Fetch listing page          │
│  Parse section.container     │
│  rows with border-bottom     │
│  Extract: name, slug, loc    │
│  Date fallback from h2+month │
│  Skip external and cycling   │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  For each new internal event:│
│  Fetch /<slug>               │
│  Extract: date (YYYY-MM-DD)  │
│  Location from heading       │
│  Prices from cost card       │
│  Regulamin PDF download link │
│  Organizer website           │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Return array of raw events  │
└──────────────────────────────┘
```

## Source 7: zmierzymyczas.pl (old site + portal)

Opolskie / Dolnośląskie timing company. Two listings, one source (`zmierzymyczas`, priority 6) and one table:

- Old site `www.zmierzymyczas.pl`: the homepage table, an event page per race and the `/edit/<id>/` registration form (fee). `source_id` is the numeric id.
- Portal `portal.zmierzymyczas.pl` (since late 2026, the 2027 editions): a React SPA backed by the public JSON API `https://portal-api.zmierzymyczas.pl/api/v1/events?page=N&pageSize=M`. The listing record already holds every field read (the `/api/v1/events/<uuid>` detail adds nothing, and lacks `voivodeship`), so the portal costs one request per listing page and no detail fetches. `source_id` is `portal-<uuid>`.

The old site links each portal race to `https://portal.zmierzymyczas.pl/events/<slug>` with an absolute href, which its listing parser skips, so a portal race enters only through the API. On 2026-12-14 that was 7 races, 4 of them in none of our tables (8. Bieg Policz Się z Cukrzycą, XVIII Półmaraton Komandosa, XI Setka Komandosa, 8 NOCNA DYCHA W BRZEGU).

Portal fields:

| Field | From |
|---|---|
| `name`, `date`, `location` | `name`, `date`, `city` |
| `voivodeship` | `voivodeship`, capitalised (null when absent → geocoded) |
| `distances` | each `distances[]` `length` + `unit` (`42.195 km`, `400 m`) |
| `price_from` / `price_to` | per distance: the cheapest public `pricingVariants` entry (else the base `price`) plus its `priceTiers`. Office-only variants (the day-of price at the race office), dearer merchandise packages and per-team relay fees are left out |
| `registration_deadline` | `registrationDeadline` (a 00:00 close ends the day before; `registrationUntilEventStart` → race day) |
| `regulamin_url` | `documents[]`, judged by the `pickRegulaminUrl` scoring on the file name and title (the file URL is a hash); a document typed `regulamin` needs no token |
| `website` | the first `organizerInfo.contacts[].website` (Facebook kept, a `/kontakt` page cut to the site root); null otherwise |
| `registration_url`, `source_url` | `https://portal.zmierzymyczas.pl/events/<slug>`: the link the old site itself uses, and the SPA route `/events/:slug` |
| `event_types` | the name; Nordic Walking / OCR from `disciplines` only when the name has no style |

Skipped: past, test, hidden, private, non-public or unpublished events; an event whose `disciplines` hold no `running`, `ocr` or `nordic_walking`; a name `looksNonRunningSport` or `looksMultisport` matches. A portal outage leaves the old-site rows as they are.

## Other sources

The sources not described above are listed with their method and data quality in `.claude/skills/calendar-pipeline/sources.md`.

## Pipeline orchestration (`index.js`)

`runPipeline()` in `backend/src/scrapers/index.js` runs the scrapers sequentially, in the order of its `sources` array: maratonypolskie, datasport, elektronicznezapisy, dostartu, timekeeper, supersport, zmierzymyczas, b4sport, raatiming, lumisport, protiming24, superczas, bgtimesport, rajsportactive, sporttime, wbtiming, czasomierzyk, kepasport, inessport, aleczas, maratonczykpomiarczasu, timing4u, zapisyonline, foxter, herkules, zapisyvaldano, pomiaryczasu, pifsport, egepard, timesport, plustiming, biegnijmy, motivato, biegigorskie, chronotex, raxero, botaniczna5, ststiming, biegiwlkp, ultimasport, catchtime, zapisyinfo, etiming. `--only` keeps that order.

Each scraper writes raw data into its own Supabase table, keyed by `source_id`: a new `source_id` is inserted and a known one updated.

| Scraper | Table | Unique key |
|---------|-------|------------|
| maratonypolskie | `scraper_maratonypolskie` | `source_id` |
| datasport | `scraper_datasport` | `source_id` |
| elektronicznezapisy | `scraper_elektronicznezapisy` | `source_id` |
| dostartu | `scraper_dostartu` | `source_id` |
| timekeeper | `scraper_timekeeper` | `source_id` |
| supersport | `scraper_supersport` | `source_id` |
| zmierzymyczas | `scraper_zmierzymyczas` | `source_id` (old-site numeric id, or `portal-<uuid>` for a portal.zmierzymyczas.pl race) |
| b4sport | `scraper_b4sport` | `source_id` |
| raatiming | `scraper_raatiming` | `source_id` |
| lumisport | `scraper_lumisport` | `source_id` |
| protiming24 | `scraper_protiming24` | `source_id` |
| superczas | `scraper_superczas` | `source_id` |
| bgtimesport | `scraper_bgtimesport` | `source_id` |
| rajsportactive | `scraper_rajsportactive` | `source_id` |
| sporttime | `scraper_sporttime` | `source_id` |
| wbtiming | `scraper_wbtiming` | `source_id` |
| czasomierzyk | `scraper_czasomierzyk` | `source_id` |
| kepasport | `scraper_kepasport` | `source_id` |
| inessport | `scraper_inessport` | `source_id` |
| aleczas | `scraper_aleczas` | `source_id` |
| maratonczykpomiarczasu | `scraper_maratonczykpomiarczasu` | `source_id` |
| timing4u | `scraper_timing4u` | `source_id` |
| zapisyonline | `scraper_zapisyonline` | `source_id` |
| foxter | `scraper_foxter` | `source_id` (slug) |
| herkules | `scraper_herkules` | `source_id` (Tribe event id) |
| zapisyvaldano | `scraper_zapisyvaldano` | `source_id` (event id) |
| pomiaryczasu | `scraper_pomiaryczasu` | `source_id` (event slug, or `grp_<slug>` for umbrella groups) |
| egepard | `scraper_egepard` | `source_id` (contest id) |
| pifsport | `scraper_pifsport` | `source_id` (WordPress post id) |
| timesport | `scraper_timesport` | `source_id` (zapisy-DD-MM-YYYY-slug) |
| plustiming | `scraper_plustiming` | `source_id` (zgłoszenia slug) |
| biegnijmy | `scraper_biegnijmy` | `source_id` (`<YYYYMMDD-n>-<city>` slug) |
| motivato | `scraper_motivato` | `source_id` (`<event-slug>-<YYYY>`, from `data-id`) |
| biegigorskie | `scraper_biegigorskie` | `source_id` (`<name-slug>-<YYYY-MM-DD>`) |
| chronotex | `scraper_chronotex` | `source_id` (`id_zawodow`) |
| raxero | `scraper_raxero` | `source_id` (edition id from `/wydarzenie/<event>/<edition>-<slug>`) |
| botaniczna5 | `scraper_botaniczna5` | `source_id` (event slug from `/events/<slug>/`) |
| ststiming | `scraper_ststiming` | `source_id` (EventON post id) |
| biegiwlkp | `scraper_biegiwlkp` | `source_id` (event slug from `/events/<slug>/`) |
| ultimasport | `scraper_ultimasport` | `source_id` (form id from `formularz.ultimasport.pl/<id>`) |
| catchtime | `scraper_catchtime` | `source_id` (race page slug, e.g. `bieg-niepodleglosci-11112026`) |
| zapisyinfo | `scraper_zapisyinfo` | `source_id` (numeric event id from `/imprezy/<id>/`) |
| etiming | `scraper_etiming` | `source_id` (event slug from `api.etiming.pl/events/<slug>/`) |

Each step is its own script. The `scheduler` container can chain the scrape, merge, dedup, geocode, flags, normalize, Python enricher, atest, `publish-landing-pages.js --apply` and data audit steps (`STEPS` in `scheduler/src/pipeline.js`), but its cron is off by default (`PIPELINE_CRON` defaults to `off` in `docker-compose.yml`), and it never runs `run-publish.js` or the Claude CLI steps. Otherwise run each script in order.

### Full pipeline flow
```
Step 1: Scrape raw data
┌─────────────────────────────────────────────────┐
│  For each source (sequential):                  │
│  ┌─────────┐    ┌────────────────────────────┐  │
│  │ Scrape  │───►│  Insert/update source table│  │
│  │ (raw)   │    │  (scraper_<name>)          │  │
│  └─────────┘    └────────────────────────────┘  │
└─────────────────────────────────────────────────┘
           │
           ▼
Step 2: Merge (cross-source dedup by priority)
┌─────────────────────────────────────────────────┐
│  scraper_* tables ───► scraper_all              │
└─────────────────────────────────────────────────┘
           │
           ▼
Steps 2.5-4.5: Dedup, then enrich scraper_all (keyword + normalize)
┌──────────────────┐  ┌──────────────────┐
│  Geocode         │  │  Enrich flags    │
│  (voivodeship,   │  │  (types, kids,   │
│   lat/lng)       │  │   distances)     │
└──────────────────┘  └──────────────────┘
┌──────────────────┐
│  Normalize       │
│  (voivodeships,  │
│   event types)   │
└──────────────────┘
           │
           ▼
Step 5: Python enricher (primary tool)
┌──────────────────────────────────────────┐
│  Ollama (qwen3.6:27b)                    │
│  + Brave Search / SearXNG                │
│  + Crawl4AI (page crawling)              │
│  + pypdf (PDF extraction)                │
│  ────────────────────────────────────────│
│  Fills: registration_url, regulamin_url, │
│  website, distances, event_types,        │
│  prices, deadline, voivodeship, is_kids  │
└──────────────────────────────────────────┘
           │
           ▼
Steps 5.1-5.2: Claude CLI (host only)
┌──────────────────┐  ┌──────────────────┐
│  5.1 Web search  │  │  5.2 Extract     │
│  for missing     │─►│  fields from the │
│  registration /  │  │  regulamin       │
│  regulamin URLs  │  │                  │
└──────────────────┘  └──────────────────┘
           │
           ▼
Steps 5.5-5.9: Dedup + flags + normalize, atest, pre-publish review
           │
           ▼
Step 6: Publish to calendar_events
┌─────────────────────────────────────────────────┐
│  scraper_all ───► calendar_events (pending)     │
│  Update existing source+source_id matches       │
│  Fuzzy match on name+date+city → source_links   │
└─────────────────────────────────────────────────┘
           │
           ▼
Step 6.5: Auto-approve complete pending events
           │
           ▼
Admin review in /calendar-events:
  • Do przeglądu: approve/reject pending events
  • Duplikaty: reject one row of a pair, or dismiss the pair
```

## Source comparison matrix

| | maratonypolskie | b4sport | datasport | elektronicznezapisy | dostartu |
|---|---|---|---|---|---|
| Method | Playwright | fetch+Cheerio | fetch+Cheerio | fetch+Cheerio | REST API |
| Encoding | UTF-8 (Playwright) | UTF-8 | Windows-1250 | UTF-8 | JSON |
| Detail pages | Only for names cut with "..." | Organizer pages (website, regulamin); listing via AJAX pagination | Yes (fetch) | Yes (fetch) | Classifications API |
| Volume | 500+ | 100+ | 200+ | 300-500 | 250+ |
| Has reg URL | No | Yes | Yes (queue link) | Yes | Yes (permalink) |
| Has regulamin | No | Yes (organizer pages) | Yes (PDF) | Yes (download links) | Yes (statuteLinkPl or statuteFilePl) |
| Has location | Yes (listing) | Yes (listing) | Yes (listing) | Yes (detail) | Yes (API) |
| Has coordinates | No | No | No | Via dostartu enrichment | Yes (API) |
| Has distances | From the listing's city cell | From multi-distance child list text | h4 headings or stats JSON | Cennik pricing, description, dostartu enrichment | Classifications API (km, time, meters, named) |
| Distance quality | Low | Low-Medium (only multi-distance cards) | High | Medium-High (High when enriched) | Highest |
| Has event type | No | No | No | No | Yes (numeric codes) |
| Has kids flag | No | No | No | Yes (category names, description) | Yes (playerType + keywords) |
| Has end_date | No | No | No | No | No |
| Source ID stability | Medium (code param) | High (numeric event ID) | High (zawody number) | High (event number) | High (API id) |
