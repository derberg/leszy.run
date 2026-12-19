# LeszyRun — Development Guide for Claude

## Project summary

Race timing system. RFID readers detect participants crossing start/finish gates.
Events are published via MQTT. Backend processes them and stores results in local
PostgreSQL. Syncs to Supabase when online. See ARCHITECTURE.md for full design.

## Topic skills — read before touching these areas

Most domain knowledge lives in project skills under `.claude/skills/`, not here. Before
changing code in, or answering questions about, one of these areas, invoke the skill (or read
its `SKILL.md` and the reference file it names). A code comment or doc that says "see
CLAUDE.md, <section>" means the skill below that now holds that section; section headings were
moved verbatim, so `grep -rn "<heading>" .claude/skills` finds them.

| Area (paths) | Skill | Sections moved there |
|---|---|---|
| RFID timing: `backend/src/mqtt/`, detector config, statuses, races | `rfid-timing` | RFID Crossing Detector (+ Team categories, baton), Participant status values, Race run lifecycle, RFID Audit Queries |
| Camera: `vision/`, `backend/src/vision/`, Audyt kamery | `vision-bib-recognition` (+ `running-vision-pipeline`) | Vision bib recognition |
| Personal data: `export-my-data`, `delete-my-account`, retention, audit tables | `gdpr-data-rights` | GDPR compliance (data subject rights, retention, admin/organizer/club logs) |
| Registration (zapisy): `supabase/functions/**`, registration migrations, `public/src/**/zapisy`, `tests/registration/` | `race-registration` | Online race registration (Plan 1), Race registration (Plans 1–7), Competition change, the RPC lock order |
| Host ↔ Supabase: `backend/src/sync/`, edge-function writers, PINs, check-in | `supabase-sync` | Supabase project, Supabase sync — how it works, SMS check-in API endpoints |
| `public/` app, SEO pages, results snapshot, theme | `public-app` | Public app, UI Design Theme, /listy/* slug rules |
| Calendar data: `backend/src/scrapers/`, `backend/scripts/run-*`, `enricher/` | `calendar-pipeline` (+ `adding-a-new-scraper`, `auditing-event-data`) | Calendar event status values, Event scraper & enrichment pipeline, Local LLM Enricher, regulamin_url, Course atest, re-merge, Duplicate review, Pre-publish review agents |

Other skills: `dev-workflow`, `race-day-relay`, `registration-operator`, `resetting-race-test-data`,
`dual-review`, `review-calibration`, `exploring-admin-ui`.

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

## Race devices: read `readme-internal.md` first

Before connecting to, deploying to or debugging a race Pi (checkpoint1,
checkpoint2) or an R700 reader, read `readme-internal.md` in the root of the
main checkout. It holds each device's Tailscale address, the SSH user, the
passwords and the per-host setup. It is local only: `.git/info/exclude` keeps it
out of git, so it is absent from worktrees and from every clone. Read it at
`/Users/derberg/Documents/GitHub/BeepBeep/readme-internal.md`, and never copy
its contents into a tracked file.

Reach a Pi by its Tailscale address before trying `.local`. On 2026-10-14 the
phone hotspot stopped passing traffic between the Mac and checkpoint1, even
though both were on it and both had internet.

Update a Pi with `~/leszyrun/scripts/update-pi.sh` on the Pi. It pulls main and
picks the role from the installed systemd unit: `leszyrun-backend` (checkpoint1,
the timing host: root `npm install`, frontend build, restart backend and
frontend) or `leszyrun-checkpoint` (checkpoint2, the agent: agent install, UI
build, restart). The backend migrates itself on start.
The timing host's systemd units and its panel server are in `deploy/pi/`
(install steps in its README); nothing it runs lives outside the repository
except `~/leszyrun/.env` and the Wi-Fi profiles. `deploy/pi/wifi-uplink.sh`
(timer, every minute) leaves a Wi-Fi network that does not reach the internet
and moves to a higher `autoconnect-priority` one in range, never while a race run
is active; NetworkManager alone does neither. The Pi 5's clock has no battery and
is hours behind after a night off until NTP answers: check `timedatectl` before
the gun until the RTC battery is fitted (`deploy/pi/README.md`, "Clock").

## Hardware documentation

- `docs/impinj-r700-api/endpoints.md` — known R700 REST API endpoints (system status, antennas, MQTT, inventory presets)
- `docs/impinj-r700-api/mqtt.md` — full `MqttConfiguration` schema with all field names, types, constraints, and common wrong-name mistakes
- `docs/impinj-r700-api/inventory-preset-fields.md` — inventory preset field reference: `transmitPowerCdbm` range, `inventorySession` values, `inventorySearchMode` options, `estimatedTagPopulation` sizing, `rfMode` IDs (note: R700 does NOT support mode 1000)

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
  backend/      Node.js + Fastify
  frontend/     React + Vite (admin UI)
  public/       React + Vite (public-facing: live results, volunteer bib entry, self-service check-in)
  packages/ui/  Shared UI components (@leszyrun/ui)
  scheduler/    Node.js + node-cron daemon, runs the purges and the weekly digest Monday 09:00 Europe/Warsaw. Its daily pipeline (08:00) and watchdog (10:00) are off by default (`PIPELINE_CRON` / `WATCHDOG_CRON` = `off` in docker-compose), because Orca automations on the host run the scrape and the data audit. Sends SendGrid alerts on failure.
  enricher/     Python (Crawl4AI + pypdf + local Ollama) for LLM enrichment, run-once container in compose
  mosquitto/    native macOS, NOT dockerized (hardware constraint)
  checkpoint-agent/  Node/Fastify agent for a Raspberry Pi + Impinj R700 at a trail checkpoint: records tag passes, uploads checkpoint_observations to Supabase (see checkpoint-agent/README.md)
```

**`packages/ui/` rule:** All race result rendering (status badges, position estimation, podium, results tables) MUST use shared components from `@leszyrun/ui`. Never duplicate result display logic in `frontend/` or `public/` — if a component is missing, add it to `packages/ui/` first, then import in both apps.

## Running locally

**Hybrid split:** backend + frontend run NATIVELY on macOS (the backend must see the
Mac's real LAN interfaces to talk to the R700 — impossible from inside the Docker VM);
PostgreSQL, scheduler, and SearXNG stay in Docker.

**One command starts everything** (Ctrl+C stops all): `./scripts/dev.sh` (or `npm run dev`;
add `--public` for the public app). Individual dependencies, one copy-paste block each:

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
# Public app (landing page + kalendarz, port 3002)
cd public && npx vite --port 3002
```

Admin frontend: http://localhost:3000
Backend API: http://localhost:3001
PostgreSQL: localhost:5432
Public app: http://localhost:3002

The compose `backend`/`frontend` services sit behind `profiles: [docker]` — not started
by default. The scheduler's nightly pipeline runs each backend step as a one-shot
container (`docker compose --profile docker run --rm backend …`), so after backend code
changes rebuild its image: `docker compose --profile docker build backend`.

## Registration test stack (local Supabase, never production)

Online-registration tests live in `tests/registration/` and run against a local Supabase stack
(`supabase start` + `supabase functions serve`). `localEnv()` refuses any URL that is not
`http://127.0.0.1`; the older `supabase/functions/tests/` suite (production smoke) is not extended.
Emails the functions send go to an email capture server on `:54399` (`helpers/emailCaptureServer.js`,
`messagesTo` / `lastCodeFor`); `sessionFor(email)` logs a test user in without email. Playwright
actors (`tests/registration/e2e/`) drive the public app against the same stack. Needs Docker and the
Supabase CLI. Full instructions: [tests/registration/README.md](tests/registration/README.md).

```bash
node tests/registration/helpers/emailCaptureServer.js &
tests/registration/start-stack.sh && supabase db reset && (supabase functions serve --env-file tests/registration/functions.env &)
node --test --test-concurrency=1 "tests/registration/**/*.test.js" && npx playwright test -c tests/registration/playwright.config.js
```

**Parallel agents each take their own slot.** The commands above are slot 0, shared by every
worktree: never reset or re-serve it while another agent may be testing on it. Take a free slot n (1..9)
instead, a fully separate stack on ports moved up by n x 100:
`scripts/test-slot.sh n start && scripts/test-slot.sh n db reset && (scripts/test-slot.sh n functions serve &)`,
then prefix every test command with `REG_TEST_SLOT=n`, and `scripts/test-slot.sh n stop` when done.
See the README's "Parallel stacks". **Never `pkill` the mock servers (email capture, dpay mock, Vite)
globally**: other agents' slots run the same scripts. Stop only your own slot's processes, by the
port they listen on (`lsof -ti tcp:<port> -sTCP:LISTEN`; without `-sTCP:LISTEN` the list includes
Docker Desktop's forwarder, which holds connections to the mocks, and killing it stops Docker for
everyone), and `scripts/test-slot.sh n stop`. **Each agent writes its logs and scratch output to a
directory of its own**, named after its slot or branch (e.g. `<scratchpad>/slot-1/` or
`<scratchpad>/plan-7/`), never to a shared name like `node-full.log`: the session scratchpad is shared
by every agent, and on 2026-11-01 two agents overwrote each other's suite logs. `scripts/test-slot.sh n
db reset` waits until REST answers before it returns, so a suite started right after it does not
meet PostgREST's `PGRST002` schema-cache errors.

CI runs the same steps in `.github/workflows/registration-tests.yml`: backend and public unit tests on every
pull request; the integration suite and the Playwright suite (three shards each), each shard on its own stack
(`.github/actions/registration-stack`, migrations and seed from `supabase start` alone, no `db reset`), only when the pull request changes a file outside the paths they
cannot reach (`changes` job: docs, enricher, vision, the admin frontend, checkpoint agent, scheduler,
scrapers, backend scripts, `.md`). A new directory runs them until it is added to that list. A new push to a pull request cancels its previous run. Every scenario and the test that covers it is listed in
[docs/registration/scenario-matrix.md](docs/registration/scenario-matrix.md): add a row for each new one.
Never run the backend from a worktree against the Mac's real database or a production `SUPABASE_URL`.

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
- **`clubs` is readable by `anon` only where `is_public = true`, and only the columns `id, name, slug, logo_url`** (`20261111200000_club_hardening.sql`): `owner_id` and `pending_owner_id` named each club's owner through `profiles_public`. A column a client must read needs its own column GRANT. And the club tables (`clubs`, `club_members`, `club_invites`, `club_membership_log`, `club_slug_history`) plus `event_notifications` and `event_favorites` have `REVOKE ALL … FROM anon, authenticated` — the same lockdown the `scraper_*` tables get, because RLS does not govern TRUNCATE. The club picker is unaffected: `search_clubs` is SECURITY DEFINER. Every other club read goes through an edge function on the service role.
- **Client roles never hold TRUNCATE on any `public` table** (`20261029120000_revoke_client_truncate.sql`): it is revoked from `anon` and `authenticated` on every table, and from the `postgres` default privileges too, so a table created by a later migration does not get it back.
- **A URL that goes into an e-mail never comes from a request header** (`Origin`, `Host`, `Referer`, `X-Forwarded-*`). Use `PUBLIC_SITE_URL` or `emailLinkBase()` in `_shared/cors.js`. `auth-request-code` used to build the magic link, which carries a live login code, from `Origin` whenever `isAllowed()` passed. `isAllowed()` suffix-matches `*-derbergs-projects.vercel.app`, so a direct POST with such an Origin mailed a victim a genuine login link to that host (#387). `isAllowed()` decides whether a browser request may run, never where a secret is sent.
- **Never interpolate a user value into a PostgREST filter string** (`.or()`, `.filter()`, `.not()`). An address or name containing `,` `(` `)` adds filter terms of the caller's choosing. Use one `.eq()` / `.in()` per value and merge in JS (`get-profile-data`, #388).
- **Every image upload reads `imageHeader()` (`_shared/imageHeader.js`) before `Image.decode`**: PNG or JPEG only, with a pixel cap per side. A few-hundred-byte PNG declaring 60000x60000 decodes to gigabytes and kills the isolate. `upload-club-logo` was the one upload without it until #388.
- **Every edge function starts with `guardRequest(req)`** (`_shared/cors.js`): it answers the preflight AND refuses a request whose `Origin` is not ours. CORS headers alone never stopped anything — they decide whether the browser hands the *response* back, while the request already ran, so a page on any origin could POST to `/edge/delete-club` with `credentials: 'include'` and `Content-Type: text/plain` (no preflight) and the session cookie went along. A request with no `Origin` passes: that is a server, not a browser, and every local dev port (`localhost`/`127.0.0.1`) is allowed because `scripts/dev.sh` serves the public app on 3002 while `public/package.json` uses 5173 and `vite preview` uses 4173. The load-bearing half of the fix is the cookie: `SameSite=Lax`, never `None` — it is set through the same-origin `/edge` proxy, so `None` bought nothing and cost exactly this. The cookie is host-scoped to `www.leszy.run` and is never sent to `*.supabase.co`, so the `Origin` check is defence in depth for the proxied path.
- **Rate limits and attempt counters must be one statement.** `_shared/throttle.js` and the login-code attempt counter both used to SELECT, decide, then UPDATE, which under concurrency lets every request read the same value and pass. They now go through `claim_throttle_slot` / `claim_auth_code_attempt` (migration `20260929230000_atomic_auth_throttles.sql`), where the write IS the check. A new SECURITY DEFINER function needs an explicit `REVOKE … FROM anon, authenticated` — Supabase grants EXECUTE to both by default. Since `20261111210000_registration_db_hardening.sql` the `postgres` default privileges no longer grant EXECUTE on new functions to PUBLIC, `anon` or `authenticated` (keep the explicit REVOKE anyway), so an RPC a client must call needs an explicit `GRANT EXECUTE … TO anon`. The same migration revokes INSERT, UPDATE and DELETE from `anon`/`authenticated` on the old timing and check-in tables: the publishable key writes only through SECURITY DEFINER RPCs.
- **Client IPs come only from `clientIp()` in `_shared/clientIp.js`.** A unit test fails on any other edge-function file that reads `x-forwarded-for`, `cf-connecting-ip`, `x-real-ip` or `x-vercel-forwarded-for`. Limits used to key on the LEFT-most `x-forwarded-for` element, which a direct caller of `<project>.supabase.co/functions/v1/*` writes itself (no Origin, so `guardRequest` lets it through), so a fresh fake value per request reset every per-IP limit. The browser address is trusted only when the request carries `x-leszy-edge` equal to the function secret `EDGE_PROXY_SECRET` (constant time, `sameSecret`): the `/edge` route in `public/vercel.json` deletes any client value and sets it from the Vercel env var of the same name. Without it the caller skipped Vercel and is keyed on the address the platform appended (`cf-connecting-ip`, else the right-most element). With no `EDGE_PROXY_SECRET` configured it reads the left-most element as before, so set the Vercel env var and redeploy BEFORE the Supabase secret, or every browser lands on Vercel's egress address. Per-IP caps are generous because many people share one address (CGNAT, an office): login 100 per 15 min, register-free and orders 200 per hour, the consent page 300 per hour; the per-address and per-buyer limits are the per-person guards. A missing address counts in the shared `unknown` bucket, never skips the limit.
- **Edge functions deploy via the same CI pipeline** (`supabase functions deploy` on merge to `main`) — not via MCP. Every function needs a block in `supabase/config.toml` (`verify_jwt = false`, `entrypoint = "./functions/<name>/index.js"` — this app uses custom cookie auth, not Supabase JWTs). **Supabase edge functions cannot serve `text/html`** — the runtime coerces would-be-HTML responses to `text/plain` + `nosniff`; serve HTML pages from Vercel instead.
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
- Do not pull data from Supabase into local DB EXCEPT via the sanctioned reverse-sync workers: `checkins`/`checkin_documents` (`checkinSync.js`), `checkpoint_observations` (realtime in `supabase.js`), and event config + results (`configSync.js` — `events, categories, participants, host_teams, team_batons, checkpoints, race_runs, results, team_laps, event_documents`, plus `checkpoint_categories` via `checkpointLinks.js`). Any NEW reverse-pull must stamp `synced_at = now()` and guard the ON CONFLICT update with `synced_at IS NOT NULL` (never clobber a locally-dirty row) — see `configSync.js`.
- Do not add TypeScript type annotations or `.ts` files
- Do not add an AGPL dependency to `vision/`. The YOLOv8 and Ultralytics family is banned; LeszyRun itself is AGPL-3.0-only, but only because its author chose so: third-party AGPL code would remove the author's freedom to license it any other way. Person detection is MediaPipe, Apache 2.0, and it is enough.
- Do not report a vision read rate measured on runners the model trained on. Race photographs may train the torso reader only with runners held out by bib number, and only the held-out runners measure it. Do not commit the torso reader's labels, crops or weights: they come from photographs of people.
- Do not give `vision/` a database client, a Supabase client, or any outbound network call. Photographs staying on the capture machine is what the GDPR position rests on. The only way data leaves `vision/` is a file on disk (`sightings.jsonl`, `health.json`, `crops/`) that the Node backend tails — extend that log rather than opening a socket.
- Do not add a `trg_reset_synced_at_*` trigger or a `configSync.js` entry for `vision_sessions` / `vision_sightings`, and do not add a `synced_at` column to them. They are device-local on purpose; syncing them would push camera evidence to Supabase and break the data protection position outright.
- Do not use peak RSSI for signal-strength bars — always use live (most recent) reading with decay. See ARCHITECTURE.md → "RSSI display rule — live signal, not peak"
- Do not create local copies of `estimatePositions()` — always import from `@leszyrun/ui` (shared package in `packages/ui/src/lib/positionEstimation.js`). A stale local copy caused a live-race bug where podium ordering ignored checkpoint timestamps. If you think the shared function needs changes, stop and ask the user first — the sorting tiers (status group: in the race → DNF → DSQ → DNS; then finish time → checkpoint index → observation time → start time) are load-bearing for live race display.
- Do not resurrect a DNS runner's checkpoint observations. A `dns` result asserts the runner never left the start line, so any observation under their bib is bogus — a mistyped bib on the volunteer numpad, or a stray read. Three read paths drop them and must stay in agreement: `estimatePositions()` discards the observation entirely (so DNS never enters the checkpoint sorting tier), `CheckpointTrackingTable`'s `splitAt()` blanks their split columns, and `NearFinish` filters them out of "Blisko Mety". **DNF and DSQ deliberately keep theirs** — those runners were on course. Guarded by `packages/ui/test/positionEstimation.test.js` (`npm run test:ui`); the regression came from Nocny Zew Wilka 2026-08-07, where bib 1 was DNS and one manual 5 km entry showed him as "NA TRASIE" ranked above runners who had actually started.
- Do not re-run `estimatePositions()` inside `CategoryCard` when `resultsProp` is provided — the caller already enriched results with checkpoint observations. Re-estimating with empty observations discards checkpoint data and breaks podium ordering during live races. See the comment in `frontend/src/pages/PodiumPage.jsx`.
- Do not query Supabase per viewer or subscribe to Postgres Changes on a public results page. Supabase authorizes every change once per subscriber on a single thread, so that load grows with the viewer count and a bigger instance does not raise it. On 2026-10-20 `pg_stat_statements` held about 114,000 s of Realtime change polling against 147 s of public `results` reads since March, and at Wilczy Półmaraton 2026-10-17 Supabase took 15 to 35 s to answer a one-row query with about 170 viewers. Public results, "Blisko Mety" and the bib search read `/api/results` instead (see "Public results snapshot" in the `public-app` skill).
- Do not filter race runs to only `'active'` status in podium or public result views — always include `'finished'` too. Filtering only active causes the podium/results to go blank the moment a race is stopped. The podium and public views must keep showing final results after the race ends.
- Do not commit to `main` directly or leave commits stranded on an unmerged branch — branch → push → PR → merge back. See "Development workflow" above and `.claude/skills/dev-workflow/SKILL.md` (enforced by the branch-guard hook).
- Do not add a runner-facing charge payable to leszy.run, in any form: a fee, a voluntary support line, a payment surcharge. Legally leszy.run cannot charge a participant (user decision, 2026-10-31), so a runner pays the organizer's price, plus optional extras and a donation that go to the organizer, and leszy.run invoices the organizer. Guarded by `tests/registration/unit/noParticipantFees.test.js`.
- Do not add `Co-Authored-By:` trailers to git commits. Never include Claude authorship in commit messages.
- Do not permanently delete calendar events without asking the user for confirmation first. Prefer rejecting (setting status to `rejected`) over deleting — rejected events prevent the scraper from re-adding the same junk.
- Do not DELETE rows from any Supabase table unless the user explicitly says "delete from [table name]". When asked to "remove" an event, ask which table(s) — never assume. Scraper source tables (`scraper_*`) are raw data and should almost never be touched directly.

