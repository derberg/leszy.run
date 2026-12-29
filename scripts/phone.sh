#!/usr/bin/env bash
# Open both local panels on the operator's phone or tablet, over Tailscale.
#
#   scripts/phone.sh on       # once; the setting survives a restart of the Mac
#   scripts/phone.sh off
#   scripts/phone.sh status   # prints the addresses, exit 1 when off
#
# It adds two https ports to `tailscale serve` on this machine:
#   8443  leszy.run admin   /     -> 127.0.0.1:3003   /api -> 127.0.0.1:3004/api
#   8444  race panel        /     -> localhost:3000   /api -> 127.0.0.1:3001/api   /ws -> 127.0.0.1:3001
# Only devices of the tailnet reach them, and the leszy.run admin also checks the
# Tailscale login (backend/src/app/tailnet.js). It never uses `tailscale funnel`
# or `serve reset`, and never touches another port.
set -euo pipefail

usage() { echo "Usage: scripts/phone.sh on|off|status" >&2; exit 2; }
[[ $# == 1 ]] || usage
case "$1" in on|off|status) ;; *) usage ;; esac

command -v tailscale >/dev/null || { echo "[phone] tailscale is not installed" >&2; exit 1; }

# port path target, one per line
ROUTES='8443 / http://127.0.0.1:3003
8443 /api http://127.0.0.1:3004/api
8444 / http://localhost:3000
8444 /api http://127.0.0.1:3001/api
8444 /ws http://127.0.0.1:3001'

# Compares ROUTES with the live serve config. Prints "have <route>" or
# "miss <route>" for each, and "foreign <port> <what>" for anything on our ports
# that is not ours, foreground sessions and funnel included.
# An unreadable config is an error, never an empty one: callers assign the output
# (state="$(compare)"), which stops the script; inside <<< a failure is lost.
compare() {
  local serve
  serve="$(tailscale serve status --json)" || { echo "[phone] cannot read the tailscale serve config" >&2; return 1; }
  SERVE="$serve" HOST="$HOST" ROUTES="$ROUTES" node -e '
    const { SERVE, HOST, ROUTES } = process.env
    const root = JSON.parse(SERVE.trim() || "{}") || {}
    const routes = ROUTES.split("\n").map((l) => l.split(" "))
    const ports = [...new Set(routes.map((r) => r[0]))]
    const norm = (t) => String(t || "").replace("//localhost:", "//127.0.0.1:").replace(/\/$/, "")
    const ours = (port, path, target) => routes.some((r) => r[0] === port && r[1] === path && norm(r[2]) === norm(target))
    for (const [port, path, target] of routes) {
      const live = root.Web?.[`${HOST}:${port}`]?.Handlers?.[path]?.Proxy
      console.log(live && norm(live) === norm(target) ? "have" : "miss", port, path, target)
    }
    for (const cfg of [root, ...Object.values(root.Foreground || {})]) {
      for (const [port, tcp] of Object.entries(cfg.TCP || {})) {
        if (ports.includes(port) && !tcp.HTTPS) console.log("foreign", port, tcp.TCPForward || "http")
      }
      for (const [key, web] of Object.entries(cfg.Web || {})) {
        const at = key.lastIndexOf(":"), host = key.slice(0, at), port = key.slice(at + 1)
        if (!ports.includes(port)) continue
        for (const [path, h] of Object.entries(web.Handlers || {})) {
          if (cfg === root && host === HOST && ours(port, path, h.Proxy)) continue
          console.log("foreign", port, path, h.Proxy || h.Path || "text")
        }
      }
      for (const [key, on] of Object.entries(cfg.AllowFunnel || {})) {
        const port = key.slice(key.lastIndexOf(":") + 1)
        if (on && ports.includes(port)) console.log("foreign", port, "funnel (open to the internet)")
      }
    }' || { echo "[phone] cannot read the tailscale serve config" >&2; return 1; }
}

print_addresses() {
  local name port url
  while read -r port name; do
    url="https://$HOST:$port"
    echo "$name: $url"
    if [[ -t 1 ]] && command -v qrencode >/dev/null; then qrencode -t ANSIUTF8 "$url"; fi
  done <<< "8443 leszy.run admin
8444 race panel"
}

complain() {
  echo "[phone] these ports already serve something else, left as they are:" >&2
  grep '^foreign ' <<< "$1" | sed 's/^foreign /[phone]   /' >&2
}

HOST="$(tailscale status --json | node -e '
  const s = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  if (s.BackendState !== "Running" || !s.Self?.DNSName) process.exit(1)
  console.log(s.Self.DNSName.replace(/\.$/, "").toLowerCase())')" \
  || { echo "[phone] Tailscale is not running" >&2; exit 1; }

state="$(compare)"

case "$1" in
  status)
    if grep -Eq '^(miss|foreign) ' <<< "$state"; then
      if grep -q '^foreign ' <<< "$state"; then complain "$state"; fi
      echo "off"
      exit 1
    fi
    print_addresses
    ;;
  on)
    if grep -q '^foreign ' <<< "$state"; then complain "$state"; exit 1; fi
    while read -r have port path target; do
      [[ "$have" == miss ]] || continue
      tailscale serve --bg --https="$port" --set-path="$path" "$target" < /dev/null >&2 \
        || { echo "[phone] tailscale serve failed on port $port; undo with: scripts/phone.sh off" >&2; exit 1; }
    done <<< "$state"
    after="$(compare)"
    if grep -Eq '^(miss|foreign) ' <<< "$after"; then
      echo "[phone] tailscale serve did not keep every route: tailscale serve status" >&2
      exit 1
    fi
    print_addresses
    ;;
  off)
    while read -r have port path _; do
      [[ "$have" == have ]] || continue
      tailscale serve --https="$port" --set-path="$path" off < /dev/null >&2
    done <<< "$state"
    left="$(compare)"
    if grep -q '^foreign ' <<< "$left"; then complain "$left"; exit 1; fi
    if grep -q '^have ' <<< "$left"; then echo "[phone] could not remove every route: tailscale serve status" >&2; exit 1; fi
    echo "off"
    ;;
esac
