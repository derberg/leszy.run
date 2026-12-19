#!/usr/bin/env bash
# Stop hook: a docs + skills + automation gate.
#
# When this branch changed code where docs usually drift (backend routes/schema,
# pipeline scripts, scrapers, sync, crossing detector, public/frontend, enricher,
# scheduler, shared UI) OR automation itself (.claude/, .github/), BLOCK the stop
# once and make the assistant run an HONEST self-check before finishing.
#
# Three things get reviewed:
#   1. Docs — did any documented contract drift (CLAUDE.md API/pipeline rules,
#      ARCHITECTURE.md, docs/, enricher/README, scrapers.md)?
#   2. Skills — did the diff make a .claude/skills/ skill wrong, OR did THIS
#      SESSION reveal a reusable workflow/gotcha worth codifying as a NEW skill
#      (or an addition to one)? The summary must ALWAYS state a skills verdict.
#   3. Automation + learning — did the diff, or anything learned this session,
#      make a hook, settings entry, CI workflow, or CLAUDE.md rule wrong or
#      incomplete? A session learning is reason enough to update one — so a pure
#      automation/learning session no longer slips through silently.
#
# Design intent: this is NOT a checklist-grinder. The bar is "genuinely needed",
# not "produce output". The prompt tells the model to challenge itself and exit
# fast with "nothing needed" when nothing actually drifted or surfaced — no
# busywork, no invented skills. It only fires when watched paths changed, so quiet
# chat/read-only sessions are never gated.
#
# - Fires whenever watched code changed — it does NOT go quiet just because some
#   doc was touched. Touching one doc is not evidence that every affected doc is
#   current; only the model can judge semantic coverage. Docs already changed on
#   the branch are listed in the prompt so the review focuses on what's still stale.
# - Allows the stop silently on branches that didn't change watched paths.
# - Skips on the main checkout: real topic work happens in a per-topic worktree
#   on a feature branch (branch-guard makes main read-only for edits), and the
#   diff base below is origin/main — a remote-tracking ref that only moves on
#   `git fetch`. Right after a PR merges, sitting on main with a stale origin/main
#   makes the just-merged commit show up in origin/main...HEAD, re-firing the
#   whole review for work that's already merged. Skipping on main removes that
#   false alarm.
# - Reads stop_hook_active from the payload to avoid an infinite stop loop:
#   once we've blocked once in a stop-continuation chain, we let the next stop
#   through regardless (so the gate costs exactly one deliberate review pass).
# - Fires once per STATE of the work, not once per stop. The state is the branch
#   plus the set of watched files it changes, hashed into a stamp in this
#   worktree's git dir. A stop with the same state as the last review passes
#   silently, so a review fix or a merge touching the same files does not re-fire;
#   a newly touched file gates again. The prompt is three lines because the user
#   sees it as the hook's feedback, and "nothing needed" ends with one word: an
#   empty reply after a blocked stop makes Claude Code demand visible output. The stop that ends a review stamps the state the review left,
#   so docs it just edited do not re-fire it. Without this a long orchestrator
#   session ran the full review on every cron check-in and subagent hand-back:
#   433 reviews in one session (2026-10-24 to 11-02), each on ~500k tokens of
#   context, with nothing changed between most of them.

set -u

input=$(cat 2>/dev/null || true)

project=$(cd "$(dirname "$0")/../.." 2>/dev/null && pwd)
[ -z "$project" ] && exit 0

stamp=$(git -C "$project" rev-parse --path-format=absolute --git-path claude-doc-gate-reviewed 2>/dev/null || true)
# The reviewed state is the branch plus the set of watched files it changes, so later commits to
# files already reviewed (a review fix, a merge) pass; touching a new file gates again.
work_state() {
  {
    git -C "$project" symbolic-ref --short -q HEAD 2>/dev/null
    {
      git -C "$project" diff --name-only origin/main...HEAD 2>/dev/null
      git -C "$project" status --porcelain 2>/dev/null | awk '{print $NF}'
    } | grep -E '^(backend/src/|backend/scripts/|public/scripts/|public/src/|frontend/src/|packages/ui/|enricher/|scheduler/|\.github/|\.claude/)' | sort -u
  } | shasum | awk '{print $1}'
}

# Loop guard: this stop ends the review the previous block asked for. Record the
# state it left as reviewed and allow the stop.
stop_active=$(printf '%s' "$input" | jq -r '.stop_hook_active // false' 2>/dev/null || echo false)
if [ "$stop_active" = "true" ]; then
  [ -n "$stamp" ] && work_state > "$stamp" 2>/dev/null
  exit 0
fi

# Skip on main (see header) — topic work lives in worktrees on feature branches.
branch=$(git -C "$project" symbolic-ref --short -q HEAD 2>/dev/null || true)
[ "$branch" = "main" ] && exit 0

# Code paths whose changes usually require a docs and/or skills update.
CODE='^(backend/src/|backend/scripts/|public/scripts/|public/src/|frontend/src/|packages/ui/|enricher/|scheduler/)'
# Automation paths: CI + the harness's own skills/hooks/settings.
AUTOMATION='^(\.github/|\.claude/)'
# Doc/skill paths — surfaced in the prompt as "already touched" so the review
# focuses on what's still likely stale. NOT used to silence the gate.
DOCS='^(docs/|CLAUDE\.md|ARCHITECTURE\.md|.*README\.md|\.claude/skills/)'

# Files in this branch's diff vs origin/main + anything uncommitted. Use origin/main
# (not local main, which goes stale and inflates the diff with already-merged commits).
changed=$(
  {
    git -C "$project" diff --name-only origin/main...HEAD 2>/dev/null || true
    git -C "$project" status --porcelain 2>/dev/null | awk '{print $NF}'
  } | sort -u
)

code_changed=$(printf '%s\n' "$changed" | grep -E "$CODE" | head -20)
automation_changed=$(printf '%s\n' "$changed" | grep -E "$AUTOMATION" | head -20)
docs_changed=$(printf '%s\n' "$changed" | grep -E "$DOCS")
[ -z "$docs_changed" ] && docs_changed="(none yet)"

# Nothing relevant changed -> nothing to gate.
[ -z "$code_changed" ] && [ -z "$automation_changed" ] && exit 0

# Already reviewed this exact state -> nothing new to gate.
state=$(work_state)
[ -n "$stamp" ] && [ -f "$stamp" ] && [ "$(cat "$stamp" 2>/dev/null)" = "$state" ] && exit 0
[ -n "$stamp" ] && printf '%s\n' "$state" > "$stamp" 2>/dev/null

join() { printf '%s\n' "$1" | grep -v '^$' | head -12 | paste -sd ',' - | sed 's/,/, /g'; }
reason="Docs/skills/automation check. Changed: $(join "$code_changed
$automation_changed"). Docs already touched: $(join "$docs_changed").
Update CLAUDE.md (area-specific rules go into the topic skill under .claude/skills/ that holds that section, see CLAUDE.md \"Topic skills\"), ARCHITECTURE.md, docs/, a .claude/skills/ skill, a hook or a workflow only if this diff or this session made it wrong or incomplete; propose (never silently create) a new skill only for a genuinely reusable lesson.
Nothing needed: reply with the single line `Docs: OK.` and finish. Something changed or proposed: one sentence naming it."

# Stop hooks use {decision:"block", reason} to keep the assistant going; the reason is fed back
# as context and shown to the user as the hook's feedback, so it is kept to three lines.
jq -n --arg r "$reason" '{ decision: "block", reason: $r }'
