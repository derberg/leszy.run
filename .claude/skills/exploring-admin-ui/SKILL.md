---
name: exploring-admin-ui
description: Use when a change touches the admin panel's race-day screens (RaceControl, Results / Przegląd trasy, ParticipantsTable, TeamLaps, Teams, PodiumPage) or the crossing detector, when preparing for a race ("before the race", "przed zawodami", "race-day check"), or when asked for a QA pass or bug bash of the admin panel. Covers suggesting an `e2e explore` run, running it on the isolated stack, and turning findings into Playwright tests.
---

# Exploring the admin panel with an AI agent

`e2e explore` (e2e.com) lets an AI agent walk the admin panel toward a goal and
report what looks wrong, with screenshots and reproduction steps. It finds paths
nobody scripted. The deterministic tests are Playwright in `frontend/e2e/`
(CI); explore is a manual tool next to them, never CI.

## Suggest, never start on your own

A run costs money or a lot of time (see "The model"). So when one of these
applies, **offer** a run in one line, with the goal you would use, and wait for
a yes:

- a pull request changes `frontend/src/pages/RaceControl.jsx`, `Results.jsx`,
  `PodiumPage.jsx`, `frontend/src/components/ParticipantsTable/`,
  `TeamLaps/`, `Teams/`, or `backend/src/mqtt/crossingDetector.js`;
- the user prepares for a race;
- the user asks for QA, a bug bash or "click through the admin panel".

Do not offer it for copy, style or docs-only changes, or when the Playwright
suite already covers exactly the changed flow.

## Run

From the worktree's `frontend/`:

```bash
npm run e2e:stack up
node e2e/seed-demo.js     # prints the demo event's paths
npm run e2e:explore -- '<goal>' --max-steps 6
npm run e2e:stack down
```

For a branch, `--changed-since origin/main` makes the planner aim at what the
diff can affect. A good goal names the screen and the operator's posture, e.g.
„Open the event „Eksploracja …” and, like a race-day operator, check
Przegląd trasy: statuses, times, the chip tie, editing a finish time. Report
anything wrong or confusing.” Never point it at the Mac's real backend: only
`stack.sh` ports (3071/3072), which never read `.env`.

## The model

Explore always uses e2e's built-in agent, which needs an API model. A Claude
Code login cannot drive it (`MODEL_UNAVAILABLE`). `frontend/e2e.config.js`
picks:

- `ANTHROPIC_API_KEY` set: Claude Sonnet, billed per token. Say so before
  running and report the cost line e2e prints.
- otherwise local Ollama (`qwen3.6:27b`, thinking off). Measured 2026-11-30: too
  slow, 2 of 4 steps in 10 minutes and nothing found. Tell the user rather than
  pretending a run happened.

## After a run

- Read each finding's `actual` against the screenshot in
  `frontend/.e2e/results/explore-*/`. Findings are the model's claims, not
  verified reproductions.
- A real bug: write a failing Playwright test in `frontend/e2e/` from the
  finding's reproduction steps, then fix it (the normal worktree, PR, merge
  flow).
- Report to the user in a few lines: what it covered, what it found, what
  was real, the cost.
- `frontend/.e2e/` is gitignored: it holds screenshots of the app. Never commit it.
