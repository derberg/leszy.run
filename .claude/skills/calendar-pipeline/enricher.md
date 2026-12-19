# Python enricher

### Python Enricher — PRIMARY enrichment tool

**Location:** `enricher/` directory

**Tech stack:**
- **Ollama** — local LLM (qwen3.6:27b, called with thinking off) for field extraction
- **Brave Search API** — web search for URL discovery when `BRAVE_SEARCH_API_KEY` is set (passed to the enricher container by docker-compose). **SearXNG** (Docker) is the fallback when the key is missing or a Brave call fails. Measured 2026-11-08: SearXNG returned nothing for 47 of 48 queries, because every engine it proxies answered with a CAPTCHA, a 429 or an access denial; it had been that way since at least mid-October
- **Crawl4AI** — headless browser for crawling SPAs (dostartu.pl, etc.)
- **pypdf** — PDF text extraction for regulamin documents (Docling was dropped: its PyTorch stack crashed the worker and returned empty text for PDFs with a text layer, and it pulled about 3 GB of CUDA wheels into the image)

**What it finds (URLs):** a web search (Brave, else SearXNG) for the two source-of-truth URLs only:
- `registration_url` — sign-up page (search + verification gate)
- `regulamin_url` — rules PDF/page (search + verification gate)

**It reads pages about the race before it searches for the one right result** (`steps/discover.py`, step 2a). A small race's search results are news articles, and the sign-up form and the regulamin are links inside them or on the organizer's site they link to. On 2026-11-10 III Gminny Bieg Niepodległości (Cikowice) got nothing from the old one-result search, while Google showed gck.bochnia.pl with a Microsoft Forms link and the regulamin PDF. Discovery queries `<name> <town>`, reads up to 5 hits and up to 12 pages in total, and follows one level of site roots an article links and same-site links whose label or slug names every word of the race. It takes links only from a page that names the race, its town and the event year. A registration link must be an online form, or a platform or "zapisy" link that names the race. A regulamin link must say regulamin and be a document or name the race. Footer links (regulamin serwisu, parkingu, wyniki, półkolonie) never qualify. The page that links a regulamin on its own host becomes `website` when that is empty, and only when its host or path carries a distinctive word of the race (`_address_names_event`): a series portal's home page (zlotaseria.pl for Poznań Maraton, 2026-12-09) names the race and links its own series regulamin. A discovered form skips the verify gate (`candidate_origin = "discovered"`, `trusted_fields` in `build_updates`), because a Microsoft or Google form has nothing a name check could read. A discovered regulamin is still read and judged. Fields discovery fills are not searched again.

**Verification gate: a searched URL is confirmed before it is written.** Only
search-derived candidates are gated. A scraper column is the organizer's own
declaration and a dostartu statute is derived deterministically, so both are
written unchecked. `steps/verify.py` judges each candidate against content the
pipeline already holds: crawled markdown for an HTML page, and extracted text
for a PDF, `.docx` or Google Drive file. The ladder is: no content drops;
`page_matches_event()` failing drops it for free without a model call; otherwise
Ollama returns match / mismatch / uncertain, an `uncertain` gets one rescue via
`url_slug_matches_event()`, and only a `match` survives. A drop leaves the field
empty for a later run and is recorded in `steps.verify` of the run log.

**"Belongs to the event" is not enough** (2026-12-14: a Suwałki news article, a Nałęczów town-hall announcement and Świebodzin's previous-edition page all passed as `registration_url`, and turbacztrail.pl's list of every regulamin passed as a regulamin). So before the model, both verifiers (`verify.py`, and step 8's `verify-url.js`) also reject: a page that names another edition's numeral and names neither its own (Roman or Arabic) nor the race's year, a page whose years near the race's never include its year (season spans like 2026/27 count; kept when the page states the race's day and month without a year, a January–March race whose page names only the previous year goes to the model, and a full date of another year rejects unless it falls in the half year before the race, a sign-up window), a `registration_url` that offers nothing to sign up with (no form, iframe, platform link or zapis/rejestr word; a page under 300 characters of visible text or a JS app shell goes to the model), and a `regulamin_url` that only lists several races' regulamins. The text the model reads skips link-only menu lines (`drop_menu_lines`), so the 6000-character cut keeps the body. Step 8 reads each candidate locally first (`acquireRegulamin` / `fetchDoc`, so `.docx`, Drive and Google Docs are read), and an `uncertain` on a page nothing could read is `unread`: not a rejection, logged as unread in the run log; the row is still stamped (a re-merge clears the stamp). A candidate whose plain read is an app shell or empty (a JavaScript single-page app) is rendered once in headless Chromium first (`renderPage` in `backend/scripts/lib/renderedPage.js`, at most 40 a run, `RENDERED_VERIFY=off` turns it off): a page that renders „not found” is a mismatch before the model, otherwise the rendered title, h1 and text go to the model like a document's text; a failed render leaves the candidate `unread` as before. The backend image installs Chromium (`backend/Dockerfile`).

Before the model, `race_kind_conflict` refuses a marathon's candidate whose address is a half marathon's (halfmarathon.poznan.pl for Poznań Maraton, confirmed by the model on 2026-12-09) and the reverse; a name over both kinds is not judged. Step 8's verifier applies the same rule before Claude (`raceKindConflict` in `backend/src/lib/raceKind.js`; keep the two equal). The token check rejects but never approves. Measured 2026-09-05: a regulamin for
the same race in the wrong year passes `page_matches_event()` and is rejected by
the model at 0.95 confidence. A wrong edition is the most common bad URL, so the
model tier is what catches it.

It does not search for `website`. It sets one in a single case: a registration hit that is a site root (never a registration URL, `is_bare_origin`) and that the verify gate confirmed as the race's own page becomes the `website` when that is empty, unless it is a platform or aggregator root (`_merge_website` in `steps/merge.py`). The JS merge and publish apply the same rule to every source's `registration_url` (`registrationAndWebsite` in `backend/src/lib/notEventUrl.js`): a site root moves to an empty `website` or is dropped; the root of a registration host (`zapisy.*`, `rejestracja.*`) stays. It also takes the site root of a search hit the gate REJECTED when that hit is the race's own site showing an older edition (`race_site_root` in `steps/merge.py`): the registrable domain must be made of the race's name (a distinctive word, never the town or its adjective, at most 3 letters and no digit left once the name's words are removed, and a one-word domain with no race word must not be a region such as kaszuby.pl nor the name's leading word, where a title sponsor or namesake club sits (orlen.pl, cracovia.pl), and its page's first heading must name the race), and the page must name every distinctive word of the race and its town as words; on 2026-12-08 cracoviapolmaraton.pl and zadyszka.org.pl were dropped for showing last year's edition and both races published with no website. `enricher sync` and the JS publish step only fill an empty `website`.

**plus-timing.pl forms are taken on their address** (operator ruling 2026-11-10). The site answers every automated client with a bot challenge ("Please wait while your request is being verified..."), so no verifier can read a form. A `/zgloszenia/<slug>/` address whose slug carries the event's year passes as `registration_url` in both the enricher (`is_plus_timing_form_for_event_year`) and step 8 (`isPlusTimingFormForEventYear` in `backend/scripts/lib/verify-url.js`). The challenge is never bypassed.

**What it extracts (FROM THE REGULAMIN ONLY):** all remaining fields are extracted from the regulamin, in whatever format it arrives — a PDF (pypdf), a `.docx` (stdlib zip+XML, see `steps/docs.py`), a plain HTML page (Crawl4AI), a public Google Drive folder/file of per-distance regulamins (each file downloaded + extracted + concatenated), or a public Google Doc (read through its PDF export) — never the registration page, website, or navigated followups (those are used only to *discover* the regulamin):
- `distances` — overwrites only if more complete than scraper's
- `event_types` — `[trail, uliczny, nocny, ocr, nordic walking, ultra, charytatywny]`, written only when a regulamin was read (`had_content`). There is no `uliczny` default and an empty list is an answer: on 2026-12-14 177 future rows held only `uliczny`, many of them forest, park or military courses, because both prompts called it the default
- `price_from` / `price_to` — "opłata startowa" tables with date tiers
- `registration_deadline` — format YYYY-MM-DD, within 1 year of event date
- `voivodeship` / `location` — only fills empty, never overwrites scraper's geocoded value
- `is_kids` — true if any distance ≤ 1 km or dedicated children's category exists; children inside a family or team category (3 x Śnieżka's RODZINA) do not count
- `atest_claim` — whether the regulamin says the course has a PZLA atest (`{ certified, distances_km }`), only from a regulamin that mentions certification; `run-atest.js` checks it against the PZLA register

**Performance:** ~2 min/event (LLM inference on 32B model).

**Why it's the primary tool:** Cost-free (local model), comprehensive (crawls pages + PDFs), more reliable than API-based enrichment.

See [enricher/README.md](../../../enricher/README.md) for detailed documentation.

## Local LLM Enricher

Python-based enrichment pipeline in `enricher/`. Validates URLs, searches SearXNG, crawls pages with Crawl4AI, extracts PDFs with pypdf, and uses Ollama (qwen3.6:27b) for field extraction. Only processes future events (date >= today).

### Running

```bash
cd enricher
source .venv/bin/activate
docker compose up -d          # SearXNG
python -m enricher run         # process all un-enriched future events
python -m enricher run --force              # re-process already-enriched events
python -m enricher run --limit 5 --dry-run  # test run
python -m enricher sync --since today --dry-run  # preview sync to calendar_events
python -m enricher sync --since today            # push to calendar_events
python -m enricher audit                         # audit website URLs on future calendar_events (report-only)
python -m enricher audit --fields website,registration_url --limit 20
python -m enricher audit --apply                 # null mismatched fields on calendar_events AND scraper_all
python -m enricher audit --apply --apply-confidence 0.9  # stricter bar for nulling
```

**Audit command:** reviews outbound URL fields on `calendar_events`. Default is read-only: writes JSONL to `enricher/logs/audit-<ts>.jsonl`. With `--apply`, any `mismatch` verdict at confidence ≥ `--apply-confidence` (default 0.8) causes that URL field to be set to NULL on BOTH `calendar_events` AND the matching `scraper_all` row (joined by `source` + `source_id`, with a safety check that the scraper_all URL still equals the audited URL — prevents overwriting values that drifted post-audit). Match / uncertain / skipped rows are never touched. After applying, run `python -m enricher run --incomplete` to re-fill the nulled fields on scraper_all, then `python -m enricher sync` to push them to calendar_events. See `enricher/README.md` for report shape.

**`calendar_events.locked_fields`:** a `text[]` column listing column names whose values must not be overwritten by automated writers. Admin PATCH auto-appends edited field names here so human corrections stick, and so does accepting a user report (`lockedFieldsAfterReport` in `backend/src/lib/reportLock.js`). The enricher sync respects this list, and so does `run-publish`, which fills empty fields of an existing row and moves its `date` when the race moved at its source (guards in `backend/src/lib/publishDateMove.js`: never a locked, rejected or cancelled row, only from the record the row was published from, never into the past, a passed row only for a postponement of up to 183 days, never onto a date where the same race already has a row, pending ones included; every move made or refused is listed in the dry run). `regulamin_url` is the exception to fill-only: an unlocked one follows the row's own `scraper_all` record (same source and source_id), cleared included, so a link step 8.1 or `verify-regulamin-urls.js` replaced or cleared reaches the page (`regulaminUrlUpdate` in `backend/src/lib/publishRegulamin.js`; other matched records only fill it); a value that is not an http(s) address is never written). `price_from`, `price_to` and `atest` follow the same record: only it replaces or (atest) clears them, and other matched records only fill an empty one (`priceUpdate` / `atestUpdate` in `backend/src/lib/publishOwnRecord.js`), because several records match one row and each used to overwrite the one before, every run. `run-publish` also replaces a name that ends in "..." or "…" with the scraped full name it is the start of (`fullNameForCut` in `backend/src/lib/cutName.js`; never a locked or community-locked name, never a different name). A move also replaces the registration deadline with the source's (on or before the new date) or clears it, unless locked. A future row left with no distances takes its previous edition's (`previousEditionFill` in `backend/src/lib/previousEditionDistances.js`: an earlier active or cancelled row within 800 days, same town, edition-free name similarity at least 0.6, no season, distance or kids/marathon difference; the dry run lists every copy and near miss) and records it in `distances_copied_from` (migration `20261214150000`); copied distances count as filled for `isReadyToAccept` but as empty for publish and `enricher sync`, so the source's first distances replace them and clear the marker, as does an admin edit. Distances in `locked_fields` or `community_locked_fields` are never written. `community_locked_fields` also blocks the date move and the deadline change. The page address carries the date, so a move changes it: run `publish-event-pages.js --apply` afterwards, which keeps the old address as `former_slugs` and leaves a redirect stub there.

See `enricher/README.md` for full docs, all flags, merge rules, and architecture.

### Dependencies
- Ollama (native macOS, `qwen3.6:27b`, which replaced `gemma3:27b` on 2026-10-22. Every call sends `"think": false`, because Qwen 3.x otherwise reasons first and spends the token budget before writing any JSON)
- SearXNG (Docker via `enricher/docker-compose.yml`, port 8888)
- Crawl4AI + pypdf (Python libs in `enricher/.venv/`)

### Key merge safety rules
- Never downgrades trail/ocr/charytatywny/nordic walking → uliczny (scraper keyword evidence preserved)
- Prices are individual entry fees: team, relay (sztafeta), family (rodzina), merchandise and optional-package fees are left out of `price_from` / `price_to`
- **Style sets: disjoint blocks, a strict subset merges unless the extra style is in the bigger side's NAME** (`hasDistinguishingConflict` / `named:` tags in `dedup.js`, which also count „z kijami/kijkami”, a bare „nordic” and „cross”/„przełaj” as nouns, shared by `findScraperAllMatch`, `run-dedup` and the publish fuzzy match). `{trail}` vs `{trail, nordic walking}` merges when only `event_types` carry the NW (the LLM enricher or a scraper adds a side race's style); `Wataha 7 km` vs `Wataha 7 km Nordic Walking` stays apart. Measured on scraper_all 2026-11-08: 12 pairs blocked only by a style subset, all one event (Leśna Piątka Odwrotnie among them); the rule merges 11 and keeps one whose name says „oraz marsz Nordic Walking”, and none of the 12 was two races.
- `ultra` is NOT a merge-distinguishing style (`distinguishingTags` in `dedup.js`). It states a distance, not the character of the course, and sources disagree about it constantly, so treating it as a style rejected correct merges. trail / nordic walking / ocr still do guard the merge.
- Never nulls a working URL without a replacement candidate
- Never overwrites existing voivodeship (geocoding is more reliable than LLM)
- Rejects deadlines >1 year from event date (catches hallucinated years)
- Allows price 0 for free events, rejects price_from > price_to
- Keyword chunk extraction feeds focused price/deadline sections to LLM (not raw 6k char dumps)
