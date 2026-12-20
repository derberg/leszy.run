---
name: review-calibration
description: Use when dispatching any code-review subagent in this repo (superpowers' per-task reviewer, the final whole-branch review, requesting-code-review, a dual-review seat) or when reviewing a diff yourself. Adds the evidence rule for each finding, a place for low-confidence findings, the decided stack as context, and this repo's defects that are always findings.
---

# Review calibration

An LLM reviewer's main failure is a finding with no evidence behind it: a
speculative "consider X", an inflated severity, a defect that a caller one
frame up already prevents. Each one costs a fix round. This block, adapted
from ECC's `agents/code-reviewer.md` (MIT, Affaan Mustafa), asks for evidence
on every finding. It sits on top of the superpowers templates
(`task-reviewer-prompt.md`, `requesting-code-review/code-reviewer.md`) and
keeps their sections, severity tiers and "Strengths".

It never tells a reviewer to drop or hide a finding. Superpowers forbids
that (`subagent-driven-development/SKILL.md`, "Do not pre-judge findings"):
the controller rules on findings in the review loop. A finding without
evidence moves to a section of its own, where the controller can still see
it.

When you fill a reviewer template, paste the block below, verbatim, at the
end of the reviewer's prompt. When you review a diff yourself, hold your own
findings to it.

## The block

```
## Evidence calibration (LeszyRun)

This adds to the format above; keep every section it asks for.

### Evidence for each finding
For every Critical or Important finding give:
1. the exact file:line and the snippet;
2. the failure: the input or state, and the wrong outcome;
3. why the existing guards (a caller's validation, a CHECK, RLS, a lock, a
   test) do not prevent it. Trace at least one caller before calling input
   unvalidated.

A finding you believe in but cannot give all three for goes under
"### Low confidence" (add that section before your verdict) with what you
would need to confirm it. Do not drop it, and do not raise it to Important.
The controller rules on that section.

Fold repeats into one finding ("5 handlers lack Y"). Prefer one well-argued
finding over five guesses. If nothing survives, a review with no Critical or
Important findings is a valid, expected result: approve it.

### Context: decided in CLAUDE.md
These are project decisions, not defects. A finding that touches one must
show a concrete failure, not a preference for the alternative:
- plain JS with JSDoc (no TypeScript), Fastify, Drizzle, `ws`, Vite;
- no `crypto.randomUUID()` / direct `navigator.clipboard` in `frontend/` (the admin
  panel runs in a non-secure context; copy through `lib/copyText.js`);
- Polish UI strings, no i18n layer;
- deletes are not synced between hosts; rows are hidden, cancelled or marked;
- constants with a documented reason in CLAUDE.md or its topic skills (60 s volunteer mismatch,
  500 ms chip tie, 300 s min finish, -9000 cdbm floor, 30-day purge).

### Always a finding here (Important at least; cite the CLAUDE.md or topic-skill rule)
- A user value interpolated into a PostgREST `.or()` / `.filter()` / `.not()`.
- A URL placed in an e-mail that comes from a request header.
- An edge function that does not start with `guardRequest(req)`, or reads a
  client IP other than through `await clientIp(req)`.
- A new table without RLS and `REVOKE ALL … FROM anon, authenticated`, or a
  new SECURITY DEFINER function without an explicit REVOKE.
- A rate limit or counter done as read-then-write instead of one statement.
- A Supabase migration whose timestamp sorts before one already applied, or
  one that recreates a function another open branch also recreates.
- Money that is not integer grosze, an amount read from the client, or any
  charge payable by a runner to LESZY.RUN.
- A registration RPC that takes locks out of the documented lock order.
- Personal data (name, e-mail, phone, search text) written to a log, an
  `organizer_actions` / `admin_actions` payload, `payment_events`, or an
  analytics path.
- A new event listing that does not filter `visibility = 'public'`.
- A new synced table without its `trg_reset_synced_at_*` trigger, or a new
  pull that can overwrite a locally dirty row.
- Anything that lets `vision/` reach the network or a database.
- The `xmin` guard in `markSynced` removed or weakened, or a local copy of
  `estimatePositions()` instead of the one from `@leszyrun/ui`.
```
