---
name: dual-review
description: Use before merging ANY branch, or publishing a legal text. Code and legal text need two fresh reviewers with one rubric who must both pass, documentation needs one, the generated calendar publish none. Blocking findings are fixed and re-reviewed without asking, at most three rounds, then the user decides. Covers the rubrics, the reviewer prompt and the `Review:` line the `review-gate` check reads.
---

# Dual review

One reviewer catches only what it happens to look at. So two reviewers that
cannot see each other's verdict, given the same rubric, must both pass before
code or legal text is merged. Adapted from ECC's
`santa-method` (MIT, Ronald Skelton / Affaan Mustafa).

It runs in addition to superpowers, never instead of any of its reviews:
the per-task reviews and the final whole-branch review (`final-review.md`:
plan alignment, the parked and deferred ledger lines, "Declined to judge")
all stay. Dual review is one more gate after them. On a branch that did not
go through superpowers, and for a legal text, it is the only review gate.

## How many reviewers

`scripts/review-gate.mjs` decides from the changed files:

| Changed files | Reviewers |
|---|---|
| code, configuration, workflows, migrations, anything not named below | 2 |
| `docs/legal/**`, `docs/gdpr/**` | 2 |
| only documentation: `*.md` anywhere (skills and `CLAUDE.md` included), images, PDF and text files under `docs/` | 1 |
| only `public/data-version.json` (the calendar publish) | 0 |

A mixed change takes the higher number. Deterministic checks (tests, lint,
build) run first; the review is for what they cannot see.

The pre-publish review agents of the calendar pipeline
(`backend/scripts/run-prepublish-review.js`) follow the same rule in a script
of their own: two reviewers with the script's prompt, one revision, and the
`Review:` line written before the merge.

## Which rubric

Code always gets "code". It also gets "money and access" when it touches:

- payments and money: `orders`, `order_lines`, `payment_attempts`, `refunds`,
  vouchers, extras, surcharges, transfers, teams, competition change, payout
  accounts; the edge functions `register-free`, `register-team`,
  `create-order`, `create-shop-order`, `withdraw-shop-order`, `pay-order`,
  `order-status`, `cancel-my-order`, `dpay-ipn`,
  `check-voucher`, `organizer-vouchers`, `organizer-refund`,
  `organizer-entry-action`, `my-entry-action`, `team-squad`,
  `transfer-invite`, `transfer-accept`, `registration-jobs`,
  `update-event-payout`, `update-club-payout`, `export-event-registrations`;
  everything in `supabase/functions/_shared/registration/` that computes or
  moves money or entries (`money.js`, `orderFlow.js`, `pricing.js`,
  `vouchers.js`, `transfers.js`, `refundNotice.js`, `refundedTotals.js`,
  `shop.js`, `shopMail.js`, `shopWithdrawal.js`, `competitionChange*.js`,
  `changeCompetitionFlow.js`); any migration that creates or recreates a
  registration RPC;
- access and personal data: RLS, GRANT / REVOKE, SECURITY DEFINER functions,
  `export-my-data`, `delete-my-account`, the purge jobs.

It also gets "legal and GDPR text" when it touches `public/src/legal/*`
(organizer agreement, runner data information), the legal pages
`public/src/pages/{Regulamin,PolitykaPrywatnosci,PrivacyPolicy,Reklamacje,PodmiotyPrzetwarzajace}.jsx`,
`public/src/lib/policyVersion.js`, `docs/legal/**`, `docs/gdpr/**`, or any
agreement or policy version. A change to those texts alone gets only this rubric.

Documentation gets "documentation".

## Procedure

1. Pick the rubrics (a branch can need several) and copy them verbatim. Add
   the branch's own binding requirements from its spec or plan ("Global
   Constraints") under them.
2. Commit, then dispatch the reviewers in one message, in parallel, with
   identical prompts (template below): two, or one for documentation. Use
   `general-purpose` subagents, set the model explicitly to the most capable
   one, and give each the same inputs: what was required (the spec, the plan
   or the user's request), the rubrics, and the diff (`git diff <base>..<head>` written
   to a file) or the full text. For code, append the block from the
   `review-calibration` skill: BLOCKING means a Critical or Important finding
   under it, and its "Low confidence" items go to NON-BLOCKING. Never pass
   one reviewer's output to the other, and never include your own assessment.
3. Gate: every reviewer says `PASS` → done; record it (below). Otherwise
   merge the lists of blocking issues, de-duplicate them, and treat every
   issue a reviewer raised as real unless you can show it is wrong from the code or text (then say why
   in the ledger). One reviewer missing an issue the other found is the blind
   spot this exists to catch, not a tie.
4. Fix only the flagged issues (a fix subagent, or yourself for a text),
   with the instruction "fix only these issues; no refactors, no unrequested
   changes", and re-run the tests. Do this without asking the user.
5. Commit, and re-review with the same number of fresh reviewers, never the
   previous ones, and never tell them it is a second round.
6. After three rounds without a pass, stop and bring the user the open
   issues, each in the reviewers' own words. For a legal text, show the
   disputed sentences as a table: current wording, proposed wording.

## Record the result

Put one line in the PR body, on its own, with the full sha of the commit that
passed (`git rev-parse HEAD`):

```
Review: dual pass, round 1, <sha>
Review: single pass, round 1, <sha>
Review: waived by the user, <sha>
```

- Write it only for a review that ran on that commit. `waived` is only for a
  merge the user explicitly asked for without a pass.
- A later commit needs a new review and a new line. The one exception is a
  rebase or a merge of `main` that needed no conflict resolution and left
  your own diff unchanged (`git range-diff` shows only `=`): update the sha.
- `gh pr edit <n> --body` replaces the whole body, so send the full text.

## Why a full re-review

This loop deliberately differs from the superpowers final review's "one fix
wave, one scoped re-review, then rulings": a full fresh re-review pays for
itself, and an issue still open after three rounds
is the user's decision, not a ruling the controller makes. Issues you
rejected as wrong in step 3 go into the finish step's "Rulings I made" list.

## Reviewer prompt

```
You are an independent reviewer. You have not seen any other review of this
change, and no other reviewer will see yours. Check every rubric line
against the change itself; a line passes only on evidence you found, and a
clean change passes.

## What was required
[spec / plan excerpt, or "the text must say: …"]

## Rubric
[the domain rubric, verbatim, plus the branch's binding requirements]

## Under review
[path to the diff file, or the full text]

You do not dispatch subagents. Read-only: do not change files or git state.

For each rubric line answer PASS, FAIL (cite file:line or the sentence, and
the concrete failure) or N/A. Then:

VERDICT: PASS | FAIL
BLOCKING: [each FAIL that must be fixed before this ships]
NON-BLOCKING: [suggestions, at most five]

VERDICT is PASS only when nothing is blocking.
```

## Rubric: code

- The change does what was required for every way the code can be reached,
  error, empty-input and interrupt paths included.
- Every caller and consumer of what changed (signatures, exit codes, response
  shapes, columns, files other steps read) still works.
- No error is swallowed or masked, and a failure half way leaves no state
  half-changed and no resource held.
- The tests fail without the change and cover the failure paths, not only the
  clean run.
- It is safe to run twice, and next to whatever realistically runs at the
  same time (the daily pipeline, another session, a retry).
- Nothing unrelated changed, and the docs, skills and `CLAUDE.md` lines that
  describe the changed behaviour are still true.
- No secret or personal data is logged or committed (the repository is
  public), and no rule in `CLAUDE.md` or its topic skills is broken.

## Rubric: documentation

- Every path, command, flag, name, number and described behaviour matches the
  code on this branch. Quote the code for each claim you check.
- Commands work as written, from the directory the text says.
- Nothing contradicts `CLAUDE.md`, another skill or another document.
- An instruction for an agent says when it applies and what to do, and can be
  read only one way.
- No secret or personal data (the repository is public).

## Rubric: money and access

- Amounts are integer grosze end to end; no amount is taken from the client;
  `orders_amounts_add_up_check` still holds; nothing is payable by a runner to
  LESZY.RUN.
- Every RPC takes its locks as a prefix of the documented lock order (the `race-registration`
  skill, `pricing-vouchers-transfers.md`, "Lock order") and never takes an earlier lock after a later one.
- A slot, voucher use or stock unit is claimed and released only where the
  rules say (P3-R15: an unpaid order holds no slot; the voucher invariant
  `used` = live registrations holding it).
- At most one dpay call per refund (claimed first); an unknown outcome is never
  retried or read as "nothing moved"; a 500 is never returned after money
  moved; every runner e-mail is claimed before it is sent.
- A function recreated by a migration was rebuilt from its newest body on
  `main`, and no other open worktree recreates it.
- New tables and functions: RLS on, `REVOKE … FROM anon, authenticated`,
  service_role only unless a grant is intended and stated; migration timestamp
  later than the last applied.
- Personal data: nothing personal in logs, audit payloads or `payment_events`;
  `export-my-data` and `delete-my-account` cover every new personal column;
  a partner, voucher note or hidden detail never reaches a runner.
- Every new scenario has a row in `docs/registration/scenario-matrix.md`
  naming its passing test, and that test exists.

## Rubric: legal and GDPR text

- Every factual statement about the system matches the code and the topic skills (`gdpr-data-rights`, `race-registration`, `supabase-sync`):
  what is stored, for how long, who sees it, what is purged when. Quote the
  code or the skill or CLAUDE.md line for each claim you check.
- The legal basis named for each processing matches the ROPA and DPIA
  (contract performance, not consent, where the ROPA, `gdpr-data-rights` or
  `vision-bib-recognition` says so).
- No outcome is promised that the system does not deliver (e.g. a
  cancellation alert, an automatic refund that is manual).
- No contradiction with the other legal documents or between sections.
- The version constants are bumped in every place that holds them, and the
  test that compares them passes.
- Polish text: correct diacritics, the brand written LESZY.RUN, the contact
  address lukasz@leszy.run.
