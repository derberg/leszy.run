#!/bin/bash
# Keep the timing host on a Wi-Fi network that actually reaches the internet,
# and on the highest-priority known network when that one works.
#
# Run every minute by leszyrun-wifi-uplink.timer (as root). One run makes at
# most one decision:
#
#   1. A race run is active on the local database, or the database cannot be
#      asked: do nothing. Switching drops the uplink and the LAN panel for
#      seconds, and results queue locally anyway.
#   2. The current network has failed the internet check OFFLINE_CHECKS runs in
#      a row: try the other known networks in range, highest
#      autoconnect-priority first (then signal). Keep the first one that
#      reaches the internet; if none does, go back to the one we left.
#   3. The current network works, and a known network with a HIGHER
#      autoconnect-priority has been seen SEEN_CHECKS runs in a row at
#      MIN_SIGNAL or better, and nothing switched in the last MIN_DWELL_S:
#      move to it, and move back if it does not reach the internet.
#
# A network that failed the internet check after a switch is skipped for
# COOLDOWN_S. NetworkManager alone picks by priority only when it (re)connects
# and never checks the internet: on 2026-12-06 it joined LESZYRUN (priority 10)
# at boot and again when the phone hotspot vanished, and both times LESZYRUN's
# router had no uplink (DNS to its gateway and every HTTPS dial timed out), so
# the host stayed offline for 14 and 41 minutes on a working hotspot in range.
#
#   wifi-uplink.sh            decide and act
#   wifi-uplink.sh --dry-run  decide and print, change nothing (no rescan)
#
# Settings: /etc/default/leszyrun-wifi-uplink (see the README).
set -u

DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

ENABLED="${WIFI_UPLINK_ENABLED:-1}"
IFACE="${WIFI_IFACE:-wlan0}"
CHECK_URL="${CHECK_URL:-https://www.gstatic.com/generate_204}"
OFFLINE_CHECKS="${OFFLINE_CHECKS:-3}"
SEEN_CHECKS="${SEEN_CHECKS:-2}"
MIN_SIGNAL="${MIN_SIGNAL:-40}"
MIN_DWELL_S="${MIN_DWELL_S:-600}"
COOLDOWN_S="${COOLDOWN_S:-1800}"
CONNECT_WAIT_S="${CONNECT_WAIT_S:-45}"
STATE_DIR="${STATE_DIR:-/run/leszyrun-wifi-uplink}"
ENV_FILE="${ENV_FILE:-/home/leszyrun/leszyrun/.env}"
DATABASE_URL="${DATABASE_URL:-}"

log() { echo "wifi-uplink: $*"; }
now() { date +%s; }

if [ "$ENABLED" != "1" ]; then
  log "disabled (WIFI_UPLINK_ENABLED=$ENABLED)"
  exit 0
fi

if [ "$DRY_RUN" = 1 ]; then
  # Work on a copy, so a dry run never moves the real counters.
  dry_state="$(mktemp -d)"
  cp -R "$STATE_DIR/." "$dry_state/" 2>/dev/null
  STATE_DIR="$dry_state"
  trap 'rm -rf "$dry_state"' EXIT
fi
mkdir -p "$STATE_DIR"

# --- race guard ---------------------------------------------------------------

if [ -z "$DATABASE_URL" ] && [ -r "$ENV_FILE" ]; then
  DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' "$ENV_FILE" | tail -n 1 | tr -d '"'"'")"
fi
DATABASE_URL="${DATABASE_URL:-postgres://leszyrun:leszyrun@localhost:5432/leszyrun}"

active_runs="$(psql "$DATABASE_URL" -tAqc "SELECT count(*) FROM race_runs WHERE status = 'active'" 2>/dev/null)"
case "$active_runs" in
  0) ;;
  ''|*[!0-9]*) log "cannot read race_runs; doing nothing"; exit 0 ;;
  *) log "$active_runs race run(s) active; doing nothing"; exit 0 ;;
esac

# --- what NetworkManager knows ---------------------------------------------------

# Known Wi-Fi profiles: "uuid<TAB>priority<TAB>ssid<TAB>name", autoconnect only.
known_profiles() {
  local uuid type
  nmcli -g UUID,TYPE connection show | while IFS=: read -r uuid type; do
    [ "$type" = "802-11-wireless" ] || continue
    local ac prio ssid name
    ac="$(nmcli -g connection.autoconnect connection show "$uuid")"
    [ "$ac" = "yes" ] || continue
    prio="$(nmcli -g connection.autoconnect-priority connection show "$uuid")"
    ssid="$(nmcli -g 802-11-wireless.ssid connection show "$uuid")"
    name="$(nmcli -g connection.id connection show "$uuid")"
    printf '%s\t%s\t%s\t%s\n' "$uuid" "${prio:-0}" "$ssid" "$name"
  done
}

current_uuid() {
  local uuid dev
  nmcli -g UUID,DEVICE connection show --active | while IFS=: read -r uuid dev; do
    [ "$dev" = "$IFACE" ] && echo "$uuid"
  done
}

# Strongest signal per visible SSID: "ssid<TAB>signal". nmcli escapes ':' and
# '\' in terse output; the signal is the last field, so split on the last ':'.
visible_ssids() {
  local rescan=auto
  [ "$DRY_RUN" = 1 ] && rescan=no
  nmcli -t -f SSID,SIGNAL device wifi list ifname "$IFACE" --rescan "$rescan" 2>/dev/null |
    while IFS= read -r line; do
      local ssid="${line%:*}" sig="${line##*:}"
      ssid="${ssid//\\:/:}"
      ssid="${ssid//\\\\/\\}"
      [ -n "$ssid" ] && printf '%s\t%s\n' "$ssid" "$sig"
    done | sort -t "$(printf '\t')" -k2,2nr | awk -F '\t' '!seen[$1]++'
}

online() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --interface "$IFACE" --max-time 8 "$CHECK_URL" 2>/dev/null)"
  [ -n "$code" ] && [ "$code" != "000" ]
}

# After joining a network DHCP and routes take a few seconds.
online_after_join() {
  for _ in 1 2 3 4 5 6; do
    online && return 0
    sleep 5
  done
  return 1
}

# --- state ---------------------------------------------------------------------

read_num() { local v; v="$(cat "$STATE_DIR/$1" 2>/dev/null)"; case "$v" in ''|*[!0-9]*) echo 0 ;; *) echo "$v" ;; esac; }
write_state() { echo "$2" > "$STATE_DIR/$1"; }

in_cooldown() { [ "$(read_num "cooldown-$1")" -gt "$(now)" ]; }
set_cooldown() { write_state "cooldown-$1" "$(( $(now) + COOLDOWN_S ))"; }

# Bring a profile up; on a failed internet check put it on cooldown and return 1.
switch_to() {
  local uuid="$1" name="$2"
  if [ "$DRY_RUN" = 1 ]; then
    log "dry run: would switch to '$name'"
    return 0
  fi
  log "switching to '$name'"
  write_state last-switch "$(now)"
  if nmcli --wait "$CONNECT_WAIT_S" connection up "$uuid" >/dev/null 2>&1 && online_after_join; then
    log "'$name' reaches the internet"
    write_state offline-count 0
    return 0
  fi
  log "'$name' does not reach the internet; skipping it for ${COOLDOWN_S}s"
  set_cooldown "$uuid"
  return 1
}

# --- decide --------------------------------------------------------------------

profiles="$(known_profiles)"
visible="$(visible_ssids)"
cur="$(current_uuid)"

if [ -z "$cur" ]; then
  log "$IFACE has no active connection; NetworkManager is connecting"
  write_state offline-count 0
  exit 0
fi

cur_line="$(printf '%s\n' "$profiles" | awk -F '\t' -v u="$cur" '$1 == u')"
cur_prio="$(printf '%s' "$cur_line" | cut -f2)"
cur_name="$(printf '%s' "$cur_line" | cut -f4)"
cur_prio="${cur_prio:-0}"
[ -n "$cur_name" ] || cur_name="$(nmcli -g connection.id connection show "$cur")"

# Candidates: known, in range, not current, not cooling down.
# "priority<TAB>signal<TAB>uuid<TAB>name", best first.
candidates="$(
  printf '%s\n' "$profiles" | while IFS="$(printf '\t')" read -r uuid prio ssid name; do
    [ -n "$uuid" ] && [ "$uuid" != "$cur" ] || continue
    sig="$(printf '%s\n' "$visible" | awk -F '\t' -v s="$ssid" '$1 == s { print $2 }')"
    [ -n "$sig" ] || continue
    in_cooldown "$uuid" && continue
    printf '%s\t%s\t%s\t%s\n' "$prio" "$sig" "$uuid" "$name"
  done | sort -t "$(printf '\t')" -k1,1nr -k2,2nr
)"

if online; then
  write_state offline-count 0
else
  count=$(( $(read_num offline-count) + 1 ))
  write_state offline-count "$count"
  log "'$cur_name' failed the internet check ($count/$OFFLINE_CHECKS)"
  if [ "$count" -lt "$OFFLINE_CHECKS" ]; then
    exit 0
  fi
  if [ -z "$candidates" ]; then
    log "no other known network in range"
    write_state offline-count 0
    exit 0
  fi
  set_cooldown "$cur"
  while IFS="$(printf '\t')" read -r _prio _sig uuid name; do
    switch_to "$uuid" "$name" && exit 0
  done <<EOF
$candidates
EOF
  # Nothing better: return to where we were (it may have recovered).
  [ "$DRY_RUN" = 1 ] || nmcli --wait "$CONNECT_WAIT_S" connection up "$cur" >/dev/null 2>&1
  write_state offline-count 0
  exit 0
fi

# Online. Is a higher-priority network steadily in range?
best="$(printf '%s\n' "$candidates" | awk -F '\t' -v p="$cur_prio" -v m="$MIN_SIGNAL" '$1 > p && $2 >= m' | head -n 1)"
if [ -z "$best" ]; then
  write_state seen-count 0
  log "online on '$cur_name' (priority $cur_prio)"
  exit 0
fi

best_uuid="$(printf '%s' "$best" | cut -f3)"
best_name="$(printf '%s' "$best" | cut -f4)"
if [ "$(cat "$STATE_DIR/seen-uuid" 2>/dev/null)" = "$best_uuid" ]; then
  seen=$(( $(read_num seen-count) + 1 ))
else
  seen=1
fi
write_state seen-uuid "$best_uuid"
write_state seen-count "$seen"

if [ "$seen" -lt "$SEEN_CHECKS" ]; then
  log "'$best_name' in range ($seen/$SEEN_CHECKS), staying on '$cur_name'"
  exit 0
fi
since=$(( $(now) - $(read_num last-switch) ))
if [ "$since" -lt "$MIN_DWELL_S" ]; then
  log "'$best_name' preferred, but last switch was ${since}s ago (< ${MIN_DWELL_S}s)"
  exit 0
fi

if ! switch_to "$best_uuid" "$best_name"; then
  log "returning to '$cur_name'"
  nmcli --wait "$CONNECT_WAIT_S" connection up "$cur" >/dev/null 2>&1 || true
fi
write_state seen-count 0
exit 0
