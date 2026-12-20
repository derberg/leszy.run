---
name: race-day-relay
description: Use when monitoring a relay race (sztafeta, baton / pałeczka, team laps, `relay_free`) live on the timing host, preparing one before the gun, or cleaning it up afterwards: "watch the race", "pilnuj biegu", "zgubione okrążenie", "kto biegł to okrążenie", "lap without a runner", "bez biegacza", "candidate laps", "choose the lap threshold / Próg okrążenia", "check attributions after the race", "send the results e-mail". Also when connecting to checkpoint1 on race day.
---

# Race day: relay with batons

You watch a live race the operator runs. The operator is busy at the gate: they read one line
between other jobs. The scripts in `backend/scripts/race-day/` do the reading (all read-only),
`fix-laps.js --apply` makes lap corrections through the backend API, and `results-email.js
--send` sends mail. Their usage, flags and the two rules they implement are in
[backend/scripts/race-day/README.md](../../../backend/scripts/race-day/README.md); how the
detector counts laps is in [docs/relay-timing.md](../../../docs/relay-timing.md).

Run them from the Mac with `--ssh <host>` (nothing to install on the Pi), from `backend/scripts/race-day/`
in any checkout of current `main`. Keep every log, seen file, plan and mail preview in your own
scratch directory (`<scratchpad>/race-day/<event-slug>/`): they hold names. Never commit them.

## Communication (applies to every section)

- Verdict first, in one or two lines. Detail only when asked. Tables for anything with more than
  two rows.
- Name a team by its name and baton number: „Szybkie Renifery (pałka 4)”. The number is the
  Zespoły tab's, the one written on the baton; the scripts print it (as `<name> (baton N)`). Never "drużyna 16" after its
  lowest bib: on 2026-12-06 "16" was read as baton 16.
- Check before you claim. Before saying who ran a lap or that a runner is slow, run
  `handovers.js --team N` and read the team's whole order. A first guess on 2026-12-06 ("16 runs
  slowly") was runner 18.
- Every DB write waits for an explicit yes to that exact change (CLAUDE.md, "Database write
  safety"). A yes answers the question just asked, nothing else. The one standing exception is
  the missed-lap rule below.

## Connect

1. Tailscale first: `ssh leszyrun@<checkpoint1 tailscale address>`. Addresses and passwords are in
   `readme-internal.md` in the main checkout. Read it there; never copy a value into a tracked file
   or a commit. Put an alias in a scratch ssh config instead (`Host cp1 / HostName … / User leszyrun
   / UserKnownHostsFile <scratch>/known_hosts / StrictHostKeyChecking accept-new`: the scripts run
   ssh with `BatchMode=yes`, which refuses an unknown host key) and pass
   `--ssh cp1 --ssh-config <scratch>/ssh_config` to the scripts (`ssh -F <scratch>/ssh_config cp1`
   by hand).
2. Tailscale down (a Pi without an RTC battery stays offline until its clock is set): find the Pi
   on the same network with `arp -a | grep -iE '2c:cf:67|d8:3a:dd|dc:a6:32|e4:5f:01|b8:27:eb'`
   (Raspberry Pi MAC prefixes) and ssh to that address with
   `-o UserKnownHostsFile=<scratch>/known_hosts -o StrictHostKeyChecking=accept-new`, so the
   changing LAN address never touches `~/.ssh/known_hosts`.
3. Clock: `ssh <host> date -u` against `date -u` on the Mac. More than a second apart → tell the
   operator before the gun (`timedatectl` on the Pi). The Pi runs in UTC; the scripts print Warsaw.
4. Find the ids: `preflight.js --event <id>` lists the race runs; the event id is in the admin URL
   (`/events/<id>`).

## Before the gun

1. `preflight.js --event <id>`: settings, every team with baton number, baton tag, members,
   check-ins, and PROBLEMS (no baton, baton tag = a runner's tag or another team's, a member with
   no tag or not checked in, settings at a default unfit for a relay). The operator fixes them in
   the admin (Zespoły tab, event settings); you report them.
2. Consents awaiting acceptance (members added by the captain) hide those runners from the public
   results. They live in Supabase. The admin's check-in (participants table and Zespoły tab) asks
   about them and offers „Podpisał(a) w biurze” (`POST /api/participants/:id/consent-office`); the
   organizer panel's „Zgłoszenia” tab has „Podpisany w biurze” in a row's ⋯ menu. Ask the operator
   to settle them at check-in, not after the race.
3. The every-pass checkpoint („Zapisuj każde przejście”) and its PIN: in the admin's checkpoints;
   the volunteer link carries the PIN. Check the volunteer's page opened, never paste the PIN in
   chat or a file.
4. `near-antenna.js --event <id> --seconds 20`: who the reader hears now. Runners never heard
   all morning (a dead chip) show up here, not later.
5. Lap threshold („Próg okrążenia”, `lap_rssi_cdbm`): record the warm-up with
   `near-antenna.js --event <id> --save <scratch>/warmup.jsonl --seconds 300`, then `lap-threshold.js --reads
   <scratch>/warmup.jsonl --event <id>`. Put it between the weakest real handover peak and the
   strongest baton read away from the line. Never copy last race's value: -7200 suited the
   2026-11-27 loop and lost 7 handovers on the Szubin stadium on 2026-12-06, which peaked at -7250
   to -7600 while no baton was heard away from the line at all.
6. Settings are read at the gun. After the gun nobody changes an event setting: the change
   applies only after a restart, and a restart mid-race loses the read history attribution needs.

## During the race

Start the watcher in the background (Bash `run_in_background`) and wait for it to exit:

```bash
node watch.js --race-run <id> --ssh <host> --ssh-config <scratch>/ssh_config --seen <scratch>/seen.txt
```

When it exits, act on the first line, report in one line if needed, and start it again.

| Exit line | Meaning | What you do |
|---|---|---|
| `MISSED LAP?` | the missed-lap rule holds for a team | the rule below |
| `NEW ISSUES` candidate | a runner came "from the course" with no baton lap near; mostly the next runner walking up (249 of them on 2026-12-06) | nothing live; decided after the race |
| `NEW ISSUES` lap without a runner | the detector could not tell who brought the baton | nothing live; the audit assigns it |
| `NEW ISSUES` fast lap | a lap under `--fast` s | `handovers.js --team N`; report if it is a double count |
| `NEW ISSUES` long lap | over 1.7 × the team median: a lap may be folded in | `missed-laps.js --team N` |
| `NO READS` | nothing stored for 2 min | tell the operator now: reader, antenna cable, MQTT, backend |
| `SYNC BACKLOG` | the host cannot reach Supabase (hotspot gone) | tell the operator; timing goes on, it catches up |
| `UNREACHABLE` | you lost the host, not the race | reconnect (Connect); the host keeps timing |
| `RACE STATUS finished` | the race was stopped | After the race |
| `PERIODIC` | 10 min, nothing new | say nothing unless the status changed |

Missed-lap rule (agreed by the operator on 2026-12-06): add the lap without asking, then
report it. All of these must hold: two or more members strongly at the line together, the baton
weak or not heard, no counted lap of the team near, at least 0.6 × the team median since the
previous lap (and before the next one, if there is one), and the lap that holds it is long:
previous to next lap over 1.6 × the team median, or, with no next lap yet during the race, the
current lap overdue (now − previous lap over 1.6 × the median). Two members at the line while the
baton is out on a lap that is not overdue is the normal waiting changeover: never add a lap for it.
`watch.js` and `missed-laps.js` check exactly that (after the race, a moment with no next lap needs
no overdue check). Confirm with `handovers.js --team N`, take the runner who
arrived (strongly heard when the baton left at the previous handover, away in between) and the
time of the weak baton read (the watcher prints it; else the arriving runner's first strong read), then:

```bash
node fix-laps.js --race-run <id> --ssh <host> --ssh-config <scratch>/ssh_config --add --team N --at HH:MM:SS --runner-bib B --apply
```

Report: „Dodałem okrążenie: <nazwa> (pałka N), 10:25:37, #B — pałka niesłyszana, dwóch przy linii.”

Everything else waits for an explicit yes, and runner attribution waits for the end of the
race: re-crediting laps live, consents, removing laps, approving candidates. A fix made live
from half the data was wrong on 2026-12-06; the post-race audit sees both handovers of every lap.

## After the race

1. `missed-laps.js --race-run <id>`: anything the watcher could not see (the last lap, a lap
   right before the stop). A baton pass after „Stop” is not counted, but its reads
   stay in `gate_events` for 2 minutes after Stop (`POST_STOP_AUDIT_MS`). Check them there, and
   add the lap by hand (`fix-laps.js --add`) after a yes.
2. `audit-attribution.js --race-run <id> --plan <scratch>/plan.json --details`. Only `differs`
   rows go into the plan; `ambiguous` and `none` stay as they are unless the operator knows.
3. A team that ran in a fixed order: its "after" line must repeat that order. If it does not,
   drop that change from the plan and say why.
4. Show the plan as one table and wait for a yes:

   | Drużyna | Godzina | Teraz → powinno | Dlaczego |
   |---|---|---|---|
   | Szybkie Renifery (pałka 4) | 10:31:12 | #11 → #13 | #13 przy obu zmianach, w trakcie okrążenia niesłyszany |

   Then `fix-laps.js --race-run <id> --plan <scratch>/plan.json --apply`.
5. Candidates still open: reject or count them in the lap panel with the operator, or
   `fix-laps.js --approve / --remove` after a yes.
6. No-shows: `audit-attribution.js` ends with the members credited with no lap and how often the
   reader heard them. 0 strong reads = did not come, or a dead chip (one runner on 2026-12-06 ran
   with a chip never read): ask the operator which. Every relay runner's own result is already
   `dns` (they never get a start or finish of their own), so DNS marks nothing: the confirmed
   no-shows go to `results-email.js --skip-bibs` (`--skip-ids` for a runner with no bib).
7. Consents still awaiting: the operator marks those who ran as signed at the office (admin
   check-in or the organizer panel's „Zgłoszenia”); until then they are missing from the public
   results.
8. `public-check.js --race-run <id>`: public results equal the host. Wait a minute after the last
   correction (push every 3 s, CDN 60 s).

## Results e-mail

`results-email.js` (README: `mail.json`, the steps). Its template carries the rules: Polish
gender forms (Byłaś/Byłeś), the runner's emoji, team name, place out of N teams, team distance =
laps × lap length, own laps and distance, fastest lap as the results page shows it (m:ss.t) with
pace in min/km, the personal link `/events/<slug>/results?nr=<bib>`, the organizer's credit. A
child's mail goes to the guardian; withdrawn runners („Nie startuje”), the confirmed no-shows
(`--skip-bibs`, `--skip-ids`), anyone without an address, a runner whose team has no counted lap,
and an added adult whose consent is still `awaiting` (hidden from the public results;
`--include-awaiting` sends to them only after the operator says so) are skipped.

1. Results final and `public-check.js` clean.
2. Dry run, open three previews (a woman, a man, a runner with no lap). Show the operator.
   The dry run lists runners WITHOUT A BIB: they get the plain results link, never `?nr=`.
3. `--send --test-to <operator's address> --bib <n> --sent-log <scratch>/sent.log`: one message,
   after the operator approves the text; the log records the test.
4. `--send --sent-log <scratch>/sent.log` after a yes (refused until the log records the test).
   Batches with pauses; a runner in the log (by participant id) is never sent again, so a crash is
   resumed with the same command. Never delete or edit the log to
   "resend".

## Mistakes already made

| Mistake | Instead |
|---|---|
| Naming a team after its lowest bib | `<name> (pałka N)` |
| Long answers during the race | one line, verdict first |
| Claiming who ran from one lap | `handovers.js --team N`, the team's whole order |
| Several candidates "23/24/25" from weak reads | only strong reads (≥ -7000) count as "at the line" |
| Copying the lap threshold from another course | choose it from this warm-up |
| Changing a setting after the gun | never; note it for the next race |
| Re-crediting laps live | after the race, with the audit and a yes |
