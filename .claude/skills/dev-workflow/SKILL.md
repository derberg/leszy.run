---
name: dev-workflow
description: Use when starting ANY change to LeszyRun / BeepBeep: before the first edit, when creating a branch or worktree, when finishing work (push, PR, merge), or when the branch-guard hook denies an edit. Covers the mandatory worktree-per-topic isolation, the PR/merge flow, and the single-Supabase / Vercel / docker deploy model.
---

# LeszyRun / BeepBeep dev workflow

## The one rule

Never commit to `main` directly, and never leave work stranded on a branch.
Every change goes: worktree off fresh `origin/main` → push → PR → merge back → done.
A feature branch that collects commits but never gets a PR or merge is the
failure this workflow exists to prevent.

## Step 0: know your branch, every time

Before reading code to answer a question OR before editing, run `git status -sb`
(shows current branch + ahead/behind). The checked-out tree is often a stale
topic branch: reporting "the code does X" from it is wrong if `main` already
moved. If HEAD is behind `origin/main`, say so up front and reason about
`origin/main` (`git show origin/main:<file>`, `git grep … origin/main`), not the
stale working tree.

If you find unmerged commits on the current branch (`git log --oneline origin/main..HEAD`),
report that at once, and decide with the user whether to merge/PR them or
abandon them before piling new work on top.

## Worktree per topic

A single checkout has one `HEAD`, so two sessions sharing one directory fight
over the branch: one runs `git switch`, the other's files change underneath it.
Don't work around this with `git stash` juggling or extra clones. Use a git
worktree per topic. Each is its own directory with its own checked-out
branch, all backed by this repo's single `.git` (one `fetch`, shared
branches/stash/reflog). Git refuses to check out the same branch in two
worktrees, and that refusal is the guard you want.

Rule: one worktree : one branch : one session. Create one with the helper
(off fresh `origin/main`, copies the main checkout's `.vercel` link, runs
`npm ci`, or `npm install` if that fails, for all workspaces):

```bash
scripts/worktree.sh new feature/<short-name>   # creates .worktrees/feature-<short-name>, installs deps
scripts/worktree.sh list
scripts/worktree.sh rm  feature/<short-name>    # removes the dir; branch stays
```

Then open `.worktrees/feature-<short-name>` (the slash in the branch name
becomes a dash) as the workspace for that session and work there.
`.worktrees/` is gitignored, and the branch-guard hook is worktree-aware: it
gates each file by the branch of the worktree that owns it, so topics never
gate or clobber each other.

A worktree is required. The PreToolUse branch-guard hook makes the shared
main checkout read-only for edits (on any branch), so all topic work happens
in a linked worktree, normally `.worktrees/feature-<short-name>`. The main
checkout's HEAD is shared, and a concurrent session can switch it mid-task,
landing your commit on the wrong branch. A worktree pins one branch to one
directory, which git enforces.

## The flow

```
scripts/worktree.sh new feature/<short-name>   # 1. fresh worktree off origin/main (main checkout is read-only)
# open .worktrees/feature-<short-name> and work THERE
# ... make changes, commit, run the tests ...
#    review the commit with the dual-review skill: two reviewers for code, one for docs; fix and repeat
git push -u origin feature/<short-name>        # 2. push
# 3. open a PR:  gh pr create --title "<type>(<scope>): <description>" --body "<changes, then the Review: line>"
# 4. wait for CI, then merge:  gh pr checks <n> --watch && gh pr merge --squash   (no --delete-branch, see below)
#    main has no branch protection: gh pr merge goes through with a red check, so merge only when
#    `gh pr checks` exits 0. #533 was merged with a failing integration shard on 2026-11-26.
# 5. confirm it merged:    gh pr view --json state -q .state   → must print MERGED
# 6. only then delete:     git push origin --delete feature/<short-name>
# 7. run any post-merge steps below, then remove the worktree:
#    scripts/worktree.sh rm feature/<short-name>
```

The `Review gate` check fails until the PR body records a review of the newest commit.
A commit pushed after the review, a fix for CI included, needs a new review and a new
`Review:` line. The format and the one exception, a rebase that changed nothing, are in
the `dual-review` skill.

Never delete the branch before GitHub says `MERGED`. From a worktree,
`gh pr merge --delete-branch` always ends in an error (`'main' is already used
by worktree`) because it tries to check out `main` locally, even when the
merge on GitHub succeeded. So the branch gets deleted by hand, and that step
does not know whether the merge worked. On 2026-10-25 #299 hit a merge
conflict, its branch was deleted anyway, and GitHub closed the PR unmerged and
refused to reopen it, so the change had to go in as #303. On a conflict:
rebase onto `origin/main`, push, and merge again.

The PR title must be a Conventional Commits title: `<type>(<scope>)?: <description>`,
type one of `feat fix docs style refactor perf test build ci chore revert`, lower case,
a colon and a space (`fix(scrapers): read the biegnijmy archive`, `feat(registration): …`).
The squash merge makes the title the commit on `main`, and the `PR title` CI check
(`.github/workflows/pr-title.yml`) fails anything else. `--fill` alone copies the commit
subject, so always pass `--title`; correct a wrong one with `gh pr edit <n> --title "…"`.

Before opening the PR, verify isolation: `git log --oneline origin/main..HEAD`
must show only your own commits. Anything else means you branched off the
wrong base or another topic leaked in.

## Deploy model (single environment, no dev/prod split)

- Supabase: one project (id in the root CLAUDE.md, "Backend conventions").
  There is no dev/prod Supabase split. Schema and edge functions ship through
  the CI release pipeline (`.github/workflows/supabase-release.yml`) on merge
  to `main`: a committed `supabase/migrations/` file is applied by
  `supabase db push`, and functions deploy with `supabase functions deploy`.
  Not through MCP `apply_migration` / `deploy_edge_function`. A table that
  also lives in the local Fastify DB still needs its Drizzle migration (local,
  auto-run on backend boot) too. See CLAUDE.md "DDL changes MUST be applied
  to both" + [docs/supabase-release-runbook.md](../../../docs/supabase-release-runbook.md).
- Vercel serves the `public/` app only (landing, kalendarz, event pages and
  the member-only club area).
  Merging to `main` is what ships it; the build downloads the calendar
  manifests from the private Supabase Storage bucket `calendar-manifests`
  (`public/scripts/fetch-manifests.js`, needs `SUPABASE_SERVICE_ROLE_KEY` in the
  Vercel env) and pre-generates static pages from them. A missing key or
  manifest fails the build.
  The CLI link (`.vercel/project.json`, project `leszy-public`, root directory
  `public`) sits at the repo root, so run `vercel` commands from there. Run from
  `public/`, which has no link, `vercel ... --yes` creates a new empty project.
  Only the user creates or deletes Vercel projects.
- Backend and frontend run natively on macOS (`cd backend && npm run dev`,
  `cd frontend && npm run dev`), and so does the leszy.run admin
  (`cd backend && npm run dev:admin`, `cd leszy-admin && npm run dev`).
  PostgreSQL, the scheduler and SearXNG run in Docker via
  `docker compose up -d`. The enricher is a run-once container
  (`profiles: [run-once]`), and the compose `backend`/`frontend` services are
  behind `profiles: [docker]` (the scheduler's pipeline runs backend steps as
  one-shot containers). None of these is deployed to Vercel.

## Post-merge steps

- Calendar or event data changed (`calendar_events`, published events): re-run
  the publish scripts with `--apply` (they upload the manifests and OG images to
  Supabase Storage) and commit `public/data-version.json`, which deploys the
  site; otherwise the static public pages go stale. The manifests are no longer
  in git. See the `public-app` skill, "Static HTML generation", + `feedback_manifest_refresh`.
- Schema changed: confirm the Drizzle migration ran locally, and that a
  committed `supabase/migrations/` file exists so the pipeline applies it to
  Supabase on merge (watch the `Supabase Release` Actions run go green).

## Red flags: stop

- About to delete a branch (`git push origin --delete`) without having seen
  `MERGED` from `gh pr view` → STOP. A deleted head branch closes an open PR.
- About to describe "what the code does" without checking the branch → run
  `git status -sb` first; if HEAD is behind `origin/main`, reason about
  `origin/main`, not the stale tree.
- About to edit in the shared main checkout, or `git switch -c` there instead of
  making a worktree → STOP. A concurrent session can switch the main checkout's
  HEAD out from under you, so your commit lands on another session's branch. Use
  `scripts/worktree.sh new feature/<short-name>` and work in that worktree.
- About to add commits to a branch that already has unmerged work with no PR →
  STOP. Resolve the stranded commits (PR/merge or abandon) before piling on.
- branch-guard denied an edit → invoke this skill and follow it; don't just
  `git switch -c` in the main checkout and retry blindly.
- About to merge with a red `review-gate` check, or to write a `Review:` line for a
  review that did not run on that commit → STOP. Run the review.
- Finished coding but never opened a PR / merged → not done. Work stranded on a
  branch is the failure this workflow prevents.
