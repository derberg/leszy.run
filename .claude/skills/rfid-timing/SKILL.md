---
name: rfid-timing
description: "Use before changing or explaining RFID timing: the crossing detector (`backend/src/mqtt/crossingDetector.js`, `batonRelay.js`), start/finish pass rules, per-event detector config (`rssi_threshold`, `confirm_rssi_cdbm`, `min_finish_seconds`, `gun_backfill_*`, `lap_*`), team/relay categories, batons and team laps, chip-vs-volunteer and chip-tie flags, participant statuses (DNS/DNF/DSQ, withdrawn, removed_at), race run lifecycle, and the SQL audit queries for a past race's `gate_events`. Also: DNS/DNF, relay laps, baton, 'why was this runner not timed', gate_events. Team/relay/baton rules are in team-categories.md, SQL in audit-queries.md."
---

# RFID timing

How the timing host turns RFID reads into starts, finishes and team laps.

Read the file for the area you touch (same directory):
- team-categories.md — team categories, relay in any order, batons, team laps, lap corrections, manual pass log
- audit-queries.md — SQL to investigate a race's reads (Mac Docker DB or a Pi)

## RFID Crossing Detector

Lives in `src/mqtt/crossingDetector.js`. In-memory state only.

**START = exit-triggered** — confirmed when a tag's signal disappears for
`gone_window_seconds` (default 3 s). The confirmed timestamp is the **peak** reading —
when the runner was physically closest to the antenna. Required for mass starts:
runners standing in the corral generate continuous readings, goneTimer keeps
resetting → no confirmation until they actually run through.

**FINISH = the peak of the pass.** A started participant's first read past
`min_finish_seconds` opens a finish pass. Every stronger read becomes the new peak. The
pass closes once 2 s go by with no stronger read (`FINISH_QUIET_MS`), and never later
than 6 s after its first read (`FINISH_MAX_PASS_MS`), so a finisher who stops under the
antenna cannot keep moving their own time. The finish gets the peak's timestamp. The
checkpoint agent (`checkpoint-agent/src/confirmer.js`) uses the same rule
(`PASS_QUIET_MS`, `PASS_MAX_MS`).

The pass used to be a fixed 3 s window from the first read. At the 2026-10-15 rehearsal
the gate heard bib 4 4.5 s before its peak. The window closed while the runner was still
walking in, and the finish came out 1.58 s early at −64.5 dBm instead of the −33 dBm
read at the line. Two more runners peaked within 0.12 s of that window closing.
After confirmation (`finishedParticipants`) later reads never re-time the finish, but
are still written to `gate_events` for 10 s (`FINISH_AUDIT_WINDOW_MS`).

Finish used to be first-read: the first read above `rssi_threshold` was the finish.
That let the floor decide the finish time. At the 2026-08-07 night race the floor was
`-6500` and all 36 finish peaks sat between `-6000` and `-6500`, the histogram rising
right up to the floor: the floor was cutting the passes off. Three runners got no
finish, and five got one from a read minutes later, when they walked back past the
gate. A lower first-read floor only moves the finish earlier, to wherever the tag is
first heard. There is no force-confirm timer (`fallback_seconds` is unused).

State maps:
- `inRange`: open passes. Start key `"${epc}:${raceRunId}"`, finish key `"${epc}:${raceRunId}:finish"`, value `{ epc, raceRunId, firstAt, peakRssi, peakTime, antennaPort, topic, goneTimer }`
- `recentWindow`: dedup within 200 ms per EPC
- `startedParticipants`: `Set<participantId>` per race (in-memory, avoids DB lookup per crossing)

Flow per reading (above `rssi_threshold`; weaker reads are ignored entirely):
1. Participant already started (or finish topic in separate mode) and past `min_finish_seconds` → open the finish pass on the first read; a stronger read moves the peak and re-arms a 2 s timer, capped at 6 s after the first read; the pass closes when the timer fires
2. Not started, tag not in `inRange` → create entry, arm `goneTimer` (goneWindowMs)
3. Not started, tag in `inRange` → update peak if improved; reset `goneTimer`
4. `goneTimer` fires (silence for goneWindowSeconds) → `confirmCrossing(peakTime)` → `gate = start`, add to `startedParticipants`
5. When `confirm_rssi_cdbm` is set, a pass, start or finish, whose peak is below it is dropped: a dropped start falls through to gun-time backfill, a dropped finish leaves the runner on course

See the mermaid flowchart at the top of `crossingDetector.js` for a full diagram.

Configurable per event (stored in `events` table):
- `rssi_threshold`: default `-9000` cdbm (was `-6500` until 2026-10-15, `-5000` before 2026-08-17), below anything the R700 reports, so every read is followed. The **tracking floor**: reads weaker than it are ignored and not persisted to `gate_events`. Raw `rfid:raw` broadcast is unaffected. Peak-of-pass timing on both gates is what makes a missing floor safe: a weak read can no longer set a time. Events created before the change keep their stored value, so check it before a race: Wilczy Półmaraton 2026 still had `-5000`, which would have timed almost nobody.
- `confirm_rssi_cdbm`: **NULL by default = disabled.** The **crossing bar**: when set, the PEAK of a start or finish pass must reach it, or the pass is dropped. It is the per-event answer to a tag heard from far away (a runner on a stretch of course near the gate, a bib in a bag by the tent) becoming a crossing. `stopRace`'s pending flush applies the same bar. It stays off by default because a runner 5 m before the antennas reads −70…−77 dBm (measured 2026-10-15), so a bar near the old floor drops real passes.

  **Set it only after measuring a separation at your gate.** Measured at the 2026-08-07 race: runners who physically passed *right next to the antenna* peaked at **−62…−64,5 dBm**, while others on the same pass peaked at −32 dBm. That **~32 dB spread between identical passes** is almost certainly tag orientation/placement (900 MHz is heavily absorbed by the body; a bib worn flat and forward vs. curled or against skin easily accounts for 20–30 dB), possibly antenna coverage nulls. **No threshold fixes that**; it can only choose whom to lose. Widen the gap with geometry instead: narrow the lane, bring runners within ~1.5 m of the antenna.

  Diagnose weak runners per antenna:
  ```sql
  SELECT p.bib_number, p.last_name, ge.antenna_port,
         count(*) AS pings, min(ge.rssi_cdbm) AS worst, max(ge.rssi_cdbm) AS best
  FROM gate_events ge JOIN participants p ON p.rfid_epc = ge.epc
  WHERE ge.race_run_id = '<RACE_RUN_ID>'
  GROUP BY 1,2,3 ORDER BY best ASC;
  ```
  Weak runners clustered on one port → antenna problem. Spread across all ports → tag/bib problem. `gate_crossings.peak_rssi_cdbm` records each confirmed crossing's peak, so low-confidence crossings can be reviewed **after** a race.
- `gone_window_seconds`: default `3` s. The silence that closes a START pass. The finish does not use it
- `min_finish_seconds`: default `300` s (was `30`). Reads within this window after the gun never open a finish pass. With no floor a runner leaving the shared start/finish gate stays audible for well over 30 s; lower it only for short test loops. In a relay in any order it is also the shortest gap between two laps of one team
- `lap_arrival_silence_seconds`: default `15` s (a fixed 60 s before). Relay in any order only: a read closes a team lap only when that tag was unheard this long, so a teammate standing in the changeover zone (read continuously) never closes one. Keep it below the time the fastest runner spends out of antenna range on one lap
- `lap_rssi_cdbm`: **NULL by default = off.** Relay in any order only („Próg okrążenia”): a read weaker than it is stored in `gate_events` and broadcast, and ignored by the lap logic (baton silence, baton passes, runner bursts). A runner leaving with the baton is heard for a few metres at −75…−81 dBm, which broke the baton's arrival silence on 2026-11-27 (7 of 37 laps lost); −7200 counted all of them. Unlike raising `rssi_threshold`, nothing is lost from `gate_events`. The cost: a baton lying a few metres away, heard only below the threshold, counts as away, and an occasional stronger read opens a lap („bez biegacza”) about every `min_finish_seconds`; keep idle batons more than about 6 m from the antenna (docs/relay-timing.md). **Measure it at the venue during the warm-up** (weakest baton peak at a handover vs strongest baton read away from the line) and set it between: −7200 from the 2026-11-27 loop lost 7 handovers peaking at −7250…−7600 at the Szubin stadium on 2026-12-06, where no baton was ever heard away from a handover and −7800 counted them with nothing false
- `gun_backfill_seconds`: default `60` s — after this long from the gun, checked-in runners not read at the start line get gun time as their start (`startTimeSource='gun'`, `startTimeTrigger='auto_backfill'`) so their next crossing counts as a finish. A runner with no check-in never gets gun time, from this timer or from the finish-crossing fallback, so stopping the race leaves them DNS rather than DNF. Check-ins are read when the gun time is assigned, not at race start, because a last-minute check-in reaches the local DB through `checkinSync` up to 30 s later
- `gun_backfill_enabled`: default `true` — set `false` to disable automatic gun-time backfill entirely: neither the timer nor the finish-crossing fallback assigns gun time, so start-less runners stay start-less until manual backfill (`POST /races/:id/assign-gun-start`, UI "Nadaj czas strzałki"). Runners read normally at start keep both netto (`duration_ms`) and brutto (`gun_duration_ms`)
- `fallback_seconds`: **unused** (column kept for compat): the old finish force-confirm timer
- `decline_threshold_cdbm`: **unused** (column kept for compat) — no reference anywhere in `crossingDetector.js`; it is PATCHable but does nothing. Use `confirm_rssi_cdbm` for strength gating.
- `rfid_mode`: `'single'` (default) or `'separate'`
- `rfid_topic_main`: default `'leszyrun'`
- `rfid_topic_finish`: default `'leszyrun/finish'` (only used when `rfid_mode = 'separate'`)

**Chip vs volunteer finish: the chip decides, the admin view flags.** A checkpoint marked
`is_finish` ("Ręczna meta" in the checkpoint dialog) holds the volunteer's finish entries.
The live view (`Przegląd trasy`, `frontend/src/pages/Results.jsx`) highlights the finish
cell in amber when the chip finish and the volunteer entry differ by more than 60 s
(`FINISH_MISMATCH_MS` in `frontend/src/lib/volunteerFinish.js`), or when the volunteer saw a
runner the chip never finished. Clicking it opens the editor pre-filled with the volunteer's
time. Nothing changes a result automatically: the user chose to keep the chip on top and
review by hand. On 2026-08-07 five chip finishes came 1.4 to 15.5 min after the volunteer's
entry, read when the runners walked back past the gate; a volunteer normally types the bib
1 to 26 s after the chip.

**Chip tie: the admin view flags, a person orders.** Two finishers of one race run whose
chip finishes are less than 500 ms apart (`CHIP_TIE_MS` in `frontend/src/lib/chipTie.js`)
get a cyan finish cell in `Przegląd trasy` and a "Remisy chipowe" count in the header. The
chip cannot order them: each finish is its own tag's peak read, and a tag is read every 50
to 250 ms. At Wilczy Półmaraton 2026-10-17 bibs 203 and 201 finished 28 ms apart in that
order, while the photo and the volunteer had 201 first. The popover's "#N pierwsza" / "#N pierwszy" button
sets that runner's finish 1 ms before the group's earliest one, or re-saves it when that runner is
first already. Either save sets `manual_override`, and a group holding a manual finish is
no longer flagged.
"Zdjęcia" in the same popover opens the camera frames from 3 s before to 1 s after the
group's first chip finish (`TieFramesDialog`, the review panel's frames endpoint), on the
frame nearest it, with each frame's wall time against each runner's chip time. It appears
only where a `vision_sessions` row was recording at that moment, so only on the host that
ran the camera. The camera takes a frame every 200 ms, so a frame shows the order, not the
millisecond.

## Participant status values

`registered` → `checked_in` → `started` → `finished`
                                         → `dnf`    (manual)
`registered` / `checked_in`             → `dns`    (manual)
any                                      → `dsq`   (manual, requires `status_note`)

A `dns`, `dnf` or `dsq` result never gets a stored `position` or a place in the gender lists and CSV/PDF exports, even with a finish time (`UNRANKED` in `backend/src/lib/positions.js`). The public views do not read that column. `estimatePositions()` ranks by finish time and keeps these statuses out of the finished tier on its own, so the public places match the stored ones. On the public list DNF comes after everyone still in the race, DSQ after DNF, and DNS last with no place and no times (a DNS can hold a chip finish or a backfilled gun start, neither of which they ran). `position` is only recalculated by the host that made the edit, so a host on older code writes stale places into Supabase. That happened on 2026-10-17, when checkpoint1 ran code from before #272 and three DNS runners kept places 83, 84 and 118. Neither a chip finish nor a finish-time edit turns a `dsq` back into `finished`, and gun-time backfill skips a runner marked `dns`. Operators set these from the Status column of `Przegląd trasy`.

A runner who came but will not start, because they handed the bib back, gets **Nie startuje** in the NS column of the participants table before the race. That calls `POST /api/participants/:id/withdraw`, and `DELETE` on the same path undoes it. It sets `participants.withdrawn_at`, and race start seeds their result as `dns`. Both calls answer 409 once the runner has a result in a race run that was not cancelled: during the race, the status is changed in `Przegląd trasy`. The detector ignores every crossing of a runner whose result is `dns`, so a returned bib near the gate gives nobody a start or a finish. This also covers a DNS set in `Przegląd trasy`, which a chip start used to overwrite.

**`participants.removed_at`** is set only in Supabase (a runner removed from the online registration;
the row is kept, a bib or emoji is never reused). A host treats the runner as absent: no result row at race
start (`seedStatus` returns null), not in the detector start list (`startListFor`, at race start and when a
restarted host reloads its active races in `lib/reloadActiveRaces.js`), SMS lists, roster, audit,
gun-time backfill and manual `assign-gun-start` (reported in `skipped`), vision, checkpoint bib lookups or
`epcMap`; participant counts exclude them, and `POST`/`DELETE /participants/:id/withdraw` of one answer 409
(`PATCH /participants/:id` has no such guard). An event with `events.club_id`
set is a registration event (`isRegistrationEvent` in `backend/src/lib/registrationGuards.js`): deleting it,
its categories or its participants answers 409 locally. The Supabase trigger below is the authority.


## Race run lifecycle

- `pending` → `active` (on start) → `finished` or `cancelled`
- Multiple race_runs can exist per category (restarts create a new one)
- Previous runs are not deleted, just have status `cancelled`

**Wiping a test run's data** (`race_runs`, `results`, `gate_events`, `gate_crossings`)
is not one DELETE — every backend host has its own local Postgres and **deletes are
never propagated by the sync workers**, so the run must be removed on each host AND
Supabase or it reappears (and re-pushes). Invoke the `resetting-race-test-data` skill —
it covers host enumeration, the `gate_events` `SET NULL` orphan trap, and what must
survive (check-ins, participants, tag assignments, event config).
