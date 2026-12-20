---
name: exploring-admin-ui
description: Use when a change touches the admin panel's race-day screens (RaceControl, Results / Przegląd trasy, ParticipantsTable, TeamLaps, Teams, PodiumPage) or the crossing detector, when preparing for a race ("before the race", "przed zawodami", "race-day check"), or when asked for a QA pass, bug bash or "click through the admin panel". Covers offering an exploratory run, driving the panel yourself on the isolated stack with Playwright, and turning findings into Playwright tests.
---

# Exploring the admin panel

The Playwright suite in `frontend/e2e/` (CI) checks the flows somebody wrote
down. Exploring finds what the written tests miss: you drive the panel yourself, like
a race-day operator, on the isolated stack, and report what is wrong or
confusing. No extra tool or API key: you write short Playwright scripts and read
the screenshots and accessibility trees they save.

## When to offer it

Offer a run in one line, naming what you would explore, and wait for a yes. It
takes a while and the user may not want it now. Offer it when:

- a change touches `frontend/src/pages/RaceControl.jsx`, `Results.jsx`,
  `PodiumPage.jsx`, `frontend/src/components/ParticipantsTable/`, `TeamLaps/`,
  `Teams/`, or `backend/src/mqtt/crossingDetector.js`;
- the user prepares for a race;
- the user asks for QA, a bug bash or a click-through of the admin panel.

Not for copy, style or docs-only changes, or when the Playwright suite already
covers exactly the changed flow.

## Run

1. In the worktree: `frontend/e2e/stack.sh up`. Only the stack's ports
   (backend 3071, UI 3072): it never reads `.env`. Never explore the Mac's real
   backend.
2. `node frontend/e2e/seed-demo.js > /tmp/e2e-admin-stack/demo.json`: an event
   with 6 runners, a race timed from fake reads, a chip tie, a runner on
   course, one checked in and not started, one not checked in. Seed more with
   `frontend/e2e/lib/stack.js` (`seedEvent`, `checkIn`, `publishReads`, `pass`)
   when the change needs other data (a relay, a baton, a DNS).
3. Write scripts in `/tmp/e2e-admin-stack/scripts/` (never in the repo) using
   `frontend/e2e/lib/explore.js`:

   ```js
   import { explore } from '<worktree>/frontend/e2e/lib/explore.js'
   const x = await explore('chip-tie')
   await x.page.goto(demo.results)
   console.log(await x.snap('before'))            // prints the accessibility tree
   await x.page.getByText(/⇅/).first().click()
   console.log(await x.snap('popover'))
   await x.close()                                  // prints errors and failed API calls
   ```

   Read the `.png` files it lists with the Read tool: layout, colour and
   overflow problems only show there. Check outcomes through the API as well
   (`api.get` in `lib/stack.js`): the screen can agree with itself and still
   be wrong.
4. Work like an operator under time pressure: the obvious path first, then
   mistakes (wrong bib, double click, undo, a stopped race, a reload mid-edit),
   then a phone width (`explore(name, { width: 390, height: 844 })`).
5. `frontend/e2e/stack.sh down`.

## Report

A few lines: what you covered, each finding with the screenshot path,
expected vs actual and the steps to reproduce, and what you did not reach. A
real bug becomes a failing Playwright test in `frontend/e2e/` first, then the
fix (worktree, PR, merge). Screenshots stay in `/tmp/e2e-admin-stack/explore/`:
they show the app's data and are never committed.
