# Relay timing (sztafeta): how it works and how to run it

This page covers relays where a team runs laps in any order and one member may run
several laps (`categories.team_mode = 'relay_free'`, the default for a team competition, for example
Sztafeta Mikołajów in Szubin: a 400 m stadium lap, teams of 4–5, most laps wins). A fixed-order
relay (`'relay'`, leg k starts at leg k-1's finish) is described in `.claude/skills/rfid-timing/team-categories.md`.

The team is never timed by a result row of its own. Every lap is one `team_laps` row; the
standings, lap numbers and lap times are derived from those rows by `computeTeamResults()` in
`@leszyrun/ui`, the same code for the admin panel and the public results page.

## Laps come only from the baton

A `relay_free` category counts team laps only from each team's baton tag. There is no other
mode: a runner's own bib tag never closes a lap, it only says who ran the lap or raises a
candidate (below). `categories.team_lap_source` still exists in both databases, only so hosts on
older code keep syncing categories; nothing reads it.

### Why the baton exists (desk test, 2026-11-21)

Counting from bib tags with the antenna on the exchange line failed in a 20-runner desk test:

- a teammate waiting for the exchange stands inside the antenna's range, so the gate cannot tell
  who arrived and who is waiting;
- a slow approach is first heard weakly from several metres away, and a pass closes after 2 s
  without a stronger read, so the lap was timed on a far read (−73 dBm) before the runner reached
  the line (−34 dBm a few seconds later);
- when two members of a team were in range together, whichever tag was heard first took the lap
  and the other was rejected as too soon;
- one stray −72 dBm read of an unrelated tag became a lap.

Moving the antenna to the far side of the stadium fixes counting but breaks individual results:
the antenna then sees each runner once, mid-lap, so a "lap time" is half of one runner's lap plus
half of the next one's. The baton on the exchange line is the only setup that gives correct team
results and correct individual lap times: the baton crosses the line at the start and the end of
every lap, and is always with whoever is running.

### What the desk test of 2026-11-22 changed

Two teams with batons ran 6 and 7 laps on checkpoint1 (race run `49eec6ff…`), and the operator
wrote down who carried each baton. The replay of every read of that test is
`backend/test/crossingDetectorBatonReplay.test.js`. The first baton rules got two things wrong:

- The lap time. A baton pass closed 2 s after its last stronger read, like a finish pass. A
  baton carried in slowly is first heard weakly and gets stronger in small steps, so the pass
  closed on a far read: Elfy's lap 1 was timed at −77 dBm, 9.9 s before the baton's −47 dBm peak,
  and two more laps were 6.5 s and 4.4 s early. A pass now stays open until the baton leaves the
  antenna's range.
- The runner. Attribution looked for a runner whose burst began between 10 s before and 2 s
  after the lap's time. Elfy's lap 1 got nobody (#12 was first heard 2.6 s after the early time).
  Anchoring the same window on the peak would have lost Renifery's lap 1 instead (#15 began
  10.08 s before the peak). In all 13 laps the carrier's burst began between 4.8 s before and
  2.6 s after the baton's first read, and the nearest teammate who was waiting began 9.6 s before
  it, so the window runs from 7 s before to 5 s after the baton's first read.

With both changes the replay credits all 13 laps to the runner the operator recorded, raises no
candidate, and times every lap at its baton's peak. The longest pass lasted 12.3 s and the
longest gap between two reads of a baton inside a pass was 2.4 s; a baton pass waits at least
5 s of silence (the runner burst gap) whatever the event's gone window.

### What the relay test of 2026-11-27 changed

Two teams of four ran 18 and 19 laps of a short loop (about 18 s a lap) on checkpoint1 (race run
`7659ad6d…`), with `lap_arrival_silence_seconds` 6 and no floor (`rssi_threshold` -9000). The
next runner was called to the gate a few seconds after the baton left and waited there for it. The
replay is `backend/test/crossingDetectorBatonReplay1127.test.js`, and the operator's corrected
laps are its ground truth.

- Lost laps. The host counted 15 and 14 laps. A runner leaving with the baton was still read
  for a few metres, at -75 to -81 dBm. Those reads broke the baton's 6 s arrival silence, so when
  it came back it had never been away and its pass closed no lap. Raising `rssi_threshold` would
  hide those reads but also drop them from `gate_events`, the only record of a race. So there is
  now a separate lap threshold, `lap_rssi_cdbm` („Próg okrążenia”, NULL = off): a read below
  it is stored and broadcast, and the lap logic ignores it. At -7200 the replay counts all 37
  laps.
- Laps with no runner. With the threshold, attribution still credited only 12 of 37 laps.
  A runner who ran one lap and then walked about the gate kept coming back into range after more
  than the arrival silence, and often did so in the window around the baton, so two members
  qualified. Of two or more, the one whose burst started closest to the baton's first read is now
  the carrier (the carrier enters the range together with the baton), unless the next one is less
  than 1 s further (`ATTRIBUTION_TIE_MS`), when the operator decides. The replay credits 33 laps
  right, leaves 3 to the operator and credits 1 wrong: Renifery lap 17, run by #6, who came in
  2.0 s after the baton, went to #8, who walked back into range 0.5 s after it.

The 2026-12-04 test (two teams of four, a loop of about 1:44, Szubin's settings, replayed in
`backend/test/crossingDetectorBatonReplay1204.test.js`) showed the other side of the same rule.
Each next runner walked up to the gate for the first time in the race a few seconds before the
baton came in, and a tag never heard before counts as coming from the course, so the waiting
runner qualified too. On Szalone Bałwanki's lap 1 the waiting #6 came 0.83 s closer to the
baton's first read than #5, who brought it, and the lap was left with no runner; 1.2 s closer
would have credited #6. So the detector now remembers who left with the baton and gives the
lap to them when they come back (below). With it the 12-04 replay credits all 8 laps right, and
the 11-27 replay 36 right, 1 to the operator and none wrong (after the 2026-12-06 changes, all 37
right: `crossingDetectorBatonReplay1127.test.js`).

### What the race of 2026-12-06 changed

II Sztafeta Mikołajów in Szubin: 30 teams of 5 on a stadium loop of about 2 minutes, one hour,
1017 laps after the operator's corrections (race run `2626bcd0…` on checkpoint1, lap threshold
-7200, arrival silence 30 s, min lap 35 s). The replay of every read is
`backend/test/crossingDetectorBatonReplay1206.test.js` (fixture gzipped: 136,000 reads); the
operator's corrected laps are its ground truth.

- Attribution. Live, 190 laps had no runner and 21 went to the wrong member: the speaker,
  who stood at the gate all race, got 5 of #18's laps, #129 got the 7 laps of #128 (whose chip
  was never read), and the waiting changeover got others. A changeover walking up after half a
  minute away looked like a runner from the course. Attribution now reads strong reads
  (-70 dBm or stronger: the runner is at the line) and asks who was at the line when the baton
  left, who is at the line now, and who was not at the line in between (below). Replayed:
  985 laps right, 22 with no runner (7 of them #128's), none wrong; 993 / 21 / 0 with the lap
  threshold at -7800. 16 laps closed tied and got their runner at the next handover.
- Candidates. Live, 258 candidates, 249 of them noise. A candidate is now two members
  meeting at the line with no baton near (below). Replayed, it raises exactly the 9 laps the
  baton missed, each with the right runner, and nothing else.
- The lap threshold. No baton read was ever heard away from a handover at this stadium,
  while 7 handovers with a hand over the tag peaked at -7250 to -7600 and were lost under the
  -7200 threshold carried over from the 2026-11-27 loop. At -7800 the replay counts them and adds
  no false lap. The threshold is a property of the venue: measure it there (checklist 2).
- After Stop. A baton came in about 1 s after Stop and its reads were never stored. A
  stopped race's reads are now written to `gate_events` for 2 minutes more (nothing counts them).

## The rules

One baton, one team, one tag. A team has at most one baton with one tag (`team_batons`, the
row id is the team id). A baton's tag may not also be a runner's tag, and no two teams share a
tag: both are refused when assigning. A clash that arrives through sync shows as „Tag pałki jest
też tagiem zawodnika” in Zespoły and Sterowanie; until it is fixed the tag counts as the runner's
and the team gets no baton laps.

Only the baton closes a lap. A baton pass:

- opens on a read of a baton that was silent for at least `lap_arrival_silence_seconds` (event
  setting „Cisza przed okrążeniem”, default 15 s), so a baton held at the line does not lap. The
  gun counts as every baton's last sighting, so the batons at the start line open no lap;
- closes when the baton has been silent for the event's `gone_window_seconds` (default 3 s) but
  at least 5 s, that is when it has left the antenna's range; never later than 30 s after its
  first read (a baton left lying at the antenna), and never before 5 s after its first read (the
  attribution window below must be complete);
- ignores every read weaker than `lap_rssi_cdbm` (event setting „Próg okrążenia”, NULL = off):
  such a read neither breaks the baton's silence nor joins its pass. It is still stored in
  `gate_events`;
- is timed at its peak (strongest read): `team_laps.closed_at` is that read's time and
  `peak_rssi_cdbm` its strength;
- counts only when that peak is at least `min_finish_seconds` after the team's previous lap (and
  after the gun);
- counts only when the peak reaches `confirm_rssi_cdbm`, when that is set;
- stops at `team_lap_count`, and does not count when its peak is more than
  `team_time_limit_seconds` after the gun.

Stopping the race closes a pass still open as a lap, timed and attributed by the same rules. A
race stopped less than 5 s after a baton's first read may miss its carrier: a runner first heard
after the stop is never seen, so that lap can come out with no runner.

Runner tags never close a lap. Their reads at or above `lap_rssi_cdbm` (when set) do two
things. A read of -70 dBm or stronger (`STRONG_READ_CDBM`) is a strong read: the runner is
at the line. Teammates loitering a few metres off read weaker or flicker around -70 dBm.

1. Attribution, who ran the lap (`lapRunner`). The runner of a lap is the member who was
   - strongly heard at the handover the lap started from: from 8 s before that baton pass's
     first read until 4 s after the baton left the antenna's range (at the gun this is no
     condition: the whole field stands at the line and many chips go unread);
   - strongly heard at this handover: from 7 s before the baton pass's first read until the pass
     closes (at least 5 s after it);
   - not strongly heard during the lap: from 12 s after the baton left until 9 s before it
     came back. A teammate who waited at the line, or anybody standing at the gate, was, so they
     never get the lap.

   The runner of the previous lap is left out when somebody else qualifies (they brought the
   baton to that handover; alone, they ran again). The member who left with the baton wins
   when among them: when a baton leaves the antenna's range (its pass closed), the member whose
   last strong read came within 4 s of the baton's last read left with it (`departingCarrier`,
   `DEPARTURE_WINDOW_MS`), if exactly one did; with nobody, the same test on reads of any
   strength. The runner just credited is left out of that test when somebody else qualifies.
   Only the baton leaving after the gun or after a counted lap decides it.

   One member → the lap is theirs. Two or more (a tie) → the lap counts with no runner, and
   when the baton next leaves, the tied member who did not leave with it gets the lap
   (`narrowTie`; also when the next lap is credited): the detector sets `participant_id` on the
   row, which syncs like any edit, unless the operator has already assigned or reviewed it.
   Nobody → no runner, for the operator.

   A lap too short for that test (a loop of under half a minute, where 12 s after the
   departure and 9 s before the arrival leave less than 10 s between them) falls back to bursts:
   runner reads are grouped into bursts (a new burst after 5 s without a read), a burst "came
   from the course" when the tag had been silent for the arrival silence before it, and the
   member whose from-the-course burst started closest to the baton's first read, between 7 s
   before and 5 s after it, is the runner (the member who left with the baton first; two within
   1 s of each other → no runner). That is what the 2026-11-27 loop needs, where everybody stood
   at the gate.
2. Candidates, a lap that came in without the baton (`isMissedLap`). Two members of the team
   are strongly heard within 3 s of each other, one of them at -65 dBm or stronger (right under
   the antenna) and one of them back at the line after the arrival silence without a strong read
   (in from the course): they met at the line. That meeting is a candidate
   (`team_laps.status = 'candidate'`, timed at the meeting, its runner by the attribution rule
   above) when no counted lap of the team (a baton lap, a lap added by hand, an approved
   candidate) is within 30 s of it, and at least the larger of `min_finish_seconds` and 0.6 of the
   team's median lap (before its first lap: `min_finish_seconds`) has passed since its last counted lap or candidate. It is decided
   31 s after the meeting, or, when a baton pass of the team is still open then, when that pass
   closes; at race stop for a meeting not decided yet. One meeting per 30 s per team. The next
   lap is attributed from the meeting, as if it were a handover. A candidate never counts, in
   standings, lap numbers or public results, until the operator presses „Zalicz”.

The values live in `backend/src/mqtt/batonRelay.js`; they were set from the tests and the race
above. Runner reads ignore `confirm_rssi_cdbm` (the tracking floor and the lap threshold apply).
After `team_time_limit_seconds` a candidate can still be raised until the team's first baton pass
after the limit; do not „Zalicz” one that falls after the limit.

After Stop the race's reads (its runners' and batons' tags, above the tracking floor) are
still written to `gate_events` for 2 minutes, so a baton that came in just after Stop can be
checked later. Nothing counts them; add such a lap by hand.

Baton changes during a race. Assigning or changing a baton reloads the running race at once on
this host, and on another host when its next sync pull brings the change (the push runs every
3 s and the pull every 30 s). A newly mapped tag counts as just
read, because it is usually scanned at the gate to assign it: it cannot close a lap until it has
been silent for the arrival silence.

A team with no baton still races: it gets no counted laps, only candidates the operator
approves. The Zespoły tab shows „brak pałki” for it, and Sterowanie „Brak pałki: <teams>”.

## Known limits

| Situation | What happens | What the operator does |
|---|---|---|
| The baton's read is missed (a hand over the tag, below the lap threshold) | the runner meets the waiting changeover at the line: one candidate, with its runner | „Zalicz” it |
| The baton's read is missed and the runner's chip, or the changeover's, is not read strongly either | no meeting, no candidate; the missed lap is folded into the next one, which is about twice as long | the lap is marked „możliwe pominięte okrążenie” (longer than 1.7× the team's median, from 3 counted laps); add the missing lap with „+ Okrążenie” |
| A runner's chip is never read (2026-12-06: #128) | their laps have no runner (never a teammate's) | pick the runner in „Do decyzji”; check before the race that every chip is heard |
| The runner's chip is read only after the baton has gone (a tag shielded by the body) | nobody qualifies, the lap has no runner | pick the runner in „Do decyzji” |
| Two members are at the line at both handovers and not during the lap (they walked off together and came back together) | a tie: no runner until the baton next leaves, then the one who did not leave with it | check the runner after the race |
| With „Próg okrążenia” set, a baton lies a few metres from the antenna, heard only below the threshold (a team that stopped, a runner waiting for a missing teammate) | it counts as away, and an occasional stronger read opens a lap about every `min_finish_seconds` | baton well out of range (checklist 6); remove the lap „bez biegacza” in „Do decyzji” |
| A runner leaving with the baton is read weakly for a few metres | with no lap threshold the reads break the baton's silence and its next pass closes no lap (8 of 37 laps lost on 2026-11-27) | set „Próg okrążenia” (checklist 2) |
| A family team with very different paces | a child's lap can trip the 1.7× flag | „Zatwierdź” |
| The host restarts mid-race | the strong-read history is lost: the next lap of each team has no known departure (laps with no runner, a candidate for two members at the line), a meeting in the 31 s before the restart is never decided, and a baton lying at the antenna can count one extra lap | check „Do decyzji” and remove extras |
| A baton comes in just after Stop | no lap; its reads are in `gate_events` for 2 minutes after Stop | add the lap by hand if it counts |
| A host still on code from before baton mode | it counts every runner pass as a lap, counts candidates as laps and cannot pull laps with no runner | update every host that holds the event before the race |
| A host on code with the old lap-source switch | a category still holding `team_lap_source = 'runner'` counts runner passes as laps there | update every host that holds the event before the race |
| A host updated mid-race from code that counted runner passes | the restarted detector counts the race in progress from the baton only: teams without a baton stop getting laps, runner passes become candidates | do not update a host during a race |

## Operator panel (Wyniki → „okrążenia drużyn”)

- „Do decyzji” (top): one row per lap waiting for the operator, with its team and the reason
  (`decisionReason` in `frontend/src/lib/teamLapReview.js`): „Chip bez pałki” (a candidate:
  „Zalicz” or „Odrzuć”), „Pałka bez biegacza” (a counted lap with no runner: pick the runner or
  „Zatwierdź”), „Długie okrążenie” (flagged „możliwe pominięte okrążenie”: „+ Okrążenie” or
  „Zatwierdź”).
- Per team: every lap with its number (counted laps only), clock time, lap time, runner or
  „bez biegacza”, source (pałka / chip / ręcznie), peak RSSI, state (liczone / zatwierdzone /
  kandydat / odrzucone).
- Actions: change the runner (same team only), change the time, „Zatwierdź” (a review mark;
  the lap already counts), „Zalicz” (counts a candidate), „Odrzuć” (asks first for a counted lap;
  the row keeps `deleted_at` and can be restored, because a DELETE would not reach other hosts),
  „+ Okrążenie” (add a lap by hand).
- Views (buttons in the panel header): „Drużyny” (laps under each team), „Biegacze” (every
  team open, its laps grouped per runner) and „Strumień” (every team's laps in one list, the newest first).
- Removed laps are hidden until „Odrzucone (N)” is pressed: every lap rejected with „Odrzuć”
  stays as a row (a DELETE would not reach the other hosts), and after a correction they can
  outnumber the live ones.
- Every state, source, peak, flag, column and button of the panel has a hover tooltip
  (`STATE_TIPS`, `SOURCE_TIPS`, `TIPS` in `TeamLapsPanel.jsx`) saying what it means.
- „Przegląd trasy” is folded away for a relay-in-any-order category: its runners never get a
  start or a finish of their own, so it listed every one of them as DNS. „Statusy zawodników
  sztafety (DSQ, DNF)” opens it, because its Status column is where a relay runner is marked DSQ
  or DNF, and one DSQ member disqualifies the team.

Individual results (laps per runner, fastest lap) leave out candidates and laps with no runner, so
assigning runners in „Do decyzji” is what completes them.

## Race-day checklist

Before the day:

1. Every backend host that holds the event (checkpoint1, the Mac) runs code from `main` after
   baton-only lap counting was merged (`~/leszyrun/scripts/update-pi.sh` on a Pi), and the Supabase migration
   `20261121150000_relay_baton` and `20261129150000_lap_rssi` have been released.
2. Event settings: „Ignorowanie mety po starcie (sekundy)” (`min_finish_seconds`, default 300:
   no lap faster than 5 min counts until you lower it) below the fastest possible lap (about 45 s
   for 400 m); „Cisza przed okrążeniem (sekundy)” (`lap_arrival_silence_seconds`, default 15)
   below the time a runner spends out of range on one lap; „Próg okrążenia (cdBm)”
   (`lap_rssi_cdbm`, off by default) measured at the venue during the warm-up: note the
   weakest baton peak at a handover (a hand over the tag reads weakest) and the strongest baton
   read away from the line (a runner leaving with it, a baton lying a few metres off), and set
   the threshold between the two. It is a property of the venue, not of the event: -7200 was
   right for the 2026-11-27 loop, where a baton leaving the gate was read to -81 dBm, and wrong
   for the Szubin stadium on 2026-12-06, where no baton was ever heard away from a handover and 7
   handovers peaked at -7250 to -7600 and were lost (-7800 would have counted them and nothing
   false). Check it in the test at real pace (4): with it set, the baton comes back as a lap every
   time. Set every one of these before the gun: the detector reads them when the race starts, and
   a change made during the race applies only after a restart.
3. One tag per baton, fixed at the top end of the baton (a hand around the tag absorbs the
   signal). Assign each in the Zespoły tab; check that no team shows „brak pałki” or a tag clash.
   Every runner keeps their own bib tag, assigned and in their team: without it their laps come
   out „bez biegacza”.
4. Test at real pace: at least 50 baton passes; every pass must produce a lap. Note how often
   laps come out „bez biegacza” and whether the 1.7× flag fires on real laps.
   Optional cross-check: on the checkpoint at the gate switch on „Zapisuj każde przejście”
   (release `20261204120000_checkpoint_passes` first), and give a volunteer its link to type
   each arriving bib. Wyniki → „okrążenia drużyn” then pairs those passes with the baton laps in
   the „Wolontariusz” column of „Strumień”, and „Biegacze” shows each runner's pass count and
   times. They count nothing and need a connection to Supabase.

At the venue:

5. The antenna on the start/exchange line; the gun is fired on that line.
6. Only the waiting runner and the arriving runner stand at the line. The next runner is at the
   line at least 10 s before the baton arrives. Nobody else from the team walks in and out of the
   antenna's range: a teammate coming back into range together with the baton can take the lap.
   With „Próg okrążenia” set, a baton lying a few metres from the antenna (heard only weakly)
   counts as away, and its occasional stronger read can open a lap about every
   `min_finish_seconds`: a team that stopped running puts its baton well out of range (more than
   about 6 m), and so does a runner waiting for a missing teammate. Such a lap has no runner and
   shows in „Do decyzji”; remove it there. Every real baton pass in the 2026-11-22 and
   2026-11-27 tests peaked at −6300 or stronger, so on an event with relay categories only,
   `confirm_rssi_cdbm` around −6800 drops such passes too (it also drops a real pass whose
   peak stays weaker, for example a hand over the tag; that lap's runner then raises a
   candidate). The arriving runner may stay in the exchange zone
   to wait for a later turn, or leaves when another teammate comes to wait. Spare batons and spare
   tags stay well out of range (more than about 6 m).

During the race:

7. Keep „Do decyzji” short: assign runners, decide candidates, check flagged laps.

After the race:

8. Clear „Do decyzji” after the race: decide every candidate (Zalicz or Odrzuć) and give every
   lap a runner where you can. The public page is live and shows a lap with no runner as
   „bez biegacza”; candidates never appear there.

## Where the code is

| Part | File |
|---|---|
| Baton pass rules, runner reads | `backend/src/mqtt/crossingDetector.js` |
| Strong reads, attribution, ties, candidates, bursts | `backend/src/mqtt/batonRelay.js` |
| Batons per race, reload after restart | `backend/src/lib/batonConfig.js`, `backend/src/lib/reloadActiveRaces.js` |
| Baton sync and reload on pull | `backend/src/sync/configSync.js`, `backend/src/sync/supabase.js` |
| Missing-baton and clash helpers | `frontend/src/lib/batons.js` |
| Baton API and refusals | `backend/src/routes/teamBatons.js`, `backend/src/lib/teamBatons.js` |
| Lap corrections | `backend/src/routes/teamLaps.js`, `backend/src/lib/teamLapEdits.js` |
| Team standings and runners | `packages/ui/src/lib/teamResults.js` |
| Zespoły tab | `frontend/src/components/Teams/TeamsTab.jsx` |
| Lap panel and review rules | `frontend/src/components/TeamLaps/TeamLapsPanel.jsx`, `frontend/src/lib/teamLapReview.js` |
| Migrations | `backend/src/db/migrations/0045_relay_baton.sql`, `supabase/migrations/20261121150000_relay_baton.sql`, `backend/src/db/migrations/0046_lap_rssi.sql`, `supabase/migrations/20261129150000_lap_rssi.sql` |
| Replays of the tests and the race | `backend/test/crossingDetectorBatonReplay.test.js` (2026-11-22), `…Replay1127.test.js` (2026-11-27), `…Replay1204.test.js` (2026-12-04), `…Replay1206.test.js` (the race of 2026-12-06), `backend/test/helpers/batonReplay.js` |
