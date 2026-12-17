# LeszyRun — Development Guide for Claude

## Project summary

Race timing system. RFID readers detect participants crossing start/finish gates.
Events are published via MQTT. Backend processes them and stores results in local
PostgreSQL. Syncs to Supabase when online. See ARCHITECTURE.md for full design.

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

**Data subject rights endpoints:**
- `POST /functions/v1/export-my-data` — returns JSON export of user data (Art. 15/20). Covers the profile, badges, consent log, favourites, contributions, club membership + `club_membership_log` + owned clubs, **race entries** (`participants` matched by email — the same rows `delete-my-account` anonymises, so the system already treats them as this person's data) and **club invitations addressed to them**. A captain also gets `teams` (name, competition, event, size, status) and every member gets `team_name` on their own registration. Another adult's entry in the team is that adult's data and is never in the captain's export. Race registrations are included too: `registrations` matched by `profile_id` or email, their `consent_acceptances`, and `registrations_as_guardian` (rows where the person is the guardian of a minor). An entry somebody else made for the person (an added adult, Plan 4) carries `registered_by: { name }`, who registered them, by the consent e-mail's rule (`_shared/registration/registeredBy.js`): the name the buyer typed on the order; for a free group, which has no order, the buyer's own entry in the event, then the guardian name their children carry, then their display name. Never their account id or address and `consent_request` (sent, e-mailed, reminded, used and expiry dates, **never `token_hash`**); entries the person made for other adults are those adults' data and stay out (the order's lines name them by id only). **`orders`** (by `buyer_profile_id` or `buyer_email`) come with every amount and `paid_offline` (marked „opłacone poza systemem”; the club's `offline_note` is never exported), their `order_lines`, `payment_attempts` (ids, dpay transaction ids, statuses), `refunds` and the `operator_alerts` raised about them; `payment_events` is left out (the same ids and amounts, the payer only as a SHA-256). **`transfers`** (Plan 7): `sent` lists every transfer of an entry the person held (kind, status, dates, event; `to_email` only for an invite they typed, never an organizer transfer's recipient, ruling N-1) and `received` every invite to their address and every package they took, with `from_name` (the sender's first name, or the club for an organizer transfer) as the source of their address; `to_email` only when it is their own (a forwarded link's invited address is somebody else's). Never the token hash, a partner or a voucher. A club owner's `organizer.event_payout_changes` lists the `event_payout_history` rows they wrote; the current `event_payout_details` row is the club's, not the person's, so it is not exported (a natural-person recipient without an account is answered by hand). **`registration_changes`** (competition change and runner self-service): each row about the person's entry, their child's, or one they made, as `{ registration_id (null when it is not theirs or their child's), kind, fields, from_competition, to_competition (names), grosze, by_you, event_name, event_date, created_at }`, never `actor_profile_id` and never a value; a surcharge order shows with `kind: 'surcharge'` and `surcharge: { registration_id, from_competition, to_competition }`. **`organizer_messages_received`** holds each message an organizer wrote to this one person („Napisz do zawodnika”, found by the registration id in `organizer_messages.filter`, a child's entry counting as the guardian's, since the guardian received it): event, subject, body and sent date, with `from: 'Organizator wydarzenia'` and never `sent_by`. A bulk message is stored per event, never per recipient, so it is in nobody's export. **`email_delivery`** lists what SendGrid reported about mail sent to the person (`email_delivery_events`): a row whose `address_sha256` is the address the entry it names holds for that role (runner, captain, holder, sender: the entry's `email`; guardian: its `guardian_email`; never a `buyer` copy), plus every row whose `address_sha256` is their current address's (mail to them as payer or guardian). The rule is the address, never a kind list: a mail tagged with their entry but sent to somebody else (a buyer copy, a transfer invite, „Jesteś na liście” to the new holder) is that person's. One `{ kind, outcome, at }` per SendGrid event, never the reason (SendGrid's text can quote an address), the hash, an entry id or a SendGrid id.
- `POST /functions/v1/delete-my-account` — two-step OTP soft delete (Art. 17). It erases the profile's PII, deletes the favourites and club rows, **revokes every `auth_sessions` row** (a soft delete fires no FK cascade, so without this the browser that just deleted the account kept a valid 90-day cookie and could write the erased fields back), and **retires the address in `deleted_email_hashes`** — a SHA-256, never the plaintext. `auth-request-code` and `auth-verify-code` refuse a retired address, which is what makes "email is NOT released after deletion" true. It previously rested on a `supabase.auth.admin` ban, which could never work: this app creates no `auth.users` rows (`auth-verify-code` mints a profile with `crypto.randomUUID()`), so the ban failed and was swallowed. A captain's teams stay and lose their name to a neutral one (`anonymise_team_names`). For race registrations it **anonymises the person's `registrations`** (the slot stays taken, so `taken` never drops), **clears the guardian fields on rows where they are the guardian** (the child's entry stays; `guardian_name` becomes „Usunięte konto” and `guardian_removed_at` is stamped, which is what the organizer's „kontakt opiekuna usunięty” reads; the child's `phone`, on the entry and its participant, is nulled when it is one of the guardian's own numbers, because the group form prefills it from the guardian's), **deletes the `consent_requests` of the registrations it anonymises** (FK `ON DELETE RESTRICT`: they must go before any of those registrations could be deleted), **nulls `registered_by_profile_id` on every entry they made for somebody else** (a soft delete fires no FK, so `ON DELETE SET NULL` never runs), and **nulls `ip` and `user_agent` on the `consent_acceptances` they gave**. **Package transfers** (`forget_transfer_parties`, Plan 7): as sender, the open invites of every entry it anonymises are cancelled (the link dies) and each invited address gets „Zaproszenie cofnięte” once (claimed on `cancel_emailed_at`), naming nobody, and a failed send never stops the deletion; as recipient, the open invites to their address are cancelled, then `transfers.to_email` is nulled on every row addressed to them; the rows stay. Their **orders keep amounts, statuses, transaction ids, attempts and refunds** (accounting, Art. 17(3)(b)) and lose `buyer_email`, `buyer_name` and the club's `offline_note` (it may name them); the `operator_alerts` about those orders are passed through `redactDpay`, which strips any address from their text. **It nulls `registration_changes.actor_profile_id` on every row they wrote** (a soft delete fires no FK; the row stays, it holds field names, competitions and an amount, never a value). **It deletes the `organizer_messages` written to them alone** (`filter.kind = 'single'` on their entry, or on the entry of a child they are guardian of, read before the guardian fields are cleared). The whole row goes, not just the link, because a body left behind can still name them; `message_sent` in `organizer_actions` stays as the club's record (ids and a count, no text, pointing at an anonymised entry), and bulk messages stay. **It deletes the `email_delivery_events` rows of the entries it anonymises** (before anonymising them) **and every row whose `address_sha256` is the person's address** (mail to them as payer or guardian on somebody else's entry).

**Username is claimed once, at onboarding, and cannot be changed** (`_shared/usernameChange.js`, 409 from `update-profile`). There is no rename and no redirect: `/u/<username>` is a public page other pages link to and has no history table behind it — unlike a club slug, which parks former slugs in `club_slug_history` and keeps redirecting — so a rename would break every inbound link AND free the old handle for somebody else to claim. Someone who needs a change writes in and it is done by hand.

**Consent audit trail:** every accept/reject choice on the cookie banner is logged client-side (localStorage with timestamp + policyVersion + userAgent) and, for authenticated users, server-side to the `consent_log` table via the `log-consent` edge function.

**Retention:** `gate_events` and `gate_crossings` are purged 90 days post-race by the scheduler container's daily cron job at 03:00 Europe/Warsaw. At 03:40 the same container runs `backend/scripts/purge-auth-tables.js --apply`, which deletes `auth_sessions` more than 7 days past expiry, `auth_codes` more than a day past expiry and `otp_throttle` windows older than a day and `pin_attempts` (wrong event PINs) older than a day — nothing used to delete them, so every session token and code hash ever issued accumulated, and `auth_sessions` rows carry the plaintext email of accounts since deleted. Run it by hand without `--apply` to see the counts. **Registration contact data:** the `purge_registration_contact_data()` pg_cron job `purge-registration-contact` runs at 01:30 UTC (02:30 Warsaw in winter, 03:30 in summer) and nulls the registration phone and ICE (emergency contact) data and a child's `guardian_name` / `guardian_email` (keeping `guardian_profile_id` and `guardian_removed_at`), plus `participants.phone` for registration participants, and `transfers.to_email` on every package transfer of the event (an open invite is expired first; Plan 7), and deletes the event's `email_delivery_events` rows (what SendGrid reported about its mail), for events whose Warsaw event date is at least 30 days past. What it guarantees: Supabase holds no such phone after the night's run. What it does not: a timing host's copy. configSync carries the null to every host row that is clean (`synced_at` set); a host row that is dirty when the job runs (an operator edited that participant) is not overwritten, and its next push sends the old phone back to Supabase, where it stays until the next night's run nulls it again. A host that is offline or has sync disabled keeps its copy indefinitely. So after the race the operator runs `cd backend && node --env-file=../.env scripts/purge-registration-contact.js` on each host (dry run by default, `--apply` writes). It nulls the phone on that host whether the row is clean or dirty, and the push then sends the null. **Host team names:** the pg_cron job `purge-host-team-names` (01:40 UTC, `purge_host_team_names()`) replaces a `host_teams.name` with `team_neutral_name()` once the event's Warsaw day (`registration_settings.event_date`, else an ISO `events.date`) is at least 30 days past; configSync carries it to clean host rows, and the same host script replaces it on the host (dirty or offline rows). **Paid registration:** payment records (`orders` with money moved, `payment_attempts`, `payment_events`, `refunds`) are kept **5 years from the end of the calendar year of the payment** (tax law), including after the buyer deletes their account; nothing purges them yet, which must be built before the first records reach that age. The pg_cron job `registration-purge-expired` (01:45 UTC, `purge_expired_registrations()`, D3-8 / P3-R12) anonymises the registrations of an order that **expired unpaid or was cancelled more than 30 days ago** (personal fields, `profile_id`, guardian; acceptances lose `ip`/`user_agent`) and nulls `buyer_email` and `buyer_name` on such an order where no money ever moved. The other registration jobs (`registration-expire-orders`, `registration-release-orphan-orders`, `registration-jobs`) delete nothing; all four stamp `registration_job_heartbeats`, and the `registration-watchdog` edge function (pg_cron, hourly; a daily GitHub Actions run checks the watchdog itself) e-mails the operator when one stops. No other automatic retention purges.

**Admin actions:** every admin write (calendar event approval, club merge, contribution review, etc.) is logged to `admin_actions` table with admin_user_id, target, payload, ip, user_agent. Append-only, service_role only.

**Organizer actions:** every organizer write (agreement acceptance, payout change, waitlist join) is logged to `organizer_actions` (`actor_id`, `club_id`, `event_id`, `action`, `target`, `payload`, `ip`, `user_agent`). Append-only, service_role only, written by `logOrganizerAction`. `export-my-data` returns the person's `organizer` block (agreements, actions, payout changes, waitlist requests). `delete-my-account` keeps `organizer_agreements` including ip and user agent (evidence of the contract, Art. 17(3)(e)), `club_payout_history` and `registration_waitlist`, and nulls `ip`/`user_agent` on the person's `organizer_actions` rows.

**Club membership lifecycle log:** every join/leave/remove/role-change on a club is appended to `club_membership_log` (`club_id`, `user_id`, `event` — `joined`/`left`/`removed`/`role_changed`, `role`, `actor_id`, `occurred_at`). Append-only, service_role only — same access pattern as `admin_actions`, but scoped to club membership rather than admin actions.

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

## RFID Crossing Detector

Lives in `src/mqtt/crossingDetector.js`. In-memory state only.

**START = exit-triggered** — confirmed when a tag's signal disappears for
`gone_window_seconds` (default 3 s). The confirmed timestamp is the **peak** reading —
when the runner was physically closest to the antenna. Required for mass starts:
runners standing in the corral generate continuous readings, goneTimer keeps
resetting → no confirmation until they actually run through.

**FINISH = the peak of the pass.** A started participant's first read past
`min_finish_seconds` opens a finish pass. Every stronger read becomes the new peak. The
pass closes once 2 s go by with no stronger read (`FINISH_QUIET_MS`), and never later
than 6 s after its first read (`FINISH_MAX_PASS_MS`), so a finisher who stops under the
antenna cannot keep moving their own time. The finish gets the peak's timestamp. The
checkpoint agent (`checkpoint-agent/src/confirmer.js`) uses the same rule
(`PASS_QUIET_MS`, `PASS_MAX_MS`).

The pass used to be a fixed 3 s window from the first read. At the 2026-10-15 rehearsal
the gate heard bib 4 4.5 s before its peak. The window closed while the runner was still
walking in, and the finish came out 1.58 s early at −64.5 dBm instead of the −33 dBm
read at the line. Two more runners peaked within 0.12 s of that window closing.
After confirmation (`finishedParticipants`) later reads never re-time the finish, but
are still written to `gate_events` for 10 s (`FINISH_AUDIT_WINDOW_MS`).

Finish used to be first-read: the first read above `rssi_threshold` was the finish.
That let the floor decide the finish time. At the 2026-08-07 night race the floor was
`-6500` and all 36 finish peaks sat between `-6000` and `-6500`, the histogram rising
right up to the floor: the floor was cutting the passes off. Three runners got no
finish, and five got one from a read minutes later, when they walked back past the
gate. A lower first-read floor only moves the finish earlier, to wherever the tag is
first heard. There is no force-confirm timer (`fallback_seconds` is unused).

State maps:
- `inRange`: open passes. Start key `"${epc}:${raceRunId}"`, finish key `"${epc}:${raceRunId}:finish"`, value `{ epc, raceRunId, firstAt, peakRssi, peakTime, antennaPort, topic, goneTimer }`
- `recentWindow`: dedup within 200 ms per EPC
- `startedParticipants`: `Set<participantId>` per race (in-memory, avoids DB lookup per crossing)

Flow per reading (above `rssi_threshold`; weaker reads are ignored entirely):
1. Participant already started (or finish topic in separate mode) and past `min_finish_seconds` → open the finish pass on the first read; a stronger read moves the peak and re-arms a 2 s timer, capped at 6 s after the first read; the pass closes when the timer fires
2. Not started, tag not in `inRange` → create entry, arm `goneTimer` (goneWindowMs)
3. Not started, tag in `inRange` → update peak if improved; reset `goneTimer`
4. `goneTimer` fires (silence for goneWindowSeconds) → `confirmCrossing(peakTime)` → `gate = start`, add to `startedParticipants`
5. When `confirm_rssi_cdbm` is set, a pass, start or finish, whose peak is below it is dropped: a dropped start falls through to gun-time backfill, a dropped finish leaves the runner on course

See the mermaid flowchart at the top of `crossingDetector.js` for a full diagram.

**Team categories (`categories.team_mode`).** Every team member keeps their own tag and bib; a
team is never timed by a tag of its own, and its standing is derived by `computeTeamResults()` in
`@leszyrun/ui` (`GET /api/races/:raceRunId/teams`). Membership is `participants.team_id` /
`team_leg` (from Supabase `registrations`; the host never holds a registration team's name).
- The admin participants table shows each member's team under the category („Kategoria / drużyna”) and a „Drużyny (N)” toggle (team members only,
  grouped by team) for an event with team members. Names come from `GET /api/events/:eventId/team-names`,
  which calls `results_team_names()` in Supabase per request and stores nothing (`lib/teamNames.js`);
  offline, a team is labelled by its members' surnames (`frontend/src/lib/teamGroups.js`).
- **Host teams** (made on the host, „+ nowa drużyna”) get a name from the pencil beside the team label:
  `PUT /api/events/:eventId/host-teams/:teamId` `{ name }` (1..60 characters) writes `host_teams` (id = the
  `team_id`), pushed and pulled like categories, so every host and `results_team_names()` (public results,
  Wyniki's relay panel) show it; `team-names` merges it locally, so it works offline. A team with any member
  that has a `registration_id` is refused (409): a registration team's name stays in Supabase's `teams`, and
  `results_team_names()` lets a `teams` row win over a `host_teams` row of the same id (`lib/hostTeams.js`).
  A registration runner moved into a named host team drops its host name, there and in `team-names`.
  No delete (deletes do not sync); rename instead.
  Clicking the team moves the runner to another team of the same category, a new team or none (and
  sets the leg in a fixed-order relay): `PATCH /api/participants/:id` `{ teamId, teamLeg }`, refused 409
  once the runner has a result in a run that was not cancelled (`lib/teamEdit.js`; the detector takes the
  teams at race start). It changes `participants.team_id` only, which the push sends to Supabase's
  participants row and so to the public results; `registrations.team_id` (start list, Zgłoszenia, the fee)
  stays as registered. Until registration closes, a squad edit in Supabase (`team_squad_edit`) puts the
  registration's team back on every member of that team, a runner moved on the host included.
- `'relay_free'` (any order, the default for a team competition; Sztafeta Mikołajów): the team runs
  laps in any order, a member may run several. **Team laps come only from the team's baton tag**
  (below); a runner's bib tag never closes a lap. A baton pass closes a team lap only when the baton
  had been silent `lap_arrival_silence_seconds` before it (event setting „Cisza przed okrążeniem”, default 15 s, was a fixed 60 s that a 400 m loop beats; came in from the course, so a baton lying at the gate never counts; the gun counts as every baton's last sighting)
  and its peak is `min_finish_seconds` after the team's previous lap. The pass closes when the baton has been silent for the
  event's `gone_window_seconds` but at least 5 s (`BATON_GONE_MIN_MS`; it left the antenna's range), at most 30 s after its first read (`BATON_PASS_MAX_MS`), and
  the lap is timed at the pass's strongest read; it used to close 2 s after the last stronger read like a finish pass, which
  on 2026-11-22 timed a slowly carried baton 9.9 s before its peak. Each lap is a `team_laps` row (pushed and
  pulled like `results`). Teams rank by laps done, then by when the last
  one closed. `team_lap_count` fixes the number of laps (NULL: as many as possible) and
  `team_time_limit_seconds` stops counting laps that long after the gun (NULL, the default: until
  the operator stops the race; a lap pass still open at the stop closes as a lap). `categories.team_lap_meters` („Długość pętli (m)”, NULL = unknown) turns laps into distance on the public results and the bib search card; Drizzle `0048_team_lap_meters.sql`, Supabase `20261206120000_team_lap_meters.sql`, which must be applied before a host on this code pushes `categories`.
- Lap corrections (the admin's „okrążenia drużyn” panel on Wyniki, `TeamLapsPanel`): `GET`/`POST
  /api/races/:raceRunId/team-laps`, `PATCH /api/team-laps/:id` `{ participantId?, closedAt?, deleted? }`
  (`lib/teamLapEdits.js` holds the rules: a teammate only, between the gun and now). A lap's number
  and time are derived on read, so a correction changes one row; a removed lap keeps its row with
  `deleted_at` (a DELETE would not reach the other hosts), and the detector re-reads the laps.
- **Manual pass log at a checkpoint** (`checkpoints.record_every_pass`, „Zapisuj każde przejście” in the checkpoint dialog, badge „KAŻDE PRZEJŚCIE”; Drizzle `0047_checkpoint_record_every_pass.sql`, Supabase `20261204120000_checkpoint_passes.sql`, synced like any checkpoint column). It gives a hand-kept, independent order of runners into the relay gate, to check baton laps against. At such a checkpoint `checkpoint-write` `observe` stores every volunteer entry in the Supabase-only table `checkpoint_passes` (`id`, `checkpoint_id`, `bib_number`, `observed_at`, `created_at`; RLS on, revoked from anon/authenticated; a re-sent entry id answers 200 and adds nothing) instead of `checkpoint_observations`; ordinary checkpoints are unchanged. `GET /api/races/:raceRunId/checkpoint-passes` (`lib/checkpointPasses.js`) reads Supabase per request and stores nothing on the host: `{ data, online }`, passes since the gun only, bibs matched against the whole event's participants (a bib of the run's category gets its `participantId`, a bib of another category is dropped, a bib nobody wears is kept with `participantId: null`). Only `source = 'manual'` entries go to `checkpoint_passes`; an `rfid` entry at such a checkpoint still goes to `checkpoint_observations`. `{ data, online, enabled }`: `enabled` is true when an every-pass checkpoint applies to the run's category (even with no passes or no gun yet; computed from the local DB, so it holds offline). `TeamLapsPanel` polls it every 5 s: when `enabled`, „Strumień” has a „Wolontariusz” column and pairs each antenna/baton lap with the volunteer's pass (`pairLapsWithPasses` in `frontend/src/lib/manualPasses.js`: same team, at most 30 s apart, nearest first, each lap and pass once; removed laps never pair; a pass with no known runner or team never pairs). One row per pair, the newest first: Drużyna, Okr., Antena (lap time), Wolontariusz (pass time), Zawodnik. A row without a counterpart, or whose lap runner differs from the pass's runner, is amber with a tooltip („Brak wpisu wolontariusza”, „Wolontariusz zapisał przejście, antena nie policzyła okrążenia”, „Wolontariusz: #bib nazwisko”); a pass-only row has no lap actions. Without `enabled` the stream is the laps alone. „Biegacze” shows „N okr. · M wolontariusz” and the pass times, and „wolontariusz: brak połączenia” offline (an `online: false` answer carries no passes, so the panel keeps the last online answer's, `keepLastOnline`). **Nothing counts a lap or changes a result from it, and it is not on the public results.** The Supabase migration must be applied before a host running this code pushes `checkpoints`, or its batch is refused (as for `lap_rssi_cdbm`).
- **Baton (every `relay_free` category; `batonRelay.js` + `crossingDetector.js`).** Each team hands over a tagged baton. `categories.team_lap_source` is deprecated and never read: it stays in both databases (default `'runner'`) only because hosts on older code push `categories` with it, so do not drop it; `PATCH /api/categories/:id` ignores `teamLapSource` like any unknown field. `team_batons` (`event_id`, `team_id`, `epc`; the row id IS the team id, like `host_teams`, so two hosts setting one team's baton write one row; one team per tag: `UNIQUE (event_id, epc) DEFERRABLE INITIALLY DEFERRED`, checked at commit, NULLs distinct; Drizzle cannot express DEFERRABLE, so it lives in the SQL only) is event config, pushed and pulled like `host_teams`. Two teams' tags swapped in one cycle apply: the push sends them in one batch, and configSync pulls each event's `team_batons` rows in one transaction (falling back to row by row when the commit fails, e.g. on a locally dirty row); a push still refused on the tag falls back to one row at a time (`PER_ROW_FALLBACK` in `supabase.js`), so one conflicting row stays dirty without blocking the rest; removing a baton sets `epc` to NULL, a row is never deleted (a DELETE would not reach the other hosts). **Only the baton's pass closes a team lap.** Runner tags never close a lap: they only **attribute** it and raise **candidates**, both from **strong reads** (≥ −70 dBm, `STRONG_READ_CDBM`: the runner is AT the line). The runner of a lap (`lapRunner`) was strongly heard at the handover it started from (8 s before that pass's first read to 4 s after the baton left; no condition at the gun), strongly heard at this handover (7 s before its first read until it closes), and **not** strongly heard during the lap (12 s after the departure to 9 s before the arrival), so a waiting changeover or somebody standing at the gate (the speaker on 2026-12-06) never gets it; the previous runner is left out unless alone; the member who left with the baton (`departingCarrier`: the only one whose last strong read, else last read, came within 4 s of the baton's when it left the antenna's range after the gun or a counted lap) wins a tie; a tie stays with no runner and gets the other tied member once the baton next leaves (`narrowTie`: the detector updates `team_laps.participant_id`, synced like an edit, only while nobody assigned or reviewed it); nobody → no runner. A lap too short for the quiet stretch (under 10 s of it: the 2026-11-27 loop) falls back to bursts: the member whose from-the-course burst started closest to the baton's first read (7 s before to 5 s after, 1 s tie margin, `attributeLap`). A **candidate** (`team_laps.status = 'candidate'`, `isMissedLap`) is two members meeting at the line (strong within 3 s, one ≥ −65 dBm, one back from the course after the arrival silence) with no counted lap of the team (a baton lap, a lap added by hand or an approved candidate) within 30 s and at least the larger of `min_finish_seconds` and 0.6 × the team's median lap (before its first lap: `min_finish_seconds`) since its last counted lap or candidate; decided 31 s after the meeting (or when an open baton pass of the team closes, or at `stopRace`), timed at the meeting, never counted or ranked until the operator presses „Zalicz”; the next lap is attributed from it as from a handover. Replayed on the 2026-12-06 race (`crossingDetectorBatonReplay1206.test.js`, 1017 laps): 985 right, 22 with no runner, none wrong (live: 796 / 190 / 21), and exactly the 9 missed laps as candidates (live: 258). After Stop a race's reads are still written to `gate_events` for 2 min (`POST_STOP_AUDIT_MS`), counted nowhere. `team_laps` gained `status` (`counted` default | `candidate`), `reviewed_at` (a person looked at it) and a nullable `participant_id` (a baton lap nobody could be credited with), and a baton lap's source is `'baton'`. `GET /api/events/:eventId/team-batons` lists them and `PUT /api/events/:eventId/team-batons/:teamId` `{ epc }` sets one (`null` clears; refused for a tag held by a participant or another team's baton, `lib/teamBatons.js`); the detector reloads the batons on every change, including a change configSync pulls from another host. A tag newly mapped mid-race counts as read at that moment (it is usually scanned at the gate to assign it), so it closes no lap until it has been silent for the arrival silence. A baton's tag is refused for a runner too (`PATCH /api/participants/:id` 422 „Ten tag ma pałka drużyny.”); a clash that arrived through sync shows in the Zespoły tab and in RaceControl. `PATCH /api/team-laps/:id` also takes `status` (`'counted'` approves a candidate), `reviewed` (a boolean, else 400) and `participantId: null` (the lap keeps its team and has no runner). A team without a baton gets only candidates; Zespoły shows „brak pałki” and RaceControl „Brak pałki: …” for it. Admin: the „Zespoły” tab of the event (`TeamsTab`: team number 1..N across the relay categories in registration order (earliest member `createdAt`, never the label, which arrives late or not at all offline), the number the baton gets; team, captain, members, baton tag; a team expands to its members, editable in place (bib, name, phone) with a check-in per person, and „Zamelduj drużynę” checks in every member not yet confirmed (`lib/teamCheckin.js`: a dialog only for a T-shirt or a minor's documents, never a member marked „Nie startuje”); „Lista drużyn” opens the office printout and „Kartki dla kapitanów” one cut-out card per team with the baton number and every member's bib, both in `lib/teamRosterPrint.js`, printed by the browser so Polish letters need no embedded font; the captain is the participant whose `registration_id` is Supabase's `teams.captain_registration_id`, from `GET /api/events/:eventId/team-captains` per request, `{}` offline or for a host team) and `TeamLapsPanel` (views „Drużyny”, „Biegacze”, „Strumień”: every team's laps in one list, newest first; removed laps hidden until „Odrzucone (N)”; Wyniki folds `relay_free` categories out of „Przegląd trasy”, where every runner read as DNS, behind „Statusy zawodników sztafety (DSQ, DNF)”), which shows candidates and unattributed laps for review (Zalicz, Zatwierdź, Odrzuć, assign a runner; an approved lap with no runner leaves „Do decyzji”, removing a counted lap asks first). Two candidates of a team close together (a candidate and a lap added by hand, or a host restart) may be one lap: a candidate within `min_finish_seconds` (60 s without it) of another lap of the team reads „to samo okrążenie?”, and „Zalicz” offers to reject the other candidates, named, after a confirmation. **A missed baton read with no strong meeting at the line raises no candidate** (a chip read weakly or not at all), so the lap is folded into the next one: a counted lap more than 1.7 x the team's median counted lap time (at least 3 counted laps, `possiblyMissedLaps` in `frontend/src/lib/teamLapReview.js`) reads „możliwe pominięte okrążenie” and waits in „Do decyzji” until approved (Zatwierdź); the operator adds the missing lap with „+ Okrążenie”. **A host restarted mid-race can count one extra lap for a baton left at the antenna**: the operator removes it in the panel. **A host updated mid-race from code that counted runner passes switches the race in progress to baton-only**: do not update a host during a race. `backend/test/crossingDetectorBatonReplay.test.js` replays the 2026-11-22 desk test (every read of two baton teams, mock timers) and checks every lap's runner and peak against the operator's record; `crossingDetectorBatonReplay1127.test.js` replays the 2026-11-27 test (37 laps of a short loop), where weak reads of a baton leaving the gate broke its arrival silence and lost 7 laps until `lap_rssi_cdbm` was set; `crossingDetectorBatonReplay1204.test.js` the 2026-12-04 test, where a teammate walking up to the gate for the first time tied with the runner bringing the baton until the departing runner was remembered. Migrations `0045_relay_baton.sql` and `20261121150000_relay_baton.sql`: the Supabase one must be applied before any host with this code pushes, or its pushes of `team_batons` and the new `team_laps` columns are refused. The same holds for `0046_lap_rssi.sql` / `20261129150000_lap_rssi.sql` (`events.lap_rssi_cdbm`): a host pushing `events` with that column before the release has its batch refused. Why the baton, known limits, the operator panel and the race-day checklist: [docs/relay-timing.md](docs/relay-timing.md).
- **Race day (watching a relay live, choosing the lap threshold, the post-race attribution audit, the results e-mail):** invoke the `race-day-relay` skill (`.claude/skills/race-day-relay/SKILL.md`); its scripts are in `backend/scripts/race-day/`.
- `'relay'` (fixed order, set by the operator): leg k>1 starts at leg k-1's confirmed finish
  (`startTimeSource = 'handover'`); until then its reads are audited and otherwise ignored, it is
  skipped by gun-time backfill, and its `min_finish_seconds` counts from the handover. A team with
  a missing or repeated leg gets no chain and is timed as individuals (logged). A missed leg finish
  stalls the chain until an operator assigns a start (`assign-gun-start` releases the waiting leg).

Configurable per event (stored in `events` table):
- `rssi_threshold`: default `-9000` cdbm (was `-6500` until 2026-10-15, `-5000` before 2026-08-17), below anything the R700 reports, so every read is followed. The **tracking floor**: reads weaker than it are ignored and not persisted to `gate_events`. Raw `rfid:raw` broadcast is unaffected. Peak-of-pass timing on both gates is what makes a missing floor safe: a weak read can no longer set a time. Events created before the change keep their stored value, so check it before a race: Wilczy Półmaraton 2026 still had `-5000`, which would have timed almost nobody.
- `confirm_rssi_cdbm`: **NULL by default = disabled.** The **crossing bar**: when set, the PEAK of a start or finish pass must reach it, or the pass is dropped. It is the per-event answer to a tag heard from far away (a runner on a stretch of course near the gate, a bib in a bag by the tent) becoming a crossing. `stopRace`'s pending flush applies the same bar. It stays off by default because a runner 5 m before the antennas reads −70…−77 dBm (measured 2026-10-15), so a bar near the old floor drops real passes.

  **Set it only after measuring a separation at your gate.** Measured at the 2026-08-07 race: runners who physically passed *right next to the antenna* peaked at **−62…−64,5 dBm**, while others on the same pass peaked at −32 dBm. That **~32 dB spread between identical passes** is almost certainly tag orientation/placement (900 MHz is heavily absorbed by the body; a bib worn flat and forward vs. curled or against skin easily accounts for 20–30 dB), possibly antenna coverage nulls. **No threshold fixes that**; it can only choose whom to lose. Widen the gap with geometry instead: narrow the lane, bring runners within ~1.5 m of the antenna.

  Diagnose weak runners per antenna:
  ```sql
  SELECT p.bib_number, p.last_name, ge.antenna_port,
         count(*) AS pings, min(ge.rssi_cdbm) AS worst, max(ge.rssi_cdbm) AS best
  FROM gate_events ge JOIN participants p ON p.rfid_epc = ge.epc
  WHERE ge.race_run_id = '<RACE_RUN_ID>'
  GROUP BY 1,2,3 ORDER BY best ASC;
  ```
  Weak runners clustered on one port → antenna problem. Spread across all ports → tag/bib problem. `gate_crossings.peak_rssi_cdbm` records each confirmed crossing's peak, so low-confidence crossings can be reviewed **after** a race.
- `gone_window_seconds`: default `3` s. The silence that closes a START pass. The finish does not use it
- `min_finish_seconds`: default `300` s (was `30`). Reads within this window after the gun never open a finish pass. With no floor a runner leaving the shared start/finish gate stays audible for well over 30 s; lower it only for short test loops. In a relay in any order it is also the shortest gap between two laps of one team
- `lap_arrival_silence_seconds`: default `15` s (a fixed 60 s before). Relay in any order only: a read closes a team lap only when that tag was unheard this long, so a teammate standing in the changeover zone (read continuously) never closes one. Keep it below the time the fastest runner spends out of antenna range on one lap
- `lap_rssi_cdbm`: **NULL by default = off.** Relay in any order only („Próg okrążenia”): a read weaker than it is stored in `gate_events` and broadcast, and ignored by the lap logic (baton silence, baton passes, runner bursts). A runner leaving with the baton is heard for a few metres at −75…−81 dBm, which broke the baton's arrival silence on 2026-11-27 (7 of 37 laps lost); −7200 counted all of them. Unlike raising `rssi_threshold`, nothing is lost from `gate_events`. The cost: a baton lying a few metres away, heard only below the threshold, counts as away, and an occasional stronger read opens a lap („bez biegacza”) about every `min_finish_seconds`; keep idle batons more than about 6 m from the antenna (docs/relay-timing.md). **Measure it at the venue during the warm-up** (weakest baton peak at a handover vs strongest baton read away from the line) and set it between: −7200 from the 2026-11-27 loop lost 7 handovers peaking at −7250…−7600 at the Szubin stadium on 2026-12-06, where no baton was ever heard away from a handover and −7800 counted them with nothing false
- `gun_backfill_seconds`: default `60` s — after this long from the gun, checked-in runners not read at the start line get gun time as their start (`startTimeSource='gun'`, `startTimeTrigger='auto_backfill'`) so their next crossing counts as a finish. A runner with no check-in never gets gun time, from this timer or from the finish-crossing fallback, so stopping the race leaves them DNS rather than DNF. Check-ins are read when the gun time is assigned, not at race start, because a last-minute check-in reaches the local DB through `checkinSync` up to 30 s later
- `gun_backfill_enabled`: default `true` — set `false` to disable automatic gun-time backfill entirely: neither the timer nor the finish-crossing fallback assigns gun time, so start-less runners stay start-less until manual backfill (`POST /races/:id/assign-gun-start`, UI "Nadaj czas strzałki"). Runners read normally at start keep both netto (`duration_ms`) and brutto (`gun_duration_ms`)
- `fallback_seconds`: **unused** (column kept for compat): the old finish force-confirm timer
- `decline_threshold_cdbm`: **unused** (column kept for compat) — no reference anywhere in `crossingDetector.js`; it is PATCHable but does nothing. Use `confirm_rssi_cdbm` for strength gating.
- `rfid_mode`: `'single'` (default) or `'separate'`
- `rfid_topic_main`: default `'leszyrun'`
- `rfid_topic_finish`: default `'leszyrun/finish'` (only used when `rfid_mode = 'separate'`)

**Chip vs volunteer finish: the chip decides, the admin view flags.** A checkpoint marked
`is_finish` ("Ręczna meta" in the checkpoint dialog) holds the volunteer's finish entries.
The live view (`Przegląd trasy`, `frontend/src/pages/Results.jsx`) highlights the finish
cell in amber when the chip finish and the volunteer entry differ by more than 60 s
(`FINISH_MISMATCH_MS` in `frontend/src/lib/volunteerFinish.js`), or when the volunteer saw a
runner the chip never finished. Clicking it opens the editor pre-filled with the volunteer's
time. Nothing changes a result automatically: the user chose to keep the chip on top and
review by hand. On 2026-08-07 five chip finishes came 1.4 to 15.5 min after the volunteer's
entry, read when the runners walked back past the gate; a volunteer normally types the bib
1 to 26 s after the chip.

**Chip tie: the admin view flags, a person orders.** Two finishers of one race run whose
chip finishes are less than 500 ms apart (`CHIP_TIE_MS` in `frontend/src/lib/chipTie.js`)
get a cyan finish cell in `Przegląd trasy` and a "Remisy chipowe" count in the header. The
chip cannot order them: each finish is its own tag's peak read, and a tag is read every 50
to 250 ms. At Wilczy Półmaraton 2026-10-17 bibs 203 and 201 finished 28 ms apart in that
order, while the photo and the volunteer had 201 first. The popover's "#N pierwsza" / "#N pierwszy" button
sets that runner's finish 1 ms before the group's earliest one, or re-saves it when that runner is
first already. Either save sets `manual_override`, and a group holding a manual finish is
no longer flagged.
"Zdjęcia" in the same popover opens the camera frames from 3 s before to 1 s after the
group's first chip finish (`TieFramesDialog`, the review panel's frames endpoint), on the
frame nearest it, with each frame's wall time against each runner's chip time. It appears
only where a `vision_sessions` row was recording at that moment, so only on the host that
ran the camera. The camera takes a frame every 200 ms, so a frame shows the order, not the
millisecond.

## Vision bib recognition (`vision/`)

A camera at the finish gate reads bib numbers from photographs, as a second
source for runners the chip missed. Phase 0 only: the goal is a measured read
rate, not a running system. Design:
`docs/superpowers/specs/2026-09-30-vision-bib-recognition-design.md`, plan:
`docs/superpowers/plans/2026-09-30-vision-bib-phase0.md`. Both paths are
gitignored, so specs and plans here are never committed and never get a pull
request.

**What it is.** A second source at the finish gate. It never outranks a chip
read, and it is not a photo finish. The timestamp target is 0.5 s.

**Time source precedence: chip, then camera, then volunteer.** Sources never
cancel each other. Each keeps its own value and the displayed result is
derived, so changing the precedence later re-derives correctly instead of
discovering the old value is gone. Precedence applies only where two sources
both hold a value for the same runner: a volunteer entry with no camera
sighting is never touched, because a bib under a zipped jacket is invisible to
the camera and obvious to a person.

**A sighting auto-applies only into an empty chip slot.** Where a chip time
exists the sighting is stored for the record and never offered. Where none
exists it applies, including over a volunteer time, and one click in the admin
screen switches back. None of that is built yet; it is Plan 2, and only if
phase 0 passes.

**`vision/` is Python.** Second carve-out from the JavaScript-only rule after
`enricher/`, because `picamera2` and the recognition runtimes are Python only.
Anything touching a database stays Node.

**Nothing in `vision/` reaches the network or a database.** Photographs never
leave the machine that captured them. No Supabase client, no cloud, no
processor, no cross-border transfer. That property is most of why the data
protection position is defensible, so keep it even when it is inconvenient.
**The transport out is a file, and only a file:** `read_queue.py` appends to
`sightings.jsonl`, writes bib crops and rewrites `health.json`; the Fastify
backend on the same Pi tails those and owns every database write. If you ever
need the camera to tell the app something new, add a field to that log — do
not give Python a socket.
The one file going the other way is `recording.json` in the queue directory,
which the backend writes and capture only reads.
Clauses for the regulamin, the privacy policy and the ROPA are drafted in
[docs/gdpr/vision-bib-recognition-klauzule.md](docs/gdpr/vision-bib-recognition-klauzule.md).
The basis is contract performance, not consent, and the system reads numbers,
never faces.

**The digit recognizer trains on synthetic renders**, generated by
`vision/synth/render.py` from the real bib design using the bundled
`fonts/BarlowCondensed-ExtraBold.ttf`.

**The torso reader (`vision/torso.py`) trains on real race photographs, with
runners held out.** It reads the number from the torso band of each person
box, without locating the bib first, because a block about 30 px tall is too
small for the colour locator: at Wilczy Półmaraton 2026-10-17 the old path
read 3 of 196 finishers. `scripts/train_torso_reader.py` trains it on torso
crops labelled by reading the bibs and checked against the chip roster, plus
bibs pasted onto spectators by `vision/synth/paste.py`. Runners are split by
bib number and the held-out share never reaches training. Quote read rate,
wrong reads and spectator false reads from held-out runners only; a figure
from runners the model trained on proves nothing. The labels, crops and
weights stay next to the frames and out of git, because they come from
photographs of people. `VISION_TORSO_MODEL` points at the weights, several
files separated by `:` are averaged (each on one thread); without
them the pipeline runs the colour locator alone. `read_people()` in
`vision/pipeline.py` combines the two readers: the colour locator's read
counts only for a block no bigger than the person, two different numbers
refuse the person, one number read in two boxes of a frame stays with the
surer box (a runner's torso crop can hold the neighbour's bib), and "no bib"
from the torso reader votes against a number in `Tracker`, but only within
`VOTE_WINDOW_FRAMES` (10) of that number's reads, so a runner who walks
through a spectator's track keeps the number. The person detector runs at a
0.3 floor (`PERSON_CONFIDENCE`), and the colour locator only on people at
least 0.46 of the frame tall, the smallest that can carry a block it reads;
on every box it made a frame half as slow again. `Tracker` pairs boxes with
tracks best overlap first across the whole frame, and never joins boxes whose
heights differ by more than 1.5x (`MAX_HEIGHT_RATIO`): a runner passing in
front of a spectator standing further back is a different person. Predicting
each runner's motion was tried and lost as many finishers as it found. A box
no track matched by overlap still continues an unclaimed track seen in the
previous frame when it is up to 2x taller and holds 70 percent of that
track's last box (`APPROACH_*`): a runner closing on the camera outgrows the
overlap test, and the one-frame fragment's misread (12 for 112) stood alone.
On the 2026-10-17 replay this removed 3 of 5 misreads and lost no finisher;
0.65 lost bib 39 and 0.75 kept a misread, so re-measure before moving it.
Replayed on 2026-10-17 this reads 147 of 196 finishers with 4 confident
misreads.

**Phase 0 is a gate.** `scripts/measure_read_rate.py` prints read rate, wrong
rate and spurious count. Judge the wrong rate first: a missed runner leaves a
gap a person fills, while a wrong number gives somebody else's time to a
runner and nobody notices.

**Pinned dependencies with reasons, per platform.** On macOS
`mediapipe==0.10.21`, because 1.0.x aborts on macOS arm64 asking for a Metal
service that is not there, and `numpy<2` follows. On the Pi the reverse:
0.10.21 has no linux-aarch64 wheel and Python 3.13 has no numpy<2 wheel, so
Linux gets `mediapipe>=1.0` on the apt numpy 2 (plus `libgles2` from apt).
`opencv<5` holds on both. Do not trust OpenCV's `minAreaRect` angle
convention: 4.11 reports an untilted block at +90 and 4.14 at -90, which is
why `_upright()` in `locate.py` folds the correction into [-90, 90). Folding
loses which way up the bib is, so `bib_orientation()` reads it from the
banners: the header lettering is taller than the footer's. A turned crop
needs both banners in view, and a number that is a different bib upside
down (6/9, 16/91) is refused when neither proves the orientation. `torch` is in an optional
`[train]` extra: training runs on a workstation, the Pi only needs
`onnxruntime`.

**The camera audit tab** (`Audyt kamery` on the event page,
`frontend/src/components/VisionAudit/`) is the operator's answer to "is the
camera connected and reading". It works with **no race run started**, like the
RFID reader dashboard, because checking the camera happens before the race.
Design: `docs/superpowers/specs/2026-10-03-vision-audit-tab-design.md`.

- `vision/scripts/read_queue.py` — the long-running reader. Drains the frame
  queue, reuses `Tracker` unchanged (so the tab cannot flatter the pipeline),
  and emits one JSONL line per closed track plus a bib crop. Each line lists
  the sensor timestamps of every frame in the pass (`frame_ts`, stored in
  `vision_sightings.frame_ts`), which is what lets the full-frame view step
  through the whole pass. The Pi 5 has no
  accelerator and reads about 8 frames a second, so capture is pinned to
  `--fps 6` and the reader skips frames more than `--max-lag-s 3` behind the
  newest (moved to `done/` unread, kept on disk). Before both existed the
  reader ran at a 3 fps throttle against a 13 fps camera and fell four minutes
  behind in ten. It reads `--workers` frames at once (default 3) and
  commits them in order: one frame at a time used a single core and capped
  the reader at 5 fps with the CPU 86 percent idle; three measured 15.
  `reader_fps` in `health.json` is the MEASURED rate;
  `capacity_fps` is the flat-out one. The chip still times.
- The reader deletes the frames it read and found **nobody** in, once they are
  older than `VISION_KEEP_EMPTY_MIN` (default 10, `--keep-empty-min`), because
  an empty gate at 5 fps filled the SD card. `vision/vision/empty_frames.py`
  keeps everything else: every frame with a person (so every `frame_ts` of a
  pass, read or not), the empty frames within `MAX_GAP_FRAMES` of one, and
  every frame skipped for lag or torn. Judged-empty names go to
  `empty_frames.txt` in the queue, so a restart loses nothing, and
  `health.json` reports `empty_frames_deleted` / `empty_bytes_deleted`.
- `backend/src/vision/ingest.js` — tails the log from a **byte** cursor stored
  on the session, so a backend restart mid-race resumes exactly where it left
  off. `parseLog` never consumes past the last newline: a half-written line
  would otherwise become a second row with no bib, indistinguishable from a
  genuine unreadable runner. Each row stores its line's byte offset
  (`log_offset`), and that offset is the duplicate key: two passes can share
  a best frame and a time, and keyed on those, 188's read beside 171's was
  dropped at the 2026-10-17 race. Rows go in 1,000 at a time, because a whole
  race read at once passes PostgreSQL's 65,534-parameter limit.
- **Weryfikacja** (review) in the same tab lists every chip finisher the
  session did not read within 20 s of the chip time, leaving out DNS and DNF
  results, which keep a chip finish the operator has overruled
  (`GET /api/vision/sessions/:id/review`), shows the frames from 3 s before
  to 1 s after it, and stores a person's verdict in `vision_reviews`:
  `visible` (with the frame and the clicked point, a training label),
  `covered`, `no_front` or `absent`. Frames map to wall time through
  `vision_sessions.clock_offset`, never `session.json`, which capture
  rewrites on every start.
- Every row of `GET /api/vision/sessions/:id/sightings` carries `suspect`
  (`likelyMisread` in `backend/src/vision/review.js`), and `filter=suspect`
  lists only those: `{ reason: 'neighbour', bib }` when the read number has
  no chip finish within 20 s while a number one digit away finished within
  2 s, `{ reason: 'dns' }` when it belongs to a DNS runner. Every misread at
  the 2026-10-17 race was a real bib, so the roster match caught none; this
  flagged all five and nothing else among 313 reads. It only marks the row.
- `vision_sessions` / `vision_sightings` / `vision_reviews` are **device-local**, like
  `gate_crossings` — absent from `configSync.js`, no `trg_reset_synced_at_*`,
  never pushed. `race_run_id` is nullable by design.
- **It reports `recognitionRate`, never a read rate.** A read rate is measured
  against the numbers people actually wore and nothing here knows those.
  `rosterMatchRate` is the real quality signal available for free: a
  recognised number matching nobody in the race is almost always a misread.
- **Recording switch.** A race runs about three hours and the first runner
  arrives after about one, so the tab pauses and resumes recording.
  `PUT /api/vision/sessions/:id/recording` `{ recording }` writes
  `{"recording": false, "changed_at": …}` to `recording.json` in the queue
  directory (temp file + rename); `GET` reads that file, so the panel shows
  what capture sees. Capture checks it about once a second. Paused, the
  camera keeps running and `next_exposure` keeps adapting, but no frame is
  written. A missing or malformed file means record, on both sides: a
  forgotten pause loses runners, a forgotten resume only costs disk. The
  health verdict reads "Nagrywanie wstrzymane" instead of a dead camera.
- Retention is **30 days**, not 90: `backend/scripts/purge-vision-evidence.js`
  (cron 03:20, `scheduler/src/jobs/purgeVisionEvidence.js`) deletes the image
  files first and the rows second, so an interrupted run leaves rows pointing
  at missing files rather than orphaned photographs.
- The full-frame view shows a face and is behind an explicit click; the list
  shows only the digits-only crop. ROPA section 9 covers this. **The regulamin
  clauses in `docs/gdpr/vision-bib-recognition-klauzule.md` are still not
  adopted** — do not run the camera at a race whose regulamin omits them.

Install on the Pi: [vision/INSTALL-RASPBERRY-PI.md](vision/INSTALL-RASPBERRY-PI.md).
The camera is a **Camera Module 3, standard, never NoIR**. The locator finds the
bib by its olive colour, and a NoIR sensor renders that block dark purple, so
nothing is ever located. Capture defaults to the IMX708's native 2304x1296
mode with the lens held at 3 m (`--focus-m`), because autofocus hunts as
runners cross the frame. Exposure is adapted by capture itself
(`next_exposure`), not by libcamera's AE: gain first, the shutter only once
gain is at its ceiling and never past 3 ms, because a longer shutter smears
the digits. A fixed exposure left an overcast or indoor frame at a block
brightness of 20 of 255, where hue is noise and the locator finds nothing.
On a race Pi, capture and the reader run as systemd services
(`vision/systemd/`, settings in `/etc/default/leszyrun-vision`). Capture is
`Restart=on-failure`, never `always`: a run that ended on its time limit or on
the `--min-free-gb` margin (1 GB) must stay stopped, because frames with a person
in them are never deleted before the retention purge and the SD card also holds
the database.

## Calendar event status values (Supabase `calendar_events` table)

`pending` → `active` (admin approves via "Do przeglądu" tab)
`pending` → `rejected` (admin rejects — hidden forever, prevents scraper re-adding)

- Scraped events default to `pending` (Supabase column default)
- Manual events created via admin UI are set to `active` immediately
- Complete pending events dated today or later (`isReadyToAccept`, not snoozed, never a community submission, never a row a content filter such as `looksNonRunningSport` would drop) are approved automatically by `backend/scripts/run-auto-approve.js` after `run-publish` (rule in `backend/src/lib/autoApprove.js`, logged to `admin_actions` with `payload.auto`); incomplete ones stay for "Do przeglądu"
- Public kalendarz only shows `active` events
- Admin "Do przeglądu" tab shows `pending` events with OK/NIE/PÓŹNIEJ actions. PÓŹNIEJ (`PATCH /api/calendar-events/:id/snooze`) sets `snoozed_at`: the row stays `pending` and leaves the queue until `run-publish` or `enricher sync` fills a tracked field it lacked (`wakesSnoozed` in `backend/src/lib/calendarSnooze.js`, `wakes_snoozed` in `enricher/enricher/sync.py`; keep the two equal). „Odłożone” (`?status=pending&snoozed=1`) lists them, WRÓĆ (`PATCH …/:id/unsnooze`) puts one back. X in the other tabs is a reject too (`DELETE` sets `rejected`), never a delete. After each of these decisions a „COFNIJ” bar stays for 3 s (`UNDO_MS` in `frontend/src/lib/reviewUndo.js`): it undoes a snooze with unsnooze and the reverse, and an approval or rejection with `PATCH …/:id/revert { from, to }` (only active→pending, rejected→pending, rejected→active, applied only while the row still holds `from`, audited as `revert_calendar_event`)
- Dedup finds rejected events by `source + source_id` but skips updating them
- URL resolver and LLM enricher process both `active` and `pending` events

## Participant status values

`registered` → `checked_in` → `started` → `finished`
                                         → `dnf`    (manual)
`registered` / `checked_in`             → `dns`    (manual)
any                                      → `dsq`   (manual, requires `status_note`)

A `dns`, `dnf` or `dsq` result never gets a stored `position` or a place in the gender lists and CSV/PDF exports, even with a finish time (`UNRANKED` in `backend/src/lib/positions.js`). The public views do not read that column. `estimatePositions()` ranks by finish time and keeps these statuses out of the finished tier on its own, so the public places match the stored ones. On the public list DNF comes after everyone still in the race, DSQ after DNF, and DNS last with no place and no times (a DNS can hold a chip finish or a backfilled gun start, neither of which they ran). `position` is only recalculated by the host that made the edit, so a host on older code writes stale places into Supabase. That happened on 2026-10-17, when checkpoint1 ran code from before #272 and three DNS runners kept places 83, 84 and 118. Neither a chip finish nor a finish-time edit turns a `dsq` back into `finished`, and gun-time backfill skips a runner marked `dns`. Operators set these from the Status column of `Przegląd trasy`.

A runner who came but will not start, because they handed the bib back, gets **Nie startuje** in the NS column of the participants table before the race. That calls `POST /api/participants/:id/withdraw`, and `DELETE` on the same path undoes it. It sets `participants.withdrawn_at`, and race start seeds their result as `dns`. Both calls answer 409 once the runner has a result in a race run that was not cancelled: during the race, the status is changed in `Przegląd trasy`. The detector ignores every crossing of a runner whose result is `dns`, so a returned bib near the gate gives nobody a start or a finish. This also covers a DNS set in `Przegląd trasy`, which a chip start used to overwrite.

**`participants.removed_at`** is set only in Supabase (a runner removed from the online registration;
the row is kept, a bib or emoji is never reused). A host treats the runner as absent: no result row at race
start (`seedStatus` returns null), not in the detector start list (`startListFor`, at race start and when a
restarted host reloads its active races in `lib/reloadActiveRaces.js`), SMS lists, roster, audit,
gun-time backfill and manual `assign-gun-start` (reported in `skipped`), vision, checkpoint bib lookups or
`epcMap`; participant counts exclude them, and `POST`/`DELETE /participants/:id/withdraw` of one answer 409
(`PATCH /participants/:id` has no such guard). An event with `events.club_id`
set is a registration event (`isRegistrationEvent` in `backend/src/lib/registrationGuards.js`): deleting it,
its categories or its participants answers 409 locally. The Supabase trigger below is the authority.


## Race run lifecycle

- `pending` → `active` (on start) → `finished` or `cancelled`
- Multiple race_runs can exist per category (restarts create a new one)
- Previous runs are not deleted, just have status `cancelled`

**Wiping a test run's data** (`race_runs`, `results`, `gate_events`, `gate_crossings`)
is not one DELETE — every backend host has its own local Postgres and **deletes are
never propagated by the sync workers**, so the run must be removed on each host AND
Supabase or it reappears (and re-pushes). Invoke the `resetting-race-test-data` skill —
it covers host enumeration, the `gate_events` `SET NULL` orphan trap, and what must
survive (check-ins, participants, tag assignments, event config).

## Online race registration (Plan 1, foundation)

- **Delete refusal trigger** (`refuse_registration_event_deletes`, BEFORE DELETE) refuses deleting an event
  that has a `registration_settings` row and its `categories`, `participants`, `checkins`,
  `checkin_documents`, `checkpoints`, `race_runs` and `event_documents`. It also covers an old host's
  `syncDeleteEvent`. Deliberately unguarded: `checkpoint_categories` (`pushCheckpointLinks` replaces a
  checkpoint's links by delete + insert), `results`, `gate_crossings`, `checkpoint_observations` (resetting
  race data must keep working). `delete-club` answers 409 for a club owning a registration event and
  `merge_clubs` refuses a club that owns registration data.
- **`clubs.registration_enabled`** (default false). For a disabled club `accept-organizer-agreement`,
  `update-club-payout` and `get-club-payout` answer 404 (after the role check, so a non-member still gets 403
  and cannot tell a disabled club from an enabled one). `organizer-status` and `join-registration-waitlist`
  are deliberately not gated: they are how a disabled club learns its state and asks to be switched on. The
  public app shows the payout form ("Dane do wypłat") and the agreement only when `organizer-status` says
  `enabled: true` (`organizerFeaturesShown` in `public/src/lib/organizerGate.js`); a waitlisted or disabled
  club sees the waitlist copy only. The ZATYRANI club (slug `zatyrani`) is enabled by the migration. Enable or disable another club
  only through the `registration-operator` skill: one row filtered by id, after the operator's explicit
  confirmation, with an `admin_actions` audit row. Event authorization uses
  `registration_settings.club_id` (immutable by trigger), never `events.club_id`.
- **Operator tasks** (waitlist, status, enable/disable a club, new agreement version): invoke the `registration-operator` skill (`.claude/skills/registration-operator/SKILL.md`).
- **Organizer agreement.** The text is `public/src/legal/organizerAgreement.js` (draft in
  `docs/legal/zapisy/umowa-organizatora.md`); the version constant exists in two places,
  `ORGANIZER_AGREEMENT_VERSION` in `supabase/functions/_shared/organizer.js` and `version` in that file.
  Bump both: `public/tests/unit/agreementVersion.test.js` fails otherwise. Only the club `owner` accepts;
  a stale version answers 409. `organizer_agreements` is UNIQUE (club_id, version); a concurrent second
  accept gets the existing row. **A club that accepted ANY version has the agreement** (owner decision
  2026-11-25, agreement §13 ust. 6): a new version is an update plus an information e-mail, never a
  re-acceptance, and nothing (create, list, publish, the runner's competition change) checks the version.
  Only a newly enabled club accepts once, the current version. **Shipping a new version:** change the text
  in both files, bump `ORGANIZER_AGREEMENT_VERSION` (both places), rewrite `AGREEMENT_CHANGES` in
  `_shared/organizer.js` (Polish, what changed; `tests/registration/unit/agreementNotices.test.js` fails
  on an empty list), merge. The `registration-jobs` step `agreement_notices` then claims every enabled
  club whose newest accepted version is older (`claim_agreement_notices`, one `organizer_agreement_notices`
  row per club and version: club id and version only, no personal data, service-role only) and e-mails its
  active owner and admins „Zaktualizowaliśmy umowę organizatora” (version, the change list, the agreement
  page from `PUBLIC_SITE_URL`, the 7-day objection to lukasz@leszy.run), one e-mail per address, once per
  version; a failed send is alerted (`email_failed`, template `agreement_notice`), never resent.
  `organizer-status` returns `acceptedVersion` (newest accepted), `currentVersion` and `agreementChanges`;
  while they differ, „Wydarzenia” and the agreement page show the owner and admins the strip
  „Zaktualizowaliśmy umowę organizatora (wersja X) — zobacz zmiany” (`AgreementUpdateBanner.jsx`), and the
  owner's „Rozumiem” stores the current version through `accept-organizer-agreement`. Nothing is blocked.
  Since `2026-11-v5` the text has no `[DO UZUPEŁNIENIA]` or `[DO WERYFIKACJI]` markers left. The current
  version is `2026-11-v7`: §4 ust. 6 and §6 ust. 7–9 cover the competition change (the organizer's and,
  when the club allows it, the runner's), the automatic refund of a cheaper move's difference (never
  cancelling the entry), the online surcharge going to the organizer, and the runner's own data edit.
- **Organizer edge functions:** `organizer-status`, `join-registration-waitlist`,
  `accept-organizer-agreement`, `update-club-payout` (owner only; every field is optional, so the owner can save the details in parts; once the name and NIP are both saved, the name, NIP and KRS are locked, 409 `identity_locked`, because they name the party to the agreement and change only by hand; writes through the `save_club_payout`
  RPC, which takes a per-club advisory lock, updates the details and appends `club_payout_history` in one
  transaction), `get-club-payout` (owner full, admin masked IBAN, member 403).
- **Login refusal of a retired address** answers 403 `{ error: RETIRED_EMAIL_MESSAGE, code: 'email_retired' }`
  from both `auth-request-code` and `auth-verify-code` (`_shared/deletedEmails.js`). Code verification and
  session opening live in `_shared/verifyCode.js`; any form that logs a person in on the way must use it,
  not a copy.


## Supabase project

Project ID: `<your-supabase-project-id>`
Push is one-way: local PostgreSQL → Supabase (`src/sync/supabase.js`). Pull (Supabase →
local) is done by three sanctioned reverse-sync workers below, which together make event
**config + results two-way** across every device bound to the same Supabase project.
Sync is disabled when `SUPABASE_URL` env var is missing.

**Reverse sync — config + results (`src/sync/configSync.js`):** so an event created/edited
on one device (e.g. the Mac) appears automatically on every other device (e.g. a Pi acting
as a second backend). Polls Supabase every 30s and upserts these tables Supabase → local:
`events, categories, participants, host_teams, team_batons, checkpoints, race_runs, results, team_laps, event_documents`.
`checkpoint_categories` (which categories pass a checkpoint; none = all) has no id or
`synced_at`, so it rides on its checkpoint row (`src/sync/checkpointLinks.js`): a link change
dirties the checkpoint, the push replaces that checkpoint's link set in Supabase before marking
it synced, and the pull replaces a clean local checkpoint's set with the remote one.
Each pulled row is stamped `synced_at = now()` so the push worker never echoes it back (the
0010 trigger passes a `SET synced_at` change through instead of nulling it). The ON CONFLICT
update is guarded by `synced_at IS NOT NULL`, so a locally-dirty row (a pending local edit,
`synced_at` NULL) is NEVER clobbered — local push wins first, then re-pulls. Excludes
`checkpoint_observations` (already reverse-synced live via realtime in `supabase.js`) and
`gate_crossings` (raw/high-volume/device-local). **Deletes are NOT propagated** (additive/
update only) — a row deleted on one device lingers on the others until removed there. For the
same reason it **refuses to pull any `events` row whose name starts with `[e2e-test]`**, plus
everything descending from it: the edge-function suite seeds throwaway events in the same prod
Supabase project, they outlive the 30 s poll, and once pulled the suite's own cleanup can never
reach them again. Keep that marker in step with `E2E_MARKER` in `supabase/functions/tests/helpers.js`.
The realtime `checkpoint_observations` handler (`applyRemoteObservation` in `src/sync/realtimeObservations.js`)
follows the same refusal: it skips a row whose checkpoint is not on this host, and logs any error instead of
throwing. The release smoke test writes bib 902 to an `[e2e-test]` checkpoint, and before this the FK failure
was an unhandled rejection that exited every running backend on each release (2026-11-04).

**configSync host filter (online registration).** An event sold online has a `registration_settings`
row (Supabase-only). A host pulls an event only when that row is absent (every pre-registration event:
syncs as before) or `state <> 'draft'` AND `timing_mode = 'leszyrun'` (`hostSkipsEvent`). Drafts and
`external`/`none` events are refused, with the same cascade as `[e2e-test]` data: their categories,
participants, checkpoints, race_runs, results and event_documents are refused too. The refusal is
recomputed on every poll and never remembered, so a draft skipped on poll 1 is pulled on the poll after
it is published. Remote events are read first and `registration_settings` after them (`loadHostFilter`),
so an event the read sees already has its settings visible. If the settings read fails (`settingsFailed`,
logged as `[ConfigSync] registration_settings: …`), events already on this host keep syncing and unknown
events wait one poll; a half-read settings map is discarded, never used. If the events read itself fails,
the whole poll pulls nothing: a child row is never judged without a complete event decision. A host on code from before this
filter pulls drafts, so update every host before the first club event is created.


**Reverse sync — checkins (`src/sync/checkinSync.js`):** `checkins` and `checkin_documents`
flow Supabase → local. The public self-service check-in page writes them to Supabase through
the `self-checkin` edge function, never with the publishable key (see "Anon key lockdown" below). A reverse sync worker polls Supabase every 30s and pulls new/updated checkin rows
into local PostgreSQL. Admin check-in from the backend also writes to Supabase first (not
local), so all check-in data has a single source of truth in Supabase.

**Anon key lockdown (security review 2026-10-25, migration `20261030020000_anon_lockdown.sql`).**
The publishable key is in every browser, so whatever it may do, anyone may do. It reads, and
writes only through the check-in-PIN RPCs (`checkin_confirm` for the bib office). Every other
write a public page or a Pi makes goes through an edge function on the service role:
- `self-checkin` — the runner's check-in from the SMS link. The link carries `t`, an HMAC of the
  participant id under `event_secrets.checkin_link_key` (`backend/src/lib/checkinLink.js` builds
  it for the SMS, `_shared/checkinToken.js` checks it). A participant id alone is public
  (`participants_public`, `results`), so it is not a credential. It replaced
  `get_participant_for_checkin`, which handed anyone the phone and birth date of every
  participant, and the anon INSERT on `checkins`.
- `checkpoint-write` — volunteer entries, Pi agent passes and Pi heartbeats, authorised by the
  event's `checkpoint_pin`. The admin's volunteer link carries `&pin=`; the volunteer page moves
  it to localStorage and off the address bar, and asks for it when it is missing. The Pi agent
  sends the PIN it already stores for `checkpoint-roster` (`checkpoint-agent/src/edgeWriter.js`).
- Both event PINs go through `event_pin_ok(event, kind, pin)` in SQL: an advisory lock, a count
  of recent failures in `pin_attempts`, the compare and the record in one critical section, so
  parallel guesses cannot share a count (`_shared/pinGuard.js` calls it for the checkpoint PIN).
  Failures are counted per event, not per caller, because there is no caller identity a forger
  cannot change: 100 in 15 minutes lock that PIN for everyone. New PINs are 10 digits
  (`generatePin()`), which that rate never finds. A PIN function must never RAISE on a wrong PIN,
  or the rollback erases the recorded failure. A client holding a refused PIN must stop sending
  it, or it locks out everybody else: the Pi's `edgeWriter` stops until a different PIN is
  stored, and the volunteer page returns to the PIN pad with its entries still queued.
- A new table needs RLS on and `REVOKE ALL … FROM anon, authenticated` in the migration that
  creates it, then a GRANT and a policy only for what the public app reads. Six tables had RLS
  off with full anon CRUD (`event_partners` among them, the sponsor links on event pages).
- `event_partners` is read by anon and authenticated through a column grant (`id, event_id,
  name, logo_url, website_url, sort_order`) and the `Public partners` policy (`USING
  (is_public)`): `note`, `is_public` and `logo_path` are never theirs, and a hidden partner's row
  is invisible (migration `20261109200000_event_partners_unified.sql`). Selecting any other
  column as anon is an error, so `readPublicPartners()` names them exactly. Bucket
  `partner-logos` is public but has no client policies: an object is served by its URL, and
  nobody can list the bucket and find a hidden partner's logo.
- Views too: `anon` and `authenticated` hold only SELECT on a view (`20261030200000_revoke_client_view_writes.sql`). A simple view is automatically updatable and runs as `postgres`, which bypasses RLS, so `UPDATE participants_public` as anon changed `participants`. The migration also revokes INSERT, UPDATE, DELETE, REFERENCES and TRIGGER from the `postgres` default privileges, which have one class for tables and views: a new table that clients must write needs an explicit GRANT.

**Supabase-only tables** (no Drizzle schema, no local migration — a committed `supabase/migrations/` file, deployed by the CI pipeline on merge; see [docs/supabase-release-runbook.md](docs/supabase-release-runbook.md)):
- `event_secrets` — per-event check-in PINs
- `calendar_events` — aggregated race calendar from scrapers + manual entry
- `geocode_cache` — Nominatim geocoding results cache
- `url_suggestions` — Brave Search URL candidates pending admin review
- `event_favorites` — user star/follow shortlist (service-role only, written via `toggle-favorite` edge function)
- `event_notifications` — event-level notification log. Only `registration_opened` is stored now, by a `calendar_events` trigger; UNIQUE(event_id, type). **`deadline_soon` is DERIVED at read time** (`supabase/functions/_shared/deadlineSoon.js`, shared by `get-notifications` and the weekly digest so the badge and the email agree). Storing it could not work: the unique constraint means the fact fires once per event, and every reader drops notifications older than the user's star, so the single row was invisible to everyone who starred the race afterwards — which is precisely the person who needs the warning. `run-deadline-notifications.js` and its 08:30 cron are retired; old `deadline_soon` rows are ignored. No `cancelled` type — cancellation alerts were intentionally dropped (we can't promise them; cancellation data depends on organizers reporting it).
- `event_results_summary` — read-only view aggregating per-event stats (participants, finishers, timed distances, fastest finisher) for past-event public pages; only `participants` + `distances` are currently surfaced. Created via a committed migration (deployed by the CI pipeline).
- `event_category_best_times` — read-only view: best finish time per event × timed category × gender (`M`/`K` only; non-cancelled runs, untimed categories excluded). Feeds the past-event "Najlepsze czasy" table. Created via a committed migration (deployed by the CI pipeline).
- `club_membership_log` — append-only club membership history (joined/left/removed/role_changed), written by the club edge functions; covered by export-my-data / delete-my-account (see GDPR section)
- `prepublish_verdicts` — what the pre-publish review proved about one field of one event (`absent-at-source` / `needs-human`), one row per source+source_id+field. Read by the review step to skip settled fields and by `GET /api/calendar-events` to explain blank columns in the admin queue.
- `deleted_email_hashes` — SHA-256 of every deleted account's address, so the address cannot be re-registered. Holds no plaintext.
- `club_slug_history` — former club slugs (old_slug → club_id) backing get-club's slug fallback. **Renaming a club's slug is no longer possible** (`update-club` returns 409, the field is read-only in Ustawienia) — for the same reason usernames cannot be renamed: it repoints every published link and parks the old address forever. The table stays because it still resolves the renames that already happened, and `create-club`'s `uniqueSlug` must keep refusing to reissue a parked slug. Someone who needs a different address writes in.
- `registration_waitlist` — one row per club that asked to be switched on (`club_id` primary key); joining sends one operator email.
- `organizer_agreements` — one row per accepted agreement (club, version, accepting user, ip, user agent).
- `club_payout_details` / `club_payout_history` — a club's IBAN and NIP, and every change to them; every detail column is nullable (saved in parts); written only by the `save_club_payout` RPC (SECURITY DEFINER, service_role).
- `registration_settings` — per-event online registration settings (`club_id` immutable, `state`, `timing_mode`); read by configSync's host filter.
- `organizer_actions` — append-only audit of organizer writes (see GDPR section). All six tables: RLS on, `REVOKE ALL … FROM anon, authenticated`.
- `checkpoint_passes` — every volunteer entry at a checkpoint with `record_every_pass` (relay manual pass log, see Team categories); service-role only, written by `checkpoint-write`, read per request by the host's `/api/races/:raceRunId/checkpoint-passes`.

## Race registration (Plans 1–4)

Organizers create and publish a registration event in the public app; runners register free of charge, or pay through dpay (Plan 3). **`PAID_REGISTRATION_ENABLED` in `_shared/registration/flags.js` is `true`**: a paid event publishes once it has a payout account, and every money feature is live. `MONEY_FEATURES_FLAG` in `public/src/lib/moneyFeatures.js` must equal it (`public/tests/unit/moneyFeatures.test.js`). Production needs the `DPAY_*`, `PUBLIC_SITE_URL`, `PIPELINE_ALERT_EMAIL`, `REGISTRATION_JOBS_SECRET`, `REGISTRATION_WATCHDOG_SECRET` and `SENDGRID_WEBHOOK_PUBLIC_KEY` function secrets, SendGrid's Event Webhook, the Vault secrets and all five registration cron jobs active (below and [docs/supabase-release-runbook.md](docs/supabase-release-runbook.md)). Design and rulings: the plan ledgers under `.superpowers/sdd/` (P2-R1…, P3-R1…, D3-1…); scenario matrix: [docs/registration/scenario-matrix.md](docs/registration/scenario-matrix.md), every row names its passing test.

- **Tables** (Supabase-only plus the display rows below): `registration_settings` (state `draft`/`published`, slug, window, `contact_email`, `regulamin_version`, `description`, `charity_url`), `competitions`, `competition_prices`/`price_tiers`, `age_groups`, `kids_groups`, `office_hours`, `event_consents`, `registrations`, `consent_acceptances`, `registration_waitlist`, `registration_pending_changes`, `registration_uploads`, `organizer_agreements`, `organizer_actions`, `organizer_messages`, `club_payout_details`/`club_payout_history`, and for payments `orders`, `order_lines`, `payment_attempts`, `payment_events`, `refunds`, `operator_alerts`, `event_payout_details`/`event_payout_history`, `registration_job_heartbeats`, and for a competition change `registration_changes` (audit of runner actions), and `email_delivery_events` (what SendGrid reported about a registration mail). New columns: `orders.kind` (`registration` | `surcharge`) with `surcharge_registration_id` / `surcharge_from_category_id` / `surcharge_to_category_id` / `surcharge_list_price` / `surcharge_price`, `order_lines.kind = 'surcharge'`, `refunds.change_to_category_id`, `registration_settings.runner_competition_change` / `runner_data_edit`. All are service-role only (`REVOKE` from `anon`/`authenticated`); every read and write goes through an edge function or a SECURITY DEFINER RPC.
- **RPCs:** `create_registration_event`, `save_registration_section` / `stage_registration_section` (draft writes, published stages), `publish_registration_event`, `publish_registration_changes`, `claim_competition_slots`, `register_free`, `registration_public` / `registration_raw` (read models), `purge_registration_contact_data`; for Plan 4's consent requests `issue_consent_request`, `rotate_consent_request`, `accept_consent_request`, `mark_consent_office`, `claim_consent_reminders`, `claim_consent_resends`, `consent_requests_missing`, `consent_issue_failed` and `release_throttle_slot`. Edge functions: `create-registration-event`, `save-registration-section`, `upload-registration-file`, `publish-registration-event` (actions `publish`, `preview_changes`, `publish_changes`, `discard_changes`), `get-registration-event`, `preview-registration-event`, `register-free`, `list-event-registrations`, `my-event-registrations`, `organizer-status`, `accept-organizer-agreement`, `join-registration-waitlist`, `list-club-registration-events`.
- **`create_registration_event` sets `rssi_threshold = -9000` and `min_finish_seconds = 300` explicitly** (P2-R1): the column defaults are not trusted for a race the timing host will run.
- **Public read model: `GET /api/event?slug=<slug>`** (`public/api/event.js`), a Vercel Function that returns `registration_public()` with a `version` hash, cached by the CDN like `/api/results`. A bad slug is 400, a draft or unknown slug 404. The public page never queries Supabase per viewer.
- **`@registration` Vite alias** points at `supabase/functions/_shared/registration/` (ages, dates, GPX, slug, checklist, change diff, sections). The same plain-JS modules run in the edge functions, the browser and the tests, so a rule exists once. It is a Vite alias only: a Vercel Function (`public/api/*`) must import by relative path.
- **Ownership rule: the `events` and `categories` display fields (name, date, location, slug, club, category names/slugs) are written only at publish** (`publish_registration_event`, `publish_registration_changes`). Before that the `events` row is `Szkic`/`szkic-<id>`, private. Sections save into `registration_settings` and its child tables; a published event stages edits in `registration_pending_changes` and nothing live changes until „Opublikuj zmiany”. The timing host pulls an event only once it is published and its `timing_mode` is `leszyrun` (`configSync.js`).
- **Post-publish locks** (`registration_check_locks`, mirrored in the checklist): a competition **can never be deleted after publish, only hidden** (`hidden_at`); hiding one, or changing its type or price or the pricing mode, while it is in use (`registration_competition_in_use`: confirmed `taken > 0` or a live order awaiting payment) is 409 `competition_locked` / `price_locked`; a limit cannot go below `taken` (confirmed entries; pending orders hold none, P3-R15); the club, slug and `timing_mode` cannot change; the registration window must stay valid and close no later than the end of race day (Warsaw, `closes_at <= event_date + 1`); **a custom consent somebody accepted can be neither deleted nor retyped** (409 `consent_locked`, P2-R30), because `consent_acceptances` stores only the consent id, so new wording is a new consent. The wizard shows such a consent read-only (`accepted` in `get-registration-event`, owner/admin only). A hidden competition is absent from `/api/event`, the form and `register_free`, and counts nowhere.
- **Publishing changes:** `preview_changes` returns the diff, the recipient count and the staged `updatedAt`. `publish_changes` with a stale `expectedUpdatedAt` answers 409 `changed`, applies nothing and sends no mail. The change notice to registered runners is opt-in (unchecked) and throttled per event (429 `notice_throttled`).
- **`registration_settings.description` and `charity_url`** (migration `20261104100000`) are basics fields like the rest: saved in a draft, staged after publish (diff rows „Opis wydarzenia”, „Strona celu”), served by `registration_raw` / `/api/event` as `description` and `charityUrl`. The description is plain text up to 5000 characters: RA1 renders it as text with its line breaks and turns only bare http(s) addresses into links (`public/src/lib/linkify.js`), never HTML. `charity_url` is http(s) only (`rules.webUrl` in `sections.js` and a column CHECK) and, on a charity event only, links the cause's name in RA1's „Cel charytatywny” panel (a heart, a rose left edge); a link with no cause name blocks publish (checklist `charity_goal`). A taken slug is reported on Podstawy by the step's autosave (422 `fields.slug` „Ten adres jest już zajęty.”), before publish; publish re-checks it.
- **`registration_settings.website_url`** (migration `20261106100000`) is the event's own page: a basics field like `charity_url`, with the same http(s) rule and CHECK, staged after publish (diff row „Strona wydarzenia”), served as `websiteUrl`. RA1 shows it under „O wydarzeniu” as „Więcej informacji: <address>”, on any event, not only a charity one.
- **„Organizator” on RA1** (migration `20261120200000`): `registration_raw`'s `club` is `{ name, legalName, logoUrl, websiteUrl, contactPhone }` (never the club's `contact_email`), the legal name from `club_payout_details.legal_name` (else the club name, also in the runner data information) and `clubs.website_url`, the club's own site set in Ustawienia („Strona klubu”, http(s) only: CHECK + `clubWebsite()` in `_shared/clubFields.js`), and the club's public `contact_email` / `contact_phone` from the same form (`clubContactEmail()` / `clubContactPhone()`, the registration e-mail and phone rules). „Kontakt z organizatorem” shows the event's `contact_email` (required) and its phone: `registration_settings.contact_phone` (a basics field, optional, staged after publish, diff row „Telefon kontaktowy”), else the club's `contact_phone`; a club with several events may have a different person on each. The club's e-mail is only offered in Podstawy („Wpisz e-mail klubu”, `get-registration-event`'s `clubContact`), never filled in by itself (P2-R19). Never the NIP, KRS, address or IBAN (W-19b). Club logos render through `ClubLogoTile` (`object-contain` on white), never cropped.
- **The poster** (`poster_upload_id`, served as `posterUrl`) shows in RA1's „O wydarzeniu”, right of the text (above it on a phone), linking to the full image. It is not the link-preview image: Facebook gets the generated `api/event-og` card. **The organizer preview builds its raw with `previewRaw()`** (`eventPageModel.js`: `mergePending`, then `withFileUrls`), as `/api/event` does. Without `withFileUrls` the preview showed no regulamin PDF, GPX, extra images or poster while the published page did.
- **`registration_settings.charity_percent`** (migration `20261107120000`): „Jaki procent dochodu trafia na cel?” on Podstawy, an optional whole number 1..100 (`rules.int` in `sections.js` and a column CHECK), staged after publish (diff row „Procent dochodu na cel”), served as `charityPercent`. RA1's „Cel charytatywny” panel reads „N% dochodu trafia na: <cel>” on a charity event, and RA4's donation chips („Dodatkowa darowizna na cel”, 0 / +5 / +10 zł / inna) start their note with „N% dochodu z zawodów trafia na ten cel.”; blank says nothing, so the page never claims a share the organizer did not state.
- **`extras.description`** (migration `20261109100000`): „Opis (opcjonalnie)” on each extra in Dodatki, optional plain text up to 500 characters (`EXTRA_DESCRIPTION_MAX` in `sections.js` and a column CHECK), e.g. which part of a charity T-shirt's price pays for it. It travels with the extras list (staged after publish; a changed description is part of the „Dodatki” diff row) and is served as `extras[].description`; the runner reads it under the extra's name in the picker. RA1 (the event page) lists no extras: they are offered in the form only (user decision 2026-11-20). It is not money: no lock blocks it after a sale.
- **„Widoczność: Tylko przez link” (`registration_settings.listed`, migration `20261108100000`) publishes an event that no listing shows**: a basics field saved from the Publikacja step (staged after publish, diff row „Widoczność”; „Widoczność” in the published header opens it). `registration_write_public_rows` writes `events.visibility = 'unlisted'` instead of `'public'` and deletes the event's `calendar_events` row (an admin-rejected one stays rejected). Nothing that serves a page by its address reads `visibility` (RLS on `events` is `USING (true)`; `participants_public`, `start_list`, `/api/event`, `/api/results` and `hostSkipsEvent` ignore it), so the page, registration, payment, the start list and the results all work by link, while **every listing must filter `visibility = 'public'`** (Landing, Home, LeszyrunBanner, `publish-leszyrun-events.js`; `public/tests/unit/eventListing.test.js` counts them) and a new one must too. `/api/event` carries `listed`; RA1, Trasa, the results and the ordinary event page say noindex for an unlisted event (`public/src/lib/eventListing.js`). The organizer sees „UKRYTE — TYLKO PRZEZ LINK” in the wizard header and on the club's event list; the admin panel's visibility button is disabled for it.
- **„Moje zapisy” and auto-follow** (migration `20261110100000_registration_auto_follow.sql`). The trigger `registration_auto_follow` on `registrations` stars the event (`event_favorites` on its `source = 'leszyrun'` calendar row, `active` or `cancelled`) for `profile_id`, `registered_by_profile_id` and `guardian_profile_id` when an entry becomes `confirmed`, only on that transition, so an unstar sticks; an unlisted event has no calendar row and stars nothing; a failure is a WARNING and never rolls back the registration. The migration backfilled every entry already confirmed. `my-registrations` (session, 401 without) lists every published or closed event where the session bought a `pending`/`paid` order or is on a `confirmed`/`pending_payment` entry, shaped by `_shared/registration/myRegistrations.js` (upcoming soonest first, then past latest first); an entry an organizer transfer moved away is never shown to the old buyer (ruling N-1). The profile tab „Zapisy” (`/profil/zapisy`) and the account menu's „Moje zapisy” read it.
- **One e-mail rule: `isValidEmail` in `_shared/registration/emailAddress.js`** (runner, added adult, team member, a child's parent, buyer, `contact_email`, transfer invite and accept, organizer transfer, and login through `isLoginEmail`). It refuses two dots in a row, a leading or trailing dot, a domain label starting or ending with `-`, a TLD that is not two or more letters (or `xn--`), whitespace and `,()"\<>`. The old `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` accepted `x@gmail..com`, and a consent e-mail and both reminders went nowhere. Never add another e-mail regex. The forms use `EmailInput` (`public/src/components/registration/EmailInput.jsx`): after blur it shows `emailProblem()` and offers `suggestEmail()` („Czy chodziło o …?”) for a provider typo; the offer never blocks submitting.
- **`registration_settings.contact_email` is required to publish**, is shown to runners and is the reply-to of organizer mail. It is never the owner's personal address.
- **Free registration path:** `register-free` verifies the address (a code unless the session matches it), refuses a retired address, and calls `register_free`, which claims a slot (`claim_competition_slots`, atomic) and inserts the `registrations` and `participants` rows (no bib) in one transaction. One live registration per event and email, case-insensitive; a cancelled one frees the address. The timing host pulls the new participant through `configSync`.
- **Form rulings P2-R31…R33** (migration `20261030000000_registration_form_rulings.sql`). A new event starts with city and club required, ICE optional and nationality off (`FORM_FIELD_DEFAULTS` in `_shared/registration/sections.js` and the `form_fields` column default, kept equal); an existing event keeps the modes it stored. **Nationality** is a switch like city/club/ICE but defaults to off; it is an ISO 3166-1 alpha-2 code (`_shared/registration/countries.js`, the select's Polish names come from `Intl.DisplayNames`) stored on `registrations.nationality` only, never on `participants` or a timing host; export-my-data includes it, delete-my-account nulls it. **The phone is always required**: it is no `form_fields` switch, a stored `phone` mode is ignored by `validatePerson` and dropped by `validateSection`. **Image publication is a system acceptance** (`event_consents.kind = 'image'`, one per event), created with every event like `regulamin` and `data_info` and worded as a term of the regulamin, not a consent (a mandatory consent is not freely given, Art. 7(4) GDPR). The organizer's consents list only ever touches `custom`, so it can be neither removed nor retyped, and `register_free` refuses a registration without it.
- **Runner data information** (`public/src/legal/runnerDataInfo.js`, source `docs/legal/zapisy/informacja-o-danych-zawodnika.md`): change both together and bump `RUNNER_DATA_INFO_VERSION` with the document's „Wersja”; `public/tests/unit/runnerDataInfo.test.js` fails when they differ. Image publication is described there as a regulamin term (Art. 6(1)(b) and (f), art. 81 of the copyright act), never as consent.
- **`list-event-registrations` is owner/admin only.** A club member gets 404: it returns runners' personal data.
- **Storage:** public bucket `registration-files` holds the poster, regulamin PDF and GPX that were already validated. Uploads go first to the private bucket `registration-pending` through a signed PUT, `upload-registration-file` checks type, size and content (a PDF magic number, a GPX parsed with no script, an image of sane dimensions) and only then moves the file. Neither bucket has client storage policies.
- **Tests:** `tests/registration/**` (node:test against a local Supabase stack, Playwright under `e2e/`) runs in `.github/workflows/registration-tests.yml` with a scratch Postgres on port 55432 for the host-pull and purge tests and the mocked dpay (`helpers/dpayMock.js`, port 54398, 54398 + 100n in test slot n). A new scenario gets a matrix row naming its test.

### Paid registration (Plan 3)

- **Money is integer grosze end to end, and a runner pays the entry prices and nothing else.** `_shared/registration/money.js` (`orderAmounts`, `formatPln`, `formatDpayValue`, `parseDpayAmount`): `total = entry_total + extras_total + donation`, with extras and a donation arriving in Plan 7. No fee is ever payable by a runner; leszy.run invoices the organizer afterwards, outside this code. No amount is read from the client: create-order compares the client's `displayedTotal` with the server's and answers 409 `price_changed` when they differ. `orders_amounts_add_up_check` states the same rule in the database (migration `20261031150000`, which refuses to run if any order carries a fee).
- **RPCs** (SECURITY DEFINER, `search_path = ''`, service_role only): `create_order`, `add_payment_attempt`, `confirm_order`, `expire_orders`, `cancel_order`, `release_orphan_orders`, `record_refund` / `settle_refund`, `insert_registration_participant` (the participant bridge: inserts, never updates), `registration_slot_units`, `purge_expired_registrations`, the job claims `claim_payment_reminders` / `claim_expired_notices` / `claim_confirmation_resends` / `claim_refund_retries`, `stalled_refunds`, `save_event_payout`, `registration_job_heartbeat`, `registration_watchdog_claim`, `buyer_cancel_order`, and `start_list` (granted to anon). Plan 6 adds `reserve_organizer_refund`, `finish_organizer_refund`, `resolve_organizer_refund`, `registration_refund_cutoff`, `registration_attempt_refunds_held`, `organizer_cancel_order`, `cancel_registration`, `extend_order_window`, `organizer_edit_registration`, `registration_country_ok`, `rename_team` and `team_squad_edit`'s `p_as_organizer`, and recreates `record_refund`, `settle_refund`, `stalled_refunds` and `claim_confirmation_resends` (below). Competition change adds `change_competition`, `cancel_surcharge`, `claim_surcharge_order`, `runner_edit_registration`, `claim_surcharge_reminders` / `claim_surcharge_expired_notices` / `claim_surcharge_confirmations` and the internal `registration_move_entry`, `registration_competition_placement`, `registration_surcharge_buyer`, `registration_expire_due_surcharges`, `registration_confirm_surcharge`, `registration_edit_person`, `registration_log_runner_change`, `registration_lock_entry_orders` (below); edge function `my-entry-action`. Edge functions: `create-order`, `pay-order`, `order-status`, `cancel-my-order`, `dpay-ipn`, `registration-jobs`, `registration-watchdog`, `get-event-payout`, `update-event-payout`. Public read: `GET /api/startlist?event=<id>` (`public/api/startlist.js`), CDN-cached like `/api/event`.
- **Lock order (D3-1)** for every function that touches an order: `orders → competitions (category_id order) → registration_settings → registrations`, the order `register_free` and `publish_registration_changes` take. `create_order` has no order yet: the competition `FOR UPDATE`, then settings `FOR SHARE`; it claims a slot only for a 0 zł order (P3-R15). Settings before competitions deadlocks against `publish_registration_changes`. `expire_orders` is set-based and, since P3-R15, locks no competition (an unpaid order holds no slot), so a group order over several competitions needs nothing more (D4-16).
- **The limit counts paid entries only (P3-R15, user decision 2026-10-29; migration `20261030160000_registration_capacity_paid_only.sql`).** `competitions.taken` counts confirmed entries (paid, free, 0 zł). `create_order` claims nothing for an order that must be paid and refuses `full` („Brak wolnych miejsc”) when `taken + n > capacity`. `confirm_order` claims every slot of the order when the money arrives (pending or expired), all or none in one subtransaction: one full, hidden or closed competition refunds the WHOLE order in full (`late_refund`, reason `full` / `unavailable` / `closed`) with an alert, and a still-pending order is cancelled with that reason so it cannot be paid again. `registration_order_fits(order)` lets `pay-order`, `order-status` (`full`) and `add_payment_attempt` refuse before a dpay transaction (payer UX only; the claim decides). `expire_orders`, `cancel_order` and `release_orphan_orders` release nothing; `registration_release_slots` is kept for cancelling a confirmed entry (Plan 6). Locks key on `registration_competition_in_use(category_id)` (confirmed > 0 or a pending order with `expires_at` in the future); plans 5 and 7 reuse it by that name. The start list's „N / limit”, the organizer's „wolnych miejsc” and `/api/event` all read confirmed `taken`; „+N czeka na wpłatę” is only a count beside it. Copy never says an unpaid entry holds a place.
- **An order needs an account (P3-R4):** `buyer_email` is the profile's address. For a paid event the e-mail code is checked at the code step (`verifyCode` opens the session there), RA4 is reached signed in, and the form remembers the verified address so „Wróć” and „Dalej” send no second code. Online payment stops 1 h before `closes_at` (`paying_closed`); `expires_at = least(now() + payment_window_hours, closes_at)`, or `closes_at` when `registration_settings.payment_window_until_close` („do końca zapisów” in Płatności, a boolean beside the hours, staged and diffed as one „Czas na opłacenie zgłoszenia” row; migration `20261030170000`). A re-submit while the buyer has a pending order for the address is 409 `pending_order` with its id (P3-R8). create-order and register-team cancel their own order when they hand out no redirect (P3-R7), **except when dpay refuses the transaction** (user decision 2026-11-02): the order stays pending, the 502 `dpay_unavailable` carries `orderId`, and the page sends the buyer to `/zamowienie/<id>` to pay it through `pay-order`; `release_orphan_orders` cancels a pending order with no payment attempt after 15 min. **The buyer can cancel their own pending order** („Anuluj zgłoszenie” on `/zamowienie/<id>`, a confirm step in the page, prominent once the order says „Brak wolnych miejsc”): `cancel-my-order` (buyer's session, 404 for anybody else, 20 per buyer and hour) → `buyer_cancel_order`, which under the order lock refuses a non-pending order or one with a paid attempt and calls `cancel_order(…, 'buyer_cancelled')`. Nothing is refunded (no money was taken); a payment still in flight lands on a cancelled order and is refunded in full (`late_refund cancelled`). The address can register again at once. Wizard locks read `inUse` per competition from `get-registration-event` (owner/admin), never `taken > 0`; „MIN.” stays on `taken`.
- **One order, many dpay transactions** (`payment_attempts`): a dpay transaction lives minutes, the window hours to days, so `pay-order` starts a fresh one at the frozen total. Never register with `channel` (`PAYMENT_CHANNEL_PRESELECT = false`). Return and IPN URLs come from env, never from request headers.
- **IPN (`dpay-ipn`).** Authenticity is the signature alone (`verifyIpn`), never origin or IP. A signature proves the sender, not the money: before `confirm_order` the handler asks dpay (`transactionDetails`, the poll path's call) and confirms only a paid status (`paid`/`captured`) whose amount equals the IPN's; a details failure or a not-yet-paid status answers `ERROR` (dpay retries, the poll path still catches it), `expired` raises one `ipn_not_paid` alert and answers `OK`. dpay retries until the body is exactly `OK`, so `OK` is answered only after `confirm_order` has committed (or there is nothing to decide); `INVALID` for an unsigned or malformed body, `ERROR` when we could not decide (dpay retries). Idempotency is ours (ruling 8): only the statement that moves an attempt `created → paid` can lead to an e-mail or a refund; a replay gets `already_handled`. A paid attempt on a paid order is `double_payment` and refunded in full. An amount that does not match never confirms and never refunds (operator alert). Every IPN is logged to `payment_events` before the decision, best effort, never blocking it.
- **`redactDpay`** (`_shared/registration/redactDpay.js`): every dpay payload is parsed, redacted, then stringified before it reaches `payment_events`. It drops every key naming an e-mail at any depth and masks any address in a string; the payer address is kept only as `email_sha256`. The table's CHECKs refuse an `email` key at any depth and an address in `response` as the backstop.
- **Late payment (D3-7):** from `closes_at` no new payment starts („Zapisy są zamknięte.”). A payment whose attempt was created before `closes_at` and whose confirmation arrives within a 5-minute grace after it (a literal `interval '5 minutes'` in `confirm_order`) is accepted, claiming its slots then (P3-R15); anything later, or into a full or hidden competition or an unpublished event, or into a competition whose kind or team size changed after the order's window ended, is `late_refund` in full.
- **Refunds:** `refunds.requested_at` is claimed (one `UPDATE … WHERE requested_at IS NULL`) right before every dpay refund call, so at most one call is made (P3-R10); `responded_at` is stamped whenever `settle_refund` stores dpay's answer. Only a 406 (`insufficient_balance`) is retried, an hour apart, 24 times at most. An unknown outcome (timeout, 5xx) is alerted and never retried. `stalled_refunds()` alerts a claimed refund with no answer and a refund never sent, automatic and organizer refunds alike (Plan 6, D6-22). The 406 retry is for automatic refunds only; an organizer refund has its own lifecycle (Plan 6 below). `DigitalPayments-PSP-Message-ID` only labels the transfer; dpay confirmed (2026-11-03) that it is no idempotency key and every valid request is a new refund. **A 400 is never read as „nothing moved”** (dpay: the order may already have reached the payment operator). For an organizer refund `verifyRefund` in `orderFlow.js` waits 10 s (`/pbl/details` is cached; `DPAY_REFUND_VERIFY_DELAY_MS` shortens it only against a plain-http panel, the local mock, and is 0 in `tests/registration/functions.env`), reads `refunded_amount` and the length of `refunds[]`, and stores `accepted` when both grew by exactly this refund over our accepted refunds of the attempt, `rejected` when both equal ours, and `unknown` otherwise (`refundLedger` is the comparison, shared with the `external_refunds` step). An automatic refund's 400 is stored `unknown` and alerted: the IPN, `order-status` and the jobs cannot wait. **A 409 is not „in progress”**: an old refund form blocks API refunds of that transaction until dpay clears it, so it is stored `rejected` (no money moved) with a `refund_blocked` alert (a replay of the same request key answers `refund_blocked` again), and the operator writes to dpay. A 200 means dpay took the order, not that the bank paid it: a later bank refusal does not show in `/pbl/details`.
- **Jobs (pg_cron, UTC):** `registration-expire-orders` `*/5` (`expire_orders`), `registration-release-orphan-orders` `2-59/5` (`release_orphan_orders`), `registration-jobs` `*/15` (pg_net POST to the `registration-jobs` function: operator digest, stalled refunds, refund retries, reminders at half a window of 6 h or more, dpay check before expiry, „Zgłoszenie wygasło”, lost confirmations (an order whose entries were all cancelled or refunded meanwhile is stamped and gets no e-mail, migration `20261102130000`), the Plan 6 step `refund_emails` (the club's e-mail for an accepted organizer refund whose `runner_notified_at` is still null), and the Plan 4 step `consent_reminders`: issue a missing consent request, re-send a first consent e-mail that never went out, and the one automatic reminder 72 h before `closes_at`), `registration-purge-expired` `45 1 * * *` (`purge_expired_registrations`), `registration-watchdog` `17 * * * *` (pg_net POST to the `registration-watchdog` function, below). Every runner e-mail is claimed before it is sent (at-most-once); the operator digest is marked only after it went out. `supabase/seed.sql` deactivates all five on a local or CI stack only; **in production every one must be `active = true`** (runbook check). Each finished run stamps `registration_job_heartbeats` (P3-R11).
- **Watchdog (P3-R18, in Supabase, not on the operator's machine):** the `registration-watchdog` function (`_shared/registration/watchdog.js`) reads the heartbeats and e-mails `PIPELINE_ALERT_EMAIL` through SendGrid once when a job goes stale (`last_ok_at` older than 3 × `interval_seconds`) and once when it runs again; `registration_watchdog_claim()` claims each transition on `alerted_at` in one statement, and a mail that did not go out puts the claim back (502). When it cannot check at all (heartbeats unreadable, no rows, any internal error) it mails `[ALERT] LeszyRun registration watchdog failing`, at most once per error kind and UTC hour (dedupe key in `operator_alerts`), then answers 500. It needs no dpay settings. Its own heartbeat row `registration-watchdog` (3600 s) is stamped only when the body says `caller: pg_cron`. The backstop for a dead pg_cron or pg_net is `.github/workflows/registration-watchdog.yml` (daily 05:23 UTC and by hand, skipped until the variable `REGISTRATION_WATCHDOG_URL` is set): it calls the function with the repository secret `REGISTRATION_WATCHDOG_SECRET` and fails, so GitHub e-mails the owner, on a non-200 or a watchdog heartbeat older than 3 h. Header `x-watchdog-secret`, constant-time compare (`_shared/sameSecret.js`), 404 when wrong.
- **Vault secrets** (production, set once by the operator, read by the cron commands by name): `registration_jobs_url`, `registration_jobs_secret`, `registration_watchdog_url`, `registration_watchdog_secret`. Each secret equals its function secret (`REGISTRATION_JOBS_SECRET`, `REGISTRATION_WATCHDOG_SECRET`); a mismatch is a silent 404 (check `net._http_response`, [docs/supabase-release-runbook.md](docs/supabase-release-runbook.md)).
- **dpay env** (Supabase function secrets only; `tests/registration/functions.env` holds mock values): `DPAY_SERVICE`, `DPAY_SECRET`, `DPAY_API_BASE`, `DPAY_PANEL_BASE`, `DPAY_IPN_URL`, `PUBLIC_SITE_URL` (`dpayConfig` throws naming every missing one), plus `REGISTRATION_JOBS_SECRET`, `REGISTRATION_WATCHDOG_SECRET` and `PIPELINE_ALERT_EMAIL` for the jobs and the watchdog, and `SENDGRID_WEBHOOK_PUBLIC_KEY` (SendGrid's Event Webhook verification key) for `sendgrid-events`. A function missing any answers 503 and logs; it never falls back. The one exception is `registration-jobs` (P3-R16): without the `DPAY_*` values it skips its three dpay steps (`refund_retries`, `dpay_check`, `external_refunds`) (reported as `skipped: dpay_not_configured`, no alert), runs the rest and stamps its heartbeat, so the watchdog stays quiet (and keeps watching) while the dpay secrets are missing; it still needs `PIPELINE_ALERT_EMAIL` and its secret.
- **Sandbox suite** (`tests/registration/sandbox/`, S-01…S-06, and S-07 for the organizer's partial refunds, Plan 6): the real dpay sandbox against the local stack, never in PR CI; by hand or nightly (`.github/workflows/registration-sandbox.yml`, GitHub environment `dpay-sandbox`; the job is skipped until the variable `DPAY_SANDBOX_API_BASE` is set, P3-R17), refusing to run unless `DPAY_SANDBOX_SERVICE` names a test service (contains `sandbox` or `test`), because dpay's test mode is a separate service on the production hosts (`guard.js`). It is the only proof of the real IPN `amount` format, the `/pbl/details` shape and refund behaviour.
- **`event_payout_details`** (per-event payout account, P3-R1) is never on `registration_settings`, which every club member reads. Written only by `update-event-payout` (club owner, through `save_event_payout`, which appends `event_payout_history`, and e-mails the owner a masked IBAN), read only by `get-event-payout` (owner every field, admin the recipient and a masked IBAN, member 403, outsider or disabled club 404). No row means the club's own account. **A paid event needs the club's own name, NIP and address in `club_payout_details` even when its money goes to another account** (`payoutState`, `organizerIdentityReady`, agreement §1 ust. 2: those details name the Organizer); a club without them runs free events only (P-42a). **The account number is not needed to publish** (user decision 2026-11-02): it is needed only for the payout, 7 days after the race (§7 ust. 2). Without it the checklist lists `payout_iban` under „missing”, and club settings and Płatności show that the payout cannot be made on time without it (P-42b).
- **`order-status`** is the buyer's only read of an order (401 without a session, 404 for anybody else). **In an order with cancelled entries the live ones come first, in their order, then the cancelled ones** (user decision 2026-11-02): `loadOrderView` sorts the lines and marks each `cancelled`, so the confirmation, its re-send and `order-status` agree, and `orderPeople` (`public/src/lib/consentTag.js`) keeps the cancelled ones last on the order page. It is throttled to 120 reads per order per hour (429 with Retry-After) and asks dpay about attempts older than 15 s at most once per 10 s per order; the order page backs off (`orderPolling.js`: 3, 5, 10, 15, 30 s, then one a minute, stopping after 20 min). `pay-order` allows 10 new payments per order per hour, `create-order` 10 orders per address and 200 per IP per hour (`register-free` 200 per IP per hour too; the per-buyer group caps are under Plan 4).
- **Start list privacy (P3-R14, relaxed 2026-11-22):** `start_list()` lists an entry awaiting payment by name with `payment: 'awaiting'`, and the page marks it „czeka na wpłatę” (muted badge) (user decision 2026-11-22, migration `20261122100000_start_list_awaiting_listed.sql`; runner data information `2026-11-v13`; town dropped in `2026-11-v14`). It still holds no place (P3-R15): `paid`/`free`/`awaiting` counts and „N / limit” are unchanged, and the entry leaves the list once its order expires or is cancelled. A pending team is listed with its unpaid squad. It returns **no town for anybody** (user decision 2026-11-22, `20261122180000_start_list_no_town.sql`, runner data information `2026-11-v14`): it was there by tradition only, the organizer has it in Zgłoszenia and the CSV, and hiding it only under 18 made an empty town on an adult distance read as „minor”. On a paid event the desktop table shows payment in a last „Wpłata” column (a badge on the mobile card). No birth date, contact, bib, price or order id. A free event never mentions payment. Counts use Polish plural forms (`public/src/lib/plural.js`).
- **Payment records are kept 5 years** from the end of the year of payment (see the GDPR retention paragraph). `delete-my-account` and the purge never touch amounts, attempts, refunds or `payment_events`.

### Group registration (Plan 4)

One request registers up to 10 people (`MAX_PEOPLE_PER_REQUEST` in `flags.js`): the runner, other adults and children, each in their own competition. Rulings: `.superpowers/sdd/2026-10-28-race-registration-plan-4-groups/progress.md` and D4-1… in the plan.

- **Request contract** (`register-free` and `create-order`, both through `prepareRegistration` → `normalizeGroupRequest` + `validateGroup` in `_shared/registration/group.js`): `{ people: [{ categoryId, person, guardianConsent }], buyer?: { firstName, lastName, email }, … }`. The legacy `{ categoryId, person }` is a group of one with the same answers. The form sends the legacy body for a group of one with no buyer (`toRequest` in `public/src/lib/groupDraft.js`), so a Vercel deploy that lands before `supabase functions deploy` still registers single runners. **Roles are derived on the server, never sent**: `self` is the person whose address is the verified one (session or code), `minor` is anyone under 18 on the race day (Warsaw), `adult` is everyone else. A minor has no e-mail, needs `guardianConsent: true`, and can never be `self`. With „Nie startuję — zapisuję tylko inne osoby” nobody is `self`, and `buyer` is the payer and guardian: they get no registration row. A child's live entry is unique per event by name and birth date (`registrations_event_minor_live_key`).
- **Errors are keyed by person.** 400 `invalid_person` always carries `fields` (person 0's) and, for a `people[]` body, `people: { [index]: fields }`; the legacy body gets no `people`. 400 `invalid_group` carries the group message. 409 `duplicate` carries `index`. 409 `full` carries `categoryId` and names the competition. 403 `email_retired` carries `index`. After 5 duplicate answers per buyer per 24 h the answer is 409 `refused`, with no index.
- **Throttles** (all `claim_throttle_slot`, one statement):
  - 200 requests per IP per hour on each of `register-free` and `create-order` (one address can be a whole carrier's CGNAT);
  - 30 people per buyer per 24 h, counted per person and spent even when the group is refused later;
  - 5 duplicate answers that name the card per buyer per 24 h. A duplicate answer reveals that a person, or a child with a given name and birth date, is registered, so it is rate-limited like a login.
- **Who writes what.** `register_free(p_people, p_profile_id, p_meta)` and `create_order(p_people, …)` lock every competition of the group in `category_id` order, then the settings row. Free groups and 0 zł orders claim all competitions or none. Paid groups claim nothing until `confirm_order` (P3-R15, D4-10).
  - `self` and `minor` rows get every event consent plus `service_regulamin`, accepted by the buyer, the minor's as `guardian`.
  - **A minors-only consent** (`event_consents.minors_only`, the Formularz preset „Zgoda opiekuna · dzieci”) is shown and required only when the request has a `minor`, and accepted on the minor's rows only. The consent page, a transfer's recipient and the office signature never include it. One rule, `requiredConsents()` in `_shared/registration/consents.js`, serves the functions and the forms; the SQL side is migration `20261105090000_consent_minors_only.sql`.
  - An `adult` row is `consent_state = 'awaiting'` with no acceptance.
  - `registrations.registered_by_profile_id` is the buyer on every row of the request, and `orders.buyer_name` is the name the buyer typed. Both name the source of an added adult's data (Art. 14(2)(f)).
- **Consent requests** (`consent_requests`, one per added adult's registration, `ON DELETE RESTRICT`; the table holds the token's SHA-256 only):
  - Issuing: the request and its one e-mail go out when the entry is confirmed, at registration (free) or at payment (`settleConfirmOutcome`).
  - Children get no e-mail, ever.
  - `consent-request` is the page's read. The link alone shows only the first name and a masked address. Everything else needs the code sent to the registration's address, or a session for it. That code e-mail carries no login link: the token is in the tab's `sessionStorage`, so a link would open a tab without it and spend the code.
  - `accept-consent` takes the ticked and shown consent ids, `serviceRegulamin` and only the changed fields. A stale page gets `consents_changed`. After `closes_at`, edits are refused (`edits_closed`) and acceptance still works. Both functions share the per-IP counter `consent-ip:<ip>` (300/h) and the per-token one (30/h).
  - `remind-consent` rotates the token, so the old link dies. It sends „Przypomnienie: …” and allows 3 per registration per 24 h, whoever asks: the payer from RA5, or the club owner/admin from Zgłoszenia.
  - `mark-consent-office` („Podpisany w biurze”, owner/admin, a confirm step in the page) records the event consents as `office`, never `service_regulamin`, and is logged to `organizer_actions`.
  - The `registration-jobs` step `consent_reminders` does three things: it issues a missing request, re-sends a first e-mail that never went out (`claim_consent_resends`), and sends the one automatic reminder 72 h before `closes_at` (`claim_consent_reminders`; never within 24 h of the last e-mail, and not counted against the manual 3).
- **The consent token lives only in the URL fragment: `/zgoda#<token>`.** Never put it in a query string or a path. `captureConsentToken` (`public/src/lib/consentToken.js`) runs in `main.jsx` before React renders. It reads the hash and drops it with `history.replaceState` before any request. The token is kept in the tab's `sessionStorage`, so a reload works, and is cleared on acceptance and on a 410, 409 or `email_retired`. `trackedPath` never receives the hash. The token never appears in a log, a referrer or an answer.
- **`/events/<slug>/informacja-o-danych`** is the full runner data information for one event (noindex, `RegistrationShell`). The consent e-mail links it, so it must stay reachable without a session.
- **Start list additions** (`20261031120000_start_list_full.sql`): entries carry `gender` and `kidsGroupLabel`, and competitions carry `isKids`. The page filters by competition, category, gender, club and a search. An added adult whose consent is `awaiting` is counted (so `paid + free = taken`) but is **never listed by name** until `accepted` or `office`: they have not seen the data information yet. Their `participants` row exists (the timing host needs it, and the office override may let them run), so `participants_public` hides it too (`20261031140000_participants_public_consent.sql`), and with it the `/api/results` snapshot. **An entry of a 0 zł competition is `free`, never „opłacone”**, even inside a paid order. **On the start list an entry a voucher brought to 0 zł is `paid`** (`list_price > 0`, migration `20261118130000_start_list_voucher_paid.sql`): „N bez opłaty” beside it read as entries still owing money. Who used a voucher is the organizer's to know: the organizer's `paymentStatusOf` keeps money-moved only (`o.total > 0 AND r.price > 0`), so B3 shows such an entry as free. No town on the start list at all (2026-11-22).
- **Organizer view** (`list-event-registrations`): rows gain `role`, `consentState`, `guardianName`, `guardianRemoved` and `registeredBy`, and `counts` gains `awaitingConsent`.
  - **`guardianRemoved` is read from `registrations.guardian_removed_at` only, never from null guardian fields**: the 30-day contact purge nulls those for every child of a past event (D4-30).
  - Roles come from `registrationRole` (`_shared/registration/group.js`), shared with `order-status` and `my-event-registrations`.
  - An added adult stays `role: 'adult'` after the payer deletes the account: `consent_state` `awaiting` or `office` implies it.
  - A deleted account's entry reads „Usunięte konto” once.
  - No address, phone or birth date is returned.
- **Tables and columns:**
  - new tables `consent_requests` and `consent_issue_failures`;
  - `registrations.registered_by_profile_id` and `registrations.guardian_removed_at`;
  - `orders.buyer_name`;
  - `consent_requests.emailed_at` / `resend_claimed_at` / `auto_reminded_at`.

  All are service-role only. Migrations, in order: `20261031100000_registration_groups`, `20261031110000_consent_requests`, `20261031115000_consent_request_emails`, `20261031116000_order_buyer_name`, `20261031120000_start_list_full`, `20261031130000_registration_guardian_removed`, `20261031140000_participants_public_consent`, `20261031150000_registration_no_participant_fees`. Before merging, check them against the last migration applied in production; rename any that has been overtaken.

### Team registration (Plan 5)

A team is one entry in a `kind = 'team'` competition: one slot, one fee, 2 to 10 people. Rulings: D5-1… in the plan and `.superpowers/sdd/2026-10-28-race-registration-plan-5-teams/progress.md`.

- **Request contract** (`register-team`, through `prepareRegistration` with `team: true` → `normalizeTeamRequest` + `validateTeam` in `_shared/registration/team.js`): `{ categoryId, teamName, members: [{ person, leg?, guardianConsent? }], membersConsent, acceptedConsentIds, serviceRegulamin, displayedTotal }`. Member 0 is the captain, who must be an adult with the buyer's own address. An individual `register-free` or `create-order` into a team competition is refused (`team_competition`, D5-12).
- **A team's name is unique per competition among live teams.** `teamNameKey` (`team.js`) and the index `teams_category_name_live_key` are two spellings of one key: NFC, every Unicode whitespace run one space, lower case. Change them together. `teams.released_at` frees the name only and follows the captain's status (`teams_follow_captain`). A pending team keeps its name while unpaid, never a place.
- **Slots count teams, not people.** `registration_slot_units` counts `count(DISTINCT team_id)`. A free team claims one slot at registration, a paid team when `confirm_order` lands (P3-R15), and a member change never touches a slot or the fee. The fee sits on the captain's registration and one entry line; members carry 0. A team is confirmed whole or refunded whole: members are never confirmed one by one.
- **RPCs:** `create_team_registration` keeps every `create_order` rule (D5-22). `team_squad_edit` is the only way to change a squad and takes `reorder`, `swap` and `add`. A swap cancels the old row and sets its participant's `removed_at`; that participant keeps its bib and EPC on the hosts, and the new one arrives with no bib. The same transaction anonymises the old row, its consent acceptances' ip and user agent, and its participant's name and contact: the money stays on the order, nothing personal stays. Each member's `team_position` is the captain's order (the captain is 1), an added member goes last and a swapped-in member takes the old place; with leg order off it is the squad's only order. The captain cannot be swapped.
- **Lock order** for a squad edit: the team's order row, the competition FOR SHARE, the settings FOR SHARE, the team, the live members. A path on a free team with no order locks `teams` before `registrations` (D5-31).
- **`team-squad`** is the captain's page API: `get`, `reorder`, `swap`, `add`. 404 for anybody else, a disabled club and a `get` on a released team, 409 `team_inactive` for an edit there. Edits are allowed until `closes_at`, 30 per team per hour; reads have their own 120. A captain who deleted the account can no longer edit: only the organizer can (Plan 6).
- **Start list** (`20261101140000_start_list_teams.sql`): a confirmed team is one entry `{ kind: 'team', name, members, size, categoryId, competition, payment }`, with each named member's full name (first names only until `20261110120000_start_list_team_full_names.sql`); the captain's town went with every town on 2026-11-22. The page shows people and teams as two lists, Zawodnicy and Drużyny, with every named member visible and `size − members` shown as „+N czeka na potwierdzenie”. A pending team is listed with `payment: 'awaiting'` (since 2026-11-22). An adult who has not accepted is left out of `members` and counted in `size`. A team competition counts teams, so `paid + free = taken`. Payment reads the captain, who holds the fee. Never add people and teams into one number.
- **Competition locks:** `kind`, `team_min`, `team_max` and `leg_order` are locked once `registration_competition_in_use` says so (`registration_check_locks`). `confirm_order` refunds a payment into a competition whose kind or size changed after the order's window ended.
- **A team's name is personal data.** It is free text, it often names a family, and it is public. `purge_registration_contact_data` replaces it 30 days after the race and `delete-my-account` replaces it when the captain goes, released teams included. It is replaced, never nulled, because the team keeps its place: `team_neutral_name` gives „Drużyna” plus the first 8 characters of the id. That makes two neutral names colliding unlikely, not impossible, and a captain can type „Drużyna 1A2B3C4D” as a live name, so `neutralise_team_name` falls back to the whole id on a unique violation and skips the team with a warning if that is taken too: a collision never rolls back a purge. `purge_expired_registrations` replaces the name too, for a team whose order it anonymises, because after it nothing can find the captain's row. A timing host never gets a registration team's name: `teams` is not in `configSync.js` and must stay out. Only a team made on the host has a host-side name (`host_teams`, see Team categories).
- **`teams` is service-role only**, like every registration table.
- **An adult member's details come later (#396).** For every adult member but the captain, the captain owes only first name, last name, e-mail, birth date and gender; the rest of the event's fields sit behind „Pokaż więcej pól”, optional, validated when given, and not sent while collapsed. `validateTeam` passes `detailsLater` to `validatePerson` for member index > 0 and never for a minor; the captain's squad add/swap gets it too, an organizer's squad edit never (`asOrganizer` is derived on the server). Birth date and gender stay with the captain so age rules are checked at registration. The member owes the missing required fields on /zgoda (`_shared/registration/memberDetails.js`): `accept-consent` answers 422 `details_required` before `closes_at` only, the consent e-mail asks for them only before `closes_at`, and the organizer row and CSV („Brak danych”, last column) show what is missing. `organizer_edit_registration` refuses a NULL phone only when the edit changes the phone (`20261111220000`).
- **A child's parent who is not the captain (#397).** On a child's card the captain picks „Jestem rodzicem lub opiekunem prawnym” (the captain's guardian consent, written at once, as before) or „Rodzic lub opiekun to ktoś inny” with the parent's name and e-mail (never the captain's own). Then the child's row has `guardian_name`/`guardian_email` = the parent, `guardian_profile_id` NULL, `guardian_named = true`, `consent_state = 'awaiting'` and no acceptance: nothing is accepted in the captain's name. The consent e-mail and every reminder go to `guardian_email`; on /zgoda the parent signs in with the code sent there, may correct the child's data (still a minor, re-validated), and accepts the guardian consent plus every consent, minors-only included, as `guardian` with their own profile, which becomes `guardian_profile_id`. Unaccepted at close, the child stays and is flagged „czeka na zgodę opiekuna”; „Zgoda opiekuna na papierze” is `mark-consent-office`, recorded as `office`, never as `guardian`. The captain pays for the whole team at once. **`registrations.guardian_named` is the durable child marker** (boolean, default false, set only at insert for a named parent; no personal data, so neither the purge nor delete-my-account touches it): once the 30-day purge has nulled the guardian's name and address of a child with no `guardian_profile_id` (never accepted, or signed on paper), it is what keeps `registrationRole` and the SQL `v_child` rules answering `minor`. Every select that feeds `registrationRole` must include it. Never overload `guardian_removed_at`, which means only that the guardian deleted the account (G-53), and never derive a child from the birth date (a child turns 18 after the race). A swap-out of a parent-mode child e-mails the parent (`team_squad_edit`'s `removed[].guardianEmail`). Migrations `20261112100000_team_minor_parent_consent.sql`, `20261112110000_team_parent_swap_notice.sql`.

### Organizer panel (Plan 6)

The club's „Zgłoszenia” panel (B3): refunds, cancellations, payment-window extensions, edits, team renames and squad edits, messages to runners and the CSV. Rulings: D6-1… in the plan and `.superpowers/sdd/2026-10-28-race-registration-plan-6-organizer-panel/`. Every panel function is for the owner or an admin of the event's club (a member 403 on a write, an outsider or a disabled club 404), takes the event from the target row, never from the client, and writes one `organizer_actions` row per change with ids and field names, never a personal value.

- **Organizer refund lifecycle: reserve → dpay → settle.** `organizer-refund` `{ lineId, grosze, requestKey, registrationId? }` refunds part or all of a paid order line. `registrationId` is the entry the B3 dialog was opened for (Plan 7, V-89): when a package transfer has moved the line to a new holder since, `reserve_organizer_refund` raises `entry_changed` under the order lock and nothing is reserved (409 „Zgłoszenie zmieniło się — odśwież listę.”); without it (a Plan 6 caller) the line is refunded whoever holds it. `reserve_organizer_refund` moves `order_lines.refunded` (and `registrations.refunded`) and inserts the `refunds` row (`kind = 'organizer'`, `pending`) before dpay is called; one `requestKey` is one refund (a replay returns the first row, another line or amount is 409 `request_key_mismatch`). Then `claimRefundRequest` (P3-R10, at most one dpay call) and `executeRefund`, which stores dpay's answer through `finish_organizer_refund`:
  - `accepted`: the money left; the entry is cancelled once accepted refunds cover its line (a team line: the whole team), and the club's e-mail goes to the payer and the entry's adult runner (claimed on `refunds.runner_notified_at`, once). **A team's refund e-mail goes to the captain only** (user decision 2026-11-02), and to the payer when that is somebody else: a member who is not the captain never gets one, also for a line of their own (an extra), which mails the captain instead (`refundRunnerAddress` in `refundNotice.js`);
  - `rejected` / `insufficient_balance` (406): the reservation is given back. **An organizer 406 is final, never retried** (`next_retry_at` stays null); the organizer asks again once the dpay balance is topped up;
  - `unknown` (timeout, 5xx, a 400 `/pbl/details` could not settle; `pending` from before 2026-11-03 for a 409): 202 „Zwrot niepotwierdzony.”, the money stays reserved, the runner is told nothing, and the operator resolves it;
  - dpay 409 (`blocked`): stored `rejected`, the reservation given back, 409 `refund_blocked` („Operator płatności blokuje zwroty tej wpłaty…”) and one `refund_blocked` alert per transaction.
  **One refund of a payment at a time** (dpay, 2026-11-03): `reserve_organizer_refund` refuses 409 `refund_in_progress` while another refund of the same payment attempt is `pending` with no answer stored, or `unknown`, reserved or sent less than 15 minutes ago (migration `20261113100000`); older ones are past any request at dpay and `stalled_refunds` has alerted them. B3's dialog refunds its lines one after another, each after the previous answer, so it never meets it.
  Refusals: 409 `exceeds` (with `remaining`), `not_paid`, `race_day`; 422 `invalid_amount`; 503 without dpay settings. **Refunds stop at 00:00 Warsaw on `event_date`** (`registration_refund_cutoff`, its only home; ruling 1, D6-31, decided by the user on 2026-11-02: the cutoff stays at 00:00 Warsaw on race day). Once dpay's answer is stored the function answers that state whatever fails after it (the audit, the e-mail): a failure is alerted `refund_followup_failed`, never a 500, because a 500 invites a second refund.
- **Operator: `backend/scripts/resolve-registration-refund.js --refund <id> --outcome accepted|rejected --note "<who, what the panel showed>"`**, dry run by default (prints the refund, the dpay transaction, the line and the order), `--apply` calls `resolve_organizer_refund` (the same effects as dpay's answer, plus `refunds.resolved_by`). Only an organizer refund still `pending` or `unknown`. **Check the dpay panel first, never resolve from the alert alone.** What each alert asks of the operator (the script's header is the runbook):
  - `refund_unknown`, `refund_pending`, `refund_stalled`: the panel shows the refund → `accepted`, it does not → `rejected`;
  - `refund_blocked`: dpay's 409; nothing to resolve (already `rejected`), write to dpay with the transaction id;
  - `refund_never_sent`: dpay was never called → `rejected` frees the money;
  - `refund_rejected`: dpay refused; nothing to resolve, the reservation is back;
  - `refund_insufficient_balance` (reason `organizer`): nothing to resolve; the organizer retries after a top-up;
  - `refund_email_failed`: fix the cause (a bounced address: write to the runner by hand) or set `runner_notified_at` back to NULL so the job resends; with `copy` (`payer` / `holder`) in the payload only that copy of a moved package's refund failed and the other went out, so write to that person by hand and leave `runner_notified_at` set, or the job sends the delivered copy again;
  - `refund_email_unknown`: the mail may have gone; check SendGrid's activity first, NULL `runner_notified_at` only if nothing was delivered;
  - `refund_followup_failed`: the money is stored; the job sends a missing e-mail by itself;
  - `refund_email_args_failed`: the job could not read that refund's line, order or event; it retries every run;
  - `host_withdraw`: see the cancel bullet.
- **A refund made in the dpay panel** (the organizer refunded there instead of „Zwróć wpłatę”) reaches leszy.run only through the operator, because dpay sends no IPN for a refund. The `registration-jobs` step `external_refunds` (dpay settings needed, skipped and reported without them) claims each paid order whose event is at most 60 days past once a day (`claim_external_refund_checks`, `orders.external_refund_checked_at`) and compares dpay's `/pbl/details` `refunded_amount` for the paid transaction with our accepted refunds plus those in flight; more at dpay raises one `refund_external` alert (`txn`, `dpayRefunded`, `recorded`, `inFlight`, `difference`; deduplicated per order and dpay amount), and reads that fail raise one `external_refund_check_failed` a day. **Operator: `backend/scripts/record-external-refund.js --order <id> --amount <zł> --note "<who, what the panel showed>"`** (or `--email <buyer> --event <slug>`; `--line` when more than one line has money left), dry run by default (the order, lines, stored refunds, registrations, dpay's `refunded_amount` read-only when `DPAY_*` are set, and what `--apply` writes); `--apply` calls `record_external_refund` (migration `20261110400000`, service_role only): an accepted organizer refund with `reason = 'external'`, `resolved_by` = the note, moved and settled through `finish_organizer_refund`, so the line, the entry, a team and the slot change as for dpay's own `accepted`; it never calls dpay, refuses more than is left on the line (and, in the script, more than dpay shows), is a no-op on an identical re-run (same line, amount and note), writes one `admin_actions` row, and e-mails nobody unless `--notify` (then the `refund_emails` step sends the club's refund e-mail). Not refused on race day: the money already left.
- **`refund_emails` job step** (`registration-jobs`, after lost confirmations; needs no dpay settings): every accepted organizer refund whose `runner_notified_at` is null (a send that gave its claim back, a function that died after the settle, an `unknown` resolved to `accepted`) gets the club's refund e-mail, claimed first, at most 50 a run in batches of 5. A failure keeps the claim and is alerted, never resent.
- **`stalled_refunds()` covers organizer refunds** (the `kind = 'automatic'` filter is gone): a reserved refund never sent after 10 min is `refund_never_sent`, a claimed one with no stored answer after 15 min is `refund_stalled`, one alert each (deduplicated). The job never sends an organizer refund; it is the operator's.
- **`organizer-entry-action`** (`extend`, `remind_payment`, `cancel`, `edit`, `rename_team`; also `partner`, `transfer`, `mark_paid_offline`, `offline_note`), money never moves:
  - **`extend` („Przedłuż termin wpłaty”, `extend_order_window`): up to 14 days from now and never past `closes_at`** (ruling 2, user decision: an order already at `closes_at` cannot be extended). **An extension never reserves a place** (P3-R15): `taken` is untouched and the payment still claims or is refunded. It clears `reminder_sent_at`. 409 `expired`, 422 `invalid_until`.
  - `remind_payment`: Plan 3's reminder e-mail now, once per order per 24 h (`pay-remind:<orderId>`); refused for a paid, cancelled or expired order, from an hour before `closes_at` (`paying_closed`) and into a full competition (`full`, D6-27). A send that failed gives the allowance back (502 `email_failed`).
  - `cancel` (`cancel_registration`): a pending entry cancels its whole order with no refund (`organizer_cancel_order`); a confirmed entry is cancelled without a refund and its slot released; a captain takes the whole team; a member alone never below `team_min` (`below_team_min`). Before `closes_at` the participant gets `removed_at`. **At or after `closes_at` nothing touches `participants`** (§14.3): the answer carries `hostWithdraw: true` and one `host_withdraw` operator alert names the registrations, the event and the bibs, never a name. A refund that cancels an entry after close does the same. **Operator step for `host_withdraw`: on the host's participants table mark the runner „Nie startuje” before the race, or DNS in „Przegląd trasy” once a run started; B3 clears the label when the host's push carries `withdrawn_at`.**
  - `edit` („Edytuj dane”, `organizer_edit_registration`): first and last name, birth date, gender, phone, city, club, nationality, ICE; never the e-mail. A birth date or gender change re-derives the age group under the function's locks, must stay inside the competition's ages (`ineligible`) and may not turn an adult's entry into a child's or back (`role_change`). Refused from `closes_at` (`edits_closed`: the host's panel owns the runner then).
  - `rename_team` (`rename_team`): Plan 5's name rules and index (`team_name_taken`).
- **„Opłacone poza systemem”** (`organizer-entry-action` `mark_paid_offline` `{ orderId | registrationId, note }`, migration `20261118110000_paid_offline.sql`): the club marks an unpaid order (`pending` or `expired`, never one the purge or delete-my-account anonymised: no `buyer_email` is 409 `erased`) paid outside LESZY.RUN, the whole order at its frozen total (a team's: the whole team), until 00:00 Warsaw on `event_date` (`race_day`), after `closes_at` too. `organizer_mark_paid_offline` confirms it exactly as `confirm_order` does (both share `registration_order_unavailable` and `registration_claim_order`: slots all or none, an expired order's vouchers and stock again) but refuses instead of refunding (`full`, `unavailable`, `duplicate`, `voucher`, `stock`, `paid`, `cancelled`, `free`, `payment_received`); then `settleConfirmOutcome` sends the confirmation („potwierdzone przez organizatora”, „Płatność: u organizatora”, no dpay wording) and the consent requests. The order stays `status = 'paid'` (start list „opłacone”, my-registrations) with `paid_offline_at`, `offline_note` (required, 1..300, the club's text: never in `order-status`, an e-mail, the audit or a log) and `offline_marked_by`; no transaction, so `pay-order` refuses, an organizer refund answers `not_paid`, `external_refunds` skips it, and a late dpay payment of an old attempt is `double_payment`, refunded in full. B3 shows „POZA SYSTEMEM” with the note, a „Poza systemem” status chip and CSV column „Notatka o wpłacie”; the money stays out of „WPŁYWY DLA KLUBU” (`counts.offlineTotal` / `offlineOrders`, the line „poza systemem: …” under it). `offline_note` edits the note (409 `not_offline`). No undo: a no-show is „Anuluj”. Audit `order_marked_paid_offline` / `offline_note_edited`, ids only. `order-status` carries `paidOffline` („Opłacone u organizatora”).
- **Organizer squad edits** go through Plan 5's `team-squad` (`team_squad_edit(…, p_as_organizer => true)`), for a captain who deleted the account or asked the club. The squad's 30 per team per hour applies first; **each person an organizer brings in spends the event's `organizer-people:<eventId>` allowance, 100 per event per 24 h**, never the organizer's own `register-people`. An organizer cannot bring in a child (422 `minor_by_organizer`: whoever registers a child is the guardian), and each edit is `squad_edited_by_organizer` in `organizer_actions`.
- **`send-organizer-message`** `{ eventId, audience | registrationId, subject, body, mode: preview | test | send }`: sent from „<klub> przez LESZY.RUN”, reply-to the event's `contact_email`, as HTML in one LESZY.RUN template (`_shared/registration/organizerMessageHtml.js`) rendered server-side from the club's plain text (escaped, never club HTML; paragraphs, line breaks, bare http(s) links) plus a text part. Optional `images: [{ uploadId, name }]`, at most 5 and only this event's `registration_uploads` of `kind = 'message'`, else 422 `invalid_image` / `too_many_images`, checked before any allowance is spent; a line `[obraz: <nazwa>]` becomes an `<img>` of that upload's public URL (the text part carries the URL), a marker naming no listed image stays text. `organizer_messages.body` keeps the source text with its markers. The upload kind `message` (`upload-registration-file`, migration `20261130100000`): JPG/PNG up to 5 MB, at least 100 px wide, re-encoded as a JPEG of at most 1200 px wide into the public `registration-files` bucket (`<event>/message/<uuid>.jpg`); an image is never personal data by design. The `organizer_messages` row keeps `image_upload_ids` (the uploads its markers rendered) so the images a message used can be found; the images are not deleted with the account, they are club content. `resolveAudience` picks one address per person at send time (a child through the guardian; nothing for cancelled, expired or lapsed entries); addresses are never stored. The `organizer_messages` row is written first with `recipient_count` 0 and its count after. Limits (fail closed, each one sends mail): a bulk message 5 per event per 24 h, „Napisz do zawodnika” 30 per event per hour, a test (to the sender's own address) 10 per sender per hour. 409 `no_recipients`; 422 for a subject with a line break or over 150 characters, or a body over 5000.
- **`export-event-registrations`** `{ eventId, filter? }` → `{ filename: 'zgloszenia-<slug>-<yyyy-mm-dd>.csv', csv }`: `list-event-registrations`' rows narrowed by the panel's own filter (`filterEntries`, shared with the page), plus a child's guardian address. UTF-8 BOM, `;`, every cell quoted, a leading `= + - @` defused (a phone column keeps `+48 …`). Owner and admins only; no throttle. **Every export writes `csv_exported` to `organizer_actions` (row count, the filter keys used and whether there was a search, never the search text) before the CSV leaves; an export that cannot be logged is 503 `audit_failed`.**
- **Ordered extras in B3** („Dodatki”): while the event has extras, the table gains a „Dodatki” column („Koszulka L ×2, Medal”, a fully refunded line muted) and „Dodatki” chips (units on live entries; the `extraId` filter narrows people and the export's lines). „Eksport dodatków” (a menu: CSV / PDF) calls `export-event-registrations` with `kind: 'extras'` and `format`; the server builds the list (`extrasList.js`): „Do wydania” counts UNITS (`qty`) of confirmed, not withdrawn or removed entries, less `floor(refunded / unit price)` per line (a line with nothing left is out), „Czeka na wpłatę” lists unpaid, unexpired, not withdrawn entries separately (its „Wpłata” cell empty) and never in the totals, a child's row carries the child's phone and the guardian's e-mail (CSV only: `extrasList(rows, { contacts })`, the PDF list carries no e-mail or phone). A partly refunded line reads „Koszulka L ×1 (zwrócono 1)”. The CSV answer is `{ filename, csv }` (no list), the PDF answer `{ filename, list, event }`; an unknown `kind`, or a `format` without `kind: 'extras'`, is 400 before any row is read. The CSV comes from the server; the PDF is drawn in the browser (`public/src/lib/extrasPdf.js`, pdf-lib + fontkit and the Rajdhani fonts loaded on demand, A4 with a „Wydano” box per line). Filenames `dodatki-<slug>-<Warsaw date>.csv|.pdf`. Every export writes `extras_exported` (`{ format, rows, filter }`, never the search text) before it answers; no log is 503 `audit_failed`.
- **„WPŁYWY DLA KLUBU” is gross, with dpay's commission under it** („600,00 zł”, then „prowizja dpay 5,40 zł” in small muted type). `list-event-registrations`' `counts.dpayFee` is `dpayCommission` (`money.js`): `dpayFee` of every payment attempt dpay took (`paid` or `refunded`) plus of every `accepted` refund, on that refund's amount, except that the `external` refunds of one payment count as one refund on their sum (`record-external-refund.js` writes one row per line of a single dpay-panel refund). LESZY.RUN pays the commission and invoices the club (§8), so it is never subtracted from the income or from a runner's money; the tile only says what the invoice will hold. The refund dialog's „Prowizja operatora płatności” note uses the same `dpayFee`.
- **Counts keep people and teams apart.** `list-event-registrations`' `counts` are per person (D5-32) with `placesLeft` (individual competitions) and `teamPlacesLeft` (team competitions) separate; the panel's `entryCounts` (`public/src/lib/entriesModel.js`) reports `listed` and `capacity` as `{ people, teams }`, where a confirmed team counts once. Never add the two into one number.
- **Lock order:** the one list under Plan 7 below; every Plan 6 path takes a prefix of it.
- **E-mail delivery issues** (spec `docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md`, migrations `20261201100000_email_delivery_events.sql`, `20261201110000_organizer_edit_email.sql`). The panel shows a registration mail that did not arrive, and the club re-sends it or corrects a mistyped address.
  - **Every registration mail carries SendGrid tags** (`custom_args`): `mailTags({ kind, toRole, eventId, registrationIds, orderId, refId })` in `_shared/emailTags.js`, `app = leszyrun`, ids and vocabulary words only, never an address or a name. `KINDS` and `ROLES` equal the table's CHECK lists (`unit/emailDeliveryKinds.test.js`), and `unit/emailKinds.test.js` fails on a send call in `supabase/functions` without `tags` unless its file or call is excluded with a reason. A new registration mail needs a kind there and in a migration.
  - **`sendgrid-events`** is SendGrid's signed Event Webhook (`verifySendGridSignature` in `_shared/sendgridEvents.js`: ECDSA P-256 over timestamp + raw body with `SENDGRID_WEBHOOK_PUBLIC_KEY`, ±10 min; 403 otherwise, 503 without the secret). It keeps `delivered`, `bounce` (`blocked` when SendGrid's type says so, else `bounced`) and `dropped` of mail tagged `app = leszyrun` with a registration id (zatyrani.pl mail on the same account, opens, clicks, test events: 200, nothing stored), one row per event and registration named (unique `sg_event_id` + registration, a deleted registration skipped), the reason through `redactDpay` and cut to 300, the address only as `address_sha256` (lower-cased, `addressSha256`). Setup: runbook „SendGrid delivery events”.
  - **An open issue** (`registration_email_issues(p_event)`, service role): per registration, kind and role the newest row, when it is not `delivered` and its hash is the role's CURRENT address (runner, captain, holder, sender: the entry's `email`; guardian: `guardian_email`; buyer: the `buyer_email` of the row's own `order_id`, else the entry's order, else, for a free entry, the registering account's address). So a corrected address closes the old issue at once and a late event for the old one reopens nothing. `list-event-registrations` rows carry `deliveryIssues` (`issueView` in `_shared/registration/deliveryIssues.js`: label, `canResend`, `canEdit`, never the hash) and `counts.deliveryIssues`; B3 shows a red line per issue, the chip „Problemy z e-mailem (N)” (filter `emailIssues: true`, which narrows the CSV too) and ⋯ „Wyślij ponownie” / „Popraw e-mail”.
  - **`resend_email`** (`organizer-entry-action` `{ registrationId, kind, toRole? }`): only a `RESENDABLE_KINDS` issue (`consent_request`, `order_confirmation`, `free_confirmation`, `payment_reminder`, `surcharge_request`, `refund`) that was `blocked`, or `dropped` for a reason other than a bounced or invalid address (409 `not_resendable`; a bounced address needs „Popraw e-mail”). 3 per 24 h on `email-resend:order:<orderId>` for the buyer copy of an order's mail (one allowance for the whole group order), else `email-resend:<registrationId>`, fail closed, given back when nothing was sent (502 `email_failed`); a consent request also spends `consent-remind:<id>` and rotates the token, the payment and surcharge reminders their `pay-remind:<orderId>`. It re-sends the same mail, tagged again, without touching the claim columns. Audit `email_resent`, ids only.
  - **`edit_email`** (`{ registrationId, email }`, `organizer_edit_email`): only an address somebody else typed: an added adult with no account of their own (`profile_id` NULL) or a named parent (`guardian_named`, no `guardian_profile_id`); never the runner's own, a buyer's or a captain's (409 `not_editable`). Until 00:00 Warsaw on race day (`race_day`), after `closes_at` too, on a live entry only (`not_live`); `isValidEmail` (422), a retired address (409 `email_retired`), the live-entry duplicate (409 `duplicate`). 3 per entry per 24 h (`email-edit:<registrationId>`) plus the event's `organizer-people:<eventId>`, both fail closed and given back on a refusal. It links an existing account with the new address, rotates an open consent request (the old link dies) or issues a missing one, removes the new address from SendGrid's bounce and invalid lists (`_shared/sendgridSuppressions.js`) and re-sends the role's other resendable failed mail. `participants.email` follows only before `closes_at` (the host owns the row from then). Audit `entry_email_changed`: ids, the field name and the kinds re-sent, never the address. `email_details` reads the current address for the dialog, only for an editable issue.
  - **GDPR:** `email_delivery_events` is service-role only, deleted with the registration (FK cascade) and 30 days after the race by `purge_registration_contact_data`; `export-my-data` and `delete-my-account` as in the GDPR section; ROPA section 16. No backfill: mail sent before the release carries no tags.
- **GDPR:** a refund holds nothing about the runner (amount, kind, reason, dpay's status, dates and ids). Its one free-text column, `refunds.resolved_by`, is the operator's note from `resolve-registration-refund.js` and names the operator (initials, a date, what the dpay panel showed), never the runner: write it that way. `export-my-data` shows refunds on the person's orders (without `resolved_by`), and `delete-my-account` leaves the rows as they are. `organizer_messages` stores the subject, body, filter and count, never a recipient, except that a single message stores the registration id in `filter`, which makes it that runner's data: exported as `organizer_messages_received` and deleted with the account (O-38, O-39). See ROPA section 13.

### Pricing, vouchers, partners and transfers (Plan 7)

Rulings: the plan's Global Constraints and rulings 1–12, D7-1…, and `.superpowers/sdd/2026-10-28-race-registration-plan-7-pricing-transfers/progress.md`. Migrations `20261103100000`…`20261103190000`.

- **`PAID_REGISTRATION_ENABLED` holds every Plan 7 money feature, not only publishing** (final review I-1 + I-4). It is `true`, so all of them are live. Set to `false` (the kill switch): donations, extras (priced and 0 zł), vouchers and the organizer's codes are OFF. Partners are not covered: a partner moves no money, so `organizer-partners` and `upload-partner-logo` never consult the flag (EP-11). `/api/event` serves no `extras` and `donationsEnabled: false` (`public/src/lib/moneyFeatures.js`, a copy of the flag a unit test keeps equal), so the form shows no extras, no donation chips and no code field, and the organizer's „Podgląd jako zawodnik” (`preview-registration-event`) strips the same from the live raw and from staged changes; `register-free`, `create-order` and `register-team` answer 409 `payments` to a request carrying a code, an extra or a donation (`prepareRegistration`), `create-order` refuses every paid order, `check-voucher` and `organizer-vouchers` answer 409 `payments`, and the wizard (`get-registration-event`'s `moneyLive`) hides Dodatki and the codes (never Partnerzy) and shows Płatności only for a paid mode. The checklist's `moneyReason` counts extras and donations only when live, so a published free charity event with donations on publishes its changes exactly as before Plan 7. Transfers move no money and stay live, the runner's and the organizer's. The rule is `moneyFeaturesLive` in `_shared/registration/flags.js` (`moneyLiveFor(req)` in the functions). The local test switch `REGISTRATION_MONEY_TEST=on` (functions.env and the Playwright Vite env, honoured only on an `http://` local Supabase URL) and the request header `x-registration-money: off` are consulted only while the flag is `false`; with it `true` both change nothing (`money-live.test.js`, V-90, V-97, V-98). Keep `moneyFeaturesLive`'s test switch as it is: it is what tests the kill switch path the day the flag goes back to `false`.
- **Tiers are Warsaw days.** A tier with `ends_on = D` is current through 23:59:59.999 Europe/Warsaw on D: `registration_current_tier(event, p_now)` takes the first tier with `ends_on IS NULL OR ends_on >= (p_now AT TIME ZONE 'Europe/Warsaw')::date`, ordered by `ends_on NULLS LAST, sort_order, id`; `currentTier` in `_shared/registration/pricing.js` is the same rule in JS. An order freezes its tier (`orders.tier_id`, the `tier_label` / `tier_ends_on` snapshot on its entry lines) and its total; an expired order is never re-priced, and an organizer's tier edit never changes a pending order. A tier change between the page and the submit is 409 `price_changed`.
- **Money:** `discounted = list − floor(list × percent / 100)` (the discount rounds down), `total = Σ discounted entries + extras + donation`, integer grosze (`cartAmounts`, `registration_discounted_price`). Extras and a donation go to the organizer; nothing is payable to LESZY.RUN. `transfers.fee` is checked `= 0`.
- **Voucher use is one statement** (`claim_registration_voucher`: `used + 1` only while `used < max_uses`, not disabled, not past `valid_until`, offered in the competition). Vouchers are always locked in id order: codes are resolved to ids with a plain read first. One code per person or team line; codes do not stack; a code on a 0 zł entry is `voucher_not_applicable`. **Invariant** (`assertVoucherInvariant` after every DB test): `used` = live registrations (`pending_payment` / `confirmed`) holding the voucher. **Release rule:** a use goes back when its registration leaves live as `cancelled` or `expired` (an unpaid order's expiry or cancel, `cancel_registration`, an accepted refund of the whole entry), never on `transferred_out` (the new registration holds it) or a partial refund. An unpaid order holds its uses and extra stock but no slot (P3-R15); a late payment of an expired order re-claims them (`late_refund` `voucher` / `stock` when it cannot). Extra stock is released only when an unpaid order expires or is cancelled, never on a refund. `percent` and `code` are immutable once `used > 0`, `max_uses >= used`, and a referenced voucher can only be disabled.
- **A partner is public or hidden, and its tie to an entry never reaches a runner.** Partners live in one table, `event_partners`, for the admin app and the wizard step „Partnerzy” (migration `20261109200000_event_partners_unified.sql` copied every `registration_partners` row in with `is_public = false` and dropped that table). A partner marked public shows its name, logo and link on the public event page (`/api/event`'s `partners`), the organizer's „Podgląd jako zawodnik” and live results (the `/api/results` snapshot), never its note. `/api/event` and `/api/results` read it through `readPublicPartners()` (`public/src/lib/publicPartners.js`, the anon key, so the grants decide); the organizer's preview reads it with the service role in `preview-registration-event`'s own `publicPartners()`, which filters `is_public` itself. The admin podium banner (`PartnerLogosBanner`, shown at the race) shows public partners only. A hidden partner, the partner an entry carries (`registrations.partner_id`), every partner's note and `vouchers.note` are the organizer's: B3's partner column and count (`list-event-registrations`), the CSV, `organizer-vouchers` and `organizer-partners`. They never appear in `start_list`, `registration_public` / `/api/event`, `order-status`, `my-event-registrations`, `check-voucher` (exactly `{ data: { percent, price } }`), the transfer pages, `export-my-data` (`REGISTRATION_COLUMNS` leaves out `partner_id` and `voucher_id`, D7-11) or any runner e-mail. V-38 and V-81 walk every one of them with a hidden partner. A hand-set partner overrides the voucher's for that entry.
- **Transfers** (`create_transfer`, `cancel_transfer`, `accept_transfer`, `organizer_transfer`, internal `apply_transfer`; edge `transfer-invite`, `transfer-accept`, `organizer-entry-action` `transfer`):
  - Who: the registration's own confirmed adult entry, or a team captain's (the captain role and the fee line move); a child's or a non-captain member's entry is `not_transferable`. The recipient must be 18 or over on race day (`recipient_minor`).
  - When: the runner invites while `transfer_enabled` and until `transfer_until` (≤ `event_date − 1`); the link works through 23:59:59.999 Warsaw on `transfer_until`, once. The organizer transfers from B3 until 00:00 Warsaw on `event_date` (`race_day`), with the same rules; the new entry is `consent_state = 'awaiting'` and Plan 4's consent request names the club as the data's source.
  - Same price: the target's list price in the old order's frozen tier (ruling 2); the new registration copies `order_id`, `list_price`, `price`, `refunded`, `voucher_id` and `partner_id`, the entry and extra lines move, the donation line stays. The slot moves (`taken` unchanged within a competition; across competitions no capacity check). The money is settled between the two people outside LESZY.RUN.
  - The recipient's own entry: confirmed → `duplicate`; unpaid and alone in its order → that order is cancelled in the same transaction; unpaid in a group → `pending_elsewhere`.
  - **After `closes_at`** (ruling 5, supersedes spec §14.22): before close the old participant gets `removed_at`; from close on the host owns that row, which is left untouched, and one `host_withdraw` alert names the registration id, the event and the bib, never the name. The new participant arrives without a bib; the operator moves it on the host.
  - The token's SHA-256 is all the database keeps; the token travels only in the URL fragment (`/przekazanie#<token>`), and token mails disable click tracking. Every transfer e-mail is claimed on the transfer row before it goes out. `registration-jobs` re-sends, once, only a lost „Pakiet przejęła” (to the sender), „Jesteś na liście” (to the recipient) or „Pakiet przekazany” (to the old holder after an organizer transfer) e-mail, 10 minutes after the accept and within 7 days; a lost invite or „Zaproszenie cofnięte” is never re-sent.
  - **A refund in flight blocks it** (user decision 2026-11-01): while a refund of one of the entry's lines (entry or extra) is `pending` (reserved, claimed or awaiting dpay) or `unknown`, `create_transfer`, the accept of an already open invite and `organizer_transfer` raise `refund_pending` (409, „Trwa zwrot wpłaty za ten pakiet — przekazanie jest niemożliwe.”; the organizer's own wording in B3). `registration_refund_in_flight(registration)` is the one check (internal, no grant); `apply_transfer` makes it with the order and its lines locked, which `reserve_organizer_refund` takes first, and the reservation checks the line still belongs to the dialog's entry (`entry_changed`), so a refund and an accept racing end with exactly one of them (V-47h). A refund accepted, rejected or refused for balance is settled: an accepted one that did not cancel the entry leaves it transferable. The read models ask `registration_refunds_in_flight(ids)` (service_role, `_shared/registration/refundInFlight.js`): the runner's transfer block gets `refundPending: true` and `allowed: false` (RA5 hides the action, RA6 says why), B3 rows get `refundPending` (⋯ „Przekaż pakiet” hidden), and `transfer-accept` answers `refund_pending` on the preview and the code request, before any code goes out; RA7 shows it and keeps the token, so the same link works once the refund is settled.
  - When the sender deletes the account, every open invite is cancelled and the invited address gets „Zaproszenie cofnięte — <wydarzenie>” without the sender's name (`transferCancelledEmail` with no `senderFirstName`; `forget_transfer_parties` returns `sentInvites`).
  - Who learns what: the invitee sees the sender's first name only; the sender is told the recipient's first name and surname, never the address; after an organizer transfer the old holder is told only that the package moved, never to whom (ruling N-1), anywhere: the holder notice, the order page and `order-status` (the line has `transferredBy: 'organizer'` and no name, the page reads „Pakiet przekazany przez organizatora”), a confirmation re-send (`loadOrderView`, `transferredRegistrationIds` returns each transfer's kind) and the refund e-mail. A refund of a moved line (`refundNotice.js`) mails the payer and the new holder separately: the payer's copy names the holder only after a runner's transfer, and the holder's copy says „Zwrot trafia do osoby, która zapłaciła za to zgłoszenie.”, also when the payer deleted the account and gets no copy. The one claim (`runner_notified_at`) covers both copies, so it is given back only when neither went out: when one did, it is kept and `refund_email_failed` / `refund_email_unknown` carries `copy` and the failed send's own status.
  - The invited address (`transfers.to_email`) is not kept (final review I-3): an accept by the invited address itself clears it at once (it is on the new registration), an organizer transfer never stores one, and `purge_registration_contact_data` clears it on every transfer of the event 30 days after the race, expiring an open invite first; a forwarded link's invited address stays until then.
  - Each organizer transfer spends the event's `organizer-people:<eventId>` allowance (100 per 24 h, fail closed), as an organizer's squad edit does, because it e-mails a consent request to an address the organizer typed; a refused transfer gives its slot back (final review M-1).
  - `transfer-accept` claims `transfer-ip:<ip>` 300 an hour and `transfer-token:<hash>` 10; `check-voucher` `voucher-ip:<ip>` 300 checks and `voucher-wrong-ip:<ip>` 100 refused codes an hour, besides the event's 50. The address is `await clientIp(req)`; a shared address (CGNAT, an office) must never block a crowd, so the per-token and per-event caps are the real guards. A unit test fails on any `clientIp(` call that is not awaited.
- **Organizer screens (task 9b).**
  - Płatności (`steps/Platnosci.jsx`, `steps/Vouchers.jsx`, `lib/vouchersModel.js`): „Przekazanie pakietu” (allowed or not, „Możliwe do” at most the day before the race) saves through the `payments` section with the payment window, so after publish it is staged. „Kody rabatowe” (+ Kod, Wygeneruj kody, Eksport CSV, Wyłącz, Usuń) are for the club owner and admins only and go through `organizer-vouchers`, which applies them at once, never staged (ruling 11). Usuń asks first; a used code can only be disabled. Under 640 px each code is a card. A code's partner is picked from the event's partners; with none, the code dialog offers „Dodaj partnerów”, which opens the Partnerzy step.
  - Partnerzy (`steps/Partnerzy.jsx`, `lib/partnersModel.js`), its own step after Dodatki, always available (money on or off): name, link, note, logo and a public switch per partner, + Partner, Zmień, Usuń and the order. The owner and admins only, through `organizer-partners` (`list`, `create`, `update`, `delete`, `reorder`) and `upload-partner-logo`, applied at once, never staged. A referenced partner cannot be deleted (409 `partner_referenced`). A club member sees the public partners (from the runner preview), read-only, with no note and no hidden one.
  - Partner logos: the wizard converts PNG, JPEG or WebP to a PNG of at most 800 px in the browser (`lib/logoResize.js`). `upload-partner-logo` accepts PNG and JPEG only, at most 2 MB, each side at most 4096 px read from the header before decode (imagescript has no WebP decoder), and re-encodes a PNG of at most 400 px at `partner-logos/<uuid>.png`. The admin app's backend (`backend/src/lib/partnerLogo.js`, sharp) accepts PNG, JPEG and WebP, at most 2 MB and 6000 px a side. Nobody uploads an SVG; SVG logos already stored stay until replaced (user decision 2026-11-02).
  - B3 (`Zgloszenia.jsx`), only while the event has partners: a „Partner” column (`PARTNER: …` on a narrow card) and „Partnerzy” chips. A chip's number is the server's live count `partners[].count` (live entries carrying the partner); its filter shows every row carrying the partner, cancelled ones too, and narrows the CSV export.
  - ⋯ „Partner” (`PartnerDialog` → `organizer-entry-action` `partner`, „Bez partnera” clears it) is hidden while the event has no partner, unless the entry still carries one.
  - ⋯ „Przekaż pakiet” (`TransferDialog` → `organizer-entry-action` `transfer`) is offered on a confirmed adult entry, for a team only on the captain's row, never on race day, and still after close (ruling 4). Its „Konkurencja” lists `transferTo` from `loadEntries` (the visible individual competitions at the entry's list price in its order's frozen tier; 0 zł ones for a free entry; only the team's for a captain) plus the entry's own competition even when hidden (`transferTargets`). B3 sees both names; the old holder's e-mail does not (ruling N-1). The dialog opens on the event's live entries (`transferRecipients` in `entriesModel.js`), because the recipient has usually signed up already: only an unpaid adult alone in their order can be picked (paid is `duplicate`, a group order `pending_elsewhere`, a child `recipient_minor`, a team entry too; each is listed greyed with its reason), and picking fills the person from that entry (`transferPersonFrom`), so the request is the typed one and `apply_transfer` cancels the recipient's unpaid order. „Osoby nie ma na liście — wpisz dane” opens the form.
  - Every 422 of `organizer-entry-action` `partner` and `transfer` carries `fields` (`invalid_partner` → `partnerId`, `invalid_email` → `email`, otherwise `{}`), shown under the field; a 409 carries none and reads by the dialog's button, and TransferDialog also marks the field it is about. The organizer's transfer refusals are one table, `organizerTransferRefusal(code)` in `_shared/registration/transfers.js`; an unknown code is a 500.
- **Lock order, the one list for every registration RPC (Plans 3–7):** `orders` (by id) → `payment_attempts` → `order_lines` → `competitions` (by `category_id`) → `registration_settings` → `create_order`'s per-buyer advisory lock (`create_order:<profile>:<event>`) → `teams` → `vouchers` (by id) → `extra_variants` (by id) → `registrations` → `participants` → `transfers` / `consent_requests`. Every path takes a prefix of it, skipping what it does not need. Release slots (only for a confirmed entry), then vouchers, then stock, then flip registrations. Never take an earlier lock after a later one; every competition an RPC touches (including those of an order it cancels inside) is locked in the one competitions step. A foreign key counts as a lock: inserting a `transfers` row takes KEY SHARE on its `registration_settings` row, so `create_transfer` takes that first (final review M-3).

### Competition change and runner self-service

An organizer (B3 „Zmień konkurencję”) or the runner (Moje zapisy and RA5 „Zmień konkurencję”, „Popraw dane”) moves a confirmed entry to another individual competition of the event, or the runner edits their own data. Spec `docs/superpowers/specs/2026-11-24-organizer-competition-change-design.md`, plan `docs/superpowers/plans/2026-11-24-competition-change.md`, rulings `.superpowers/sdd/2026-11-24-competition-change/progress.md`. Migrations `20261124100000`…`20261124180000`.

- **Money model.** `registrations.price` is everything the entry was ever paid (entry plus every paid surcharge), `registrations.refunded` everything returned; after a move `price − refunded` is the new price. `list_price` is the target's price in the original order's frozen tier (`registration_tier_price(target, order.tier_id)`; no order: the current tier, and > 0 with no order is `no_payer`; a missing cell is `no_price`), then `registration_discounted_price`. `voucher_id` is always kept (no claim, no release), so `used` = live registrations holding it still holds. Difference D = new price − (`price` − `refunded`); the server compares it with the client's `expectedDifference` (409 `price_changed`, carries the real one). Extras stay and are not re-priced; the dialog names those the target does not offer. Only `confirmed` individual entries move (`not_live`, `team_competition`, `unavailable` for a hidden, team or other-event target), until `closes_at` (`edits_closed`), never into the same competition. Age and gender are re-checked against the target (`ineligible`, `role_change`; kids group re-derived by `registration_competition_placement`), and so is capacity (`full`). The move releases a slot in the old competition and claims one in the new (`registration_move_entry`); the participant keeps bib and EPC and only gets the new `category_id`.
- **Three outcomes** of `change_competition(registration, target, expectedDifference, actor, actor_kind, request_key, offline_ack)`: D = 0 `moved` at once; D < 0 `refund`: moved at once and the difference refunded through `reserve_organizer_refund` (split over the paid entry and surcharge lines, newest first, one dpay refund each, request keys `<key>`, `<key>:2`…, `refunds.reason = 'competition_change'`, `change_to_category_id` set, `refunds.requested_by` the actor; a replay of the key returns the first answer, another target is `request_key_mismatch`); an order paid offline (`paid_offline_at`) books the difference as `moved_offline_refund` (needs `offline_ack` from an organizer; the runner gets `offline_paid`, the club does it); D > 0 `surcharge`: nothing moves until the surcharge is paid. A refund never cancels the entry. Refusal codes (JS table `changeRefusal` in `_shared/registration/competitionChange.js`, an unknown one is a 500): `invalid_kind`, `not_found`, `not_live`, `team_competition`, `edits_closed`, `same_competition`, `unavailable`, `refund_pending`, `surcharge_open`, `transfer_open`, `ineligible`, `role_change`, `no_price`, `no_payer`, `price_changed`, `offline_paid`, `race_day` (cheaper move, refunds stop 00:00 Warsaw on race day), `full`, `paying_closed`, `request_key_mismatch`, `refund_in_progress`, `exceeds`, `change_retry` (SQLSTATE 40001, retried once), and for the runner `not_allowed`, `field_not_allowed`, `invalid_field`, `team_member`.
- **Surcharge order.** `orders.kind = 'surcharge'` with the five `surcharge_*` columns (CHECK: all set iff `kind = 'surcharge'`), one line `order_lines.kind = 'surcharge'`, tier = the original order's. **At most one open (pending) surcharge per registration** (partial unique index `orders_one_open_surcharge`; `surcharge_open`). Buyer: an organizer's change bills the original buyer (`registration_surcharge_buyer`), but an entry moved by a package transfer never bills the original buyer (N-1): it goes to the holder (a child's: the guardian); a runner's change bills the runner (their profile, address and the name the entry knows them by; no live profile with an address is `no_payer`). A buyer known only by address (`buyer_profile_id` NULL) claims the order by logging in with that address: `claim_surcharge_order` (one UPDATE guarded by `buyer_profile_id IS NULL`, `kind = 'surcharge'` and the case-insensitive address), called by `orderForSession` (`_shared/registration/orderAccess.js`) in `pay-order`, `order-status` and `cancel-my-order`; a registration order is never claimable. `/zamowienie/<id>` renders a surcharge as „Dopłata: zmiana z A na B” with „Zapłać” and „Rezygnuję ze zmiany” (`cancel-my-order`). `release_orphan_orders` skips surcharges (the club makes it before the runner opens the e-mail); `organizer_mark_paid_offline` refuses one (`surcharge`); `too_many_pending` counts registration orders only; the three order claims (`claim_payment_reminders`, `claim_expired_notices`, `claim_confirmation_resends`) skip them and the `claim_surcharge_*` twins serve them (job counts `surchargeReminders`, `surchargeExpiredNotices`, `surchargeConfirmationsResent`; the confirmation claim returns only entries still confirmed). A surcharge past `expires_at` is expired inline by `registration_expire_due_surcharges` before any `surcharge_open` check (`change_competition`, `apply_transfer`, `create_transfer`), so it never blocks for the 5 minutes until `expire_orders`. **`confirm_order` branches on `kind = 'surcharge'`** (`registration_confirm_surcharge`): payment of a still-valid one moves the entry (`price += total`, `list_price := surcharge_list_price`) and answers `surcharge_moved`; otherwise the whole payment is a `late_refund` with reason `entry_changed` (entry no longer confirmed, not in the from-competition, a team entry, or another surcharge pending), `unavailable` (target hidden, not individual, event unpublished), `closed` (same 5-minute grace as D3-7) or `full` (an expired surcharge is judged like an expired registration order, P3-R15). A cancelled entry cancels its pending surcharge (`cancel_registration` and a full refund through `finish_organizer_refund` / `record_external_refund`; `cancelled_reason = 'entry_cancelled'`, an expired one stays expired and a late payment is `late_refund cancelled`). `apply_transfer` and `create_transfer` refuse `surcharge_open` (mapped in `transfers.js`, runner and organizer tables), and `apply_transfer` moves the entry's paid surcharge lines to the new registration (`orders.surcharge_registration_id` keeps naming the old one: read the line's `registration_id` for the holder). Surcharge orders follow payment-record retention (5 years); `purge_expired_registrations` treats an expired one as any order that moved no money.
- **Refund finish rule** (`finish_organizer_refund`, recreated): `rejected` / `insufficient_balance` give back the line and, for `entry` and `surcharge` lines, `registrations.refunded`. An accepted refund cancels the entry only when the line is `entry` or `surcharge`, `reason <> 'competition_change'`, the entry is confirmed and `registrations.refunded >= registrations.price`, and no other refund of its entry or surcharge lines is in flight (an inline EXISTS; an extra's refund never cancels or blocks, because a 0 zł entry with a refunded extra would satisfy 0 >= 0). `reserve_organizer_refund` and `record_external_refund` add to `registrations.refunded` for `kind IN ('entry','surcharge')`. B3's refund dialog labels a surcharge line „Dopłata za zmianę konkurencji” and offers „i anuluj zgłoszenie” by the same rule; RA5 must never compare an order's `refunded` with its `total` (a moved entry has more than one order).
- **Edge: `organizer-entry-action`** gains `change_competition_preview` (the entry and its `targets` with kind `same`/`refund`/`surcharge`, price, difference, `eligible` and `reason`, `offlineAck`, `extrasNotOffered`), `change_competition` (the flow in `_shared/registration/changeCompetitionFlow.js`, `runChange`), `surcharge_cancel` (`cancel_surcharge(order, 'organizer_cancelled')`) and `surcharge_remind` (`pay-remind:<orderId>` once per 24 h, given back on a failed send); owner/admin only like every panel action, the event taken from the target row, each change logged to `organizer_actions` (ids only). Answers: moved / surcharge 200 (surcharge with `orderId`, `expiresAt`), refund accepted 200, unknown 202 „Zwrot niepotwierdzony.”, rejected / `insufficient_balance` / `refund_blocked` 409 with `data.moved: true` (the competition WAS changed, the UI refreshes and says so), 503 `dpay_not_configured` when a dpay refund is needed and dpay is not set. After the RPC a failure is alerted (`refund_followup_failed`), never a 500, because a 500 invites a second refund. **`my-entry-action`** (runner, session cookie): `targets`, `details` (the person's editable fields, never the e-mail), `change { categoryId, expectedDifference, requestKey }`, `edit { fields }`. **Who may act** (`actsOnEntry` in `selfService.js`, the same for both readers' `actions: { change, edit }` flags): the entry's `profile_id`, or the session's address on an adult entry, or the `guardian_profile_id` of a child's entry; anybody else, an unknown id, a draft event and a disabled club get the same 404. A team captain may **edit** their own data only (no slot, team or fee impact); a non-captain member gets 404 for everything; a competition change is refused for every team entry. A name or e-mail is never editable by the runner (`field_not_allowed`: `firstName`, `lastName`, `email`); the other fields (birth date, gender, phone, city, club, nationality, ICE) pass the organizer edit's validation and age/role/duplicate checks (`runner_edit_registration`), until `closes_at`. Throttle `runner-change:<registrationId>`, 10 per 24 h for change and edit together (`claim_throttle_slot`, fail closed, spent before the RPC so a refused attempt counts). Every successful change and every edit that changed something e-mails the club's `contact_email` („Zawodnik zmienił zgłoszenie — <name>”: from → to and the money outcome, or the changed field labels, never values; link from `PUBLIC_SITE_URL`; no reply-to; a failure is alerted `email_failed` `runner_change_club`, never fails the request); a runner's change writes no `organizer_actions` row.
- **Two club switches**, `registration_settings.runner_competition_change` (saved from Płatności, „Zmiana konkurencji”) and `runner_data_edit` (from Formularz), both `boolean NOT NULL DEFAULT true`, saved with the `payments` and `form` sections they live in, so after publish they are staged with those sections (diff rows „Zmiana konkurencji przez zawodnika” / „Poprawianie danych przez zawodnika”), served by `registration_raw` as `runnerCompetitionChange` / `runnerDataEdit`. A switch off is `not_allowed` (403) in the RPC and the edge function, hides the runner's buttons, and leaves the organizer's own change untouched. **The runner's competition change also needs the club to have the organizer agreement, any version** (it moves the club's money through dpay; §6 ust. 7–9; a later version is an update, never a re-acceptance): the RPC refuses a runner call when the club has no `organizer_agreements` row at all (`not_allowed`, fail closed), and `clubsWithAgreement` turns `actions.change` off; `p_agreement_version` stays in the signature and is ignored; the data edit and the organizer's change are not gated (migrations `20261124190000`, `20261124200000`). **„Zmień konkurencję” is offered only with somewhere to go**: another visible (`hidden_at IS NULL`) individual competition of the event besides the entry's own (`changeTargetsByEvent` / `hasChangeTarget` in `selfService.js`, read once per event by `my-registrations`, `my-event-registrations` and `my-entry-action`'s `targets`/`details`; B3's `entryActions` takes `hasChangeTarget` from `otherIndividualCompetition(competitions, categoryId)` in `entriesModel.js`).
- **Request-key replay** (`20261124180000_competition_change_final_fixes.sql`): `competition_change_requests` (request key → registration, from, to and the outcome; ids only, service-role only, `ON DELETE CASCADE` with the registration) records every `moved`, `moved_offline_refund` and `surcharge` outcome; a retried key gets that first outcome back with `replay: true` (no e-mail, audit or `registration_changes` row again) instead of `same_competition` / `surcharge_open`, and a refund is recognised by `refunds.request_key` as before. The same key for another entry or target is `request_key_mismatch`. `my-entry-action` checks both before claiming `runner-change:<registrationId>`, so a retry spends no allowance. `registration_competition_in_use` is also true while a pending, unexpired surcharge targets the competition, so the club cannot hide or retype it meanwhile. `organizer-entry-action` `extend` and `remind_payment` refuse a surcharge order (409 `surcharge_order`: „Przypomnij o dopłacie” is its reminder). `order-status` gives a surcharge `lateRefund` (an automatic refund not rejected: a payment that arrived after it ended), and the order page then says „Wpłata wpłynęła po terminie — zwracamy ją w całości.” (`surchargeEndedText` in `public/src/lib/orderOutcome.js`).
- **Known gaps (parked):** a surcharge paid online on top of an order paid outside LESZY.RUN: a later cheaper move books the WHOLE difference as an offline refund (`moved_offline_refund`), including the part paid online, so the club gives it back by hand. `surcharge_cancel` (the organizer's „Anuluj dopłatę”) sends the payer no e-mail.
- **E-mails** (`competitionChangeMail.js`, `emails.js`): the surcharge request and its reminder („Dopłata za zmianę konkurencji”), „Zmieniono konkurencję” (runner, a child's guardian via `consentRecipient`, the surcharge's buyer, and the entry's original order buyer only when a refund goes to them, nameless like every post-transfer notice), „Dopłata wygasła”, „Dopłata zwrócona” (a `late_refund` of a surcharge; a reason it does not know is worded neutrally, never „the entry stays”). All claimed before sent (at-most-once, on the surcharge order's `reminder_sent_at`, `expired_notified_at`, `confirmation_sent_at`), club sender, click tracking off except the refund mail. A cheaper move's difference refund notice is claimed on `refunds.runner_notified_at` so `refund_emails` does not send a second generic one; if the change notice fails the claims are given back.
- **`registration_changes`** (audit of runner actions, service-role only, `registration_id` FK `ON DELETE CASCADE`, no FK on the actor): `kind` `competition` | `data`, `fields` (names of changed fields, never a value), `from_category_id`, `to_category_id`, `grosze` (signed: negative refund, positive surcharge), `actor_profile_id`. Written in the same transaction by `change_competition` (`p_actor_kind = 'runner'` only) and `runner_edit_registration`; a request-key replay and a refusal write nothing. A runner's dearer change is written when the surcharge is requested, so it is an action log: the row can outlive a surcharge that lapsed. Exported and nulled on account deletion (GDPR section); ROPA section 15.
- **Lock order** is the Plan 7 list: `change_competition` takes orders (the entry's own, its surcharges and any holding one of its lines, by id) → paid attempts → those lines → both competitions (by `category_id`) → settings FOR SHARE → registration → participant; `registration_lock_entry_orders` is the shared first step of `cancel_registration`, `finish_organizer_refund` and `record_external_refund`; the surcharge confirm takes the surcharge order, its attempt, the competitions {from, to, current}, settings, registration, participant. A function recreated here (`confirm_order`, `apply_transfer`, `finish_organizer_refund`, `record_external_refund`, `cancel_registration`, `create_order`…) was rebuilt from its newest body on `main`: grep other worktrees before recreating any of them.

## Supabase sync — how it works

The sync worker (`src/sync/supabase.js`) runs every 3 s (`SYNC_INTERVAL_MS`, timed from the end of the previous push so two never overlap) and pushes all local rows
where `synced_at IS NULL`. After a successful upsert it sets `synced_at = now()` locally.

**A Postgres trigger (`0010_sync_trigger` migration) automatically resets `synced_at = NULL`
whenever a row is updated with real data changes.** This means any UPDATE to an already-synced
row (crossing detector setting `start_time`, API updating `category_id`, etc.) will be
re-synced automatically on the next cycle.

How the trigger decides what counts as a "real" change vs. the sync worker marking a row:
- Sync worker does `SET synced_at = now()` → `OLD.synced_at ≠ NEW.synced_at` → trigger passes through
- Any other UPDATE → `synced_at` unchanged → trigger sets it to `NULL` → sync picks it up

**Lost-update guard (`markSynced` in `supabase.js`) — do not simplify it away.** The
worker snapshots dirty rows, spends a second or two upserting them, then marks them
synced. Marking by `id` alone silently destroys any local change that landed in
between: Supabase keeps the pre-change value, the row is flagged clean so the push
worker never revisits it, and `configSync` then overwrites the local value with the
stale remote copy (its only protection is "don't touch locally-dirty rows"). On
2026-08-07 this wiped the chip `start_time` of 3 of 19 runners mid-race — snapshot at
14:53:25, starts confirmed 14:53:27, a configSync pull reverted them at 14:53:55,
0.7 s before their finish reads, which then credited gun time instead of real netto.
So the stamp is conditional on Postgres's `xmin` system column (the xid of the last
transaction to write the row) captured in the same snapshot:

```sql
UPDATE <t> SET synced_at = now() WHERE id = $1 AND xmin::text = $2
```

A row that changed keeps `synced_at` NULL and is simply re-pushed next cycle with its
current value. The log reports it: `Synced N rows from <t> (M changed mid-push — left
dirty, will re-push next cycle)`. `__xmin` is stripped in `rowToSnake` so it never
reaches Supabase. The one deliberate exception is the `checkpoint_observations`
23505 retirement path, which stamps unconditionally because that row is being retired
rather than pushed.

**Push excludes Supabase-owned columns** (`PUSH_EXCLUDED_COLUMNS` / `toPushRow` in `supabase.js`):
`events.club_id`, `participants.registration_id`, `participants.removed_at`. Supabase sets them, hosts only
pull them (configSync still maps them). A PostgREST upsert only updates the columns in the payload, so
omitting them preserves Supabase's value; sending them would let a participant row that went dirty on a
host before Supabase set `removed_at` push `NULL` and silently un-remove the runner. A new column that
only Supabase writes goes in that map. The admin check-in's participant upsert (`checkinParticipantRow` in
`backend/src/lib/checkinParticipantRow.js`) obeys the same map. The push's stale-category cleanup
(`deleteStaleCategories`) skips registration events, whose category deletes the Supabase trigger refuses.


**Rules when adding new tables or mutation paths:**
- Every new table that syncs to Supabase needs a `trg_reset_synced_at_<table>` trigger added to the migration
- You do NOT need to manually reset `syncedAt` in route handlers — the trigger handles it
- If you bypass Drizzle and write raw SQL updates, the trigger still fires automatically
- `gate_crossings` and `checkpoint_observations` are insert-only — no trigger needed there

## SMS check-in API endpoints

- `POST /api/events/:eventId/sms/checkin` — send check-in SMS to specific participants (`{ participantIds }`)
- `POST /api/events/:eventId/sms/checkin-all` — send check-in SMS to all participants with phone numbers who haven't been sent one yet
- `POST /api/participants/:id/checkin` — admin check-in (writes to Supabase, reverse sync pulls to local)
- `GET /api/events/:eventId/documents` — list event documents (acknowledgements, required docs)
- `POST /api/events/:eventId/documents` — create event document
- `PATCH /api/documents/:id` — update event document
- `DELETE /api/documents/:id` — delete event document
- `GET /api/events/:eventId/secrets/checkin-pin` — get check-in PIN from Supabase
- `POST /api/events/:eventId/secrets/checkin-pin` — generate new check-in PIN
- `GET /api/events/:eventId/secrets/checkpoint-pin` — get checkpoint-agent PIN from Supabase (separate secret from check-in PIN)
- `POST /api/events/:eventId/secrets/checkpoint-pin` — generate new checkpoint-agent PIN
- `POST /api/events/:eventId/sync/checkins` — trigger immediate checkin reverse sync

**Consent warning at check-in.** A runner added by a buyer or captain whose registration is still `consent_state = 'awaiting'` is hidden from the public results (`participants_public`), and only Supabase knows it. `GET /api/events/:eventId/consent-pending` reads Supabase per request and stores nothing on the host (`backend/src/lib/consentPending.js`): `{ data: { [participantId]: { role: 'adult'|'minor' } }, online }` for the host's live participants whose registration is `confirmed` and `awaiting`, ids and the role only; offline or on an error `{ data: {}, online: false }`. `POST /api/participants/:id/consent-office` is the organizer panel's „Podpisany w biurze” for the desk: it calls `mark_consent_office` (the only writer of the `consent_acceptances`; a child's entry gets the minors-only consents too) and writes one `organizer_actions` row `consent_office` with `payload: { via: 'timing_host' }`, null ip and user agent, and the club owner as actor (the host has no user session); 409 `not_awaiting` when the RPC refuses, 404 for a participant without a live registration, 503 offline. The admin's check-in (participants table, Zespoły per person and „Zamelduj drużynę”) asks first when somebody being checked in is pending (`ConsentCheckinDialog`, `frontend/src/lib/consentPending.js`): „Podpisał(a) w biurze” marks each and then checks in (a 409 counts as done), „Zamelduj bez zgody” only checks in, „Anuluj” does nothing; a child's dialog names the parent or guardian. Zespoły shows „Bez zgody: N” and a marker per member. Offline nothing is shown and nothing blocked.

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

## Event scraper & enrichment pipeline

Standalone scripts (not API endpoints) that scrape Polish running event websites, enrich with AI, and publish to the `calendar_events` Supabase table. See [docs/scrapers.md](docs/scrapers.md) for full pipeline documentation.

### Data sources (43 scrapers)

pomiarczasuatelier.pl was dropped on 2026-03-28: its sign-ups all go through dostartu.pl, which the dostartu scraper already covers with better data. biegiwpolsce.pl was dropped on 2026-11-04: the site blocks automated clients and its terms forbid bulk download.

| Source | Events/year | Method | Data quality |
|--------|-------------|--------|--------------|
| maratonypolskie.pl | 500+ | Playwright (HTML tables) | Low (listing only, no reg URLs; a name the listing cut with "..." is read from the detail page. robots.txt allows only Googlebot; kept by operator decision 2026-11-26, since about 1/6 of upcoming calendar events come from it alone) |
| b4sportonline.pl | 100+ | fetch+Cheerio (AJAX pagination) | Medium (city, name, date, reg URL, some distances) |
| datasport.pl | 200+ | Cheerio (detail pages) | High (distances from h4 headings) |
| elektronicznezapisy.pl | 300-500 | Cheerio + dostartu API enrichment | Medium-High |
| dostartu.pl | 250+ | REST API (JSON), public listing plus a `panel=1` pass for unlisted (`mainPromo = false`) competitions, e.g. those behind white-label hosts like zapisy.domtel-sport.pl | **Highest** (structured classifications) |
| timekeeper.pl | 50-150 | Cheerio (internal events only) | Good (regulamin PDFs, organizer sites) |
| lumisport.eu | 5-15 | WC Store API (JSON) + Cheerio for regulamin | High (structured distances + prices, direct registration URLs; undated events dropped) |
| protiming24.pl | 20-30 | Cheerio (StartMeta listing) | Medium (Szczecin-area timing co; date+city from gcal link, registration + HTML regulamin URLs from listing) |
| superczas.pl | 30-40 | Cheerio (listing + detail pages) | High (Olsztyn/Warmia timing co; date+city+deadline from listing, distances+regulamin PDF from detail page) |
| bgtimesport.pl | 30-50 | Cheerio (listing + detail + regulamin pages) | High (Bielsko-Biała/Silesia timing co; per-bieg prices + distances, regulamin PDF, organizer website) |
| rajsportactive.pl | 8-12 | Cheerio (single listing page) | Medium-High (Sieradz/Łódzkie timing co; date+city+regulamin PDF from listing, distances + kids signal harvested from registration buttons) |
| sport-time.com.pl | 10-20 | Cheerio (single listing page) | Medium (Gryfice/Zachodniopomorskie timing co; name+date+city+registration+HTML regulamin from listing; distances extracted from name where present) |
| wbtiming.pl | 20-40 | Cheerio (calendar listing + detail pages) | High (Grudziądz/Kujawsko-Pomorskie timing co; date+name+badge from listing, location+distances+regulamin PDF+reg URL from detail pages; cycling events skipped) |
| czasomierzyk.pl | 10-20 | Cheerio (single listing page + formularz detail pages) | Medium (Mazowsze-area timing co; date in YYYY-MM-DD from listing, city from Miejscowość column, distances + kids signal + regulamin PDF from formularz.czasomierzyk.pl/<id> detail pages) |
| kepasport.pl | 10-20 | iCal feed (/wydarzenia/?ical=1) | Medium-High (Małopolska/Podkarpacie timing co; date+name+city from iCal, regulamin PDF extracted from URL-decoded DESCRIPTION, registration embedded on event page; no detail page fetches) |
| zapisy.inessport.pl | 15-25 | Cheerio (single listing page) | Medium-High (Łódź-area timing co; grouped + standalone events, date from Polish month spans, regulamin + website from buttons, registration from own form system; cycling events skipped) |
| aleczas.pl | 15-30 | Cheerio (single listing page) + dostartu API enrichment | Medium-High (Mazowsze-area timing co; date+city+distances+registration from listing; dostartu-linked events enriched via API for prices/deadline/regulamin/website; cycling events skipped) |
| maratonczykpomiarczasu.pl | 15-30 | Cheerio (paginated listing, Drupal 7) | Medium-High (Wielkopolska/Zachodniopomorskie/Kujawsko-Pomorskie timing co; date+city+voivodeship+distances+registration from listing; machine-readable ISO dates; non-running events skipped) |
| timing4u.pl | 15-25 | Cheerio (single listing page) | Medium (Śląsk/Silesia timing co; date+city+registration from listing; registration URL points to dostartu.pl or elektronicznezapisy.pl — dostartu events auto-enriched by pipeline; triathlon events skipped) |
| zapisyonline.pl | 30-40 | Cheerio (paginated listing + detail pages) | High (Triso.pl registration platform, Mazowsze/Podkarpacie-heavy; date+city from listing, structured distances + kids/adult type + regulamin (PDF or .docx, since organizers upload both, or a Google Docs/Drive address pasted into the description next to the word regulamin) + organizer website from detail page; voivodeship emitted from the detail page's `.address` postal code, NOT geocoded, because the listing city alone is ambiguous (bare "Kosakowo" geocodes to the Warmian village, not the Pomeranian one); detail page is canonical registration URL; prices/deadline left to enricher; cycling events skipped) |
| foxter-sport.pl | 60-100 | Cheerio (single /list table + /<slug> detail pages) | High (custom-PHP timing co, Wielkopolska/Kujawsko-Pomorskie-heavy; date+city from listing table, structured distances + regulamin PDF + kids flag from detail page; /<slug> detail page is canonical registration URL since the register button needs login; prices/deadline behind login → left to enricher; triathlon/open-water/cycling/moto events skipped) |
| herkules.org.pl | 15-20 | fetch + Tribe REST API (The Events Calendar JSON) | Medium-High (Pomorskie/Zachodniopomorskie timing co "Pomiar Czasu"; name+date+city+registration URL + authoritative event_types from Tribe categories (Bieganie/Nordic Walking/OCR); registration URL points OUT to b4sportonline.pl or inws.info; voivodeship NOT emitted (source region data unreliable) → geocoded from city; distances/prices left to enricher; SUP/cycling/MTB/triathlon-only events skipped) |
| zapisyvaldano.pl | 5-15 | Cheerio (Laravel listing + detail pages) | High (VALDANO organizer/timing co, Pomorskie/Kujawsko-Pomorskie; GRAND PRIX CROSS POLSKA series + standalone runs; name+town from the /events listing (the card shows "13 gru" with no year since a 2026 redesign, so the date comes from the detail page's "Początek wydarzenia"), an intermittent "One moment, please" page is waited out and retried, a listing that parses nothing throws; structured prices + deadline + regulamin PDF + competition names from /event/<id> detail page; detail page is the canonical registration URL since /register 302s to a login that strips the event id; event_types from umbrella name with NW mined from "Marsz z kijami" sub-races when umbrella has no style; distances in regulamin PDF → left to enricher; voivodeship geocoded from city) |
| pomiaryczasu.pl | 8-15 | Cheerio (homepage table) | Medium (Pomiary Czasu multi-sport timing co, Śląsk/Beskidy — Ustroń/Ujsoły/Daleszyce/Kije; future events in one homepage `table.events_list`; umbrella + grouped sub-races collapsed into one event; RUNNING-TYPE WHITELIST on "Typ zawodów" — only Zawody Biegowe/Nordic Walking/Bieg Przeszkodowy kept, drops Road Maraton=cycling, MTB, Biegi narciarskie=skiing, triathlon, etc.; date+name+type from listing, registration_url=/registration/<slug> (source's own button, id preserved), source_url=/event/<slug>, website from detail "Strona www"; distances mined from sub-race names; location geocoded from city; prices/regulamin/deadline → enricher; a bare announcement (no sign-up link, no declared site: name, date and type only) is skipped, and a known row with no link is re-read every run until it has one) |
| e-gepard.eu | 10-30 | Cheerio (Laravel `list-contest-all` table + `show-contest/<id>` detail pages) | Medium (RFID.Zone multi-sport timing/registration co, nationwide; date+name+city from listing table, organizer/regulamin PDF/competition names + per-sub-race "Zapis do" deadline from detail page; registration_url=source_url=`show-contest/<id>` (e-gepard hosts its own registration, status "udostępnione do rejestracji"); NON-RUNNING BLACKLIST on event name drops cycling ("na szosie"/"rajd"/"masa krytyczna"), open-water/ice swimming, XC skiing ("narciar"), du-/triathlon; future-only filter (listing has all events); event_types umbrella-first with NW mined from sub-races; distances mined from names where present; prices/website → enricher; voivodeship geocoded from city) |
| pifsport.com.pl | 3-15 | fetch + WP REST posts API (JSON) | Medium (Pifsport timing co, Małopolska/Podkarpacie; events are WordPress posts in the "aktualne imprezy" category (id 5) — full post HTML returned by the list endpoint, no detail fetches; name+date+location+distances mined from semi-structured prose (`data:`/`miejsce:`/`konkurencja:`) in post content, registration + regulamin PDF hrefs from post-body buttons; SKIING BLACKLIST drops biegi narciarskie/narciarstwo (pifsport's other big line) — merge SKIP_KEYWORDS doesn't cover skiing; date resolved content `data:` → excerpt `data:` → termin → title → slug to survive organizer year typos; registration_url from the source's own "LINK do ZGŁOSZEŃ" button (whitelisted hosts: e-gepard.eu / Google Form), regulamin PDFs on pifsport's server; past events filtered by date; prices/website/voivodeship → enricher + geocoding) |
| time-sport.pl | 30-50 | Cheerio (NinjaTable listing + detail pages) | High (Time-Sport RFID timing co, Śląsk-based but nationwide; all events in one server-rendered NinjaTable on /zapisy/ — date+name+city+**voivodeship**+dyscyplina straight from the table, voivodeship emitted directly (not geocoded); each row's 3rd anchor is the canonical /zapisy-DD-MM-YYYY-<slug>/ detail page = source_url+source_id; DYSCYPLINA gating keeps Bieg/OCR/Nordic Walking/Trail, drops MTB/triathlon/pływanie/kolarstwo; registration flows OUT to dostartu — detail page exposes the dostartu statute PDF, id extracted → registration_url=dostartu.pl/zawody/<id> (auto-enriched by pipeline apiEnrich for prices/distances/deadline); multi-line name cells split on <br>, umbrella=first line, full text drives is_kids; distances → enricher) |
| plus-timing.pl | 6-20 | fetch + JSON API (DataTables source) | Medium-High (Plus Timing co, Wielkopolska/Poznań-area; ALL fields from one call `wyniki.plus-timing.pl/api/api_dt.php?action=api_get_zapisy_biegi` — no detail fetches; not WordPress; multi-sport co → RUNNING-DISCIPLINE WHITELIST on `dyscyplina` keeps only "bieg uliczny"/"bieg(i) przełajow*", drops MTB/gravel/triathlon/kolarstwo/aquathlon/BnO orienteering/standalone kids; registration plus-timing-hosted at /zgloszenia/<slug>/ = registration_url=source_url (ISO-8859-2 form, event-specific content verified); regulamin_url + organizer website from API; is_kids recovered from a kids sibling sharing the umbrella base name; date in YYYY-MM-DD, undated 0000-00-00 rows dropped; distances `|`-split with Bieg/NW prefixes stripped + Polish decimal comma→dot; prices/deadline NOT in API → enricher; voivodeship geocoded from city) |
| biegnijmy.pl | 15-25 | Cheerio (zapowiedzi + imprezy calendar, custom PHP) | Medium-High (Rozbiegany Koszalin regional portal, Zachodniopomorskie — Koszalin/Białogard/Świdwin/Tychowo/Karlino/Manowo/Świeszyno; all events as `tr.bieg` rows on index.php?plik=zapowiedzi (upcoming, from today on) plus the archive index.php?plik=imprezy&co=<YEAR>- (current+next year), which lists only events from today BACKWARDS, so reading it alone, as until 2026-11-08, saw every race on or after its date, no detail fetches; clean ISO date+city, name from td.czarny, distances from "Dystans:" row, regulamin PDF + STRONA BIEGU website from anchors; source_url=the event page linked from the name cell (/<slug>-<year>); registration_url=the row's ZAPISY page index.php?kat=zapisy/<id>-<city>&plik=zapisy, which hosts biegnijmy's own sign-up form (says "ZAPISY ELEKTRONICZNE ZOSTAŁY ZAKOŃCZONE" once closed), null when the row has no ZAPISY button; NO discipline field → RUNNING FILTER by name drops cycling (rowerowy/kolarski/MTB)/triathlon/swim/ski + CANCELLED (odwołane), mixed bieg+rower events keep running distances; is_kids + event_types (trail/NW/charytatywny/uliczny) mined from name+distances; declared STRONA BIEGU kept even if Facebook; voivodeship geocoded from city; prices/deadline → enricher) |
| motivato.pl | 120-150 | Cheerio (single Astro-rendered listing page) | Medium-High (editorial running portal, NOT a registration platform — so it covers events that register on their OWN sites, the structural blind spot every timing-co scraper shares: measured 2026-08-27, ~21 of 123 dated events were absent from calendar_events, skewed to mountain/ultra/trail + marquee city races; ALL fields from ONE fetch of /kalendarz-biegowy/ — detail pages add nothing, zero detail fetches; name+ISO date+city+distances+surface straight off `article[data-race-item]` data-* attributes; current-year window only (Aug→Dec); 16 "termin przybliżony" rows dropped (bare data-date); voivodeship NOT emitted (source files Łomnica-Zdrój under dolnośląskie) → geocoded from city; the single "Sprawdź zapisy" outbound link is editorially curated and often is NOT registration, so it is ROUTED by destination — .pdf/regulamin path → regulamin_url, verified registration-platform host or zapisy./rejestracja./formularz. subdomain → registration_url, everything else → website; malformed `https://http://…` hrefs repaired, tracking params stripped, and a link reused across multiple events is dropped entirely (motivato attaches one URL to unrelated races); prices/deadline → enricher) |
| biegigorskie.pl | 170-180 | Cheerio (one table per year) | Medium-High (the Polish mountain-running calendar — editorial, single-discipline, so it reaches organizer-run mountain/trail/ultra races the timing platforms never list: measured 2026-09-17, 5 of its 40 future rows were absent from calendar_events; one page per year at /kalendarz-<YEAR>/, a server-rendered Supsystic table, no detail fetches; cells addressed by `data-x` column index with values split across `<br>`; STYLE TAGS FROM THE ICONS (`ultra-2.png` → ultra, cross/anglosaski/alpejski/dlugi → trail, `ULICZNY-1.png` → neither) because mountain race names rarely carry a style word; distances filtered to bare number+unit so the interleaved climb figures (`~500mUp`, `(+/-940m)`) never become races; cycling and run-kayak rows dropped by icon; foreign races dropped on the country line; ZAPISY link → registration_url and often an organizer's own b4sport subsite, WYNIKI means the edition is run → null; name cell's link → website; future rows only; no regulamin published → enricher; voivodeship geocoded from city) |
| super-sport.com.pl | n/a | Cheerio (`/zapisy-formularze.html` listing + detail pages) | Medium (date, distances and regulamin from the detail page's label/value table; the detail page is the registration URL) |
| zmierzymyczas.pl | 25-40 | Cheerio (homepage listing + detail pages + `/edit/` form fee) + portal JSON API (`portal-api.zmierzymyczas.pl/api/v1/events`, listing only) | Medium-High (Opolskie/Dolnośląskie timing co; old site: town peeled off the free-text "Miejsce" venue cell, regulamin via `pickRegulaminFromDom`, known ids with no registration URL re-checked until the date passes; portal.zmierzymyczas.pl (the 2027 editions, e.g. Maraton Komandosa; the old site links those with absolute hrefs, which the old parser skips): one listing call gives name, date, city, voivodeship, distances, individual entry prices (office-only, merchandise and per-team prices left out), deadline, the regulamin-typed document and the organizer's declared website; registration_url = source_url = `portal.zmierzymyczas.pl/events/<slug>` (the link the old site uses and the SPA route); source_id `portal-<uuid>`; columns from `20261214140000_scraper_zmierzymyczas_portal.sql`) |
| zapisy.raatiming.pl | n/a | Cheerio (homepage listing + event and form pages) | Medium (date parsed from the event name in several formats; distances, registration, regulamin and organizer website from the event and form pages) |
| chronotex.pl | 15-25 | Cheerio (`/zawody/` listing + `/opis-zawodow/?id_zawodow=<id>` detail pages) | High (Chronotex timing co, Skierniewice-based, races in Łódzkie/Śląskie/Małopolska/Podkarpacie/Mazowsze/Lubelskie; date+name+town from the listing, distances from the "Opis zawodów" cell, fees + online deadline from "Wpisowe i wpłata", regulamin from its own "Regulamin zawodów" row, declared "Strona WWW"; registration_url = the "Zarejestruj się" button `/rejestracja/?id_zawodow=<id>`, or the detail page once registration closes; a kids subtitle in the listing name cell is kept so the youth races never merge into the main race; every detail page re-read on each run; the detail page lists participants, which is never read) |
| botaniczna5.pl | 40-50 | iCal feed (`/events.ics`, Events Manager) + Cheerio event pages | Medium-High (Botaniczna Piątka, one organizer's 5 km cross-country series in botanical gardens in about a dozen cities, four editions a year; plus-timing lists each edition as one cycle entry dated 0000-00-00, so plustiming drops it; date+name+city+voivodeship (+GEO) from the feed, which holds upcoming events only; registration_url = the page's "Zapisz się" button, the cycle's plus-timing form shared by every city of an edition; regulamin = the main-distance PDF, kids documents left out before `pickRegulaminUrl`; is_kids from the kids section; no style tag (names carry no style word); the Kaunas edition and the virtual one dropped; prices/deadline → enricher; source_id = slug) |
| sts-timing.pl | 10-60 upcoming | EventON calendar AJAX (`POST /?evo-ajax=eventon_get_events` with the nonce from `/wydarzenia/`) + WP REST `event_type` taxonomy + `zapisy.sts-timing.pl/<id>/` pages | High (STS-Timing, Toruń-based, nationwide: city runs such as Bieg Niepodległości Warszawa/Gdynia/Kraków, charity runs, plus triathlon/cycling, which are dropped by EventON type and by name; the date, town, organizer and the "Zapisy do wydarzenia" button come from the calendar cards in one call, no single-event page is read; registration_url = that button, kept only after a fetch shows a 2xx non-login page naming the race (a Warsaw login wall and a Gdynia series form failed on 2026-11-07); for STS-hosted sign-ups the zapisy page gives distances + fees from `<select id="distance">` options and the "Regulamin / Rules" PDF via `pickRegulaminFromDom`; otherwise distances are kilometres from the card description; website = the card's organizer link unless it is a contact page; robots.txt declares `Crawl-delay: 2000`, so sts-timing.pl itself gets only 4 requests a run) |
| biegiwlkp.pl | 5-15 upcoming | iCal feed (`/events.ics`, Events Manager) + Cheerio event pages | High (Biegi.Wlkp / Stowarzyszenie Biegiemwlas, Poznań: its own calendar of the cross-country runs it organises in Wielkopolska, the Marcelin and Puszczykowo cycles, Poznańska Triada Biegowa, Łękno; same theme as botaniczna5; date+name+city+voivodeship (+GEO) from the feed, which holds upcoming events only; registration_url = the page's "Zapisz się" button (a plus-timing.pl/zgloszenia/<cycle> form, null while it still points at the bare plus-timing results page); website = the event page (the organiser's own); regulamin = the main PDF, kids documents left out before `pickRegulaminUrl`; distances from `.event-distance` ("5/10 km" → "5 km, 10 km"); is_kids from the kids forms; style only from the name; prices/deadline → enricher; source_id = slug)
| ultimasport.pl | 10-15 upcoming | Cheerio (`/zapisy/` listing table + `formularz.ultimasport.pl/<id>` form pages) | Medium (Ultimasport timing co, Dolny Śląsk: Strzelin, Ząbkowice, Wałbrzych, the Sudety; one listing table holds every form ever opened (date, town, name), so only upcoming ones are fetched; distances from the form's entrants-per-classification table, regulamin from its "Regulamin" button via `pickRegulaminFromDom`; the form page is registration_url and source_url, verified by its `<h1>` naming the event; fees and deadline sit behind the login → enricher; cycling, MTB/XC, triathlon, swimming, ski, roller, orienteering, motor events and walked rajdy/marsze/maratony piesze dropped by name, and a ski race whose name has no ski word dropped by its regulamin PDF (pdftotext + `looksLikeSkiRegulamin` in `lib/nonRunningSport.js`); the site's regulamin §3.6/§9.3 restrict reuse, scraped by operator decision 2026-11-08 since robots.txt allows it) |
| catchtime.pl | 20-25 | Cheerio (`/zawody-aktualne/` Elementor listing + race pages) | Medium-High (CatchTime timing co, northern Mazowsze: Przasnysz, Maków Mazowiecki, Jednorożec, Płońsk, Różan; WordPress + Elementor with no event post type in REST; date+name+town from the listing, where each race is an Elementor section linked through Happy Addons' `data-ha-element-link` (only the section's link is read, an inner column can link an older page); the listing date wins over the slug's DDMMYYYY, which is not maintained; distances from the description and schedule before WPISOWE, fees from the WPISOWE block, regulamin via the picker (the button label "REGULAMIN" carries the token); registration_url = the first "ZAPISZ SIĘ" button, a catchtime.pl Fluent Forms page for that race, empty once the race is over; is_kids from kids races on the page; style from the name, NW from the page only when the name has none; cycling dropped by name; every upcoming race page re-read on each run; source_id = page slug)
| zapisy.info | 20-40 upcoming per year | Cheerio (`/imprezy/` for open events + a bounded walk of sequential `/imprezy/<id>/` pages) | Medium-High (CMTECH registration platform, Kashuby/Pomorskie: the Kaszuby Biegają cycle, Festiwal Biegów Polski Północnej in Wdzydze, plus MTB Pomerania cycling (dropped); no sitemap and `/imprezy/` lists only events open for registration, so ids are walked from 60 below the highest known id until 15 consecutive 404s; date+place from the sidebar, distances from the per-race participant links and the name, deadline from the page's `runCountdown(...)` while open, regulamin from `/media/regulations/` via the picker; registration_url = the event page only when it carries the Zapisy tab (the tab itself 302s to a login that keeps the id); season passes (`zapisy na całość`), cycling and conferences dropped; prices in the regulamin → enricher; source_id = numeric id) |
| etiming.pl | 5-15 upcoming | Public JSON API (`api.etiming.pl/events/` paginated listing + `/events/<slug>/` detail) | High (eTiming, Sandomierz timing co, Świętokrzyskie/Podkarpacie: Liga Biegowa TSA, Gorzycka 5, Tropem Wilczym, Rymanów-Zdrój; the site is a Vue SPA, so everything comes from the API; only upcoming events get a detail fetch; date+city+lat/lng from the record, distances from distance names, else the description's „Dystanse” list or „Trasa liczy N km”; prices per start (distance fees and price tiers, never a multi-stage season package); deadline = `registration_close` (a 00:00 close ends the day before); regulamin = `regulations_file`; registration_url = `/e/<slug>/register` only while `status` is `open`, the condition under which the SPA itself shows „Zapisz się”; style from name+subtitle, NW from the competitions only when those carry none; enduro, cycling and rajdy dropped by name/subtitle; source_id = slug) |
| raxero.com | 3-10 upcoming | Cheerio (home page cards + edition pages) | High (registration and timing platform from Kielce: Ultra CK Maraton, Kielecki Bieg Sylwestrowy, Bieg Lisów Jędrzejów, I Zimowy Bieg Górala in Laliki; robots.txt allows everything; the home page lists upcoming editions (`/wydarzenie/<eventId>-<slug>/<editionId>-<slug>`, edition id = source_id); each edition page gives the name (`<title>`), date and venue from the hero (town cut off the venue, capitals written as a name), lat/lng from its inline script (voivodeship by reverse geocode), distances from the distance tab labels or the route table's GPX length, prices from each tab's price table, the deadline from „Zapisy zakończone (termin upłynął …)” or the last price tier, the regulamin from the `/storage/` link labelled „Regulamin”, and registration_url from „Zapisz się teraz!” (`/zapisz/…`, the id survives the login), else the edition page; MTB, triathlon and swim distances are left out of distances and prices, and an event with no running distance is dropped; every upcoming edition re-read on each run) |

### Pipeline architecture

```
scraper_* tables → scraper_all → calendar_events
        ↓               ↓              ↓
    (raw data)    (merged+enriched)  (public)
```

**Per-source tables:** `scraper_maratonypolskie`, `scraper_datasport`, etc. — raw scraper output, upserted by `source_id`.

**Merge table:** `scraper_all` — cross-source deduped + merged with priority (dostartu > timekeeper > elektronicznezapisy > datasport > maratonypolskie).

**Public table:** `calendar_events` — published rows with `status = 'pending'` or `'active'`. Admin approves via `/calendar-events` → "Do przeglądu" tab.

**All `scraper_*` tables are service_role-only** — `ENABLE ROW LEVEL SECURITY` plus
`REVOKE ALL … FROM anon, authenticated`. Supabase's default privileges on `public` grant
every new table to `anon`/`authenticated`, so a new scraper table is readable and
TRUNCATABLE by anyone holding the publishable key until you revoke it. Both writers (the
Fastify backend and the Python enricher) use `SUPABASE_SERVICE_ROLE_KEY`, which has
`rolbypassrls`, so the lockdown costs nothing. Include both statements in the
`CREATE TABLE` migration for every new scraper table.

### Running the full pipeline

The daily scrape (steps 1–4.5) and the data audit run as Orca automations on the host. The `scheduler` container's own 08:00 run is off unless `PIPELINE_CRON` is set. To trigger the container pipeline ad hoc:

```bash
# Trigger inside the running scheduler container
docker compose exec scheduler npm run pipeline

# Or use the wrapper (which does exactly that)
./scripts/daily-pipeline.sh
```

**The scheduler runs scrape + enrich only — it does NOT publish and does NOT run any claude-CLI step.** Specifically it runs (in `scheduler/src/pipeline.js` `STEPS`): run-scrapers → run-merge → run-dedup → run-geocode → run-enrich-flags → run-normalize → Python enricher (Ollama) → run-dedup → run-normalize → run-atest → publish-landing-pages → run-data-audit. It deliberately omits `run-publish.js` (publishing to `calendar_events` is a manual, human-reviewed host step) and the `claude`-CLI scripts `run-enrich-search.js` / `run-enrich-from-regulamin.js` (the backend image has no `claude`; run those on the host). On any non-zero exit it sends a SendGrid failure email; on full success with zero `scraper_all` rows merged/enriched today it sends a `[WARN]`. The final `run-data-audit` step is **`warnOnly`**: it writes nothing, and exit 2 means "found suspect rows" — the scheduler mails a `[WARN]` with the report and CONTINUES rather than aborting the run. A 10:00 watchdog emails `[ALERT]` if the pipeline didn't run in the last 26h. **The pipeline runs the `leszyrun-backend` and `leszyrun-enricher` images, which nothing rebuilds on merge**: on 2026-12-08 they dated from 2026-11-25 and 2026-11-09, so two weeks of scraper and enricher fixes had never run nightly. At the start of every run the scheduler compares each image's build time with the newest commit on `main` touching its code (`scheduler/src/imageFreshness.js`, the public GitHub API) and mails `[WARN] LeszyRun pipeline runs stale images` with the rebuild command (`docker compose --profile docker --profile run-once build backend enricher`, from an up-to-date `main`); it never stops the run.

To run individual steps manually (debugging):

All backend steps run on the HOST (the backend is native; there is no long-running
backend container to exec into):

```bash
cd backend && node --env-file=../.env scripts/run-scrapers.js                            # 1
cd backend && node --env-file=../.env scripts/run-merge.js --apply                       # 2
cd backend && node --env-file=../.env scripts/run-dedup.js --apply                       # 3
cd backend && node --env-file=../.env scripts/run-geocode.js --apply                     # 4
cd backend && node --env-file=../.env scripts/run-enrich-flags.js --apply                # 5
cd backend && node --env-file=../.env scripts/run-normalize.js --apply                   # 6
docker compose --profile run-once run --rm enricher python -m enricher run              # 7
# Step 8 finds source URLs ONLY (registration_url + regulamin_url) — no field extraction.
# Step 8.1 extracts fields (distances, types, is_kids, prices, deadline, location,
# voivodeship) FROM the regulamin that step 8 located. The regulamin wins on
# distances EXCEPT when its set only SUBTRACTS from the scraper's. A rules
# document that drops races and adds none is a stale edition of a recurring
# series, not a correction (dropsDistances() in scripts/lib/distances.js). The regulamin can be a PDF,
# a .docx, a plain HTML page, or a public Google Drive folder/file (per-distance
# regulamins) — acquireRegulamin() in run-enrich-from-regulamin.js handles all of
# them (PDF read natively by Claude; docx/html via textutil, Drive folder = download
# every file + pdftotext/textutil + concatenate). Both step 8 and 8.1 need the
# `claude` CLI, which is NOT in the backend Docker image — so neither does real Claude
# work in the automated scheduler (step 8's free dostartu apiEnrich aside). Run them
# from the HOST, where `claude`, `textutil`, and `pdftotext` are installed. Step 8.1
# must run AFTER step 8.
cd backend && node --env-file=../.env scripts/run-enrich-search.js --apply               # 8   (host)
cd backend && node --env-file=../.env scripts/run-enrich-from-regulamin.js               # 8.1 (host)
cd backend && node --env-file=../.env scripts/run-dedup.js --apply                       # 9
cd backend && node --env-file=../.env scripts/run-normalize.js --apply                   # 10
# Step 10.5 reviews what step 11 is about to publish. It needs the `claude` CLI,
# `pdftotext` and `textutil`, so it is host-only like steps 8 and 8.1. Default is
# report-only. `--apply` lets the fix agents open and merge pull requests.
cd backend && node --env-file=../.env scripts/run-prepublish-review.js                   # 10.5 (host)
# Step 10.2 decides the PZLA course atest (see "Course atest" below). The scheduler runs
# it too, but run it again after 8.1, which is where the regulamin's own claim comes from.
cd backend && node --env-file=../.env scripts/run-atest.js --apply                       # 10.2
cd backend && node --env-file=../.env scripts/run-publish.js --apply                     # 11
# Step 11.5 approves every complete pending event (isReadyToAccept, the admin's green badge:
# all required fields filled or locked "brak") dated today or later and not snoozed: status
# 'active' plus one admin_actions row each (payload { auto: true }). Incomplete rows stay in
# "Do przeglądu". Dry run by default; --apply writes.
cd backend && node --env-file=../.env scripts/run-auto-approve.js --apply                # 11.5
cd backend && node --env-file=../.env scripts/publish-event-pages.js --apply             # post (manifest + OG images to Storage; commit public/data-version.json)
cd backend && node --env-file=../.env scripts/run-data-audit.js                          # post (read-only report; exit 2 = findings; includes a name whose year is earlier than its date)
```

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

See [enricher/README.md](enricher/README.md) for detailed documentation.

### Admin tools for calendar management

- **Do przeglądu** — `/calendar-events` → approve/reject pending events
- **Duplikaty** — `/calendar-events` → find and merge duplicate entries
- **Manual event entry** — `/calendar-events/new` — add events found on Facebook or elsewhere
- **Calendar events API** — `GET/POST/PATCH/DELETE /api/calendar-events`

### Potential future scraper targets

- **extremalny.pl** — OCR/obstacle races (50-100 events)
- **przeszkodowo.pl** — OCR/obstacle races
- **zawodybiegowe.pl** — all types (200-500 events)
- **ligabiegowa.pl** — road running league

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

## Data that persists across docker compose down

Named volume `pgdata` in docker-compose.yml. Never use anonymous volumes.
`docker compose down` is safe. `docker compose down -v` DELETES ALL DATA — warn user.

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

## RFID Audit Queries

DB credentials: container `leszyrun-db-1`, user `leszyrun`, db `leszyrun`.

The commands below are for the Mac's Docker database. A race timed on checkpoint1 has its
`gate_events` and `gate_crossings` only in that Pi's native Postgres, so run the same SQL
there over ssh: `PGPASSWORD=leszyrun psql -U leszyrun -d leszyrun -h localhost -f q.sql`
(plain `psql` fails authentication). Copy the query over as a file, because quoting through
ssh breaks. The Pi's journald keeps only the current boot, and reads below the event's
`rssi_threshold` are never stored, so `gate_events` is the only record of a past race.

**Investigation flow:** start with query 5 to get EPC → query 1 to check R700 saw the tag → if rows exist, use query 2 to check antenna coverage.

**1. Did the R700 see this EPC at all?**
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT received_at, antenna_port, rssi_cdbm, topic FROM gate_events WHERE epc = '<EPC>' ORDER BY received_at;"
```
Zero rows = hardware/RF issue. Rows present = detector logic issue.

**2. What did each antenna see for a participant?**
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT antenna_port, COUNT(*) as pings, MIN(rssi_cdbm) as worst_rssi, MAX(rssi_cdbm) as best_rssi FROM gate_events WHERE epc = '<EPC>' GROUP BY antenna_port ORDER BY antenna_port;"
```

**3. All pings for a race — full timeline**
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT ge.received_at, ge.epc, ge.antenna_port, ge.rssi_cdbm, p.first_name, p.last_name FROM gate_events ge LEFT JOIN participants p ON p.rfid_epc = ge.epc WHERE ge.race_run_id = '<RACE_RUN_ID>' ORDER BY ge.received_at;"
```

**4. Participants with no finish crossing**
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT p.first_name, p.last_name, p.rfid_epc, r.status, r.start_time, r.finish_time FROM results r JOIN participants p ON p.id = r.participant_id WHERE r.race_run_id = '<RACE_RUN_ID>' AND r.finish_time IS NULL ORDER BY r.start_time;"
```

**5. Find EPC by participant name**
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT first_name, last_name, rfid_epc FROM participants WHERE last_name ILIKE '%<NAME>%';"
```

**6. Find race_run_id for a recent race**
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT rr.id, rr.started_at, rr.status, c.name as category FROM race_runs rr JOIN categories c ON c.id = rr.category_id ORDER BY rr.created_at DESC LIMIT 10;"
```

**7. Ping density per minute — spot RF blackout windows**
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT date_trunc('minute', received_at) as minute, COUNT(*) as pings FROM gate_events WHERE race_run_id = '<RACE_RUN_ID>' GROUP BY 1 ORDER BY 1;"
```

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

## regulamin_url — pick the document that SAYS it is the regulamin

Polish timing sites publish several documents per event on one page: the regulamin
plus an oświadczenie/zgoda (consent form), a GDPR clause, a course map, a poster.
A scraper that grabs "a PDF from the page" writes the wrong one, and because the
enricher extracts prices, deadline and distances FROM the regulamin, one wrong link
silently empties those fields — or fabricates them (a model asked for a fee in a
fee-less document invents one; that is where the `0–500 zł` rows came from).

**Never select a regulamin by link order or by "it ends in .pdf".** Use the shared
picker — `backend/src/lib/pickRegulaminUrl.js`:

```js
import { pickRegulaminFromDom } from '../../lib/pickRegulaminUrl.js'
const regulaminUrl = pickRegulaminFromDom($, { selector: 'a[href$=".pdf"]', baseUrl: BASE_URL })
```

- A positive token (`regulamin`/`statut`) in the document's own filename wins outright,
  deny-list included — combined documents like `Regulamin_..._RODO.pdf` are real.
- Otherwise a known non-regulamin name (`oświadcz`, `zgoda`, `mapa`, `klauzula`, …)
  in the filename or the anchor text disqualifies it.
- The deny-list is matched against the **filename and anchor text only**, never the
  whole URL — datasport's regulamins live under `/zapisy/portal/regulaminy/`.
- Pass `requireToken: false` ONLY when the links already come from a
  regulamin-scoped section or API field (bgtimesport's `/zawody/regulamin/id/<id>`
  page, elektronicznezapisy's opaque `/download/<hash>/open`).

Two further gates run at enrichment time, both in `run-enrich-from-regulamin.js`:

- `looksLikeRegulamin()` (`backend/src/lib/looksLikeRegulamin.js`) — a **structural**
  test on the document text. A keyword test cannot work here: a consent form says
  "zapoznałem się z treścią regulaminu". It returns `regulamin` / `not-regulamin` /
  `unknown`, and **`unknown` is never treated as a rejection** — a scanned PDF or a
  link-hub PDF extracts to nothing, which is not evidence of being wrong.
- `dropUnsupportedFields()` (`backend/src/lib/extractionEvidence.js`) — deletes an
  extracted `price_from`/`price_to` when the source text contains no fee token at
  all, and likewise for `registration_deadline`. It only ever rejects.

A rejected `regulamin_url` never stays. `huntRegulamin()`
(`backend/scripts/lib/regulaminHunt.js`) first walks two clicks from that page, the
registration page and the website, following links labelled regulamin (and same-site
pages whose label names the race). It takes a document that passes `looksLikeRegulamin()`
for the race's name and states the race's date (an older edition, or another race of the
same organizer, names the race and the year too). Links are taken best first, a link naming
this year before one naming another; a page counts only when a regulamin link led to it and
its title or heading says regulamin, and its date must sit in the content, not the sidebar.
Found, it replaces the URL; not found, step 8.1 clears it
(the old `--null-bad-regulamin` flag is a no-op). `looksLikeRegulamin(text, { eventName })`
accepts a short one-page announcement (3+ sections, at most 6000 characters) that names
the race, and a document titled REGULAMIN whose last page is a consent form.
HTML text comes from cheerio (`htmlToText` in `scripts/lib/regulaminDocument.js`), not
`textutil`, which returned 838 characters of menu for a page holding a whole regulamin, and a
my.raceresult.com tab is read from its `/<id>/<tab>/config` (`InfoText` or `Data`).
`scripts/verify-regulamin-urls.js` applies the same check to every future row whatever
its `enriched_regulamin_at` (dry run by default, `--apply` writes `scraper_all` only), for
URLs written before these gates: the search step wrote its hits unchecked until #103.

Step 8.1 never mines a regulamin that dates another edition or event (`editionCheck`: it states dates near the race's year but never the race's day, read by `backend/scripts/lib/dateMentions.js`, twin of `enricher/enricher/steps/date_mentions.py`). It hunts for the right document; if none is found the URL stays and the row is listed as `edition_mismatch` in the run summary. Only a document that is not a regulamin at all gets its URL cleared. On 2026-12-14 Turbacz Summer Trail had been mined from the Winter Trail regulamin.

`scripts/run-data-audit.js` reports violations that already exist in the DB (see the
pipeline step list below).

## Course atest (PZLA certification)

A race page marks a distance „✓ atest” and lists it under „Atest PZLA” when that
course is in the PZLA register of certified courses
(http://www.taddziek.pl/rejestr_tras_atestowanych.html, plain http: its https serves
the hosting company's certificate). It is the only national list. It certifies a
course, not an edition, and has no date or URL, so it is matched by town, distance
(±50 m) and name (`backend/src/lib/atestMatch.js`), together with what the regulamin
says (`scraper_all.atest_claim`, extracted from the regulamin by both step 7, the Ollama enricher
(`atest_claim_from` in `enricher/steps/merge.py`), and step 8.1, Claude, behind the same
evidence gate: the document must mention atest, certyfikat or AIMS):

- **published** (`scraper_all.atest` → `calendar_events.atest`, `[{ km, certified_on, source }]`):
  the regulamin claims it and a valid register row matches at least half the name
  (`both`), or no claim and the town (and its adjective, „Opolski”, „Żorski”) removed
  from both names (`register`) with either at least half the name and a shared word
  that is not generic (niepodległości, półmaraton, …), or every word of the shorter
  name, generic or not, when both names carry the town, or when that row is the only
  candidate of its distance in a town with fewer than 20 register rows (Ryki's
  BIEG NIEPODLEGŁOŚCI; Warsaw's stays in review). A children's row or a nordic walking
  row without a run never gets one: a festival lists every distance on each row;
- **review only** (printed by `run-atest.js`, never shown): a regulamin that says the
  course has no atest (it wins over the register), a claim the register cannot back
  or backs with a void row, and a same-town same-distance near miss.

/kalendarz has an „Atest PZLA” filter (`?atest=1`, `hasCertifiedDistance` in
`public/src/lib/calendarData.js`); with the distance filter on, a race passes only when a
certified distance is inside it, so „Półmaraton” + atest means a certified half. List rows
carry a „✓ atest” tag. `atest` is one of `CALENDAR_FIELDS`, so it is in `events.json`.

**Taking an atest back:** `backend/scripts/revert-atest.js` (dry run by default,
`--apply` writes). `--id <scraper_all id>` nulls the atest in `scraper_all` and
`calendar_events` and adds `atest` to the calendar row's `locked_fields`, which is what
keeps the next daily run-atest + publish from putting it back (`--unlock` releases it).
`--run-log logs/atest-<ts>.json` restores every row a run changed to its value before
the run, where the row still holds that run's value; add `--lock` to keep it, or fix the
matching first, since the next run decides the same again.

A register row with any status („nie rozgrywa się”, expired, course changed) or
certified five or more years before the race does not count. The register is stored
in `atest_register` (service_role only); a failed fetch uses the stored copy.

## Fixing a scraper is not enough — force the re-merge

`run-merge` only reads raw rows where `merged_at IS NULL`, so re-running a fixed
scraper updates `scraper_<source>` and **`scraper_all` keeps the old value**. To
propagate a correction:

```bash
cd backend && node --env-file=../.env scripts/run-scrapers.js \
  --only <source> --force <source>          # --force re-fetches detail pages for KNOWN ids
# then clear the bookkeeping stamp so the merge reconsiders those rows:
#   UPDATE scraper_<source> SET merged_at = NULL;
cd backend && node --env-file=../.env scripts/run-merge.js --apply
```

`--force` is required: without it the scraper skips ids it already knows, so the
rows you are trying to fix are never re-fetched.

The merge nulls `enriched_at` / `enriched_regulamin_at` / `enriched_search_at` on
any row whose data changed, so re-run the enrichment steps afterwards — a
corrected regulamin usually yields prices, a deadline and distances the previous
pass could not see.

Then run `run-enrich-flags.js --apply` (the only writer of `is_kids`) and publish
just that source: `run-publish.js --source <source>` (dry run first, then
`--apply`). A full publish also writes every other pending diff, including
rewrites of past races.

**A re-scrape is authoritative for its own record** (`incomingWinsOver` in
`src/scrapers/index.js`): same source + same source_id replaces stored values, so
source regressions propagate too. That is deliberate — a URL the source no longer
publishes is not worth preserving — and `run-data-audit.js` flags the common case
(a regulamin filename whose year predates the event).

## Duplicate review — `run-dedup` reports what it will not merge

Besides the pairs it merges, `run-dedup.js` prints a **"Possible duplicates — NOT
merged"** list: same city, same date, name similarity above a low floor but below
the auto-merge bar. It never touches these; they are for the admin "Duplikaty"
tab. The auto-merge threshold must NOT be lowered to absorb them — the Krajenka
pair sits at jaccard 0.250 against a `> 0.25` bar, and dropping the bar starts
merging genuinely separate races that share a town and a date.

## Pre-publish review agents

`run-prepublish-review.js` runs between step 10 and step 11. It asks
`run-publish` in dry-run mode which rows it would write, keeps the ones that
fail `isReadyToAccept`, and gives each one to an agent that traces the missing
field down four layers: the projected `calendar_events` row, `scraper_all`,
`scraper_<source>`, and the live source page. The layer where the field
disappears is the layer with the defect.

**A diagnosis answers per field, not per event.** An event missing four fields
gets four verdicts, because those fields usually have four different causes. The
older schema asked for one verdict per event, and on 2026-09-18 an agent looking
at X-RUN Wielki Finał explained `price_from` and said nothing at all about
`voivodeship`, so that field was never diagnosed, never grouped and never fixed.
A field the agent skips now comes back as `needs-human` rather than as silence.

Findings are then grouped by the file they name, so forty events become about
ten defects. One fix agent per defect works in its own worktree, writes a
failing test first, and opens a pull request. A second agent reviews the diff
without seeing the fixer's reasoning, and only an approval reaches
`gh pr merge`. The reviewer runs on a different model from the fix agent
(`REVIEW_MODEL` = fable, `FIX_MODEL` = opus, in `reviewAgents.js`), and it
approves a diff that is correct, a general rule, tested and breaks no other case
even when it fixes only part of the reported defect, naming the rest in
`concerns` (#584 was held back for a place name that needed a migration).
See `.claude/skills/auditing-event-data/SKILL.md` for the method
itself.

**A reviewer asking for changes gets one revision round.** The concerns go back
to the fix agent in the worktree it already has, and the diff is reviewed again.
If it still does not pass, the pull request and its worktree are LEFT IN PLACE
and named in the closing log line, because deleting the worktree throws away the
only checkout where the change can be revised. #163 and #164 were orphaned that
way.

A branch name is derived from the defect, so the same defect asks for the same
branch every run. **A defect whose pull request is already open is skipped, not
re-fixed** — the previous run already offered a fix and a revision and a reviewer
objected to both, so a third agent would spend money repeating the argument. A
leftover branch with no open pull request is deleted before the new worktree is
made.

**Whether a pull request exists is GitHub's answer, not the agent's.** The
orchestrator runs `gh pr list --head <branch>`. #161 was pushed and opened by an
agent that then reported failure, and it appeared in no report at all.

**A merged fix is propagated to the rows it was measured against.** A scraper fix
re-scrapes that source with `--force` and clears `merged_at` so `run-merge`
reconsiders the rows. An **enricher** fix clears `enriched_at`,
`enriched_search_at` and `enriched_regulamin_at` on the rows in its blast radius,
because the enricher only reads rows it has not enriched yet and so never
revisits its own mistakes — on 2026-09-18 a merged enricher fix measured at 60
rows repaired none of them, because only `sources/<name>.js` was recognised. A
fix to shared code (`backend/src/lib/`, the merge) is left to the nightly
re-scrape and said so in the log rather than silently skipped.

**`absent-at-source` and `needs-human` verdicts are recorded in the
`prepublish_verdicts` Supabase table** (`source`, `source_id`, `field`,
`verdict`, `summary`, `evidence`, `decided_at`), one row per field of an event.
Two things read it: the step itself skips a field settled within the last 30 days
instead of paying an agent to re-derive it, and `GET /api/calendar-events`
attaches the verdicts to each row as `field_verdicts` so the admin list shows
*organizator nie podał* next to the blank column. The verdict expires after 30
days because an organizer who has published nothing today may publish next month.
It NEVER writes `locked_fields` — a field is still locked by a person pressing
"brak", since an automatic lock would block the real value forever once the
organizer published it.

Run it by hand the way you run every other step:
`cd backend && node --env-file=../.env scripts/run-prepublish-review.js`, and add
`--apply` when you want the fix agents to open and merge pull requests.

`scripts/prepublish-review.sh` is the adapter for the scheduled run, and nothing
else needs it. It supplies a working directory, a log file, and an exit code
launchd does not read as a failure. It also skips the run unless a scrape
finished today. The daily scrape runs on the host as an Orca automation and
leaves `backend/logs/scrapers-<timestamp>.json`. A scheduler-container run, which
is off unless `PIPELINE_CRON` is set, leaves `logs/last-pipeline-ok.json`
instead, since the container writes no file under `backend/logs` that the host
can read. The adapter accepts either. Pass `--force` to review anyway.
`scripts/launchd/run.leszy.prepublish-review.plist` schedules the adapter at
14:00 with `--apply`. Drop that argument from the plist to make the scheduled run
report-only. launchd also needs Full Disk Access to reach a repository under
`~/Documents`. Without it the job exits 126 and logs `Operation not permitted`.

The step reports and changes nothing unless you pass `--apply`. Nothing opens a
pull request or merges one without it. Measured on 2026-09-11, one diagnose agent costs
about $1, so a queue of forty events is a real amount of money and of plan
usage. `--limit` bounds it.

The orchestrator enforces four limits itself rather than asking an agent to
respect them, because the step merges without a person reading first:

- Diagnose agents run with `SUPABASE_*`, `DATABASE_URL` and the other keys
  stripped from their environment. Every row they need is in the prompt.
- It rejects a pull request that touches anything outside
  `backend/src/scrapers/`, `backend/src/lib/`, `backend/scripts/`,
  `backend/test/` and `enricher/`, before the reviewing agent sees it. `reviewAgents.js` and the orchestrator itself are
  excluded too, so an agent cannot edit the code that holds the limits.
- The orchestrator runs `npm test --workspace=backend` itself. An agent's own
  report that the tests pass is not evidence.
- At most `--max-merges` (default 5) merges per run.

Agents never write to a database. A wrong value is corrected by fixing the code
and re-running the scrape, which is also why the step runs before publishing
rather than after: nothing has reached `calendar_events` yet.

## Database write safety

**Before running any INSERT, UPDATE, or DELETE on any database (local Postgres or Supabase), you MUST:**

1. State exactly what will change — which table(s), which rows (with ID ranges or counts), which columns, what values
2. State the damage impact — is it reversible, what happens if it's wrong, does it affect synced data, other tables via cascades, production users
3. Wait for explicit user confirmation ("yes", "ok", "proceed", etc.) before executing

This applies to: `psql -c "DELETE..."`, `psql -c "UPDATE..."`, `psql -c "INSERT..."`, `mcp__supabase__execute_sql` with mutations, `mcp__supabase__apply_migration`, any ORM writes via scripts.

SELECT / read-only queries do NOT need confirmation.

Exception: if the user has just *explicitly* asked for the specific destructive action (e.g. "delete all race data for event X"), proceed without re-confirming, but still briefly state what you're about to do before doing it.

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
- Do not query Supabase per viewer or subscribe to Postgres Changes on a public results page. Supabase authorizes every change once per subscriber on a single thread, so that load grows with the viewer count and a bigger instance does not raise it. On 2026-10-20 `pg_stat_statements` held about 114,000 s of Realtime change polling against 147 s of public `results` reads since March, and at Wilczy Półmaraton 2026-10-17 Supabase took 15 to 35 s to answer a one-row query with about 170 viewers. Public results, "Blisko Mety" and the bib search read `/api/results` instead (see "Public results snapshot" above).
- Do not filter race runs to only `'active'` status in podium or public result views — always include `'finished'` too. Filtering only active causes the podium/results to go blank the moment a race is stopped. The podium and public views must keep showing final results after the race ends.
- Do not commit to `main` directly or leave commits stranded on an unmerged branch — branch → push → PR → merge back. See "Development workflow" above and `.claude/skills/dev-workflow/SKILL.md` (enforced by the branch-guard hook).
- Do not add a runner-facing charge payable to leszy.run, in any form: a fee, a voluntary support line, a payment surcharge. Legally leszy.run cannot charge a participant (user decision, 2026-10-31), so a runner pays the organizer's price, plus optional extras and a donation that go to the organizer, and leszy.run invoices the organizer. Guarded by `tests/registration/unit/noParticipantFees.test.js`.
- Do not add `Co-Authored-By:` trailers to git commits. Never include Claude authorship in commit messages.
- Do not permanently delete calendar events without asking the user for confirmation first. Prefer rejecting (setting status to `rejected`) over deleting — rejected events prevent the scraper from re-adding the same junk.
- Do not DELETE rows from any Supabase table unless the user explicitly says "delete from [table name]". When asked to "remove" an event, ask which table(s) — never assume. Scraper source tables (`scraper_*`) are raw data and should almost never be touched directly.

