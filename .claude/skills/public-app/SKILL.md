---
name: public-app
description: "Use before changing the `public/` app (leszy.run): landing, kalendarz, event pages, the public results snapshot (`/api/results`), accounts and the `/edge` auth proxy, analytics privacy (`trackedPath`), Permissions-Policy, static HTML/SEO generation, calendar data in Supabase Storage, OG images, `/listy/*` slug rules, and the UI theme (OVERDRIVE admin palette, „Nocny bór” public dark mode, fonts). Also: results page, Vercel function, OG image, sitemap."
---

# Public app

The leszy.run public app: pages, data paths, SEO and theme.

## Public app pages and data

The main page types of the `public/` app (routes in `public/src/App.jsx`):

1. Landing page (`/`): the leszy.run site for organizers and runners.
2. Kalendarz (`/kalendarz`): the calendar of running and Nordic walking events in Poland.
3. Event pages (`/events/:slug/*`): live results, online registration, check-in and volunteer views.
4. Category and region pages (`/listy/*`): static landing pages for an event type and voivodeship combination (trail, maratony, śląskie, and so on).
5. Accounts and clubs (`/login`, `/profil/*`, `/klub/:slug/*`) and the legal pages (`/regulamin`, `/polityka-prywatnosci`, …).

The kalendarz and the landing page's calendar teaser read `/kalendarz/events.json`
(`public/src/lib/calendarData.js`), which `scripts/generate-event-pages.js` writes at build time
from the kalendarz manifest: upcoming races only, with the fields the list, grid and map need. The
publishable key cannot read `calendar_events` (migration
`20261117100000_calendar_events_service_role_only.sql`), so no page queries it.
The landing page reads the `events` table from Supabase for the upcoming leszy.run events. No
backend API is involved in either.

### Public results snapshot

The results page (`/events/:slug/results`), "Blisko Mety" and the bib search read one JSON document per event from `GET /api/results?event=<event id>`, a Vercel Function in `public/api/results.js`. It reads Supabase with the anon key, so RLS still decides what is public, and `buildResultsSnapshot()` in `public/src/lib/resultsSnapshot.js` does the reading. `categoryView()` in the same file cuts out what one category section shows.

- The snapshot carries only what the page shows. `buildResultsSnapshot()` leaves out untimed categories and their participants (they have no times or places to show; a timed kids' category shows like any other, because the regulamin a parent signs covers publishing the child's name and result), private checkpoints other than the near-finish one (the manual "Meta" holds volunteer entries that only operators review), and observations from before the event's first gun. The anon key can read all of these, but the snapshot is pushed into every viewer's browser and the CDN, so filtering it in the page is not enough.
- While a run is active, `Vercel-CDN-Cache-Control` is `max-age=3` and pages poll every 3 s. Otherwise it is `max-age=60` and pages poll every 60 s. Either way Supabase sees about one build per event per interval per CDN region, whatever the number of viewers. Polling pauses while the tab is hidden.
- `stale-while-revalidate=600, stale-if-error=600` and an 8 s timeout on the Supabase fetch keep a stale copy on screen while Supabase is slow. Vercel collapses background revalidation into one function run, but not requests that find no cached copy, so a short stale window would let every poll start its own build against a struggling database. An error answers `no-store` and is never cached.
- The response carries a `version` hash of the data, and `public/src/lib/snapshotStore.js` re-renders only when it changes. During a race a result reaches the page about 3 to 9 s after it reaches Supabase: a lone viewer's poll after `max-age` gets the stale copy and starts the refresh, so the next poll brings the new data. The host pushes a result 3 s plus the push's own duration after the detector confirms it. Each request of the push gives up after 20 s (`REQUEST_TIMEOUT_MS`), so a stuck hotspot request cannot hold the next push back. "During a race" means any run of a timed category of the event is `active` (`isLive`), a relay or a test run included. The switch from 60 s to 3 s takes up to about 2 minutes after the gun, since the page and the CDN are still on the 60 s interval.
- A team category adds `teams` (null for an event without one, so its snapshot is unchanged): each
  team category's mode, lap count and lap length, who is in which team, the laps of a free-order
  relay (`relay_free`) that are neither removed nor candidates, and the names from
  `results_team_names()`. Each of those reads is optional, so a failing one, or a database without
  the team migration, shows the runners as individuals instead of failing the page.
- „Pobierz PDF” and „Pobierz CSV” on the results page (`ResultsExportButtons.jsx`) build the file in the browser from the same snapshot (`resultsSections()` in `public/src/lib/resultsExport.js`, the PDF in `resultsPdf.js`) with the page's own ranking code. There is no endpoint and no extra Supabase read, and the file holds nothing the page does not show. It has no checkpoint splits. The buttons appear only once the event is over (`eventCompleted()`: every listed category's latest run is finished, or, once the event's day has passed, any category has a run), so no mid-race file circulates as final.
- The endpoint answers 400 to anything but one lowercase `event` id, because the CDN keys its cache on the whole query string.
- The function runs in `dub1` (`regions` in `public/vercel.json`), next to the Supabase project in `eu-west-1`.
- `vite dev` serves the same handler through the `vercelApi` plugin in `public/vite.config.js`.

### Accounts/community

The accounts and community features (login, profile, favorites, notifications, clubs, report/feedback, add-event) are public for everyone. They were dark-launched behind a `?beta=1` flag (`useBeta`) until 2026-10-25. That flag is gone, and links sent out earlier with `&beta=1` still work because the parameter is ignored.

Event reports and new events need no login (`submit-contribution`, rules in `_shared/contributionAccess.js`). A logged-in sender is unchanged: their `user_id` / `submitted_by`, 20 a day, badges. An anonymous `event_report` or `event_submission` is stored with a null id and spends `clientIp()` counters (5 an hour, 10 a day; an IPv6 address counts by its /64) plus a shared anonymous cap per type (250 a day each). It gets `{ data: null }` back, and a pending anonymous duplicate (same event, field, value, source and note; or same name and date) gets the same answer and is not stored. A report on an unknown event is 404. `general_feedback` still answers 401 without a session. A report's `field` must be one the form offers (`REPORT_FIELDS`, kept equal in `contributionValidation.js` and `backend/src/lib/reportUpdate.js`, which the admin's accept goes through), and a suggested link must be http(s), at submit and again at accept.

The profile „Wyniki” tab (`/profil/wyniki`, `public/src/pages/profil/Wyniki.jsx`) shows the session's own results. `my-results` (session) returns the events and entries, all from confirmed registrations: the person's own registrations (`profile_id`), their children's (`guardian_profile_id`), adult entries whose registration e-mail is the session's exact address even with no `profile_id` (an office-signed or transferred adult; the `actsOnEntry` rule, and a child's entry has no e-mail, so it never matches by address), and imported participants matched by exact, case-insensitive e-mail with `registration_id IS NULL`. It never returns an entry registered for another adult (`registered_by_profile_id` is not a link). The page fetches `/api/results?event=<id>` once per event and derives places in the browser with the shared `@leszyrun/ui` code (`resultLine` in `public/src/lib/myResults.js`), so they equal the public results page. An event whose snapshot fails, or that gives no line, is hidden.

`/kalendarz?club` opens the calendar with „Obserwowane w moim klubie” on (the page writes it back as `?club=`; both work). The link carries no club: it filters by the viewer's own. A visitor or somebody without a club sees every race and a line saying what to do (`clubFilterStatus()` in `public/src/lib/clubFilter.js`). Before it says „no club”, the page re-reads the session once, because the cached user is up to 24 h old and a manager may have accepted them since. `clubCounts` leaves out the viewer's own stars, so a founder alone in a club sees an empty list with an invitation to invite people.

Club invite links come from `inviteUrl()` in `public/src/lib/inviteLink.js`. A logged-out visitor on an invite sees the club's name from `preview-invite`, the one club function that needs no session, which returns only the name and the invite's state. A session with no username goes through onboarding before any `?from=`, because onboarding is where the regulamin is accepted (`postAuthPath()` in the same file). The one exception is the registration form: after `register-free` succeeds, `afterRegistrationPath()` passes `skipOnboarding` and sends the runner straight to the confirmation page.

Edge functions are called through the same-origin `/edge`, never through `VITE_SUPABASE_URL`. The session is an httpOnly cookie the edge functions set. A cookie set by `*.supabase.co` while the page is on `leszy.run` is a third-party cookie that browsers block (Safari always, Chrome and Firefox more and more), so login appears to succeed but the session never persists. So `public/vercel.json` (and the Vite dev-server proxy in `public/vite.config.js`) routes `/edge/*` to `<project>.supabase.co/functions/v1/*`, which makes the cookie first-party. Any client call to an edge function that depends on the session cookie must use the `FUNCTIONS_BASE` (`/edge`) constant from `public/src/lib/auth.js` and never build the URL from `VITE_SUPABASE_URL`. The `supabase-js` database client in `public/src/lib/supabase.js` is exempt: it sends bearer tokens, not cookies, so it calls `*.supabase.co` directly.

Analytics never sees a runner. `RouteTracker` (`public/src/components/RouteTracker.jsx`) sends `pathname + search` to GA as `page_path` and `page_location`, minus `PRIVATE_PARAMS` in `public/src/lib/trackedPath.js` (`nr`, the bib; `p`/`t`, the check-in link's participant and token; `pin`, the volunteer link's checkpoint PIN; `email`/`code`, the login link; `popraw`, the registration id in the confirmation e-mail's „Popraw adres e-mail” link; `zapis`, the registration id on `/zgoda?zapis=`). The cleaned `page_location` is also set globally with `gtag('set')`, before `config` (`initGa`, called from `CookieBanner`) and on every route change (`sendPageView`), so GA4's automatic events (scroll, outbound click) never carry the raw address either. Without that, gtag sends `document.location.href` as `page_location`, so cleaning `page_path` alone still leaked the check-in token. A new query parameter that identifies a person or carries a secret must go into that list. A page that rewrites its address while someone types must do it once per pause, not per keystroke, or every keystroke becomes a page view.

Browser APIs are gated by `Permissions-Policy` in `public/vercel.json`. A feature that uses the camera, the microphone, geolocation or another gated API needs `<feature>=(self)` there, or Chrome blocks it on www.leszy.run and shows no reason. It happened twice: `geolocation=()` broke "Blisko mnie" for two weeks, and `camera=()` kept the bib-office QR scanner from opening the camera until 2026-10-15. The Vite dev and preview servers copy these headers from `vercel.json`, so the breakage shows up locally too.

A tab opened before a deploy reloads itself on its first in-app navigation to a page it has not loaded yet. It still runs the old entry bundle, which asks for page chunks by hashes the new deployment no longer has. Before `public/src/lib/staleChunkReload.js`, that left a white page with "Failed to fetch dynamically imported module" until a manual refresh. The SPA rewrite in `vercel.json` skips `/assets/`, so a missing chunk is a 404, not `index.html` served as a script.

### Logo

- `public/public/logo-bez-napisu.svg`: the Leszy character without text. Two green leaves (top left, top right), black body and roots.
- `public/public/logo.svg`: the full logo with text, used as the watermark in `app.css`.
- `public/public/logo-z-napisem.svg`: the logo the OG images are drawn with (`api/event-og.js` and `api/result-og.js` bundle it through `includeFiles` in `vercel.json`; `scripts/generate-landing-og.js` reads it).

### Static HTML generation (SEO)

The `public/` build is not a pure SPA. After `vite build`, several scripts write pre-rendered `index.html` files into `dist/`:

- `scripts/generate-event-pages.js` writes one page per edition of a race series (it reads `public/public/kalendarz/.manifest.json`; grouping in `public/scripts/lib/eventSeries.js`), `kalendarz/events.json` for the calendar page, and `dist/sitemap.xml`. `/kalendarz/<series>` is the series' current edition (the next one, or the last when none is announced): its address never changes and it is always indexed. Every other edition is `/kalendarz/<series>/<yyyy-mm-dd>` (the edition's first day), indexed until it is over. A page lists every race of its edition (races within 3 days: the kids' race beside the adults', a two-day festival), each with its own Zapisy and Regulamin, and links all editions. A series is the rows with the same name and town once the year, edition number, dates and a month name that ends the name ("… - maj", a monthly race) are stripped; a kids' race whose name contains another series' name, in the same town on the same weekend, joins it.
  `publish-event-pages.js` stores the slug in each manifest entry (`series`, kept by event id; a shared or generic name gets the town, `bieg-niepodleglosci-gdansk`), so a new race never renames a published page, and a race that moves series keeps the old slug in `former_series`. The series registry `calendar-manifests/kalendarz-series.json` (name|town → slug, written by the same `--apply`, never pruned) brings a series that left the calendar for a while back at its old address and keeps other series off it; a corrected name or town keeps the slug the race already carried.
  Stage marks (`etap 3`, `I runda` after the first word) are not part of a series name, so a cycle's stages are its editions. Two by-hand options of `publish-event-pages.js` (dry run first): `--reslug=<slug>,…` gives up published slugs on purpose after a naming rule changes (tombstoned in the registry, never reused, the old address redirects); `--merge=<from>:<to>` joins a race renamed between years to its old series for good (registry alias `~merge|<key>` → target slug, plus `~mergekey|`; it follows the target through renames, reslug and chained merges). `--rename=<from>:<to>` sets an address by hand (after the merges in the same run; the old one is tombstoned and redirects), for when no published name gives a clean one (`lisia-dycha` for „Lisia Dycha #67 - I Grand Prix…”). There is no fuzzy matching on purpose: „part before the dash” would merge 22 groups, many of them different races of one cycle. An edition with several races shows them as tabs (`src/lib/raceTabs.js`); hidden panels stay in the HTML for crawlers.
  A link to one race goes through `linkBySlug` (`seriesPages()`): the page path plus `#<slug>` when the page has more than one race, so the list, map, nearby, related links and /listy open that race's tab. `pathBySlug` (no hash) stays for canonical, sitemap, JSON-LD and redirects. The calendar list's duplicate filter (`src/lib/calendarDedup.js`) never folds a kids-named race into an adults' one: it used to hide kids' races that share a day, town and name prefix.
  Sitemap `<lastmod>` comes from `changed_at`, stamped per manifest entry by `publish-event-pages.js` (`stampChangedAt`, UTC day; kept by event id while nothing a page shows changes) through `pageLastmod()`; never from the race date. A past edition is noindex unless a race of it was timed by LESZY.RUN (`resultsPathOf()` against the events manifest): then it gets a „Wyniki” link and stays indexed. Old and former race addresses (`seriesRedirects`) get no stub page: `generated/kalendarz-redirects.json` lists them and `api/kalendarz-redirect.js` answers each with a real 308 (a `/kalendarz/:path*` rewrite before the SPA rewrites; a static page always wins over it). An unknown `/kalendarz/<path>` gets a real 404 (see "No soft 404s" below). Not Vercel bulk redirects: those cost extra past 1,000 rows. Not meta-refresh stubs: Google calls a client-side redirect a last resort, and the stubs' `noindex` muddled the signal. Keep the redirects for good (Google: at least a year, "as long as possible"). Vercel rewrite gotchas found on the preview: `:path+` in the destination was not filled in (use `:path*` in both source and destination), and `:path*` does not match an address ending in `/`, hence the second `/kalendarz/:path*/` rule.
  Redirects (`seriesRedirects()`, a 308 from `api/kalendarz-redirect.js`; the SPA follows it through `res.redirected` in `loadKalendarzPage`) sit at every race's old address `/kalendarz/<name>-<date>` (the manifest key, still the OG image key), its `former_slugs`, its `former_series`, and `/kalendarz/<series>/<date>` for every date a race has or had, so an indexed address never turns into a soft 404. `events.json` carries each race's `path`; client links go through `eventPath()` (`src/lib/slugify.js`), which falls back to the old address. Structured data and date wording are in `src/lib/racePageSeo.js`, shared with `EventPage.jsx`.
- No soft 404s (since 2026-12-21). An address that is no page answers HTTP 404 with the SPA shell marked `noindex, follow`, without the homepage's canonical and og:url (`notFoundShell()` / `sendNotFound()` in `src/lib/notFoundPage.js`, plus `X-Robots-Tag: noindex`). Before, every made-up address got the shell at 200 with `index, follow` and the homepage as canonical, which Google counts as a soft 404. People see no change: the browser boots the same app from the 404 and renders the page or the app's own "not found". Three places decide: `api/kalendarz-redirect.js` (an unknown `/kalendarz/<path>`; `SPA_PATHS` holds the SPA's own `/kalendarz/dodaj`; with no redirect list it falls back to the 200 shell), `api/event-page.js` (a slug that names no public or unlisted event; a failed Supabase read still sends the 200 shell), and `api/not-found.js`, the last rewrite. The SPA's routes are listed as rewrites to `/index.html` in `vercel.json`, both with and without a trailing slash: **a new top-level route in `src/App.jsx` must be added there**, or it answers 404 (the app still renders it, but Google drops it). `tests/unit/notFoundPage.test.js` fails when an App.jsx route reaches the 404. `/listy/*` are all static files, so an unknown one is a 404; Still the 200 shell, on purpose (whether the thing exists is a Supabase question the edge does not ask): `/events/<slug>/<sub-page>`, `/events/<slug>/` with a trailing slash, `/u/<username>`, `/klub/<slug>/…`, `/profil/<anything>`. `api/event-page.js` sends a slug that fails `isEventSlug` to the 404: every `events` slug passed it on 2026-12-21, but the timing backend's slug maker does not collapse dashes, so a name like „Bieg - X” (`bieg---x`) would get a 404 for crawlers (people still see the event).
- `scripts/generate-landing-pages.js` writes one file per `/listy/*` page (it reads `public/public/listy/.manifest.json`) and adds the indexable ones to the sitemap.
- `scripts/generate-leszyrun-event-pages.js` writes one file per past, public leszy.run event at `/events/:slug` (it reads `public/public/events/.manifest.json`), with baked-in stats and a "Zobacz wyniki" link to the results. For an event with results it also writes a static results page at `/events/:slug/results`, and it adds both pages to the sitemap. `backend/scripts/publish-leszyrun-events.js --apply` produces the manifest (on the host: `cd backend && node --env-file=../.env scripts/publish-leszyrun-events.js --apply`). Run it again after a new event finishes, then commit `public/data-version.json`.
- `scripts/generate-legal-pages.js` writes the legal pages (`/polityka-prywatnosci`, `/privacy-policy`, `/regulamin`, …) from `dist/index.html` with their own title, description and canonical.
- Every other `/events/:slug` is served by `public/api/event-page.js` (a rewrite in `vercel.json`; a pre-rendered past page wins because Vercel serves files before rewrites). It returns the built `dist/index.html` (copied in by `includeFiles`) with the event's title, description, robots and Open Graph tags filled in by `injectShareMeta()` (`public/src/lib/eventShareMeta.js`), because a link preview runs no JavaScript. Before it, every upcoming event was shared with the homepage's preview. `og:image` there and on the past pages is `public/api/event-og.js`, which draws `renderLeszyrunEventOg()` (name, date, place, the charity, the start of the description, and entry kinds such as BIEG / NORDIC WALKING / DZIECI / DRUŻYNY) from `registration_public()` or the `events` row, and redirects to `/og-image.png` for a slug it does not know. A Vercel Function has no system fonts: sharp drew every letter as an empty box until `public/og-fonts/*.ttf` was bundled (`includeFiles`) and `FONTCONFIG_FILE` pointed at it before the renderer is imported (`public/src/lib/ogFonts.js`). A new function that draws text needs the same, and only a preview deployment shows the problem (macOS falls back to its own fonts silently). Nothing needs to run again when an event is created. `/events/<slug>?z=1` is the link a runner shares from the registration page („Pochwal się” in `DoneActions.jsx`): its preview says „Jestem na liście startowej” with the image `&v=z`, and `og:url` keeps `?z=1` because Facebook reads og:url's tags. `&v=story` is the same card at 1080x1920 for Instagram. Neither carries anything about the person. `/events/<slug>/voucher` (the gift voucher page) is rewritten to `event-page.js` with `&voucher=1`: its title and description are `voucherShareTitle`/`voucherShareDescription` (the page's own `useSeo()` uses the same), og:url and canonical the voucher page, and the image `&v=voucher&o=<occasion>` (the season in the address, so a crawler's cached Christmas image is not reused in January), drawn by `renderGiftVoucherOg()` (`public/scripts/generate-voucher-og.js`) in the occasion of the season. Its scene is drawn by `public/scripts/voucherScene.js` (the voucher's background, `logo-z-napisem.svg` with „LESZY.RUN” as the watermark, the occasion's overlay `scripts/voucher-art/*.svgfrag`, all bundled by `includeFiles`), centred in the space it is given; the texts are centred and shrink to fit a long name or address (`tests/unit/voucherOg.test.js` measures both) (`voucherOgOccasion`: 1–26 December Christmas, 1–14 February Valentine's, else the plain gift); `format: 'square'` is the 1080x1080 post for social media. To see the real fonts on macOS run a renderer with `PANGOCAIRO_BACKEND=fc` (else CoreText ignores `FONTCONFIG_FILE` and draws Arial).
- `/events/<slug>/results?nr=<bib>` is served by `public/api/result-page.js` (a `vercel.json` rewrite with a `has` query on `nr`, 1 to 6 digits). It returns the shell with the runner's result in the og tags (`resultShareLine` + `injectResultMeta`, `public/src/lib/resultShare.js`). The image is `public/api/result-og.js`; `&v=story` is 1080x1920, and it is what the Instagram button of the result card's „Pochwal się” block (`ResultShareActions.jsx`) shares, while Facebook and WhatsApp share the `results?nr=` link. Production reads the CDN-cached `/api/results` (via `SITE`); a preview deployment builds the snapshot directly, because Vercel authentication blocks a self-fetch. Nothing goes beyond what the results page shows: a DNS has no time or place, an anonymised runner stays unnamed, and a relay member gets the team's result as the card shows it. With no line (runner on course, unknown or shared bib) the page gets the event's own preview.
- `scripts/generate-club-pages.js` has been parked since 2026-09-29: the public club page is not shipped. `public/public/klub/.manifest.json` is deliberately `[]`, so this generator writes nothing and `/klub/:slug` belongs to the SPA's member-only club area. The "Publiczna strona klubu" switch in `public/src/pages/klub/Ustawienia.jsx` is rendered disabled with a „Wkrótce” note. Every control that only decides what that page shows (the membership visibility choice, and the nickname and hide-me toggles in profile Ustawienia) is hidden behind `PUBLIC_CLUB_PAGE_SHIPPED` in `public/src/lib/clubPage.js`, and new memberships are stored with `hidden_public = true` (clubmates only) until people can choose. Do not run `publish-club-pages.js --apply` until the page is brought back: it would publish the pages again.
  When it is revived, it writes one file per public club at `/klub/:slug` (from `public/public/klub/.manifest.json`, a committed JSON array) with the member count, the visible-member roster and a SportsTeam JSON-LD. `backend/scripts/publish-club-pages.js --apply` produces the manifest (on the host: `cd backend && node --env-file=../.env scripts/publish-club-pages.js --apply`). Its query is `clubs` where `is_public = true AND owner_id IS NOT NULL`, with the same `hidden_public` / `club_public_name` masking as the retired `render-club` function. Run it again whenever a club's public visibility, roster or profile fields change, then commit the refreshed manifest. The same run writes a redirect stub at every former slug in `club_slug_history`, so links to a club renamed before renames were locked keep working.
  This replaced the `render-club` Supabase edge function, which rendered the page on the server: the Supabase edge runtime forced `text/plain` on its HTML responses, which broke crawlers and JSON-LD. The SPA owns `/klub/:slug/dolacz` (invite accept) and the club area under `/klub/:slug/` (`panel`, `czlonkowie`, `wydarzenia`, `zaproszenia`, `ustawienia`; the index redirects to `panel`, and every page needs a session). The bare `/klub/:slug` goes to the static page once one exists.

The calendar data is not in git; it is in Supabase Storage (`public/scripts/lib/publicData.js`). The repository is public, and the committed manifests handed the whole race calendar to anyone who cloned it. The kalendarz, listy and events manifests live in the private bucket `calendar-manifests` (`kalendarz.json`, `listy.json`, `events.json`; service role only, no client policy), and the kalendarz OG images in the public bucket `calendar-og` (`kalendarz/<slug>/og.png`; no client policy, so nobody can list or write it). Both buckets come from migration `20261117110000_calendar_data_buckets.sql`.

- Publishing stays a human-reviewed host step. `publish-event-pages.js`, `publish-landing-pages.js` and `publish-leszyrun-events.js` are dry runs by default, and `--apply` uploads. They need `SUPABASE_SERVICE_ROLE_KEY`; `publish-event-pages.js` needs it even for a dry run, to read the published manifest. `publish-event-pages.js` diffs against the manifest it reads back from Storage, so slugs stay stable and only new or changed events (`shareImageView`) and images missing from the bucket are drawn and uploaded; removed events lose their image. It refuses to publish an empty calendar.
- Every `--apply` stamps `public/data-version.json` (a timestamp and a count per manifest, nothing else). Commit that file: the commit deploys the site, as committing the manifests used to. `publish-landing-pages.js` is also a step of the scheduler's daily pipeline, which is off by default (`PIPELINE_CRON=off` in `docker-compose.yml`). When it runs there, it uploads `listy.json` but stamps nothing (the backend image has no `public/` app), so the upload reaches the site on the next deploy.
- `npm run build` in `public/` starts with `scripts/fetch-manifests.js`, which downloads the three manifests to the paths above (gitignored) with `SUPABASE_URL` or `VITE_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from the Vercel project's environment (Production and Preview), or from the repo-root `.env` locally. A missing key, a missing manifest, an empty kalendarz or listy manifest, or a failed download fails the build (the events manifest may be empty), so an empty calendar is never deployed. The build ends with `fetch-manifests.js --strip-dist`, which deletes the kalendarz and events manifests from `dist/`: nothing in the browser reads them, and `/kalendarz/.manifest.json` used to serve the whole dataset. The listy manifest stays served, because `BieguHub.jsx` and `LandingPage.jsx` fetch `/listy/.manifest.json` on client-side navigation. `npm run dev` runs `fetch-manifests.js --dev` (it skips manifests already on disk and warns instead of failing); `npm run fetch-manifests` refreshes them.
- OG image URLs did not change: a rewrite in `public/vercel.json` serves `/kalendarz/:slug/og.png` from the `calendar-og` bucket. The `/listy/*` OG images are still drawn at build time into `dist/`.
- The one-off bootstrap (the first upload after the move) is `cd backend && node --env-file=../.env scripts/bootstrap-public-data.js [--apply]`. It reads the manifests and images from the last commit that had them (`git archive`; `--ref` overrides the commit) and uploads them.

The club manifest (`publish-club-pages.js --apply`, parked) is still committed. Vercel serves the pre-generated files directly; the SPA rewrite in `vercel.json` only catches paths with no matching static file. `vercel.json` also redirects the `leszy-public.vercel.app` host to `https://www.leszy.run` (308).

The SEO crawlability rule: any new page type that needs Google indexing requires two things.

1. A pre-generated static `index.html` with title, canonical, meta description and JSON-LD.
2. Static `<a href="...">` links to it from pages Google already indexes. A sitemap alone is not enough for a low-authority site: Google deprioritises sitemap-only URLs with no inbound links from crawled pages.

## UI Design Theme: OVERDRIVE

Dark, tactical theme for race timing: acid yellow on near-black.

The public app (`public/`) no longer uses this palette in dark mode. Its dark
mode is „Nocny bór”, the light mode's forest at night: green-black surfaces
(`#0D110C` / `#121810` / `#182015` / `#1F291B`), moss accent `#A8C23A`,
parchment text (`#AEB59E` body, `#E4E6D6` bright). The Leszy logo stays black
in dark mode with a moss rim light (`drop-shadow`, `.hero-logo-dark` and
`.bg-logo-dark` in `public/src/app.css`). Do not invert it: its shading is drawn
in black, so a white Leszy reads as a photo negative. `apex-text`,
`apex-text-bright`, `apex-muted` and `apex-dim` are each at least 4.5:1 on
`apex-bg` in both public modes. The accent `apex-yellow`, also used for text, is
4.09:1 in light mode (`#6B8000` on `#F5F5F8`). `dim` is used for small text in
more than 30 places, so it is not decorative. The palette below
describes the admin apps, `frontend/` and `leszy-admin/`.

### Palette

The tokens are in the `@theme` block of `frontend/src/index.css`; `leszy-admin/src/index.css` has the same block.

- Background: `#0A0A10` (near-black)
- Surface: `#10101A` / `#161622` / `#1C1C2A`
- Borders: `#1C1C2A` / `#262638` / `#343450`
- Primary accent: `#BBDD00` (acid yellow), bright: `#D4FF00`, dim: `#778800`
- Text: `#9896B4` (body), `#C4C2D8` (bright/headings), `#545268` (muted), `#2C2A38` (dim)
- Red: `#E53030`, Cyan: `#00BFEF`

### Typography

- Headers: Barlow Condensed ExtraBold (`font-display`)
- Body: Rajdhani 500 (`font-sans`)
- Numbers and data: IBM Plex Mono (`font-mono`)

### Component rules

- Buttons (`frontend/src/components/ui/button.jsx`): sharp corners, no pill shapes. Border and text in the variant's colour, filled on hover.
- Badges: rectangular, thin border, uppercase mono text. Status colours come from `statusColor()` in `frontend/src/lib/utils.js`.
- Cards: flat, thin border (`border-apex-border`) on `bg-apex-surface`, no shadow.
- Inputs: sharp corners, `border-apex-border-mid`, a yellow focus ring.
- Status colours (`statusColor()`): finished = yellow, checked in or started = cyan, dnf/dns = amber, dsq = red; an active run is a solid yellow badge.

### Tailwind v4

Custom tokens are defined with the `@theme` directive in `frontend/src/index.css` (admin) and `public/src/app.css` (public). All use the `apex-*` prefix (for example `bg-apex-surface`, `text-apex-yellow`).

### WCAG AA contrast

Measured on the admin tokens: text-bright on bg = 11.3:1, yellow on bg = 12.7:1, body text on bg = 6.9:1. Muted (`#545268`, 2.6:1) and dim (`#2C2A38`, 1.4:1) fall below 4.5:1 on the admin background.

### Fonts (self-hosted in `public/`)

Fonts are self-hosted, not loaded from Google Fonts: a cross-origin font stylesheet
was the biggest render-blocking cost on mobile PageSpeed. The woff2 files (latin and
latin-ext subsets) are in `public/public/fonts/` with `@font-face` rules in
`public/public/fonts.css`. Every page (`public/index.html` and the static page
generators) loads them with:

```html
<link rel="stylesheet" href="/fonts.css">
```

The admin apps self-host their own set the same way (`frontend/public/fonts/` + `frontend/public/fonts.css`, and the same in `leszy-admin/public/`). The admin used to load Google Fonts, and on 2026-10-28 fonts.googleapis.com accepted connections and never answered, so that render-blocking stylesheet left the admin panel blank.

## /listy/* slug rules

URL slugs for `/listy/*` pages must use ASCII-only characters. Polish diacritics are forbidden in slugs. Examples:

- `przelajowe`, not `przełajowe`
- `polmaratony`, not `półmaratony`
- `lodzkie`, not `łódzkie`
- `dla-dzieci` stays `dla-dzieci`

HTML display text (H1, labels, link text, meta title and description, intro, JSON-LD) must use correct Polish characters with diacritics. Examples:

- H1: `Biegi przełajowe`, not `Biegi przelajowe`
- H1: `Półmaratony w Polsce`, not `Polmaratony w Polsce`
- Region display: `Łódź`, `Śląskie`. Never strip diacritics for display.

The mapping files (`biegi-mappings.js` in both `backend/scripts/lib/` and `public/src/lib/`) encode this: keys are ASCII slugs, values are Polish display text. The two files are duplicates, so keep them in sync.
