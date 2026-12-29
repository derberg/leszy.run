# LeszyRun Event Enricher

Local LLM pipeline that enriches running event data in `scraper_all` (Supabase). It does two things. It finds a missing or dead `registration_url` and `regulamin_url` by reading pages about the race and by a web search (Brave Search, else SearXNG). It also extracts the other fields (prices, deadline, distances, types, kids, location, voivodeship, atest claim) from the regulamin. Only when no regulamin is found does it read the registration page or the website instead, as a weaker source. It does not search for `website`, but it fills an empty one from a verified organizer page (see URLs under Smart merge rules). Ollama does the extraction, Crawl4AI crawls pages and pypdf reads PDFs.

## Setup

```bash
cd enricher
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env  # fill in Supabase credentials
```

The enricher reads `enricher/.env` first and then the repository's root `.env` for anything still unset (`enricher/config.py`), so `BRAVE_SEARCH_API_KEY` in the root `.env` reaches a host run. Neither file overrides a variable already set in the environment.

### Dependencies

- Ollama, running locally with the `qwen3.6:27b` model (`OLLAMA_MODEL`, default in `enricher/config.py`). Every call sends `"think": false`. The model stays in memory during `enricher run` and is unloaded when the run ends, also after an error.
- Brave Search API, used for web search when `BRAVE_SEARCH_API_KEY` is set
- SearXNG, the `searxng` service of the root `docker-compose.yml` (port 8888), used when the Brave key is missing or a Brave call fails
- Crawl4AI, a headless browser for crawling JavaScript pages (dostartu.pl and others)
- pypdf, for PDF text extraction from regulamin documents

```bash
# Start SearXNG (the service is defined in the repository's root docker-compose.yml)
docker compose up -d searxng

# Verify Ollama has the model
ollama list | grep qwen3.6
# If missing: ollama pull qwen3.6:27b
```

## Commands

### `enricher run`: enrich events

Processes future events (`date` today or later) in `scraper_all` whose `enriched_at` is NULL. A default run also re-reads an already-enriched row whose published `calendar_events` row (pending or active) still misses a required field, once its last enrichment is 7 days old (`select_rechecks`, `RECHECK_AFTER_DAYS` in `enricher/pipeline.py`). The steps are listed under Pipeline steps below.

```bash
python -m enricher run                    # all un-enriched future events, plus the 7-day rechecks
python -m enricher run --limit 10         # first 10 only
python -m enricher run --dry-run          # preview without writing
python -m enricher run --force            # re-process already-enriched future events
python -m enricher run --incomplete       # re-process enriched future events still missing fields
python -m enricher run --resume           # skip events from most recent run log
python -m enricher run --force --limit 5  # re-enrich 5 events
```

Flags:
- `--dry-run` shows what would change and writes nothing to Supabase.
- `--force` re-processes future events that already have `enriched_at` set.
- `--incomplete` re-processes already-enriched future events that still miss at least one enrichable field (`registration_url`, `regulamin_url`, `registration_deadline`, `price_from`, `voivodeship`, `is_kids`, `distances`, `event_types`). A missing `price_to` alone does not count when `price_from` is set, since many events have a single flat fee. It cannot be combined with `--force`.
- `--resume` skips events that reached the merge step in the most recent JSONL run log.
- `--limit N` processes at most N events.

Performance: LLM inference on the 27B model takes most of the time.

### `enricher sync`: push to calendar_events

After enrichment, pushes data from `scraper_all` to the public `calendar_events` table. It matches by `source` + `source_id` and falls back to `name` + `date`. A row counts as enriched when `enriched_at` (this pipeline) or `enriched_search_at` (`backend/scripts/run-enrich-search.js`) is set, and `--since` compares against either one.

```bash
python -m enricher sync --since today --dry-run   # preview today's changes
python -m enricher sync --since yesterday          # push yesterday + today
python -m enricher sync --since 2026-04-04         # from specific date
python -m enricher sync                            # push ALL enriched events
```

A field changes when `scraper_all` has a value that differs from the calendar row. `website` is the exception: it only fills an empty one. Fields in `locked_fields` are never written (see below).

The output shows before and after for each field:
```
  WOULD UPDATE: Dyszka z Kija – Marsz Nordic Walking 2026
    price_from                (empty) → 50
    price_to                  (empty) → 150
    registration_deadline     (empty) → 2026-04-09
    website                   (empty) → https://www.kuzniakultury.pl
```

### `audit`: URL review (report-only by default, `--apply` nulls bad URLs)

`audit` reviews outbound URL fields on `calendar_events` (events dated `--since` or later, default today, rejected events skipped) and writes a JSONL report of how each URL looks to an LLM. The default fields are `registration_url` and `regulamin_url`; `website` is still accepted through `--fields`. By default it is read-only.

With `--apply`, a URL is set to NULL on both `calendar_events` and the matching `scraper_all` row (matched by `source` + `source_id`, and only while the `scraper_all` URL still equals the audited URL) when:
- the verdict is `mismatch` at confidence ≥ `--apply-confidence` (default 0.8), or
- the verdict is `uncertain`, at any confidence, unless `--keep-uncertain` is passed.

A field listed in the row's `locked_fields` is never nulled. Match, skipped and error rows are never touched. After applying, run `python -m enricher run --incomplete` to re-fill the nulled fields on `scraper_all`, then `python -m enricher sync` to push them to `calendar_events`.

```bash
# Audit the registration_url and regulamin_url of all future events (report only)
python -m enricher audit

# Limit, custom date, multiple fields, custom threshold
python -m enricher audit --limit 50 \
    --since 2026-05-01 \
    --fields website,registration_url \
    --confidence-threshold 0.85

# Apply decisions: null mismatched and uncertain URLs on calendar_events and scraper_all
python -m enricher audit --apply
python -m enricher audit --apply --apply-confidence 0.9   # stricter bar for mismatches
python -m enricher audit --apply --keep-uncertain         # null mismatches only

# Continue the most recent audit report, appending to the same file
python -m enricher audit --apply --resume
```

Verdicts (one JSONL line per `(event_id, field)`):
- `match`: the URL is clearly about this event
- `mismatch`: the URL points to a different, wrong-year or unrelated page. An HTTP 4xx answer, a domain confirmed NXDOMAIN against 1.1.1.1, and (for `website` only) a file-share host or a non-HTML response are a `mismatch` at confidence 1.0 with no LLM call.
- `uncertain`: the LLM could not tell from the content
- `skipped_social`: Facebook, Instagram, YouTube and other social hosts are left alone
- `skipped_dead`: HTTP 5xx, a DNS or SSL failure, a timeout, or a non-HTML response on `registration_url` / `regulamin_url`
- `error`: the LLM call failed or returned unparseable output, or the full crawl took longer than 300 s

The audit aborts when more than 25% of the last 40 fetches failed DNS, since a stuck local resolver would otherwise record false `skipped_dead` verdicts. Rerun with `--resume` after fixing the resolver.

Hybrid path: a fast HTTP fetch and HTML parse come first. The audit falls back to a full Crawl4AI crawl when the fast-path content is thin (title under 10 characters or body under 500), when the verdict is `uncertain`, or when the confidence is below `--confidence-threshold` (default 0.8). An `uncertain` from the full crawl becomes a `match` when the URL's host or path carries the event name (`url_slug_matches_event`).

Report file: `logs/audit-<timestamp>.jsonl` under the working directory (`enricher/logs/` for a run from `enricher/`). Shape per line:
```json
{"event_id": "...", "event_name": "...", "event_date": "...",
 "event_location": "...", "event_voivodeship": "...",
 "field": "registration_url", "url": "...", "final_url": "...",
 "verdict": "match", "confidence": 0.92, "path": "fast",
 "reasoning": "...", "evidence": {"title": "...", "meta_description": "...", "h1": [...], "body_sample": "..."},
 "checked_at": "2026-04-20T14:32:10+00:00"}
```

### `locked_fields` on calendar_events

When an admin edits a data field through the admin PATCH endpoint, that field name is appended to `calendar_events.locked_fields`. The enricher `sync` command never overwrites a locked field, and `audit --apply` never nulls one, so human corrections stay. To unlock, edit `locked_fields` directly (the admin endpoint respects an explicit `locked_fields` value in the request body).

## What it enriches

Two separate jobs:

1. Find URLs. Discovery and a web search look for the two source-of-truth URLs only: `registration_url` and `regulamin_url`. `website` is not searched for.
2. Extract fields from the regulamin, whatever its format: a PDF (pypdf), a `.docx` (stdlib zip+XML, `steps/docs.py`), a plain HTML page (Crawl4AI), a public Google Drive folder or file of per-distance regulamins (each downloaded, extracted and concatenated), or a public Google Doc (read through its PDF export). The registration page, the website and the followed subpages are used to discover the regulamin. Their content reaches extraction only when the event has no regulamin at all, as a secondary source (see Pipeline steps).

| Field | Source | Notes |
|-------|--------|-------|
| `registration_url` | Discovery, then web search (Brave, else SearXNG), plus the verification gate | Fills an empty URL, or replaces a dead one, only with a confirmed candidate. A form found by discovery skips the gate. See Verification gate below. |
| `regulamin_url` | Discovery, web search, or a PDF linked from a crawled page | Same gate as `registration_url`. A PDF found by following a link from a scraper-declared page is not gated. Read as described in job 2 above. |
| `distances` | Regulamin | Replaces the stored list only when the regulamin lists more distances. Without a regulamin it only fills an empty field. |
| `event_types` | Regulamin | `[trail, uliczny, nocny, ocr, nordic walking, ultra, charytatywny]`. Written only when a regulamin was read. The merge never drops trail, ocr, charytatywny or nordic walking that the row already carries. |
| `price_from` | Regulamin | Cheapest adult entry tier. Looks for "opłata startowa" tables with date tiers. |
| `price_to` | Regulamin | Most expensive adult entry tier (race-day, "w dniu biegu"). |
| `registration_deadline` | Regulamin | YYYY-MM-DD, on the race day or up to 120 days before it, else dropped. Fills an empty field only. |
| `voivodeship` / `location` | Regulamin (only if empty) | Never overwrites a stored value: the scraper's or the geocoder's is more reliable. |
| `is_kids` | Regulamin | True if any distance is ≤ 1 km or a dedicated children's race or category exists. Children inside a family or team category do not count. |
| `atest_claim` | Regulamin | `{ certified, distances_km }`: whether the regulamin says the course has a PZLA atest. Written only when the document mentions atest, certyfikat, AIMS or a course measurement (`atest_claim_from` in `steps/merge.py`), never from the registration-page fallback. The backend's `run-atest.js` publishes an atest only where the PZLA register backs it. |
| `website` | Not searched | Fills an empty `website` only: from an organizer page that discovery found, from a verified registration hit that is a site root, or from the race's own site behind a rejected older-edition page (see URLs under Smart merge rules). |

## How it works

### Pipeline steps (per event)

1. URL validation. A HEAD request on the existing `registration_url` and `regulamin_url`, with a GET when HEAD fails or proves no body. Each URL gets a `kind`: `pdf`, `docx`, `drive_folder`, `drive_file` (a Google Doc counts as one) or `html`.
2. Discovery (`steps/discover.py`). For a missing or dead URL, reads the event's own website and web results for the race's name and town, at most 5 seed pages and 12 pages in total. It takes links only from a page that names the race, its town and its year.
3. Search (`steps/search.py`). For what discovery did not find, runs one query per field. It filters out aggregator domains, a blocklist and unaccepted TLDs, and a regulamin hit must say it is a regulamin. When no registration URL turns up, it takes the sign-up link on the home page of the organizer's site.
4. Crawl4AI. Crawls the HTML pages (registration page, HTML regulamin, and the website when there is no regulamin), then up to 5 keyword-matched followup pages and up to 2 linked PDFs. PDF, docx and Drive regulamins are not crawled; they go to step 5.
5. Regulamin extraction, by `kind`: PDF is downloaded and read with pypdf (`steps/pdf.py`); docx is read with stdlib zip+XML (`steps/docs.py`); a Drive folder or file is downloaded through the direct-download endpoint, each file extracted and the texts concatenated (`steps/docs.py`); HTML was already crawled in step 4. A PDF whose download fails falls back to crawling the URL.
6. Verification gate (`steps/verify.py`). Every search-derived candidate is confirmed against its extracted content before the merge can adopt it. Crawled pages from a rejected hit's host are dropped, except the row's own declared pages, and other races' lines ("Najbliższe zawody" lists) are stripped from what is left. See Verification gate below.
7. Regex pre-pass and keyword chunks (`steps/regex_prepass.py`, `steps/chunks.py`). Price, deadline and distance windows from the regulamin go to the top of the LLM prompt as hints.
8. Ollama LLM (`steps/llm.py`). Sends the event data and the regulamin content to the model, which returns structured JSON. When the event has no regulamin at all, the registration page or the website is sent instead, labelled as not the regulamin.
9. Price fallback. When the regulamin names no fee, the regex pre-pass reads up to 2 pages that the regulamin links on its own host, for the price only.
10. Smart merge (`steps/merge.py`). Compares the LLM output with the stored data. Safety rules prevent bad updates.
11. Second pass. When the merge picked a regulamin this run did not read, the pipeline reads it and extracts again from the document itself.

### Preflight and run health

Both `enricher run` and `enricher audit` launch a browser before they process any event, and exit 1 when it does not start. Playwright pins one exact Chromium revision, so upgrading Playwright in the venv leaves the installed browser behind and Crawl4AI stops working. The failure is silent: `_crawl_url` catches the launch error and returns nothing, so each page is logged as `failed`, exactly like a site being down. Between 2026-08-05 and 2026-09-11 the enricher ran that way over roughly 360 events, extracting from linked PDFs alone, and every run still exited 0.

To install the browser that the current Playwright expects, run:

```bash
cd enricher && .venv/bin/playwright install chromium
```

A run also fails at the end if it attempted at least 5 page crawls and none of them succeeded. Individual sites fail often, so only a total shutout counts as a broken crawler. The summary reports the ratio on every run:

```
crawled: 3/3 pages
```

A failed Ollama warm-up aborts the same way. It used to print a message and exit 0.

Only an Ollama timeout stops the run part-way: a stuck model would hold every next event for the full 600 s too. Any other failure fails one event and the run goes on; a Supabase write that times out is retried twice first. On 2026-12-14 a timed-out Supabase write after event 9 of 46 was read as an LLM timeout, the run stopped and exited 0, and 37 events were left un-enriched while the automation ran the later stages.

Exit codes of `enricher run`:

| Code | Meaning |
|---|---|
| 0 | every event processed |
| 1 | the run stopped: Ollama timed out, the browser or the warm-up failed, or no crawl succeeded |
| 3 | the run finished, but some events failed; they keep `enriched_at` NULL, so the next run retries them, and the rest were written |

When the scheduler container's pipeline runs `enricher run`, exit 1 sends the SendGrid `[FAIL]` mail and stops the pipeline. Exit 3 is a warning (`warnExitCodes` in `scheduler/src/pipeline.js`): it sends a `[WARN]` mail with the report and the later steps run.

### Verification gate

A URL that a search produced carries no organizer guarantee, so it is confirmed
before it is written. A scraper column and a deterministically derived dostartu
statute are not searched values and are never gated. A registration form that
discovery took from a page about this edition skips the gate too, because a
Microsoft or Google form shows only a script shell to a fetch. A regulamin that
discovery found is still judged.

The gate judges a candidate against content the pipeline already extracted, so
it adds no fetch for an HTML page. A PDF, `.docx` or Drive candidate is judged
on its extracted text. Reading raw bytes instead lets an event-name token in PDF
metadata stand in as evidence.

The ladder runs cheapest first:

1. A half-marathon address for a marathon, or the reverse (`race_kind_conflict`). Drop it.
2. No content for the candidate. Drop it.
3. `page_matches_event()` fails. Drop it, with no model call.
4. The page names another edition, misses the race's year, offers nothing to sign up with (for `registration_url`), or only lists several races' regulamins (for `regulamin_url`). Drop it, with no model call.
5. Otherwise Ollama returns `match`, `mismatch` or `uncertain`. An `uncertain`
   gets one rescue through `url_slug_matches_event()`. Only a `match` survives.

A plus-timing form whose slug carries the event's year passes without a read,
because the site answers every automated client with a bot challenge
(`is_plus_timing_form_for_event_year`).

The token check rejects but never approves. A regulamin for the same race in the
wrong year passes it, and the model rejects that case. Measured on 2026-09-05,
the model returned `mismatch` at 0.95 confidence for a wrong-year regulamin and
`match` at 0.95 for the correct one.

A drop leaves the field empty, which a later run retries. Every candidate and
its verdict is recorded under `steps.verify` in the run log.

### Bare origins are rejected on shape

The name check cannot see a site root. A registration platform's root serves the
platform's whole event listing, so every event name on it appears on that page
and the check passes for all of them. `is_bare_origin()` in `steps/merge.py`
therefore drops a path-less candidate before the check runs, for both
`registration_url` and `regulamin_url`: a sign-up form and a rules document both
sit at a specific address, never at a homepage. A query string or a fragment
counts as an address, so a form like
`zapisy.inessport.pl/index.php?act=zgloszenie-zawodnika&event=1504` survives.

This only touches the enricher's own candidates. A scraper's value comes from
the source's own button and is left alone. A site root that the verify gate
confirmed as the race's own page can still become an empty `website` (see URLs
below).

### Smart merge rules

Prices:
- The prompt tells the LLM to prefer the regulamin's price table.
- The merge only fills an empty price. A stored non-zero price is kept; a stored 0 can be replaced, because dostartu writes 0 whenever it collects no fee itself.
- price_from must be ≤ price_to; when the result would be inverted, both are dropped
- Allows 0 for free events ("bezpłatne")
- Rejects negative prices

Event types:
- Written only when a regulamin was read. Without one the field is left as it is.
- The LLM's set replaces the stored one. If the LLM dropped a trail, ocr, charytatywny or nordic walking tag that the row carries, the merge keeps the union of both sets instead.
- The prompt has no default type: an empty list is an answer. "przełajowy", "cross" and "górski" mean trail for an adult race; a kids-only race gets no style.

URLs:
- Never nulls a working URL without a replacement candidate
- An empty or dead URL is replaced only by a candidate that passes a live event-name relevance check (`verify_url_relevance`). A form found by discovery and a plus-timing form for the event's year skip that check.
- A path-less domain is never adopted for either URL field (see Bare origins above)
- `website` is never searched for and only ever fills an empty field: from an organizer page discovery found (one whose address names the race and that links a regulamin on its own host), from a verified registration hit that is a site root (`_merge_website`, never a platform or aggregator root), or from the race's own site behind a search hit the gate rejected for showing an older edition (`race_site_root`)

Voivodeship and location:
- Only fill an empty field, never overwrite a stored value (the scraper or the geocoder has the better evidence)

Registration deadline:
- Must be in YYYY-MM-DD format
- Must fall on the race day or up to 120 days before it, else it is dropped (`DEADLINE_MAX_DAYS_BEFORE`, the same rule as `backend/src/lib/registrationDeadline.js`)
- Only fills an empty field

## Logs

Run logs are JSONL files in `logs/` under the working directory (`enricher/logs/` for a run from `enricher/`). One file per run, named `run-YYYY-MM-DDTHHMMSS.jsonl`. `--resume` reads the most recent one.

## Tests

```bash
cd enricher
source .venv/bin/activate
python -m pytest tests/ -v
```

## Typical workflow

```bash
cd enricher && source .venv/bin/activate

# 1. Start SearXNG (only needed without a Brave key, or as its fallback)
docker compose up -d searxng

# 2. Enrich new events
python -m enricher run

# 3. Review what would be pushed to calendar_events
python -m enricher sync --since today --dry-run

# 4. Push to public table
python -m enricher sync --since today
```
