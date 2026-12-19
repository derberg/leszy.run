# LeszyRun — Development Guide for Claude

## Project summary

Race timing system. RFID readers detect participants crossing start/finish gates.
Events are published via MQTT. Backend processes them and stores results in local
PostgreSQL. Syncs to Supabase when online. See ARCHITECTURE.md for full design.

## Topic skills — read before touching these areas

Most domain knowledge lives in project skills under `.claude/skills/`, not here. **Invoke the
matching skill with the Skill tool before your first Read/Edit in that area, or before answering a
question about it.** A task spanning areas (a registration page in `public/`, a GDPR purge of
registration data) needs every matching skill. A code comment or doc that says "see CLAUDE.md,
<section>" means the skill below that now holds that section (`grep -rn "<heading>" .claude/skills`
finds it). **New area-specific rules go into the topic skill, not here: keep this file under ~40 KB.**

| Area (paths) | Skill | Sections moved there |
|---|---|---|
| RFID timing: `backend/src/mqtt/`, `packages/ui`, `frontend/src/**/Team*`, Przegląd trasy, detector config, statuses, races | `rfid-timing` | RFID Crossing Detector (+ Team categories, baton), Participant status values, Race run lifecycle, RFID Audit Queries |
| Camera: `vision/`, `backend/src/vision/`, Audyt kamery | `vision-bib-recognition` (+ `running-vision-pipeline`) | Vision bib recognition |
| Personal data: `export-my-data`, `delete-my-account`, retention, audit tables | `gdpr-data-rights` | GDPR compliance (data subject rights, retention, admin/organizer/club logs) |
| Registration (zapisy): `supabase/functions/**`, registration migrations, `public/src/**/zapisy`, `tests/registration/` (personal data: also `gdpr-data-rights`) | `race-registration` | Online race registration (Plan 1), Race registration (Plans 1–7), Competition change, the RPC lock order |
| Host ↔ Supabase: `backend/src/sync/`, `checkpoint-agent/`, `checkpoint_observations`, edge-function writers, PINs, check-in | `supabase-sync` | Supabase project, Supabase sync — how it works, SMS check-in API endpoints |
| `public/` app, SEO pages, results snapshot, theme | `public-app` | Public app, UI Design Theme, /listy/* slug rules |
| Race Pis and R700 readers: `deploy/pi/`, `readme-internal.md` | `race-devices` | Race devices, Hardware documentation |
| Registration tests | `race-registration` (`testing.md`) | Registration test stack |
| Calendar data: `backend/src/scrapers/`, `backend/scripts/run-*`, `enricher/` | `calendar-pipeline` (+ `adding-a-new-scraper`, `auditing-event-data`) | Calendar event status values, Event scraper & enrichment pipeline, Local LLM Enricher, regulamin_url, Course atest, re-merge, Duplicate review, Pre-publish review agents |

Other skills: `dev-workflow` (any change), `race-day-relay` (live relay monitoring, lap
threshold, post-race audit), `registration-operator` (enable a club, waitlist, agreement version),
`resetting-race-test-data` (wipe a test run), `dual-review` (money, RLS, GDPR, legal text before
merge), `review-calibration` (append to every reviewer prompt), `exploring-admin-ui` (admin e2e stack).

## Development workflow (worktree → PR → merge — enforced)

**Never commit to `main` directly, and never leave work stranded on a branch.**
Every change goes: worktree off fresh `origin/main` → push → PR → merge back →
done. A feature branch that piles up commits but never gets a PR/merge is a bug,
not a state to leave the repo in.

- **The shared main checkout is read-only for edits** (on any branch). All topic
  work happens in an isolated git worktree — one worktree : one branch : one
  session: `scripts/worktree.sh new feature/<name>`, then work in `.worktrees/<name>`.
- Before editing OR before answering "what does the code do", run `git status -sb`.
  If HEAD is behind `origin/main`, reason about `origin/main`, not the stale tree.
- Flow: `scripts/worktree.sh new feature/<name>` → edit in `.worktrees/<name>` →
  `git push -u origin feature/<name>` → `gh pr create --fill --title "<type>(<scope>): …"` → `gh pr merge --squash` → confirm `gh pr view --json state` says
  `MERGED` → `git push origin --delete feature/<name>` → `scripts/worktree.sh rm feature/<name>`.
  Never delete the branch before `MERGED`: a deleted head branch closes the PR unmerged.
- **PR titles follow Conventional Commits**: `<type>(<scope>)?: <description>`, type one of
  `feat fix docs style refactor perf test build ci chore revert`, e.g. `fix(scrapers): …`.
  Always pass `--title` to `gh pr create` (`--fill` alone copies the commit subject). The PR is
  squash-merged, so the title becomes the commit on `main`. The `PR title` check
  (`.github/workflows/pr-title.yml`, rule in `backend/scripts/lib/conventionalTitle.js`) fails
  any other title; fix it with `gh pr edit <n> --title "…"`. The pre-publish review rewrites a
  fix agent's title to `fix: …` before it merges.
- This is enforced by hooks: a PreToolUse **branch-guard** denies edits in the
  main checkout and on `main`/`master` anywhere, and a SessionStart reminder
  front-loads the `dev-workflow` skill. The full rules, deploy model, and
  post-merge steps live in `.claude/skills/dev-workflow/SKILL.md` — invoke that
  skill before the first edit.
- **Code review:** every reviewer subagent prompt (superpowers' task and final
  reviews included) gets the block from `.claude/skills/review-calibration/SKILL.md`
  appended. A branch or text touching runners' money, RLS/grants, GDPR
  endpoints or legal wording also gets `.claude/skills/dual-review/SKILL.md`
  after the final review: two independent reviewers must both pass.
  `.claude/skills/skill-comply/` measures whether agents follow a skill.
- **Show what a person reads or sees, before and after:** a change to an e-mail builder
  (`supabase/functions/_shared/`), a page or component of `public/`, `frontend/` or
  `packages/ui`, or a legal text gets the `review-preview` skill before it is called done:
  `node scripts/review-preview.mjs --serve 8777 --page public:/…` serves one local page with
  every changed e-mail, page screenshot and legal text, marked. A new e-mail builder needs a
  fixture in `scripts/review-preview/fixtures/emails.mjs` (invented data only), or
  `node scripts/review-preview.mjs --check` fails in CI.

## GDPR compliance

This project is RODO/GDPR-compliant. Reference documents:
- [docs/gdpr/ropa.md](docs/gdpr/ropa.md) — Rejestr Czynności Przetwarzania (Art. 30, public)
- [docs/gdpr/dpia-participants.md](docs/gdpr/dpia-participants.md) — DPIA for participant data (Art. 35)
- [docs/gdpr/breach-response.md](docs/gdpr/breach-response.md) — Breach response runbook (Art. 33/34)
- [docs/gdpr/rls-audit.md](docs/gdpr/rls-audit.md) — Supabase RLS audit
- [docs/gdpr/profile-exposure.md](docs/gdpr/profile-exposure.md) — Public profile field exposure audit
- [docs/gdpr/dpa-checklist.md](docs/gdpr/dpa-checklist.md) — Operator action items (gitignored)
- Public legal pages: `/polityka-prywatnosci`, `/privacy-policy`, `/regulamin`, `/reklamacje`, `/podmioty-przetwarzajace`

**Bumping privacy policy version:** edit `POLICY_VERSION` in [public/src/lib/policyVersion.js](public/src/lib/policyVersion.js). The cookie banner detects mismatch and re-prompts every user automatically.

Data subject rights (`export-my-data`, `delete-my-account`), retention purges, the username
rule, the consent log and the `admin_actions` / `organizer_actions` / `club_membership_log`
audit tables are in the `gdpr-data-rights` skill. **Any new table or column holding a person's
data must be added to both endpoints and to the retention rules there.**

## Race devices

Before touching a race Pi or an R700, invoke the `race-devices` skill: credentials are in `readme-internal.md` in the main checkout (never copied into a tracked file), and the skill holds the update, network and clock steps.

## Language and runtime

- **JavaScript only** — no TypeScript. Plain JS with JSDoc where helpful.
- Node.js backend (Fastify)
- React frontend (Vite)

## Stack decisions (do not change without discussion)

- ORM: **Drizzle** (not Prisma, not raw SQL)
- Backend framework: **Fastify** (not Express)
- Frontend build: **Vite** (not CRA, not Next.js)
- UI: **shadcn/ui** + **Tailwind v4**
- Tables: **TanStack Table v8** (inline editing)
- Server-side real-time: **WebSockets** via `ws` npm package (not Socket.io)
- Database: **PostgreSQL 16** in Docker with named volume `pgdata`
- MQTT client: `mqtt` npm package
- Supabase sync: `@supabase/supabase-js`
- PDF export: `pdf-lib`

## Monorepo structure

```
LeszyRun/
  backend/      Node.js + Fastify: src/server.js is the race timing API (:3001, every timing host); src/adminServer.js is the leszy.run admin API (127.0.0.1:3004, Mac only)
  frontend/     React + Vite (race timing admin UI: events, participants, Sterowanie, Wyniki, Czytnik; runs on the timing hosts)
  leszy-admin/  React + Vite (leszy.run admin: Kalendarz, Kluby, Statystyki; local only, 127.0.0.1:3003, never on a timing host)
  public/       React + Vite (public-facing: live results, volunteer bib entry, self-service check-in)
  packages/ui/  Shared UI components (@leszyrun/ui)
  scheduler/    Node.js + node-cron daemon, runs the purges and the weekly digest Monday 09:00 Europe/Warsaw. Its daily pipeline (08:00) and watchdog (10:00) are off by default (`PIPELINE_CRON` / `WATCHDOG_CRON` = `off` in docker-compose), because Orca automations on the host run the scrape and the data audit. Sends SendGrid alerts on failure.
  enricher/     Python (Crawl4AI + pypdf + local Ollama) for LLM enrichment, run-once container in compose
  mosquitto/    native macOS, NOT dockerized (hardware constraint)
  checkpoint-agent/  Node/Fastify agent for a Raspberry Pi + Impinj R700 at a trail checkpoint: records tag passes, uploads checkpoint_observations to Supabase (see checkpoint-agent/README.md)
```

**`packages/ui/` rule:** All race result rendering (status badges, position estimation, podium, results tables) MUST use shared components from `@leszyrun/ui`. Never duplicate result display logic in `frontend/` or `public/` — if a component is missing, add it to `packages/ui/` first, then import in both apps.

## Running locally

**Race timing and the leszy.run admin are two separate apps.** The timing pair (`backend/src/server.js` + `frontend/`) holds no calendar, club, stats or scraper code and works with no internet; a timing host (checkpoint1) runs only that pair. The leszy.run admin pair (`backend/src/adminServer.js` + `leszy-admin/`) reads Supabase only, has no local database, MQTT or WebSocket, and listens on 127.0.0.1, so it runs on the Mac only. The route lists are `backend/src/app/timingRoutes.js` and `adminRoutes.js`; `backend/test/apiSplit.test.js` fails when a route is on the wrong side. A new calendar, club or stats feature goes into the admin pair.

**Hybrid split:** backend + frontend run NATIVELY on macOS (the backend must see the
Mac's real LAN interfaces to talk to the R700 — impossible from inside the Docker VM);
PostgreSQL, scheduler, and SearXNG stay in Docker.

**One command starts everything** (Ctrl+C stops all): `./scripts/dev.sh` (or `npm run dev`;
add `--public` for the public app, `--no-admin` to leave out the leszy.run admin). Individual dependencies, one copy-paste block each:

```bash
# Mosquitto (MQTT broker — native, from project root)
/opt/homebrew/sbin/mosquitto -c mosquitto/config/mosquitto.conf
```

```bash
# Docker services: PostgreSQL + scheduler + SearXNG
docker compose up -d
```

```bash
# Backend API (native, port 3001; reads ../.env, auto-restarts on change)
cd backend && npm run dev
```

```bash
# Admin frontend (native Vite, port 3000)
cd frontend && npm run dev
```

```bash
# leszy.run admin API: Kalendarz, Kluby, Statystyki, scraper triggers (127.0.0.1:3004; needs SUPABASE_URL + service key)
cd backend && npm run dev:admin
```

```bash
# leszy.run admin UI (127.0.0.1:3003)
cd leszy-admin && npm run dev
```

```bash
# Public app (landing page + kalendarz, port 3002)
cd public && npx vite --port 3002
```

Admin frontend (race timing): http://localhost:3000
Backend API (race timing): http://localhost:3001
leszy.run admin: http://127.0.0.1:3003 (API http://127.0.0.1:3004)
PostgreSQL: localhost:5432
Public app: http://localhost:3002

The compose `backend`/`frontend` services sit behind `profiles: [docker]` — not started
by default. The scheduler's nightly pipeline runs each backend step as a one-shot
container (`docker compose --profile docker run --rm backend …`), so after backend code
changes rebuild its image: `docker compose --profile docker build backend`.

## Registration test stack

Registration tests (`tests/registration/`) run only against a local Supabase on `http://127.0.0.1`, never production. Parallel agents each take their own test slot (`scripts/test-slot.sh n …`), never `pkill` the shared mock servers, and write logs to a directory of their own. Full steps: `race-registration` skill, `testing.md`, and [tests/registration/README.md](tests/registration/README.md).

## Environment variables

Backend (native process reads repo-root `.env` via `--env-file-if-exists`; the pipeline's
one-shot containers get theirs from docker-compose.yml):
- `DATABASE_URL` — postgres connection string (native default: `localhost:5432`)
- `MQTT_URL` — native default `mqtt://localhost:1883` (in-container: `mqtt://host.docker.internal:1883`)
- `PORT` — default 3001
- `SUPABASE_URL` — optional, sync disabled if missing
- `SUPABASE_SERVICE_ROLE_KEY` — service_role key (NOT anon/publishable), bypasses RLS. Backend only. Sync disabled if missing.

Frontend (both optional — unset, the admin panel calls port 3001 on whatever host
served the page, so one build works over `localhost`, `.local` and Tailscale; set
them only when the backend runs on a different machine):
- `VITE_API_URL` — e.g. http://localhost:3001
- `VITE_WS_URL` — e.g. ws://localhost:3001

SMS (backend, optional — SMS disabled if missing):
- `SMSAPI_TOKEN` — API token for SMSAPI.pl
- `SMSAPI_SENDER` — sender name registered with SMSAPI

Scraper (backend, optional — URL resolver disabled if missing):
- `BRAVE_SEARCH_API_KEY` — API key from https://brave.com/search/api/. Also the Python enricher's search (two queries per event, at most one a second); without it the enricher falls back to SearXNG

Pipeline scheduler / alerting (scheduler container, optional — alerts disabled if missing):
- `SENDGRID_API_KEY` — SendGrid API key (reused from zatyrani.pl). Without this the scheduler still runs the pipeline but cannot send failure emails.
- `SENDGRID_FROM_EMAIL` — verified sender, e.g. `"Stowarzyszenie ZATYRANI <biuro@zatyrani.pl>"`. Default falls back to `biuro@zatyrani.pl`.
- `PIPELINE_ALERT_EMAIL` — recipient for `[FAIL]`, `[WARN]`, `[ALERT]` emails. Default `lpgornicki@gmail.com`.

## Backend conventions

- All routes in `src/routes/`, one file per resource
- Register routes in `src/server.js` with prefix (`/api/events`, `/api/participants`, etc.)
- Drizzle schema in `src/db/schema.js`, client in `src/db/index.js`
- Use Drizzle migrations (`drizzle-kit generate` + `drizzle-kit migrate`)
- **Migrations MUST be registered in `src/db/migrations/meta/_journal.json`** — Drizzle ignores SQL files not listed there. When writing a migration manually: create the `.sql` file AND add an entry to the journal (`idx`, `version: "7"`, `when`, `tag` matching filename without `.sql`, `breakpoints: true`). If a migration already ran (backend started and logged "Migrations complete"), do NOT modify the SQL file — create a new numbered file + new journal entry instead.
- **A migration's timestamp must be LATER than every migration already applied to Supabase.** `supabase db push` refuses a file that sorts before the last applied one ("Found local migration files to be inserted before the last migration on remote database") and fails the whole release — so nothing after it deploys either, including the edge functions. This bites when two branches are open at once and the one with the EARLIER timestamp merges second, which is exactly what happened on 2026-09-29. Check `mcp__supabase__list_migrations` (or the last green release) before naming the file, and if it has already been overtaken, rename it to a later timestamp — safe precisely because it was never applied.
- **Two open branches that recreate the same SQL function overwrite each other.** A migration recreates a function from its latest body on `main`, so whichever branch merges second puts back the body without the other branch's change, and nothing fails. Before recreating a function, grep the other worktrees (`.worktrees/*/supabase/migrations/`) for it. If another branch also recreates it, merge that branch first and rebuild your copy from its migration.
- **DDL changes MUST be applied to both local DB and Supabase.** Local DB uses Drizzle migrations (auto-run on backend start). **Supabase schema changes are a committed SQL migration in `supabase/migrations/` (create with `supabase migration new <name>`), applied to prod by `supabase db push` in the CI release pipeline (`.github/workflows/supabase-release.yml`) on merge to `main` — NOT via MCP `apply_migration` or ad-hoc SQL.** Every schema change touching a table that exists in both DBs requires both the Drizzle migration (local) and a committed Supabase migration. See [docs/supabase-release-runbook.md](docs/supabase-release-runbook.md).
- **Edge functions and Supabase grants** (`supabase/`): `guardRequest`, `clientIp()`, `imageHeader()`, no request-header URL in an e-mail, no user value in a PostgREST filter string, CI deploy and `config.toml`, the `clubs` anon columns, no client TRUNCATE. The full rules are in `supabase/CLAUDE.md`, loaded when you work there; read it before writing an edge function anywhere.
- **Rate limits and attempt counters must be one statement.** `_shared/throttle.js` and the login-code attempt counter both used to SELECT, decide, then UPDATE, which under concurrency lets every request read the same value and pass. They now go through `claim_throttle_slot` / `claim_auth_code_attempt` (migration `20260929230000_atomic_auth_throttles.sql`), where the write IS the check. A new SECURITY DEFINER function needs an explicit `REVOKE … FROM anon, authenticated` — Supabase grants EXECUTE to both by default. Since `20261111210000_registration_db_hardening.sql` the `postgres` default privileges no longer grant EXECUTE on new functions to PUBLIC, `anon` or `authenticated` (keep the explicit REVOKE anyway), so an RPC a client must call needs an explicit `GRANT EXECUTE … TO anon`. The same migration revokes INSERT, UPDATE and DELETE from `anon`/`authenticated` on the old timing and check-in tables: the publishable key writes only through SECURITY DEFINER RPCs.
- WebSocket broadcaster in `src/ws/broadcaster.js` — export a `broadcast(event, data)` function
- MQTT client starts on server boot, crossing detector subscribes to it
- Supabase sync runs as a `setInterval` in background, does not block requests
- All IDs are UUIDs (`gen_random_uuid()` in Postgres, `crypto.randomUUID()` in JS)
- Timestamps as `timestamptz` in DB, ISO strings in API responses
- A new table needs RLS on and `REVOKE ALL … FROM anon, authenticated` in the migration that
  creates it, then a GRANT and a policy only for what the public app reads. Six tables had RLS
  off with full anon CRUD (`event_partners` among them, the sponsor links on event pages).
- Views too: `anon` and `authenticated` hold only SELECT on a view (`20261030200000_revoke_client_view_writes.sql`). A simple view is automatically updatable and runs as `postgres`, which bypasses RLS, so `UPDATE participants_public` as anon changed `participants`. The migration also revokes INSERT, UPDATE, DELETE, REFERENCES and TRIGGER from the `postgres` default privileges, which have one class for tables and views: a new table that clients must write needs an explicit GRANT.
- **Rules when adding new tables or mutation paths (host DB synced to Supabase):**
  - Every new table that syncs to Supabase needs a `trg_reset_synced_at_<table>` trigger added to the migration
  - You do NOT need to manually reset `syncedAt` in route handlers — the trigger handles it
  - If you bypass Drizzle and write raw SQL updates, the trigger still fires automatically
  - `gate_crossings` and `checkpoint_observations` are insert-only — no trigger needed there
- **One e-mail validity rule:** `isValidEmail` in `supabase/functions/_shared/registration/emailAddress.js` (login uses it through `isLoginEmail`). Never add another e-mail regex; details in the `race-registration` skill.
- Supabase project ID: `<your-supabase-project-id>` (one project, no dev/prod split; more in the `supabase-sync` skill).

## API conventions

- REST: `GET /api/:resource`, `POST /api/:resource`, `PATCH /api/:resource/:id`, `DELETE /api/:resource/:id`
- Always return `{ data }` wrapper for single items, `{ data: [] }` for lists
- Errors: `{ error: 'message' }` with appropriate HTTP status
- PATCH uses partial updates — only send changed fields
- Import endpoints: `POST /api/events/:id/import/categories`, `POST /api/events/:id/import/participants`
- Import returns: `{ imported: N, updated: N, skipped: N, errors: [{ row, message }] }`

## WebSocket events (backend → frontend)

All messages are JSON: `{ type, payload }`

| type | payload | when |
|---|---|---|
| `rfid:raw` | `{ epc, rssi, antennaPort, topic }` | every MQTT event (during scan mode or active race) |
| `rfid:crossing` | `{ participantId, gate, confirmedAt, raceRunId }` | confirmed gate crossing |
| `race:update` | `{ raceRunId, status }` | race started, stopped |
| `result:update` | `{ raceRunId, participantId, position, durationMs, status }` | new finish or position change |
| `sync:status` | `{ status, pendingCount, lastSyncedAt }` | sync worker status changes |
| `vision:sighting` | the `vision_sightings` row, roster-resolved | camera reader closed a track |
| `vision:health` | `{ sessionId, health, verdict }` | every camera ingest poll (~1 s) |

## Frontend conventions

- Use TanStack Query for all API calls (not raw fetch in components)
- Inline table editing: cell blur or Tab/Enter triggers `PATCH`, optimistic update, revert on error
- All forms use controlled inputs
- No page-level loading spinners — use skeleton placeholders
- shadcn/ui components only (no mixing other component libraries)
- File naming: PascalCase for components, camelCase for lib/utils
- Admin e2e tests are Playwright in `frontend/e2e/`, against the isolated stack of `frontend/e2e/stack.sh` (own Postgres, Mosquitto and ports, backend without `.env`); CI runs them (`admin-e2e.yml`). A new race-day flow gets a test there. Exploratory runs on the same stack (`frontend/e2e/lib/explore.js`): see the `exploring-admin-ui` skill and [frontend/e2e/README.md](frontend/e2e/README.md)
- The admin panel is opened over plain http on `.local` and Tailscale addresses, which is not a secure context: no `crypto.randomUUID()`, `navigator.clipboard` or other secure-context API in `frontend/` (`newTeamId()` in `lib/teamGroups.js` builds a UUID from `getRandomValues`)

## Data that persists across docker compose down

Named volume `pgdata` in docker-compose.yml. Never use anonymous volumes.
`docker compose down` is safe. `docker compose down -v` DELETES ALL DATA — warn user.

## URL verification — REQUIRED before writing any URL to the DB

**A 200 OK response is NOT proof a URL is correct.** If you write registration_url / regulamin_url / website / source_url to scraper_* or calendar_events without doing this, you will hallucinate broken URLs into production. This already happened once in this codebase (datasport `wizardnew` URLs — looked fine, 302'd to a login page that stripped the race id, locked them, had to revert).

Before writing or constructing a URL pattern, you MUST:

1. **Follow the full redirect chain.** Use `curl -sIL` (capital L follows redirects) AND inspect every `HTTP/...` and `location:` header in the chain — not just the final status. A "200 OK" at the end might just be a generic login page or 404 page that returns 200.
2. **Confirm the destination has event-specific content.** Fetch the body and grep for the event name, the race id, the date — something that proves you landed on the right thing and not on a generic page.
3. **Prefer URLs the source's own UI exposes.** If you're trying to construct a registration URL, scrape the source's public event page and grep for what their own "Zapisz się" / "Register" button uses as `href`. That's almost always the correct answer. Don't reverse-engineer URL patterns from query-param guesses.
4. **For platforms that require login** (datasport, online registration sites, etc.) the registration URL must preserve the event identifier through the auth round-trip. Test by following the redirect chain — if the final URL has lost the race id, the URL is wrong even if it returns 200.
5. **A JavaScript single-page app answers every address, a made-up one too, with the same shell**, so curl proves nothing there. Render it in a headless browser first: `cd backend && node --env-file=../.env scripts/check-rendered-url.js <url> --name "<event name>" --date YYYY-MM-DD --control` prints the rendered title, h1 and text length, whether the name's distinctive words and the year appear, and (`--control`) whether the page differs from a made-up sibling address (the last path segment replaced by a random slug); exit 0 means verified. Run it on 3–6 ids. On 2026-12-14 six portal.zmierzymyczas.pl slugs rendered their race in the title and h1, and a made-up slug rendered „Wydarzenie nie zostało znalezione”.
6. **If rendering also fails** (anti-bot blocks the browser too, content depends on cookies or a login), STOP. Generate 3–6 concrete example URLs across different IDs and ask the user to click them and confirm. Better to pause than to write broken URLs at scale.

When you do construct a URL pattern in a scraper, the source comment must include: (a) the verification method, (b) the alternatives you ruled out and why, (c) whether user manual verification was used.

## Database write safety

**Before running any INSERT, UPDATE, or DELETE on any database (local Postgres or Supabase), you MUST:**

1. State exactly what will change — which table(s), which rows (with ID ranges or counts), which columns, what values
2. State the damage impact — is it reversible, what happens if it's wrong, does it affect synced data, other tables via cascades, production users
3. Wait for explicit user confirmation ("yes", "ok", "proceed", etc.) before executing

This applies to: `psql -c "DELETE..."`, `psql -c "UPDATE..."`, `psql -c "INSERT..."`, `mcp__supabase__execute_sql` with mutations, `mcp__supabase__apply_migration`, any ORM writes via scripts.

SELECT / read-only queries do NOT need confirmation.

Exception: if the user has just *explicitly* asked for the specific destructive action (e.g. "delete all race data for event X"), proceed without re-confirming, but still briefly state what you're about to do before doing it.

## Things to never do

- Do not use TypeScript (this is a JS project)
- Do not use Express (use Fastify)
- Do not use Prisma (use Drizzle)
- Do not use Socket.io (use `ws`)
- Do not use Next.js (use Vite)
- Do not dockerize Mosquitto (hardware constraint — R700 needs LAN access)
- Do not use `docker compose down -v` unless explicitly asked
- Do not add TypeScript type annotations or `.ts` files
- Do not pull data from Supabase into the local DB except through the sanctioned reverse-sync workers; a new reverse pull must stamp `synced_at = now()` and never clobber a locally-dirty row. Full list in `backend/src/sync/CLAUDE.md`.
- `vision/`: no AGPL dependency, no database/Supabase client or network call, no sync of `vision_*` tables, read rates only on held-out runners. Full rules in `vision/CLAUDE.md`.
- Do not use peak RSSI for signal-strength bars — always use live (most recent) reading with decay. See ARCHITECTURE.md → "RSSI display rule — live signal, not peak"
- Results display (`estimatePositions()` only from `@leszyrun/ui`, never a local copy; DNS observations dropped; no re-estimate in `CategoryCard`; `active` AND `finished` runs on podium/public views; no per-viewer Supabase query or Postgres Changes on public results): full rules in `packages/ui/CLAUDE.md`. Read it before touching results, podium or position code in `frontend/`, `public/` or `packages/ui/`.
- Do not commit to `main` directly or leave commits stranded on an unmerged branch — branch → push → PR → merge back. See "Development workflow" above and `.claude/skills/dev-workflow/SKILL.md` (enforced by the branch-guard hook).
- Do not add a runner-facing charge payable to leszy.run, in any form: a fee, a voluntary support line, a payment surcharge. Legally leszy.run cannot charge a participant (user decision, 2026-10-31), so a runner pays the organizer's price, plus optional extras and a donation that go to the organizer, and leszy.run invoices the organizer. Guarded by `tests/registration/unit/noParticipantFees.test.js`.
- Do not add `Co-Authored-By:` trailers to git commits. Never include Claude authorship in commit messages.
- Do not permanently delete calendar events without asking the user for confirmation first. Prefer rejecting (setting status to `rejected`) over deleting — rejected events prevent the scraper from re-adding the same junk.
- Do not DELETE rows from any Supabase table unless the user explicitly says "delete from [table name]". When asked to "remove" an event, ask which table(s) — never assume. Scraper source tables (`scraper_*`) are raw data and should almost never be touched directly.

