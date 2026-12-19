# Registration tests

## Registration test stack (local Supabase, never production)

Online-registration tests live in `tests/registration/` and run against a local Supabase stack
(`supabase start` + `supabase functions serve`). `localEnv()` refuses any URL that is not
`http://127.0.0.1`; the older `supabase/functions/tests/` suite (production smoke) is not extended.
Emails the functions send go to an email capture server on `:54399` (`helpers/emailCaptureServer.js`,
`messagesTo` / `lastCodeFor`); `sessionFor(email)` logs a test user in without email. Playwright
actors (`tests/registration/e2e/`) drive the public app against the same stack. Needs Docker and the
Supabase CLI. Full instructions: [tests/registration/README.md](../../../tests/registration/README.md).

```bash
node tests/registration/helpers/emailCaptureServer.js &
tests/registration/start-stack.sh && supabase db reset && (supabase functions serve --env-file tests/registration/functions.env &)
node --test --test-concurrency=1 "tests/registration/**/*.test.js" && npx playwright test -c tests/registration/playwright.config.js
```

**Parallel agents each take their own slot.** The commands above are slot 0, shared by every
worktree: never reset or re-serve it while another agent may be testing on it. Take a free slot n (1..9)
instead, a fully separate stack on ports moved up by n x 100:
`scripts/test-slot.sh n start && scripts/test-slot.sh n db reset && (scripts/test-slot.sh n functions serve &)`,
then prefix every test command with `REG_TEST_SLOT=n`, and `scripts/test-slot.sh n stop` when done.
See the README's "Parallel stacks". **Never `pkill` the mock servers (email capture, dpay mock, Vite)
globally**: other agents' slots run the same scripts. Stop only your own slot's processes, by the
port they listen on (`lsof -ti tcp:<port> -sTCP:LISTEN`; without `-sTCP:LISTEN` the list includes
Docker Desktop's forwarder, which holds connections to the mocks, and killing it stops Docker for
everyone), and `scripts/test-slot.sh n stop`. **Each agent writes its logs and scratch output to a
directory of its own**, named after its slot or branch (e.g. `<scratchpad>/slot-1/` or
`<scratchpad>/plan-7/`), never to a shared name like `node-full.log`: the session scratchpad is shared
by every agent, and on 2026-11-01 two agents overwrote each other's suite logs. `scripts/test-slot.sh n
db reset` waits until REST answers before it returns, so a suite started right after it does not
meet PostgREST's `PGRST002` schema-cache errors.

CI runs the same steps in `.github/workflows/registration-tests.yml`: backend and public unit tests on every
pull request; the integration suite and the Playwright suite (three shards each), each shard on its own stack
(`.github/actions/registration-stack`, migrations and seed from `supabase start` alone, no `db reset`), only when the pull request changes a file outside the paths they
cannot reach (`changes` job: docs, enricher, vision, the admin frontend, checkpoint agent, scheduler,
scrapers, backend scripts, `.md`). A new directory runs them until it is added to that list. A new push to a pull request cancels its previous run. Every scenario and the test that covers it is listed in
[docs/registration/scenario-matrix.md](../../../docs/registration/scenario-matrix.md): add a row for each new one.
Never run the backend from a worktree against the Mac's real database or a production `SUPABASE_URL`.
