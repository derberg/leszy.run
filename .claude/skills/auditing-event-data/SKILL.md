---
name: auditing-event-data
description: Use when a scraped calendar event published without full details, when asked "why is <event> not with all details", when reviewing the /calendar-events queue after run-publish, or when hardening a scraper, the merge, or the enricher against a data defect. Covers the four-layer trace, how to count the rows that share a defect, and the defect classes already found.
---

# Auditing event data

One event that published without its price, its regulamin or its distances is
almost never one event. The same scraper drops the same field on every race it
reads. So answer the question "why is this event incomplete" with a fix to the
code and a count of how many rows that fix repairs.

This is the method that produced pull requests #104 to #118. The automated
version runs as `backend/scripts/run-prepublish-review.js`. Use this document
when you run it by hand.

## Answer per field, not per event

An event missing four fields has four questions, and they usually have four
different answers: one field was dropped by the scraper, the next was never
published at all. Answering "this event is incomplete because X" picks one field
and abandons the rest. On 2026-09-18 X-RUN Wielki Finał was missing voivodeship,
regulamin_url, registration_deadline and price_from; the diagnosis covered
price_from, and the voivodeship blank survived the whole review untouched.

Trace each field separately. If you cannot answer for one, say that you could
not, because silence about a field reads as "nothing wrong with it".

## Record what you proved

Proving "nobody published it" costs an agent run, so do not pay for it twice. Write it to
`prepublish_verdicts` (source, source_id, field, verdict, summary, evidence) so
the next run skips the field for 30 days and the admin calendar can tell the
operator why the column is blank. Do not lock the field on `calendar_events`
instead: an organizer who has published nothing today may publish next month,
and a lock would block the real value when it arrives. The "brak" button is a
person's decision.

## Fix the code, not the row

Do not fix the row. Fix the code that produced the row, then re-run the
pipeline. A corrected value typed into `scraper_all` or `calendar_events` is
gone at the next scrape, and it teaches you nothing about the other 900 rows.

## Step 1. Trace the field down four layers

Take one missing field on one event and find the first layer where it is absent.

| Layer | What it holds | How to read it |
|---|---|---|
| 1. `calendar_events` | what the public sees | `select * from calendar_events where source='<s>' and source_id='<id>'` |
| 2. `scraper_all` | the merged and enriched record | `select * from scraper_all where source='<s>' and source_id='<id>'` |
| 3. `scraper_<source>` | what the scraper captured | `select * from scraper_<source> where source_id='<id>'` |
| 4. the live source page | what the organizer published | `curl -sL <source_url>` |

Read the result:

| Absent at | Present at | The defect is in |
|---|---|---|
| 2 | 3 | the merge, `backend/src/scrapers/index.js` |
| 3 | 4 | the scraper, `backend/src/scrapers/sources/<source>.js` |
| 3 | nowhere | nobody published it. This is not a defect. |
| wrong at 1 | correct at 2 | the publish step, or a field lock |
| wrong everywhere | correct at 4 | an enricher overwrote a good value |

Layer 4 is the step people skip, and skipping it is how an agent invents a
scraper bug for a field the organizer never published. Fetch the page.

## Step 2. Count the rows that share the defect

Before you write any fix, count how many other rows carry the same defect. That
count is what makes one event a class of events, and it belongs in the commit
message.

```sql
-- how many rows of this source lost the same field
select count(*) from scraper_all
where source = '<source>' and regulamin_url is null and date >= current_date;

-- is the defect in one source or in the shared code
select source, count(*) filter (where regulamin_url is null) as missing, count(*) as total
from scraper_all where date >= current_date group by source order by missing desc;
```

One source means a scraper bug. Every source means shared code: the picker, the
merge, the enricher.

## Step 3. Fix behind a failing test

Write the test first and watch it fail. Tests live in `backend/test/` and use
`node:test`. Then make the smallest change, and run `npm test --workspace=backend`.

## Step 4. Carry the fix into the data

A fixed scraper does not repair `scraper_all` on its own, because `run-merge`
only reads raw rows where `merged_at IS NULL`. `--force` empties
`scraper_<source>` and inserts every row again with `merged_at` NULL, so the
merge reconsiders all of them.

```bash
cd backend && node --env-file=../.env scripts/run-scrapers.js --only <source> --force <source>
cd backend && node --env-file=../.env scripts/run-merge.js --apply
cd backend && node --env-file=../.env scripts/run-enrich-flags.js --apply   # sets is_kids from distances and name
cd backend && node --env-file=../.env scripts/run-normalize.js --apply
cd backend && node --env-file=../.env scripts/run-publish.js --source <source>   # dry run, then --apply
```

A row that is new to `calendar_events` waits for the enricher (step 7) before publish creates it; add `--include-unenriched` to `run-publish.js` to create it now.

`--force` is required. Without it most scrapers skip the ids they already know,
and a re-emitted row keeps its `merged_at` unless one of the source's
`knownColumns` changed, so the rows you are trying to repair never reach the merge.

## Defect classes already found

New investigations often find one of these again. Check them before you assume
something new.

| Class | What it looked like | Where it was |
|---|---|---|
| Wrong document picked as the regulamin | 19 rows carried an `oswiadczenie` consent form. The scraper took the last PDF on the page. | `backend/src/lib/pickRegulaminUrl.js` now decides |
| A regulamin format the parser refuses | Kosakowo's rules are a `.docx`, the parser matched `.pdf` only, and 45 rows lost the field | `sources/zapisyonline.js` |
| A regulamin that is an HTML page | TKKF Koszalin serves its rules at `/mile`, not as a file | `sources/b4sport.js` |
| Free read as unknown | dostartu leaves the price array empty for free races, so 23 free events said "price unknown" | `sources/dostartu.js` reads `classificationSetting.isPay` |
| A known event never re-read | dostartu rows froze at first-scrape state, missing tiers added later | the `knownIds` skip |
| A source fix that cannot reach `scraper_all` | priority compared a source against itself, so a re-scrape always lost | `incomingWinsOver()` |
| A non-running event with no cycling word in its name | "Poranne Kręcenie" is a bike ride, "Nocny Rajd do Torunia" is a rajd rowerowy | the merge keyword filter, and `SKIP_KEYWORDS` |
| The wrong edition of a regulamin | The organizer links last year's rules, and the enricher reads prices out of them | `run-data-audit.js` flags the filename year |
| A silent crawler failure | Playwright could not start, every page logged as `failed`, and the run still exited 0 | `enricher` preflight |
| A fix that merged and repaired nothing | An enricher fix measured at 60 rows healed none, because only `sources/<name>.js` triggered a re-run | `planHeal()` in `reviewAgents.js` clears the enrichment stamps |
| A city the geocoder cannot resolve | biegigorskie publishes `Żegiestó Zdrój`, one letter short of Żegiestów, so no voivodeship | the source's own typo, not the scraper |
| A venue name where a city belongs | `Muzeum ... w Stawisku` carries `mazowieckie` in its Nominatim hit, which the settlement filter drops | `backend/src/scrapers/geocoder.js` |
| A cached geocode older than the ambiguity check | `Chwałowice` (villages in 6 voivodeships) was cached 2026-03-23 as Świętokrzyskie; a cache hit skips the check, so five Jelcz-Laskowice races got it | `backend/scripts/recheck-geocode-cache.js` lists such cache rows |
| An enricher locked out by a scraper value | A scraper-written `0` price blocked the regulamin from correcting it | the scalar merge treats `0` as provisional |
| A regulamin only a script can reach | raceresult shows it in a "Regulamin" tab loaded from `/<id>/<key>/config`, so ZIMOWY ULTRA TURNICKI published without one | `scripts/lib/raceresult-regulamin.js` in step 8 |
| An API that swapped which field is bare | dostartu moved the bare `statute_files/<id>_pl.pdf` from `statuteFilePl` to `statuteLinkPl`; 81 rows kept unfetchable links after #181 | `statuteUrl()` in `sources/dostartu.js` absolutises both |
| A fix that never ran nightly | The scheduler runs `leszyrun-backend` / `leszyrun-enricher` images nobody rebuilt; on 2026-12-08 they were 2 and 4 weeks old, so #532 had never run. Check `docker image inspect` dates before blaming code | `scheduler/src/imageFreshness.js` warns |
| A search or map link as an event URL | A directory's "Zapisy" pointed at `google.com/search?q=…registration`; descriptions link the venue on Google Maps | `lib/notEventUrl.js` in the merge, `SEARCH_HOSTS` in `discover.py` |
| An institution's statute as the regulamin | A school page with a race poster: its STATUT pdf matched the town via the host and scored as a full regulamin | city tier reads `ownPath`; `INSTITUTION_STATUTE` in `looksLikeRegulamin.js` |
| A platform demo event | etiming's "Marathon Przykładowy" in "Przykładowo" | `lib/placeholderEvent.js` |
| A page that belongs to the event but is not the thing asked for | A Suwałki news article and a Nałęczów announcement as `registration_url`, Świebodzin's previous-edition page, a list of every regulamin of one organizer as `regulamin_url` (2026-12-14). Both verifiers only asked "does this page belong to the event" | `verify.py` / `verify-url.js` pre-checks: sign-up offered, edition numeral, event year, regulamin listing |
| Another event's regulamin via the wrapper hop | Turbacz Summer Trail got the Winter Trail regulamin on 2 of 3 name words, then 8.1 mined its distances, prices and "nocny" | `labelWords` in `registration-page-regulamin.js` (the words that tell another edition apart); `editionCheck` in step 8.1 |
| A model default written as data | Both prompts called `uliczny` the default, and step 7 wrote types with no regulamin read: 177 future rows held only `uliczny`, incl. forest, park and military courses | prompts; `_merge_event_types` needs `had_content` |
| A team or family fee as the entry price | 3 x Śnieżka: relay team 1350 zł as `price_to`, RODZINA category as a kids' race | price hints, `regex_prepass.py`, IS_KIDS wording |
| A non-race only the URL reveals | b4sport `rajdy_piesze` (Letnie Gorce) and `turbacz_trail_wolontariat` (a volunteer form, published) | `isNonRunningEvent` reads the organizer segment for those words |
| A site root as `registration_url` from a scraper | biegigorskie's ZAPISY cell linked biegzboja.pl/; `is_bare_origin` only guarded enricher candidates | `registrationAndWebsite` in `lib/notEventUrl.js` |
| A verifier that cannot read the document | Step 8 used WebFetch, which cannot read `.docx` or SPAs; "uncertain" was recorded as a rejection (52 rows) | `verify-url.js` reads locally; unreadable = `unread` |
| An organizer moved to a new site | zmierzymyczas moved its 2027 editions to the portal.zmierzymyczas.pl SPA; 4 races were missing entirely | portal API listing in `sources/zmierzymyczas.js` |
| Every race of a cycle on one event | Kąty Wrocławskie's cycle regulamin lists Bieg 1–4 with their towns and distances; race 1 got all four (6.1, 6.5, 4.5, 5 km) and the 135 zł whole-cycle pass as `price_to`. The scraper had no distances; step 7 wrote them | both regulamin prompts (`llm.py`, `run-enrich-from-regulamin.js`, `ai-fillable.js`) |
| A training session or workshop sold as a race | zapisyonline's weekly free "Poniedziałek biegowy … (trening funkcjonalny)" and "Warsztaty Mikołajkowe", each with a "1 m" placeholder distance that also made them kids' events | `lib/trainingSession.js` in the merge, auto-approve and `sources/zapisyonline.js` |
| Another race of a series in the link's slug | raxero's `59-i-zimowy-bieg-gorala` (January) became the sign-up of 4. Bieg Górala (June, 2026-12-16): the edition numeral sat one word before the name | `is_other_edition` in `discover.py`, one path segment only (an upload month `/2026/12/regulamin-…` is not an edition) |
| A platform's test event as the sign-up | zapisyonline's `1144,biegi-gorskie-w-falenicy-test` (a training run) on four Wesołe Biegi Górskie stages | `_TEST_EVENT` in `discover.py` |
| A regulamin two editions old mined | VII Bieg Malinowy Mikołaj (2027) got the V edition's 2025 regulamin, its 40 zł and its sign-up link; `editionCheck` counted only ±1 year | `editionCheck` in `run-enrich-from-regulamin.js` |
| A kids-only event with no distance | elektronicznezapisy kept kids metres out of every list, so POSTAW NA SPORT! (16424), ONE TERMINAL RUN … KIDS (16429) and five more Kids Cup events published empty though their programme listed 100–800 m | `kidsDistancesFromDescription` in `sources/elektronicznezapisy.js` (name says kids; programme or Cennik metres) |
| An announcement with no link published | pomiaryczasu lists far-future events as name + date + type only; 37. Bieg Legionów and 4. Bieg Górala went active with no link and no town | `sources/pomiaryczasu.js` skips them; known bare rows re-read |
| A publish "update" that changes nothing | Four scraper_all records matched Poznański Bieg Niepodległości and each overwrote its price in turn (89/125, 89/200, 60/80, 70/90); the last won, every day, and the run reported ~20 such updates | `lib/publishOwnRecord.js`: only the row's own record replaces |
| A ski race whose name has no ski word | XIV Bieg Podhalański im. Jana Pawła II (ultimasport) and 5 active rows (Bieg Lotników, Nocna 12, Leśna 12, Puchar Kościeliska, Sylwester na biegówkach): only the regulamin says biegi narciarskie / styl klasyczny / PZN | `looksLikeSkiRegulamin` in `lib/nonRunningSport.js`; ultimasport reads the PDF |
| A regulamin link to a file that does not exist | dostartu's API names `statute_files/<id>_pl.pdf` for races whose organizer never uploaded one; the address answers 200 with the site's JavaScript shell. `detectKind` read it as a PDF by its extension, pdftotext gave nothing, and an empty PDF counts as a scan (`unknown`), so 13 of 88 future rows kept a dead link (2026-12-17, Zima Małych Mistrzów) | `detectKind` and `isDocumentAddress` in `scripts/lib/regulaminDocument.js` |
| A platform's test event or a roller race published | dostartu's "Sylwestrowy bieg testowy" and "Zawody testowe dla MKTeam", timesport's "Mazurski Maraton Rolkowy" were active (2026-12-17); "Test Coopera" is a real run | `TEST_EVENT` in `lib/placeholderEvent.js`, rolki in `lib/nonRunningSport.js` |
| A type the listing shows as an icon | maratonypolskie marks each row with a discipline icon (przełaj, górski, ultra); the scraper read it only to drop ski races, so 3 Bieg Niezłomnych and Wilcze Gronie had no event_type (2026-12-22) | `ICON_TYPES` in `sources/maratonypolskie.js` |
| A platform's default map pin as coordinates | dostartu drops an unmoved pin at 52.1425, 19.4238 (near Łódź); four Sztafeta JYSK 2027 stages hundreds of km away and 13. Cross Mikołajkowy became Łódzkie, 27 scraper_all rows carried it (2026-12-23) | `eventCoords` in `sources/dostartu.js` |
| A regulamin uploaded after our first look | dostartu's API names the statute file before it exists; step 8.1 cleared the dead link and the later upload changed nothing we compare. 17814 (Viva Las Natalin) sat in the queue with no regulamin, 32 more future rows had no file yet (2026-12-29) | `uploadedStatute` in `sources/dostartu.js` |
| A timing site that moved and left a 404 behind | maratonczykpomiarczasu.pl left Drupal; `/wydarzenia-biegowe` answered 404 and the scraper logged one error a night and stored nothing from 2026-11-29. 3. Bieg Niezłomnych reached the queue from maratonypolskie with no link (2026-12-22); 13 events were missing | `/kalendarz/` cards in `sources/maratonczykpomiarczasu.js`; a 0-event calendar now logs ❌ |

## Finding what the source left out, by hand

A bare row (a directory such as maratonypolskie gives a name, date and town, with the
details behind a login) is often published somewhere else. When the operator asks
for a by-hand hunt in their browser, look in this order:

1. Facebook **events**: `https://www.facebook.com/search/events?q=<name> <town>`. The
   posts search (`/search/posts`) turns up almost nothing. On 2026-12-22 the events search
   found 4. Bieg WOŚP Wola Chorzelowska as its first result after the posts search had
   failed. Organizers create the event only a few weeks or months ahead, so a race
   further off usually has none yet.
2. A local news portal (web search for the name plus the town). hej.mielec.pl named
   the organizer and its site.
3. The organizer's own page, which carries the regulamin, fee and deadline
   (studiowizualne.com/event/115).

This is a by-hand method, never a scraper: Facebook needs a login and blocks bots.
Write what you find to `calendar_events` only after the operator says yes, and still
follow the URL checks in the root CLAUDE.md: a sign-up button that leads to a login
page loses the race id, so link the event page instead.

## Traps

A 200 OK does not mean the URL is right. Follow the redirects with
`curl -sIL` and confirm the page carries the event name, the race id or the
date. A login page returns 200 and strips the race id.

The word regulamin means the rules. Polish timing sites publish an `oswiadczenie`,
a `klauzula RODO` and a course map on the same page. Picking by link order picks
the consent form. Because the enricher reads prices, deadline and distances out
of whatever it is given, one wrong link empties those fields or invents them.

A `price_from` of 0 is an answer. It means the race is free.

A locked field is already decided. The "brak" button in the admin list records that
a race genuinely has no regulamin. Do not investigate it again.

A field that is absent at source is not a bug. Say so and stop. If you invent a
scraper defect for data that nobody published, the fix you write then drops real
data somewhere else.

A wider keyword filter removes more than you intend. A rule that drops cycling events
whose name says `rowerow` also drops a running race called "Bieg Rowerowej
Doliny". Check what a new filter removes before shipping it.

## Related

- `.claude/skills/adding-a-new-scraper/SKILL.md` for a new source
- `.claude/skills/dev-workflow/SKILL.md` for the worktree and pull request flow
- `docs/scrapers.md` for the pipeline steps
