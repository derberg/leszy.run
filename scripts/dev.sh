#!/usr/bin/env bash
# Start the whole LeszyRun dev stack with one command. Ctrl+C stops everything
# this script started (Docker services keep running — they're cheap and stateful).
#
#   ./scripts/dev.sh              # mosquitto + docker (db/scheduler/searxng) + timing backend + timing UI
#                                 # + leszy.run admin (Kalendarz, Kluby, Statystyki: backend :3004, UI :3003)
#   ./scripts/dev.sh --public     # also start the public app on :3002
#   ./scripts/dev.sh --no-admin   # race timing only (what a race day needs)
#
# Each piece can still be started on its own: see CLAUDE.md, "Running locally".
set -euo pipefail
cd "$(dirname "$0")/.."

WITH_PUBLIC=0
WITH_ADMIN=1
for arg in "$@"; do
  case "$arg" in
    --public) WITH_PUBLIC=1 ;;
    --no-admin) WITH_ADMIN=0 ;;
    *) echo "[dev] unknown option: $arg" >&2; exit 2 ;;
  esac
done

MOSQUITTO_BIN="${MOSQUITTO_BIN:-/opt/homebrew/sbin/mosquitto}"

# ── Mosquitto (skip if something already listens on 1883) ─────────────────────
if nc -z localhost 1883 2>/dev/null; then
  echo "[dev] mosquitto: already running on :1883 — leaving it alone"
else
  echo "[dev] mosquitto: starting"
  "$MOSQUITTO_BIN" -c mosquitto/config/mosquitto.conf 2>&1 | sed -l 's/^/[mosquitto] /' &
fi

# ── Docker: PostgreSQL + scheduler + SearXNG ─────────────────────────────────
echo "[dev] docker: starting db + scheduler + searxng"
docker compose up -d

# ── Native apps ──────────────────────────────────────────────────────────────
# backend + frontend MUST run natively (they need the Mac's LAN interfaces / the
# reader auto-heal). A leftover `docker compose --profile docker` container from
# the old all-Docker setup would squat the port and — worse — run stale code that
# can't see en8, so we stop it first rather than silently skipping (the bug that
# once left a 3-day-old Docker backend serving :3001).
start_app() { # name port dir compose_service cmd...
  local name="$1" port="$2" dir="$3" svc="$4"; shift 4
  if nc -z localhost "$port" 2>/dev/null; then
    # Is the squatter our own compose container? If so, stop it and take over.
    if [[ -n "$svc" ]] && docker compose --profile docker ps --status running --services 2>/dev/null | grep -qx "$svc"; then
      echo "[dev] $name: stale Docker '$svc' container holds :$port — stopping it to run native"
      docker compose --profile docker stop "$svc" >/dev/null 2>&1 || true
    else
      echo "[dev] $name: something${svc:+ (not our Docker '$svc')} already listens on :$port — skipping"
      return
    fi
  fi
  echo "[dev] $name: starting on :$port"
  (cd "$dir" && "$@") 2>&1 | sed -l "s/^/[$name] /" &
}

start_app backend  3001 backend  backend  npm run dev
start_app frontend 3000 frontend frontend npm run dev
if [[ "$WITH_ADMIN" == 1 ]]; then
  # leszy.run admin: listens on 127.0.0.1 only, needs SUPABASE_URL + service key in .env
  start_app admin-api 3004 backend "" npm run dev:admin
  start_app admin     3003 leszy-admin "" npm run dev
fi
if [[ "$WITH_PUBLIC" == 1 ]]; then
  start_app public 3002 public "" sh -c "node scripts/fetch-manifests.js --dev && npx vite --port 3002"
fi

echo "[dev] all up — timing http://localhost:3000 · timing API http://localhost:3001"
if [[ "$WITH_ADMIN" == 1 ]]; then
  echo "[dev] leszy.run admin http://127.0.0.1:3003 · admin API http://127.0.0.1:3004"
fi
# On a phone, once `scripts/phone.sh on` has been run.
if phone="$(scripts/phone.sh status 2>/dev/null)"; then
  [[ "$WITH_ADMIN" == 1 ]] || phone="$(grep -v '^leszy.run admin:' <<< "$phone")"
  sed 's/^/[dev] phone: /' <<< "$phone"
fi
echo "[dev] Ctrl+C stops everything"
wait
