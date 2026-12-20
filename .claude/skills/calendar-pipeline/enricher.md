# Python enricher

### Python enricher: the primary enrichment tool

Location: `enricher/` directory.

Tech stack:
- Ollama: local LLM (qwen3.6:27b, called with thinking off) for field extraction
- Brave Search API: web search for URL discovery when `BRAVE_SEARCH_API_KEY` is set (docker-compose passes it to the enricher container, and a host run reads it from the root `.env`). SearXNG (Docker) is the fallback when the key is missing or a Brave call fails. Measured 2026-11-08: SearXNG returned nothing for 47 of 48 queries, because every engine it proxies answered with a CAPTCHA, a 429 or an access denial; it had been that way since at least mid-October
- Crawl4AI: headless browser for crawling JavaScript pages (dostartu.pl and others)
- pypdf: PDF text extraction for regulamin documents (Docling was dropped: its PyTorch stack crashed the worker and returned empty text for PDFs with a text layer, and it pulled about 3 GB of CUDA wheels into the image)

What it finds (URLs): the two source-of-truth URLs only, through discovery and then a web search (Brave, else SearXNG):
- `registration_url`: sign-up page (discovery or search, plus the verification gate)
- `regulamin_url`: rules PDF or page (discovery or search, plus the verification gate)

It reads pages about the race before it searches for the one right result (`steps/discover.py`, step 2a). A small race's search results are news articles, and the sign-up form and the regulamin are links inside them or on the organizer's site they link to. On 2026-11-10 III Gminny Bieg Niepodległości (Cikowice) got nothing from the old one-result search, while Google showed gck.bochnia.pl with a Microsoft Forms link and the regulamin PDF. Discovery reads the event's own website first, then queries `<name> <town>`. It reads at most 5 seed pages and 12 pages in total, and follows links up to two levels deep: site roots that an article about the race links, and same-site links whose label or slug names every word of the race. It takes links only from a page that names the race, its town and the event year. A registration link must be an online form, or a platform or "zapisy" link that names the race. A regulamin link must say regulamin and be a document or name the race. Footer links (regulamin serwisu, parkingu, wyniki, półkolonie) never qualify. The page that links a regulamin on its own host becomes `website` when that is empty, and only when its host or path carries a distinctive word of the race (`_address_names_event`): a series portal's home page (zlotaseria.pl for Poznań Maraton, 2026-12-09) names the race and links its own series regulamin. A discovered form skips the verify gate (`candidate_origin = "discovered"`, `trusted_fields` in `build_updates`), because a Microsoft or Google form has nothing a name check could read. A discovered regulamin is still read and judged. Fields discovery fills are not searched again.

Verification gate: a searched URL is confirmed before it is written. Only
search-derived candidates are gated. A scraper column is the organizer's own
declaration and a dostartu statute is derived deterministically, so both are
written unchecked. `steps/verify.py` judges each candidate against content the
pipeline already holds: crawled markdown for an HTML page, and extracted text
for a PDF, `.docx` or Google Drive file. The ladder is: no content drops;
`page_matches_event()` failing drops it for free without a model call; otherwise
Ollama returns match / mismatch / uncertain, an `uncertain` gets one rescue via
`url_slug_matches_event()`, and only a `match` survives. A drop leaves the field
empty for a later run and is recorded in `steps.verify` of the run log.

A page that only belongs to the event can still be the wrong page. On 2026-12-14 a Suwałki news article, a Nałęczów town-hall announcement and Świebodzin's previous-edition page all passed as `registration_url`, and turbacztrail.pl's list of every regulamin passed as a regulamin. So before the model, both verifiers (`verify.py`, and step 8's `verify-url.js`) also reject:
- a page that names another edition's numeral and names neither its own (Roman or Arabic) nor the race's year;
- a page whose years near the race's never include its year. Season spans like 2026/27 count. The page is kept when it states the race's day and month without a year. A January–March race whose page names only the previous year goes to the model. A full date in another year rejects the page unless it falls in the half year before the race (a sign-up window);
- a `registration_url` that offers nothing to sign up with (no form, iframe, platform link or zapis/rejestr word). A page under 300 characters of visible text, or a JS app shell, goes to the model instead;
- a `regulamin_url` that only lists several races' regulamins.

When the text is longer than the 6000-character cut, the model reads it without link-only menu lines (`drop_menu_lines`), so the cut keeps the body. Step 8 reads each candidate locally first (`acquireRegulamin` / `fetchDoc`, so `.docx`, Drive and Google Docs are read). An `uncertain` on a page nothing could read is `unread`: not a rejection, and logged as unread in the run log. The row is still stamped (a re-merge clears the stamp). A candidate whose plain read is an app shell or empty (a JavaScript single-page app) is rendered once in headless Chromium first (`renderPage` in `backend/scripts/lib/renderedPage.js`, at most 40 a run, `RENDERED_VERIFY=off` turns it off). A page that renders „not found” is a mismatch before the model; otherwise the rendered title, h1 and text go to the model like a document's text. A failed render leaves the candidate `unread` as before. The backend image installs Chromium (`backend/Dockerfile`).

Before the model, `race_kind_conflict` refuses a marathon's candidate whose address is a half marathon's (halfmarathon.poznan.pl for Poznań Maraton, confirmed by the model on 2026-12-09) and the reverse; a name over both kinds is not judged. Step 8's verifier applies the same rule before Claude (`raceKindConflict` in `backend/src/lib/raceKind.js`; keep the two equal). The token check rejects but never approves. Measured 2026-09-05: a regulamin for
the same race in the wrong year passes `page_matches_event()` and is rejected by
the model at 0.95 confidence. A wrong edition is the most common bad URL, so the
model tier is what catches it.

It does not search for `website`. It fills an empty one in three cases:
- the organizer page discovery found (above);
- a registration hit that is a site root (never a registration URL, `is_bare_origin`) and that the verify gate confirmed as the race's own page, unless it is a platform or aggregator root (`_merge_website` in `steps/merge.py`);
- the site root of a search hit the gate rejected, when that hit is the race's own site showing an older edition (`race_site_root` in `steps/merge.py`). The registrable domain must be made of the race's name: a distinctive word, never the town or its adjective, and at most 3 letters and no digit left once the name's words are removed. A one-word domain with no race word must not be a region such as kaszuby.pl, nor the name's leading word, where a title sponsor or namesake club sits (orlen.pl, cracovia.pl), and its page's first heading must name the race. The page must name every distinctive word of the race and its town as words. On 2026-12-08 cracoviapolmaraton.pl and zadyszka.org.pl were dropped for showing last year's edition and both races published with no website.

The JS merge and publish apply the site-root rule to every source's `registration_url` (`registrationAndWebsite` in `backend/src/lib/notEventUrl.js`): a site root moves to an empty `website` or is dropped; the root of a registration host (`zapisy.*`, `rejestracja.*`) stays. `enricher sync` and the JS publish step only fill an empty `website`.

plus-timing.pl forms are taken on their address (operator ruling 2026-11-10). The site answers every automated client with a bot challenge ("Please wait while your request is being verified..."), so no verifier can read a form. A `/zgloszenia/<slug>/` address whose slug carries the event's year passes as `registration_url` in both the enricher (`is_plus_timing_form_for_event_year`) and step 8 (`isPlusTimingFormForEventYear` in `backend/scripts/lib/verify-url.js`). The challenge is never bypassed.

What it extracts: the remaining fields come from the regulamin, in whatever format it arrives: a PDF (pypdf), a `.docx` (stdlib zip+XML, see `steps/docs.py`), a plain HTML page (Crawl4AI), a public Google Drive folder or file of per-distance regulamins (each file downloaded, extracted and concatenated), or a public Google Doc (read through its PDF export). The registration page, the website and the followed subpages are used to discover the regulamin. Only when the event has no regulamin at all does extraction read the registration page or the website instead, as a secondary source (`had_content` stays false, so the stricter rules below apply). When the regulamin names no fee, a regex pass reads up to 2 pages it links on its own host, for the price only.
- `distances`: replaces the scraper's list only when the regulamin's is longer; without a regulamin it only fills an empty field
- `event_types`: `[trail, uliczny, nocny, ocr, nordic walking, ultra, charytatywny]`, written only when a regulamin was read (`had_content`). There is no `uliczny` default and an empty list is an answer: on 2026-12-14 177 future rows held only `uliczny`, many of them forest, park or military courses, because both prompts called it the default
- `price_from` / `price_to`: "opłata startowa" tables with date tiers; fills an empty price, or replaces a stored 0
- `registration_deadline`: format YYYY-MM-DD, on the race day or up to 120 days before it (`DEADLINE_MAX_DAYS_BEFORE` in `steps/merge.py`, same as `backend/src/lib/registrationDeadline.js`); fills an empty field only
- `voivodeship` / `location`: only fills empty, never overwrites the scraper's or the geocoder's value
- `is_kids`: true if any distance is ≤ 1 km or a dedicated children's category exists; children inside a family or team category (3 x Śnieżka's RODZINA) do not count
- `atest_claim`: whether the regulamin says the course has a PZLA atest (`{ certified, distances_km }`), only from a regulamin that mentions atest, certyfikat, AIMS or a course measurement; `run-atest.js` checks it against the PZLA register

Performance: about 2 min/event (LLM inference on the 27B model).

It is the primary tool because the model runs locally, so a run costs nothing, and it reads pages as well as PDFs.

See [enricher/README.md](../../../enricher/README.md) for detailed documentation.

## Local LLM Enricher

Python-based enrichment pipeline in `enricher/`. Validates URLs, reads pages about the race, searches Brave or SearXNG, crawls pages with Crawl4AI, extracts PDFs with pypdf, and uses Ollama (qwen3.6:27b) for field extraction. Only processes future events (date >= today).

### Running

```bash
cd enricher
source .venv/bin/activate
docker compose up -d searxng     # SearXNG, from the root docker-compose.yml
python -m enricher run         # process all un-enriched future events
python -m enricher run --force              # re-process already-enriched events
python -m enricher run --limit 5 --dry-run  # test run
python -m enricher sync --since today --dry-run  # preview sync to calendar_events
python -m enricher sync --since today            # push to calendar_events
python -m enricher audit                         # audit registration_url and regulamin_url on future, non-rejected calendar_events (report-only)
python -m enricher audit --fields website,registration_url --limit 20
python -m enricher audit --apply                 # null mismatched and uncertain fields on calendar_events AND scraper_all
python -m enricher audit --apply --apply-confidence 0.9  # stricter bar for nulling a mismatch
```

A default `run` also re-reads an enriched row whose published calendar row (pending or active) still fails the approval bar, once its last enrichment is 7 days old (`select_rechecks` in `enricher/pipeline.py`).

Audit command: reviews outbound URL fields on `calendar_events` (default `registration_url,regulamin_url`). Default is read-only: it writes JSONL to `logs/audit-<ts>.jsonl` under the working directory. With `--apply`, a `mismatch` verdict at confidence ≥ `--apply-confidence` (default 0.8), and an `uncertain` verdict at any confidence unless `--keep-uncertain` is passed, set that URL field to NULL on both `calendar_events` and the matching `scraper_all` row. The `scraper_all` row is joined by `source` + `source_id`, with a safety check that its URL still equals the audited URL, so a value that changed after the audit is not overwritten. A field in the row's `locked_fields` is skipped. Match, skipped and error rows are never touched. After applying, run `python -m enricher run --incomplete` to re-fill the nulled fields on scraper_all, then `python -m enricher sync` to push them to calendar_events. See `enricher/README.md` for the report shape.

`calendar_events.locked_fields`: a `text[]` column listing column names whose values must not be overwritten by automated writers. Admin PATCH auto-appends edited field names here so human corrections stick, and so does accepting a user report (`lockedFieldsAfterReport` in `backend/src/lib/reportLock.js`). The enricher sync respects this list, and so does `run-publish`. Publish fills empty fields of an existing row and moves its `date` when the race moved at its source. The guards are in `backend/src/lib/publishDateMove.js`: never a locked, rejected or cancelled row, only from the record the row was published from, never into the past, a passed row only for a postponement of up to 183 days, never onto a date where the same race already has a row (pending ones included); the dry run lists every move made or refused.

- `regulamin_url` is the exception to fill-only. An unlocked one follows the row's own `scraper_all` record (same source and source_id), cleared included, so a link step 8.1 or `verify-regulamin-urls.js` replaced or cleared reaches the page (`regulaminUrlUpdate` in `backend/src/lib/publishRegulamin.js`; other matched records only fill it). A value that is not an http(s) address is never written.
- `price_from`, `price_to` and `atest` follow the same record: only it replaces or (atest) clears them, and other matched records only fill an empty one (`priceUpdate` / `atestUpdate` in `backend/src/lib/publishOwnRecord.js`). Several records match one row, and each used to overwrite the one before, every run.
- `run-publish` also replaces a name that ends in "..." or "…" with the scraped full name it is the start of (`fullNameForCut` in `backend/src/lib/cutName.js`; never a locked or community-locked name, never a different name).
- A date move also replaces the registration deadline with the source's (on or before the new date) or clears it, unless locked.
- A future row left with no distances takes its previous edition's (`previousEditionFill` in `backend/src/lib/previousEditionDistances.js`: an earlier active or cancelled row within 800 days, same town, edition-free name similarity at least 0.6, no season, distance or kids/marathon difference; the dry run lists every copy and near miss) and records it in `distances_copied_from` (migration `20261214150000`). Copied distances count as filled for `isReadyToAccept` but as empty for publish and `enricher sync`, so the source's first distances replace them and clear the marker, as does an admin edit.
- Distances in `locked_fields` or `community_locked_fields` are never written. `community_locked_fields` also blocks the date move and the deadline change.

The page address carries the date, so a move changes it: run `publish-event-pages.js --apply` afterwards, which keeps the old address as `former_slugs` and leaves a redirect stub there.

See `enricher/README.md` for full docs, all flags, merge rules, and architecture.

### Dependencies
- Ollama (native macOS, `qwen3.6:27b`, which replaced `gemma3:27b` on 2026-10-22). Every call sends `"think": false`, because Qwen 3.x otherwise reasons first and spends the token budget before writing any JSON
- SearXNG (the `searxng` service of the root `docker-compose.yml`, port 8888)
- Crawl4AI + pypdf (Python libs in `enricher/.venv/`)

### Key merge safety rules
- Never drops trail/ocr/charytatywny/nordic walking in favour of uliczny (scraper keyword evidence preserved)
- Prices are individual entry fees: team, relay (sztafeta), family (rodzina), merchandise and optional-package fees are left out of `price_from` / `price_to`
- Style sets: disjoint sets block a merge, and a strict subset merges unless the extra style is in the bigger side's NAME (`hasDistinguishingConflict` / `named:` tags in `dedup.js`, which also count „z kijami/kijkami”, a bare „nordic” and „cross”/„przełaj” as nouns, shared by `findScraperAllMatch`, `run-dedup` and the publish fuzzy match). `{trail}` vs `{trail, nordic walking}` merges when only `event_types` carry the NW (the LLM enricher or a scraper adds a side race's style); `Wataha 7 km` vs `Wataha 7 km Nordic Walking` stays apart. Measured on scraper_all 2026-11-08: 12 pairs blocked only by a style subset, all one event (Leśna Piątka Odwrotnie among them); the rule merges 11 and keeps one whose name says „oraz marsz Nordic Walking”, and none of the 12 was two races.
- `ultra` is NOT a merge-distinguishing style (`distinguishingTags` in `dedup.js`). It states a distance, not the character of the course, and sources disagree about it constantly, so treating it as a style rejected correct merges. trail / nordic walking / ocr still do guard the merge.
- Never nulls a working URL without a replacement candidate
- Never overwrites existing voivodeship (geocoding is more reliable than LLM)
- Rejects a deadline after the race or more than 120 days before it (catches the previous edition's deadline and hallucinated years)
- Allows price 0 for free events; when price_from would exceed price_to, both are dropped
- Keyword chunk extraction feeds focused price/deadline sections to the LLM ahead of a shortened raw text (2000 characters instead of 6000)
