# Race-day scripts (relay with batons)

Tools for watching a relay race on the timing host and cleaning it up afterwards. The skill
`.claude/skills/race-day-relay/SKILL.md` says when to run which and what the operator has agreed
to; this page says how.

Plain Node (the Pi has Node 24), built-ins only: no `npm install`. They read the host's database
with `psql` (read-only sessions) and write only through the backend API; `results-email.js` reads
Supabase instead and sends through SendGrid. Two ways to run the host scripts:

- From the Mac, against a Pi: add `--ssh <host>` (an `~/.ssh/config` alias or `user@address`;
  addresses are in `readme-internal.md`, never in the repo). The SQL runs in the Pi's `psql` with
  the Pi's `DATABASE_URL` from `~/leszyrun/.env`; API calls run `curl` on the Pi against its own
  `localhost:3001`. The Mac needs no `psql`. `--ssh-config <file>` makes every ssh call
  `ssh -F <file>`: a scratch config holding the alias, so nothing goes into `~/.ssh/config` (see
  the skill's „Connect”). The file must exist; it is passed as one argument, never through a shell.
- On the Pi itself: `cd ~/leszyrun/backend/scripts/race-day && node <script> …` with no `--ssh`
  (`DATABASE_URL` from the environment, else the dev default `leszyrun@localhost:5432`).

`--db <url>` overrides the database, `--api <url>` the backend (e.g. `http://<tailscale ip>:3001`).
Every script prints its usage with `--help`. Times are Warsaw wall time. Teams are named
`<name> (baton N)`, where N is the Zespoły tab's number, the one written on the baton.

| Script | When | Writes |
|---|---|---|
| `preflight.js --event <id>` | before the gun | nothing |
| `near-antenna.js --event <id> [--seconds 20] [--save f.jsonl]` | before the gun, warm-up | nothing (a local file with `--save`) |
| `lap-threshold.js --reads f.jsonl --event <id>` / `--race-run <id>` | warm-up / after a test run | nothing |
| `watch.js --race-run <id> --seen <file>` | during the race, in the background | nothing (the seen file) |
| `missed-laps.js --race-run <id> [--team N] [--baton-only]` | during and after | nothing |
| `handovers.js --race-run <id> --team N` | before saying anything about a team | nothing |
| `audit-attribution.js --race-run <id> [--plan plan.json] [--details]` | after the race | nothing (the plan file) |
| `public-check.js --race-run <id>` | after corrections, before results go out | nothing |
| `fix-laps.js --race-run <id> … [--apply]` | after a yes (or the missed-lap rule) | team laps, through the API, only with `--apply` |
| `results-email.js --race-run <id> --config mail.json --out <dir> [--send …]` | after the results are final | sends e-mail only with `--send` |

## watch.js

Polls every `--interval` s (45) and exits when something needs a person, printing a first line
that says why: `NEW ISSUES` (a candidate, a lap without a runner, a lap shorter than `--fast` s,
a lap longer than `--slow-factor` × the team median), `MISSED LAP?` (the rule below), `RACE
STATUS <status>` (stopped), `NO READS for N s` (> 120 s: reader, MQTT or backend), `SYNC BACKLOG`
(> 60 rows not pushed to Supabase), `UNREACHABLE` (4 failed polls) or `PERIODIC` (every
`--periodic` min, a status line). Issues already reported are kept in `--seen`, so restarting it
reports only new ones. `--once` prints the open issues and the status and exits.

## The missed-lap rule (missed-laps.js, watch.js)

A lap the baton missed looks like this: two or more members of the team strongly at the line
(at or above `--strong`, -7000 cdBm) within 6 s of each other, no counted lap of the team within
25 s, the baton below the event's lap threshold there or not heard at all, at least 0.6 × the
team's median lap after the previous lap and before the next one, and the lap that holds it long:
with a next counted lap, previous to next longer than 1.6 × the median; with no next lap yet, during
the race (`watch.js`, and `missed-laps.js` while the run is active) only once the current lap is
overdue, now − previous lap longer than 1.6 × the median, because two members at the line with the
baton out on course is the ordinary waiting changeover; after the race (`missed-laps.js` on a
stopped run) always. Both ignore baton reads in the first 40 s after the gun. Checked on 2026-12-06 (`--baton-only`): it flagged all 9 laps the
operator added by hand and nothing else.

## The attribution rule (audit-attribution.js)

Lap k was run by the member strongly heard at the handover that started it (gun or the previous
lap's baton pass), not strongly heard during the lap (from 12 s after the start to 9 s before the
end), and strongly heard at the handover that ended it. "At a handover" means from 8 s before the
baton pass's first read to 8 s after the lap's time (at the gun: the gun's first 3 s, ± 8 s). `differs` rows go into
`--plan`; `ambiguous` and `none` are left for a person. Checked on 2026-12-06: after the
corrections 996 laps agree and 21 have no answer; on the 2026-11-22 desk test it names the one
lap the detector left without a runner, with the runner the operator wrote down.

## fix-laps.js

Dry run by default: prints the requests. `--apply` sends them. Actions: `--plan plan.json`,
`--lap <id> --runner-bib <n>`, `--lap <id> --no-runner`, `--add --team N --at HH:MM:SS[.mmm]
--runner-bib <n>`, `--remove <id>`, `--restore <id>`, `--approve <id>` (count a candidate).
These are the calls the admin lap panel makes (`PATCH /api/team-laps/:id`,
`POST /api/races/:id/team-laps`); the API refuses a runner from another team or category.

## results-email.js

Run on the Mac from `backend/` with `node --env-file=../.env` (needs `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, and for `--send` `SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL`). It reads
Supabase, which is what the public results show, so run it after the host has pushed the last
correction. Every run writes `preview-<bib>.html` (the first `--preview` recipients, default 3) and
`recipients.csv` (addresses masked) to `--out`; only `--send` sends. Keep `--out` and the sent log in your scratch
directory: they hold names, never commit them.

An added adult whose registration consent is still `awaiting` is skipped (`consent awaiting` in
`recipients.csv`): they have not seen the runner data information yet and the public results hide
them. `--include-awaiting` sends to them too; use it only after the operator says so (usually they
are marked „Podpisany w biurze” instead, which takes them off the list).

`mail.json` (event copy; the Polish forms that depend on gender are built in, so keep `intro`
gender-neutral). `subject`, `eventName` and `replyTo` are required; `fromName` (default
„LESZY.RUN”) and `signature` (default „Ekipa LESZY.RUN”) are optional:

```json
{
  "subject": "🎄 Gratulujemy udziału w II Sztafecie Mikołajów!",
  "eventName": "II Sztafeta Mikołajów",
  "eventNameLocative": "w II Sztafecie Mikołajów",
  "where": "w Szubinie",
  "banner": "🎄 ❄️ 🎅 ❄️ 🎄",
  "intro": "Mikołajowe czapki, przekazywanie pałeczki i doping przy linii zmian. Ho, ho, ho! 🎁",
  "organizer": { "name": "Stowarzyszenia Biegaczy Wataha Szubin", "url": "https://…" },
  "closing": "Wesołych Świąt i do zobaczenia na trasie! ⭐",
  "replyTo": "lukasz@leszy.run",
  "ps": "optional small print (HTML)",
  "lapMeters": 400
}
```

`lapMeters` defaults to the category's `team_lap_meters`. Who gets what: one e-mail per runner
of the race run's category; a child's entry goes to the guardian's address; skipped are withdrawn
or removed runners, `--skip-bibs` (the no-shows the operator confirmed), anyone without an
address, and a runner whose team has no counted lap. A relay runner's own result is always `dns`, so it is not used to find no-shows. A runner
without a bib is listed under „WITHOUT A BIB” in the dry run and as `NO BIB` in `recipients.csv`
(with the participant id); their e-mail links the results page instead of a personal result, and
`--skip-ids <id>,…` skips them (`--skip-bibs` cannot). A runner whose gender is unknown gets
wording with no gendered verb.

1. Dry run, open the previews (a woman, a man, a runner with no lap).
2. `--send --test-to <your address> --bib <n> --sent-log <dir>/sent.log` (or `--id <participant
   id>`): one message to you, nobody else; the log records a `test` line.
3. `--send --sent-log <dir>/sent.log`: everyone, 2 s apart, a 20 s pause every 10 sent. Refused
   until the log records a test send (`--test-done` overrides, when the test went out another way).
   A runner's participant id is written to the log only after SendGrid accepted the message, and a
   runner in the log is never sent again, so an interrupted run is resumed by running the same
   command. A failed send is reported and retried by the next run.
