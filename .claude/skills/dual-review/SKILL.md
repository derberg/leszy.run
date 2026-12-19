---
name: dual-review
description: Use before merging a branch, or publishing a text, that touches runners' money or legal and GDPR wording — payment, refund, order, transfer or competition-change code and RPCs, registration migrations, RLS and grants, export-my-data / delete-my-account, the regulamin, privacy policy, runner data information or organizer agreement. Two fresh reviewers with one rubric must both pass; fix and re-review at most three rounds, then the user decides.
---

# Dual review

One reviewer shares blind spots with nobody, but it also catches what it
happens to look at. On the changes where a miss costs a runner money or puts
a wrong sentence into a signed document, two reviewers that cannot see each
other's verdict, given the same rubric, must both pass. Adapted from ECC's
`santa-method` (MIT, Ronald Skelton / Affaan Mustafa).

It runs **in addition to** superpowers, never instead of any of its reviews:
the per-task reviews and the final whole-branch review (`final-review.md`:
plan alignment, the parked and deferred ledger lines, "Declined to judge")
all stay. Dual review is one more gate after the final review for a branch in
scope, and the only review gate for a legal text before it is published.
It audits the rubric, so it never stands in for the final review's look at
the whole branch.

## In scope

Run it when the branch or text touches any of:

- payments and money: `orders`, `order_lines`, `payment_attempts`, `refunds`,
  vouchers, extras, surcharges, transfers, teams, competition change, payout
  accounts; the edge functions `register-free`, `register-team`,
  `create-order`, `pay-order`, `order-status`, `cancel-my-order`, `dpay-ipn`,
  `check-voucher`, `organizer-vouchers`, `organizer-refund`,
  `organizer-entry-action`, `my-entry-action`, `team-squad`,
  `transfer-invite`, `transfer-accept`, `registration-jobs`,
  `update-event-payout`, `update-club-payout`, `export-event-registrations`;
  everything in `supabase/functions/_shared/registration/` that computes or
  moves money or entries (`money.js`, `orderFlow.js`, `pricing.js`,
  `vouchers.js`, `transfers.js`, `refundNotice.js`, `competitionChange*.js`,
  `changeCompetitionFlow.js`); any migration that creates or recreates a
  registration RPC;
- access and personal data: RLS, GRANT / REVOKE, SECURITY DEFINER functions,
  `export-my-data`, `delete-my-account`, the purge jobs;
- legal text: `public/src/legal/*` (organizer agreement, runner data
  information), the legal pages `public/src/pages/{Regulamin,PolitykaPrywatnosci,PrivacyPolicy,Reklamacje,PodmiotyPrzetwarzajace}.jsx`,
  `public/src/lib/policyVersion.js`, `docs/legal/**`, `docs/gdpr/**`, and any
  agreement or policy version bump.

Out of scope: everything else, including tests-only and docs-only changes
outside the paths above. Deterministic checks (tests, lint, build) run first;
dual review is for what they cannot see.

## Procedure

1. **Pick the rubric** below for the domain (a branch can need both). Copy it
   verbatim; add the branch's own binding requirements from its spec or plan
   ("Global Constraints") under it.
2. **Dispatch two reviewers in one message**, in parallel, with identical
   prompts (template below). Use `general-purpose` subagents, set the model
   explicitly to the most capable one, and give each the same inputs: the
   spec or plan, the rubric, and the diff (`git diff <base>..<head>` written
   to a file) or the full text. For code, append the block from the
   `review-calibration` skill: BLOCKING means a Critical or Important finding
   under it, and its "Low confidence" items go to NON-BLOCKING. Never pass
   one reviewer's output to the other, and never include your own assessment.
3. **Gate.** Both `PASS` → done; record it in the plan ledger or PR body
   ("dual review: pass, round N"). Otherwise merge the two lists of blocking
   issues, de-duplicate them, and treat every issue either reviewer raised as
   real unless you can show it is wrong from the code or text (then say why
   in the ledger). One reviewer missing an issue the other found is the blind
   spot this exists to catch, not a tie.
4. **Fix only the flagged issues** (a fix subagent, or yourself for a text),
   with the instruction "fix only these issues; no refactors, no unrequested
   changes", and re-run the tests.
5. **Re-review with two fresh reviewers**, never the previous ones, and never
   tell them it is a second round.
6. **After three rounds without a double pass, stop** and bring the user the
   open issues, each with both reviewers' words. For a legal text, show the
   disputed sentences as a table: current wording, proposed wording.

This loop deliberately differs from the superpowers final review's "one fix
wave, one scoped re-review, then rulings": on money and legal text a full
fresh re-review is worth its cost, and an issue still open after three rounds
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
