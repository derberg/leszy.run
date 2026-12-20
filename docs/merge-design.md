# Scraper merge design: priority-based dedup through `scraper_all`

How raw scraper rows become one row per race in `scraper_all`, and how `scraper_all` reaches
`calendar_events`. The code is `mergeIntoScraperAll()` and `publishToCalendar()` in
`backend/src/scrapers/index.js`, with the source ranks in `SOURCE_PRIORITY`
(`backend/src/scrapers/dedup.js`). The order of every pipeline step and how to run it are in
[scrapers.md](scrapers.md) and the `calendar-pipeline` skill.

## Problem

The first dedup filled empty fields but never overwrote them, so the first source to create a
row owned it. If maratonypolskie (low quality) created an event first, dostartu's better data
was ignored. This design replaced it with a merge where a better source overwrites a worse one.

## Flow

```
scraper_dostartu ─────────┐
scraper_elektronicznezapisy ┤
scraper_datasport ────────┤──► scraper_all ──► (geocode, normalize, enrich) ──► calendar_events
scraper_maratonypolskie ──┤
… (43 sources) ───────────┘
```

- Merge: raw `scraper_*` tables → `scraper_all`, priority-based dedup, no normalization
  (`scripts/run-merge.js`, or `POST /api/scrapers/merge` on the admin API).
- In between, still on `scraper_all`: `run-dedup.js` (merges duplicate `scraper_all` rows), `run-geocode.js` (lat/lng and
  voivodeship), `run-normalize.js` (voivodeship casing, event types, distance format) and the
  enrichers.
- Publish: `scraper_all` → `calendar_events` (`scripts/run-publish.js`). It has no API
  endpoint, and the scheduler does not run it.

## Source priority

`SOURCE_PRIORITY` in `backend/src/scrapers/dedup.js`: a lower number wins, and a source missing
from the map counts as 99. Sources with the same number never overwrite each other. The four
sources of the original design keep their order:

| Source | Rank | Why |
|--------|------|-----|
| dostartu | 1 | Only API source. Has coordinates, structured distances, registration URLs, an end date, regulamin |
| elektronicznezapisy | 4 | Has registration URLs, regulamin PDFs, detects cross-source links |
| datasport | 7 | Good distance extraction, has regulamin PDF, but no registration URL |
| maratonypolskie | 9 | Listing only: name, date, location, single distance. No URLs |

Most timing-company sources rank 3. superczas (10) ranks below maratonypolskie. The
biegiwpolsce scraper, rank 2 in the original design, was removed on 2026-11-04: the site
blocks automated clients and its terms forbid bulk download.

## `scraper_all` table

| Column | Type | Notes |
|--------|------|-------|
| id | uuid | PK |
| name | text | NOT NULL |
| date | date | NOT NULL |
| registration_deadline | date | From a raw `end_date` or `registration_deadline`, kept only when plausible for the date (`rowDeadline()`) |
| location | text | |
| voivodeship | text | |
| lat, lng | numeric(9,6) | |
| distances | text | Raw distance string (not yet parsed into an array) |
| event_type | text | Single type (dostartu) |
| event_types | text[] | Type array |
| registration_url | text | |
| regulamin_url | text | Single URL (or the first of `regulamin_urls`) |
| regulamin_urls | text[] | Array (elektronicznezapisy) |
| website | text | The raw `website` or `external_website` |
| is_kids | boolean | NOT NULL DEFAULT false |
| price_from, price_to | integer | Rounded to whole złoty by `toIntPrice()` |
| source | text | NOT NULL, the source whose data won |
| source_id | text | |
| source_url | text | |
| source_links | jsonb | Every source that matched: `[{source, source_id, source_url}, ...]` |
| merged_at, created_at | timestamptz | |
| enriched_at, enriched_regulamin_at, enriched_search_at | timestamptz | Reset to NULL when a merge changes a field |
| atest_claim, atest | jsonb | Course atest (`20261116100000_course_atest.sql`) |

Unique constraint: `(source, source_id)`.

## Merge rules (raw → `scraper_all`)

Sources run in priority order, and each source reads only its rows with `merged_at IS NULL`.
A raw row is skipped (and stamped `merged_at`) when it is dated before today, not a running
event (cycling, swimming, multisport, walking rallies and similar), a volunteer form, a
training session, a virtual or foreign event, a placeholder, or a known junk listing.

For each other raw row:
1. Find its match in `scraper_all`: first a row whose `source_links` holds this
   `(source, source_id)`, then a fuzzy match on the same date (a similar name, or a less similar name in the same
   city, and no conflicting distinguishing tags). A row whose city conflicts with the raw row's is never a
   match, and a raw row linked to such a row is detached from it.
2. If a match is found:
   - The incoming row wins when its source has a better rank, or when it is a fresh fetch of
     the same record (same source and `source_id`).
   - A winning row overwrites every non-null field and becomes the row's `source`.
   - A losing row only fills fields that are NULL or empty.
   - Its link is always added to `source_links`.
3. If no match: insert a new row.

## Publish rules (`scraper_all` → `calendar_events`)

`publishToCalendar()`, header comment in `backend/scripts/run-publish.js`:

- A row with no `calendar_events` match is inserted with status `pending`, for the admin's
  review (or `run-auto-approve.js`).
- A rejected `calendar_events` row is never touched.
- A fuzzy match (same date, similar name) is skipped and reported for the admin.
- An existing row is updated conservatively, and fields in its `locked_fields` are never
  changed:
  - location, voivodeship, lat/lng, registration_url, website and registration deadline are
    only filled when empty;
  - regulamin_url, prices and the atest follow the row's own source record;
  - distances are filled when empty, or replaced when the source lists more of them;
  - event types are merged: existing ones are kept, new ones added (and `dzieci` for kids'
    events), but a second terrain type is never added;
  - a name the listing cut with "..." takes the full name, unless the name is locked;
  - the date moves only when the row's own source record moved the race
    (`backend/src/lib/publishDateMove.js`).

## Example

"Bieg Nocny Kraków" exists in 3 sources:

1. dostartu runs first (rank 1): it creates the `scraper_all` row with name, date, location,
   `lat/lng`, `distances: "5 km, 10 km, 21.1 km"`, `registration_url`, `regulamin_url`.
2. elektronicznezapisy matches it (rank 4): it adds `regulamin_urls` and `website` (empty
   before). It does not overwrite name, distances or registration_url.
3. maratonypolskie matches it (rank 9): every field it has is already filled, so it adds only
   its link.

The final `scraper_all` row has dostartu's core data, elektronicznezapisy's regulamin list and
website, and `source_links` with all 3 sources.

The later steps normalize the row (distance format, event types; coordinates already come from
dostartu), and publish inserts it into `calendar_events` as `pending`, with the distances as
an array.

## API endpoints

Served by the leszy.run admin API (`backend/src/adminServer.js`, http://127.0.0.1:3004,
`cd backend && npm run dev:admin`), not by the race timing backend on :3001.

| Endpoint | What it does |
|----------|-------------|
| `POST /api/scrapers/run` | Scrape raw data into `scraper_*` tables |
| `POST /api/scrapers/merge` | Merge only: raw → `scraper_all` |
| `POST /api/scrapers/enrich` | LLM enricher on `calendar_events` |
| `POST /api/scrapers/resolve-urls` | Brave Search for missing registration URLs |
