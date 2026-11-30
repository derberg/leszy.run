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

## Exploring with an AI agent (`e2e explore`)

[e2e](https://e2e.com) (Apache-2.0) can walk the panel toward a goal and
report what looks wrong, with screenshots and reproduction steps. It finds
paths nobody wrote a test for; each real finding becomes a Playwright test
here. It is a manual tool, never CI. The `exploring-admin-ui` skill says when
to suggest a run.

```bash
cd frontend
npm run e2e:stack up
node e2e/seed-demo.js    # an event with a timed race and a chip tie to explore
npm run e2e:explore -- 'Open the event „Eksploracja …” and check …' --max-steps 6
npm run e2e:stack down
```

Results, screenshots and `report.json` land in `frontend/.e2e/` (ignored:
they show the app's data).

**The model.** Explore always runs e2e's own agent, which needs an API model;
a Claude Code login cannot drive it. `e2e.config.js` uses Claude Sonnet when
`ANTHROPIC_API_KEY` is set (billed per token), otherwise the local Ollama
model. Measured on 2026-11-30: Ollama `qwen3.6:27b` (thinking off) is too slow
to be useful: 2 of 4 steps in 10 minutes, both cut off at their time limit,
nothing found.
