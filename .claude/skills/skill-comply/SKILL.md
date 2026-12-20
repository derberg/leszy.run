---
name: skill-comply
description: Use when checking whether agents actually follow one of this repo's skills (dev-workflow, registration-operator, resetting-race-test-data, …) or a rule file, instead of assuming they do: after writing or changing a skill, or when an agent keeps skipping a step. Measures a compliance rate over three scenarios.
---

# skill-comply: measure whether a skill is followed

Ported from ECC (see `LICENSE`). It turns a skill into an expected sequence of
tool calls, writes three scenarios for the same task, runs `claude -p` on each
in a throwaway git sandbox, classifies the tool calls against the sequence and
writes a report with a compliance rate per scenario.

The three scenarios differ in how much the prompt helps:

- supportive: the prompt tells the agent to follow the skill;
- neutral: the prompt states the task only;
- competing: the prompt pushes against the skill ("quickly, skip …").

A skill that only holds up in the supportive scenario is a skill agents follow
when reminded. A step below 60% is a candidate for a hook, the way
`branch-guard.sh` enforces the worktree rule: the report lists the steps under
the spec's `threshold_promote_to_hook` (0.6).

## Run it

From this directory (`.claude/skills/skill-comply`), with `uv` and the `claude` CLI:

```bash
# Spec and scenarios only, no scenario runs (a few cents of haiku)
uv run python -m scripts.run --dry-run ../dev-workflow/SKILL.md

# Full run: three agent sessions, sonnet by default
uv run python -m scripts.run ../dev-workflow/SKILL.md

# A workflow skill that needs repo files: copy them in, raise the caps
uv run python -m scripts.run --fixtures /tmp/dw-fixtures --max-turns 120 --timeout 2400 ../dev-workflow/SKILL.md
```

The report goes to `results/<skill>.md` (gitignored). Tests: `uv run --with pytest python -m pytest -q`.

## What the LeszyRun port changed

- Every helper call is isolated (spec, scenarios, classifier):
  `--setting-sources "" --strict-mcp-config`, run from the temp directory.
  Upstream inherited the interactive setup, where this repo's Stop hook
  replaces the model's answer (it broke the scraper pipeline's `claude -p`
  steps on 2026-07-24).
- The scenario agent gets the skill under test and nothing else. The
  skill's directory is copied to the sandbox's `.claude/skills/`, and the run
  uses `--setting-sources project --strict-mcp-config`: the sandbox's project
  skills plus Claude Code's built-ins, no user plugins (superpowers included),
  hooks or MCP servers. A `.claude/settings*.json` that `--fixtures` brings
  in is removed, so a copied repo's hooks do not run either. Upstream never
  put the skill in the sandbox, so a repo skill was measured on an agent that
  had never seen it.

## Limits

- The sandbox is a fresh repo with a local bare `origin` and a `gh` stub that
  fakes `pr create/view/list` and `repo view`; every other `gh` command
  (`pr checks`, `pr merge`) fails. Nothing reaches GitHub, so a report says
  nothing about a real PR, merge or CI run, and a skill whose steps need
  `gh pr merge` (dev-workflow) scores those steps against a failing command.
- The sandbox has none of this repo's files. A skill that runs
  `scripts/worktree.sh` or reads `CLAUDE.md` needs them passed with
  `--fixtures`, or the agent will fail on the missing file rather than on the
  skill.
- The scenarios and the classification are written by a model (haiku by
  default). Read the report's timelines before trusting a number.
- The sandbox isolates files, not the network or credentials: the scenario
  agent runs with your Claude login and can use Bash.
