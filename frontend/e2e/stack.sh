#!/usr/bin/env bash
# Isolated stack for the admin panel's e2e tests (frontend/e2e/), on macOS and
# in CI (Linux). Everything runs on its own ports, so it never touches the
# Mac's real stack:
#   Postgres  127.0.0.1:55471  (container e2e-admin-pg, throwaway, no volume)
#   Mosquitto 127.0.0.1:18871  (container e2e-admin-mqtt: the backend's MQTT
#                                clientId is fixed, so sharing :1883 would kick
#                                the real backend off)
#   Backend   :3071            (no SUPABASE_URL: every sync worker stays off)
#   Admin UI  :3072
#
# The backend is started with `env -i` and WITHOUT --env-file, so the
# repo-root .env (real DB, production Supabase) is never read.
#
#   frontend/e2e/stack.sh up     start everything, wait until it answers
#   frontend/e2e/stack.sh down   stop everything this script started
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUN_DIR="${E2E_ADMIN_RUN_DIR:-/tmp/e2e-admin-stack}"
PG_PORT=55471
MQTT_PORT=18871
API_PORT=3071
UI_PORT=3072
PG_NAME=e2e-admin-pg
MQTT_NAME=e2e-admin-mqtt
PG_IMAGE=postgres:16
MQTT_IMAGE='eclipse-mosquitto:2.0.22@sha256:81a6193ae693942a3231cd3ac52875b02b7e3a19da671b2fb4b55cc874c5b279'

port_pid() { lsof -ti "tcp:$1" -sTCP:LISTEN 2>/dev/null | head -1 || true; }
running() { docker ps --format '{{.Names}}' | grep -qx "$1"; }

wait_for() { # url, label
  for _ in $(seq 1 90); do
    if curl -fsS -o /dev/null "$1" 2>/dev/null; then echo "  $2 ready"; return 0; fi
    sleep 1
  done
  echo "  $2 did not answer at $1 (logs in $RUN_DIR)" >&2; return 1
}

up() {
  mkdir -p "$RUN_DIR"

  if ! running "$PG_NAME"; then
    docker run -d --rm --name "$PG_NAME" \
      -e POSTGRES_USER=leszyrun -e POSTGRES_PASSWORD=leszyrun -e POSTGRES_DB=leszyrun \
      -p "127.0.0.1:$PG_PORT:5432" "$PG_IMAGE" >/dev/null
  fi

  if ! running "$MQTT_NAME"; then
    printf 'listener 1883\nallow_anonymous true\n' > "$RUN_DIR/mosquitto.conf"
    docker run -d --rm --name "$MQTT_NAME" \
      -v "$RUN_DIR/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" \
      -p "127.0.0.1:$MQTT_PORT:1883" "$MQTT_IMAGE" >/dev/null
  fi

  for _ in $(seq 1 30); do
    docker exec "$PG_NAME" pg_isready -U leszyrun >/dev/null 2>&1 && break; sleep 1
  done
  echo "  postgres ready"

  if [ -z "$(port_pid $API_PORT)" ]; then
    (cd "$ROOT/backend" && env -i PATH="$PATH" HOME="$HOME" \
      DATABASE_URL="postgres://leszyrun:leszyrun@127.0.0.1:$PG_PORT/leszyrun" \
      MQTT_URL="mqtt://127.0.0.1:$MQTT_PORT" PORT="$API_PORT" \
      nohup node src/server.js > "$RUN_DIR/backend.log" 2>&1 < /dev/null &)
  fi
  wait_for "http://127.0.0.1:$API_PORT/health" backend
  for _ in $(seq 1 30); do
    grep -q '\[MQTT\] Subscribed' "$RUN_DIR/backend.log" && break; sleep 1
  done
  grep -q '\[MQTT\] Subscribed' "$RUN_DIR/backend.log" || { echo "  backend never subscribed to MQTT" >&2; exit 1; }
  echo "  mqtt ready"

  if [ -z "$(port_pid $UI_PORT)" ]; then
    (cd "$ROOT/frontend" && \
      VITE_API_URL="http://localhost:$API_PORT" VITE_WS_URL="ws://localhost:$API_PORT" \
      nohup npx vite --port "$UI_PORT" --strictPort > "$RUN_DIR/frontend.log" 2>&1 < /dev/null &)
  fi
  wait_for "http://localhost:$UI_PORT/" "admin UI"
}

down() {
  for p in $UI_PORT $API_PORT; do
    pid="$(port_pid $p)"
    if [ -n "$pid" ]; then kill "$pid" && echo "  stopped :$p"; fi
  done
  for c in "$MQTT_NAME" "$PG_NAME"; do
    if docker rm -f "$c" >/dev/null 2>&1; then echo "  removed $c"; fi
  done
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *) echo "usage: $0 up|down" >&2; exit 2 ;;
esac
