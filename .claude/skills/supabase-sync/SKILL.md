---
name: supabase-sync
description: "Use before changing or explaining how hosts and Supabase talk: the push worker (`backend/src/sync/supabase.js`, `synced_at`, xmin lost-update guard, push-excluded columns), reverse sync (`configSync.js` host filter, `checkinSync.js`, realtime observations), anon key lockdown and edge-function writers (`self-checkin`, `checkpoint-write`, event PINs), Supabase-only tables, and the SMS check-in / consent-at-check-in endpoints."
---

# Supabase project and sync

Moved out of the root CLAUDE.md, verbatim. Section names elsewhere that say "see CLAUDE.md, <section>" now point at the skill listed for that section in CLAUDE.md's "Topic skills" table.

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

**Supabase-only tables** (no Drizzle schema, no local migration — a committed `supabase/migrations/` file, deployed by the CI pipeline on merge; see [docs/supabase-release-runbook.md](../../../docs/supabase-release-runbook.md)):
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
