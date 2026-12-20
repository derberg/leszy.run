# checkpoint-agent

## What it is

A standalone Node/Fastify agent that runs on a Raspberry Pi paired with an
Impinj R700 RFID reader at a trail checkpoint: an aid station, a mid-course
timing point, anything away from the main start/finish gate. It does the
following:

- configures the R700 and listens for tag reads over MQTT;
- confirms passes with a crossing detector (`src/confirmer.js`). The first
  read opens a pass. The pass closes 2 s after the last stronger read and at
  most 6 s after the first, and it is timed at its strongest read. This is the
  same rule as the finish in the backend's `crossingDetector.js`. Each EPC
  gets one confirmed pass per session;
- resolves confirmed EPCs to bib numbers against the roster. The roster is
  downloaded at setup and downloaded again on every start, so last-minute
  registrations are picked up;
- uploads the results to Supabase's `checkpoint_observations` table through the
  `checkpoint-write` edge function, authorised by the event's checkpoint PIN
  (the same PIN the roster download uses; the publishable key alone can no
  longer insert).

It does not depend on the local backend or local Postgres. It talks to
Supabase directly, so it keeps working on a trail with no route back to the
race HQ network. See `ARCHITECTURE.md` for the `checkpoint_observations`
schema.

The operator guide, step by step, is
[../docs/punkty-kontrolne.md](../docs/punkty-kontrolne.md). It covers how an
admin adds a checkpoint and generates the checkpoint PIN, and how an operator
configures a checkpoint on the trail. This README is the hardware and install
reference; that guide is the race-day walkthrough.

## Hardware and power

- Board: any 64-bit Raspberry Pi (tested on Pi 3B and Pi 5). 64-bit is
  required, because Node 24, the LTS the install step below uses, has no
  32-bit ARM (`armv7l`) build.
- Power is the most common cause of a Pi that does not boot. A supply that is
  too weak makes the Pi flash its green ACT LED once, then sit on solid red, and
  never boot. Use:
  - Pi 3: a real 5V/2.5A micro-USB supply (a 2A phone charger is under spec
    and fails).
  - Pi 5: 5V/5A (27W) USB-C. A generic USB-C PD charger boots it with a
    "not a 5A supply" warning that only limits downstream USB. That is harmless
    here, since the R700 is powered separately over PoE, not off the Pi.
  - A short, thick cable matters as much as the charger rating (voltage drop).
- RTC (Pi 5): with the optional RTC battery fitted, the clock is correct at
  boot even with no network. The agent's start check still asks `timedatectl`
  whether NTP has synchronized the clock, so without a network the operator has
  to use the "Wymuś start" override (see Troubleshooting).
- R700 link: the reader connects to the Pi over Ethernet and is powered by a
  PoE+ (802.3at) injector, not from the Pi.

## Flashing the SD card (macOS)

The steps below assume the Pi already boots Raspberry Pi OS. To get there from a
blank card:

1. Install Raspberry Pi Imager: `brew install --cask raspberry-pi-imager`
   (or download it from raspberrypi.com/software).
2. **Device:** your Pi model. **OS:** *Raspberry Pi OS (other)* →
   **Raspberry Pi OS Lite (64-bit)** (Lite has no desktop; we only need a shell).
   **Storage:** the SD card.
3. **Next → Edit Settings** (OS customisation) and set:
   - **Hostname**, for example `leszyrun-checkpoint1`, which makes the Pi
     reachable as `leszyrun-checkpoint1.local`.
   - **Username** and **password**: these are your SSH login.
   - **Wi-Fi**: see the note below on which network to set.
   - **Locale** and **timezone**, for correct log and observation timestamps.
   - **Services → Enable SSH → password authentication.**
4. **Save → Write**, and confirm the overwrite. Eject the card, insert it into
   the Pi, and boot.

You will not know the trail network in advance, so make the field network one
you control, with a fixed name and password. Then you never re-flash the card
for a race:

- With no extra hardware, set your phone's personal hotspot to a permanent SSID
  and password and set that one in Imager. At the race, turn the hotspot on, the
  Pi joins it, and you drive the agent from the same phone's browser. Bring a
  power bank, because the hotspot drains the phone.
- A dedicated 4G/LTE travel router with its own SIM and battery is more
  reliable. Set its Wi-Fi once and put it on the card. It suits an unmanned
  checkpoint or an all-day race better.
- For desk testing, set your home Wi-Fi (which you know) and do the whole dry
  run there. Add the field hotspot later, with no re-flash:
  `sudo nmcli device wifi connect "SSID" password "pw"` adds networks live, and
  you can preload several.

## Connecting over SSH

First boot takes about 1-2 minutes. The Pi must be on the same network as your
Mac: if the Pi is on your phone hotspot, join your Mac to that hotspot too.
Then:

```bash
ssh <user>@leszyrun-checkpoint1.local     # or the Pi's IP, e.g. ssh <user>@10.80.179.35
```

If `.local` does not resolve (some phone hotspots block the mDNS it relies on),
use the Pi's IP instead. The Pi prints it on its console (`My IP address is …`),
and your hotspot's client list shows it. Accept the host-key fingerprint on
first connect. In the field you will usually skip SSH and open the agent UI at
`http://<pi-ip>:8080` from your phone.

## Raspberry Pi setup

Run these on the Pi (over SSH, or at its console). Copy and paste each block.

1. Install Node.js, current LTS (24.x), for example through NodeSource or `nvm`.
   The agent requires `>=20.11`, but Node 20 reached end of maintenance in 2026,
   so install the current LTS. The agent is validated on Node 24:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
   sudo apt install -y nodejs
   node --version   # confirm v24.x (any >= 20.11 works)
   ```
2. Install Mosquitto on the Pi itself. This broker is separate from the
   dev-machine one in the monorepo root: the R700 must reach it over the trail
   LAN, not over localhost.
   ```bash
   sudo apt install -y mosquitto
   ```
   Configure it to listen on the Pi's LAN interface and to let the R700 connect
   anonymously. The trail LAN is an isolated hotspot with no other clients, so
   there is nothing to authenticate against:
   ```
   # /etc/mosquitto/conf.d/checkpoint.conf
   listener 1883 0.0.0.0
   allow_anonymous true
   ```
   ```bash
   sudo systemctl restart mosquitto
   sudo systemctl enable mosquitto
   ```
3. Clone the repo and install dependencies. A checkpoint Pi is usually on a
   phone hotspot or weak LTE, and a full clone of this monorepo (all its history)
   often dies mid-transfer over HTTP/2 with `RPC failed ... CANCEL` or
   `early EOF`. Force HTTP/1.1 and make a shallow clone, which fetches only the
   latest snapshot and is a fraction of the transfer:
   ```bash
   git config --global http.version HTTP/1.1
   git config --global http.postBuffer 524288000
   git clone --depth 1 <repo-url> leszyrun
   cd leszyrun/checkpoint-agent
   npm install
   ```
   If even the shallow clone cannot finish on a poor signal, fetch only this
   package with a sparse checkout:
   ```bash
   git clone --depth 1 --filter=blob:none --sparse <repo-url> leszyrun
   cd leszyrun
   git sparse-checkout set checkpoint-agent
   cd checkpoint-agent
   npm install   # still works: the package declares all its own deps
   ```
4. Set environment variables, for example in `/etc/leszyrun-checkpoint.env`, or
   in the systemd unit below:

   | Var | Required | Default | Notes |
   |---|---|---|---|
   | `SUPABASE_URL` | yes | - | the agent refuses to start without it |
   | `SUPABASE_ANON_KEY` | yes | - | the agent refuses to start without it |
   | `AGENT_PORT` | no | `8080` | wizard/dashboard UI and API |
   | `MQTT_URL` | no | `mqtt://localhost:1883` | the Pi's own Mosquitto; leave it as localhost |
   | `MQTT_TOPIC` | no | `leszyrun/checkpoint` | the agent also subscribes to `<topic>/#` |
   | `DATA_DIR` | no | `./data` | session, roster and PIN files, the per-checkpoint queue files, and `reads-<checkpointId>.jsonl` with every armed read |
   | `PASS_QUIET_MS` | no | `2000` | a pass closes this long after its last stronger read |
   | `PASS_MAX_MS` | no | `6000` | a pass closes this long after its first read at the latest |
   | `UPLOAD_INTERVAL_MS` | no | `5000` | how often the queue drains to Supabase |
   | `READER_POLL_MS` | no | `15000` | how often the agent checks the R700's `/status` while a session is running. If the reader was unreachable or is not running inventory, the agent configures and restarts it (recovery after a reader power cycle) |
   | `READER_TIMEOUT_MS` | no | `15000` | timeout of one R700 REST call; leaves room for mDNS resolution on a cold start |
   | `ARM_POLL_MS` | no | `3000` | how often the armer asks Supabase whether a race run of the event is `active` or `finished`. Reads taken while disarmed are dropped |
   | `HEARTBEAT_MS` | no | `15000` | how often the agent reports its status to `checkpoint_agents` |

5. Build the UI, which the agent serves itself at `AGENT_PORT`:
   ```bash
   cd ui && npm install && npm run build && cd ..
   ```
   If `ui/dist` does not exist, the agent still starts and serves only the JSON
   API. That is enough for headless testing, but the operator wizard needs the
   built UI.
6. Run it:
   ```bash
   npm start
   ```
   On boot the agent prints every reachable LAN IP with its interface name, and
   the port, for example:
   ```
   [agent] listening on:
     http://192.168.1.103:8080   (wlan0)
     http://169.254.1.100:8080   (eth1)
   open the one on the same network as your phone/laptop
   ```
   Open the address on the same network as your phone or laptop to run the
   setup wizard. The `169.254.x.x` address above is the link to the reader (see
   "Networking: the reader is on a second NIC" below), and your phone cannot
   reach it.

### Networking: the reader is on a *second* NIC (link-local)

A checkpoint Pi almost always has two network interfaces, and mixing them up is
the most common setup problem:

- `wlan0` (or the built-in `eth0`) is the Pi's route to the internet and
  Supabase (Wi-Fi hotspot, LTE, or the venue LAN). The wizard UI is served
  there, and uploads go out there.
- A USB-Ethernet adapter (shows up as `eth1` or `enxXXXX`) is a direct PoE
  cable to the R700. This cable has no router and no DHCP, so the R700 takes a
  link-local `169.254.x.x` address, a different one on every reboot, and the
  Pi's USB NIC comes up with no IP at all. Address the reader by its mDNS name
  `impinj-XX-XX-XX.local`, never by IP. The examples below use `169.254.1.1` as
  a stand-in for whatever address the reader has. Until you give that NIC a `169.254.x.x` address, the Pi cannot reach
  the reader, and the dashboard shows `CZYTNIK NIEDOSTĘPNY` with a timeout
  error.

Find the reader NIC and its link state:
```bash
ip link                    # the USB NIC is the one with LOWER_UP + a non-Pi MAC
ip -4 addr                 # confirm it has NO inet address yet
```
Give it a static link-local address and make it persist through
NetworkManager. Use a static address, not an automatic one, so the MQTT host
below stays the same across reboots:
```bash
sudo nmcli con add type ethernet ifname eth1 con-name checkpoint-reader \
  ipv4.method manual ipv4.addresses 169.254.1.100/16 ipv6.method disabled
sudo nmcli con up checkpoint-reader
ping -c2 impinj-XX-XX-XX.local   # reader now reachable
```
(Replace `eth1` with the actual USB-NIC name from `ip link`. Any free
`169.254.x.x/16` address works.)

With this setup you must set the MQTT host override in the wizard. The agent
tells the reader to publish to the first LAN IPv4 address it finds, which in
practice is the internet NIC (`wlan0`), and the reader cannot route to it from
the `169.254.x` segment. Set the MQTT host to the Pi's reader-NIC address
(`169.254.1.100` above). The reader address stays its mDNS name. The reader then
reaches the Pi's broker over the PoE cable, while `wlan0` still carries the
Supabase traffic.

### Headless / auto-config start (no wizard)

For a checkpoint that is redeployed to the same event and checkpoint every
time, or one you want to set up once and never touch again, the agent can skip
the setup wizard and boot straight into a running session, driven by
`AUTOCONFIG_*` env vars. When they are set, the agent runs the equivalent of
`POST /api/setup` followed by `POST /api/start` at boot, instead of resuming the
session saved on disk.

| Var | Required | Notes |
|---|---|---|
| `AUTOCONFIG_EVENT_ID` | yes | same value the wizard's event dropdown would submit |
| `AUTOCONFIG_CHECKPOINT_ID` | yes | same value the wizard's checkpoint dropdown would submit |
| `AUTOCONFIG_PIN` | yes | the checkpoint PIN (see "Race-day flow" below) |
| `AUTOCONFIG_READER_IP` | yes, unless `AUTOCONFIG_NO_READER=true` | the R700's LAN/mDNS address |
| `AUTOCONFIG_MQTT_HOST` | no | overrides the auto-detected LAN IP, the same override the wizard's advanced section has; required on the two-NIC reader setup described above |
| `AUTOCONFIG_READER_USER` / `AUTOCONFIG_READER_PASSWORD` | no | default to `root` / blank, as in the wizard |
| `AUTOCONFIG_ARM_MODE` | no | `race_start` (default) or `immediate`; any other value means `race_start` |
| `AUTOCONFIG_NO_READER` | no | `true`/`1` turns on test mode without a reader (see "Dry run without a reader" below) and drops the `AUTOCONFIG_READER_IP` requirement |
| `AUTOCONFIG_EVENT_NAME` / `AUTOCONFIG_CHECKPOINT_NAME` | no | display labels only |

Autoconfig runs only when `AUTOCONFIG_EVENT_ID`, `AUTOCONFIG_CHECKPOINT_ID` and
`AUTOCONFIG_PIN` are all set, and `AUTOCONFIG_READER_IP` too unless
`AUTOCONFIG_NO_READER` is on. Otherwise the agent boots as usual: it resumes a
saved running session, or shows the empty wizard.

When autoconfig is set, the env vars win over the session saved on disk. On
every boot the agent runs setup and start again from the env: it downloads the
roster, overwrites the saved session, and starts disarmed, so in `race_start`
mode the armer arms it again within one `ARM_POLL_MS` once it sees the race
run. A change to any `AUTOCONFIG_*` value therefore takes effect on the next
restart. If a session is already running in the process, autoconfig leaves it
alone.

Any failure (bad PIN, bad ids, empty roster) is logged to stdout as
`[autoconfig] failed: <reason> — configure via the UI at :8080`, and the server
keeps running, so you can always fall back to the wizard at
`http://<pi-ip>:8080`. An unreachable reader does not fail autoconfig: the
session starts and the reader health poll retries. When the start is refused
only because the clock is not synchronized (a Pi without an RTC battery boots
before NTP), the agent checks the clock every 15 s and runs autoconfig again
as soon as NTP has synced.

One-liner example:

```bash
AUTOCONFIG_EVENT_ID=<event-uuid> \
AUTOCONFIG_CHECKPOINT_ID=<checkpoint-uuid> \
AUTOCONFIG_PIN=123456 \
AUTOCONFIG_READER_IP=impinj-XX-XX-XX.local \
AUTOCONFIG_MQTT_HOST=169.254.1.100 \
SUPABASE_URL=https://<project>.supabase.co \
SUPABASE_ANON_KEY=<anon-key> \
node src/index.js
```

This works with the systemd `EnvironmentFile` below. Put the `AUTOCONFIG_*`
lines next to `SUPABASE_URL`/`SUPABASE_ANON_KEY` in
`/etc/leszyrun-checkpoint.env` (or add them as `Environment=` lines in the
unit), and a fresh boot comes up recording with no taps on the phone.

### systemd unit (start on boot, restart on crash, permanent env)

The unit is also where the Supabase credentials are set for good, so you no
longer `export` them before every run. The two required secrets live in a
root-only env file that the service loads; the rest are plain `Environment=`
lines.

Replace `leszyrun` (both the `User=` and the `/home/leszyrun/...` paths) with
your actual Pi username if it is different.

```bash
# 1. Store the credentials once, root-readable only
sudo tee /etc/leszyrun-checkpoint.env >/dev/null <<'EOF'
SUPABASE_URL=https://<project>.supabase.co
SUPABASE_ANON_KEY=<anon-key>
EOF
sudo chmod 600 /etc/leszyrun-checkpoint.env
```

```ini
# /etc/systemd/system/leszyrun-checkpoint.service
[Unit]
Description=LeszyRun checkpoint agent
After=network-online.target mosquitto.service
Wants=network-online.target

[Service]
Type=simple
User=leszyrun
WorkingDirectory=/home/leszyrun/leszyrun/checkpoint-agent
ExecStart=/usr/bin/node src/index.js
Restart=always
RestartSec=3
EnvironmentFile=/etc/leszyrun-checkpoint.env
Environment=AGENT_PORT=8080
Environment=MQTT_URL=mqtt://localhost:1883
Environment=MQTT_TOPIC=leszyrun/checkpoint
Environment=DATA_DIR=/home/leszyrun/leszyrun/checkpoint-agent/data
Environment=PASS_QUIET_MS=2000
Environment=PASS_MAX_MS=6000
Environment=UPLOAD_INTERVAL_MS=5000
Environment=READER_POLL_MS=15000

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now leszyrun-checkpoint   # start now + on every boot
systemctl status leszyrun-checkpoint --no-pager   # confirm it's running
journalctl -u leszyrun-checkpoint -f              # follow its logs
```

Once the service is installed you never run `export` or `npm start` by hand
again. To change credentials, edit `/etc/leszyrun-checkpoint.env`, then run
`sudo systemctl restart leszyrun-checkpoint`. Stop a manual `npm start` first if
one is running, because it holds port 8080.

`Restart=always` covers reader hiccups and unhandled crashes. After a full Pi
reboot or a process restart mid-race, the agent either resumes the saved session
(`app.resume()`) or, when `AUTOCONFIG_*` is set, runs setup and start again from
the env (see "Headless / auto-config start" above).

## Race-day flow

1. Admin side: on the event's settings tab ("Ustawienia") in the admin
   frontend, the organizer generates or views the checkpoint PIN. The card uses
   `GET/POST /api/events/:eventId/secrets/checkpoint-pin`, which reads and
   writes `event_secrets.checkpoint_pin` in Supabase. This PIN is separate on
   purpose from the participant-facing check-in PIN: it unlocks the bib↔EPC
   roster, so only the checkpoint operator should get it.
2. Operator side, setup wizard: the operator opens `http://<pi-lan-ip>:8080`
   on a phone or laptop and fills in:
   - PIN: the checkpoint PIN from step 1
   - Event: picked from a dropdown of upcoming events (`GET /api/events`)
   - Checkpoint: picked from that event's checkpoints
     (`GET /api/events/:eventId/checkpoints`)
   - Reader IP: the R700's LAN/mDNS address (e.g. `impinj-XX-XX-XX.local`)
   - "Ustawienia zaawansowane" (optional): reader username and password
     (defaults `root` and blank), an MQTT host override, and the test mode
     without a reader. By default the agent detects its own LAN IP and tells
     the R700 to publish there. Override it only if detection picks the wrong
     interface.

     Submitting calls `POST /api/setup`, which checks the PIN with the
     `checkpoint-roster` Supabase edge function and downloads the roster. The
     roster holds only the bib number and the RFID EPC: no participant names
     or other personal data reach the Pi.
3. Start: the dashboard's Start button (`POST /api/start`) downloads the roster
   again, configures the R700 (MQTT target and inventory preset), starts it
   reading, and starts the confirm→resolve→queue→upload pipeline. Start is
   refused with a 423 if the Pi's clock is not NTP-synchronized (see
   Troubleshooting) unless the operator overrides it, and with a 409 if the
   roster is empty (see below). A reader that does not answer does not block
   the start: the dashboard shows the reader banner and the health poll
   configures the reader once it responds.
4. The live dashboard polls `GET /api/state` every 2 s and shows total reads,
   confirmed passes, tags currently in range, queue depth (pending/total), time
   since the last successful upload (green under 30 s, yellow under 2 min, red
   beyond that or on error), and any unknown tags seen. Unknown tags are EPCs
   not on the roster: they are tracked and never uploaded.
5. Stop (`POST /api/stop`) pauses the reader and the pipeline without
   discarding anything, so it is safe between waves.
6. Reset ("Zakończ i wyczyść") clears the whole session (roster, stored PIN,
   in-memory state) so the same Pi can be redeployed to a different
   checkpoint or event. The queue files stay on disk. Reset needs a second
   click within 5 s, so a stray tap mid-race does not clear it.

### Arming and disarming

With `armMode: race_start` the agent arms when any `race_run` for the event is
`active` or `finished`. `session.armed` is persisted, so a reboot mid-race does
not start dropping real reads.

That persistence used to make arming permanent. If the run was cancelled, or
deleted (which is what resetting test data does), the agent kept recording into
a race that no longer existed. `checkpoint_observations` is
`UNIQUE(checkpoint_id, bib_number)` for the whole event, and
`trg_checkpoint_obs_priority` drops any later insert for that pair (only an
`rfid` insert over a `manual` row replaces it), so those reads permanently took
each runner's slot. Their real pass in the next run could
never be stored, and the results page correctly refused to show the stale one
(it predated that run's start). Observed 2026-08-07: 5 of 20 runners ended up
with an unusable checkpoint observation that could not be fixed.

The armer now polls in both directions (every `ARM_POLL_MS`, 3 s by default)
and disarms on a confirmed absence, logging `[armer] … DISARMED`. It tells
"definitely no run" apart from "could not tell": a network blip or RLS error
returns `{ ok: false }` and the current state is kept, because disarming by
mistake mid-race would be worse than the bug it fixes.

### Roster problems that show no error

Every read is resolved EPC → bib against the roster. `checkpoint_observations.bib_number`
is NOT NULL, so a read that does not resolve is discarded: it lands in the
"unknown tags" list and is never uploaded. A wrong roster therefore produces
zero observations while every health indicator stays green: running, armed,
reader running, MQTT connected, uploader clean, no errors anywhere.

This is how the 2026-08-07 race lost its whole 5 km checkpoint dataset. The
roster had been downloaded before any RFID tag was assigned, so all 20 tagged
runners resolved to `null` and were dropped. Two guards now exist:

- Empty roster: `POST /api/start` returns 409 and refuses to run.
  `app.resume()` refuses too (it calls `startPipeline()` directly, bypassing
  the start handler): it logs `[roster] REFUSING TO START` and clears the
  persisted running flag, so the next boot lands on `configured` instead of
  looping. The dashboard shows a red banner. `rosterCount` in `GET /api/state`
  reports the size of the roster on disk and is restored on boot. `knownCount`
  comes from the resolver and reads 0 until the first start, so it cannot warn
  before the race.
- Stale roster: the roster is downloaded again on every start. The snapshot
  from `doSetup` goes stale as soon as anyone registers or gets a tag, and
  last-minute registrations are normal. The refresh needs the checkpoint PIN,
  so the PIN is stored under its own store key (`pin`). It is kept out of the
  session on purpose, because `GET /api/state` returns the session and the
  agent listens on 0.0.0.0 with no auth. Reset clears it. `readerPassword` is
  stripped from `/api/state` for the same reason (`readerPasswordSet: true`
  still reports that one is set).

  A failed refresh does not stop the start, because a venue on a flaky uplink
  must still be able to start. The agent falls back to the cached snapshot,
  sets `rosterStale: true`, and shows a yellow banner. It never clears a
  working roster. A session saved before this build has no stored PIN: it
  still starts, flagged stale, and running setup once enables the refresh on
  start from then on.

## Simulator usage

`scripts/simulate-reads.js` publishes canned Impinj `tagInventory` MQTT
payloads to a broker, so you can exercise the confirm/resolve/queue/upload
pipeline without a real R700 in the room. Use it on a dev machine against the
monorepo's own Mosquitto, or on the Pi to check the wiring before you trust the
real reader.

```bash
node scripts/simulate-reads.js --epc AABBCC01 [--topic leszyrun/checkpoint] [--url mqtt://localhost:1883]
```

It publishes a rising-then-falling RSSI curve (7 reads, 200 ms apart) and then
stops. With the default settings, an agent running with a configured session
confirms the pass 2 seconds after the strongest read, at that read's
timestamp. The EPC resolves to a bib number and is uploaded only if it is in
the downloaded roster. An EPC simulated against an event where it is not
registered shows up under "unknown tags" instead.

### Dry run without a reader

To exercise the full pipeline (setup → MQTT reads from the simulator →
confirm → resolve → queue → upload) with no Impinj R700 attached, for
dev-machine testing or bench-testing the Pi before the hardware arrives,
enable the "Tryb testowy bez czytnika (symulacja)" checkbox in the wizard's
advanced section. The API equivalent is `POST /api/setup` with
`noReader: true`, which also drops the `readerIp` requirement. Then press
Start and run:

```bash
node scripts/simulate-reads.js --epc <EPC>
```

This exercises everything except the R700 itself. `POST /api/start` skips
`createReader`/`configure`/`start` and the reader health poll, but MQTT, the
confirmer, resolver, queue and uploader all run as they would with real
hardware. `GET /api/reader/status` returns `{ data: { simulated: true } }`, and
the dashboard shows a neutral "TRYB TESTOWY — BEZ CZYTNIKA" badge instead of
polling the reader.

## Hardware dry-run checklist

Run this against real hardware before you trust a checkpoint on race day.
Steps 1 and 2 also work with the simulator in place of the R700; the rest need
the real reader.

- [ ] Cold boot → wizard → real tag pass. Power on the Pi from cold, confirm
      the agent starts on its own (systemd unit above), open the wizard,
      complete setup, press Start, walk a test tag past the antenna, and
      confirm it shows up as a confirmed pass on the dashboard.
- [ ] Pull LTE mid-test → queue grows → reconnect → queue drains. With the
      session running, cut the Pi's internet (pull the LTE dongle or disable
      the modem), walk another tag past, and confirm the queue's "pending"
      count goes up and stays above zero. Restore the connection and confirm
      the queue drains back to 0 within `UPLOAD_INTERVAL_MS` and "last upload"
      turns green.
- [ ] Pull reader power → red banner → power back → automatic recovery.
      Disconnect the R700's PoE/power. Confirm the dashboard's reader status
      row turns into a red "CZYTNIK NIEDOSTĘPNY" banner within one UI poll
      cycle (10 s, the browser's own `GET /api/reader/status` poll). Restore
      power and confirm the banner clears within one UI poll cycle. Also
      confirm tag reads reach the dashboard again (walk a test tag past) within
      one `READER_POLL_MS` cycle (15 s by default). The agent's background
      health poll notices the reader coming back and configures and restarts
      it. A power cycle wipes the R700's MQTT and inventory-preset config, so a
      reachable reader is not necessarily a reader that reads tags.
- [ ] Reboot the Pi mid-session → automatic resume, no duplicate observations.
      With a session running, run `sudo reboot` on the Pi. Confirm the agent
      resumes the same session on boot (no wizard), the R700 is configured and
      restarted automatically, and a tag confirmed before the reboot is not
      uploaded again as a duplicate (the confirmer is seeded from the
      per-checkpoint queue file on restart).
- [ ] Full pipeline smoke test against a real event. The `checkpoint-roster`
      edge function and the `event_secrets.checkpoint_pin` column reach
      Supabase through the CI release on merge to `main` (see
      `docs/supabase-release-runbook.md`). Agree with the user on a
      throwaway test event with a checkpoint and a checkpoint PIN, complete the
      wizard against it, then run
      `node scripts/simulate-reads.js --epc <rfid_epc of a real participant
      in that event>` (or walk a real tag past). Verify that the dashboard's
      confirmed count goes up, the queue drains, and the row appears in
      Supabase `checkpoint_observations` and on the HQ checkpoint views.
      This writes one real row, so use a throwaway event. Deleting that event
      in the admin panel also deletes its checkpoint observations in Supabase;
      ask the user before any direct DB delete, per this repo's database write
      safety rule.

## Troubleshooting

- Every tag shows up as "unknown": the wizard was pointed at the wrong event,
  so the downloaded roster does not contain the EPCs actually on course. Reset
  and run setup again against the correct event.
- The clock banner does not go away: the Pi's system clock is not
  NTP-synchronized yet (checked with `timedatectl show -p NTPSynchronized` on
  Linux). A Pi without a working network or RTC can boot into 1970, which
  would corrupt every timestamp downstream. Give it a minute to sync after
  boot, or use the "Wymuś start" override if you are certain the clock is
  right (for example, it has a battery-backed RTC you have already checked).
- The reader banner does not clear: the agent cannot reach the R700's REST API.
  Check PoE power to the reader, check that the reader and the Pi are on the
  same LAN/subnet, and check that the reader IP entered in setup is still
  correct (mDNS `.local` addresses can be unreliable; a static IP is more
  reliable for a fixed checkpoint). If the reader is on a direct PoE cable to
  a USB NIC, the Pi's NIC needs a `169.254.x.x` address first: see
  "Networking: the reader is on a second NIC" above.
- The reader status is green but reads stay at 0: the agent reaches the
  reader's REST API, but the reader does not reach the Pi's MQTT broker. The
  cause is almost always the MQTT host: the wizard detected the internet NIC
  (`wlan0`) instead of the reader-NIC address, so the R700 tries to publish to
  an IP it has no route to. Reset, run setup again, and set the MQTT host
  override to the Pi's reader-NIC address (e.g. `169.254.1.100`). Confirm the
  connection on the Pi with `sudo tail -f /var/log/mosquitto/mosquitto.log`:
  a `LeszyRunCheckpoint … connected` line appears as soon as it works.
- A client on the Pi that tries `localhost` only as IPv6 `::1` is refused,
  because the agent binds `0.0.0.0` (IPv4 only). Use `127.0.0.1` or the Pi's
  LAN IP instead: `curl http://127.0.0.1:8080/api/state`.
