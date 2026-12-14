# LeszyRun Event Enricher

Local LLM pipeline that enriches running event data in `scraper_all` (Supabase). It does two things: (1) finds the `registration_url` and `regulamin_url` via SearXNG, and (2) extracts every other field (prices, deadlines, distances, types, kids) **from the regulamin only**. It does not enrich `website`. Uses Ollama for extraction, SearXNG for URL discovery, Crawl4AI for page crawling, and pypdf for PDF parsing.

## Setup

```bash
cd enricher
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env  # fill in Supabase credentials
```

### Dependencies

- **Ollama** — running locally with `qwen2.5:72b-instruct-q4_0` model
- **SearXNG** — Docker container for web search (finding missing URLs)
- **Crawl4AI** — headless browser for crawling SPAs (dostartu.pl etc.)
- **pypdf** — PDF text extraction for regulamin documents

```bash
# Start SearXNG
docker compose up -d

# Verify Ollama has the model
ollama list | grep qwen2.5
# If missing: ollama pull qwen2.5:72b-instruct-q4_0
```

## Commands

### `enricher run` — Enrich events

Processes un-enriched events in `scraper_all` through 6 steps: URL validation → SearXNG search → Crawl4AI crawl → pypdf PDF extraction → Ollama LLM extraction → smart merge.

```bash
python -m enricher run                    # all un-enriched future events
python -m enricher run --limit 10         # first 10 only
python -m enricher run --dry-run          # preview without writing
python -m enricher run --force            # re-process already-enriched events
python -m enricher run --incomplete       # re-process enriched events still missing fields
python -m enricher run --resume           # skip events from most recent run log
python -m enricher run --force --limit 5  # re-enrich 5 events
```

**Flags:**
- `--dry-run` — shows what would change, doesn't write to Supabase
- `--force` — re-processes events that already have `enriched_at` set
- `--incomplete` — re-processes already-enriched future events that are still missing at least one enrichable field (`registration_url`, `regulamin_url`, `registration_deadline`, `price_from`, `voivodeship`, `is_kids`, `distances`, `event_types`). `price_to` alone is ignored when `price_from` is set, since many events have a single flat fee. Mutually exclusive with `--force`.
- `--resume` — skips events already in the most recent JSONL run log
- `--limit N` — process at most N events

**Performance:** dominated by LLM inference on the 72B model (q4 quant).

### `enricher sync` — Push to calendar_events

After enrichment, pushes data from `scraper_all` to the public `calendar_events` table. Matches by `source+source_id`.

```bash
python -m enricher sync --since today --dry-run   # preview today's changes
python -m enricher sync --since yesterday          # push yesterday + today
python -m enricher sync --since 2026-04-04         # from specific date
python -m enricher sync                            # push ALL enriched events
```

**Output shows before → after for each field:**
```
  WOULD UPDATE: Dyszka z Kija – Marsz Nordic Walking 2026
    price_from                (empty) → 50
    price_to                  (empty) → 150
    registration_deadline     (empty) → 2026-04-09
    website                   (empty) → https://www.kuzniakultury.pl
```

### `audit` — URL review (report-only by default, `--apply` nulls mismatches)

`audit` reviews outbound URL fields on `calendar_events` (future events only) and writes a JSONL report of how each URL looks to an LLM. By default it is read-only. With `--apply`, any URL the LLM calls a `mismatch` at confidence ≥ `--apply-confidence` (default 0.8) is set to NULL on BOTH `calendar_events` AND the matching row in `scraper_all` (matched by `source` + `source_id`, with a safety check that the scraper_all URL still equals the audited URL). Match / uncertain / skipped rows are never touched. After applying, run `python -m enricher run --incomplete` to re-fill the nulled fields on scraper_all, then `python -m enricher sync` to push them to calendar_events.

```bash
# Audit all future events' `website` URLs (report only)
python -m enricher audit

# Limit, custom date, multiple fields, custom threshold
python -m enricher audit --limit 50 \
    --since 2026-05-01 \
    --fields website,registration_url \
    --confidence-threshold 0.85

# Apply decisions: null mismatched URLs on calendar_events
python -m enricher audit --apply
python -m enricher audit --apply --apply-confidence 0.9   # stricter bar
```

**Verdicts** (one JSONL line per `(event_id, field)`):
- `match` — the URL is clearly about this event
- `mismatch` — the URL points to a different / wrong-year / unrelated page
- `uncertain` — LLM could not tell from the content
- `skipped_social` — Facebook / Instagram / YouTube etc. — left alone
- `skipped_dead` — HTTP 4xx/5xx, timeout, non-HTML response
- `error` — LLM call failed or returned unparseable output

**Hybrid path:** fast HTTP fetch + HTML parse first (cheap). Falls back to Crawl4AI full crawl when fast-path content is thin (title < 10 chars OR body < 500 chars), when verdict is `uncertain`, or when confidence < `--confidence-threshold` (default 0.8).

Report file: `enricher/logs/audit-<timestamp>.jsonl`. Shape per line:
```json
{"event_id": "...", "event_name": "...", "event_date": "...",
 "event_location": "...", "event_voivodeship": "...",
 "field": "website", "url": "...", "final_url": "...",
 "verdict": "match", "confidence": 0.92, "path": "fast",
 "reasoning": "...", "evidence": {"title": "...", "h1": [...], "body_sample": "..."},
 "checked_at": "2026-04-20T14:32:10+00:00"}
```

### `locked_fields` on calendar_events

When an admin edits a data field via the admin UI / PATCH endpoint, that field name is auto-appended to `calendar_events.locked_fields`. The enricher `sync` command never overwrites a locked field, so human corrections are sticky. To unlock, edit `locked_fields` directly (the admin endpoint respects an explicit `locked_fields` value in the request body).

## What it enriches

Two distinct jobs:

1. **Find URLs** — SearXNG searches for the two source-of-truth URLs only: `registration_url` and `regulamin_url`. `website` is intentionally **not** searched or enriched.
2. **Extract fields from the regulamin ONLY** — every other field is extracted from the regulamin, whatever its format: a PDF (pypdf), a `.docx` (stdlib zip+XML, `steps/docs.py`), a plain HTML page (Crawl4AI), or a public Google Drive folder/file of per-distance regulamins (each downloaded, extracted, and concatenated). The registration page, website, and navigated followups are used only to *discover* the regulamin — their content never reaches field extraction.

| Field | Source | Notes |
|-------|--------|-------|
| `registration_url` | SearXNG search (+ verification gate) | Replaces empty/dead URLs only with a candidate the gate confirms. See Verification gate below. |
| `regulamin_url` | SearXNG search / PDF links discovered while crawling | Same gate as `registration_url`. A PDF found by following a link inherits the trust of the page it came from. Downloaded and parsed via pypdf. |
| `distances` | **Regulamin only** | Only overwrites if the regulamin lists MORE distances than existing. |
| `event_types` | **Regulamin only** | `[trail, uliczny, nocny, ocr, nordic walking, ultra, charytatywny]`. Merge never downgrades trail/ocr → uliczny. |
| `price_from` | **Regulamin only** | Cheapest adult entry tier. Looks for "opłata startowa" tables with date tiers. |
| `price_to` | **Regulamin only** | Most expensive adult entry tier (race-day/"w dniu biegu"). |
| `registration_deadline` | **Regulamin only** | YYYY-MM-DD. Rejects deadlines >1 year from event date (catches hallucinations). |
| `voivodeship` / `location` | **Regulamin only** (only if empty) | NEVER overwrites existing — scraper's geocoded value is more reliable. |
| `is_kids` | **Regulamin only** | true if any distance ≤ 1 km OR dedicated children's category exists. |
| `atest_claim` | **Regulamin only** | `{ certified, distances_km }`: whether the regulamin says the course has a PZLA atest. Written only when the document mentions atest, certyfikat or AIMS (`atest_claim_from`), never from the registration-page fallback. The backend's `run-atest.js` publishes an atest only where the PZLA register backs it. |

## How it works

### Pipeline steps (per event)

1. **URL Validation** — HEAD check on existing registration_url, regulamin_url. Classifies each by `kind`: `pdf` / `docx` / `drive_folder` / `drive_file` / `html`.
2. **SearXNG Search** — for missing or dead registration_url / regulamin_url, searches the web. Filters out aggregator domains.
3. **Crawl4AI** — crawls alive HTML regulamins (and registration/landing pages, to *discover* the regulamin — e.g. a PDF link on a stub registration page). PDF / docx / Drive regulamins are NOT crawled here; they go to step 4. Crawled registration/followup content is NOT used for field extraction.
4. **Regulamin extraction** — by `kind`: PDF → download + pypdf (`steps/pdf.py`); docx → stdlib zip+XML (`steps/docs.py`); Drive folder/file → download each file via the direct-download endpoint, extract per type, concatenate (`steps/docs.py`); HTML → already crawled in step 3. PDFs fall back to crawling the URL if download fails (SPA wrappers).
5. **Keyword Chunk Extraction** — scans the **regulamin content only** for price/deadline/distance keywords. Focused windows go at the top of the LLM prompt.
6. **Ollama LLM** — sends event data + **regulamin content only** to the model. Returns structured JSON. (No registration/website content is included.)
7. **Verification gate** (`steps/verify.py`) — every search-derived candidate is confirmed before merge can adopt it. See Verification gate below.
8. **Smart Merge** — compares LLM output with existing data. Safety rules prevent bad updates. `website` is never written.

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

The scheduler container's pipeline treats exit 3 as a warning (`warnExitCodes` in `scheduler/src/pipeline.js`): it mails the report and runs the later steps. Exit 1 stops the pipeline.

When the scheduler container runs `enricher run`, exit 1 sends the SendGrid `[FAIL]` mail and stops the pipeline; exit 3 sends a `[WARN]` mail and the pipeline goes on.

### Verification gate

A URL that a search produced carries no organizer guarantee, so it is confirmed
before it is written. A scraper column and a deterministically derived dostartu
statute are not searched values and are never gated.

The gate judges a candidate against content the pipeline already extracted, so
it adds no fetch for an HTML page. A PDF, `.docx` or Drive candidate is judged
on its extracted text. Reading raw bytes instead lets an event-name token in PDF
metadata stand in as evidence.

The ladder runs cheapest first:

1. No content for the candidate. Drop it.
2. `page_matches_event()` fails. Drop it, with no model call.
3. Otherwise Ollama returns `match`, `mismatch` or `uncertain`. An `uncertain`
   gets one rescue through `url_slug_matches_event()`. Only a `match` survives.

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
live at a specific address, never at a homepage. A query string or a fragment
counts as an address, so a form like
`zapisy.inessport.pl/index.php?act=zgloszenie-zawodnika&event=1504` survives.

This only touches the enricher's own candidates. A scraper's value comes from
the source's own button and is left alone.

### Smart merge rules

**Prices:**
- Regulamin prices are authoritative (prompt instructs LLM to prefer them)
- price_from must be ≤ price_to (rejects if swapped)
- Allows 0 for free events ("bezpłatne")
- Rejects negative prices

**Event types:**
- Never downgrades specific types (trail, ocr, charytatywny) to the generic default (uliczny)
- When LLM has page content: can add new types, can upgrade uliczny → trail
- When LLM has no content: additive only, respects terrain conflicts (trail vs uliczny)
- "przełajowy", "cross", "górski" → always trail

**URLs:**
- Never nulls a working URL without a replacement candidate
- Dead/empty URLs only replaced when a search candidate passes a live event-name relevance check
- A path-less domain is never adopted for either URL field (see Bare origins above)
- `website` is never written (field dropped from the enricher)

**Voivodeship:**
- Only fills empty — never overwrites existing (scraper has geocoding evidence)

**Registration deadline:**
- Must be YYYY-MM-DD format
- Rejected if more than 1 year from event date (catches LLM year hallucinations)

## Logs

Run logs are JSONL files in `logs/` (or repo root `logs/` depending on working directory). One file per run, named `run-YYYY-MM-DDTHHMMSS.jsonl`. Used for `--resume` support.

## Tests

```bash
cd enricher
source .venv/bin/activate
python -m pytest tests/ -v
```

## Typical workflow

```bash
cd enricher && source .venv/bin/activate

# 1. Start SearXNG
docker compose up -d

# 2. Enrich new events
python -m enricher run

# 3. Review what would be pushed to calendar_events
python -m enricher sync --since today --dry-run

# 4. Push to public table
python -m enricher sync --since today
```
