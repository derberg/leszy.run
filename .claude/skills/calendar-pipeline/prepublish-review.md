# Pre-publish review agents

## Pre-publish review agents

`run-prepublish-review.js` runs between step 10 and step 11. It asks
`run-publish` in dry-run mode which rows it would write, keeps the ones that
fail `isReadyToAccept`, and gives each one to an agent that traces the missing
field down four layers: the projected `calendar_events` row, `scraper_all`,
`scraper_<source>`, and the live source page. The layer where the field
disappears is the layer with the defect.

A diagnosis answers per field. An event missing four fields
gets four verdicts, because those fields usually have four different causes. The
older schema asked for one verdict per event, and on 2026-09-18 an agent looking
at X-RUN Wielki Finał explained `price_from` and said nothing at all about
`voivodeship`, so that field was never diagnosed, never grouped and never fixed.
A field the agent skips now comes back as `needs-human` rather than as silence.

Findings are then grouped by the file they name, so forty events become about
ten defects. One fix agent per defect works in its own worktree, writes a
failing test first, and opens a pull request. Two more agents review the diff
at the same time, without seeing the fixer's reasoning or each other's answer,
and only two approvals reach `gh pr merge` (`combineReviews`; a reviewer that
fails or gives no verdict counts as asking for changes). The merge takes only
the commit they read (`--match-head-commit`), and the pull request body records
the result for the `review-gate` check. The reviewers run on a different model
from the fix agent (`REVIEW_MODEL` = fable, `FIX_MODEL` = opus, in
`reviewAgents.js`). A reviewer approves a diff that is correct, a general rule,
tested and breaks no other case even when it fixes only part of the reported
defect, naming the rest in `concerns` (#584 was held back for a place name that needed a migration).
See `.claude/skills/auditing-event-data/SKILL.md` for the method
itself.

A reviewer asking for changes gets one revision round. The concerns of both go
back to the fix agent in the worktree it already has, and two new reviewers read
the diff again. If it still does not pass, the pull request and its worktree are
LEFT IN PLACE and named in the closing log line, because deleting the worktree
throws away the only checkout where the change can be revised. #163 and #164
were orphaned that way.

A branch name is derived from the defect, so the same defect asks for the same
branch every run. A defect whose pull request is already open is skipped, not
re-fixed. The previous run already offered a fix and a revision and a reviewer
objected to both, so a third agent would spend money repeating the argument. A
leftover branch with no open pull request is deleted before the new worktree is
made.

Whether a pull request exists is GitHub's answer, not the agent's. The
orchestrator runs `gh pr list --head <branch>`. #161 was pushed and opened by an
agent that then reported failure, and it appeared in no report at all.

A merged fix is propagated to the rows it was measured against. A scraper fix
re-scrapes that source with `--force`, clears `merged_at` on its future rows and
runs `run-merge` and `run-normalize` again. An enricher fix clears `enriched_at`,
`enriched_search_at` and `enriched_regulamin_at` on the rows in its blast radius,
because the enricher only reads rows it has not enriched yet and so never
revisits its own mistakes. On 2026-09-18 a merged enricher fix measured at 60
rows repaired none of them, because only `sources/<name>.js` was recognised. A
fix to shared code (`backend/src/lib/`, the merge) is left to the nightly
re-scrape and said so in the log rather than silently skipped.

`absent-at-source` and `needs-human` verdicts are recorded in the
`prepublish_verdicts` Supabase table (`source`, `source_id`, `field`,
`verdict`, `summary`, `evidence`, `decided_at`, among others), one row per field
of an event, and only with `--apply`. Two things read it: the step itself skips a
field whose `absent-at-source` verdict is less than 30 days old
(`VERDICT_RECHECK_DAYS` in `reviewAgents.js`) instead of paying an agent to
re-derive it, and `GET /api/calendar-events`
attaches the verdicts to each row as `field_verdicts` so the admin list shows
*organizator nie podał* next to the blank column. The verdict expires after 30
days because an organizer who has published nothing today may publish next month.
It NEVER writes `locked_fields`. A field is still locked by a person pressing
"brak", since an automatic lock would block the real value forever once the
organizer published it.

Run it by hand the way you run every other step:
`cd backend && node --env-file=../.env scripts/run-prepublish-review.js`, and add
`--apply` when you want the fix agents to open and merge pull requests.

`scripts/prepublish-review.sh` is the adapter for the scheduled run, and nothing
else needs it. It supplies a working directory, a log file, and an exit code
launchd does not read as a failure. It also skips the run unless a scrape
finished today. The daily scrape runs on the host as an Orca automation and
leaves `backend/logs/scrapers-<timestamp>.json`. A scheduler-container run, which
is off unless `PIPELINE_CRON` is set, leaves `logs/last-pipeline-ok.json`
instead, since the container writes no file under `backend/logs` that the host
can read. The adapter accepts either. Pass `--force` to review anyway.
`scripts/launchd/run.leszy.prepublish-review.plist` schedules the adapter at
14:00 with `--apply`. Drop that argument from the plist to make the scheduled run
report-only. launchd also needs Full Disk Access to reach a repository under
`~/Documents`. Without it the job exits 126 and logs `Operation not permitted`.

The step reports and changes nothing unless you pass `--apply`. Nothing opens a
pull request or merges one without it. Measured on 2026-09-11, one diagnose agent costs
about $1, so a queue of forty events is a real amount of money and of plan
usage. `--limit` (default 40 events) bounds it.

The orchestrator enforces four limits itself rather than asking an agent to
respect them, because the step merges without a person reading first:

- Diagnose agents run with `SUPABASE_*`, `DATABASE_URL` and the other keys
  stripped from their environment. Every row they need is in the prompt.
- It rejects a pull request that touches anything outside
  `backend/src/scrapers/`, `backend/src/lib/`, `backend/scripts/`,
  `backend/test/` and `enricher/`, before the reviewing agent sees it. `reviewAgents.js` and the orchestrator itself are
  excluded too, so an agent cannot edit the code that holds the limits.
- The orchestrator runs `npm test --workspace=backend` itself. An agent's own
  report that the tests pass is not evidence.
- At most `--max-merges` (default 5) merges per run.

Agents never write to a database. A wrong value is corrected by fixing the code
and re-running the scrape, which is also why the step runs before publishing
rather than after: nothing has reached `calendar_events` yet.
