# Checkpoints (punkty kontrolne): operator guide

A checkpoint is a place on the course where we record that a runner passed. A pass can be
recorded in two ways, and one checkpoint can use both at once:

- By hand: a volunteer types bib numbers on a phone, on the volunteer page
  (`/events/<slug>/volunteer`). Nothing needs to be installed.
- By RFID: a Raspberry Pi with an Impinj R700 reader reads the runners' chips and sends the
  passes to Supabase on its own (`checkpoint-agent`). Hardware guide:
  [../checkpoint-agent/README.md](../checkpoint-agent/README.md).

Both paths write the same `checkpoint_observations` table, so their passes show up in the
same places (live results, „Blisko Mety”, podium). The one exception is a checkpoint with
„Zapisuj każde przejście”: its volunteer entries go to `checkpoint_passes` and appear nowhere
in the results. A checkpoint keeps one pass per bib. When
the volunteer entered the bib first and the antenna reads it later, the antenna's pass
replaces the volunteer's, time included. In every other case the first pass stays and a
later one is dropped.

## Part 1: add a checkpoint (admin panel)

The organizer does this in the race timing admin panel before the race. It is the same for
manual and RFID checkpoints: the antenna does not create checkpoints, it joins one that
already exists.

1. Open the event in the admin panel → tab „Punkty kontrolne”.
2. Click „Dodaj punkt” and fill in:
   - „Nazwa” (required), e.g. `Km 5 – Górka`.
   - „Km marker”: the kilometre on the course (e.g. `5.0`). It sets the order of the
     checkpoints in the live position estimate. Leave it empty if you do not know it.
   - „Kategorie”: empty means the checkpoint applies to every category. Tick specific ones
     if the checkpoint is on only one of the courses.
   - „Prywatny”: the checkpoint is shown only in the admin panel and hidden on the public
     results page. A private checkpoint marked „Blisko mety” still feeds that tab.
   - „Ręczna meta”: the volunteer's finish entries. The admin panel compares them with the
     chip finish; they never change a result.
   - „Zapisuj każde przejście”: every volunteer entry is kept as its own row, to check relay
     laps. These entries do not feed results.
   - „Blisko mety”: turns on the public „Blisko Mety” tab. Only one checkpoint in an event
     can have it.
3. Click „Utwórz” („Zapisz” when editing).

Each checkpoint in the list has its volunteer link
(`https://leszy.run/events/<slug>/volunteer?checkpoint=…&pin=…`), with buttons to copy it,
show it as a QR code, or open it. „Kopiuj wszystkie linki” copies the links of every
checkpoint. Send the link to the person who will type the bibs on a phone. The link carries
the checkpoint PIN, so generate the PIN first (Part 2a); until then the tab shows „Najpierw
wygeneruj PIN punktów kontrolnych w zakładce Ustawienia”. If only an RFID antenna works the
checkpoint, you can ignore the link.

> Deleting a checkpoint also deletes every pass recorded at it. Delete only checkpoints
> created by mistake.

## Part 2: set up an RFID checkpoint (Raspberry Pi + reader)

Needed only for checkpoints with an antenna. The full description of the hardware, the
install on the Pi and the pre-start checklist is in
[../checkpoint-agent/README.md](../checkpoint-agent/README.md). This part is the step-by-step
path for race day.

### 2a. Generate the checkpoint PIN (admin panel, once per event)

1. Open the event → tab „Ustawienia”.
2. Card „PIN punktów kontrolnych” → „Regeneruj PIN”.
3. Note the PIN: you enter it on every Pi.

This PIN is not the check-in PIN. It allows a Pi to download the bib ↔ chip list and to
send passes, and it is part of every volunteer link. Do not share it with participants. If
it leaks, regenerate it. Supabase then refuses the old PIN, so every Pi already running must
be set up again with the new one, and volunteers need the new links.

### 2b. Start the agent on the Pi and set up the checkpoint

1. Power the Raspberry Pi with the R700 connected and start the agent (see the README; for
   permanent use run it under `systemd`, so it starts by itself after power-on).
2. Connect a phone or laptop to the Pi's network and open `http://<pi-address>:8080`.
3. In the setup form enter:
   - „PIN wydarzenia”: the PIN from step 2a,
   - „Wydarzenie” (the list loads by itself),
   - „Punkt kontrolny” (the one created in Part 1),
   - „Adres czytnika (IP lub nazwa .local)”: the R700's address on the Pi's network,
   - „Tryb uzbrojenia”: „Uzbrój przy starcie biegu” (the default: reads count only once a
     race of the event has started) or „Nagrywaj od razu”.
   - Optional, under „Ustawienia zaawansowane”: the reader's login and password, and
     „Adres MQTT (nadpisanie auto-wykrywania)”.
4. „Zapisz i pobierz listę”: the agent downloads the bib list and shows how many chips it
   loaded („Pobrano N tagów”).
5. „Start”: the agent configures the reader. With „Uzbrój przy starcie biegu” the dashboard
   shows „Uzbrojony — czeka na start biegu” until the race starts, then „Nasłuchuje —
   nagrywa przejścia”. Start is refused while the bib list is empty.

The „Komenda RPi” button next to each checkpoint in the „Punkty kontrolne” tab does the same
without the form. It gives a command to paste on the Pi over SSH, and the agent starts
already set up and waiting for the race start.

From then on every runner's pass shows on the agent's dashboard and goes to Supabase, and
from there to the results, the same way as a volunteer's entry.

### 2c. Dashboard: what to watch during the race

- „Odczyty” / „Potwierdzone” / „W zasięgu”: whether the antenna sees chips at all.
- „Kolejka”: passes waiting to be sent, out of all passes. It grows when LTE coverage is
  weak and falls once the connection is back. Nothing is lost: the upload catches up when
  the network returns.
- „Ostatni upload”: green under 30 s, yellow under 2 min, red when older or on an error. If
  it stays red, check the Pi's internet connection.
- „Nieznane tagi”: chips that are not on the list. If every chip is unknown, the wrong event
  was chosen: press „Zakończ i wyczyść” and set the checkpoint up again.
- Reader: the red banner „CZYTNIK NIEDOSTĘPNY” means the R700 does not respond (power or the
  PoE cable). The agent restores the reader's configuration when it comes back.

If the Pi restarts during the race, the agent resumes recording on its own and does not count
passes again. While the Pi's clock is not synchronised, start is blocked, because a wrong
timestamp breaks the order on the course. Wait for NTP to sync, or press „Wymuś start (zegar
niezsynchronizowany)” knowing the risk.

## Part 3: test without a reader (dry run)

You can go through the whole path without an R700, which is useful for practice before the
race:

1. In the setup form open „Ustawienia zaawansowane” and tick „Tryb testowy bez czytnika
   (symulacja)”. The reader address is then no longer required.
2. Choose „Nagrywaj od razu”: with „Uzbrój przy starcie biegu” the agent ignores reads until a
   race of the event starts. Use a test event. A pass recorded now takes the runner's place at
   this checkpoint, and their real pass on race day is then dropped.
3. Set up (PIN → event → checkpoint) and press „Start”. The dashboard shows the badge
   „TRYB TESTOWY — BEZ CZYTNIKA”.
4. Simulate a runner's pass (on a machine with Mosquitto running):
   ```bash
   cd checkpoint-agent
   node scripts/simulate-reads.js --epc <hex EPC of a participant of this event>
   ```
5. After about 3 s the dashboard shows the confirmed pass, and the pass appears in the
   results, the same as with a real antenna. This covers the whole path except the R700
   itself.
