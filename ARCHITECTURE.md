# LeszyRun architecture

## Overview

Race timing system for start and finish tracking at running events.
Impinj R700 RFID readers publish tag reads over MQTT, and the backend turns them into
start and finish crossings. Data is stored in a local PostgreSQL on each timing host and
synced with Supabase when the host is online.

## Use cases

| Scenario | Frequency | Setup |
|---|---|---|
| Single reader, start = finish gate (out-and-back) | 95% | One R700 on the main topic (default `leszyrun`). 1st crossing = start, 2nd = finish. |
| Single reader + checkpoint reader mid-course | 4% | Preferred: `checkpoint-agent/` on a Raspberry Pi + R700 at the checkpoint, uploading `checkpoint_observations` to Supabase live over LTE (see checkpoint-agent/README.md). A volunteer can enter bibs on a phone at the same checkpoint. The older CSV route (`POST /api/races/:raceRunId/checkpoint-imports`) still stores readings in `checkpoint_imports` / `checkpoint_readings`, but no page calls it and nothing reads those tables. |
| Separate readers for start and finish | 1% | The Czytnik page (`/reader`) holds the main and finish reader addresses and their MQTT topics (`settings.mqtt_topic_main` / `mqtt_topic_finish`, default `leszyrun` and `leszyrun/finish`) and pushes each topic to its reader. The event's Ustawienia RFID tab sets the mode to `separate`. |

## System architecture

```
┌────────────────────────────────────────────────────────────────┐
│                  Browser (React, frontend/)                     │
│  ┌──────────────┐  ┌───────────────┐  ┌──────────────────────┐ │
│  │ Event Manager│  │  Race Control │  │  Results / Podium    │ │
│  │ Participants │  │  Live Feed    │  │  (real-time)         │ │
│  │ CSV Import   │  │  RFID Assign  │  │                      │ │
│  └──────────────┘  └───────────────┘  └──────────────────────┘ │
└───────────────────────────┬────────────────────────────────────┘
                    REST API + WebSocket
┌───────────────────────────▼────────────────────────────────────┐
│              Node.js + Fastify (backend/src/server.js)          │
│  ┌────────────┐  ┌─────────────────┐  ┌──────────────────────┐ │
│  │ REST API   │  │  MQTT Client    │  │  Supabase sync       │ │
│  │            │  │  + Crossing     │  │  (push, pull,        │ │
│  │            │  │    Detector     │  │   realtime)          │ │
│  └────────────┘  └─────────────────┘  └──────────────────────┘ │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │                  WebSocket broadcaster                      │ │
│  └────────────────────────────────────────────────────────────┘ │
└───────────────────────────┬────────────────────────────────────┘
                            │ Drizzle ORM
         ┌──────────────────▼─────────────────────┐
         │        PostgreSQL 16 (Docker + volume)   │
         └──────────────────┬─────────────────────┘
                            │ sync when online (both ways)
                   ┌────────▼────────┐
                   │    Supabase     │
                   └─────────────────┘

Mosquitto (native macOS) ←── Impinj R700(s)
        ↕ mqtt://localhost:1883
   Node.js backend (native macOS)
```

### Additional apps

- `public/`: the public app at leszy.run. It holds live results, volunteer bib entry (`/events/:slug/volunteer`), participant self-service check-in (`/events/:slug/checkin`), staff check-in (`/events/:slug/admin/checkin`), the race calendar, accounts and online registration (zapisy). It reads Supabase directly with the publishable key under RLS. Writes go through edge functions (`self-checkin` for the participant check-in from the signed SMS link, `checkpoint-write` for volunteer entries with the checkpoint PIN, and the account and registration functions) or through PIN-checked SECURITY DEFINER RPCs (`checkin_confirm` for staff check-in). `npm run dev` serves it on port 5173, and `./scripts/dev.sh --public` on 3002. Deployed to Vercel.
- `leszy-admin/`: the leszy.run admin (Kalendarz, Kluby, Statystyki) on 127.0.0.1:3003, with its API in `backend/src/adminServer.js` on 127.0.0.1:3004. It reads and writes Supabase only and never runs on a timing host. The operator's phone reaches it through `tailscale serve` (`scripts/phone.sh`, `backend/src/app/tailnet.js`).
- `packages/ui/`: shared UI library (`@leszyrun/ui`). It exports `Podium`, `CheckpointTrackingTable`, `PositionBadge`, `RunnerResultCard`, the team result components (`TeamStandings`, `RelayLegMatrix` and others) and the `estimatePositions` and `computeTeamResults` logic. All race result rendering (status badges, position estimation, podium, results tables) must use these shared components. Never duplicate result display logic in `frontend/` or `public/`: if a component is missing from `@leszyrun/ui`, add it there first, then import it in both apps.
- `checkpoint-agent/`: standalone Node/Fastify agent for a Raspberry Pi + Impinj R700 at a trail checkpoint. It confirms tag passes (closed 2 s after the last stronger read, at most 6 s after the first, timed at the peak RSSI), resolves EPC → bib from a PIN-guarded roster (`checkpoint-roster` edge function, bib and EPC only), queues observations on disk, and sends them to Supabase `checkpoint_observations` through the PIN-checked `checkpoint-write` edge function. Downstream they look like volunteer entries, except that `source` is `rfid`. See checkpoint-agent/README.md.

### Supabase Realtime and the pull workers

The backend subscribes to Supabase Realtime for INSERT and UPDATE on `checkpoint_observations`
(`subscribeRealtime()` in `backend/src/sync/supabase.js`, applied by `realtimeObservations.js`),
so volunteer and checkpoint-agent entries reach the local database within seconds. Event
configuration and results made on another host arrive through `configSync.js`, and check-ins
through `checkinSync.js` (see "Supabase sync" below). A pulled row is stored with
`synced_at = now()`, so the push worker never sends it straight back.

Mosquitto and the backend run natively on macOS, not in Docker. Mosquitto must be
reachable from the R700, a physical device on the LAN, and the backend must see the
Mac's real network interfaces. Docker's VM hides them, which made reader diagnostics such
as Host MQTT detection impossible. The backend connects to Mosquitto on `localhost:1883`
and to PostgreSQL (still in Docker, port published) on `localhost:5432`. The compose
`backend` service stays behind `profiles: [docker]` only for the scheduler's nightly
pipeline, which runs each step as a one-shot container.

Running natively also makes the MQTT host auto-heal possible
(`backend/src/reader/mqttHostHeal.js`). On a direct cable the Mac's link-local
`169.254.x.x` changes after reboots and replugs, while the reader keeps the stale broker
address. A 30 s watchdog finds the interface that routes to the reader, takes the Mac's
IPv4 on it, and re-pushes the reader's MQTT config when it has drifted. It also keeps the
saved Host MQTT setting in step, and the configure endpoint corrects the host before
pushing. It never touches the inventory preset and never starts tag streaming: radio
control stays a human action.

## Tech stack

| Layer | Technology | Reason |
|---|---|---|
| Frontend | React 19 + Vite | Fast dev, good ecosystem |
| UI components | shadcn/ui + Tailwind v4 | Flexible, no overhead |
| Table (inline edit) | TanStack Table v8 | Built for inline editing |
| Data fetching | TanStack Query | Cache + real-time invalidation |
| Backend | Node.js + Fastify | Fast, low overhead |
| ORM | Drizzle ORM | Typed schema, lightweight migrations |
| Database | PostgreSQL 16 (Docker) | Named volume = data survives `docker compose down` |
| Real-time | WebSockets (`ws` library) | Push RFID events to browser |
| MQTT client | `mqtt` npm package | Subscribe to R700 events |
| Cloud sync | `@supabase/supabase-js` | Background sync when online |
| PDF export | `pdf-lib` | Pure JS, no native deps |

## Database schema

The local schema, abridged to the timing tables. `backend/src/db/schema.js` has every
column; the camera tables (`vision_*`), `settings`, `event_documents` and the team tables
are left out here.

```sql
-- Events
events (
  id          uuid PK DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  description text,
  date        text,
  location    text,
  slug        text NOT NULL UNIQUE,
  visibility  text NOT NULL DEFAULT 'private', -- 'private' | 'public' | 'unlisted'
  club_id     uuid,                            -- set = registration event; clubs live only in Supabase
  -- RFID configuration (Ustawienia RFID tab)
  rfid_mode              text DEFAULT 'single',          -- 'single' | 'separate'
  rfid_topic_main        text DEFAULT 'leszyrun',        -- unused: race start and the restart reload pass the reader
  rfid_topic_finish      text DEFAULT 'leszyrun/finish', -- settings' topics (mqtt_topic_main / mqtt_topic_finish)
  rssi_threshold         int  DEFAULT -9000,             -- cdbm tracking floor; -9000 follows every read
  confirm_rssi_cdbm      int,                            -- cdbm crossing bar for a pass's peak; NULL = off
  gone_window_seconds    int  DEFAULT 3,                 -- start: silence (s) that confirms the start
  min_finish_seconds     int  DEFAULT 300,               -- reads this soon after the gun are not a finish
  gun_backfill_seconds   int  DEFAULT 60,                -- checked-in runners with no start get gun time after this
  gun_backfill_enabled   bool DEFAULT true,
  lap_arrival_silence_seconds int DEFAULT 15,            -- relay in any order
  lap_rssi_cdbm          int,                            -- relay in any order; NULL = off
  fallback_seconds       int  DEFAULT 10,                -- unused, kept for schema compat
  decline_threshold_cdbm int  DEFAULT 1000,              -- unused, kept for schema compat
  created_at  timestamptz DEFAULT now(),
  synced_at   timestamptz
)

-- Categories per event
categories (
  id              uuid PK DEFAULT gen_random_uuid(),
  event_id        uuid FK → events.id ON DELETE CASCADE,
  name            text NOT NULL,
  slug            text NOT NULL,  -- human-readable import ID, unique per event, e.g. 'bieg-5km'
  untimed         bool DEFAULT false,  -- no timing or classification (e.g. a kids' run)
  team_mode       text,           -- NULL (individual) | 'relay' | 'relay_free'
  created_at      timestamptz DEFAULT now(),
  synced_at       timestamptz,
  UNIQUE(event_id, slug)
)

-- Participants
participants (
  id          uuid PK DEFAULT gen_random_uuid(),
  event_id    uuid FK → events.id ON DELETE CASCADE,
  category_id uuid FK → categories.id ON DELETE SET NULL,
  first_name  text NOT NULL,
  last_name   text NOT NULL,
  email       text,
  gender      text,        -- 'M' | 'K' | null
  birth_date  date,
  club        text,        -- shown on podium
  bib_number  int,         -- auto-assigned, editable
  rfid_epc    text,        -- hex EPC, e.g. '8A450224' (decoded from the reader's base64)
  emoji       text,        -- avatar, picked by backend/src/lib/emoji.js
  phone       text,
  withdrawn_at    timestamptz,  -- came but will not start: result is DNS
  registration_id uuid,         -- the online registration this row came from
  removed_at      timestamptz,  -- registration cancelled; set only in Supabase
  team_id     uuid,
  team_leg    int,
  created_at  timestamptz DEFAULT now(),
  synced_at   timestamptz,
  UNIQUE(event_id, rfid_epc),
  UNIQUE(event_id, bib_number)
)

-- Race runs: one per category start
race_runs (
  id          uuid PK DEFAULT gen_random_uuid(),
  category_id uuid FK → categories.id ON DELETE CASCADE,
  started_at  timestamptz,
  finished_at timestamptz,
  status      text DEFAULT 'pending',  -- 'pending' | 'active' | 'finished' | 'cancelled'
  created_at  timestamptz DEFAULT now(),
  synced_at   timestamptz
)

-- Raw RFID reads kept for audit: a run's tag reads while the run is active (a
-- finished runner's only for 10 s after the finish) and for 2 min after it stops
gate_events (
  id           uuid PK DEFAULT gen_random_uuid(),
  race_run_id  uuid FK → race_runs.id ON DELETE SET NULL,
  topic        text NOT NULL,            -- MQTT topic the read arrived on
  epc          text NOT NULL,            -- hex EPC
  antenna_port int NOT NULL,
  rssi_cdbm    int NOT NULL,
  frequency    int,
  raw          jsonb NOT NULL,           -- full original payload
  received_at  timestamptz NOT NULL,
  crossing_id  uuid                      -- never set by the current code
)

-- Confirmed gate crossings (output of the crossing detector)
gate_crossings (
  id              uuid PK DEFAULT gen_random_uuid(),
  race_run_id     uuid FK → race_runs.id ON DELETE CASCADE,
  participant_id  uuid FK → participants.id ON DELETE CASCADE,
  gate            text NOT NULL,     -- 'start' | 'finish' (derived from topic or crossing count)
  crossing_number int NOT NULL,      -- 1 = first crossing, 2 = second, etc.
  confirmed_at    timestamptz NOT NULL,
  peak_rssi_cdbm  int,
  antenna_port    int,
  synced_at       timestamptz
)

-- Race results (computed from crossings, updated in real time)
results (
  id                  uuid PK DEFAULT gen_random_uuid(),
  race_run_id         uuid FK → race_runs.id ON DELETE CASCADE,
  participant_id      uuid FK → participants.id ON DELETE CASCADE,
  start_time          timestamptz,
  finish_time         timestamptz,
  duration_ms         bigint,            -- finish_time - start_time in ms
  gun_duration_ms     bigint,            -- finish_time - gun in ms
  start_crossing_id   uuid,
  finish_crossing_id  uuid,
  position            int,               -- recalculated whenever a new finish is recorded
  status              text DEFAULT 'registered',
                      -- 'registered' | 'checked_in' | 'started' | 'finished'
                      -- | 'dnf' | 'dns' | 'dsq'
  status_note         text,              -- required for 'dsq', optional for others
  manual_override     bool DEFAULT false,-- true if time was set manually (RFID failure)
  start_time_source   text,              -- 'chip' | 'gun' | 'handover' | 'manual' (edited by hand)
  start_time_trigger  text,              -- with 'gun' or 'handover': 'auto_backfill', 'finish_crossing',
                                         -- 'manual_backfill', 'relay' or 'checkpoint:<id>'; else NULL
  synced_at           timestamptz,
  UNIQUE(race_run_id, participant_id)
)

-- CSV checkpoint imports (API only, see "Use cases")
checkpoint_imports (
  id           uuid PK DEFAULT gen_random_uuid(),
  race_run_id  uuid FK → race_runs.id ON DELETE CASCADE,
  label        text NOT NULL,   -- e.g. '10km checkpoint'
  imported_at  timestamptz DEFAULT now(),
  file_name    text
)

checkpoint_readings (
  id             uuid PK DEFAULT gen_random_uuid(),
  import_id      uuid FK → checkpoint_imports.id ON DELETE CASCADE,
  epc            text NOT NULL,
  participant_id uuid FK → participants.id ON DELETE SET NULL,  -- resolved on import, null if unknown EPC
  recorded_at    timestamptz NOT NULL,
  rssi_cdbm      int
)

-- Checkpoints (live observation points along the course)
checkpoints (
  id                uuid PK DEFAULT gen_random_uuid(),
  event_id          uuid FK → events.id ON DELETE CASCADE,
  name              text NOT NULL,
  km_marker         numeric(6,2),
  private           bool DEFAULT false,  -- hidden on the public results page
  is_near_finish    bool DEFAULT false,  -- feeds the public „Blisko Mety” tab
  is_finish         bool DEFAULT false,  -- volunteer finish entries („Ręczna meta”), never a result
  record_every_pass bool DEFAULT false,  -- relay gate: each volunteer entry goes to the Supabase
                                         -- table checkpoint_passes, never to results
  created_at        timestamptz DEFAULT now(),
  synced_at         timestamptz
)

checkpoint_categories (
  checkpoint_id uuid FK → checkpoints.id ON DELETE CASCADE,
  category_id   uuid FK → categories.id ON DELETE CASCADE,
  PRIMARY KEY (checkpoint_id, category_id)
)

-- Observations from volunteers (public app) and from RFID checkpoint agents
-- (checkpoint-agent/ on a Raspberry Pi)
checkpoint_observations (
  id              uuid PK DEFAULT gen_random_uuid(),
  checkpoint_id   uuid FK → checkpoints.id ON DELETE CASCADE,
  bib_number      int NOT NULL,
  participant_id  uuid FK → participants.id ON DELETE SET NULL,
  observed_at     timestamptz NOT NULL,
  source          text DEFAULT 'manual',  -- 'manual' (volunteer, admin) | 'rfid' (agent)
  synced_at       timestamptz,
  UNIQUE(checkpoint_id, bib_number)       -- migration 0009_checkpoints.sql
)
```

## RFID crossing detection algorithm

`backend/src/mqtt/crossingDetector.js`. The detector rules, per-event settings and relay
logic are covered in the `rfid-timing` skill.

### Input
MQTT messages on the main topic and its subtopics (default `leszyrun` and `leszyrun/#`),
plus the finish topic when it differs. Each message contains:
```json
{
  "timestamp": "2026-02-26T17:13:37.432087177Z",
  "eventType": "tagInventory",
  "tagInventoryEvent": {
    "epc": "ikUCJA==",
    "antennaPort": 3,
    "peakRssiCdbm": -7400,
    "frequency": 866900,
    "transmitPowerCdbm": 3150
  }
}
```
`backend/src/mqtt/client.js` decodes the base64 EPC to upper-case hex (`ikUCJA==` → `8A450224`).

### Read deduplication
Within 200 ms of the last kept read of an EPC, on any antenna port, a new read is dropped
unless its `peakRssiCdbm` is stronger (`DEDUP_WINDOW_MS`).

### Exit-triggered algorithm (per EPC, per active race run)
Runs in memory in the backend. State is reset between race runs.

A START crossing is confirmed when a tag's signal disappears for `gone_window_seconds`
(default 3 s), because runners stand in the corral inside the read zone. A FINISH crossing
is confirmed 2 s after the last stronger read, and never later than 6 s after the first
read. The checkpoint agent (`checkpoint-agent/src/confirmer.js`) applies the same rule to a
pass at a checkpoint. The confirmed timestamp is always the peak RSSI reading
inside the pass: the moment the runner was physically closest to the antenna. Reads
weaker than `rssi_threshold` are ignored. When `confirm_rssi_cdbm` is set, a pass whose
peak does not reach it is dropped. Finish reads within `min_finish_seconds` of the gun
(default 300 s) are ignored.

```
START, first reading for EPC
  → create inRange entry: { peakRssi, peakTime, goneTimer }
  → arm goneTimer (gone_window_seconds, default 3 s)
START, subsequent reading
  → if rssi > peakRssi: update peakRssi and peakTime
  → reset goneTimer (person still nearby)
goneTimer fires (silence for gone_window_seconds)
  → person has left the gate → CROSSING CONFIRMED at peakTime

FINISH, first reading for EPC
  → create pass, arm timer (2 s)
FINISH, subsequent reading
  → if rssi > peakRssi: update peakRssi and peakTime, re-arm timer
    (2 s, but never past 6 s after the first read)
timer fires
  → CROSSING CONFIRMED at peakTime; later reads never re-time it

CROSSING CONFIRMED
  → write gate_crossing record to DB
  → update result record (start_time or finish_time)
  → recalculate positions for that race_run
  → broadcast via WebSocket to all connected clients
  → remove from inRange map
```

Why exit-triggered and not decline-triggered:
the departure signal from the start gate looks identical to the approach signal for the finish gate.
Confirming on signal drop caused false finish recordings 3–4 s after the start crossing.
Exit-triggered confirmation requires the runner to physically leave the antenna's range, so
departure and return cannot be confused.

### Crossing → result mapping

Mode: single reader (`rfid_mode = 'single'`)
- Crossing #1 for a participant in a race_run → `start_time`, status = `started`
- Crossing #2 → `finish_time`, `duration_ms` = finish - start, status = `finished`, position recalculated
- Gun-time backfill: `gun_backfill_seconds` after the start, a checked-in runner with a tag
  and no start gets the gun time as `start_time` (`start_time_source = 'gun'`), so their next
  crossing counts as the finish. `gun_backfill_enabled = false` turns this off.

Mode: separate readers (`rfid_mode = 'separate'`)
- A read on the finish topic → `finish_time`
- A read on any other topic → `start_time`

### Relay categories (`categories.team_mode`)

A team never has a result row of its own. `computeTeamResults()` in `@leszyrun/ui` derives its
standing from the members' result rows in a fixed-order relay, and from the `team_laps` rows in
a relay in any order.

- `relay` (fixed order): leg k starts at leg k-1's confirmed finish (`start_time_source =
  'handover'`). Until then the leg's reads are audited and ignored.
- `relay_free` (any order, a member may run several laps): each lap is a `team_laps` row,
  pushed and pulled like `results`. Only the team's baton tag (`team_batons`, one tag per team)
  closes a lap, only when it was silent for `lap_arrival_silence_seconds` before it and at least
  `min_finish_seconds` after the team's previous lap. Reads below `lap_rssi_cdbm` (when set) are
  stored but ignored by the lap logic. Runner tags never close a lap: they credit it to the
  member who came in from the course with the baton, or raise a `candidate` lap that never
  counts until an operator approves it. A team without a baton gets only candidates.
  `categories.team_lap_source` is kept in both databases for sync compatibility and is never read.

The baton exists because an antenna on the exchange line cannot tell an arriving runner from a
waiting one, and an antenna elsewhere on the track makes every individual lap time wrong. Rules,
known limits, the operator panel and the race-day checklist:
[docs/relay-timing.md](docs/relay-timing.md).

## RFID assignment dialog

`frontend/src/components/ParticipantsTable/RfidAssignDialog.jsx`. When the operator opens
„Przypisz RFID” for a participant:

1. The dialog sends `POST /api/rfid/scan-mode/start` to the backend.
2. The backend forwards every MQTT read, whether or not a race is active, to the frontend
   as the WebSocket message `rfid:scan`.
3. The dialog lists up to 8 tags, strongest peak first. Tags already held in the event
   (by a runner or a team baton) are hidden.
4. Tags seen within the last 5 seconds are highlighted.
5. The operator holds the tag near the antenna. The dialog selects a tag („Wykryty chip”)
   when it is the only one seen in the last 5 seconds, or when its live reading is more than
   8 dBm stronger than the next recent tag's. A tag already held in the event is never
   selected.
6. „Przypisz” sends `PATCH /api/participants/:id` with `{ rfidEpc }`. „Zapisz i dalej” saves
   and opens the dialog for the next runner.
7. The backend refuses a tag that another participant of the event holds (409, from the
   `UNIQUE(event_id, rfid_epc)` constraint) or that is a team's baton.
8. Closing the dialog sends `POST /api/rfid/scan-mode/stop`.

```
┌─────────────────────────────────────────┐
│  PRZYPISZ RFID                           │
│  #42 Jan Kowalski                        │
│  Obecny chip: brak                       │
│                                          │
│  ┌──────────────────────────────────┐   │
│  │ ● 8A450224   -3200 cdBm  ████▌  │ ← │
│  │   AB12CD34   -6100 cdBm  ██▌     │   │
│  │   EF34AB56   -7800 cdBm  █▌      │   │
│  └──────────────────────────────────┘   │
│                                          │
│  [Anuluj]  [Przypisz „8A450224"]         │
└─────────────────────────────────────────┘
```

### RSSI display rule: live signal, not peak

All RSSI signal-strength bars in the UI must show the most recent (live) reading,
not the all-time peak. When a tag leaves antenna range, bars must decay to zero
after a short timeout (3–5 s of silence). This applies everywhere signal strength
is shown: the Czytnik page's live view (`ReaderDashboard.jsx`, 3 s), the RFID assign
dialog (5 s), and any future RSSI display.

Using `Math.max()` (peak) for bars made them stick at the highest value ever
seen and never drop, so the operator had no way to tell if the tag was still in range.

Implementation:
- Store `lastRssi` (most recent reading) alongside `peakRssi` per tag/port.
- Use `lastRssi` for bar width and displayed dBm value.
- Track `lastSeenAt` timestamp; if stale (>timeout), set bar to 0 and dim the row.
- Use CSS `transition-all duration-500` so bars animate smoothly.

Do not revert this to peak-based display without explicit confirmation from the user.

## Participant status flow

```
registered
    │
    ▼ (checked in at race day stand)
checked_in
    │
    ▼ (first RFID crossing or manual)
started
    │
    ├──▶ finished  (second RFID crossing or manual)
    │
    └──▶ dnf       (Did Not Finish: manual, or „Zatrzymaj wyścig” for runners still on course)

registered/checked_in ──▶ dns   (Did Not Start: manual, or „Zatrzymaj wyścig”;
                                 a withdrawn runner is seeded as dns at race start)

any status ──▶ dsq   (manual only, requires a note, Disqualified)
```

## Race start and stop safety

`frontend/src/pages/RaceControl.jsx`, `backend/src/routes/races.js`.

### Starting
1. Click „Rozpocznij wyścig” on a category → a confirmation dialog opens.
2. The dialog shows the total participants, the checked-in count, and the names of the runners
   who are not checked in.
3. The operator picks a countdown (3, 5, 10 or 30 s; default 3) and clicks „Rozpocznij
   odliczanie”; the race starts at zero. „Startuj teraz (bez odliczania)” starts it at once.
   Both are disabled while nobody is checked in.
4. `POST /api/categories/:categoryId/races` creates a `race_run` with `started_at = now()` and
   status `active`, and seeds a result row for each runner on the start list (409 if the
   category already has an active run).
5. The crossing detector starts attributing reads to this race_run.

„Startuj wszystkie” (shown when more than one category can start) starts every pending
category with at least one checked-in runner, with the same countdown.

### Stopping
1. Click „Zatrzymaj wyścig” → a dialog with a slider that must be dragged to 100%.
2. „Zatrzymaj wyścig” sends `PATCH /api/races/:id` with `{ status: 'finished', markRemainingDnf: true }`:
   `finished_at = now()`, status `finished`, runners still `started` become `dnf`, and runners
   still `registered` or `checked_in` become `dns`.

### Restarting
- „Wznów” on a finished or cancelled category opens the same start dialog and creates a new
  `race_run`. „Wznów wszystkie” does this for every such category with a checked-in runner.
- The previous race_run keeps its status (`finished` or `cancelled`) and its results.

## CSV import formats

`POST /api/events/:id/import/categories` and `POST /api/events/:id/import/participants`
(multipart file upload, the ImportWizard in the frontend).

### Categories CSV
```csv
id,name
bieg-5km,Bieg 5km
bieg-10km,Bieg 10km
nordic-walking,Nordic Walking 5km
```
- `id` and `name` are required. `id` becomes the slug (lower-cased, spaces → `-`), used as the
  reference in the participants CSV.
- Import is idempotent: match by `(event_id, slug)`; an existing category gets the new name.

### Participants CSV
```csv
first_name,last_name,email,gender,birth_year,club,category_id,phone,tshirt_size
Jan,Kowalski,jan@example.com,M,1990,KS Biegacze,bieg-5km,500100200,L
Anna,Nowak,anna@example.com,K,1985,Klub NW Kraków,nordic-walking,,M
```
- `first_name` and `last_name` are required. `birth_date` may replace `birth_year` (a year is
  stored as 1 January). The phone may also be in a `telefon` or `tel` column and is normalised
  to `+48…`.
- `category_id` references the `id` column of the categories CSV. An unknown value is reported
  in the per-row errors and the participant is imported without a category.
- `bib_number` auto-assigned (next available per event), editable after in table. An emoji is
  picked for each new participant.
- `rfid_epc` is not in the import; it is assigned with the RFID assign dialog.
- Import is idempotent only for rows with an `email`: such a row matches a participant of the
  event who is not removed and has the same `email`, `first_name` and `last_name`, and updates
  it. A row without an `email` is always inserted as a new participant.

### Checkpoint CSV (API only)
```csv
epc,recorded_at,rssi_cdbm
8A450224,2026-02-26T10:43:22.000Z,-4200
AB12CD34,2026-02-26T10:44:01.000Z,-3900
```
`POST /api/races/:raceRunId/checkpoint-imports?label=…`. The EPC must be the hex form stored on
the participant to resolve.

## Frontend routes

`frontend/src/App.jsx`:

```
/                                 → redirect to /events
/events                           → event list + create event
/events/:id                       → event detail, ?tab= one of:
    categories (Kategorie)        → manage categories, import CSV
    participants (Uczestnicy)     → inline-edit table, RFID assign, import CSV, check-in
    teams (Zespoły)               → relay teams and batons
    checkpoints (Punkty kontrolne)→ checkpoints, volunteer links, Raspberry Pi command
    rfid (Ustawienia RFID)        → reader mode and detector thresholds
    camera (Audyt kamery)         → camera reads and health
    documents (Dokumenty), partners (Partnerzy), settings (Ustawienia: PINs)
/events/:id/race                  → race control (start/stop per category, live crossing feed)
/events/:id/results               → results per category, export buttons
/events/:id/podium                → podium page, rotating through the categories and genders
/events/:id/results/:categoryId   → the same podium page for one category
/reader                           → Czytnik: reader configuration and live view
```

## Podium view

`frontend/src/pages/PodiumPage.jsx` with `Podium` from `@leszyrun/ui`.

- 3 boxes layout: 2nd (left) | 1st (center, elevated) | 3rd (right)
- Each box shows the participant's emoji, name (`anonymizedName()`), club, position badge,
  place, and gun time (or „na trasie”)
- The emoji is the participant's `emoji` column. The host picks it at random with
  `pickEmoji()` in `backend/src/lib/emoji.js` from a pool of 127 animals and creatures,
  preferring one not yet used in the event. A runner from online registration gets theirs in
  Supabase (`registration_participant_emoji()`: the profile's avatar, or a random one from a
  copy of the same pool). 🏃 when a participant has none
- Refetches results every 5 seconds and on the `result:update` and `race:update` WebSocket
  messages
- The page sits outside the admin layout, so it can be shown on a projector

## Supabase sync

`backend/src/sync/`. The rules for changing it are in the `supabase-sync` skill.

- Push (`supabase.js`): every 3 seconds (`SYNC_INTERVAL_MS`), each push scheduled after the
  previous one ends. It checks connectivity with an HTTP HEAD to `<SUPABASE_URL>/rest/v1/` and
  upserts every row where `synced_at IS NULL`. A `trg_reset_synced_at_<table>` trigger sets
  `synced_at` back to NULL when a row changes.
- Tables pushed: events, categories, participants, host_teams, team_batons, race_runs,
  gate_crossings, results, team_laps, checkpoints (with their `checkpoint_categories` links),
  checkpoint_observations, event_documents. `gate_events` and the `vision_*` tables stay on the
  host.
- Pull (`configSync.js`): every 30 s it pulls events, categories, participants, host_teams,
  team_batons, checkpoints, race_runs, results, team_laps and event_documents, plus the
  checkpoint category links, so an event set up on one host appears on every other (test
  events, registration drafts and registration events LESZY.RUN does not time are refused). A
  pulled row never overwrites a local row that is waiting to be pushed.
- Realtime: `checkpoint_observations` INSERT and UPDATE (see above).
- Deletes are not propagated by the pull workers.
- The navbar shows the status: `SYNC` (online), `SYNC ERR` (a push failed), or `N PKT`
  (N rows pending while offline).

Supabase project: `<your-supabase-project-id>`

### Reverse sync: check-in data (Supabase → local)

All check-in writes (admin, staff, participant self-service) go to Supabase first. A reverse
sync worker (`backend/src/sync/checkinSync.js`) polls every 30 s and pulls `checkins` and
`checkin_documents` rows into local PostgreSQL.

Flow:
1. The participant opens the signed check-in link from the SMS → the public app calls the
   `self-checkin` edge function, which writes the Supabase `checkins` row. Staff check-in goes
   through the `checkin_confirm` RPC, and the admin panel's check-in through
   `POST /api/participants/:id/checkin`, which writes Supabase directly.
2. The reverse sync worker finds new or updated rows → upserts them into the local `checkins` table.
3. Race start reads the `participants.checkin` relation from the local DB to seed results as
   `checked_in`.

`event_secrets` (check-in and checkpoint PINs) lives only in Supabase and is never synced to
the local DB.

## Folder structure

```
LeszyRun/
├── ARCHITECTURE.md          (this file)
├── CLAUDE.md                (development conventions)
├── README.md                (setup + hardware config)
├── docker-compose.yml
├── mosquitto/               (native macOS, NOT in Docker)
│   └── config/mosquitto.conf    (data/ and log/ are written at runtime)
├── backend/
│   ├── Dockerfile
│   ├── package.json
│   ├── scripts/             scraper pipeline, publishing, purges
│   ├── test/
│   └── src/
│       ├── server.js            race timing API entry point (:3001)
│       ├── adminServer.js       leszy.run admin API entry point (127.0.0.1:3004)
│       ├── app/                 timingRoutes.js and adminRoutes.js: which routes each server registers
│       ├── db/
│       │   ├── index.js         Drizzle client
│       │   ├── schema.js        all table definitions
│       │   └── migrations/      managed by Drizzle Kit (+ meta/_journal.json)
│       ├── routes/              one file per resource (events, categories, participants,
│       │                        races, results, rfid, reader, checkpoints, sms, teamLaps,
│       │                        teamBatons, vision, …; calendar, clubs and scrapers for the admin)
│       ├── mqtt/
│       │   ├── client.js        connects to Mosquitto, parses messages
│       │   ├── crossingDetector.js  exit-triggered crossing algorithm
│       │   └── batonRelay.js    relay-in-any-order lap rules
│       ├── reader/              R700 REST client, MQTT host auto-heal
│       ├── ws/
│       │   └── broadcaster.js   WebSocket server, event broadcasting
│       ├── lib/                 shared helpers (emoji.js, positions.js, …)
│       ├── sms/
│       │   └── smsapi.js        SMSAPI.pl client wrapper
│       ├── scrapers/            race calendar scrapers, merge, enrichment
│       ├── vision/              camera audit ingest
│       └── sync/
│           ├── supabase.js      push worker (local → Supabase) and realtime subscription
│           ├── configSync.js    pull worker for event config and results
│           ├── checkinSync.js   pull worker for check-ins
│           ├── checkpointLinks.js   checkpoint_categories push and pull
│           └── realtimeObservations.js  applies realtime checkpoint_observations
├── leszy-admin/                 leszy.run admin UI (Kalendarz, Kluby, Statystyki; 127.0.0.1:3003, API backend/src/adminServer.js on :3004)
├── frontend/                    race timing admin UI
│   ├── Dockerfile
│   ├── package.json
│   ├── vite.config.js
│   ├── e2e/                     Playwright tests
│   └── src/
│       ├── main.jsx
│       ├── App.jsx              router setup
│       ├── lib/
│       │   ├── api.js           fetch wrappers used by TanStack Query
│       │   └── ws.js            WebSocket client hooks
│       ├── pages/
│       │   ├── Events.jsx
│       │   ├── EventDetail.jsx
│       │   ├── RaceControl.jsx
│       │   ├── Results.jsx
│       │   ├── PodiumPage.jsx
│       │   └── ReaderDashboard.jsx
│       └── components/
│           ├── ParticipantsTable/
│           │   ├── ParticipantsTable.jsx
│           │   └── RfidAssignDialog.jsx
│           ├── ImportWizard/
│           ├── Teams/, TeamLaps/, Checkin/, VisionAudit/
│           └── ui/              shadcn/ui components
├── public/                      public app (results, volunteer, check-in, calendar, accounts, registration)
│   ├── package.json
│   ├── vite.config.js
│   └── src/
│       ├── pages/
│       └── lib/                 Supabase client (supabase.js) and page logic
├── packages/ui/                 shared UI component library (@leszyrun/ui)
│   └── src/
│       ├── components/          Podium, CheckpointTrackingTable, PositionBadge, RunnerResultCard, TeamResults
│       └── lib/                 positionEstimation.js, teamResults.js, …
├── checkpoint-agent/            Raspberry Pi checkpoint agent (+ ui/)
├── supabase/                    migrations and edge functions
├── scheduler/                   cron daemon (purges)
├── enricher/                    Python LLM enricher
├── vision/                      finish-gate camera pipeline
├── deploy/pi/                   race Pi setup
├── scripts/                     dev.sh, worktree.sh, backups
└── tests/registration/          registration test suite
```
