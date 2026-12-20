---
name: supabase-sync
description: "Use before changing or explaining how hosts and Supabase talk: the push worker (`backend/src/sync/supabase.js`, `synced_at`, xmin lost-update guard, push-excluded columns), reverse sync (`configSync.js` host filter, `checkinSync.js`, realtime observations), anon key lockdown and edge-function writers (`self-checkin`, `checkpoint-write`, event PINs), Supabase-only tables, and the SMS check-in / consent-at-check-in endpoints. Also: synced_at, configSync, 'row not appearing on the Pi', check-in PIN."
---

# Supabase project and sync

How hosts and Supabase exchange data, and what client roles may do.

## Supabase project

Project ID: `<your-supabase-project-id>` (the real value is `project_id` in `supabase/config.toml`).
Push is one-way: local PostgreSQL → Supabase (`src/sync/supabase.js`). Pull (Supabase →
local) is done by the three sanctioned reverse-sync workers below, which together make event
config and results two-way across every device bound to the same Supabase project.
Push and pull are disabled when `SUPABASE_URL` or `SUPABASE_SERVICE_ROLE_KEY` is missing.

### Reverse sync of config and results (`src/sync/configSync.js`)

An event created or edited on one device (for example the Mac) appears on every other device (for
example a Pi acting as a second backend). The worker polls Supabase every 30 s and upserts these
tables Supabase → local:
`events, categories, participants, host_teams, team_batons, checkpoints, race_runs, results, team_laps, event_documents`.
`checkpoint_categories` (which categories pass a checkpoint; none = all) has no id or
`synced_at`, so it travels with its checkpoint row (`src/sync/checkpointLinks.js`): a link change
dirties the checkpoint, the push replaces that checkpoint's link set in Supabase before marking
it synced, and the pull replaces a clean local checkpoint's set with the remote one.
Each pulled row is stamped `synced_at = now()` so the push worker never echoes it back (the
0010 trigger passes a `SET synced_at` change through instead of nulling it). The ON CONFLICT
update is guarded by `synced_at IS NOT NULL`, so a locally dirty row (a pending local edit,
`synced_at` NULL) is never overwritten: the local push goes first, then the row is pulled again.

The worker leaves out `checkpoint_observations` (reverse-synced live by the realtime subscription
in `supabase.js`) and `gate_crossings` (raw, high-volume, device-local). Deletes are not
propagated (additive and update only): a row deleted on one device stays on the others until it
is removed there. For the same reason the worker refuses to pull any `events` row whose name
starts with `[e2e-test]`, and everything descending from it. The edge-function suite seeds
throwaway events in the same prod Supabase project, they outlive the 30 s poll, and once pulled
the suite's own cleanup can never reach them again. Keep that marker in step with `E2E_MARKER`
in `supabase/functions/tests/helpers.js`.

The realtime `checkpoint_observations` handler (`applyRemoteObservation` in `src/sync/realtimeObservations.js`)
follows the same refusal: it skips a row whose checkpoint is not on this host, and logs any error instead of
throwing. The release smoke test writes bib 902 to an `[e2e-test]` checkpoint. Before this change the FK failure
was an unhandled rejection that stopped every running backend on each release (2026-11-04).

### configSync host filter (online registration)

An event sold online has a `registration_settings`
row (Supabase-only). A host pulls an event only when that row is absent (every pre-registration event,
which syncs as before) or when `state <> 'draft'` and `timing_mode = 'leszyrun'` (`hostSkipsEvent`). Drafts and
`external`/`none` events are refused with the same cascade as `[e2e-test]` data: their categories,
participants, host teams, team batons, checkpoints, event documents, race runs, results and team
laps are refused too. The refusal is
recomputed on every poll and never remembered, so a draft skipped on one poll is pulled on the first
poll after it is published. Remote events are read first and `registration_settings` after them (`loadHostFilter`),
so every event the read sees already has its settings visible. If the settings read fails (`settingsFailed`,
logged as `[ConfigSync] registration_settings: …`), events already on this host keep syncing and unknown
events wait one poll; a half-read settings map is discarded, never used. If the events read itself fails,
the whole poll pulls nothing: a child row is never judged without a complete event decision. A host running
code from before this filter pulls drafts, so update every host before the first club event is created.

### Reverse sync of check-ins (`src/sync/checkinSync.js`)

`checkins` and `checkin_documents`
flow Supabase → local. The public self-service check-in page writes them to Supabase through
the `self-checkin` edge function, never with the publishable key (see "Anon key lockdown" below). The worker polls
Supabase every 30 s and pulls new and updated check-in rows into local PostgreSQL. The admin
check-in on the backend also writes to Supabase first and then mirrors the row locally, so all
check-in data has one source of truth in Supabase.

### Anon key lockdown (security review 2026-10-25, migration `20261030020000_anon_lockdown.sql`)

The publishable key is in every browser, so whatever it may do, anyone may do. It reads, and
writes only through the check-in-PIN RPCs (`checkin_confirm` for the bib office). Every other
write a public page or a Pi makes goes through an edge function on the service role:

- `self-checkin` handles the runner's check-in from the SMS link. The link carries `t`, an HMAC of the
  participant id under `event_secrets.checkin_link_key` (`backend/src/lib/checkinLink.js` builds
  it for the SMS, `_shared/checkinToken.js` checks it). A participant id alone is public
  (`participants_public`, `results`), so it is not a credential. The function replaced
  `get_participant_for_checkin`, which handed anyone the phone and birth date of every
  participant, and the anon INSERT on `checkins`.
- `checkpoint-write` takes volunteer entries, Pi agent passes and Pi heartbeats, authorised by the
  event's `checkpoint_pin`. The admin's volunteer link carries `&pin=`; the volunteer page moves
  it to localStorage and off the address bar, and asks for it when it is missing. The Pi agent
  sends the PIN it already stores for `checkpoint-roster` (`checkpoint-agent/src/edgeWriter.js`).
- Both event PINs go through `event_pin_ok(event, kind, pin)` in SQL: an advisory lock, a count
  of recent failures in `pin_attempts`, the compare and the record in one critical section, so
  parallel guesses cannot share a count (`_shared/pinGuard.js` calls it for the checkpoint PIN).
  Failures are counted per event, not per caller, because there is no caller identity a forger
  cannot change: 100 in 15 minutes lock that PIN for everyone. New PINs are 10 digits
  (`generatePin()` in `backend/src/lib/checkinLink.js`), which that rate never finds. A PIN function must never RAISE on a wrong PIN,
  or the rollback erases the recorded failure. A client holding a refused PIN must stop sending
  it, or it locks out everybody else: the Pi's `edgeWriter` stops until a different PIN is
  stored, and the volunteer page returns to the PIN pad with its entries still queued.
- The rules for RLS and REVOKE on a new table and for view grants are in root CLAUDE.md, "Backend conventions".
- `event_partners` is read by anon and authenticated through a column grant (`id, event_id,
  name, logo_url, website_url, sort_order`) and the `Public partners` policy (`USING
  (is_public)`): `note`, `is_public` and `logo_path` are never theirs, and a hidden partner's row
  is invisible (migration `20261109200000_event_partners_unified.sql`). Selecting any other
  column as anon is an error, so `readPublicPartners()` names them exactly. Bucket
  `partner-logos` is public but has no client policies: an object is served by its URL, and
  nobody can list the bucket and find a hidden partner's logo.

### Supabase-only tables

A Supabase table without a Drizzle schema exists only in Supabase. It has no local migration: it is
created by a committed `supabase/migrations/` file, deployed by the CI pipeline on merge (see
[docs/supabase-release-runbook.md](../../../docs/supabase-release-runbook.md)). The list below
covers the ones that come up in sync, calendar and club work; the registration, account and
club tables are Supabase-only too.

- `event_secrets`: per-event check-in and checkpoint PINs, and the check-in link key.
- `calendar_events`: the race calendar aggregated from scrapers and manual entry.
- `geocode_cache`: cache of Nominatim geocoding results.
- `url_suggestions`: Brave Search URL candidates waiting for admin review.
- `event_favorites`: a user's starred events (service-role only, written through the `toggle-favorite` edge function).
- `event_notifications`: event-level notification log. Only `registration_opened` is stored now, by a `calendar_events` trigger, with UNIQUE(event_id, type). `deadline_soon` is derived at read time (`supabase/functions/_shared/deadlineSoon.js`, shared by `get-notifications` and the weekly digest, so the badge and the e-mail agree). The weekly digest is the `weekly-digest` edge function, called by pg_cron every Monday (`_shared/weeklyDigest.js`, migration `20261221090000_weekly_digest_cron.sql`); it used to be `backend/scripts/run-weekly-digest.js` in the scheduler container, which the sleeping Mac kept missing. Since 2026-12-20 it is on for every profile, with a one-click unsubscribe (`digest-unsubscribe` function, `/wypisz-podsumowanie`, `_shared/digestUnsubscribe.js`); the privacy policy must keep saying so. Storing it could not work: the unique constraint lets the row exist once per event, and every reader drops notifications older than the user's star, so the single row was invisible to everyone who starred the race afterwards, the very people who need the warning. The derived row is dated from its window, so for someone who starred inside the window it is dated just after the star (`deadlineSoonSeenFrom`); it is never raised for a cancelled race, and both the feed and the digest leave it out for a person with a confirmed entry in the race (`_shared/enteredRaces.js`; an unpaid entry holds no place, so it still gets the nudge). `run-deadline-notifications.js` and its 08:30 cron are retired; old `deadline_soon` rows are ignored. There is no `cancelled` type. Cancellation alerts were dropped on purpose, because we cannot promise them: cancellation data depends on organizers reporting it.
- `event_results_summary`: read-only view of per-event stats (participants, finishers, timed distances, fastest finisher) for past-event public pages; only `participants` and `distances` are shown today.
- `event_category_best_times`: read-only view of the best finish time per event × timed category × gender (`M`/`K` only; cancelled runs and untimed categories excluded). Feeds the past-event „Najlepsze czasy” table.
- `club_membership_log`: append-only club membership history (joined, left, removed, role_changed), written by the club edge functions. `export-my-data` and `delete-my-account` cover it (see the `gdpr-data-rights` skill).
- `prepublish_verdicts`: what the pre-publish review proved about one field of one event (`absent-at-source` or `needs-human`), one row per source + source_id + field. The review step reads it to skip settled fields, and the leszy.run admin API's `GET /api/calendar-events` reads it to explain blank columns in the admin queue.
- `deleted_email_hashes`: SHA-256 of every deleted account's address, so the address cannot be registered again. Holds no plaintext.
- `club_slug_history`: former club slugs (old_slug → club_id), the fallback `get-club` uses for an old slug. A club's slug can no longer be renamed (`update-club` returns 409, and the field is read-only in Ustawienia), for the same reason usernames cannot: a rename repoints every published link and parks the old address forever. The table stays because it still resolves the renames that already happened, and `create-club`'s `uniqueSlug` must keep refusing to reissue a parked slug. Someone who needs a different address writes in.
- `registration_waitlist`: one row per club that asked to be switched on (`club_id` primary key); joining sends one operator e-mail.
- `organizer_agreements`: one row per accepted agreement (club, version, accepting user, ip, user agent).
- `club_payout_details` / `club_payout_history`: a club's IBAN and NIP, and every change to them. Every detail column is nullable (saved in parts), and only the `save_club_payout` RPC (SECURITY DEFINER, service_role) writes them.
- `registration_settings`: per-event online registration settings (`club_id` immutable, `state`, `timing_mode`); configSync's host filter reads it.
- `organizer_actions`: append-only audit of organizer writes (see the `gdpr-data-rights` skill). The six tables from `registration_waitlist` to `organizer_actions` have RLS on and `REVOKE ALL … FROM anon, authenticated` (migration `20261029100000_registration_foundation.sql`).
- `checkpoint_passes`: every volunteer entry at a checkpoint with `record_every_pass` (the relay's manual pass log, see `team-categories.md` in the `rfid-timing` skill). Service-role only, written by `checkpoint-write`, read per request by the host's `/api/races/:raceRunId/checkpoint-passes`.

## Supabase sync (how it works)

The sync worker (`src/sync/supabase.js`) pushes every local row where `synced_at IS NULL` every 3 s
(`SYNC_INTERVAL_MS`). The interval is timed from the end of the previous push, so two pushes never
overlap. After a successful upsert it sets `synced_at = now()` locally.

A Postgres trigger (migration `0010_sync_trigger`) resets `synced_at` to NULL
whenever a row is updated with real data changes. So any UPDATE to an already synced
row (the crossing detector setting `start_time`, the API changing `category_id`, and so on) is
pushed again on the next cycle.

How the trigger tells a real change from the sync worker marking a row:

- The sync worker does `SET synced_at = now()`, so `OLD.synced_at ≠ NEW.synced_at` and the trigger passes the row through.
- Any other UPDATE leaves `synced_at` unchanged, so the trigger sets it to `NULL` and the next push picks the row up.

### Lost-update guard (`markSynced` in `supabase.js`)

Do not simplify this guard away. The
worker snapshots dirty rows, spends a second or two upserting them, then marks them
synced. Marking by `id` alone destroys any local change that landed in
between: Supabase keeps the pre-change value, the row is flagged clean so the push
worker never revisits it, and `configSync` then overwrites the local value with the
stale remote copy (its only protection is "don't touch locally dirty rows"). On
2026-08-07 this wiped the chip `start_time` of 3 of 19 runners mid-race. The snapshot was taken at
14:53:25, the starts were confirmed at 14:53:27, and a configSync pull reverted them at 14:53:55,
0.7 s before their finish reads, which then credited gun time instead of real netto.
So the stamp is conditional on Postgres's `xmin` system column (the xid of the last
transaction to write the row), captured in the same snapshot:

```sql
UPDATE <t> SET synced_at = now() WHERE id = $1 AND xmin::text = $2
```

A row that changed keeps `synced_at` NULL and is pushed again next cycle with its
current value. The log reports it: `Synced N rows from <t> (M changed mid-push — left
dirty, will re-push next cycle)`. `__xmin` is stripped in `rowToSnake` so it never
reaches Supabase. The one deliberate exception is the `checkpoint_observations`
23505 retirement path, which stamps unconditionally because that row is being retired
rather than pushed.

### Push excludes Supabase-owned columns

`PUSH_EXCLUDED_COLUMNS` / `toPushRow` in `supabase.js` leave out
`events.club_id`, `participants.registration_id` and `participants.removed_at`. Supabase sets them, and hosts only
pull them (configSync still maps them). A PostgREST upsert only updates the columns in the payload, so
omitting them preserves Supabase's value. Sending them would let a participant row that went dirty on a
host before Supabase set `removed_at` push `NULL` and un-remove the runner without any error. A new column that
only Supabase writes goes in that map. The admin check-in's participant upsert (`checkinParticipantRow` in
`backend/src/lib/checkinParticipantRow.js`) obeys the same map. The push's stale-category cleanup
(`deleteStaleCategories`) skips registration events, whose category deletes the Supabase trigger refuses.

The rules for adding new tables or mutation paths (the `trg_reset_synced_at_<table>` trigger) are in root CLAUDE.md, "Backend conventions".

## SMS check-in API endpoints

- `POST /api/events/:eventId/sms/checkin`: send the check-in SMS to the given participants (`{ participantIds }`).
- `POST /api/events/:eventId/sms/checkin-all`: send the check-in SMS to every participant who has a phone number, has not been sent one yet and is not removed.
- `POST /api/participants/:id/checkin`: admin check-in. It writes to Supabase and mirrors the check-in to the local database at once.
- `DELETE /api/participants/:id/checkin`: undo an admin check-in, in Supabase and locally.
- `GET /api/events/:eventId/documents`: list the event documents (acknowledgements, required documents).
- `POST /api/events/:eventId/documents`: create an event document.
- `PATCH /api/documents/:id`: update an event document.
- `DELETE /api/documents/:id`: delete an event document.
- `GET /api/events/:eventId/secrets/checkin-pin`: get the check-in PIN from Supabase.
- `POST /api/events/:eventId/secrets/checkin-pin`: generate a new check-in PIN.
- `GET /api/events/:eventId/secrets/checkpoint-pin`: get the checkpoint PIN from Supabase (a separate secret from the check-in PIN).
- `POST /api/events/:eventId/secrets/checkpoint-pin`: generate a new checkpoint PIN.
- `POST /api/events/:eventId/sync/checkins`: run the check-in reverse sync now.

### Consent warning at check-in

A runner added by a buyer or captain whose registration is still `consent_state = 'awaiting'` is hidden from the public results (`participants_public`), and only Supabase knows it. `GET /api/events/:eventId/consent-pending` reads Supabase per request and stores nothing on the host (`backend/src/lib/consentPending.js`). It answers `{ data: { [participantId]: { role: 'adult'|'minor' } }, online }` for the host's live participants whose registration is `confirmed` and `awaiting`, with ids and the role only. Offline or on an error it answers `{ data: {}, online: false }`.

`POST /api/participants/:id/consent-office` is the desk's version of the organizer panel's „Regulamin podpisany w biurze” („Zgoda opiekuna na papierze” for a child). It calls `mark_consent_office`, the RPC the panel uses too, which writes the `consent_acceptances` rows (a child's entry gets the minors-only consents too). It then writes one `organizer_actions` row `consent_office` with `payload: { via: 'timing_host' }`, null ip and user agent, and the club owner as actor, because the host has no user session. It answers 409 `not_awaiting` when the RPC refuses, 404 for a participant without a live registration, and 503 when Supabase cannot be reached.

The admin's check-in (participants table, Zespoły per person and „Zamelduj drużynę”) asks first when somebody being checked in is pending (`ConsentCheckinDialog`, `frontend/src/lib/consentPending.js`). „Podpisał(a) w biurze” („Podpisano w biurze” for a child, „Podpisali w biurze” for several people) marks each person and then checks in (a 409 counts as done), „Zamelduj bez zgody” only checks in, and „Anuluj” does nothing. For a child the dialog asks whether the parent or guardian signed. Zespoły shows „Bez zgody: N” and a marker per member. Offline nothing is shown and nothing is blocked.
