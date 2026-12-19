# Scraper Pipeline — Source-by-Source Documentation

## Quick run — full pipeline copy-paste

All commands from project root. Requires `backend/.env` with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
Also requires `claude` CLI installed for steps 5.1 and 5.2.

```bash
# Step 1: Scrape raw data (all sources → per-source tables)
cd backend && node --env-file=../.env scripts/run-scrapers.js

# Step 1 (single source only):
cd backend && node --env-file=../.env scripts/run-scrapers.js --only czasomierzyk

# Step 2: Merge into scraper_all (cross-source dedup) — dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-merge.js
cd backend && node --env-file=../.env scripts/run-merge.js --apply

# Step 2.5: Dedup scraper_all — dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-dedup.js
cd backend && node --env-file=../.env scripts/run-dedup.js --apply

# Step 3: Geocode missing voivodeships/coordinates — dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-geocode.js
cd backend && node --env-file=../.env scripts/run-geocode.js --apply

# Step 4: Enrich flags (types, kids, distances from keywords) — dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-enrich-flags.js
cd backend && node --env-file=../.env scripts/run-enrich-flags.js --apply

# Step 4.5: Normalize voivodeships and event types — dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-normalize.js
cd backend && node --env-file=../.env scripts/run-normalize.js --apply

###
node --env-file=../.env scripts/run-scrapers.js && node --env-file=../.env scripts/run-merge.js --apply && node --env-file=../.env scripts/run-dedup.js --apply && node --env-file=../.env scripts/run-geocode.js --apply && node --env-file=../.env scripts/run-enrich-flags.js --apply && node --env-file=../.env scripts/run-normalize.js --apply
###

# Step 5: Enrich via Python enricher (LOCAL LLM — PRIMARY TOOL)
cd enricher && source .venv/bin/activate
docker compose up -d  # Start SearXNG
python -m enricher run --limit 5 --dry-run  # Test first
python -m enricher run  # Full run

# If the enricher hangs (e.g. stuck on LLM warm-up):
#   1. Ctrl+C to kill the native process
#   2. Kill any stale Docker enricher containers (scheduler may have launched one):
#        docker ps --filter name=enricher          # check
#        docker rm -f <container-id>               # kill it
#   3. The warm-up swaps out whatever model Ollama has loaded (~4 min for qwen2.5:72b).
#      If qwen2.5 is loaded and you don't want to wait, kill it first:
#        curl -s -X POST http://localhost:11434/api/generate \
#          -d '{"model":"qwen2.5:72b-instruct-q4_0","prompt":"","stream":false,"keep_alive":0}'
#      Then re-run — warm-up will be instant.

# Step 5.1: Find missing source URLs via web search (Claude CLI).
# Locates ONLY registration_url + regulamin_url — no field extraction.
cd backend && node --env-file=../.env scripts/run-enrich-search.js --limit 5
cd backend && node --env-file=../.env scripts/run-enrich-search.js --apply

# Step 5.2: Extract fields from the regulamin PDF (Claude CLI). Runs AFTER 5.1
# so it can read the regulamin_url that step found. Pulls distances, event types,
# is_kids, prices, deadline, location, voivodeship straight from the rules PDF.
# Picks up every un-mined row for a race still to come, whenever it last merged.
cd backend && node --env-file=../.env scripts/run-enrich-from-regulamin.js --apply

# Step 5.5: run some scripts cause AI might add some dumb things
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

# Step 6: Publish to calendar_events — dry run first, then --apply
cd backend && node --env-file=../.env scripts/run-publish.js
cd backend && node --env-file=../.env scripts/run-publish.js --apply

# Revert a publish run's INSERTS only (created pending rows) — dry run first, then --apply.
# Reads the logs/publish-<ts>.json run log; matches back by source+source_id.
# Only touches rows still in status='pending' — admin-approved/rejected rows are skipped.
#   (no flag)            → most recent publish log (≈ today's run)
#   --log <file>         → a specific publish-<ts>.json
#   --since today|DATE   → every publish log on/after that UTC date
#   (default)            → DELETE the row (re-added on next publish — good for a clean re-run)
#   --reject             → set status='rejected' instead (permanent; never re-added)
cd backend && node --env-file=../.env scripts/run-revert-publish.js
cd backend && node --env-file=../.env scripts/run-revert-publish.js --apply

# Step 7: Publish the kalendarz manifest + OG images and the /listy manifest to Supabase
# Storage (buckets calendar-manifests, private, and calendar-og, public) — dry run first, then --apply.
# Needs SUPABASE_SERVICE_ROLE_KEY. --apply stamps public/data-version.json.
cd backend && node --env-file=../.env scripts/publish-event-pages.js
cd backend && node --env-file=../.env scripts/publish-event-pages.js --apply && node --env-file=../.env scripts/publish-landing-pages.js --apply
# Use --regen-og to regenerate ALL OG images (e.g. after changing the OG template)

# Step 8a: Local Postgres backup (race-timing data: events, participants, results, gate_events, …)
# Same command as the 6-hourly cron job. --verbose streams progress; final `ls -lh` confirms size.
f=~/backups/leszyrun/leszyrun_$(date +%Y%m%d_%H%M).dump && \
  docker exec leszyrun-db-1 pg_dump -U leszyrun -d leszyrun --format=custom --verbose > "$f" && \
  ls -lh "$f"

# Step 8b: Supabase backup (calendar_events, scraper_*, event_secrets, checkins, …)
# One-time setup: add SUPABASE_DB_URL to /Users/derberg/Documents/GitHub/BeepBeep/.env.
# MUST be the Session pooler URL (port 5432) — Direct URL needs IPv6 (container has none),
# Transaction pooler (port 6543) breaks pg_dump (no session features).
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

After publishing, review new events in the leszy.run admin (`leszy-admin/`, http://127.0.0.1:3003): `/calendar-events` → "Do przeglądu" tab.
After step 7, commit `public/data-version.json`: that commit deploys the site, and the Vercel build downloads the manifests from Storage (`public/scripts/fetch-manifests.js`). The manifests and images are no longer in git.

---

## Run logs

Every `--apply` run writes a JSON summary to disk so you can see what happened in past runs (and which failures are persistent vs. new).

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
| `run-revert-publish.js` | `backend/logs/revert-publish-<ts>.json` |
| `publish-event-pages.js` | `backend/logs/publish-event-pages-<ts>.json` |
| `python -m enricher run` | `enricher/logs/run-<ts>.jsonl` (per-event JSONL) |
| `python -m enricher sync` | `enricher/logs/sync-<ts>.json` |
| `python -m enricher audit` | `enricher/logs/audit-<ts>.jsonl` |

`run-geocode.js` additionally compares failures against the previous run's log and tags each as `[NEW]` or `[PERSISTENT]`. It also skips events that are already `rejected` in `calendar_events` so previously-rejected events don't keep showing up as failures.

Quick inspection:
```bash
ls -t backend/logs | head -10                 # latest runs
jq '.failures' backend/logs/geocode-*.json    # all failure histories
```

---

## Restoring from backup

Backups produced by Step 8 are PostgreSQL custom-format dumps. The cleanest restore pattern is `docker run --rm postgres:17` with `~/backups/leszyrun` volume-mounted to `/dumps` so the container can read the file by name. Both steps below follow that pattern.

### Restore the local Postgres dump (Step 8a)

Step 8a dumps are produced by leszyrun-db-1 (Postgres 16). To restore them, use a Postgres 16 client container — same major version is required.

```bash
# Inspect the dump's table-of-contents first (read-only, no changes)
docker run --rm -v ~/backups/leszyrun:/dumps:ro postgres:16 \
  pg_restore -l /dumps/leszyrun_<TIMESTAMP>.dump | less

# Pull the local DB password from docker-compose.yml so we don't hardcode it
LOCAL_PG_PASSWORD=$(grep -E '^\s*POSTGRES_PASSWORD:' /Users/derberg/Documents/GitHub/BeepBeep/docker-compose.yml | head -1 | sed -E 's/.*POSTGRES_PASSWORD:\s*//; s/\s*$//; s/"//g')

# Full restore — DESTRUCTIVE. Drops every table in the local DB before reloading.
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
- The compose file lives at the project root and defines `POSTGRES_PASSWORD` — the snippet above pulls it.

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

The Supabase dump contains the full database — `public` schema (calendar_events, all scraper_*, event_secrets, geocode_cache, dismissed_duplicates, etc.) **plus** Supabase-internal schemas (`auth`, `storage`, `realtime`, `extensions`, `vault`, …). The internal schemas reference Supabase-specific roles (`supabase_admin`, `authenticator`, …) that don't exist in vanilla Postgres, so partial errors during restore are normal — table data in `public` still loads.

**A) Inspect the dump locally** (safe, no production touched). Load into a throwaway Postgres 17 container so you can run SELECTs against it:

```bash
# Start a temporary Postgres 17 with the dump volume-mounted
docker run -d --name supabase-restore-tmp \
  -e POSTGRES_PASSWORD=tmp -e POSTGRES_DB=supabase_restore \
  -v ~/backups/leszyrun:/dumps:ro -p 5433:5432 postgres:17

# Wait for it to be ready
until docker exec supabase-restore-tmp pg_isready -U postgres; do sleep 1; done

# Restore — limit to public schema to skip the failing internal-schema objects.
# Some errors will still print (extensions, missing roles); ignore unless data tables fail.
docker exec supabase-restore-tmp pg_restore \
  -U postgres -d supabase_restore \
  -n public --no-owner --no-privileges --verbose \
  /dumps/supabase_<TIMESTAMP>.dump

# Query — confirm the tables loaded
docker exec -it supabase-restore-tmp \
  psql -U postgres -d supabase_restore \
       -c "SELECT COUNT(*) AS calendar_events FROM calendar_events;"

# Tear down when done
docker rm -f supabase-restore-tmp
```

**B) Restore back into Supabase production** — destructive; do this only as a last resort. Supabase has built-in Point-in-Time Recovery (Dashboard → Database → Backups) which is safer for full restores. Manual `pg_restore` into Supabase often leaves orphaned grants / RLS policies because `--no-owner --no-privileges` was used at dump time.

```bash
# DESTRUCTIVE — overwrites every table in Supabase 'public' schema.
# Strongly consider PITR via Supabase Dashboard instead.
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

**Single-table restore to Supabase** (much less destructive — reloads just one table):

```bash
# Replaces just calendar_events. Drops the table first, then reloads its data.
# Use this for surgical recovery rather than full restore.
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

- **List a dump's TOC**: `docker run --rm -v ~/backups/leszyrun:/d postgres:17 pg_restore -l /d/<file>.dump | less` — shows every TABLE/INDEX/SEQUENCE/etc. inside.
- **Data-only restore** (skip schema): add `--data-only`. Useful when the schema is already correct.
- **Schema-only restore**: add `--schema-only`. Useful for inspecting structure without loading data.
- **Selective restore via TOC list**: `pg_restore -l <file> > toc.list`, edit (comment out unwanted lines with `;`), then `pg_restore -L toc.list <file>`.
- **Limit to public schema**: add `-n public`. Skips Supabase-internal schemas that fail with permission errors.

---

## Running the pipeline (detailed)

All commands run from project root. Requires `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `backend/.env`.
No backend server or Docker needed — scripts talk directly to Supabase.

### Step 1: Scrape raw data

Fetches events from every source and stores in per-source tables (`scraper_dostartu`, `scraper_timekeeper`, etc.).

```bash
cd backend && node --env-file=../.env scripts/run-scrapers.js

# Force re-scrape specific sources (clears their table first)
cd backend && node --env-file=../.env scripts/run-scrapers.js --force dostartu
cd backend && node --env-file=../.env scripts/run-scrapers.js --force dostartu,elektronicznezapisy
```

### Step 2: Dedup and merge into `scraper_all`

Reads all raw tables, deduplicates cross-source, merges into `scraper_all` with priority-based field resolution. dostartu data wins over all others.

Priority: dostartu (1) > timekeeper (3) > elektronicznezapisy (4) > supersport (5) > zmierzymyczas (6) > datasport (7) > b4sport (8) = pomiarczasuatelier (8) > maratonypolskie (9)

```bash
cd backend && node --env-file=../.env scripts/run-merge.js
```

After this, review `scraper_all` in Supabase to verify data quality before proceeding.

### Step 3: Fill missing voivodeships

Geocodes rows in `scraper_all` that have no `voivodeship`. Tries fast city→voivodeship map first, falls back to Nominatim (rate-limited ~1 req/s, results cached in `geocode_cache`). Also fills `lat`/`lng` if missing. A name naming settlements in several voivodeships gets no answer unless Nominatim ranks one far above the rest (`importance` margin 0.1: Szczecin answers, Chwałowice does not). A cached answer is returned before that check, so entries cached before it can be wrong: `scripts/recheck-geocode-cache.js` re-asks Nominatim for every cached name and lists the ambiguous and moved ones with the future rows that carry them (dry run by default; `--apply` deletes only the moved cache rows, an ambiguous one is deleted by hand once proven wrong).

```bash
cd backend && node --env-file=../.env scripts/run-geocode.js
```

Output: `.` = city map hit, `G` = Nominatim geocoded, `MISS` = couldn't resolve.

### Step 4: Enrich flags (charity, kids)

Enriches `scraper_all` from event name keywords:
- **Event types** — classifies from name when no type exists (górski, nocny, ocr, nordic walking, ultra, charytatywny). Also adds `charytatywny` to events that already have types.
- **Distances** — extracts from name when missing (półmaraton → 21.1 km, maraton → 42.2 km, dycha/dyszka → 10 km, piątka → 5 km, explicit N km)
- **Kids flag** — sets `is_kids=true` when any distance is ≤ 1 km

```bash
cd backend && node --env-file=../.env scripts/run-enrich-flags.js
```

Output: `T` = type classified, `K` = kids flagged, `D` = distances extracted from name.

### Step 5: Enrich via Python enricher (LOCAL LLM — RECOMMENDED)

**PRIMARY enrichment tool** — uses local Ollama (qwen3.6:27b) + SearXNG search + Crawl4AI + pypdf PDF extraction. Comprehensive, cost-free, processes ALL missing fields.

```bash
cd enricher && source .venv/bin/activate

# Start SearXNG (required for URL discovery)
docker compose up -d

# Dry-run first 5 events
python -m enricher run --limit 5 --dry-run

# Process all un-enriched future events
python -m enricher run

# Force re-enrich already-processed events (e.g., after fixing bugs)
python -m enricher run --force --limit 10
```

**What it fills:**
- **registration_url** — LLM extracts from page content, fallback to SearXNG search
- **regulamin_url** — LLM extracts from page content or PDF links, fallback to SearXNG search
- **website** — official event site (SearXNG search + LLM validates it's not news/social/aggregator)
- **distances** — from regulamin PDFs (via pypdf), registration pages, or website content (all crawled via Crawl4AI)
- **event_types** — `[trail, uliczny, nocny, ocr, nordic walking, ultra, charytatywny]` extracted from all content sources
- **price_from / price_to** — entry fees in PLN (prioritizes regulamin PDF over registration page, looks for "opłata startowa" tables with date tiers)
- **registration_deadline** — from regulamin or registration page (format: YYYY-MM-DD)
- **voivodeship** — only fills empty, never overwrites scraper's geocoded value
- **is_kids** — true if any distance ≤ 1 km or dedicated children's category exists

**Performance:** ~2 min/event (LLM inference on 32B model).

See [enricher/README.md](../enricher/README.md) for full documentation.

### Step 5.1: Find missing source URLs via web search (Claude CLI)

Locates the two source-of-truth URLs — **`registration_url` and `regulamin_url`** — and nothing else. No field extraction; it does not touch distances, prices, types, deadline, etc. Organizer websites are not searched. Whatever regulamin PDF this step finds is what Step 5.2 then reads.

```bash
# Dry-run first 5 events
cd backend && node --env-file=../.env scripts/run-enrich-search.js --limit 5

# Apply results to DB (writes only registration_url / regulamin_url)
cd backend && node --env-file=../.env scripts/run-enrich-search.js --apply
```

Requires `claude` CLI installed locally. Uses `--model sonnet` with web search. ~2 sec between calls.

**Only processes events missing `registration_url` or `regulamin_url`** — skips rows that already have both.

### Step 5.2: Extract fields from the regulamin (Claude CLI)

The specialized field extractor. Reads each event's `regulamin_url` and pulls **distances, event types, is_kids, price_from/price_to, registration_deadline, location, voivodeship** straight from the rules. Distances replace the scraper's value (the regulamin is authoritative); event types merge (with a hallucination guard for trail/ocr/charytatywny/nordic walking). Run it AFTER Step 5.1 so the regulamin URLs it found are available.

The `regulamin_url` does not have to be a PDF — `acquireRegulamin()` accepts **PDF, `.docx`, a plain HTML page, and a public Google Drive folder or file** (a folder of per-distance regulamins is downloaded in full, each file extracted, and the text concatenated). PDFs are read natively by Claude; `.docx` is converted with `textutil`, HTML with cheerio (`htmlToText`; `textutil` dropped most of some pages), Drive PDFs with `pdftotext`, and a my.raceresult.com tab is read from its `/config`. A document that is not a regulamin is never kept: `huntRegulamin()` looks two clicks around it for the one that is (it must state the race's date) and replaces the URL, or the URL is cleared.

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
particular merge produced. `--all` additionally drops the event-date floor and mines
races that have already happened, which was 1465 rows against 124 for the default, so
pair it with `--limit`.

Requires `claude` CLI installed locally (plus `textutil` and `pdftotext`, both present on macOS). Uses `--model haiku` against the acquired document. Complements the Python enricher (Step 5) rather than replacing it; the enricher remains the primary, cost-free tool — and supports the same formats via `enricher/enricher/steps/docs.py`.

### Step 4.5: Normalize voivodeships and event types

Normalizes `scraper_all` data before AI enrichment steps — ensures LLM sees clean type names, not raw scraper values.
- Voivodeship → Title-Case (`dolnośląskie` → `Dolnośląskie`, `Śląsk` → `Śląskie`)
- Event types: merges `event_type` (dostartu) + `event_types` (scrapers that emit an array) into a single normalized `event_types` array

Type mapping:
| Raw | Normalized |
|-----|-----------|
| `Przełaj/Cross` | `przełajowy` |
| `trail`, `Górski` | `górski` |
| `Uliczny` | `uliczny` |
| `NW`, `nordic`, `nordic-walking` | `nordic walking` |
| `Z przeszkodami`, `ocr` | `ocr` |
| `Charytatywny` | `charytatywny` |
| `nocny` | `nocny` |
| `ultra` | `ultra` |
| `Na orientację` | `na orientację` |
| `bieg`, `Inny` | dropped (generic) |

```bash
cd backend && node --env-file=../.env scripts/run-normalize.js
```

Output: `V` = voivodeship fixed, `T` = event types normalized, `c` = raw event_type cleared.

### Step 5.5: Dedup scraper_all

Finds duplicate rows within `scraper_all` (same date + similar name / same city) and merges the lower-priority source into the higher-priority one. The loser row is deleted; its source_link is preserved on the winner. Empty fields on the winner get backfilled from the loser.

```bash
# Dry-run (default) — shows all matches, changes nothing
cd backend && node --env-file=../.env scripts/run-dedup.js

# Apply — merges winners, deletes losers
cd backend && node --env-file=../.env scripts/run-dedup.js --apply
```

Output: `M` = merged pair. Each line in dry-run shows Jaccard score, city match, winner/loser names and sources.

### Step 6: Publish to `calendar_events`

Pushes `scraper_all` rows into the public `calendar_events` table. No normalization needed — data is already clean from previous steps.

- A row is matched to an existing `calendar_events` row by `source`+`source_id` (its own record or any entry in `source_links`). A rejected row is never touched.
- A matched row is updated field by field (`buildUpdateRow` in `src/scrapers/index.js`): URLs, location and the deadline only fill empty fields, prices and `atest` follow the latest scrape, distances and `event_type` only grow. `locked_fields` is always respected.
- **The date moves when the race moved** (`src/lib/publishDateMove.js`). A matched row takes its scraper_all row's new date only if: `date` is in neither `locked_fields` nor `community_locked_fields`; the row is not rejected or cancelled; the scraper_all row carries the record the CE row was published from (its primary `source`+`source_id`), not just a link stitched on by a name match; every scraper_all row matched to that CE row agrees on the date; the new date is not in the past (Warsaw); a row whose date has passed moves only up to 183 days later (a postponement; a year on is the next edition of a source that reuses its ids, and the past row is history); and no other CE row on the new date fuzzy-matches it, pending rows included (that would be two rows of one race; inserts still compare only with active, rejected and cancelled rows). The registration deadline follows a move: the scraper_all row's deadline when it is on or before the new date, otherwise none, unless `registration_deadline` is locked. Every move, made or refused with its reason, and the deadline change is listed in the "Date moves" section of the report and in the run log's `date_moves`.
- A moved date changes the row's `/kalendarz/<name>-<date>` address. `publish-event-pages.js` keeps every address an event had in its manifest entry (`former_slugs`, matched by event id against the published manifest and carried forward), and `generate-event-pages.js` writes a redirect stub at each (canonical + meta refresh + JS, like a renamed club's), so run `publish-event-pages.js --apply` after a publish that moved rows.
- Known limitation: the dry run does not refresh its in-memory copy of an updated row, so a second scraper_all row matched to the same CE row can be reported as writing the same values again; `--apply` writes them once. A moved row is re-filed under its new date in both modes.
- Unmatched rows that fuzzy-match a live CE row on the same date (similar name, same city) are skipped and stitched into its `source_links`.
- New rows get `status = 'pending'` — admin must approve them to appear on public kalendarz
- Duplicates that slip through are caught by the **Duplikaty** tab in the admin calendar view (`/calendar-events`)

```bash
cd backend && node --env-file=../.env scripts/run-publish.js
```

## Supabase `calendar_events` table schema

| Column | Type | Nullable | Default | Notes |
|--------|------|----------|---------|-------|
| id | uuid | NO | gen_random_uuid() | PK |
| name | text | NO | | Event name |
| date | date | NO | | Start date |
| end_date | date | YES | | Multi-day events |
| location | text | YES | | City or venue |
| voivodeship | text | YES | | Polish region |
| lat | numeric | YES | | Latitude |
| lng | numeric | YES | | Longitude |
| event_type | text[] | YES | | `[trail, nocny, ocr, nordic, ultra, charytatywny, uliczny]` |
| distances | text[] | YES | | `["5 km", "10 km", "21.1 km"]` or `["4h", "6h"]` |
| registration_url | text | YES | | Link to sign up |
| registration_deadline | date | YES | | |
| price_from | integer | YES | | PLN |
| price_to | integer | YES | | PLN |
| website | text | YES | | Official event site |
| is_recurring | boolean | YES | false | |
| recurring_event_id | uuid | YES | | Links editions |
| edition_number | integer | YES | | e.g. XIII |
| surface | text[] | YES | | e.g. `[asphalt, trail, gravel]` |
| elevation_gain_m | integer | YES | | |
| max_participants | integer | YES | | |
| is_night | boolean | YES | false | |
| is_charity | boolean | YES | false | |
| source | text | NO | | Scraper name |
| source_url | text | YES | | Listing page URL |
| source_id | text | YES | | ID within that source |
| leszyrun_event_id | uuid | YES | | Links to local events table |
| status | text | YES | 'pending' | `pending` / `active` / `rejected` |
| last_verified_at | timestamptz | YES | now() | Last scraper touch |
| scraped_at | timestamptz | YES | now() | First scrape |
| updated_at | timestamptz | YES | now() | Last modification |
| created_at | timestamptz | YES | now() | Row creation |
| enriched_at | timestamptz | YES | | LLM enrichment timestamp |

---

## Source tables (Supabase)

Each scraper writes raw data into its own table. These are the raw scraper outputs — no normalization, no dedup.

### `scraper_maratonypolskie`
| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | date | NOT NULL |
| location | text | City from listing |
| distances | text | Single distance from listing cell (e.g., "10 km") |
| source_id | text | UNIQUE, code param or name-date |
| source_url | text | |
| scraped_at | timestamptz | |

### `scraper_datasport`
| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | date | NOT NULL |
| location | text | From listing |
| distances | text | From h4 headings (e.g., "10 km, 5 km") |
| regulamin_url | text | PDF link |
| source_id | text | UNIQUE, zawody number |
| source_url | text | |
| scraped_at | timestamptz | |

### `scraper_elektronicznezapisy`
| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | date | NOT NULL |
| location | text | From detail page |
| distances | text | From Cennik pricing section |
| registration_url | text | Signup link |
| regulamin_urls | text[] | Event-specific download links |
| external_website | text | From description content |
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
| event_types | text[] | Pure types only (e.g. `Przełaj/Cross`, `Uliczny`, `Górski`) — distance and kids tags split out |
| is_kids | boolean | NOT NULL, default false — true when tagged `Dla dzieci` |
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
| end_date | date | Multi-day events |
| location | text | From API |
| lat | numeric | From API |
| lng | numeric | From API |
| distances | text | From classifications API — see distance formats below |
| event_type | text | Mapped from numeric type |
| registration_url | text | websitePl or dostartu permalink |
| regulamin_url | text | statuteLinkPl, else statuteFilePl; either can be a bare `statute_files/<id>_pl.pdf` path, which `statuteUrl()` prefixes with `https://dostartu.pl/` |
| is_kids | boolean | NOT NULL, default false — true when all classifications are kids-only |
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
| distances | text | Category names from pricing card (e.g., "Półmaraton, Bieg na 5 km") |
| registration_url | text | Detail page URL on timekeeper.pl |
| regulamin_url | text | PDF download link (`/download/{id}`) |
| website | text | Organizer website from sidebar |
| source_id | text | UNIQUE, URL slug |
| source_url | text | Per-event detail page URL |
| merged_at | timestamptz | Set by merge step |
| created_at | timestamptz | |

---

## Source 1: maratonypolskie.pl

**URL:** `https://maratonypolskie.pl/mp_index.php?dzial=3&action=1&grp=13&trgr=1&bieganie&wyswietl=Tekstowo&region=Polska`
**Method:** Playwright (headless browser) — required because month/year selection is via `<select>` with `onchange` form submission. Retries 3 times on failure, logs loud error if all attempts fail.
**Encoding:** UTF-8 via Playwright
**Rate limit:** 1.5s between month navigations
**Events/year:** 500+

### What it scrapes

**Listing pages only (12 months ahead):**
Parses HTML `<td>` cells in a table. Looks for the "wyszukane" marker, then reads triplets of cells:
1. Cell 1: Date (`DD.MM.YYYY`)
2. Cell 2: City + optional distance suffix (`Kraków10 km`) — distance parsed from the same cell
3. Cell 3: Event name (from `<a>` link)

**No detail pages** — the listing data (name, date, city, single distance) is all we take. Detail pages on this site are junk quality and not worth the requests.

### Raw output fields
```
{ name, date, location, distances (single value from listing cell or empty),
  registration_url: null,
  source: 'maratonypolskie', source_url, source_id (code param or name-date) }
```

### Known issues
- `source_id` falls back to `name-date` when no `code=` param in href (unstable key)
- No registration URL from this source (always null)
- Distance from listing is a single value only (e.g., "10 km") — no multi-distance info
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
│  Return array of raw events  │
│  (no detail page fetching)   │
└──────────────────────────────┘
```

---

## Source 2: datasport.pl (liveds.datasport.pl)

**URL:** `https://liveds.datasport.pl/lista.html`
**Method:** HTTP fetch + Cheerio (listing) → fetch + Cheerio (detail pages)
**Encoding:** Windows-1250
**Rate limit:** 1.1s between detail page fetches
**Events/year:** 200+

### What it scrapes

**Phase 1 — Listing page (single page, all events):**
Parses `.event-list-box` elements:
- Name: `h5 a` text
- Date: first `YYYY-MM-DD` match in box text
- Location: first `<li>` text
- Source ID: `zawodyNNN` from href

**Phase 2 — Detail pages:**
Fetches `zawody_files/zawodyNNN.html` for each event.
- Finds `<section id="features">` (buttons area), then reads `<h4>` headings in the next `<section>` — these are race category names (e.g., "Bieg 10km", "Półmaraton 21,0975 km", "Nordic Walking 10 km")
- Extracts km from heading text, plus named distances (półmaraton → 21.1, maraton → 42.2) and time durations (e.g., "4h")
- Extracts regulamin PDF URL: `https://online.datasport.pl/zapisy/portal/regulaminy/regulamin_{eventId}.pdf`

### Raw output fields
```
{ name, date, location, distances (comma string from h4 headings),
  registration_url: null, regulamin_url (PDF link),
  source: 'datasport', source_url (per-event detail page), source_id (event number) }
```

### Known issues
- No registration URL from this source (regulamin PDF is captured separately)
- Single listing page — no pagination, may miss events if page structure changes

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
│  For each event:             │
│  Fetch zawody_files/NNN.html │
│  Decode Windows-1250         │
│  Find section after #features│
│  Parse <h4> race categories  │
│  Extract km / named / hours  │
│  Extract regulamin PDF URL   │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Return array of raw events  │
└──────────────────────────────┘
```

---

## Source 3: elektronicznezapisy.pl

**URL:** one listing per running/NW discipline, `https://elektronicznezapisy.pl/<id>/<slug>.html` (`CATEGORY_URLS`: 1 bieg, 2 nordic walking, 14, 19, 23, 28, 32, 37, 48, 52, 57, 62, 64, 65, 71)
**Method:** HTTP fetch + Cheerio (listing) → fetch + Cheerio (detail pages)
**Encoding:** UTF-8
**Rate limit:** 1.1s between listing fetches and between detail page fetches
**Events/year:** 300-500

### What it scrapes

**Phase 1 — Listing pages (15 discipline pages):**
The organizer picks the disciplines, and many running events are filed only under a narrower one (bieg przełajowy, ULTRA, bieg górski, Bieg Niepodległości, biegi dla dzieci). Until 2026-11-08 only `/1/` and `/2/` were read and those events never reached us. An event in several listings is fetched once.
Parses `<tr>` rows with 4+ `<td>` cells:
- Event ID: from href `/event/NNN`
- Date: `YYYY-MM-DD` from 3rd cell
- Signup link: from `a[href*="signup"]`

**Phase 2 — Detail pages:**
Fetches `/event/NNN/strona.html` for every new event, and again for a known event whose stored row is future-dated and still has no distances. The source declares `knownColumns: 'source_id, date, distances, price_from'` so `needsDetail()` can read those stored values back. Without that re-read a Cennik that opens after the first scrape is never seen. Reads:
- Name: `<h1>` text
- Location: from `<a href="/m/city">` or "Miejsce:" in `li.list-group-item`
- Date: from "Początek imprezy:" in list-group-item, fallback to body text
- Distances: from **Cennik (pricing) section** — reads `<td>` cells in pricing tables, extracts km from category names like "5 km - dorośli", "21 km - open". Deduplicates. Also detects named distances (półmaraton) and time durations.
- Distances, fallback: from the **description**, and only when the Cennik yields none. An event announced before registration opens has an empty price table and states its races in prose instead. `distancesFromDescription()` accepts a figure only when a race word (`bieg`, `dystans`, `maraton`, `marsz`, `ultra`) introduces it within 60 characters, and takes only the first figure after that word, because a description also states the course: "2 km asfaltu" and "dwie pętle, 2 km oraz 3 km" are not races. Kilometres only. A kids race published in metres sets `is_kids` instead.
- Regulamin: event-specific PDF download links from "Regulamin" `list-group` section (e.g., `download/xxxx/open`)
- External website: links from the description content area. If the link is to a known scraper source domain (datasport, dostartu, etc.), it's flagged as `known_source_link` — save but don't process further.

**Phase 3 — Signup page fallback (sparse events only):**
When the detail page has no distances (sparse), fetches `/event/NNN/signup.html` to find external registration links. Many elektronicznezapisy events are just stubs that redirect signups to external platforms (dostartu.pl, zapisy.mktime.pl, etc.).

**Phase 4 — Dostartu API enrichment (dostartu-like external links only):**
If the external link from the signup page points to a dostartu-like domain (`dostartu.pl` or a white-label host from `WHITE_LABEL_HOSTS`), extracts the competition ID from the `-v{id}` / `-vc{id}` URL pattern and calls the dostartu API (`api.dostartu.pl/competitions/{id}` + `/classifications`) to fill in missing distances, location, and coordinates. These sites all share the same backend API.

### Raw output fields
```
{ name, date, location, distances (from Cennik or dostartu API enrichment),
  registration_url: external signup link or elektronicznezapisy signup page,
  regulamin_urls: [download links], external_website, known_source_link,
  source: 'elektronicznezapisy', source_url (detail page), source_id (event number) }
```

### Known issues
- Cennik section is not always present on the detail page (some events link to separate `pricelist.html`)
- An empty Cennik also means no price and no deadline. The description fallback recovers distances and `is_kids` only, so those rows wait for the organizer to open the price list and for the next re-read
- **HAS registration URLs** — from signup links or external redirects
- **HAS regulamin PDFs** — can be scraped for detailed distance/rules data in the future
- Dostartu API enrichment only works for `-v{id}` URL patterns

### Flow diagram
```
┌──────────────────────────────┐
│  Fetch 2 category pages:     │
│  /1/bieg.html                │
│  /2/nordic-walking.html      │
│  Parse <tr> rows → event IDs │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  For each event:             │
│  Fetch /event/NNN/strona.html│
│  Extract: name, location     │
│  Distances from Cennik tbl   │
│  Regulamin download links    │
│  External website links      │
│  (flag known source domains) │
└──────────┬───────────────────┘
           │
           ▼ (if no distances)
┌──────────────────────────────┐
│  Fetch /event/NNN/signup.html│
│  Find external signup link   │
│  (e.g., zapisy.mktime.pl)   │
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
│  lat/lng                     │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Return array of raw events  │
└──────────────────────────────┘
```

---

## ~~Source 4: biegiwpolsce.pl~~ (removed)

Removed on 2026-11-04: the site blocks automated clients (a „Brak dostępu” page), its robots.txt disallows bulk scraping and its terms (§6, from 2026-10-23) forbid automated bulk download. The scraper had returned nothing since 2026-09-02. Rows already in `scraper_biegiwpolsce` and `scraper_all` stay.

---

## ~~Source 5: pomiarczasuatelier.pl~~ (removed)

Removed — dostartu.pl API covers the same events with better data (structured distances, coordinates, event types). The pomiarczasuatelier scraper used brittle Bricks Builder CSS selectors and only provided ~20-30 events with no distances.

---

## Source 5: dostartu.pl (API)

**URL:** `https://api.dostartu.pl/competitions`
**Method:** REST API (JSON) — **no HTML scraping**
**Encoding:** UTF-8/JSON
**Rate limit:** 0.5s between classification fetches
**Events/year:** 250+ (running-related)

### What it scrapes

**Phase 1 — Paginated event listing:**
Queries `/competitions` with filters:
- `dateSince`: current ISO date
- `types[]`: `[1, 6, 16, 21]` (running, mountain_running, ocr, nordic_walking)
- `itemsPerPage: 100`

Returns structured JSON: `{ id, name, startedTime, endDate, location, locationLat, locationLng, websitePl, type }`

**Phase 1b — Unlisted competitions (`panel=1`):**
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

**White-label hosts** (`WHITE_LABEL_HOSTS` in `sources/dostartu.js`): dostartu operators
serve the same SPA under their own brand and redirect the root to `/<name>-op<operator id>`:
`zapisy.personalbest.pl` (op4), `zapisy.domtel-sport.pl` (op5), `zapisy.mktime.pl` (op7),
plus `zapisy.o-timing.pl`, which no longer resolves. They are not scraped as HTML (their
data is the same API, and zapisy.domtel-sport.pl's robots.txt disallows `/api/`); the list
feeds `isDostartuLikeUrl()` so links to them are API-enriched. `GET /operators/{id}` names
an operator but not its host, so a new host is found only by seeing it in our data.

**Phase 2 — Classifications (distances + kids detection):**
For each event, fetches `/competitions/{id}/classifications`.
Each classification has: `distance` (numeric km), `namePl` (category name), `classificationSetting.playerType` (`"adults"` or `"kids"`).

The `parseClassifications()` function extracts distances using this priority:
1. **API `distance` field** — if `> 0`, use as `{distance} km` (most events)
2. **Time-based** — classification name contains `"N H"` pattern → stored as `"4h"`, `"6h"` etc. Also detects `"backyard"` (last-man-standing format, no fixed distance)
3. **Meter distances** — name contains `"200m"`, `"800m"` etc → stored as `"200m"` (under 1km) or converted to km (≥1000m)
4. **Named distances** — `"mila"` → `"1 mila"`, `"półmaraton"` → `"21.1 km"`, `"maraton"` → `"42.2 km"`, `"cooper"` → `"test coopera"`

**Kids detection:** `is_kids = true` when ALL classifications have `playerType: "kids"`, OR all classification names match kids keywords (`dzieci`, `młodzież`, `junior`), OR the event name itself contains these keywords.

### Raw output fields
```
{ name, date, end_date, location, distances (comma string — see formats above),
  registration_url (websitePl or dostartu permalink),
  regulamin_url (statuteFilePl PDF or statuteLinkPl external link),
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
- **BEST structured data** — real API, not HTML scraping
- **HAS registration URLs** — either the event's own `websitePl` or dostartu permalink
- **HAS coordinates** — `locationLat` / `locationLng` from the API
- **HAS event types** — mapped from numeric type codes
- **HAS end dates** — for multi-day events
- **HAS kids flag** — from classification playerType + name keywords
- **Distances are structured** — from classification API, handles km, time-based, meter, and named formats
- **Only running-related** — filtered by type codes

### Known issues
- Event names differ significantly from other sources (e.g., "Leśny Lament Trail Run 2026" vs "II Leśny Lament") — causes cross-source dedup to fail (Levenshtein < 0.8)

### Flow diagram
```
┌──────────────────────────────┐
│  GET /competitions            │
│  ?dateSince=now               │
│  &types[]=1,6,16,21          │
│  &itemsPerPage=100           │
│  Paginate until empty         │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  For each competition:       │
│  GET /competitions/{id}/     │
│    classifications           │
│  parseClassifications():     │
│  1. distance > 0 → "N km"   │
│  2. name "N H" → "Nh"       │
│  3. name "Nm" → meters/km   │
│  4. named: mila, backyard,  │
│     maraton, cooper          │
│  Detect is_kids from         │
│  playerType + name keywords  │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Build result with:          │
│  name, date, end_date, loc   │
│  lat/lng, distances, type    │
│  is_kids, registration_url   │
│  source_url (permalink)      │
└──────────────────────────────┘
```

---

## Source 6: timekeeper.pl

**URL:** `https://competitions.timekeeper.pl/`
**Method:** HTTP fetch + Cheerio (listing) → fetch + Cheerio (detail pages)
**Encoding:** UTF-8
**Rate limit:** 1.1s between detail page fetches
**Events/year:** 50-150

### What it scrapes

**Phase 1 — Listing page (single page, all events):**
Parses `section.container > div.row.py-4.border-bottom` blocks:
- Name: `<a>` inside desktop div (`d-none d-md-block`)
- Location: `div.text-danger` with `font-size: 20px`
- Date fallback: day number from `<h2>` + Polish month from `div.miesiac`
- "Więcej informacji" button href determines internal vs external

**External events (href starts with `http`) are skipped entirely** — they link to raceresult.com or other platforms and have no timekeeper detail page.

**Phase 2 — Detail pages (internal events only):**
Fetches `/<slug>` for each internal event:
- Date: `YYYY-MM-DD` from `p.text-primary.h3` under "Data zawodów" heading
- Location: city name from under "Lokalizacja" heading
- Distances: category names from `h6.font-weight-bolder.m-0` inside "Koszt uczestnictwa" pricing card
- Regulamin: PDF download link from `a.btn.btn-success[href*="/download/"]`
- Organizer website: link inside "Organizator zawodów" card
- "Lista zawodników" section is ignored

### Raw output fields
```
{ name, date, location,
  distances (comma-joined category names from pricing card),
  registration_url (detail page URL on timekeeper.pl),
  regulamin_url (PDF download link),
  website (organizer URL),
  source: 'timekeeper', source_url (detail page), source_id (URL slug) }
```

### Data quality assessment
- **Good structured dates** — detail pages use `YYYY-MM-DD` format
- **HAS regulamin PDFs** — downloadable from `/download/{id}`
- **HAS organizer websites** — from sidebar card
- **HAS registration URLs** — the detail page itself is the registration page
- **Distances are category names** — e.g., "Półmaraton" (normalizer handles conversion to km)
- **No coordinates** — geocoder fills these in

### Known issues
- External events are skipped (no detail page on timekeeper.pl)
- Distance values are raw category names, not structured km — depends on enrich-flags pipeline
- `source_id` is the URL slug (e.g., `19-polmaraton-rzeszowski`) — stable but verbose

### Flow diagram
```
┌──────────────────────────────┐
│  Fetch listing page          │
│  Parse section.container     │
│  rows with border-bottom     │
│  Extract: name, slug, loc    │
│  Date fallback from h2+month │
│  Skip external events        │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  For each internal event:    │
│  Fetch /<slug>               │
│  Extract: date (YYYY-MM-DD) │
│  Location from heading       │
│  Distances from pricing card │
│  Regulamin PDF download link │
│  Organizer website           │
│  (skip Lista zawodników)     │
└──────────┬───────────────────┘
           │
           ▼
┌──────────────────────────────┐
│  Return array of raw events  │
└──────────────────────────────┘
```

## Source 7: zmierzymyczas.pl (old site + portal)

Opolskie / Dolnośląskie timing company. Two listings, one source (`zmierzymyczas`, priority 6) and one table:

- **Old site** `www.zmierzymyczas.pl` — the homepage table, an event page per race and the `/edit/<id>/` registration form (fee). `source_id` is the numeric id.
- **Portal** `portal.zmierzymyczas.pl` (since late 2026, the 2027 editions) — a React SPA backed by the public JSON API `https://portal-api.zmierzymyczas.pl/api/v1/events?page=N&pageSize=M`. The listing record already holds every field read (the `/api/v1/events/<uuid>` detail adds nothing, and lacks `voivodeship`), so the portal costs one request per listing page and no detail fetches. `source_id` is `portal-<uuid>`.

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
| `registration_url`, `source_url` | `https://portal.zmierzymyczas.pl/events/<slug>` — the link the old site itself uses, and the SPA route `/events/:slug` |
| `event_types` | the name; Nordic Walking / OCR from `disciplines` only when the name has no style |

Skipped: past, test, hidden, private, non-public or unpublished events; an event whose `disciplines` hold no `running`, `ocr` or `nordic_walking`; a name `looksNonRunningSport` or `looksMultisport` matches. A portal outage leaves the old-site rows as they are.

---

## Pipeline orchestration (`index.js`)

Runs scrapers **sequentially** in this order:
1. maratonypolskie
2. datasport
3. elektronicznezapisy
4. dostartu
5. timekeeper
6. supersport
7. zmierzymyczas
8. b4sport

Each scraper writes raw data into its own Supabase table (upsert by `source_id`):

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

**All steps are manual** — run each script in order. No automatic chaining.

### Full pipeline flow
```
Step 1: Scrape raw data
┌─────────────────────────────────────────────────┐
│  For each source (sequential):                   │
│  ┌─────────┐    ┌────────────────────────────┐  │
│  │ Scrape  │───►│  Upsert into source table  │  │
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
Steps 3-4.5: Enrich scraper_all (keyword + normalize)
┌──────────────────┐  ┌──────────────────┐
│  Geocode         │  │  Enrich flags    │
│  (voivodeship,   │  │  (charity, kids) │
│   lat/lng)       │  │                  │
└──────────────────┘  └──────────────────┘
┌──────────────────┐
│  Normalize       │
│  (voivodeships,  │
│   event types)   │
└──────────────────┘
           │
           ▼
Step 5: PRIMARY enrichment (Python enricher)
┌──────────────────────────────────────────┐
│  Ollama (qwen3.6:27b)              │
│  + SearXNG search                        │
│  + Crawl4AI (page crawling)              │
│  + pypdf (PDF extraction)                │
│  ───────────────────────────────────────│
│  Fills: registration_url, regulamin_url, │
│  website, distances, event_types,        │
│  prices, deadline, voivodeship, is_kids  │
└──────────────────────────────────────────┘
           │
           ▼
Step 5.1: OPTIONAL fallback (Claude CLI)
┌──────────────────┐
│  Web search for  │
│  fields enricher │
│  missed          │
└──────────────────┘
           │
           ▼
Step 5.5: Dedup
┌──────────────────┐
│  Dedup           │
│  (cross-source   │
│   merge)         │
└──────────────────┘
           │
           ▼
Step 6: Publish to calendar_events
┌─────────────────────────────────────────────────┐
│  scraper_all ───► calendar_events (pending)     │
│  Skip existing source+source_id matches         │
│  No fuzzy dedup — Duplikaty view handles it     │
└─────────────────────────────────────────────────┘
           │
           ▼
Admin review in /calendar-events:
  • Do przeglądu — approve/reject pending events
  • Duplikaty — find and delete duplicate entries
```

---

## Source comparison matrix

| | maratonypolskie | b4sport | datasport | elektronicznezapisy | dostartu |
|---|---|---|---|---|---|
| **Method** | Playwright | fetch+Cheerio | fetch+Cheerio | fetch+Cheerio | REST API |
| **Encoding** | UTF-8 (Playwright) | UTF-8 | Windows-1250 | UTF-8 | JSON |
| **Detail pages** | No (listing only) | No (listing + AJAX pagination) | Yes (fetch) | Yes (fetch) | Classifications API |
| **Volume** | 500+ | 100+ | 200+ | 300-500 | 250+ |
| **Has reg URL** | No | Yes | No | Yes | Yes |
| **Has regulamin** | No | No | Yes (PDF) | Yes (download links) | Yes (statuteFilePl PDF or statuteLinkPl) |
| **Has location** | Yes (listing) | Yes (listing) | Yes (listing) | Yes (detail) | Yes (API) |
| **Has coordinates** | No | No | No | Via dostartu enrichment | Yes (API) |
| **Has distances** | Single from listing | From multi-distance child list text | h4 headings | Cennik pricing + dostartu enrichment | Classifications API (km, time, meters, named) |
| **Distance quality** | Low | Low-Medium (only multi-distance cards) | **High** | **Medium-High** (High when enriched) | **Highest** |
| **Has event type** | No | No | No | No | Yes (numeric codes) |
| **Has kids flag** | No | No | No | No | Yes (playerType + keywords) |
| **Has end_date** | No | No | No | No | Yes |
| **Source ID stability** | Medium (code param) | High (numeric event ID) | High (zawody number) | High (event number) | High (API id) |