---
name: adding-a-new-scraper
description: Use when adding a new event source to the BeepBeep scraper pipeline. Covers source investigation, priority decision, table migration, scraper code, pipeline wiring, smoke testing, manual backfill of overlap events, manifest refresh.
---

# Adding a new scraper

End-to-end checklist for adding one more scraper source (43 are wired today). It follows the lumisport rollout of 2026-05-06.

## Reference

- Existing scrapers: [backend/src/scrapers/sources/](../../../backend/src/scrapers/sources/)
- Pipeline glue: [backend/src/scrapers/index.js](../../../backend/src/scrapers/index.js)
- Priority and merge: [backend/src/scrapers/dedup.js](../../../backend/src/scrapers/dedup.js)
- Closest exemplars: `timekeeper.js` (HTML, timing company with regulamin), `lumisport.js` (WC Store API), `dostartu.js` (REST), `kepasport.js` (iCal feed)
- Last full rollout spec (local, gitignored): [docs/superpowers/specs/2026-05-06-lumisport-scraper-design.md](../../../docs/superpowers/specs/2026-05-06-lumisport-scraper-design.md)

## 1. Investigate the source (15 min)

In order of preference:
1. WC Store API, if the site is WordPress + WooCommerce: `https://SOURCE/wp-json/wc/store/v1/products?per_page=100` (lumisport-style, structured).
2. iCal feed, if the site is WordPress + The Events Calendar plugin: `https://SOURCE/wydarzenia/?ical=1` (or `/events/?ical=1`). It gives rich structured data: a clean `DTSTART;VALUE=DATE`, `SUMMARY`, `LOCATION`, `URL`, `UID` (the stable post id as prefix), and the full `DESCRIPTION` with the PDF regulamin links. Those links are URL-encoded in `vc_btn` shortcodes, so decode before the regex. No detail page fetches are needed. Exemplar: `kepasport.js`.
3. WP REST API: `https://SOURCE/wp-json/` lists all available endpoints and namespaces.
4. Custom JSON API: check the sitemap, the network tab and `/api/` paths (dostartu-style).
5. HTML scraping with cheerio, for server-rendered listing pages.
6. Playwright, for JS-rendered SPAs only (last resort, slow).

Always check `<source>/wp-json/` first, because many Polish race sites are WordPress. Also check `/?ical=1`: The Events Calendar plugin is common and gives better structured data than HTML scraping.

For each candidate event, find:
- `name`, `date` (parseable to YYYY-MM-DD; drop the event if not)
- `slug` or stable id → `source_id`
- `permalink` → `source_url` (and often `registration_url` / `website`)
- `distances` (structured taxonomy if available)
- `regulamin_url` (PDF or HTML; an HTML page still lets the enricher extract prices and the deadline)
- `prices` (in PLN; convert from groszy if needed)
- `location` / `voivodeship` (often missing; let the enricher fill them)

No date in any field? Drop the event. Do not try to derive it from the regulamin PDF in the scraper: PDF parsing (pypdf) stays in the Python enricher.

### `regulamin_url`: use `pickRegulaminFromDom`, never "the first/last PDF on the page"

```js
import { pickRegulaminFromDom } from '../../lib/pickRegulaminUrl.js'
const regulaminUrl = pickRegulaminFromDom($, { selector: 'a[href$=".pdf"]', baseUrl: BASE_URL })
```

Sources publish the regulamin next to an oświadczenie/zgoda consent form, a GDPR
clause, a course map and a poster, and the order differs per site. zmierzymyczas
kept the LAST matching PDF and so wrote the consent form for 19 rows. Every one
of those then enriched to empty distances, prices and deadline, and several to an
invented `0–500 zł`. The picker instead requires a positive `regulamin`/`statut` token.
Pass `requireToken: false` only when the links already come from a
regulamin-only section (a dedicated `/regulamin/id/<id>` page, an API field).

The `calendar-pipeline` skill, section "regulamin_url: pick the document that SAYS it is the regulamin",
has the full rule and the two enrichment-time gates behind it.

## 2. Decide priority (in `dedup.js` SOURCE_PRIORITY)

| Tier | Priority | When |
|---|---|---|
| Direct organizer / timing company | 3 | Hosts the canonical registration URL for its own events (timekeeper, lumisport). Beats aggregators. |
| Structured big aggregator | 1–2 | dostartu (1): clean API, broad coverage (biegiwpolsce held 2 until it was dropped on 2026-11-04) |
| Mid aggregator | 4–6 | elektronicznezapisy and zapisyonline (4), supersport (5), zmierzymyczas and biegiwlkp (6) |
| Weak aggregator / listing | 7–10 | datasport (7), b4sport, raatiming, sporttime and others (8), maratonypolskie (9), superczas (10) |

Ties are fine. On a field conflict the lower number wins, and a tie keeps the stored row's values; `mergeSourceLinks` keeps both links.

## 3. URL verification BEFORE writing the scraper

Follow CLAUDE.md "URL verification: REQUIRED before writing any URL to the DB": do not reverse-engineer URL patterns. Scrape the source's own UI to find the `href` of its "Zapisz się" button. Verify with `curl -sIL` and grep the destination page for the event id or name. A JavaScript single-page app answers every address with the same shell, so render it with `backend/scripts/check-rendered-url.js` first. If rendering fails too (anti-bot, login), generate 3–6 sample URLs and ask the user to click them.

## 4. Create the Supabase table (Supabase-only, no Drizzle)

Mirror the `scraper_supersport` schema, and add the columns this source exposes that others do not (for example `is_kids`, `price_from`, `price_to`, `lat`, `lng`).

```sql
CREATE TABLE IF NOT EXISTS public.scraper_<name> (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  text NOT NULL,
  date                  text NOT NULL,
  location              text,
  distances             text,
  registration_url      text,
  registration_deadline date,
  regulamin_url         text,
  website               text,
  is_kids               boolean DEFAULT false,
  event_types           text[],         -- style tags for the merge guard, see section 5b
  price_from            numeric,
  price_to              numeric,
  lat                   numeric(9, 6),  -- IMPORTANT: match calendar_events precision
  lng                   numeric(9, 6),
  source_id             text NOT NULL,
  source_url            text,
  merged_at             timestamptz,
  created_at            timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scraper_<name>_source_id_idx
  ON public.scraper_<name> (source_id);

-- REQUIRED. The postgres default privileges on `public` still grant SELECT on
-- every new table to `anon` and `authenticated` (INSERT, UPDATE, DELETE and
-- TRUNCATE were revoked from those defaults in October 2026). Without these two
-- lines anyone holding the publishable key can read your table.
-- Only the backend and the Python enricher touch scraper_* tables, and both use
-- SUPABASE_SERVICE_ROLE_KEY, which bypasses RLS, so this costs you nothing.
-- (33 tables shipped with RLS off and were fixed on 2026-08-27 in
-- migration 20260827150000_scraper_tables_service_role_only.sql.)
ALTER TABLE public.scraper_<name> ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scraper_<name> FROM anon, authenticated;
```

Ship it as a committed migration in `supabase/migrations/` (`supabase migration new scraper_<name>`). The CI release pipeline applies it to prod with `supabase db push` on merge to `main`. Do not use `mcp__supabase__apply_migration`: see CLAUDE.md "DDL changes" and [docs/supabase-release-runbook.md](../../../docs/supabase-release-runbook.md). The table therefore does not exist until the PR merges, so the pipeline upsert test and the merge dry-run (section 8) are post-merge steps.

`lat`/`lng` must be `numeric(9, 6)`. calendar_events uses that precision, and an unbounded numeric causes phantom diffs in publish reports (the 2026-05-06 audit saw 449 fake diffs).

Give the table `event_types`; section 5b explains how to fill it. Until 2026-05-19 the distinguishing-tag guard in `findScraperAllMatch` rejected a row with no style tags against a same-event row the LLM had already enriched with some, so a source without `event_types` produced duplicates. The Bgtimesport rollout of 2026-05-07 hit this for Magurki, Żar and X Leśne until trail/NW detection from name keywords was added. Since then a missing style is tolerated on one side, but a style set that conflicts with the other sources still blocks the merge (section 5b).

## 5. Write the scraper

`backend/src/scrapers/sources/<name>.js` exports `async function scrape({ knownIds, knownRows })`.

It returns an array of:
```js
{
  name, date,                            // both required, drop row if either missing
  location: null,                        // ok if source doesn't expose
  distances: '5 km, 10 km',              // string, comma-separated, see section 5c
  registration_url, regulamin_url, website,
  registration_deadline: null,           // YYYY-MM-DD; include column in Supabase table too
  is_kids: false,                        // see section 5b
  event_types: ['trail'],                // see section 5b
  price_from, price_to,                  // PLN; the merge rounds them to whole złoty
  source: '<name>',
  source_id: <slug or stable id>,
  source_url: <permalink>,
}
```

`knownIds` is a Set of the `source_id`s already in the table. Honor it for incremental runs. `knownRows` maps each known `source_id` to its stored row, read back only for the columns the source's `knownColumns` (in `index.js`) lists. When one of those columns changes on a re-scrape, the pipeline clears that row's `merged_at` so the merge sees it again. A source without `knownColumns` gets the id only.

There are three valid patterns for `knownIds`. Pick one and stick to it:

| Pattern | Used by | Trade-off |
|---|---|---|
| Emit only new events (filter the listing, then fetch and emit only unknown ids) | timekeeper, bgtimesport, sporttime | Simpler. Known rows stay untouched. Price and distance changes do not refresh until a forced re-scrape. |
| Emit all events, fetch the detail page only for new ones | lumisport (phase 1 = bulk API) | Refreshes prices and distances on every run. But the pipeline's UPDATE path overwrites a known row's regulamin/website with `null` if your scrape did not re-fetch the detail page. Do not return null for fields you only fetch on first encounter. lumisport itself still returns `regulamin_url: null` for known rows, so each run overwrites its stored regulamin in `scraper_lumisport` with null (`scraper_all` keeps it, because the merge skips nulls). Do not copy that part. |
| Emit all events, no detail fetches | kepasport, motivato | Safe when ALL fields come from the listing. Re-emitting a known row is harmless: the update is idempotent and re-emitting cannot null any field. `knownIds` is still accepted but ignored. |

The bgtimesport rollout first mixed the first two patterns (it emitted all events but fetched the detail page only for new ones), which would have cleared distances, prices and regulamin from known rows on every re-run. It switched to the timekeeper pattern.

Rate-limit detail-page fetches with `await new Promise(r => setTimeout(r, 1100))` between requests. Use `User-Agent: 'leszy.run/1.0 (lukasz@leszy.run)'`.

## 5b. Detect event_types and is_kids correctly

`event_types` decides whether your scraper's rows merge with same-event rows from other scrapers. `hasDistinguishingConflict` compares the `style:` tags of two rows as a SET. Disjoint sets always reject the merge (`{trail}` against `{ocr}`, `{trail}` against `{nw}`). One-sided absence is tolerated (except for `kids:`), so a row with no style tag at all still merges.

A strict subset (`{trail}` against `{trail, nw}`) merges since 2026-11-08, unless an extra style on the bigger side is stated in that side's own NAME. The name regexes in `distinguishingTags` set `named:<style>` tags for this. Some name forms qualify the check without adding a style: `nordic` alone, `z kijami` / `z kijkami` for nw, and `cross` / `przełaj` as nouns for trail. An extra style that only `event_types` carry almost always comes from the LLM enricher, or from a scraper seeing a side race of the same event. Before the change such a style blocked every later source: Leśna Piątka Odwrotnie (biegnijmy `{trail}` against a maratonypolskie + biegiwpolsce row enriched to `{trail, nw}`) stayed a duplicate. Measured on scraper_all on 2026-11-08: 11 dedup pairs and 1 merge pair were blocked only by a style subset, and all 12 were one event. The rule merges 11 of them and keeps apart `3. Bieg Górala Szlakiem Papieskim oraz marsz Nordic Walking` (a conservative miss), because a name that states the extra style is how a separate NW race reads (`Wataha 7 km` / `Wataha 7 km Nordic Walking`, protiming24). Tests: `backend/test/styleSubset.test.js`.

Before that rule, emitting MORE tags than the other sources did as much damage as emitting none. Measured on 2026-09-17 on biegigorskie: tagging every mountain race `{trail, ultra}` blocked merges with generalist rows tagged `{trail}`, and dropping `ultra` then blocked merges with the rows tagged `{trail, ultra}`. That gave 23 duplicates one way and 28 the other. `ultra` has since left the style category. A style stated in a name still blocks a subset, and a disjoint set still blocks, so match what the other sources say about the same races, and check it in the dry-run before you apply.

### `event_types`: default to the umbrella name; add subdivisions only when safe

Detect from the umbrella event name by default, not from the headings of its sub-races. Use the tags `distinguishingTags()` reads as styles: `trail`, `nordic walking` and `ocr`. `ultra` is still a valid event type but no longer counts as a style. Polish keywords:

```js
function detectEventTypes(name) {
  const blob = (name || '').toLowerCase()
  const tags = new Set()
  if (/g[oó]rsk[aiey]|leśn[aey]|\btrail\b|cross(?:owy|owa|owe)?\b/i.test(blob)) tags.add('trail')
  if (/nordic\s*walking|\bnw\b|marsz\s+z\s+kijami/i.test(blob)) tags.add('nordic walking')
  if (/\bultra\b|\b\d{1,3}\s*h\s*run\b/i.test(blob)) tags.add('ultra')
  if (/\bocr\b/i.test(blob)) tags.add('ocr')
  return [...tags]
}
```

Nordic Walking is often written in Polish. Timing and registration sites label it "marsz z kijami" (march with poles), sometimes "chód z kijami" or "marsz nordic", and the `nordic walking|nw` keywords alone miss these. zapisyvaldano's `Mistrzowski Marsz z kijami` sub-race went untagged until the regex was extended (2026-06-02). Add `marsz\s+z\s+kijami` to the NW branch.

Pass BOTH the umbrella name AND the raw distances string, to catch type signals in the distances. Some sources write `nw 6km` in the distances field, which `\bnw\b` in the name alone does not see:

```js
const eventTypes = detectEventTypes(`${name} ${distancesRaw || ''}`)
```

The umbrella name is the default because sub-race headings over-tag. If the umbrella has a running and an NW sub-race, picking up `'nordic walking'` from the sub-race can create a tag-set mismatch with aggregators that tag only from umbrella names (biegiwpolsce, maratonypolskie). Bgtimesport's `X Leśne Bieganie` failed to merge with biegiwpolsce until detection was restricted to the umbrella.

There is one exception, where tagging from a sub-race is safe and useful. Read `hasDistinguishingConflict` (`dedup.js`) before you decide. The guard compares tags per category (kids, audience, distance, style, edition) and tolerates one-sided absence except for `kids:`: if one row has zero `style:` tags, that category is skipped and there is no conflict. A style conflict fires when both rows have style tags and the sets are disjoint, or when one is a strict subset of the other and an extra style is stated in the bigger side's name (see above). So:

- Safe: the umbrella name carries NO style keyword and a sub-competition reveals a style. A plain `Bieg "Letnia Forma"` with a "Nordic walking" sub-race gives `{style:nw}` against an aggregator's `{}`, and they merge. Registration hosts that expose per-competition names (zapisyonline's `.competitions .event .item.name`) give a real signal the umbrella hides. zapisyonline does this since 2026-06-01.
- Was dangerous, now tolerated: the umbrella name ALREADY triggers a style regex AND a sub-competition adds a *different* style. A `Cross …` event gets `style:trail` from the name, plus an NW sub-race, so `{trail,nw}`; an umbrella-only aggregator emits `{trail}`. Since 2026-11-08 that subset merges, because the extra `nw` is not in the name. It still blocks when the extra style is in your row's name. It also blocks against a row tagged `{nw}` alone, because then the extra style is `trail` and your row's name states it. Umbrella-only detection therefore stays the safer default.

Practical rule for a registration host: detect the style from `umbrella name + all competition names`. If the umbrella name itself matches a style regex, do NOT also append a sub-race style; use the umbrella name alone for that event.

### `is_kids`: true if ANY subdivision is for kids (lumisport rule)

This goes the other way: `is_kids` looks at *all* signals, not just the umbrella. Lumisport sets `is_kids=true` whenever any `pa_dystans` term of a product names `dzieci`. Follow that pattern. The merge guard does not read `is_kids`, because it can come from sub-race detection on a mixed event. Its kids tags come from the name (`kids:named`) and from `dzieci` in the event types (`audience:kids`). Publish adds `dzieci` to `calendar_events.event_type` when `is_kids` is true.

```js
// Watch out: \b doesn't recognize Polish letters in JS regex.
// Use a manual non-letter boundary instead.
const NB = '[^a-ząćęłńóśźż]'
function hasKidsSignal(name) {
  if (!name) return false
  const s = ` ${name.toLowerCase()} `
  if (new RegExp(`(?:biegi|dla)\\s+dzieci`).test(s)) return true
  if (new RegExp(`${NB}dzieci${NB}`).test(s)) return true  // catches standalone "- DZIECI"
  if (new RegExp(`${NB}m[lł]odzie[zż]`).test(s)) return true
  if (new RegExp(`${NB}świetlik`).test(s)) return true
  if (new RegExp(`${NB}kids?${NB}`).test(s)) return true
  if (new RegExp(`${NB}mini[\\-a-ząćęłńóśźż]`).test(s)) return true
  return false
}

// In scrape(): is_kids = hasKidsSignal(umbrellaName) || anyBiegMatchedKids
```

"Mini" needs care. Match `MiniKierpce` and `Mini-Maraton` (kids events whose name starts with Mini), and `miniBucze` as a subdivision (a kids race inside an adult umbrella), but not arbitrary words that contain `mini`. The non-letter boundary `${NB}mini[\\-a-ząćęłńóśźż]` handles all three.

## 5c. Distances field format

`distances` must hold clean numbers and units only, with no activity-type prefixes and no filler phrases:

- Correct: `"8 km, 6 km"`, `"5 km, 10 km, 21.1 km"`
- Wrong: `"bieg 8km, nw 6km"`, `"8km,6km"`, `"8 km, biegi dla dzieci"`

If the source mixes distances with category labels (common on Polish timing-company sites), strip them:

```js
// Input: "bieg 8km, nw 6km, biegi dla dzieci i młodzieży, rolki"
// Output: "8 km, 6 km"
function cleanDistances(raw) {
  if (!raw) return null
  let s = raw
    .replace(/biegi dla dzieci i m[lł]odzie[żz]y?/gi, '')
    .replace(/biegi dla dzieci/gi, '')
    .replace(/biegi dla m[lł]odzie[żz]y?/gi, '')
    .replace(/rolki/gi, '')
    .replace(/\bnw\s+(?=\d)/gi, '')           // "nw 6km" → "6km"
    .replace(/\bbieg\s+(?=\d)/gi, '')          // "bieg 8km" → "8km"
    .replace(/(\d+)\s*km\b/gi, (_, n) => `${n} km`)   // "8km" → "8 km"
    .replace(/(\d{2,})\s*m\b/g,  (_, n) => `${n} m`)  // "400m" → "400 m"
    .trim()
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .replace(/,\s*,+/g, ',')
    .trim()
  return s || null
}
```

Return `null`, not an empty string, when the source has no distance data.

## 5d. Automatic dostartu API enrichment

You do not need to add enrichment code to your scraper. The pipeline in `index.js` calls `enrichFromUrl()` from `backend/src/scrapers/apiEnrich.js` for every scraped event whose `registration_url` points to a dostartu-like platform: `dostartu.pl` or one of its white-label hosts (`WHITE_LABEL_HOSTS` in `sources/dostartu.js`: `zapisy.personalbest.pl`, `zapisy.domtel-sport.pl`, `zapisy.mktime.pl`, `zapisy.o-timing.pl`). It skips an event that already has both `price_from` and `registration_deadline`.

`enrichFromUrl()` fills these without overwriting existing scraper data:
- `price_from`, `price_to`, `registration_deadline` from the dostartu classifications API
- `regulamin_url`, `website` from the dostartu competition API
- `distances`, `is_kids` from the classification names (the scraper's distances win if it has them)
- `location`, `lat`, `lng` from the dostartu competition API

How it works in the pipeline:
```js
// index.js — after scraping, before upsert
if (!SELF_ENRICHING_SOURCES.has(source.name)) {
  for (let j = 0; j < rawEvents.length; j++) {
    if (!isDostartuLikeUrl(rawEvents[j].registration_url)) continue
    rawEvents[j] = await enrichFromUrl(rawEvents[j])
    await new Promise(r => setTimeout(r, 300))  // rate limit
  }
}
```

`SELF_ENRICHING_SOURCES` (currently `dostartu` and `elektronicznezapisy`) lists the scrapers that call the dostartu API themselves, because their dostartu URL sits in a field other than `registration_url`. Do not add your scraper here unless it has its own enrichment logic inside the scraper.

If your scraper's dostartu URL lives in a field other than `registration_url` (for example `externalWebsite`), call `enrichFromUrl({ registration_url: externalWebsite, name, ... })` inside the scraper, and add your source to `SELF_ENRICHING_SOURCES` to skip the pipeline-level enrichment.

`registration_deadline` needs a Supabase column. If your scraper's table has no `registration_deadline date`, `mapRow` drops the enriched value without a warning. Add the column to the CREATE TABLE in section 4 AND to `mapRow` in section 6.

## 5e. Registration hosts: prices live one click deeper

First check whether the prices are already on the detail page, because not every registration host hides them one click deeper. zapisyvaldano (2026-06-02) shows a full structured "Cennik" block right on `/event/<id>` (one price per competition per date tier), and its `/register` button only 302s to a login, so the extra fetch is both unnecessary and useless. zapisyonline (below) is the harder case, where you have to follow each "Zapisz się". Look at one detail page before you decide which pattern you need.

On a registration *host* (the source hosts the actual sign-up, not just a listing), the detail page often shows distances and an organizer link but NO prices. The prices and the deadline of each tier live on the per-competition registration page behind the "Zapisz się" button. The zapisyonline pattern (2026-06-01):

```
/wydarzenie/<eventId>,<slug>      ← detail page: distances, website, regulamin
   └─ .competitions .event .item.btn a[href^="/zapisy/"]   ← one per sub-race
        → /zapisy/<competitionId>,<slug>    ← THIS page has prices
             .price.has              → "159,00 zł" (one per packet/wave)
             .msg "obowiązuje do <YYYY-MM-DD>"  → that tier's expiry
```

Follow every competition's button, then aggregate across ALL packets of ALL competitions:
- `price_from` = `Math.min(...)`, `price_to` = `Math.max(...)`: exactly the lowest (usually kids) and the highest (usually the longest adult distance) registration price. A single price gives from == to.
- `registration_deadline` = the latest "obowiązuje do" date seen, because registration stays open through the final price tier. ISO dates sort correctly as strings.

Rate-limit the extra fetches like any detail fetch (`setTimeout(r, 1100)`). This multiplies the requests per event by the number of sub-races, so do it only for NEW events (the timekeeper `knownIds` pattern).

Donation tiers: check that the prices are entry fees, not "cegiełki". Charity events list donation packets ("Pakiet 35/50/100/.../1000 zł") on the same registration page, with the same markup as real entry fees. A blind min/max turns those into a bogus `price_to` (zapisyonline `Wiosna na sportowo` got 0–500 on a 30 m run). Before you trust a wide price spread, inspect the packet names (`.pname`). Tiered "Pakiet N zł" packets with no distance are donations, so leave the price null. No clean automated signal exists, so spot-check events whose `price_to` dwarfs the distance.

Fees in the page text: read prices from the STRUCTURED price block only, and do not grep every "zł" on the page. Detail pages repeat fees in the description: the regulamin excerpt ("50,00 zł – I próg", "100,00 zł – płatne w dniu startu") and, worse, handling fees that are not entry fees at all ("opłata manipulacyjna za przepisanie pakietu: 20,00 zł"). A page-wide `\d+\s*zł` match pulls in the 20 zł transfer fee as `price_from` and the day-of 100 zł as `price_to`. Target the structured pricing element only. On zapisyvaldano the Cennik price spans carry a class pair (`text-rose-600` + `font-semibold`) that the amounts in the text lack, so filtering on the class keeps only the real tiers (2026-06-02). As a sanity check, structured tiers are usually round integers ("50 zł"), while fees in the text often carry decimals ("50,00 zł") and surrounding words.

## 5f. `website`: trust the source's DECLARED official link

When the source has a dedicated official-site field (zapisyonline's "Oficjalna strona" / `.item.www` block), use it as `website` even if it is a Facebook page. Many Polish events have no standalone site and Facebook is their real presence (user directive, 2026-06-01). Strip only the timing platform's own and asset hosts (`zapisyonline`, `triso`, `googleapis`, `gstatic`, `skype`).

The "first external link" fallback, used when there is no declared field, must STILL skip social sites (`facebook`, `instagram`, `youtube`, …), because there a Facebook hit is a share-widget guess, not a declared link. That takes two filters:

```js
const isPlatformHost = (href) => /zapisyonline\.pl|triso\.pl|googleapis|gstatic|skype/i.test(href)
const isSocialHost   = (href) => /facebook|fb\.com|fb\.me|instagram|youtube/i.test(href)
let website = $('.item.www .value a[href^="http"]').first().attr('href') || null
if (website && isPlatformHost(website)) website = null          // declared link: only strip platform
if (!website) $('a[href^="http"]').each((_, a) => {             // fallback: also skip social
  if (website) return
  const href = $(a).attr('href') || ''
  if (isPlatformHost(href) || isSocialHost(href)) return
  website = href
})
```

The Python enricher still checks and rejects social links when it has no declared link to trust. This exception applies on the scraper side only, to fields the source itself labels official.

## 6. Wire into the pipeline

[backend/src/scrapers/index.js](../../../backend/src/scrapers/index.js):

```js
import { scrape as scrape<Name> } from './sources/<name>.js'
// …
const sources = [
  …,
  {
    name: '<name>',
    scrape: scrape<Name>,
    table: 'scraper_<name>',
    mapRow: (raw) => ({
      name: raw.name, date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,  // DATE — add column in section 4
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
]
```

[backend/src/scrapers/dedup.js](../../../backend/src/scrapers/dedup.js):

```js
const SOURCE_PRIORITY = {
  …,
  '<name>': <chosen priority>,
}
```

## 7. Data sources table

In `.claude/skills/calendar-pipeline/sources.md`, bump the `### Data sources (N scrapers)` count and append a row to the table.

## 8. Smoke test (in this order)

### Destructive-write authorization rules (read first)

The pipeline has several `--apply` steps that write to Supabase. Each one needs its own explicit user OK. Do not infer that one authorization covers the next.

- Auto mode does NOT relax these rules. The auto-mode reminder says "Auto mode is not a license to destroy. Anything that deletes data or modifies shared or production systems still needs explicit user confirmation." `scraper_all` and `calendar_events` hold shared production data. "Prefer action over planning" applies to local code edits and read-only investigation, not to `--apply` commands.
- A confirmation answers the most recent specific question only. A "yes" / "ok" / "sey" / "proceed" applies ONLY to the proposal in your previous message. It does NOT carry across topics, tasks or open todos. If two tasks are in flight (for example "enrich event X" and "scraper rollout pending --apply") and the user answers a one-word "yes", it answers the most recent specific ask, NOT both. When in doubt, ask again: *"To confirm: you mean apply the merge for `<name>`, right? Not the enrichment update I asked about earlier."*
- A "ready to apply, awaiting OK" status line is not an open question. If you said "awaiting OK" three turns ago, then asked something else and got "yes", that "yes" answered the recent question and not the earlier item. Treat awaiting-OK items as inactive until the user explicitly returns to them.
- "Fix the bug" does not mean "apply the merge". If the user authorizes a change to the merge or scraper code, that authorizes the code edit only. After the edit, re-run the dry-run and show the new output. Do not `--apply` without a fresh OK that names the apply step.
- "Yes, that's a separate event" does not mean "apply the merge" either. Confirming how to read the data is not a write authorization.
- "Proceed", "go ahead" and "fix" apply to whatever you just proposed. If the proposal was "I'll fix X and re-show the dry-run", then `--apply` is not yet OK'd. Ask explicitly: "Apply now?"
- A clean dry-run does not authorize `--apply`. Show the dry-run and wait. Each `--apply` is its own decision point.
- Do not suggest the next step ("Next: publish to calendar_events") unprompted. After a successful `--apply`, stop and let the user decide what comes next.
- If the user expresses surprise ("wtf why" / "you were supposed to dry-run only" / "are you fucking mental"), STOP. Do not write anything else. Acknowledge it, propose a rollback, and wait.

### Confirmation hygiene: pre-apply checklist

Before you run ANY `--apply` command, check all of these in the most recent user message (not earlier in the session):

1. The user named the specific operation (`run-merge.js --apply`, `run-publish.js --apply`, the table being written, and so on), or referred without ambiguity to the proposal you made one turn earlier.
2. No other open "awaiting OK" item could plausibly be what they are answering.
3. You proposed THIS specific apply step in your immediately preceding message.

If any of those is unclear, ask again. One more confirmation costs little. Unauthorized writes to shared tables cost a lot: rollback work, lost trust, and possibly lost data if the rollback order below is not followed.

If `--apply` produced a state the user did not want, the rollback has to run in a set order.

`DELETE WHERE source = '<name>'` catches more than the rows the new scraper created. When a high-priority new scraper merges into an existing row, `incomingWinsOver` lets it replace the row's primary `source/source_id/source_url`. A `maratonypolskie` row whose primary became `protiming24` is then deleted by the naive query, and with it a legitimate cross-source row whose original maratonypolskie data is lost from `scraper_all`. The restore-primary UPDATE meant to fix this then runs on rows that are already deleted: it does nothing, and the data is lost without an error.

Correct rollback order:

```sql
-- 1. FIRST restore primary on rows that were taken over by --apply.
--    Identify by: source = '<name>' AND has another source in source_links.
--    For each such row, restore primary to the highest-priority remaining
--    source_links entry (e.g. maratonypolskie/88574, biegiwpolsce/2080, etc.).
--    Inspect each manually — there's no generic restore.
UPDATE scraper_all SET source = 'maratonypolskie', source_id = '<id>', source_url = '<url>' WHERE id = '<row_id>';
-- ... repeat per row

-- 2. THEN remove the new scraper's entries from source_links of all rows
UPDATE scraper_all
SET source_links = COALESCE(
  (SELECT jsonb_agg(elem) FROM jsonb_array_elements(source_links) elem
   WHERE elem->>'source' != '<name>'),
  '[]'::jsonb
)
WHERE source_links::text LIKE '%<name>%';

-- 3. NOW delete only rows that are exclusively from the new scraper.
--    By this point, cross-source rows have their primary restored → won't match.
DELETE FROM scraper_all WHERE source = '<name>';

-- 4. Reset merged_at on raw rows so they re-merge cleanly next time
UPDATE scraper_<name> SET merged_at = NULL;
```

Before ANY rollback, query first for the scraper_all rows that have `source = '<name>'` AND another source in `source_links`. Those are the takeovers whose primary needs restoring. If you skip this and run the DELETE first, the cross-source row data is gone, and you have to rebuild it from the raw tables (`INSERT ... SELECT FROM scraper_<other>`).

### Run the steps

The backend runs natively on the host; there is no long-running backend container to copy files into or exec into. Run every step from the worktree, so it uses your new code:

```bash
# 1. Standalone: check the shape of the scraped rows
cd backend && node --env-file=../.env -e "
import('./src/scrapers/sources/<name>.js').then(async m => {
  const rows = await m.scrape({ knownIds: new Set() })
  console.log('count:', rows.length)
  console.log(JSON.stringify(rows, null, 2))
})
"

# 2. Pipeline run for this source only: checks the wiring and the write to scraper_<name>
cd backend && node --env-file=../.env scripts/run-scrapers.js --only <name>

# 3. DRY-RUN merge: review the scraper output AND the scraper_all writes it would make.
#    Output sections per source:
#      - Data coverage: name=N/N, distances=N/N, event_types=N/N, ... Check at a
#        glance that required fields are filled and nice-to-haves look reasonable
#      - Rows: per-row dump (date | location | name | [distances] | {tags} | flags)
#        with reg/rul/web/geo presence flags. Check that each row's data makes sense
#      - Merge decisions: + created or ~ merged, with the reason (source_link,
#        jaccard=0.42, city+jaccard=0.55, etc.). Spot wrong fuzzy matches
#        BEFORE writing
#      - Skipped count: how many rows the merge filter dropped (non-running
#        events, past dates, junk patterns)
cd backend && node --env-file=../.env scripts/run-merge.js

# 4. Stop and ask the user to review the dry-run output. Do not --apply
#    until the user confirms the matches look correct.
#
#    Both `findScraperAllMatch` (raw → scraper_all merge) and `run-dedup.js`
#    (dedup within scraper_all) reject a pair with the same tag guard, so both
#    stages make the same semantic decision and dedup cannot undo a correct merge:
#
#    a) Distinguishing-tag guard (semantic): `distinguishingTags(event)` in
#       `dedup.js` extracts tags in five categories: kids (a kids word in the
#       name such as "dzieci"/"świetlik"/"młodzież"; one-sided presence is a
#       conflict), audience ('dzieci' in the event types), distance (Maraton vs
#       Półmaraton vs Ćwierćmaraton, from the name), style (trail/nw/ocr, from
#       event_types and from name regexes) and edition (the Nth edition in the
#       name). A conflict in any category rejects the match and the events stay
#       distinct. Add new tags in `distinguishingTags()` if you spot a gap.
#
#    b) Best jaccard among the remaining candidates (findScraperAllMatch):
#       it picks the highest-jaccard row instead of the first match, so a
#       weaker match cannot win just because it comes earlier in the list.
#       A candidate in a different town is skipped before that.
#
#    If the dry-run still shows a wrong fuzzy match, extend
#    `distinguishingTags()` with the missing semantic category. Do not add
#    per-scraper workarounds before the insert.

# 5. Apply merge after user OK
cd backend && node --env-file=../.env scripts/run-merge.js --apply

# 6. Dry-run publish
cd backend && node --env-file=../.env scripts/run-publish.js

# 7. Apply publish after user OK
cd backend && node --env-file=../.env scripts/run-publish.js --apply
```

After step 5, query `scraper_all` for `source = '<name>'` and confirm field by field. Check again that no collision within the batch got through: for each pair of same-date, same-city events from your scraper, each should have its own row.

## 9. Handle overlap events

The new scraper may cover events already in `calendar_events` from another source, with a higher priority. The merge then changes `scraper_all.source` to the new one, but the `calendar_events` row was already published from the old record. `run-publish.js --apply` fills only empty fields on it, because the new record is not the row's own record (`lib/publishOwnRecord.js`): only distances grow when the new record has strictly more, and event types are added to. For overlap events whose values are already filled:

1. Query the CE rows that match scraper_all on source_links.
2. For each, state the diff and ask the user before the UPDATE (the CLAUDE.md "Database write safety" rule applies).
3. Skip the fields listed in `locked_fields`.
4. After the updates, run `node --env-file=../.env scripts/publish-event-pages.js --apply` to publish the manifest and OG images to Supabase Storage.

## 10. Update docs

Two files track the scraper list. Update both:

- `.claude/skills/calendar-pipeline/sources.md`: section 7 above.
- `docs/scrapers.md`: find the scraper → table mapping under "Pipeline orchestration (`index.js`)" and append a row:
```
| <name> | `scraper_<name>` | `source_id` |
```

## 11. Refresh manifest

Do this after ANY change to `calendar_events` (publish and manual backfill). The manifest and the OG images go to Supabase Storage, not git; the commit of `public/data-version.json` is what deploys them:
```bash
cd backend && node --env-file=../.env scripts/publish-event-pages.js --apply
# then commit public/data-version.json on your branch and merge it through a PR (dev-workflow skill)
```

## Common pitfalls

| Pitfall | Symptom | Fix |
|---|---|---|
| lat/lng stored as unbounded numeric | publish report shows hundreds of phantom diffs | Use `numeric(9, 6)` matching calendar_events |
| Rows without a date dropped before the raw table | Pipeline says "found=N upserted=M" with M < N and no error | The pipeline keeps a row only `if (row.name && row.date)`: check the scraper logs for date parse failures |
| Reverse-engineered URL pattern | Login redirects strip the event id; URLs look fine but go nowhere | Scrape the source's own "Zapisz się" `href` instead |
| Cross-source fuzzy match collapses distinct events | Świetlików (kids) merged into Bieg Nocny (adults) on same date+city; Maraton merged into Półmaraton | The distinguishing-tag guard now catches kids, audience, distance, style and edition conflicts. If a NEW conflict gets through, extend `distinguishingTags()` instead of working around it before the insert |
| Collision within one batch | Bieg + NW variant of the same race on the same date: the first creates a row, the second fuzzy-matches into it | The style guard keeps them apart only when both rows carry style tags; a row with none merges into either. Check that both stay separate in the dry-run |
| Cross-source fuzzy match misses | Scraper inserts a new row, and `calendar_events` ends up with two rows for the same event | After publish, check the `fuzzySkipped` log; merge them in the admin Duplikaty view |
| Distinguishing-tag guard rejects legitimate merges | Dry-run shows `created=N` for events you know exist in scraper_all from another source | Your `style:` tags are disjoint from theirs, or the bigger side's extra style is stated in its own name. Print both sides with `distinguishingTags()` before guessing, and check the tags each NAME adds: a name with "Trail", "Crossowy" or "Nordic Walking" adds the style whatever `event_types` says. Section 5b |
| Polish word boundaries miss | Regex `\bświetlik\b` does not match "Świetlik Run", because JS `\b` does not recognize `ś` | Lowercase the input and use a manual non-letter boundary: `[^a-ząćęłńóśźż]świetlik` |
| Forgot SOURCE_PRIORITY | Lowest priority (defaults to 99): your scraper never wins on field conflicts | Add it to `dedup.js` |
| Distances store activity-type labels | `distances = "bieg 8km, nw 6km"` instead of `"8 km, 6 km"`: merge code cannot parse the distances, the enricher sees junk | Strip the `bieg`/`nw` prefixes and normalize spacing with `cleanDistances()` (section 5c) |
| `detectEventTypes` misses NW from distances | Source writes `nw 6km` only in distances, not in the event name: the tag is missing | Pass `${name} ${distancesRaw || ''}` to `detectEventTypes` |
| `registration_deadline` dropped without a warning | enrichFromUrl fills the deadline but it never lands in the DB | Scraper table needs a `registration_deadline date` column AND mapRow must include `registration_deadline: raw.registration_deadline || null` |
| dostartu enrichment duplicated in the scraper | Scraper calls the dostartu API itself for events whose `registration_url` points to dostartu, and the pipeline calls `enrichFromUrl` too | Add your source to `SELF_ENRICHING_SOURCES` in `index.js` to skip the pipeline-level enrichment |
| `enrichFromUrl` lat/lng overwrites with null | Pipeline calls `enrichFromUrl` on an event that has no lat/lng from the scraper | `enrichFromUrl` uses `event.lat ?? comp?.locationLat ?? null`, which is safe. If you see nulls, check that mapRow includes `lat: raw.lat ?? null` |
| Donation tiers scraped as entry fees | `price_to` far too high for the distance (e.g. 0–500 on a 30 m run) | Charity "Pakiet N zł" packets are not entry fees. Inspect `.pname`/packet names; leave the price null for tiered donations with no distance (section 5e) |
| Sub-race style tag blocks a merge | New registration-host row does not merge with an umbrella-only aggregator row although name, date and city match, and ends up duplicated | The umbrella name already carries a `style:` tag (e.g. `Cross …` → trail) and you appended a second style from a sub-race. Since 2026-11-08 `{trail,nw}` against `{trail}` merges unless your row's name states NW, but it still blocks against `{nw}` alone. Add a sub-race style only when the umbrella has none (section 5b exception) |
| Facebook stripped from the declared website | `website` null for events whose only official presence is a Facebook page | Do not run the social filter on a source's DECLARED official-site field, only on the fallback (section 5f) |
| Fees in the page text scraped as prices | `price_from`=20 (transfer fee) or `price_to`=100 (day-of fee) from text the page repeats outside the price table | Do not grep every `\d+\s*zł` on the page; read only the structured price element (e.g. the class pair `text-rose-600`+`font-semibold` on zapisyvaldano). Structured tiers are round integers; fees in the text carry decimals and words (section 5e) |
| NW labeled in Polish goes untagged | A `Marsz z kijami` sub-race gets no `nordic walking` tag because `detectEventTypes` only matches `nordic walking\|nw` | Add `marsz\s+z\s+kijami` to the NW regex branch (section 5b) |

## Don't

- Don't dockerize Mosquitto.
- Don't add a Drizzle migration for scraper tables (Supabase-only).
- Don't try to parse PDFs in the scraper: PDF parsing (pypdf) stays in the Python enricher.
- Don't permanently delete rejected calendar_events while testing: they prevent the scraper from re-adding the same junk.
- Don't store activity-type labels in `distances` (`"bieg 8km"`, `"nw 6km"`); strip them with `cleanDistances()`.
- Don't add dostartu API enrichment code inside a new scraper. The pipeline does it through `apiEnrich.js` when `registration_url` points to a dostartu-like domain.
- Don't reject every Facebook link as `website`. When the source labels a field "official site", keep it; only the first-external-link fallback skips social sites (section 5f).
- Don't take the min/max of registration prices without checking that they are entry fees and not charity donation tiers (section 5e).
- Don't append a sub-race style tag (nw/ocr/trail) on top of a style the umbrella name already carries. It still blocks the merge against some umbrella-only rows (section 5b exception).
