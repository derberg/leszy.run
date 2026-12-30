---
name: gdpr-data-rights
description: "Use before changing anything that stores, exports or deletes personal data: `export-my-data`, `delete-my-account`, retention purges (`purge_registration_contact_data`, `purge-auth-tables`, gate_events 90 days, camera evidence 30 days), username rules, consent log, `admin_actions` / `organizer_actions` / `club_membership_log` audit tables. Any new table or column with a person's data must be covered here."
---

# GDPR data subject rights, retention and audit logs

What the data subject rights endpoints, retention purges and audit logs must do. A new table or column that holds a person's data goes into both endpoints and into the retention rules below.

## Export: `export-my-data`

`POST /functions/v1/export-my-data` returns a JSON export of the person's data (Art. 15/20). It covers:

- the profile, badges, consent log, favourites and contributions;
- `marketing_consents`: every answer about marketing e-mails as `{ decision, text_version, text, source, created_at }`, oldest first;
- club membership, `club_membership_log` and the clubs they own;
- race entries: `participants` matched by e-mail. These are the same rows `delete-my-account` anonymises, so the system already treats them as this person's data;
- club invitations addressed to them;
- the `organizer` block (see "Audit logs" below).

Teams: a captain also gets `teams` (name, competition, event, size, status), and every member gets `team_name` on their own registration. Another adult's entry in the team is that adult's data and is never in the captain's export.

Race registrations: `registrations` matched by `profile_id` or e-mail, with their `consent_acceptances`, and `registrations_as_guardian` (rows where the person is the guardian of a minor). Each entry also carries:

- `registered_by: { name }` on an entry somebody else made for the person (an added adult, Plan 4). The name follows the consent e-mail's rule (`_shared/registration/registeredBy.js`), and the first match wins:
  1. the organizer's club, for an entry an organizer transfer created;
  2. the name the buyer typed on the order;
  3. without such a name (a free group has no order): the buyer's own entry in the event, then the guardian name their children carry, then their display name.

  It is never the buyer's account id or address.
- `consent_request`: the sent, e-mailed, reminded, used and expiry dates, never `token_hash`.

Entries the person made for other adults are those adults' data and stay out. The order's lines name them by id only.

Orders: `orders` (by `buyer_profile_id` or `buyer_email`) come with every amount and `paid_offline` (marked „opłacone poza systemem”; the club's `offline_note` is never exported), their `order_lines`, `payment_attempts` (ids, dpay transaction ids, statuses), `refunds` and the `operator_alerts` raised about them. `payment_events` is left out: it holds the same ids and amounts, and the payer only as a SHA-256.

Gift vouchers: every exported order carries `voucher` (null unless `kind = 'voucher'`): `{ competition, code, valid_until, status, occasion, dedication, from }` (code, validity and status null before payment; status by `giftVoucherStatus`, „zwrócony” once accepted refunds reach the voucher line) and `acceptances`, its `order_acceptances` rows `{ kind, text_version, detail, accepted_at, ip, user_agent }` (the buyer's own ip/ua, ids stripped; empty for other orders). A voucher order never lists its event in `my-registrations`; a paid one is in its `vouchers` („Kupione vouchery”, the buyer's own session only, without occasion, dedication or „Od kogo”). An entry the person registered with somebody else's gift code is theirs as any entry; the voucher's buyer is never named in it.

Extras shop orders: every exported order also carries `shop` (null unless `kind = 'shop'`): `{ items: [{ name, variant, qty, amount, refunded }], withdrawals: [{ withdrawn_at, name, email, items: [{ name, variant, qty, amount }] }] }`; `withdrawals` are the buyer's statements of withdrawal (`shop_withdrawals`). A receipt of somebody else's statement sent to this person's address is in the top-level `shop_withdrawal_receipts`: `[{ email, withdrawn_at }]`, nothing of the other buyer. Its `acceptances` are `service_regulamin` and one or more `pickup_only` (one more for each time the buyer accepted a changed pickup before paying), whose `detail` is the pickup the buyer accepted. `my-registrations` lists shop orders, unpaid and paid, in `purchases`, never as an event with entries.

Transfers (Plan 7): `sent` lists every transfer of an entry the person held and every invite they sent (kind, status, dates, event). It has `to_email` only for an invite they typed, never an organizer transfer's recipient (ruling N-1). `received` lists every invite to their address and every package they took, with `from_name` (the sender's first name, or the club for an organizer transfer) as the source of their address. It has `to_email` only when that is their own address, because a forwarded link's invited address is somebody else's. The token hash, a partner and a voucher are never exported.

Payouts: a club owner's `organizer.event_payout_changes` lists the `event_payout_history` rows they wrote. The current `event_payout_details` row is the club's, not the person's, so it is not exported. A natural-person recipient without an account is answered by hand.

`registration_changes` (competition change and runner self-service): each row about the person's entry, their child's, or one they made, as `{ registration_id (null when it is not theirs or their child's), kind, fields, from_competition, to_competition (names), grosze, by_you, event_name, event_date, created_at }`. It never has `actor_profile_id` or a value. A surcharge order shows among the orders with `kind: 'surcharge'` and `surcharge: { registration_id, from_competition, to_competition }`.

`organizer_messages_received` holds each message an organizer wrote to this one person („Napisz do zawodnika”). The export finds it by the registration id in `organizer_messages.filter`, and a child's entry counts as the guardian's, since the guardian received the message. Each message has the event, subject, body and sent date, with `from: 'Organizator wydarzenia'` and never `sent_by`. A bulk message is stored per event, never per recipient, so it is in nobody's export.

`email_delivery` lists what SendGrid reported about mail sent to the person (`email_delivery_events`). A row is theirs when its `address_sha256` matches one of these:

- the address the named entry holds for that role: the entry's `email` for runner, captain, holder and sender, its `guardian_email` for guardian, never a `buyer` copy;
- the hash of their current address (mail to them as payer or guardian).

The rule is the address, never a list of kinds. A mail tagged with their entry but sent to somebody else belongs to that person: a buyer copy, a transfer invite, „Jesteś na liście” to the new holder. Each SendGrid event gives one `{ kind, outcome, at }`. It never gives the reason (SendGrid's text can quote an address), the hash, an entry id or a SendGrid id.

## Erasure: `delete-my-account`

`POST /functions/v1/delete-my-account` is a two-step soft delete (Art. 17). `request` e-mails a 6-digit code that is valid for 10 minutes, and `confirm` checks it (3 attempts). Both steps answer 409 while the person owns a club: they must transfer ownership or delete the club first.

Account and login:

- It erases the profile's PII and anonymises the `participants` rows with their address („Uczestnik anonimowy”, phone and e-mail nulled).
- It deletes the favourites and the `club_members` and `club_membership_log` rows.
- It revokes every `auth_sessions` row. A soft delete fires no FK cascade, so without this the browser that just deleted the account kept a valid 90-day cookie and could write the erased fields back. It also deletes the address's outstanding `auth_codes`.
- It withdraws a given marketing e-mail consent (`withdrawn` / `account_deleted`) before the profile is soft-deleted, because `record_marketing_consent` refuses a deleted profile. The `marketing_consents` rows stay as evidence of the consent. A failure is logged and does not stop the deletion.
- It nulls `ip_inet` and `user_agent` on their `consent_log` rows, which stay.
- It retires the address in `deleted_email_hashes`, as a SHA-256, never the plaintext. `auth-request-code` and `auth-verify-code` refuse a retired address (`_shared/requestCode.js`, `_shared/verifyCode.js`), which is what makes "email is NOT released after deletion" true. This used to rest on a `supabase.auth.admin` ban, which could never work: this app creates no `auth.users` rows (`auth-verify-code` mints a profile with `crypto.randomUUID()`), so the ban failed and the error was swallowed.

Race registrations:

- It anonymises the person's `registrations` (by profile or address). The slot stays taken, so `taken` never drops.
- A captain's teams stay and get a neutral name (`anonymise_team_names`).
- On rows where they are the guardian it clears the guardian fields. The child's entry stays: `guardian_name` becomes „Usunięte konto” and `guardian_removed_at` is stamped, which is what the organizer's „kontakt opiekuna usunięty” reads. The child's `phone`, on the entry and its participant, is nulled when it is one of the guardian's own numbers, because the group form prefills it from the guardian's.
- It deletes the `consent_requests` of the registrations it anonymises. The FK is `ON DELETE RESTRICT`, so they must go before any of those registrations could be deleted.
- It nulls `registered_by_profile_id` on every entry they made for somebody else. A soft delete fires no FK, so `ON DELETE SET NULL` never runs.
- It nulls `ip` and `user_agent` on the `consent_acceptances` of their registrations and on those they gave.

Package transfers (`forget_transfer_parties`, Plan 7):

- As sender: the open invites of every entry it anonymises, and the open invites they sent, are cancelled, so the link dies. Each invited address gets „Zaproszenie cofnięte” once (claimed on `cancel_emailed_at`), naming nobody, and a failed send never stops the deletion.
- As recipient: the open invites to their address are cancelled, then `transfers.to_email` is nulled on every row addressed to them. The rows stay.

Orders: a pending order is cancelled first (`cancel_order`, reason `account_deleted`), so a checkout tab still open cannot confirm an anonymised entry (a shop order whose cancel failed is refunded by its payment: `registration_confirm_shop`). Orders keep amounts, statuses, transaction ids, attempts and refunds (accounting, Art. 17(3)(b)). They lose `buyer_email`, `buyer_name` and the club's `offline_note`, which may name them, and a voucher order also loses `gift_dedication` and `gift_from` (`gift_occasion` stays); its `order_acceptances` rows stay with `ip` and `user_agent` nulled. An unused gift voucher stays valid (the code is a bearer right; its row and held place are untouched), but no confirmation or reminder reaches the erased address (the claims skip a null `buyer_email`). A paid extras shop order keeps its lines: the club still hands the goods out and can refund them until race day, and no e-mail is attempted. An unpaid one is cancelled and its pieces return to stock. The `operator_alerts` about those orders go through `redactDpay`, which drops e-mail keys and masks any address in their text. The statements of withdrawal of a shop order (`shop_withdrawals`) stay, with their products and date, and lose `name` and `email`; a receipt address equal to the account's on somebody else's statement is erased too. The purges never touch them: they belong to a paid order.

Other rows:

- It nulls `registration_changes.actor_profile_id` on every row they wrote, because a soft delete fires no FK. The row stays: it holds field names, competitions and an amount, never a value.
- It deletes the `organizer_messages` written to them alone (`filter.kind = 'single'` on their entry, or on the entry of a child they are guardian of, read before the guardian fields are cleared). The whole row goes, because a body left behind can still name them. `message_sent` in `organizer_actions` stays as the club's record (ids and a count, no text, pointing at an anonymised entry), and bulk messages stay.
- It deletes the `email_delivery_events` rows of the entries it anonymises (before anonymising them) and every row whose `address_sha256` is the person's address (mail to them as payer or guardian on somebody else's entry).
- It leaves contributions as they are: `calendar_event_reports`, `website_feedback` and the `calendar_events` they submitted (`submitted_by`). Their `user_id` / `submitted_by` points to the anonymised profile, and the text they typed stays as part of the community archive. `export-my-data` returns all three under `contributions`.
- Organizer records: see "Audit logs" below.

## Username

A username is claimed once, at onboarding, and cannot be changed (`_shared/usernameChange.js`; `update-profile` answers 409). There is no rename and no redirect. `/u/<username>` is a public page that other pages link to, and no history table stands behind it. A club slug is different: former slugs are parked in `club_slug_history` and keep redirecting. A rename would break every inbound link and free the old handle for somebody else to claim. Someone who needs a change writes in, and it is done by hand.

## Consent log

Every accept or reject choice on the cookie banner is stored in the browser (`localStorage`: decision, timestamp, `policyVersion`, `userAgent`). For a logged-in user it also goes to the `consent_log` table through the `log-consent` edge function: decision, `kind`, policy version, IP, user agent. Finishing the first-login screen (`Onboarding.jsx`) logs an acceptance the same way. `kind` tells the two apart: `terms` = the regulamin and privacy policy at first login, `cookies` = the banner, NULL = sent by a page older than the column.

- `user_id` references `profiles` (`20261230110000_consent_log_profiles_and_kind.sql`). Before that it referenced `auth.users`, where this app has no rows, so every insert failed: the log holds nothing from before that migration.
- `public/src/lib/logConsent.js` retries a failure once, then only warns in the console; nobody waits for it. 401 (not logged in) is not a failure.
- `export-my-data` returns the rows. `delete-my-account` keeps them and nulls `ip_inet` and `user_agent`.

## Marketing e-mail consent

`marketing_consents` (`20261230100000_marketing_consents.sql`, source list widened in `20261230120000_marketing_consents_profile_source.sql`) is an append-only log per profile: decision, source, and the exact text and its version. The newest row is the current state, and no row means the person never answered. The service role holds only SELECT and INSERT.

- Text: `supabase/functions/_shared/marketingConsentText.js`, shared by the public app and the functions: a question on the cards (`registration`, `profile`), a label at the checkboxes (`onboarding`, `settings`), one body under both, and on the cards a note that the weekly digest is something else. `marketingConsentFullText(source)` is what gets filed, so a row holds the words that place showed. Any change to the question, the label, the body or the note needs a new `MARKETING_CONSENT_VERSION`. The function files its own text, never the client's, and answers 409 to a grant from a page that shows an older version. „Nie, dziękuję” from such a page withdraws an existing consent and otherwise files nothing.
- Writes go only through `record_marketing_consent()`, which locks the profile row. A repeat adds no row, except a grant of another text version. `declined` after `granted` is stored as `withdrawn`. A `withdrawn` row copies the version and text of the grant it ends, never the current text.
- The person answers through the `marketing-consent` function (session). The unsubscribe link of a marketing e-mail goes to `marketing-unsubscribe` (no login, HMAC token from `_shared/marketingUnsubscribe.js`). A weekly digest token does not work there, nor the reverse.
- The public app asks in five places through `public/src/lib/marketingConsent.js`: an optional, never pre-ticked box at first login (`Onboarding.jsx`; shown only while the state is `none`, unticked files nothing), `MarketingConsentCard` on „Zapisano” and on the order page of a paid registration (`Zamowienie.jsx`; not while pending, ended or refunded, nor for a voucher or a surcharge), the same card below the header of every profile section but the settings (`Profil.jsx`), all three only while the state is `none`, and the checkbox in `profil/Ustawienia.jsx`. `MarketingConsentText.jsx` keeps the full text on the screen beside each. Somebody who leaves the first-login box unticked gets no card until the next page load (`pauseMarketingCard`, in memory). The withdrawal link opens `/wypisz-marketing`, on the layout it shares with the digest page (`UnsubscribePage.jsx`).
- `/zgoda-maile` (`ZgodaMaile.jsx`) is the link to share when asking people for the consent: login first if needed, then the profile with the card, or the settings for a person who has already answered.
- No marketing e-mail is sent yet. Whatever sends one:
  - takes its addresses only from `marketing_consent_recipients()` (last answer `granted`, live account, non-blank address), read in pages of 1000. Its `text_version` is that of the grant in force: a person who agreed to an older text gets only what that text covers;
  - puts the withdrawal link and the one-click headers in every message (`marketingUnsubscribeUrls`, `listUnsubscribeHeaders`);
  - calls `sendEmail` with `noTracking: true`: the consent covers no open or click tracking.
- The text since version `2026-12-31` names only „ofertach od LESZY.RUN”; partner offers are spelled out only in policy §3. Do not send a partner's offer on the strength of it until open point 9 in `docs/legal/zapisy/zmiany-polityki-prywatnosci.md` is settled or a new version names them.
- `marketing_consents` has no purge yet. ROPA section 18 keeps the rows as evidence for the limitation period after a withdrawal or an account deletion, so a purge must be built before the first such period ends.

## Retention

### Scheduler container (cron jobs)

The Orca automation "LeszyRun: daily backup" (11:00, on the Mac) also runs these three purges natively, through `scripts/daily-purge.sh` (`backend/scripts/lib/dailyPurge.js`), after the backup. It deletes nothing when today's backup did not complete, runs the remaining purges after one fails, and e-mails a failure to `PIPELINE_ALERT_EMAIL`. It is replacing the scheduler container; until that is removed both run, which is harmless because every purge is idempotent.

The scheduler container runs these crons in Europe/Warsaw time, on the host that runs it through `docker compose`. The Pi deployment in `deploy/pi/` has no scheduler. The 03:00 and 03:20 jobs act on that host's local database. The 03:40 job acts on Supabase.

- 03:00: `backend/scripts/purge-rfid-logs.js` deletes the `gate_events` and `gate_crossings` of race runs finished or cancelled more than 90 days ago, in the local database only. The sync worker also pushes `gate_crossings` to Supabase; the pg_cron job `purge-gate-crossings` below deletes that copy.
- 03:20: `backend/scripts/purge-vision-evidence.js --apply` deletes the camera frames and crops of sessions started more than 30 days ago (`VISION_RETENTION_DAYS`), then their `vision_sessions` rows (sightings go by cascade). The one-shot container mounts none of the frame directories, so it skips every session whose frames it cannot reach and exits 1, which e-mails a failure. Run the script on the machine where the frames are.
- 03:40: `backend/scripts/purge-auth-tables.js --apply` deletes, in Supabase, `auth_sessions` more than 7 days past expiry, `auth_codes` more than a day past expiry, `otp_throttle` windows older than a day and `pin_attempts` (wrong event PINs) older than a day. Before this job nothing deleted them, so every session token and code hash ever issued piled up, and `auth_sessions` rows carry the plaintext e-mail of accounts since deleted. Run it by hand without `--apply` to see the counts.

### Supabase (pg_cron)

Registration contact data: the job `purge-registration-contact` runs `purge_registration_contact_data()` at 01:30 UTC (02:30 Warsaw in winter, 03:30 in summer). For events whose Warsaw event date is at least 30 days past, it:

- nulls the registration phone and ICE (emergency contact) data and `guardian_name` / `guardian_email` (keeping `guardian_profile_id` and `guardian_removed_at`), and `participants.phone` for registration participants;
- replaces each `teams.name` with a neutral name;
- marks open package transfer invites expired and nulls `transfers.to_email` on every transfer of the event (Plan 7);
- deletes the event's `email_delivery_events` rows (what SendGrid reported about its mail);
- nulls `gift_dedication` and `gift_from` on the event's voucher orders (`gift_occasion`, the buyer fields, the acceptances and the voucher stay with the payment record).

After the night's run Supabase holds no such phone. A timing host's copy can outlive it:

- configSync carries the null to every host row that is clean (`synced_at` set).
- A host row that is dirty when the job runs (an operator edited that participant) is not overwritten. Its next push sends the old phone back to Supabase, where it stays until the next night's run nulls it again.
- A host that is offline or has sync disabled keeps its copy indefinitely.

So once the event is 30 days past, the operator runs `cd backend && node --env-file=../.env scripts/purge-registration-contact.js` on each host (dry run by default, `--apply` writes). It nulls the phone on that host, clean or dirty, and the push then sends the null.

Host team names: the job `purge-host-team-names` (01:40 UTC, `purge_host_team_names()`) replaces a `host_teams.name` with `team_neutral_name()` once the event's Warsaw day (`registration_settings.event_date`, else an ISO `events.date`) is at least 30 days past. configSync carries it to clean host rows, and the same host script replaces it on the host (dirty or offline rows).

Gate crossings: the job `purge-gate-crossings` (01:50 UTC, `purge_gate_crossings()`) deletes the Supabase copy of `gate_crossings` with the same rule as the local script: race runs finished or cancelled with `finished_at` more than 90 days ago. `results` stays. Hosts never push a purged row again, because `gate_crossings` has no `synced_at` reset trigger. The Pi hosts keep their local copy until someone runs `purge-rfid-logs.js` there by hand.

Expired and cancelled orders: the job `registration-purge-expired` (01:45 UTC, `purge_expired_registrations()`, D3-8 / P3-R12) handles orders that expired unpaid or were cancelled more than 30 days ago. It anonymises their registrations: personal fields, `profile_id` and guardian, and their acceptances lose `ip`/`user_agent`. It gives a captain's team a neutral name. When no money ever moved, it also nulls `buyer_email` and `buyer_name` on the order. On a voucher order it nulls `gift_dedication` and `gift_from` whether or not money moved (no voucher was issued, so the free text has no purpose; `gift_occasion` stays; security review L3, `20261221233500`), instead of keeping them until the event-date purge. The `order_acceptances` of those orders (voucher and shop orders included) lose `ip` and `user_agent`; the rows stay. A paid order's acceptances keep them with the order (evidence of the gift voucher's no-refund term and of the shop's pickup-only term) until `delete-my-account`.

Payment records (`orders` with money moved, `payment_attempts`, `payment_events`, `refunds`) are kept 5 years from the end of the calendar year of the payment (tax law), also after the buyer deletes their account. Nothing purges them yet, and that purge must be built before the first records reach that age.

The other registration jobs (`registration-expire-orders`, `registration-release-orphan-orders`, `registration-jobs`) delete nothing. These three and `registration-purge-expired` stamp `registration_job_heartbeats`, and the `registration-watchdog` edge function (pg_cron, hourly; a daily GitHub Actions run checks the watchdog itself) e-mails the operator when one stops. The purges `purge-registration-contact`, `purge-host-team-names` and `purge-gate-crossings` stamp no heartbeat. There are no other automatic retention purges.

## Audit logs

`admin_actions`: every admin write (calendar event approval, club merge, contribution review and so on) is logged by `logAdminAction` (`supabase/functions/_shared/admin-audit.js`, `backend/src/lib/adminAudit.js`) with `admin_user_id`, `action`, `target_table`, `target_id`, `payload`, `ip_inet` and `user_agent`. `admin_user_id` is always NULL: its foreign key points at `auth.users(id)`, and this app creates no `auth.users` rows, so a profile id there fails with 23503 and the row is lost. An edge function passes the admin's session as `profileId`, which the helper writes to `payload.admin_profile_id`; the admin API has no session and records no id. No name or e-mail goes in the payload. Append-only, service_role only.

`organizer_actions`: every organizer write (agreement acceptance, payout change, waitlist join, and the registration panel's messages, exports and entry actions) is logged by `logOrganizerAction` (`_shared/organizer.js`) with `actor_id`, `club_id`, `event_id`, `action`, `target`, `payload`, `ip` and `user_agent`. Append-only, service_role only. `export-my-data` returns the person's `organizer` block: agreements, actions, club payout changes, event payout changes and waitlist requests. `delete-my-account` keeps `organizer_agreements` with their IP and user agent (evidence of the contract, Art. 17(3)(e)), `club_payout_history` and `registration_waitlist`, and nulls `ip`/`user_agent` on the person's `organizer_actions` rows.

`club_membership_log`: every join, leave, removal or role change in a club is appended (`club_id`, `user_id`, `event`: `joined`/`left`/`removed`/`role_changed`, `role`, `actor_id`, `occurred_at`). Append-only and service_role only, like `admin_actions`, but for club membership.
