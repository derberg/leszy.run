---
name: registration-operator
description: Use when the LeszyRun operator asks about online race registration (zapisy) for clubs: "who is on the waitlist", "which clubs have zapisy", "has <club> accepted the agreement", "are payout details in", "enable / switch on zapisy for <club>", "disable <club>", "new agreement version", "change a club's NIP / payout name", „kto czeka na zapisy", „lista oczekujących", „status zapisów klubów", „włącz zapisy klubowi", „wyłącz zapisy", „nowa wersja umowy organizatora", „zmiana NIP klubu". Covers the read-only status queries, the confirmed one-row enable/disable write with its admin_actions audit row, the PR procedure for a new organizer agreement version, and the by-hand correction of a club's locked payout identity (name, NIP, KRS).
---

# Registration operator

The operator runs these tasks from their own terminal against production
Supabase. Reads are free. Every write changes who can sell race entries and
take money, so it is one row, filtered by id, after an explicit "tak".

## This file is public

The repository is public. This file holds no secrets, no real club data, no
emails, no IP addresses and no Tailscale addresses, and nothing you add to it
may either. Every query below is a template: `<CLUB_ID>`, `<SLUG>` and the
like are filled in at run time, in the terminal, never in this file.

## Hard rules

1. To reach production, prefer the MCP supabase tools (`execute_sql` for
   the SQL below) when they are authenticated. Otherwise use PostgREST with
   curl, reading `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from the main
   checkout's `.env` at `/Users/derberg/Documents/GitHub/BeepBeep/.env`
   (worktrees have no `.env`; never copy or delete it):
   ```bash
   set -a; . /Users/derberg/Documents/GitHub/BeepBeep/.env; set +a
   AUTH=(-H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY")
   ```
   Never print, echo, log or write the key, and never paste its value into
   a command line, a script file or a file of any kind. Reference it only as
   `$SUPABASE_SERVICE_ROLE_KEY`.
2. Reads are GET only and need no confirmation.
3. Every write follows CLAUDE.md "Database write safety": state exactly
   which table, which row (by id), which column and which value change, state
   the impact, and wait for the operator's explicit yes ("tak"). One row per
   write, filtered by `id=eq.<id>`, never by slug or name.
4. Never DELETE from `clubs`, `registration_waitlist`,
   `organizer_agreements`, `club_payout_details`, `club_payout_history`,
   `registration_settings`, `organizer_actions` or `admin_actions`. They are
   history or evidence of a contract.
5. Never output a full IBAN, a NIP, a KRS, a postal address, a legal name
   from payout details, a personal email or an IP address. Identify people by
   `profiles.username` only. Do not select columns you must not show
   (`nip`, `krs`, `address`, `legal_name`, `ip`, `user_agent`,
   `profiles.email`, `club_payout_history.old`/`new`): a value never fetched
   cannot leak.
6. Never edit an `organizer_agreements` row. An acceptance is evidence of
   a signed contract. A new text gets a new version (task 5).

Columns used below, all checked against `supabase/migrations/`:
`20261029100000_registration_foundation.sql` (registration tables,
`clubs.registration_enabled`), `20261029100100_club_payout_rpc.sql`
(`save_club_payout`), `20260717062635_teams_clubs_phase_a.sql`
(`clubs.owner_id`, `clubs.slug`, `club_members`),
`20260723063325_club_lifecycle_and_slug_history.sql` (`club_members.left_at`,
status values), `20261107100000_partial_club_payout.sql` (payout columns
nullable, so details can be saved in parts), `20261124200000_agreement_updates.sql`
(`organizer_agreement_notices`) and the baseline `20260717053838_remote_schema.sql`
(`clubs.id/name`, `profiles.username`, `admin_actions`). If a migration later
changes one of them, re-check before running.

## 1. Waitlist (read-only)

Clubs that asked to be switched on and are not enabled yet, oldest first.
"Active members" counts `club_members.status = 'active'` (left and removed
members keep their row with status `left`/`removed`).

```sql
SELECT c.name, c.slug, w.created_at, p.username AS requested_by,
       (SELECT count(*) FROM club_members m
         WHERE m.club_id = c.id AND m.status = 'active') AS active_members
FROM registration_waitlist w
JOIN clubs c ON c.id = w.club_id
LEFT JOIN profiles p ON p.id = w.requested_by
WHERE c.registration_enabled = false
ORDER BY w.created_at;
```

```bash
curl -s "$SUPABASE_URL/rest/v1/registration_waitlist?select=created_at,clubs!inner(id,name,slug,registration_enabled,club_members(count)),profiles(username)&clubs.registration_enabled=is.false&clubs.club_members.status=eq.active&order=created_at.asc" "${AUTH[@]}"
```

`requested_by` is NULL when the requester deleted their account (FK
`ON DELETE SET NULL`); show "(konto usunięte)".

## 2. Registration status (read-only)

The current agreement version is the string in
`supabase/functions/_shared/organizer.js` (`ORGANIZER_AGREEMENT_VERSION`) on
`origin/main`. Read it from there each time; do not remember it:

```bash
git -C /Users/derberg/Documents/GitHub/BeepBeep show origin/main:supabase/functions/_shared/organizer.js | grep ORGANIZER_AGREEMENT_VERSION
```

Enabled clubs with their owner, latest accepted version and how far the payout
details go. They can be saved in parts: `identity_ready` (name, NIP and address)
is what a paid event needs to publish; a missing IBAN only blocks the payout.
The IBAN is masked in the query, so the full value never reaches the terminal:

```sql
SELECT c.id, c.name, c.slug, o.username AS owner,
       a.version AS latest_agreement, a.accepted_at,
       (d.club_id IS NOT NULL) AS has_payout,
       (d.legal_name IS NOT NULL AND d.nip IS NOT NULL AND d.address IS NOT NULL) AS identity_ready,
       CASE WHEN d.iban IS NULL THEN NULL
            WHEN length(regexp_replace(d.iban, '\s', '', 'g')) < 12 THEN '••••'
            ELSE left(regexp_replace(d.iban, '\s', '', 'g'), 4) || ' … ' ||
                 right(regexp_replace(d.iban, '\s', '', 'g'), 4) END AS iban_masked,
       d.updated_at AS payout_updated_at
FROM clubs c
LEFT JOIN profiles o ON o.id = c.owner_id
LEFT JOIN LATERAL (
  SELECT version, accepted_at FROM organizer_agreements
   WHERE club_id = c.id ORDER BY accepted_at DESC LIMIT 1) a ON true
LEFT JOIN club_payout_details d ON d.club_id = c.id
WHERE c.registration_enabled = true
ORDER BY c.name;
```

Compare `latest_agreement` with the current version and report "aktualna",
"zaktualizowana bez potwierdzenia (<version>)" or "brak". A club on an older
version HAS the agreement: a new version is an update with a notice e-mail and
never needs re-acceptance (agreement §13 ust. 6); nothing is blocked for it.
Whether the notice went out: `organizer_agreement_notices` (`club_id`,
`version`, `claimed_at`, `sent_at`; `sent_at` NULL after a claim means a failed
send, alerted as `email_failed` template `agreement_notice`, never resent: write
to that club by hand).

A stored value shorter than 12 characters prints only `••••`: first four plus
last four of a short string would show most of it.

With curl, PostgREST cannot mask, so the IBAN is masked by a filter before
anything is printed. Never run the payout GET without the filter:

```bash
curl -s "$SUPABASE_URL/rest/v1/clubs?select=id,name,slug,owner:profiles!clubs_owner_id_fkey(username)&registration_enabled=is.true&order=name" "${AUTH[@]}"
curl -s "$SUPABASE_URL/rest/v1/organizer_agreements?select=club_id,version,accepted_at&club_id=in.(<CLUB_IDS>)&order=accepted_at.desc" "${AUTH[@]}"
curl -s "$SUPABASE_URL/rest/v1/club_payout_details?select=club_id,iban,updated_at&club_id=in.(<CLUB_IDS>)" "${AUTH[@]}" \
  | python3 -c "import sys,json
for r in json.load(sys.stdin):
    i=''.join((r.pop('iban') or '').split()); r['iban_masked']=(f'{i[:4]} … {i[-4:]}' if len(i)>=12 else '••••') if i else None; print(r)"
```

Recent activity, with dates and action names only and no values:

```sql
SELECT a.created_at, a.action, p.username AS actor
FROM organizer_actions a LEFT JOIN profiles p ON p.id = a.actor_id
WHERE a.club_id = '<CLUB_ID>' ORDER BY a.created_at DESC LIMIT 20;

SELECT h.changed_at, p.username AS changed_by
FROM club_payout_history h LEFT JOIN profiles p ON p.id = h.changed_by
WHERE h.club_id = '<CLUB_ID>' ORDER BY h.changed_at DESC LIMIT 20;
```

```bash
curl -s "$SUPABASE_URL/rest/v1/organizer_actions?select=created_at,action,profiles(username)&club_id=eq.<CLUB_ID>&order=created_at.desc&limit=20" "${AUTH[@]}"
curl -s "$SUPABASE_URL/rest/v1/club_payout_history?select=changed_at,profiles(username)&club_id=eq.<CLUB_ID>&order=changed_at.desc&limit=20" "${AUTH[@]}"
```

Do not select `organizer_actions.payload`/`ip`/`user_agent` or
`club_payout_history.old`/`new`: they hold payout values and IP addresses.

## 3. Enable a club (write)

1. Resolve the club by slug (exact) or name (`ilike`), read-only:
   ```bash
   curl -s "$SUPABASE_URL/rest/v1/clubs?select=id,name,slug,registration_enabled,owner:profiles!clubs_owner_id_fkey(username)&slug=eq.<SLUG>" "${AUTH[@]}"
   curl -s "$SUPABASE_URL/rest/v1/clubs?select=id,name,slug,registration_enabled,owner:profiles!clubs_owner_id_fkey(username)&name=ilike.*<NAME_FRAGMENT>*" "${AUTH[@]}"
   ```
   More than one match: list them and ask which. Already enabled: say so and stop.
2. Resolve the operator to a profile id by asking for their username (do not
   print or store their email): `profiles?select=id,username&username=eq.<OPERATOR_USERNAME>`.
3. Show and ask: name, slug, owner username, then the exact change:
   > `clubs` id `<CLUB_ID>`: `registration_enabled` false → true, plus one
   > `admin_actions` row. Effect: the owner can accept the organizer agreement
   > and enter payout details. Reversible by task 4. Napisz „tak", aby włączyć.

   Anything other than an explicit "tak"/"yes" for this club is a no.
4. Write the one row, filtered by id. The response must contain exactly one row:
   ```bash
   curl -s -X PATCH "$SUPABASE_URL/rest/v1/clubs?id=eq.<CLUB_ID>&registration_enabled=is.false" "${AUTH[@]}" \
     -H "Content-Type: application/json" -H "Prefer: return=representation" \
     -d '{"registration_enabled": true}'
   ```
   SQL equivalent: `UPDATE clubs SET registration_enabled = true WHERE id = '<CLUB_ID>' AND registration_enabled = false RETURNING id, slug, registration_enabled;`

   If the response is `[]` (or the SQL returns no row), nothing changed: stop,
   write NO `admin_actions` row, re-read the club and report its current state.
   The audit row records a change that happened, never an attempt.
5. Write the audit row in `admin_actions` (columns: `admin_user_id`, `action`,
   `target_table`, `target_id`, `payload`, `ip_inet`, `user_agent`):
   ```bash
   curl -s -X POST "$SUPABASE_URL/rest/v1/admin_actions" "${AUTH[@]}" \
     -H "Content-Type: application/json" -H "Prefer: return=representation" \
     -d '{"admin_user_id": null, "action": "registration_enabled", "target_table": "clubs",
          "target_id": "<CLUB_ID>",
          "payload": {"slug": "<SLUG>", "operator_profile_id": "<OPERATOR_PROFILE_ID>", "via": "registration-operator skill"}}'
   ```
   `admin_user_id` stays NULL. Its foreign key points at `auth.users(id)`
   (baseline migration), and this app creates no `auth.users` rows, so a
   profile id there fails with 23503. Every existing `admin_actions` row has
   it NULL. The operator's profile id goes in `payload`. `ip_inet` and
   `user_agent` stay NULL: a terminal has neither, and IPs are never written
   by hand.
6. Read back `clubs?select=id,slug,registration_enabled&id=eq.<CLUB_ID>`
   and the newest `admin_actions` row for `target_id=eq.<CLUB_ID>`, and report
   both. The `registration_waitlist` row stays as history; never delete it.

## 4. Disable a club (write)

Same flow as task 3 (resolve, resolve operator, show, "tak", one row, audit,
read back), with these differences:

- Refuse first if the club owns any `registration_settings` row not in
  `draft`. Such a club has a published or closed sign-up, with runners and
  money behind it:
  ```bash
  curl -s "$SUPABASE_URL/rest/v1/registration_settings?select=event_id,state&club_id=eq.<CLUB_ID>&state=neq.draft" "${AUTH[@]}"
  ```
  Any row returned: stop, list the event ids and states, change nothing.
- Write `{"registration_enabled": false}` with filter
  `id=eq.<CLUB_ID>&registration_enabled=is.true`; SQL equivalent:
  `UPDATE clubs SET registration_enabled = false WHERE id = '<CLUB_ID>' AND registration_enabled = true RETURNING id, slug, registration_enabled;`.
  An empty response means nothing changed: stop, no `admin_actions` row.
- Audit `action` is `registration_disabled`.
- Effect to state: `accept-organizer-agreement`, `update-club-payout` and
  `get-club-payout` answer 404 to the club's owner (a caller with no role in
  the club still gets 403); its agreement rows and payout details stay
  untouched.

## 5. New organizer agreement version (a PR, not a DB write)

An agreement change is ALWAYS an update plus an information e-mail; it never
needs re-acceptance (owner decision 2026-11-25, agreement §13 ust. 6). The new
version applies from the day the e-mail goes out; a club that does not accept it
writes to lukasz@leszy.run within 7 days, then the agreement ends and its
published events run to the end on the old terms (handled by hand).

1. `scripts/worktree.sh new feature/organizer-agreement-<version>` and work
   only in the worktree (CLAUDE.md workflow).
2. Edit the text in `public/src/legal/organizerAgreement.js` and
   `docs/legal/zapisy/umowa-organizatora.md` (same wording). Set
   `version: '<NEW_VERSION>'` and the `(version …)` comment at the top of the
   first file, and the `**Wersja:**` line of the second, to the same string.
   No test checks the comment or the `**Wersja:**` line.
3. Set `ORGANIZER_AGREEMENT_VERSION = '<NEW_VERSION>'` in
   `supabase/functions/_shared/organizer.js`. The two strings must be
   identical; `public/tests/unit/agreementVersion.test.js` fails otherwise.
4. Rewrite `AGREEMENT_CHANGES` in the same file: the Polish list of what
   changed in this version. It is the body of the notice e-mail and of the
   club panel's strip; `tests/registration/unit/agreementNotices.test.js`
   fails on an empty list.
5. `npm run test:unit --workspace=public` and
   `node --test "tests/registration/unit/*.test.js"`, commit, push,
   `gh pr create --title "feat(registration): organizer agreement <NEW_VERSION>"`,
   `gh pr merge --squash` once checks pass (the `dual-review` skill runs before
   the PR: legal text needs two reviewers). The edge functions deploy from
   `main` via CI.
6. Nothing else to do. At the next `registration-jobs` run after the deploy
   (every 15 minutes), the step `agreement_notices` e-mails „Zaktualizowaliśmy umowę organizatora” to
   the active owner and admins of every enabled club whose newest accepted
   version is older, once per club and version (`organizer_agreement_notices`).
   A run claims at most 20 clubs, so a larger batch takes several runs.
   The panel shows those clubs a strip; the owner's „Rozumiem” records the new
   version as a new `organizer_agreements` row. Task 2 shows who is still
   „zaktualizowana bez potwierdzenia”, which is not a problem.

Never UPDATE or DELETE an `organizer_agreements` row to "move" a club to the
new version.

## 6. Correct a club's payout identity (write)

Once the name and the NIP are both saved, a club's `legal_name`, `nip` and
`krs` are locked in the app (`update-club-payout` answers 409
`identity_locked`). Until then a partial save is a draft and the owner can
still edit it. The three fields name the Organizer, the party to the
organizer agreement (§1 ust. 2). The owner writes
to lukasz@leszy.run instead. The IBAN and address stay editable by the owner.

1. Decide with the operator which case it is. A typo or a new legal name
   of the SAME entity (same NIP) is a correction: continue. A different NIP is
   a different entity, so a new contract: stop and tell the operator; that is
   not a data fix.
2. Confirm the request came from the club owner: the operator checks the
   sender against the owner's account themselves; never print `profiles.email`.
3. Say exactly what changes (club id, which of the three fields, "the
   value from the owner's e-mail"; never echo the values into this file or
   the transcript beyond what the operator already typed) and wait for "tak".
4. Write through `save_club_payout`, so the history row is appended in the
   same transaction. Keep the account and address from the stored row, never
   fetched into the terminal (MCP `execute_sql`):
   ```sql
   SELECT public.save_club_payout(d.club_id, '<OPERATOR_PROFILE_ID>'::uuid, c.name,
            jsonb_build_object('legal_name', '<NEW_NAME>', 'nip', d.nip, 'krs', d.krs,
                               'iban', d.iban, 'address', d.address)) IS NOT NULL AS saved
     FROM public.club_payout_details d JOIN public.clubs c ON c.id = d.club_id
    WHERE d.club_id = '<CLUB_ID>';
   ```
   Replace only the field being corrected (`'nip', '<NEW_NIP>'` with the 10
   digits, no dashes; `'krs', NULL` to clear it). Exactly one row, `saved = true`.
5. Write the audit row in `admin_actions` as in task 3, `"action": "payout_identity_corrected"`,
   `"target_table": "club_payout_details"`, payload with the field names only
   (`{"fields": ["legal_name"], …}`), never the values.
