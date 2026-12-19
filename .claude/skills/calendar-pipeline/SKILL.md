---
name: calendar-pipeline
description: "Use before changing or running the race-calendar data pipeline: scrapers (`backend/src/scrapers/`), merge/dedup/geocode/normalize, the Python enricher (`enricher/`), step 8/8.1 claude enrichment, regulamin selection, PZLA atest, run-publish and auto-approve, pre-publish review agents, `calendar_events` statuses and `locked_fields`. For adding a scraper also use `adding-a-new-scraper`; for one event's missing data use `auditing-event-data`. Also: run-scrapers, run-publish, calendar_events, regulamin. Reference files: sources.md (every scraper), enricher.md, atest.md, prepublish-review.md."
---

# Calendar scraper and enrichment pipeline

Scraping, enriching and publishing the race calendar.

Read the file for the area you touch (same directory):
- sources.md — the table of every scraper source and how it reads its site
- enricher.md — the Python/Ollama enricher, verification gate, audit command, merge safety rules
- atest.md — PZLA course atest matching and reverting
- prepublish-review.md — the pre-publish review agents (step 10.5)

## Calendar event status values (Supabase `calendar_events` table)

`pending` → `active` (admin approves via "Do przeglądu" tab)
`pending` → `rejected` (admin rejects — hidden forever, prevents scraper re-adding)

- Scraped events default to `pending` (Supabase column default)
- Manual events created via admin UI are set to `active` immediately
- Complete pending events dated today or later (`isReadyToAccept`, not snoozed, never a community submission, never a row a content filter such as `looksNonRunningSport` would drop) are approved automatically by `backend/scripts/run-auto-approve.js` after `run-publish` (rule in `backend/src/lib/autoApprove.js`, logged to `admin_actions` with `payload.auto`); incomplete ones stay for "Do przeglądu"
- Public kalendarz only shows `active` events
- Admin "Do przeglądu" tab shows `pending` events with OK/NIE/PÓŹNIEJ actions. PÓŹNIEJ (`PATCH /api/calendar-events/:id/snooze`) sets `snoozed_at`: the row stays `pending` and leaves the queue until `run-publish` or `enricher sync` fills a tracked field it lacked (`wakesSnoozed` in `backend/src/lib/calendarSnooze.js`, `wakes_snoozed` in `enricher/enricher/sync.py`; keep the two equal). „Odłożone” (`?status=pending&snoozed=1`) lists them, WRÓĆ (`PATCH …/:id/unsnooze`) puts one back. X in the other tabs is a reject too (`DELETE` sets `rejected`), never a delete. After each of these decisions a „COFNIJ” bar stays for 3 s (`UNDO_MS` in `leszy-admin/src/lib/reviewUndo.js`): it undoes a snooze with unsnooze and the reverse, and an approval or rejection with `PATCH …/:id/revert { from, to }` (only active→pending, rejected→pending, rejected→active, applied only while the row still holds `from`, audited as `revert_calendar_event`)
- Dedup finds rejected events by `source + source_id` but skips updating them
- URL resolver and LLM enricher process both `active` and `pending` events

## Event scraper & enrichment pipeline

Standalone scripts (not API endpoints) that scrape Polish running event websites, enrich with AI, and publish to the `calendar_events` Supabase table. See [docs/scrapers.md](../../../docs/scrapers.md) for full pipeline documentation.

### Pipeline architecture

```
scraper_* tables → scraper_all → calendar_events
        ↓               ↓              ↓
    (raw data)    (merged+enriched)  (public)
```

**Per-source tables:** `scraper_maratonypolskie`, `scraper_datasport`, etc. — raw scraper output, upserted by `source_id`.

**Merge table:** `scraper_all` — cross-source deduped + merged with priority (dostartu > timekeeper > elektronicznezapisy > datasport > maratonypolskie).

**Public table:** `calendar_events` — published rows with `status = 'pending'` or `'active'`. Admin approves via `/calendar-events` → "Do przeglądu" tab.

**All `scraper_*` tables are service_role-only** — `ENABLE ROW LEVEL SECURITY` plus
`REVOKE ALL … FROM anon, authenticated`. Supabase's default privileges on `public` grant
every new table to `anon`/`authenticated`, so a new scraper table is readable and
TRUNCATABLE by anyone holding the publishable key until you revoke it. Both writers (the
Fastify backend and the Python enricher) use `SUPABASE_SERVICE_ROLE_KEY`, which has
`rolbypassrls`, so the lockdown costs nothing. Include both statements in the
`CREATE TABLE` migration for every new scraper table.

### Running the full pipeline

The daily scrape (steps 1–4.5) and the data audit run as Orca automations on the host. The `scheduler` container's own 08:00 run is off unless `PIPELINE_CRON` is set. To trigger the container pipeline ad hoc:

```bash
# Trigger inside the running scheduler container
docker compose exec scheduler npm run pipeline

# Or use the wrapper (which does exactly that)
./scripts/daily-pipeline.sh
```

**The scheduler runs scrape + enrich only — it does NOT publish and does NOT run any claude-CLI step.** Specifically it runs (in `scheduler/src/pipeline.js` `STEPS`): run-scrapers → run-merge → run-dedup → run-geocode → run-enrich-flags → run-normalize → Python enricher (Ollama) → run-dedup → run-normalize → run-atest → publish-landing-pages → run-data-audit. It deliberately omits `run-publish.js` (publishing to `calendar_events` is a manual, human-reviewed host step) and the `claude`-CLI scripts `run-enrich-search.js` / `run-enrich-from-regulamin.js` (the backend image has no `claude`; run those on the host). On any non-zero exit it sends a SendGrid failure email; on full success with zero `scraper_all` rows merged/enriched today it sends a `[WARN]`. The final `run-data-audit` step is **`warnOnly`**: it writes nothing, and exit 2 means "found suspect rows" — the scheduler mails a `[WARN]` with the report and CONTINUES rather than aborting the run. A 10:00 watchdog emails `[ALERT]` if the pipeline didn't run in the last 26h. **The pipeline runs the `leszyrun-backend` and `leszyrun-enricher` images, which nothing rebuilds on merge**: on 2026-12-08 they dated from 2026-11-25 and 2026-11-09, so two weeks of scraper and enricher fixes had never run nightly. At the start of every run the scheduler compares each image's build time with the newest commit on `main` touching its code (`scheduler/src/imageFreshness.js`, the public GitHub API) and mails `[WARN] LeszyRun pipeline runs stale images` with the rebuild command (`docker compose --profile docker --profile run-once build backend enricher`, from an up-to-date `main`); it never stops the run.

To run individual steps manually (debugging):

All backend steps run on the HOST (the backend is native; there is no long-running
backend container to exec into):

```bash
cd backend && node --env-file=../.env scripts/run-scrapers.js                            # 1
cd backend && node --env-file=../.env scripts/run-merge.js --apply                       # 2
cd backend && node --env-file=../.env scripts/run-dedup.js --apply                       # 3
cd backend && node --env-file=../.env scripts/run-geocode.js --apply                     # 4
cd backend && node --env-file=../.env scripts/run-enrich-flags.js --apply                # 5
cd backend && node --env-file=../.env scripts/run-normalize.js --apply                   # 6
docker compose --profile run-once run --rm enricher python -m enricher run              # 7
# Step 8 finds source URLs ONLY (registration_url + regulamin_url) — no field extraction.
# Step 8.1 extracts fields (distances, types, is_kids, prices, deadline, location,
# voivodeship) FROM the regulamin that step 8 located. The regulamin wins on
# distances EXCEPT when its set only SUBTRACTS from the scraper's. A rules
# document that drops races and adds none is a stale edition of a recurring
# series, not a correction (dropsDistances() in scripts/lib/distances.js). The regulamin can be a PDF,
# a .docx, a plain HTML page, or a public Google Drive folder/file (per-distance
# regulamins) — acquireRegulamin() in run-enrich-from-regulamin.js handles all of
# them (PDF read natively by Claude; docx/html via textutil, Drive folder = download
# every file + pdftotext/textutil + concatenate). Both step 8 and 8.1 need the
# `claude` CLI, which is NOT in the backend Docker image — so neither does real Claude
# work in the automated scheduler (step 8's free dostartu apiEnrich aside). Run them
# from the HOST, where `claude`, `textutil`, and `pdftotext` are installed. Step 8.1
# must run AFTER step 8.
cd backend && node --env-file=../.env scripts/run-enrich-search.js --apply               # 8   (host)
cd backend && node --env-file=../.env scripts/run-enrich-from-regulamin.js               # 8.1 (host)
cd backend && node --env-file=../.env scripts/run-dedup.js --apply                       # 9
cd backend && node --env-file=../.env scripts/run-normalize.js --apply                   # 10
# Step 10.5 reviews what step 11 is about to publish. It needs the `claude` CLI,
# `pdftotext` and `textutil`, so it is host-only like steps 8 and 8.1. Default is
# report-only. `--apply` lets the fix agents open and merge pull requests.
cd backend && node --env-file=../.env scripts/run-prepublish-review.js                   # 10.5 (host)
# Step 10.2 decides the PZLA course atest (see atest.md in this skill). The scheduler runs
# it too, but run it again after 8.1, which is where the regulamin's own claim comes from.
cd backend && node --env-file=../.env scripts/run-atest.js --apply                       # 10.2
cd backend && node --env-file=../.env scripts/run-publish.js --apply                     # 11
# Step 11.5 approves every complete pending event (isReadyToAccept, the admin's green badge:
# all required fields filled or locked "brak") dated today or later and not snoozed: status
# 'active' plus one admin_actions row each (payload { auto: true }). Incomplete rows stay in
# "Do przeglądu". Dry run by default; --apply writes.
cd backend && node --env-file=../.env scripts/run-auto-approve.js --apply                # 11.5
cd backend && node --env-file=../.env scripts/publish-event-pages.js --apply             # post (manifest + OG images to Storage; commit public/data-version.json)
cd backend && node --env-file=../.env scripts/run-data-audit.js                          # post (read-only report; exit 2 = findings; includes a name whose year is earlier than its date)
```

### Admin tools for calendar management

All in the leszy.run admin (`leszy-admin/`, http://127.0.0.1:3003, API `backend/src/adminServer.js` on 127.0.0.1:3004), never in the race timing panel.

- **Do przeglądu** — `/calendar-events` → approve/reject pending events
- **Duplikaty** — `/calendar-events` → find and merge duplicate entries
- **Manual event entry** — `/calendar-events/new` — add events found on Facebook or elsewhere
- **Calendar events API** — `GET/POST/PATCH/DELETE /api/calendar-events`

### Potential future scraper targets

- **extremalny.pl** — OCR/obstacle races (50-100 events)
- **przeszkodowo.pl** — OCR/obstacle races
- **zawodybiegowe.pl** — all types (200-500 events)
- **ligabiegowa.pl** — road running league

## regulamin_url — pick the document that SAYS it is the regulamin

Polish timing sites publish several documents per event on one page: the regulamin
plus an oświadczenie/zgoda (consent form), a GDPR clause, a course map, a poster.
A scraper that grabs "a PDF from the page" writes the wrong one, and because the
enricher extracts prices, deadline and distances FROM the regulamin, one wrong link
silently empties those fields — or fabricates them (a model asked for a fee in a
fee-less document invents one; that is where the `0–500 zł` rows came from).

**Never select a regulamin by link order or by "it ends in .pdf".** Use the shared
picker — `backend/src/lib/pickRegulaminUrl.js`:

```js
import { pickRegulaminFromDom } from '../../lib/pickRegulaminUrl.js'
const regulaminUrl = pickRegulaminFromDom($, { selector: 'a[href$=".pdf"]', baseUrl: BASE_URL })
```

- A positive token (`regulamin`/`statut`) in the document's own filename wins outright,
  deny-list included — combined documents like `Regulamin_..._RODO.pdf` are real.
- Otherwise a known non-regulamin name (`oświadcz`, `zgoda`, `mapa`, `klauzula`, …)
  in the filename or the anchor text disqualifies it.
- The deny-list is matched against the **filename and anchor text only**, never the
  whole URL — datasport's regulamins live under `/zapisy/portal/regulaminy/`.
- Pass `requireToken: false` ONLY when the links already come from a
  regulamin-scoped section or API field (bgtimesport's `/zawody/regulamin/id/<id>`
  page, elektronicznezapisy's opaque `/download/<hash>/open`).

Two further gates run at enrichment time, both in `run-enrich-from-regulamin.js`:

- `looksLikeRegulamin()` (`backend/src/lib/looksLikeRegulamin.js`) — a **structural**
  test on the document text. A keyword test cannot work here: a consent form says
  "zapoznałem się z treścią regulaminu". It returns `regulamin` / `not-regulamin` /
  `unknown`, and **`unknown` is never treated as a rejection** — a scanned PDF or a
  link-hub PDF extracts to nothing, which is not evidence of being wrong.
- `dropUnsupportedFields()` (`backend/src/lib/extractionEvidence.js`) — deletes an
  extracted `price_from`/`price_to` when the source text contains no fee token at
  all, and likewise for `registration_deadline`. It only ever rejects.

A rejected `regulamin_url` never stays. `huntRegulamin()`
(`backend/scripts/lib/regulaminHunt.js`) first walks two clicks from that page, the
registration page and the website, following links labelled regulamin (and same-site
pages whose label names the race). It takes a document that passes `looksLikeRegulamin()`
for the race's name and states the race's date (an older edition, or another race of the
same organizer, names the race and the year too). Links are taken best first, a link naming
this year before one naming another; a page counts only when a regulamin link led to it and
its title or heading says regulamin, and its date must sit in the content, not the sidebar.
Found, it replaces the URL; not found, step 8.1 clears it
(the old `--null-bad-regulamin` flag is a no-op). `looksLikeRegulamin(text, { eventName })`
accepts a short one-page announcement (3+ sections, at most 6000 characters) that names
the race, and a document titled REGULAMIN whose last page is a consent form.
HTML text comes from cheerio (`htmlToText` in `scripts/lib/regulaminDocument.js`), not
`textutil`, which returned 838 characters of menu for a page holding a whole regulamin, and a
my.raceresult.com tab is read from its `/<id>/<tab>/config` (`InfoText` or `Data`).
`scripts/verify-regulamin-urls.js` applies the same check to every future row whatever
its `enriched_regulamin_at` (dry run by default, `--apply` writes `scraper_all` only), for
URLs written before these gates: the search step wrote its hits unchecked until #103.

Step 8.1 never mines a regulamin that dates another edition or event (`editionCheck`: it states dates near the race's year but never the race's day, read by `backend/scripts/lib/dateMentions.js`, twin of `enricher/enricher/steps/date_mentions.py`). It hunts for the right document; if none is found the URL stays and the row is listed as `edition_mismatch` in the run summary. Only a document that is not a regulamin at all gets its URL cleared. On 2026-12-14 Turbacz Summer Trail had been mined from the Winter Trail regulamin.

`scripts/run-data-audit.js` reports violations that already exist in the DB (see the
pipeline step list below).

## Fixing a scraper is not enough — force the re-merge

`run-merge` only reads raw rows where `merged_at IS NULL`, so re-running a fixed
scraper updates `scraper_<source>` and **`scraper_all` keeps the old value**. To
propagate a correction:

```bash
cd backend && node --env-file=../.env scripts/run-scrapers.js \
  --only <source> --force <source>          # --force re-fetches detail pages for KNOWN ids
# then clear the bookkeeping stamp so the merge reconsiders those rows:
#   UPDATE scraper_<source> SET merged_at = NULL;
cd backend && node --env-file=../.env scripts/run-merge.js --apply
```

`--force` is required: without it the scraper skips ids it already knows, so the
rows you are trying to fix are never re-fetched.

The merge nulls `enriched_at` / `enriched_regulamin_at` / `enriched_search_at` on
any row whose data changed, so re-run the enrichment steps afterwards — a
corrected regulamin usually yields prices, a deadline and distances the previous
pass could not see.

Then run `run-enrich-flags.js --apply` (the only writer of `is_kids`) and publish
just that source: `run-publish.js --source <source>` (dry run first, then
`--apply`). A full publish also writes every other pending diff, including
rewrites of past races.

**A re-scrape is authoritative for its own record** (`incomingWinsOver` in
`src/scrapers/index.js`): same source + same source_id replaces stored values, so
source regressions propagate too. That is deliberate — a URL the source no longer
publishes is not worth preserving — and `run-data-audit.js` flags the common case
(a regulamin filename whose year predates the event).

## Duplicate review — `run-dedup` reports what it will not merge

Besides the pairs it merges, `run-dedup.js` prints a **"Possible duplicates — NOT
merged"** list: same city, same date, name similarity above a low floor but below
the auto-merge bar. It never touches these; they are for the admin "Duplikaty"
tab. The auto-merge threshold must NOT be lowered to absorb them — the Krajenka
pair sits at jaccard 0.250 against a `> 0.25` bar, and dropping the bar starts
merging genuinely separate races that share a town and a date.
