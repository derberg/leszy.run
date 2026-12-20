---
name: resetting-race-test-data
description: Use when clearing race data from a test run so the event can be re-run clean, as in "remove all race data", "wyczyść dane z testu", "reset the race", "delete results and re-test", "lemme test again". Covers the multi-host topology (every backend has its own local Postgres), the fact that deletes do NOT sync, the FK order that avoids orphans, and what must survive so you don't re-check-in the whole field.
---

# Resetting race test data

Clearing a test run takes more than one DELETE. Race data lives in N+1 independent
copies, one local Postgres per backend host plus Supabase, and the sync workers never
propagate deletes. Miss a host and the old run reappears on the screen you are testing on.

## Delete on every host and in Supabase

A delete that skips one host or Supabase has deleted nothing: the remaining copy comes back.

`configSync.js` and `checkinSync.js` only add and update rows (`supabase-sync` skill:
"Deletes are NOT propagated"). As a result:

- Deleting in Supabase does not remove the row from any backend's local DB.
- A local row with `synced_at IS NULL` is queued to be pushed back to Supabase (the push runs
  every 3 s), so clearing Supabase first can undo itself within seconds.
- A local row that still exists after you cleared Supabase stays on that host, and the next
  change to it (an edit; the sync trigger then resets `synced_at`) pushes it and brings the
  Supabase row back.

Neither order is safe with the backends running, which is why stopping them is the rule:

- Supabase first, then the hosts: any host row still `synced_at IS NULL` is pushed again
  within 3 s and brings the Supabase row back.
- Hosts first, then Supabase: each host's `configSync` pull (every 30 s) adds `race_runs`,
  `results` and `team_laps` back from the still-populated Supabase.

So stop the backends first, delete everywhere, then start them. If you cannot stop them
(a live event, someone else mid-task), check `synced_at IS NOT NULL` on every host row
first: a clean row is not pushed, so Supabase-then-hosts holds. Verify it; do not assume it.

## Step 1: list the hosts, do not assume them

Ask or verify which backends are bound to this Supabase project. There is
usually more than one, and the one the user is looking at is the one that
matters. As of 2026-08-07:

| Host | Postgres | How to reach it |
|---|---|---|
| Mac (dev) | Docker `leszyrun-db-1` | `docker exec -i leszyrun-db-1 psql -U leszyrun -d leszyrun` |
| `leszyrun-checkpoint1.local` (main race host, Pi5) | native PG17, localhost-only (5432 closed on the LAN) | over ssh: `ssh leszyrun@leszyrun-checkpoint1.local "PGPASSWORD=leszyrun psql -U leszyrun -d leszyrun -h localhost …"` (plain `psql` fails authentication) |
| Supabase | remote | PostgREST + service-role key from repo-root `.env` |

Two traps when you ssh to the Pi:

1. The user is `leszyrun`, not the Mac's login name. Omitting it gives
   `Permission denied (publickey,password)`, which reads like a missing key.
2. The Mac's `~/.ssh/id_ed25519` is in the Pi's `authorized_keys`, but it is
   passphrase-protected. So an agentless `ssh -o BatchMode=yes` still fails
   with `Permission denied (publickey,password)`. That error means "cannot unlock
   the local key", not "key not installed": do not re-run `ssh-copy-id`
   chasing it.

If the passphrase is not in the agent, drive password auth with `expect`
(`/usr/bin/expect` is present; `sshpass` is not installed). Pass the password
through the environment, never argv:

```tcl
# expect -f wrapper.exp "<remote command>"   with PIPASS set in the environment
spawn ssh -o PubkeyAuthentication=no leszyrun@leszyrun-checkpoint1.local $cmd
expect { -re "(P|p)assword:" { send "$env(PIPASS)\r"; exp_continue } eof }
```

There is no `docker exec` on the Pi: its Postgres is native. Verify that you can reach
it before claiming a host is clean:

```bash
ssh -o ConnectTimeout=8 leszyrun@leszyrun-checkpoint1.local "PGPASSWORD=leszyrun psql -U leszyrun -d leszyrun -h localhost -c 'select 1'"
```

If a host is unreachable, say so and hand the user the SQL. Do not report the reset as
done: a reset that skipped the host under test is worse than no reset, because it looks
finished.

## Step 2: know which tables are race data

Delete, per race run:

| Table | Lives on | Note |
|---|---|---|
| `gate_events` | host-local only (never synced) | raw pings; only reads at or above `rssi_threshold` of the race's own tags are here |
| `gate_crossings` | host-local, pushed to Supabase | confirmed crossings |
| `results` | host-local + Supabase | start/finish times, positions, statuses |
| `team_laps` | host-local + Supabase | relay laps; cascade from `race_runs`, delete explicitly before it like `results` |
| `checkpoint_imports` → `checkpoint_readings` | host-local | cascade from `race_runs` |
| `race_runs` | host-local + Supabase | delete last |

Delete only if checkpoints were used (event-scoped, not race-run-scoped):
`checkpoint_observations`, keyed by `checkpoint_id`, so deleting `race_runs`
does not touch it. Find the event's checkpoints first. A checkpoint with
„Zapisuj każde przejście” (`record_every_pass`) also wrote the volunteer's entries to
`checkpoint_passes`, which exists only in Supabase and is keyed by `checkpoint_id` too.

Also delete the checkpoint agent's own queue file; deleting the DB rows is not enough.
This is the step that gets missed. `startPipeline()` runs
`confirmer.seed(queue.epcs())`, which blocks every EPC already present in the
agent's local queue so a restart does not record it twice. That file is per
checkpoint and stays on disk, so after clearing `checkpoint_observations` the agent
still refuses to record those runners again: the next run silently produces no
checkpoint data for exactly the people you just cleared. (Observed 2026-08-07:
DB cleared, 20 runners still blocked.)

`POST /api/reset` does not remove it. Reset clears `session`, `roster` and
`pin`; the queue files are deliberately left on disk as an audit trail. So reset
alone costs you a full re-setup and still leaves the block list in place. Delete
the files directly instead, which also keeps the session, roster and PIN, so nothing
needs to be configured again:

```bash
ssh leszyrun@<agent-host> \
  "cd ~/leszyrun/checkpoint-agent/data && rm -f queue-<CHECKPOINT_ID>.jsonl cursor-<CHECKPOINT_ID>.json"
```

Stop the agent first (`sudo systemctl stop leszyrun-checkpoint`) so it cannot
rewrite the file mid-delete, then start it again. Verify with `GET /api/state`:
`counts.total` back to 0, `rosterCount` unchanged (20 in that test), so the session survived.

Keep, unless the user explicitly says otherwise:
`checkins`, `checkin_documents` (else 20 people scan again), `participants`
(including `rfid_epc` tag assignments), `categories`, `events` (including the
`rssi_threshold` they just tuned), `checkpoints`, `team_batons` (relay baton tags, event config), `settings` (device-local
reader/MQTT config). Say in your summary that you kept these.

## Step 3: FK order (the orphan trap)

`gate_events.race_run_id` is `onDelete: 'set null'`, not cascade
(`backend/src/db/schema.js`). Deleting `race_runs` first leaves every raw ping
behind with a NULL `race_run_id`: invisible, unattributable, and they
pile up with every reset. Delete `gate_events` explicitly, first.

On a host that ran the camera, `vision_sessions.race_run_id` is also `set null`. Leave those
sessions and their frames unless the user asks: the camera evidence purge removes them 30 days
after the session started (see the `gdpr-data-rights` skill).

`gate_crossings`, `results`, `team_laps` and `checkpoint_imports` do cascade from
`race_runs`, but delete them explicitly anyway so the row counts are visible in
the output and you can verify them.

## Step 4: run it

On each backend host (adjust the psql invocation per host):

```sql
BEGIN;
CREATE TEMP TABLE rr_del AS
  SELECT rr.id FROM race_runs rr
  JOIN categories c ON c.id = rr.category_id
  WHERE c.event_id = '<EVENT_ID>';
SELECT count(*) AS runs_to_delete FROM rr_del;
DELETE FROM gate_events    WHERE race_run_id IN (SELECT id FROM rr_del);  -- MUST be first
DELETE FROM gate_crossings WHERE race_run_id IN (SELECT id FROM rr_del);
DELETE FROM results        WHERE race_run_id IN (SELECT id FROM rr_del);
DELETE FROM team_laps      WHERE race_run_id IN (SELECT id FROM rr_del);
DELETE FROM race_runs      WHERE id IN (SELECT id FROM rr_del);
COMMIT;
```

`docker exec` needs `-i`, or the heredoc is silently swallowed and you get
no output and no deletions:

```bash
docker exec -i leszyrun-db-1 psql -U leszyrun -d leszyrun -v ON_ERROR_STOP=1 <<'SQL'
...
SQL
```

In Supabase: MCP is often unauthenticated in non-interactive sessions, and the
service-role key in repo-root `.env` works through PostgREST. Order matters, as
above. `Prefer: return=representation` makes the deleted-row count visible:

```bash
set -a; . ./.env; set +a
AUTH=(-H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY")
R=<RACE_RUN_ID>
for t in gate_crossings results team_laps; do
  curl -s -X DELETE "$SUPABASE_URL/rest/v1/$t?race_run_id=eq.$R" "${AUTH[@]}" \
    -H "Prefer: return=representation" | python3 -c "import sys,json;print('$t:',len(json.load(sys.stdin)))"
done
curl -s -X DELETE "$SUPABASE_URL/rest/v1/race_runs?id=eq.$R" "${AUTH[@]}" \
  -H "Prefer: return=representation" | python3 -c "import sys,json;print('race_runs:',len(json.load(sys.stdin)))"
```

`syncDeleteEvent()` in `backend/src/sync/supabase.js` shows the Supabase delete order for a
whole event (it also covers checkpoints and check-ins, more than a race reset needs). It does
not list `team_laps`, which the Supabase FK deletes with `race_runs`.

## Step 5: verify after at least one sync cycle

The pull workers poll every 30 s, so an immediate re-read proves nothing. Wait at least 45 s,
then confirm zero rows on every host and in Supabase:

```bash
# per host
psql … -c "SELECT count(*) FROM race_runs rr JOIN categories c ON c.id=rr.category_id WHERE c.event_id='<EVENT_ID>';"
# any host's API, no DB access needed
curl -s "http://<host>:3001/api/events/<EVENT_ID>/races"
# orphan check: must be 0
psql … -c "SELECT count(*) FROM gate_events WHERE race_run_id IS NULL;"
```

Then restart the backends you stopped.

## Stop when you catch yourself doing one of these

- About to delete only in Supabase because "it syncs everywhere": it does not.
  Sync only adds and updates; the local rows survive and are pushed again.
- Reporting "race data removed" when a host was unreachable: name the host you
  could not reach and hand over the SQL.
- Deleting `race_runs` before `gate_events`: silent NULL orphans.
- `docker exec` without `-i`: no output, nothing deleted, looks like success.
- About to delete `checkins` or `participants` because they look like race data:
  they are not. The user would have to check in the whole field again.
- Verifying within a few seconds of the delete: a sync cycle has not run yet.
- Cleared `checkpoint_observations` but not the agent's queue file: the next run
  records nothing for those runners, and it looks like a reader fault.
- Reaching for `POST /api/reset` to clear the queue: it does not clear it, and it costs a
  full re-setup (session, roster and PIN are wiped; the queue files are not).
- Proposing a schema change (`race_run_id` on `checkpoint_observations`) to make
  re-runs work: out of scope for a reset, and not a production concern. A real
  event runs once, and a false-start restart happens before anyone has reached a
  mid-course checkpoint, so no slot is used up. Clear the data by hand instead.
- Wiping the whole event (`DELETE /api/events/:id`) to reset one run: that
  deletes participants, check-ins and config too.

## Prefer „Wznów” when a reset is not needed

Starting a new run leaves the old one as `finished` or `cancelled`. It does not
overwrite anything, and podium and results views include both `active` and
`finished` runs. If the user only wants another timing attempt, „Wznów” in Sterowanie is the
designed path and needs no deletion at all. Reset only when they want the
history gone.
