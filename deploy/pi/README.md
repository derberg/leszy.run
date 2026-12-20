# Timing host on a Raspberry Pi (checkpoint1)

Everything the timing host runs comes from this repository, except two things
that are set by hand: `~/leszyrun/.env` (the Supabase keys, never committed) and
the Wi-Fi profiles (`nmcli`). PostgreSQL 17 and Mosquitto are Debian packages.

| File | Installed as |
|---|---|
| `leszyrun-backend.service` | `/etc/systemd/system/leszyrun-backend.service` (Fastify on :3001) |
| `leszyrun-frontend.service` | `/etc/systemd/system/leszyrun-frontend.service` (admin panel on :3000) |
| `serve-frontend.mjs` | run in place by the frontend unit; serves `frontend/dist` |
| `wifi-uplink.sh` | run in place by the uplink unit, every minute |
| `leszyrun-wifi-uplink.service`, `.timer` | `/etc/systemd/system/` |
| `leszyrun-wifi-uplink.default` | `/etc/default/leszyrun-wifi-uplink` (optional settings) |
| `NetworkManager/90-leszyrun-wifi-powersave.conf` | `/etc/NetworkManager/conf.d/` (Wi-Fi power save off) |

The camera units live in `vision/systemd/`, the checkpoint agent's unit in
`checkpoint-agent/README.md`.

## Install or reinstall the units

```bash
cd ~/leszyrun
sudo cp deploy/pi/leszyrun-backend.service deploy/pi/leszyrun-frontend.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now leszyrun-backend leszyrun-frontend
```

The repository must be at `/home/leszyrun/leszyrun`, the user `leszyrun`.

## Wi-Fi uplink

The host reaches Supabase and Tailscale over Wi-Fi (`wlan0`; `eth0` is the
R700's). NetworkManager picks a network by `autoconnect-priority` only when it
(re)connects, never checks that the network reaches the internet, and never
leaves a working one for a better one. On 2026-12-06 that cost the host 14 and
41 minutes offline: it joined `LESZYRUN` (priority 10) at boot and again when the
phone hotspot vanished, while the router behind `LESZYRUN` had no uplink (DNS to
its gateway and every HTTPS dial timed out) and the hotspot was back in range.

`wifi-uplink.sh` runs every minute and:

- does nothing while a race run is `active` in the local database, or when it
  cannot ask the database: a switch drops the uplink and the LAN panel for
  seconds, and results queue locally anyway;
- leaves a network that failed the internet check 3 minutes in a row for the
  best other known network in range (priority first, then signal), keeps the
  first one that reaches the internet, and goes back to the one it left if none
  does;
- moves to a known network of higher priority once it has been in range two
  minutes in a row with a signal of at least 40, at least 10 minutes after the
  last switch, and moves back if it does not reach the internet;
- skips a network that failed the check for 30 minutes.

The thresholds are the defaults in `leszyrun-wifi-uplink.default`.

It uses each profile's `autoconnect-priority`, so the preferred network is set
in NetworkManager, not in the script:

```bash
sudo nmcli connection modify LESZYRUN connection.autoconnect-priority 10
```

Install (not during a race: reloading Wi-Fi settings reconnects `wlan0`):

```bash
cd ~/leszyrun
sudo cp deploy/pi/NetworkManager/90-leszyrun-wifi-powersave.conf /etc/NetworkManager/conf.d/
sudo cp deploy/pi/leszyrun-wifi-uplink.service deploy/pi/leszyrun-wifi-uplink.timer /etc/systemd/system/
sudo cp -n deploy/pi/leszyrun-wifi-uplink.default /etc/default/leszyrun-wifi-uplink
sudo systemctl reload NetworkManager
sudo iw dev wlan0 set power_save off       # now; the conf file applies from the next connection
sudo systemctl daemon-reload
sudo systemctl enable --now leszyrun-wifi-uplink.timer
```

Check it: `sudo deploy/pi/wifi-uplink.sh --dry-run` prints what one run would do
and changes nothing; `journalctl -u leszyrun-wifi-uplink -n 30` shows what the
runs did; `iw dev wlan0 get power_save` should say `off`. To turn the switching
off, set `WIFI_UPLINK_ENABLED=0` in `/etc/default/leszyrun-wifi-uplink`.

## Clock

The Pi 5 has a real-time clock but no battery: at boot the RTC says 1970
(`rpi-rtc: setting system clock to 1970-01-01`), and systemd then sets the clock
to the last time `systemd-timesyncd` saved (`/var/lib/systemd/timesync/clock`,
written on every sync and at shutdown). After a night switched off the clock is
that many hours behind until NTP answers; on 2026-12-06 it booted at 11:22 for
about 21:17 and jumped 9 h 50 min at the first sync. `fake-hwclock` would restore
the same saved time, so it is not installed. NTP itself is fine: it synced within
a second of the host reaching a network with an uplink; every timeout that night
was on a network with no internet at all.

The fix is the official Raspberry Pi RTC battery (rechargeable ML-2020 on the
J5 `BAT` connector) and, in `/boot/firmware/config.txt`, the line that charges
it, then a reboot:

```
dtparam=rtc_bbat_vchg=3000000
```

Until then, before the gun check `timedatectl` says
`System clock synchronized: yes`.

## Update

```bash
~/leszyrun/scripts/update-pi.sh
```

On the timing host it pulls main (`git pull --ff-only`), runs `npm install` in
the repository root, rebuilds the panel and restarts both units. It does not
reinstall the unit files: after a change to one of them, run the install block
above (and the Wi-Fi uplink block for its units).
