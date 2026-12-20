---
name: public-app
description: "Use before changing the `public/` app (leszy.run): landing, kalendarz, event pages, the public results snapshot (`/api/results`), accounts and the `/edge` auth proxy, analytics privacy (`trackedPath`), Permissions-Policy, static HTML/SEO generation, calendar data in Supabase Storage, OG images, `/listy/*` slug rules, and the UI theme (OVERDRIVE admin palette, „Nocny bór” public dark mode, fonts). Also: results page, Vercel function, OG image, sitemap."
---

# Public app

The leszy.run public app: pages, data paths, SEO and theme.

## Public app — Landing page & Kalendarz

The `public/` app serves four purposes:
1. **Landing page** (`/`) — leszy.run marketing site for organizers and runners
2. **Kalendarz** (`/kalendarz`) — aggregated calendar of all running/NW events in Poland
3. **Event pages** (`/events/:slug/*`) — live results, check-in, volunteer views
4. **Category/region pages** (`/listy/*`) — static landing pages for event type + voivodeship combinations (trail, maratony, śląskie, etc.)

The landing page and kalendarz read directly from Supabase (`calendar_events` table for kalendarz, `events` table for upcoming leszy.run events). No backend API needed for these pages.

### Public results snapshot

The results page (`/events/:slug/results`), "Blisko Mety" and the bib search read one JSON document per event from `GET /api/results?event=<event id>`, a Vercel Function in `public/api/results.js`. It reads Supabase with the anon key, so RLS still decides what is public, and `buildResultsSnapshot()` in `public/src/lib/resultsSnapshot.js` does the reading. `categoryView()` in the same file cuts out what one category section shows.

- The snapshot carries only what the page shows. `buildResultsSnapshot()` leaves out untimed categories and their participants (no times or places to show; a timed kids' category shows like any other, because the regulamin a parent signs covers publishing the child's name and result), private checkpoints other than the near-finish one (the manual "Meta" holds volunteer entries only operators review), and observations from before the event's first gun. The anon key can read all of these, but the snapshot is pushed into every viewer's browser and the CDN, so filtering it in the page is not enough.
- While a run is active, `Vercel-CDN-Cache-Control` is `max-age=3`, and pages poll every 3 s. Otherwise it is `max-age=60`, and pages poll every 60 s. Either way Supabase sees about one build per event per interval per CDN region, whatever the number of viewers. Polling pauses while the tab is hidden.
- `stale-while-revalidate=600, stale-if-error=600` and an 8 s timeout on the Supabase fetch keep a stale copy on screen while Supabase is slow. Vercel collapses background revalidation into one function run, but not requests that find no cached copy, so a short stale window would let every poll start its own build against a struggling database. An error answers `no-store` and is never cached.
- The response carries a `version` hash of the data. `public/src/lib/snapshotStore.js` re-renders only when it changes. During a race a result reaches the page about 3 to 9 s after it reaches Supabase (a lone viewer's poll after `max-age` gets the stale copy and starts the refresh, so the next poll brings the new data), and the host pushes it 3 s plus the push's own duration after the detector confirms it; each request of the push gives up after 20 s (`REQUEST_TIMEOUT_MS`), so a stuck hotspot request cannot hold the next push back. "During a race" means any `race_runs` row of the event is `active` (`isLive`), any category, a relay or a test run included; the switch from 60 s to 3 s takes up to about 2 minutes after the gun, since the page and the CDN are still on the 60 s interval.
- A relay category adds `teams` (null for every other event, so their snapshot is unchanged): each
  team category's mode, who is in which team, the live (not removed) laps, and the names from
  `results_team_names()`. Each of those reads is optional, so a failing one, or a database without
  the team migration, shows the runners as individuals instead of failing the page.
- „Pobierz PDF” / „Pobierz CSV” on the results page (`ResultsExportButtons.jsx`) build the file in the browser from the same snapshot (`resultsSections()` in `public/src/lib/resultsExport.js`, PDF in `resultsPdf.js`), with the page's own ranking code: no endpoint, no extra Supabase read, and nothing the page does not show. No checkpoint splits. The buttons appear only once the event is over (`eventCompleted()`: every listed category's latest run finished, or any run once the event's day has passed), so no mid-race file circulates as final.
- The endpoint answers 400 to anything but one lowercase `event` id, because the CDN keys its cache on the whole query string.
- The function runs in `dub1` (`regions` in `public/vercel.json`), next to the Supabase project in `eu-west-1`.
- `vite dev` serves the same handler through the `vercelApi` plugin in `public/vite.config.js`.

### Accounts/community

The accounts/community product (login, profile, favorites/stars, notifications, clubs, report/feedback, add-event) is public for everyone. It was dark-launched behind a `?beta=1` flag (`useBeta`) until 2026-10-25; that flag is gone, and links sent out earlier with `&beta=1` still work because the parameter is ignored.

**Event reports and new events need no login** (`submit-contribution`, rules in `_shared/contributionAccess.js`). A logged-in sender is unchanged: their `user_id` / `submitted_by`, 20 a day, badges. An anonymous `event_report` or `event_submission` is stored with a null id, spends `clientIp()` counters (5 an hour, 10 a day; IPv6 by its /64) plus a shared anonymous cap per type (250 a day each), gets `{ data: null }` back, and a pending anonymous duplicate (same event, field, value, source and note; same name and date) is answered the same and not stored. A report on an unknown event is 404. `general_feedback` still answers 401 without a session. A report's `field` must be one the form offers (`REPORT_FIELDS`, kept equal in `contributionValidation.js` and `backend/src/lib/reportUpdate.js`, which the admin's accept goes through), and a suggested link must be http(s), at submit and again at accept.

**Profile „Wyniki” tab** (`/profil/wyniki`, `public/src/pages/profil/Wyniki.jsx`): the session's own results. `my-results` (session) returns the events and entries: the person's own registrations (`profile_id`), their children's (`guardian_profile_id`), adult entries whose registration e-mail is the session's exact address even with no `profile_id` (an office-signed added adult; the `actsOnEntry` rule, a child's entry has no e-mail so never matches by address) and imported participants matched by exact, case-insensitive e-mail with `registration_id IS NULL`; never an entry registered for another adult (`registered_by_profile_id` is not a link). The page fetches `/api/results?event=<id>` once per event and derives places in the browser with the shared `@leszyrun/ui` code (`resultLine` in `public/src/lib/myResults.js`), so they equal the public results page; an event whose snapshot fails, or that gives no line, is hidden.

Club invite links come from `inviteUrl()` in `public/src/lib/inviteLink.js`. A logged-out visitor on an invite sees the club's name from `preview-invite`, the one sessionless club function, which returns only the name and whether the invite is still valid. A session with no username always goes through onboarding before any `?from=`, because onboarding is where the regulamin is accepted (`postAuthPath()` in the same file).

**Auth transport — edge functions go through same-origin `/edge`, NEVER raw `VITE_SUPABASE_URL`.** The session is an httpOnly cookie the edge functions set. A cookie set by `*.supabase.co` while the page is on `leszy.run` is a THIRD-PARTY cookie that browsers block (Safari always, Chrome/Firefox increasingly) — login "succeeds" but the session never persists. So `public/vercel.json` (and the vite dev-server proxy in `public/vite.config.js`) rewrites `/edge/*` → `<project>.supabase.co/functions/v1/*`, making the cookie first-party. **Rule:** any client call to an edge function that depends on the session cookie MUST use the `FUNCTIONS_BASE` (`/edge`) constant from `public/src/lib/auth.js` — never build the URL from `VITE_SUPABASE_URL` directly. (The `supabase-js` DB client in `lib/supabase.js` is exempt: it uses bearer tokens, not cookies, so it hits `*.supabase.co` directly.)

**Analytics never sees a runner.** `RouteTracker` (`public/src/components/RouteTracker.jsx`) sends `pathname + search` to GA as `page_path` and `page_location`, minus `PRIVATE_PARAMS` in `public/src/lib/trackedPath.js` (`nr`, the bib; `p`/`t`, the check-in link's participant and token; `pin`, the volunteer link's checkpoint PIN; `email`/`code`, the login link). The cleaned `page_location` is also a global `gtag('set')`, made before `config` (`initGa`, from `CookieBanner`) and on every route change (`sendPageView`), so GA4's automatic events (scroll, outbound click) never carry the raw address either: gtag otherwise sends `document.location.href` as `page_location`, so cleaning `page_path` alone still leaked the check-in token. A new query parameter that identifies a person or carries a secret must go into that list, and a page that rewrites its address while someone types must do it once per pause, not per keystroke, or every keystroke becomes a page view.

**Browser APIs are gated by `Permissions-Policy` in `public/vercel.json`.** A feature that uses the camera, the microphone, geolocation or another gated API needs `<feature>=(self)` there, or Chrome blocks it on www.leszy.run and shows no reason. It happened twice: `geolocation=()` broke "Blisko mnie" for two weeks, and `camera=()` kept the bib-office QR scanner from opening the camera until 2026-10-15. The Vite dev and preview servers copy these headers from `vercel.json`, so the breakage shows up locally too.

**A tab opened before a deploy reloads itself on its first in-app navigation to a page it has not loaded yet.** It still runs the old entry bundle, which asks for page chunks by hashes the new deployment no longer has. Before `public/src/lib/staleChunkReload.js`, that left a white page with "Failed to fetch dynamically imported module" until a manual refresh. The SPA rewrite in `vercel.json` skips `/assets/`, so a missing chunk is a 404, not `index.html` served as a script.

### Logo
- `public/public/logo-bez-napisu.svg` — Leszy character without text. Two green leaves (top-left, top-right), black body/roots.
- `public/public/logo.svg` — full logo with text (used as watermark in `app.css`)

### Static HTML generation (SEO)

The `public/` build is **not a pure SPA**. After `vite build`, several scripts write pre-rendered `index.html` files into `dist/`:
- `scripts/generate-event-pages.js` — one file per `/kalendarz/:slug` (reads `public/public/kalendarz/.manifest.json`), plus a redirect stub at every former address of an event (`former_slugs`, kept by `publish-event-pages.js` by event id when a date move or rename changes the slug; `public/scripts/lib/formerSlugs.js`), so an indexed address never turns into a soft 404
- `scripts/generate-landing-pages.js` — one file per `/listy/*` page (reads `public/public/listy/.manifest.json`)
- `scripts/generate-leszyrun-event-pages.js` — one file per past, public leszy.run event at `/events/:slug` (reads `public/public/events/.manifest.json`), with baked stats + a "Zobacz wyniki" link to the internal results. The manifest is produced by `backend/scripts/publish-leszyrun-events.js --apply` (host: `cd backend && node --env-file=../.env scripts/publish-leszyrun-events.js --apply`). Re-run after a new event finishes, then commit `public/data-version.json`.
- **Every other `/events/:slug` is served by `public/api/event-page.js`** (a rewrite in `vercel.json`; a pre-rendered past page wins because Vercel serves files before rewrites). It returns the built `dist/index.html` (copied in by `includeFiles`) with the event's title, description, robots and Open Graph tags filled in by `injectShareMeta()` (`public/src/lib/eventShareMeta.js`), because a link preview runs no JavaScript: before it, every upcoming event shared as the homepage. `og:image` there and on the past pages is `public/api/event-og.js`, which draws `renderLeszyrunEventOg()` (name, date, place, the charity, the start of the description, and entry kinds such as BIEG / NORDIC WALKING / DZIECI / DRUŻYNY) from `registration_public()` or the `events` row, and redirects to `/og-image.png` for a slug it does not know. **A Vercel Function has no system fonts**: sharp drew every letter as an empty box until `public/og-fonts/*.ttf` was bundled (`includeFiles`) and `FONTCONFIG_FILE` pointed at it before the renderer is imported. A new function that draws text needs the same, and only a preview deployment shows it (macOS renders fine). Nothing needs re-running when an event is created. `/events/<slug>?z=1` is the link a runner shares from the registration page („Pochwal się” in `DoneActions.jsx`): its preview says „Jestem na liście startowej” with the image `&v=z`, and `og:url` keeps `?z=1` because Facebook reads og:url's tags. `&v=story` is the same card at 1080x1920 for Instagram. Neither carries anything about the person.
- **`/events/<slug>/results?nr=<bib>` is served by `public/api/result-page.js`** (a `vercel.json` rewrite with a `has` query on `nr`). It returns the shell with the runner's result in the og tags (`resultShareLine` + `injectResultMeta`, `public/src/lib/resultShare.js`); the image is `public/api/result-og.js` (`&v=story` is 1080x1920, and is what the Instagram button of the result card's „Pochwal się” block, `ResultShareActions.jsx`, shares; Facebook and WhatsApp share the `results?nr=` link). Production reads the CDN-cached `/api/results` (via `SITE`); a preview deployment builds the snapshot directly, because Vercel authentication blocks a self-fetch. Nothing goes beyond what the results page shows: a DNS has no time or place, an anonymised runner stays unnamed, a relay member gets the team's result as the card shows it. With no line (runner on course, unknown or shared bib) the page gets the event's own preview.
- `scripts/generate-club-pages.js` — **PARKED since 2026-09-29: the public club page is not shipped.** `public/public/klub/.manifest.json` is deliberately `[]`, so this generator writes nothing and `/klub/:slug` belongs entirely to the SPA's member-only club area; the "Publiczna strona klubu" switch in `public/src/pages/klub/Ustawienia.jsx` is rendered disabled with a *wkrótce* note. Every control that only decides what that page shows (the membership visibility choice, and the nickname and hide-me toggles in profile Ustawienia) is hidden behind `PUBLIC_CLUB_PAGE_SHIPPED` in `public/src/lib/clubPage.js`, and new memberships are stored with `hidden_public = true` (clubmates-only) until people can choose. Do NOT run `publish-club-pages.js --apply` until the page is brought back — it would republish the pages. How it works when revived: one file per public club at `/klub/:slug` (reads `public/public/klub/.manifest.json`, a committed JSON array), with member count + visible-member roster + a SportsTeam JSON-LD. The manifest is produced by `backend/scripts/publish-club-pages.js --apply` (host: `cd backend && node --env-file=../.env scripts/publish-club-pages.js --apply`) — query is `clubs` where `is_public = true AND owner_id IS NOT NULL`, applying the same `hidden_public`/`club_public_name` masking as the retired `render-club` function. Re-run whenever a club's public visibility, roster, profile fields, **or slug** change, then commit the refreshed manifest — a slug rename also needs a fresh redirect stub (see below). This REPLACES the old `render-club` Supabase edge function SSR approach (the Supabase edge runtime forced `text/plain` on HTML responses there, breaking crawlers/JSON-LD) — unlike `/events/:slug`, the SPA does not own the bare `/klub/:slug` route; only the sub-paths are SPA routes: `/klub/:slug/dolacz` (invite-accept) and the slug-scoped club area `/klub/:slug/{panel,czlonkowie,zaproszenia,ustawienia}` (member home, roster, invites, settings — index redirects to `panel`, all session-gated). Renaming a club's slug leaves a redirect stub at the old `/klub/:old-slug` (from `club_slug_history`, regenerated by the same `generate-club-pages.js` run) so old links and bookmarks keep resolving.

**The calendar data is not in git; it is in Supabase Storage** (`public/scripts/lib/publicData.js`). The repository is public, and the committed manifests handed anyone who cloned it the whole race calendar. The kalendarz, listy and events manifests live in the **private** bucket `calendar-manifests` (`kalendarz.json`, `listy.json`, `events.json`, service role only, no client policy), and the kalendarz OG images in the **public** bucket `calendar-og` (`kalendarz/<slug>/og.png`, no client policy, so nobody can list or write it). Both buckets come from migration `20261117110000_calendar_data_buckets.sql`.
- **Publishing** stays a human-reviewed host step: `publish-event-pages.js`, `publish-landing-pages.js` and `publish-leszyrun-events.js` are dry runs by default; `--apply` uploads (it needs `SUPABASE_SERVICE_ROLE_KEY`; `publish-event-pages.js` needs it even for a dry run, to read the published manifest). `publish-event-pages.js` diffs against the manifest it reads back from Storage, so slugs stay stable and only new or changed events (`shareImageView`) and images missing from the bucket are drawn and uploaded; removed events lose their image. It refuses to publish an empty calendar.
- **Deploy trigger:** every `--apply` stamps `public/data-version.json` (a timestamp and a count per manifest, nothing else). **Commit that file**; the commit deploys the site, as committing the manifests used to. `publish-landing-pages.js` also runs in the scheduler's backend container, which uploads `listy.json` daily but stamps nothing there (no `public/` in the image); it reaches the site on the next deploy.
- **Build:** `npm run build` in `public/` starts with `scripts/fetch-manifests.js`, which downloads the three manifests to the paths above (gitignored) with `SUPABASE_URL`/`VITE_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` from the Vercel project's environment (Production and Preview), or the repo-root `.env` locally. **A missing key, a missing or empty manifest or a failed download fails the build**, so an empty calendar is never deployed. The build ends with `fetch-manifests.js --strip-dist`, which deletes the kalendarz and events manifests from `dist/`: nothing in the browser reads them, and `/kalendarz/.manifest.json` used to serve the whole dataset. The listy manifest stays served, because `BieguHub.jsx` and `LandingPage.jsx` fetch `/listy/.manifest.json` on client-side navigation. `npm run dev` runs `fetch-manifests.js --dev` (skips manifests already on disk, warns instead of failing); `npm run fetch-manifests` refreshes them.
- **OG image URLs are unchanged**: a rewrite in `public/vercel.json` serves `/kalendarz/:slug/og.png` from the `calendar-og` bucket. The `/listy/*` OG images are still drawn at build time into `dist/`.
- **One-off bootstrap** (the first upload after the move): `cd backend && node --env-file=../.env scripts/bootstrap-public-data.js [--apply]` reads the manifests and images from the last commit that had them (`git archive`, `--ref` to override) and uploads them.

The club manifest (`publish-club-pages.js --apply`, parked) is still committed. Vercel serves the pre-generated files directly; the SPA rewrite in `vercel.json` only catches paths with no matching static file. `vercel.json` also has a permanent redirect from `leszy.run` → `www.leszy.run`.

**SEO crawlability rule:** any new page type that needs Google indexing requires two things:
1. A pre-generated static `index.html` with title, canonical, meta description, and JSON-LD
2. Static `<a href="...">` links to it from already-indexed pages — sitemap alone is not enough for a low-authority site; Google deprioritises sitemap-only URLs with no inbound links from crawled pages

## UI Design Theme — "OVERDRIVE"

Dark, tactical theme for trail running timing. Acid yellow on near-black.

**The public app (`public/`) no longer uses this palette in dark mode.** Its dark
mode is "Nocny bór", the light mode's forest at night: green-black surfaces
(`#0D110C` / `#121810` / `#182015` / `#1F291B`), moss accent `#A8C23A`,
parchment text (`#AEB59E` body, `#E4E6D6` bright). The Leszy logo stays black
in dark mode with a moss rim light (`drop-shadow`, `.hero-logo-dark` and
`.bg-logo-dark` in `public/src/app.css`). Do not invert it: its shading is drawn
in black, so a white Leszy reads as a photo negative. Every `apex-*` text token,
`apex-dim` included, is at least 4.5:1 on `apex-bg` in both public modes: `dim`
is used for small text in 28 places, so it is not decorative. The palette below
still describes the admin `frontend/`.

### Palette
- Background: `#0A0A10` (near-black)
- Surface: `#0C0C14` / `#12121E` / `#1A1A28`
- Borders: `#1C1C2A` / `#262638` / `#343450`
- Primary accent: `#BBDD00` (acid yellow), bright: `#D4FF00`, dim: `#778800`
- Text: `#B0AEC6` (body), `#DDDCEC` (bright/headings), `#8886A0` (muted)
- Red: `#EF4444`, Cyan: `#00BFEF`
- Forest green (logo leaves): `#2D5A27`

### Typography
- Headers: **Barlow Condensed** ExtraBold (font-display)
- Body: **Rajdhani** 500 (font-sans)
- Numbers/data: **IBM Plex Mono** (font-mono)

### Component rules
- Buttons: `rounded-none` — sharp edges, no pill shapes. Border-style (border+text, fills on hover)
- Badges: rectangular, thin border, color-coded per event type
- Cards: flat, thin border (`border-apex-border`), no shadow, yellow left-edge stripe on hover
- Inputs: `rounded-none`, `border-apex-border`, focus ring in yellow-dim
- Status colors: green=finished, cyan=active, yellow=dns/dnf, red=dsq

### Tailwind v4
Custom tokens defined via `@theme` directive in `app.css`. All use `apex-*` prefix (e.g., `bg-apex-surface`, `text-apex-yellow`).

### WCAG AA contrast
All color combos verified. Key ratios: text-bright on bg = 14.95:1, yellow on bg = 12.96:1, muted on bg = 5.75:1.

### Fonts (self-hosted in `public/`)
Fonts are self-hosted, NOT loaded from Google Fonts (a cross-origin font stylesheet
was the biggest render-blocking cost on mobile PageSpeed). The woff2 files (latin +
latin-ext subsets) live in `public/public/fonts/` with `@font-face` rules in
`public/public/fonts.css`; every page (`public/index.html` + the static page
generators) loads them via:
```html
<link rel="stylesheet" href="/fonts.css">
```
The admin `frontend/` app self-hosts its own set the same way (`frontend/public/fonts/` + `frontend/public/fonts.css`): it used to load Google Fonts, and on 2026-10-28 fonts.googleapis.com accepted connections and never answered, so that render-blocking stylesheet left the admin panel blank.

## /listy/* landing pages — URL slug rules

URL slugs for `/listy/*` pages MUST use ASCII-only characters. Polish diacritics are forbidden in slugs. Examples:
- `przelajowe` not `przełajowe`
- `polmaratony` not `półmaratony`
- `lodzkie` not `łódzkie`
- `dla-dzieci` stays `dla-dzieci`

HTML display text (H1, labels, link text, meta title/description, intro, JSON-LD) MUST use correct Polish characters with diacritics. Examples:
- H1: `Biegi przełajowe` not `Biegi przelajowe`
- H1: `Półmaratony w Polsce` not `Polmaratony w Polsce`
- Region display: `Łódź`, `Śląskie` — never strip diacritics for display

The mapping files (`biegi-mappings.js` in both `backend/scripts/lib/` and `public/src/lib/`) encode this: keys are ASCII slugs, values are Polish display text. These two files are duplicates — keep them in sync.
