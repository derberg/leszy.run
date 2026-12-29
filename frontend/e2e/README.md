# Admin panel e2e tests

Playwright tests for the admin panel (`frontend/`), run against an isolated
stack, with every outcome checked through the backend API as well as on screen.
CI runs them on every pull request that touches the frontend, the backend or
`packages/ui` (`.github/workflows/admin-e2e.yml`).

## Run

```bash
cd frontend
npm run e2e:stack up     # isolated stack, see below
npm run test:e2e         # all tests; add a file or -g "<title>" for one
npm run e2e:stack down
```

## The stack (`stack.sh`)

Its own ports, so it never touches the Mac's real stack. The same script runs
on macOS and in CI.

| Service | Port | Notes |
| --- | --- | --- |
| Postgres | 55471 | Container `e2e-admin-pg`, no volume, gone on `down` |
| Mosquitto | 18871 | Container `e2e-admin-mqtt`. Its own broker: the backend's MQTT client id is fixed, so sharing `:1883` would disconnect the real backend |
| Backend | 3071 | Started with `env -i` and no `--env-file`: the repo-root `.env` (real DB, production Supabase) is never read, so every sync worker is off |
| Admin UI | 3072 | Vite, pointed at 3071 |

Logs: `/tmp/e2e-admin-stack/`.

## How the tests work

- Each test seeds its own event through the backend API (`lib/stack.js`),
  so tests share nothing.
- Check-ins are written straight into the scratch Postgres: the panel's
  check-in goes to Supabase first, and the stack has none.
- RFID reads are published to the stack's Mosquitto in the R700
  `tagInventory` format (`publishReads`, `pass`), so the real crossing
  detector times the race. `min_finish_seconds` is 5 s to keep a race short.
- Tag EPCs are unique per seed: earlier tests' races stay active, and a shared
  tag would be timed in all of them.

## Phone and tablet

`mobile.spec.js` runs at 390x844 with touch: editing a runner found by bib, check-in, starting
a race with a double tap, a finish appearing on an open page, correcting it, turning a tablet
during an edit, double taps at the same spot of the screen, failed actions shown on top of an open
dialog, and the page width of every route at 360, 390, 768 and 820 px. A new route or
tab goes into its list.

`steady-lists.spec.js` runs with scroll anchoring off, as in Safari: whatever changes above a list to
tap, its buttons stay where they are on the screen, and two taps in a row reach two runners.

`two-categories.spec.js` runs two races side by side, on a phone and at 1440 px: each write goes to
the run of its runner, and a failure is named even after its dialog was closed.

`manual-finish.spec.js` runs on a phone and at 1440 px with a mouse: two runners who cross the line
together both get their own finish time, also on a slow link, and one of them failing is named. It
presses the places the rows had before the first tap, because that is what a hand does. It also
stops and resumes a race, closes and opens „Ręczna meta” again and lets finishes arrive from
elsewhere: META must always go to a runner of the current run who has no finish yet.

The other specs run at 1440 px and cover the desktop layout.

## Exploring

To look for what no test covers, drive the panel on the same stack with
`lib/explore.js`: a browser that saves a screenshot and the accessibility tree
at each `snap` and collects console errors and failed API calls, written to
`/tmp/e2e-admin-stack/explore/` (outside the repo: it shows the app's data).
`seed-demo.js` creates an event with a timed race and a chip tie to explore.
The `exploring-admin-ui` skill says when to offer this and how to run it.

An AI test runner (e2e.com) was tried on 2026-11-25 to 11-30 and dropped. The
same tests passed on its Claude Code adapter, but Playwright runs them with no
AI. Its `explore` command ignores that adapter and needs a model it can call
directly (an API key, or a ChatGPT, Copilot or SuperGrok login; none tested),
and on local Ollama it timed out. Not tried: `e2e run` with an open-ended goal,
and `e2e mcp`.

The Mosquitto here is a container because only fake reads reach it. The real
broker stays native (the R700 needs LAN access).
