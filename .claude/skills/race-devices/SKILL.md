---
name: race-devices
description: "Use before connecting to, deploying to, updating or debugging a race Raspberry Pi (checkpoint1 timing host, checkpoint2 agent) or an Impinj R700 reader: where the credentials live (readme-internal.md), Tailscale vs .local, update-pi.sh, deploy/pi systemd units and Wi-Fi uplink, the Pi clock, and the R700 REST/MQTT/inventory-preset docs."
---

# Race devices (Pi and R700)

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
