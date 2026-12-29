Quick start: one command starts everything.

```bash
./scripts/dev.sh            # mosquitto + docker (db/scheduler/searxng) + backend + frontend + leszy.run admin
```

```bash
./scripts/dev.sh --public   # same, plus the public app on :3002
```

```bash
./scripts/dev.sh --no-admin # race timing only, without the leszy.run admin
```

Ctrl+C stops the native processes. The Docker services keep running.

Reader check before a race: the Czytnik page of the admin panel (http://localhost:3000/reader) shows the reader as reachable and connected to the broker.

Need to (re)start just one piece? Each dependency has its own copy-paste block:

```bash
# Mosquitto (MQTT broker, native, from project root)
/opt/homebrew/sbin/mosquitto -c mosquitto/config/mosquitto.conf
```

```bash
# Docker services: PostgreSQL + scheduler + SearXNG
docker compose up -d
```

```bash
# Backend API (native, http://localhost:3001)
cd backend && npm run dev
```

```bash
# Race timing admin UI (native, http://localhost:3000)
cd frontend && npm run dev
```

```bash
# leszy.run admin: Kalendarz, Kluby, Statystyki (API http://127.0.0.1:3004, UI http://127.0.0.1:3003)
cd backend && npm run dev:admin
cd leszy-admin && npm run dev
```

```bash
# Both panels on a phone or tablet, over Tailscale: run once, open the printed addresses
scripts/phone.sh on       # scripts/phone.sh off | status
```

```bash
# Public app, optional (http://localhost:3002); fetch-manifests downloads the calendar data first
cd public && node scripts/fetch-manifests.js --dev && npx vite --port 3002
```

# LeszyRun

RFID race timing system for running events. Impinj R700 readers publish tag reads over MQTT, and the backend turns them into start and finish times. Results update live in the admin panel, on the podium page and on the public results page.

```
Impinj R700(s) ──MQTT──▶ Mosquitto (native macOS)
                                  │
                            localhost:1883
                                  │
                         ┌────────▼────────┐
                         │  Node.js/Fastify │
                         │  + Crossing      │  (native macOS)
                         │    Detector      │
                         └────────┬────────┘
                                  │
                         ┌────────▼────────┐
                         │  PostgreSQL 16   │
                         │  (Docker volume) │
                         └────────┬────────┘
                                  │ sync when online
                         ┌────────▼────────┐
                         │    Supabase     │ (optional)
                         └─────────────────┘
```

## Prerequisites

- Docker + Docker Compose
- Node.js 22 or later (the Docker images use 22, CI uses 24)
- [Homebrew](https://brew.sh) (for Mosquitto)
- [mqttx CLI](https://mqttx.app/cli) (optional, for debugging)

## First-time setup

1. Install dependencies

```bash
npm install
```

This installs the dependencies of every workspace in the root `package.json`: backend, frontend, leszy-admin, public, packages/ui, scheduler and checkpoint-agent.

2. Configure environment

Create `.env` in the repo root. There is no template; CLAUDE.md, "Environment variables", lists every variable. Add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` if you want cloud sync.

3. Start Mosquitto (see [MQTT broker](#mqtt-broker) below)

4. Build the backend Docker image. The scheduler runs every job (the purges, the weekly digest, and the daily pipeline when it is on) as a one-shot container from this image; the live backend runs natively.

```bash
docker compose --profile docker build backend
```

Re-run this after backend code changes so the scheduler's jobs pick them up.

5. Start each dependency, one copy-paste block each, in this order:

```bash
# Mosquitto (MQTT broker, native, from project root)
/opt/homebrew/sbin/mosquitto -c mosquitto/config/mosquitto.conf
```

```bash
# Docker services: PostgreSQL (port 5432) + scheduler + SearXNG (port 8888)
docker compose up -d
```

```bash
# Backend API, native so it can see the reader's LAN interface (port 3001)
cd backend && npm run dev
```

```bash
# Admin frontend (port 3000)
cd frontend && npm run dev
```

```bash
# Public app: landing page + kalendarz, optional (port 3002)
cd public && node scripts/fetch-manifests.js --dev && npx vite --port 3002
```

| Service    | URL                   | Runs        |
|------------|-----------------------|-------------|
| Frontend   | http://localhost:3000 | native (Vite) |
| Backend    | http://localhost:3001 | native (Node) |
| Public app | http://localhost:3002 | native (Vite) |
| leszy.run admin UI | http://127.0.0.1:3003 | native (Vite) |
| leszy.run admin API | http://127.0.0.1:3004 | native (Node) |
| PostgreSQL | localhost:5432        | Docker      |
| Mosquitto  | localhost:1883        | native      |

## Development

Backend and frontend run natively, not in Docker. The backend must see the Mac's real network interfaces to talk to the RFID reader, and native Vite gives instant HMR. `npm run dev` in `backend/` uses `node --watch` (auto-restart on change) and reads `.env` from the repo root; `npm run dev` in `frontend/` is plain Vite HMR on port 3000. The leszy.run admin (Kalendarz, Kluby, Statystyki) is a separate pair that runs on the Mac only, on loopback: `npm run dev:admin` in `backend/` (API, 127.0.0.1:3004) and `npm run dev` in `leszy-admin/` (UI, 127.0.0.1:3003). Timing hosts never run it. A phone or tablet opens both panels over Tailscale after `scripts/phone.sh on`: the servers stay on loopback, and the leszy.run admin accepts only the Tailscale login that owns the Mac (`backend/src/app/tailnet.js`). Its phone and tablet screens have Playwright tests against mocked answers: `cd leszy-admin && npm run test:e2e` (own port 3013, no backend).

Docker runs the stateful and background pieces: PostgreSQL, the scheduler, and SearXNG. The compose `backend`/`frontend` services still exist behind the `docker` profile. The scheduler runs each of its jobs as a one-shot backend container (`docker compose --profile docker run --rm backend …`), and `docker compose --profile docker up --build` still brings up the old full-Docker stack if ever needed.

Database migrations run automatically on backend startup. Data is stored in the named volume `pgdata` and survives `docker compose down`. Only `docker compose down -v` deletes it.

## MQTT broker

Eclipse Mosquitto runs natively on macOS, not in Docker (hardware constraint: the R700 must reach the broker over the LAN).

### Install

```bash
brew install mosquitto
```

### Start

Run from the project root:

```bash
# pkill mosquitto or lsof -ti :1883 | xargs kill -9 - in case already started somewhere
/opt/homebrew/sbin/mosquitto -c mosquitto/config/mosquitto.conf
```

The broker listens on every interface, so the reader can reach it:
- MQTT: port `1883`
- WebSocket: port `9001`

Logs print to stdout and to `mosquitto/log/mosquitto.log`. Git ignores `mosquitto/log/` and `mosquitto/data/` (the persistence directory), so in a fresh clone create both once: `mkdir -p mosquitto/log mosquitto/data`.

## Impinj R700 configuration

The admin panel configures the reader over its REST API, from the Czytnik page (http://localhost:3000/reader). The reader's own web UI (`https://<reader>/ui`) is needed only to check something by hand.

1. Connect the R700 by Ethernet. On a direct cable with no router, the reader and the Mac both get a link-local `169.254.x.x` address.
2. In Czytnik, fill „Adres czytnika głównego” with the reader's IP or mDNS name, for example `impinj-17-0a-30.local` (`arp -a | grep -i impinj` shows it). „Adres czytnika mety” is only for a second reader at the finish. The login defaults to `root`.
3. Fill „Host MQTT” with the Mac's IP on the interface that reaches the reader („jak znaleźć?” shows the commands). Once it is set, the backend checks every 30 s which interface reaches the reader and pushes a new broker address to the reader when the Mac's address changes (`backend/src/reader/mqttHostHeal.js`).
4. Press „Konfiguruj MQTT + Preset”. It pushes the MQTT settings (broker port 1883, topic `leszyrun`, or `leszyrun/finish` for the finish reader, client ID `LeszyRunMain` or `LeszyRunFinish`, QoS 1 by default) and the inventory preset `leszyrun`.
5. Press „Uruchom skanowanie” to start inventory. Raw reads appear under Sterowanie, „Surowe odczyty RFID”.

The preset starts from `backend/src/inventory-preset.json`: four antenna ports at 31.5 dBm, dual-target, session 1, RF mode 1210. Czytnik can edit it, and the edited copy is kept in the `inventory_preset` row of the `settings` table. If the reader lost its configuration (a factory reset), steps 4 and 5 restore it.

## Daily scrape→enrich→publish scheduler

The `scheduler` container can run the full pipeline (`PIPELINE_CRON`) and its watchdog (`WATCHDOG_CRON`) with `node-cron`, Europe/Warsaw. `docker-compose.yml` sets both to `off`, because Orca automations on the host run the daily scrape and the data audit. To turn one on, set it to a cron expression, such as `0 8 * * *` for the pipeline or `0 10 * * *` for the watchdog. The purges and the weekly digest still run in the container. On any failure it sends an email via SendGrid to `PIPELINE_ALERT_EMAIL`.

Check it's loaded and pick up the latest banner:

```bash
docker compose ps scheduler && docker logs leszyrun-scheduler-1 --tail 5
```

Trigger a manual run:

```bash
docker compose exec scheduler npm run pipeline
```

Full design: [docs/superpowers/specs/2026-05-04-dockerized-pipeline-scheduler-design.md](docs/superpowers/specs/2026-05-04-dockerized-pipeline-scheduler-design.md).

## Supabase sync (optional)

Set these in `.env`:

```
SUPABASE_URL=https://<project-id>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service_role_key>
```

Use the service role key, not the anon/publishable key: it bypasses RLS. Sync runs both ways when online. The backend pushes changed local rows every 3 s. Every 30 s it pulls event config and results, and that pull never overwrites a row changed locally and not yet pushed. It also pulls check-ins every 30 s and checkpoint observations over Supabase realtime, and those two pulls do overwrite the local row. `backend/src/sync/CLAUDE.md` lists the tables each worker pulls.

## Debugging

Subscribe to all MQTT topics:

```bash
mqttx sub -h localhost -p 1883 -t "#"
```

Publish a test message:

```bash
mqttx pub -h localhost -p 1883 -t "leszyrun" -m '{"timestamp":"2026-01-01T10:00:00Z","eventType":"tagInventory","tagInventoryEvent":{"epc":"ikUCJA==","antennaPort":1,"peakRssiCdbm":-3200}}'
```

## How gate crossings are detected

The RFID reader reports reads about every 200 ms. For every runner the system tracks signal strength (RSSI) in cdBm: the closer to 0, the stronger (-2000 is a stronger signal than -6000).

### Start: wait until the runner leaves the gate

```
Kowalski runs through the start gate:

  read 1:  -5200  (5 m before the gate)
  read 2:  -4100  (3 m)
  read 3:  -2800  (1 m)
  read 4:  -1900  ← RSSI peak = Kowalski AT the gate
  read 5:  -2400  (running away)
  read 6:  -3500
  read 7:  -5100  (5 m past the gate)
  [3 s of silence]
               ↑
               no read for 3 s → CONFIRMED ✓

  startTime = timestamp of read 4 (-1900), the peak
```

A start is confirmed when the signal has been gone for `gone_window_seconds` (the admin form calls it „Okno przejścia”, default 3 s). Every new read resets the countdown, because runners stand in the start corral inside the antennas' range and keep being read. The start is confirmed only once the runner has actually run off.

### Finish: the pass closes 2 s after its strongest read

```
Kowalski crosses the finish line:

  0.0 s  read 1:  -7400  (~5 m before the gate) → opens the pass
  0.8 s  read 2:  -5100  stronger: new peak
  1.4 s  read 3:  -3900  ← RSSI peak
  2.1 s  read 4:  -5600  (stops past the line) weaker: changes nothing
  2.9 s  read 5:  -5500
  3.4 s  2 s with no stronger read → CONFIRMED ✓
  later reads -5400, -5300, … → ignored

  finishTime = timestamp of read 3 (-3900)
```

The first read opens a pass. Each stronger read becomes the new peak, and the pass closes 2 s after the last new peak (`FINISH_QUIET_MS` in `backend/src/mqtt/crossingDetector.js`), and never later than 6 s after its first read (`FINISH_MAX_PASS_MS`). A weaker read changes nothing, so a runner who stands at the finish cannot hold the pass open, and reads after it closes never change their time. The checkpoint agent uses the same rule (`PASS_QUIET_MS`, default 2000, and `PASS_MAX_MS`, default 6000).

Either way, the recorded time is the peak, when the runner was closest to the antennas, not the moment the pass closed.

`gone_window_seconds` is set per event in the Ustawienia RFID tab. It times the start, and in a baton relay also when a lap pass closes and who leaves with the baton. It does not affect the finish of an ordinary race.

## Docs

- [ARCHITECTURE.md](ARCHITECTURE.md): full system design, DB schema, crossing detection algorithm, CSV formats
- [CLAUDE.md](CLAUDE.md): development conventions

## License

Copyright (C) 2026 Łukasz Górnicki.

LeszyRun is free software, licensed under the
[GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). You may
use, modify and run it, commercially too, but anyone who runs a modified
version as a network service must offer its users the complete source of that
version under the same licence.

Bundled third-party files keep their own licences: the fonts under
`public/public/fonts/`, `frontend/public/fonts/`, `leszy-admin/public/fonts/`,
`public/og-fonts/` and `vision/fonts/` (Barlow Condensed, Rajdhani, IBM Plex
Mono) are under the SIL Open Font License 1.1.
