---
name: calendar-pipeline
description: "Use before changing or running the race-calendar data pipeline: scrapers (`backend/src/scrapers/`), merge/dedup/geocode/normalize, the Python enricher (`enricher/`), step 8/8.1 claude enrichment, regulamin selection, PZLA atest, run-publish and auto-approve, pre-publish review agents, `calendar_events` statuses and `locked_fields`. For adding a scraper also use `adding-a-new-scraper`; for one event's missing data use `auditing-event-data`. Also: run-scrapers, run-publish, calendar_events, regulamin. Reference files: sources.md (every scraper), enricher.md, atest.md, prepublish-review.md."
---

# Calendar scraper and enrichment pipeline

Scraping, enriching and publishing the race calendar.

Read the file for the area you touch (same directory):
- sources.md: the table of every scraper source and how it reads its site
- enricher.md: the Python/Ollama enricher, verification gate, audit command, merge safety rules
- atest.md: PZLA course atest matching and reverting
- prepublish-review.md: the pre-publish review agents (step 10.5)

## Calendar event status values (Supabase `calendar_events` table)

`pending` → `active` (admin approves via "Do przeglądu" tab)
`pending` → `rejected` (admin rejects: hidden for good, and publish never re-adds it)
`cancelled`: set when an admin accepts a user report that the race is cancelled (`backend/src/lib/reportUpdate.js`)

- Scraped events go in as `pending` (`run-publish` sets it, and it is the column default)
- `run-publish` creates a new event only once the pipeline has read its `scraper_all` row (any of `enriched_at` / `enriched_search_at` / `enriched_regulamin_at` set; step 8 clears `enriched_at` on a hit), or 20 h after the row arrived (`src/lib/awaitsEnrichment.js`); `--include-unenriched` overrides. On 2026-12-23 a by-hand scrape + merge ran a minute before the pipeline's publish and 14 rows reached the queue with no voivodeship or type
- Manual events created through `POST /api/calendar-events` get `source: 'manual'` and `status: 'active'` immediately (the admin UI has no form for it)
- Complete pending events dated today or later (`isReadyToAccept`, not snoozed, never a community submission, never a row a content filter such as `looksNonRunningSport` would drop, never a duplicate of a live event or of another row approved in the same run by the „Duplikaty” rule, `isDuplicatePair`) are approved automatically by `backend/scripts/run-auto-approve.js` after `run-publish` (rule in `backend/src/lib/autoApprove.js`, logged to `admin_actions` with `payload.auto`); incomplete ones stay for "Do przeglądu"
- Public kalendarz shows `active` and `cancelled` events (`filterCalendarEvents` in `public/src/lib/calendarData.js`), never `pending` or `rejected`
- Approving by hand checks the same rule: `PATCH /api/calendar-events/:id/approve` answers 409 `{ code: 'duplicate', duplicates }` and writes nothing when the race is live already (`backend/src/lib/approveDuplicates.js`; pairs dismissed in „Duplikaty” pass). The admin then asks Anuluj / Odrzuć / Zatwierdź; only a repeat with `{ force: true }` approves. `PATCH /api/calendar-events/:id` with `status: 'active'` is checked too and takes no `force`. An agent shows the operator the duplicates and never sends `force` on its own
- Admin "Do przeglądu" tab shows `pending` events with OK/NIE/PÓŹNIEJ actions. PÓŹNIEJ (`PATCH /api/calendar-events/:id/snooze`) sets `snoozed_at`: the row stays `pending` and leaves the queue until `run-publish` or `enricher sync` fills a tracked field it lacked (`wakesSnoozed` in `backend/src/lib/calendarSnooze.js`, `wakes_snoozed` in `enricher/enricher/sync.py`; keep the two equal). „Odłożone” (`?status=pending&snoozed=1`) lists them, WRÓĆ (`PATCH …/:id/unsnooze`) puts one back. X in the other tabs is a reject too (`DELETE` sets `rejected`), never a delete. After each of these decisions a „COFNIJ” bar stays for 3 s (`UNDO_MS` in `leszy-admin/src/lib/reviewUndo.js`): it undoes a snooze with unsnooze and the reverse, and an approval or rejection with `PATCH …/:id/revert { from, to }` (only active→pending, rejected→pending, rejected→active, applied only while the row still holds `from`, audited as `revert_calendar_event`)
- Rejecting hides one row; the next edition of a recurring run returns under a new id. To ban a whole series, add its name to `backend/src/lib/bannedSeries.js`: the merge then drops every edition
- `run-publish` finds rejected events by `source + source_id` (their `source_links` included) and skips them, unless the `scraper_all` row also holds a source of a live event: then it updates that event (`resolveRow` in `backend/src/lib/publishDateMove.js`). Before 2027-01-01 rejecting a duplicate froze the event that stayed, 62 of them
- URL resolver and LLM enricher process both `active` and `pending` events
- Steps 8 and 8.1 skip a `scraper_all` row whose event is `rejected` and not also linked to a live row (`scripts/lib/rejectedEvents.js`): on 2026-12-23 step 8 spent ~$3.50 searching 20 rejected Sztafeta JYSK stages

## Event scraper & enrichment pipeline

Standalone scripts (not API endpoints) that scrape Polish running event websites, enrich with AI, and publish to the `calendar_events` Supabase table. See [docs/scrapers.md](../../../docs/scrapers.md) for full pipeline documentation.

### Pipeline architecture

```
scraper_* tables → scraper_all → calendar_events
        ↓               ↓              ↓
    (raw data)    (merged+enriched)  (public)
```

Per-source tables: `scraper_maratonypolskie`, `scraper_datasport`, etc. hold the raw scraper output, upserted by `source_id`.

Merge table: `scraper_all` is deduped across sources and merged by `SOURCE_PRIORITY` in `backend/src/scrapers/dedup.js`, lower number first (for example dostartu > timekeeper > elektronicznezapisy > datasport > maratonypolskie).

Public table: `calendar_events` holds the published rows (status values above). The admin approves them in `/calendar-events` → "Do przeglądu" tab.

All `scraper_*` tables are service_role-only: `ENABLE ROW LEVEL SECURITY` plus
`REVOKE ALL … FROM anon, authenticated`. The `postgres` default privileges on `public`
still grant SELECT on every new table to `anon`/`authenticated` (TRUNCATE and the write
privileges are revoked by default since `20261029120000` and `20261030200000`), so a new
scraper table is readable by anyone holding the publishable key until you revoke it. Both writers (the
Fastify backend and the Python enricher) use `SUPABASE_SERVICE_ROLE_KEY`, which has
`rolbypassrls`, so the lockdown costs nothing. Include both statements in the
`CREATE TABLE` migration for every new scraper table.

### Running the full pipeline

Two Orca automations run the pipeline on the host: "LeszyRun: pipeline (stages 0-6)" at 08:00 runs steps 1 to 11.5 below and then publishes the calendar pages through an auto-merged PR, and "LeszyRun: data integrity audit" runs `run-data-audit.js` at 18:00. The `scheduler` container's own 08:00 run is off unless `PIPELINE_CRON` is set (docker-compose defaults it to `off`). To trigger the container pipeline ad hoc:

```bash
# Trigger inside the running scheduler container
docker compose exec scheduler npm run pipeline

# Or use the wrapper, which runs the same command detached (exec -d)
./scripts/daily-pipeline.sh
```

The scheduler runs scrape and enrich only. It does not publish and runs no claude-CLI step. It runs (in `scheduler/src/pipeline.js` `STEPS`): run-scrapers → run-merge → run-dedup → run-geocode → run-enrich-flags → run-normalize → Python enricher (Ollama) → run-dedup → run-normalize → run-atest → publish-landing-pages → run-data-audit. It leaves out `run-publish.js` (publishing to `calendar_events` is a host step) and the `claude`-CLI scripts `run-enrich-search.js` / `run-enrich-from-regulamin.js` (the backend image has no `claude`; run those on the host). On a non-zero exit it sends a SendGrid `[FAIL]` email and stops. The enricher's exit 3 (some events failed) is a warning instead (`warnExitCodes`): it mails a `[WARN]` and the run goes on. On full success with zero `scraper_all` rows merged or enriched today it sends a `[WARN]`. The final `run-data-audit` step is `warnOnly`: it writes nothing, and exit 2 means "found suspect rows", so the scheduler mails a `[WARN]` with the report and continues rather than aborting the run. A 10:00 watchdog emails `[ALERT]` if the pipeline didn't run in the last 26h; it is off too unless `WATCHDOG_CRON` is set. The pipeline runs the `leszyrun-backend` and `leszyrun-enricher` images, which nothing rebuilds on merge. On 2026-12-08 they dated from 2026-11-25 and 2026-11-09, so two weeks of scraper and enricher fixes had never run nightly. At the start of every run the scheduler compares each image's build time with the newest commit on `main` touching its code (`scheduler/src/imageFreshness.js`, the public GitHub API) and mails `[WARN] LeszyRun pipeline runs stale images` with the rebuild command (`docker compose --profile docker --profile run-once build backend enricher`, listing only the stale services, run from an up-to-date `main`). It never stops the run.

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
# Step 8 finds source URLs ONLY (registration_url + regulamin_url), no field extraction.
# Step 8.1 extracts fields (distances, types, is_kids, prices, deadline, location,
# voivodeship, atest_claim) FROM the regulamin that step 8 located. The regulamin wins on
# distances EXCEPT when its set only SUBTRACTS from the scraper's. A rules
# document that drops races and adds none is a stale edition of a recurring
# series, not a correction (dropsDistances() in scripts/lib/distances.js). The regulamin can be a PDF,
# a .docx, a plain HTML page, or a public Google Drive folder/file (per-distance
# regulamins). acquireRegulamin() in scripts/lib/regulaminDocument.js handles all of
# them (PDF read natively by Claude; docx via textutil; HTML via cheerio, htmlToText;
# Drive folder = download every PDF/docx file + pdftotext/textutil + concatenate). Both
# step 8 and 8.1 need the `claude` CLI, which is NOT in the backend Docker image, so the
# scheduler container runs neither. Run them from the HOST, where `claude`, `textutil`,
# and `pdftotext` are installed. Step 8.1 writes without a flag and must run AFTER step 8.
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
# all required fields filled or locked "brak") dated today or later, not snoozed and not held
# back (see the status list above): status 'active' plus one admin_actions row each
# (payload { auto: true, via: 'run-auto-approve' }). Incomplete rows stay in
# "Do przeglądu". Dry run by default; --apply writes.
cd backend && node --env-file=../.env scripts/run-auto-approve.js --apply                # 11.5
cd backend && node --env-file=../.env scripts/publish-event-pages.js --apply             # post (manifest + OG images to Storage; commit public/data-version.json)
cd backend && node --env-file=../.env scripts/run-data-audit.js                          # post (read-only report; exit 2 = findings; includes a name whose year is earlier than its date)
```

### Admin tools for calendar management

All in the leszy.run admin (`leszy-admin/`, http://127.0.0.1:3003, API `backend/src/adminServer.js` on 127.0.0.1:3004), never in the race timing panel.

- „Do przeglądu” tab of `/calendar-events`: approve, reject or snooze pending events („Odłożone” lists the snoozed ones)
- „Duplikaty” tab of `/calendar-events`: groups of likely duplicate active future events (`GET /api/calendar-events/duplicates`); edit a row, reject one, or dismiss the group as not duplicates (`dismissed_duplicates`)
- Manual event entry: the admin UI has no form for it any more; `POST /api/calendar-events` creates one (`source: 'manual'`, `status: 'active'`)
- Calendar events API: `GET/POST/PATCH/DELETE /api/calendar-events`, plus `PATCH /api/calendar-events/:id/{approve,reject,snooze,unsnooze,revert}` (`backend/src/routes/calendarEvents.js`)

### Potential future scraper targets

- extremalny.pl: OCR/obstacle races (50-100 events)
- przeszkodowo.pl: OCR/obstacle races
- zawodybiegowe.pl: all types (200-500 events)
- ligabiegowa.pl: road running league

## regulamin_url: pick the document that SAYS it is the regulamin

Polish timing sites publish several documents per event on one page: the regulamin
plus an oświadczenie/zgoda (consent form), a GDPR clause, a course map, a poster.
A scraper that grabs "a PDF from the page" writes the wrong one, and because the
enricher extracts prices, deadline and distances FROM the regulamin, one wrong link
silently empties those fields, or fabricates them (a model asked for a fee in a
fee-less document invents one; that is where the `0–500 zł` rows came from).

Never select a regulamin by link order or by "it ends in .pdf". Use the shared
picker, `backend/src/lib/pickRegulaminUrl.js`:

```js
import { pickRegulaminFromDom } from '../../lib/pickRegulaminUrl.js'
const regulaminUrl = pickRegulaminFromDom($, { selector: 'a[href$=".pdf"]', baseUrl: BASE_URL })
```

- A positive token (`regulamin`, `regulation`, `statut`, `rules`; `IS_REGULAMIN`) in the
  document's own filename wins outright, over the deny-list too: combined documents like
  `Regulamin_..._RODO.pdf` are real.
- Otherwise a known non-regulamin name (`NOT_REGULAMIN`: `oświadcz`, `zgoda`, `mapa`,
  `klauzul`, …) in the filename or the anchor text disqualifies it.
- The deny-list is matched against the filename and anchor text only, never the
  whole URL: datasport's regulamins live under `/zapisy/portal/regulaminy/`.
- Pass `requireToken: false` ONLY when the links already come from a
  regulamin-scoped section or API field (bgtimesport's `/zawody/regulamin/id/<id>`
  page, chronotex's „Regulamin zawodów” row). zmierzymyczas does not use the option:
  `portalRegulamin` scores each document with `scoreRegulaminCandidate` and accepts one
  typed `regulamin` whatever its score, as long as the deny-list does not reject it.

Two further gates run at enrichment time, both in `run-enrich-from-regulamin.js`:

- `looksLikeRegulamin()` (`backend/src/lib/looksLikeRegulamin.js`) is a structural
  test on the document text. A keyword test cannot work here: a consent form says
  "zapoznałem się z treścią regulaminu". It returns `regulamin` / `not-regulamin` /
  `unknown`, and `unknown` is never treated as a rejection: a scanned PDF or a
  link-hub PDF extracts to nothing, which is not evidence of being wrong.
- `dropUnsupportedFields()` (`backend/src/lib/extractionEvidence.js`) deletes an
  extracted `price_from`/`price_to` when the source text contains no fee token at
  all (a 0 stays when the text says the race is free), a price offered only to some
  entrants, a `registration_deadline` with no deadline wording, and an `atest` claim
  in a text that never mentions certification. It only ever rejects.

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
pipeline step list above).

## Fixing a scraper is not enough: force the re-merge

`run-merge` only reads raw rows where `merged_at IS NULL`, so re-running a fixed
scraper updates `scraper_<source>` and `scraper_all` keeps the old value. The one
exception: a source that declares `knownColumns` in `src/scrapers/index.js` clears
`merged_at` itself on a row whose known column got a new value (`changedKnownFields`; a value
that went empty queues nothing, since the merge skips empty values). A change
in any other column needs the steps below. To propagate a correction:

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
any row whose data changed, so re-run the enrichment steps afterwards. A
corrected regulamin usually yields prices, a deadline and distances the previous
pass could not see.

Then run `run-enrich-flags.js --apply` (it sets `is_kids` and the style tags from the
distances and the name) and publish
just that source: `run-publish.js --source <source>` (dry run first, then
`--apply`). A full publish also writes every other pending diff, including
rewrites of past races.

A re-scrape is authoritative for its own record (`incomingWinsOver` in
`src/scrapers/index.js`): same source + same source_id replaces stored values, so
source regressions propagate too (except in a source's `fillOnlyFields`, which only fill an
empty value: datasport's distances, fee, deadline and `is_kids`). That is deliberate, since a URL the source no longer
publishes is not worth preserving, and `run-data-audit.js` flags the common case
(a regulamin filename whose year predates the event).

## Duplicate review: `run-dedup` reports what it will not merge

Besides the pairs it merges, `run-dedup.js` prints a "Possible duplicates — NOT
merged, review by hand" list: same city, same date, name similarity of at least
0.12 (`REVIEW_MIN_JACCARD`) but below the auto-merge bar. It never touches these; a
person decides, in the admin „Duplikaty” tab once both rows are published. The
auto-merge threshold must NOT be lowered to absorb them. The Krajenka pair sits at
jaccard 0.250 against a `> 0.25` bar, and dropping the bar starts merging separate
races that share a town and a date.

One dostartu sign-up is one event: rows of one date whose `registration_url` ends in the same `-v<id>` merge whatever the names and towns say (`mergesBySignup` in `dedup.js`, used by the merge and `run-dedup`), except when `hasHardConflict` tells them apart: a kids race, another stated distance, edition or style on the same form. `isDuplicatePair` treats every such pair as a duplicate.

Names that state different distances are different races and never merge ("VII Krokowska 5" /
"XII Krokowska 10", "… na 5 km" / "… na 10 km"): `nameDistancesConflict` in `dedup.js`, used by
the merge, `run-dedup`, `run-publish` and the „Duplikaty” tab. A record already attached to such
a row leaves it the next time it is merged (`staleLink`; clear its `merged_at` first). Its link
in `calendar_events.source_links` has to be removed by hand, or publish keeps matching it.
