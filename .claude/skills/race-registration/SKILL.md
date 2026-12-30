---
name: race-registration
description: "Use before changing or explaining online race registration (zapisy): registration events and the wizard, `registration_settings`, publish and staged changes, free/paid/group/team registration, orders and dpay payments, IPN, refunds, consent requests, organizer panel (Zgłoszenia/B3), vouchers, extras, partners, package transfers, competition change and runner self-service, start list, the extras shop (Sklepik), e-mail delivery issues, and the RPC lock order. Covers `supabase/functions/**` registration code, `supabase/migrations` for registration tables, `public/src/**/zapisy`, `tests/registration/`. Also: dpay, zapisy, voucher, refund, Zgłoszenia. Reference files: paid.md, groups.md, teams.md, organizer-panel.md, pricing-vouchers-transfers.md (lock order), competition-change.md, shop.md, testing.md (local test stack and slots)."
---

# Race registration

Online registration: rules, RPCs, money and the organizer panel.

Read the file for the area you touch (same directory):
- paid.md: Plan 3, money, orders, dpay, IPN, refunds, jobs, watchdog, start list privacy
- groups.md: Plan 4, group registration, consent requests
- teams.md: Plan 5, team registration and squad edits
- organizer-panel.md: Plan 6, organizer refunds, cancel/extend/edit, offline payment, messages, CSV, e-mail delivery issues
- pricing-vouchers-transfers.md: Plan 7, tiers, vouchers, partners, transfers, and the one lock order for every registration RPC
- competition-change.md: competition change, surcharge orders, runner self-service
- shop.md: the extras shop („Sklepik”), extras bought without an entry, pickup on site only; behind a flag that is off
- testing.md: the local Supabase test stack, parallel slots, CI

## Online race registration (Plan 1, foundation)

- The delete refusal trigger (`refuse_registration_event_deletes`, BEFORE DELETE) refuses deleting an event
  that has a `registration_settings` row and its `categories`, `participants`, `checkins`,
  `checkin_documents`, `checkpoints`, `race_runs` and `event_documents`. It also covers an old host's
  `syncDeleteEvent`. The one exception is a `categories` row of a draft event, deleted by the wizard's
  competition delete RPC, which sets `leszyrun.registration_draft_delete = 'on'` for its transaction
  (`20261029130000_registration_events.sql`). Deliberately unguarded: `checkpoint_categories` (`pushCheckpointLinks` replaces a
  checkpoint's links by delete + insert), `results`, `gate_crossings`, `checkpoint_observations` (resetting
  race data must keep working). `delete-club` answers 409 for a club owning a registration event and
  `merge_clubs` refuses a club that owns registration data.
- `clubs.registration_enabled` (default false). For a disabled club `accept-organizer-agreement`,
  `update-club-payout` and `get-club-payout` answer 404 (after the role check, so a non-member still gets 403
  and cannot tell a disabled club from an enabled one). `organizer-status` and `join-registration-waitlist`
  are deliberately not gated: they are how a disabled club learns its state and asks to be switched on. The
  public app shows the payout form ("Dane do wypłat") and the agreement only when `organizer-status` says
  `enabled: true` (`organizerFeaturesShown` in `public/src/lib/organizerGate.js`); a waitlisted or disabled
  club sees the waitlist copy only. The ZATYRANI club (slug `zatyrani`) is enabled by the migration. Enable or disable another club
  only through the `registration-operator` skill: one row filtered by id, after the operator's explicit
  confirmation, with an `admin_actions` audit row. Event authorization uses
  `registration_settings.club_id` (immutable by trigger), never `events.club_id`.
- Operator tasks (waitlist, status, enable/disable a club, new agreement version): invoke the `registration-operator` skill (`.claude/skills/registration-operator/SKILL.md`).
- Organizer agreement. The text is `public/src/legal/organizerAgreement.js` (draft in
  `docs/legal/zapisy/umowa-organizatora.md`). The version constant exists in two places,
  `ORGANIZER_AGREEMENT_VERSION` in `supabase/functions/_shared/organizer.js` and `version` in that file.
  Bump both: `public/tests/unit/agreementVersion.test.js` fails otherwise. Only the club `owner` accepts;
  a stale version answers 409. `organizer_agreements` is UNIQUE (club_id, version); a concurrent second
  accept gets the existing row. A club that accepted ANY version has the agreement (owner decision
  2026-11-25, agreement §13 ust. 6): a new version is an update plus an information e-mail, never a
  re-acceptance. Creating, listing and publishing events and the runner's competition change need an
  accepted agreement of any version (`clubHasAgreement` in `_shared/registration/organizerEvent.js`, 409
  `agreement_required` without one), and nothing checks which version it is.
  Only a newly enabled club accepts once, the current version. To ship a new version, change the text
  in both files, bump `ORGANIZER_AGREEMENT_VERSION` (both places), rewrite `AGREEMENT_CHANGES` in
  `_shared/organizer.js` (Polish, what changed; `tests/registration/unit/agreementNotices.test.js` fails
  on an empty list), and merge. The `registration-jobs` step `agreement_notices` then claims every enabled
  club whose newest accepted version is older (`claim_agreement_notices`, one `organizer_agreement_notices`
  row per club and version: club id and version only, no personal data, service-role only). It e-mails the club's
  active owner and admins „Zaktualizowaliśmy umowę organizatora” (version, the change list, the agreement
  page from `PUBLIC_SITE_URL`, the 7-day objection to lukasz@leszy.run), one e-mail per address, once per
  version. A failed send is alerted (`email_failed`, template `agreement_notice`), never resent.
  `organizer-status` returns `acceptedVersion` (newest accepted), `currentVersion` and `agreementChanges`.
  While they differ, „Wydarzenia” and the agreement page show the owner and admins the strip
  „Zaktualizowaliśmy umowę organizatora (wersja X) — zobacz zmiany” (`AgreementUpdateBanner.jsx`), and the
  owner's „Rozumiem” stores the current version through `accept-organizer-agreement`. Nothing is blocked.
  Since `2026-11-v5` the text has no `[DO UZUPEŁNIENIA]` or `[DO WERYFIKACJI]` markers left. The current
  version is `2026-12-v9`: §9a covers product safety (Regulation (EU) 2023/988: the club sells only compliant
  products, gives the producer's details, a picture and warnings in the offer, and is the producer of anything sold
  under its own name or logo; LESZY.RUN may stop a sale). What LESZY.RUN does with a notice or an order:
  [docs/product-safety-runbook.md](../../../docs/product-safety-runbook.md). `2026-12-v8` added §4a, gift vouchers (sold as the organizer's own service, the held
  place, expiry without refund, every refund to the buyer, no refund on a cheaper competition change).
  `2026-11-v7` added §4 ust. 6 and §6 ust. 7–9: the competition change (the organizer's and,
  when the club allows it, the runner's), the automatic refund of a cheaper move's difference (never
  cancelling the entry), the online surcharge going to the organizer, and the runner's own data edit.
- Organizer edge functions: `organizer-status`, `join-registration-waitlist`,
  `accept-organizer-agreement`, `update-club-payout` and `get-club-payout`. `update-club-payout` is owner only.
  Every field is optional, so the owner can save the details in parts. Once the name and NIP are both saved,
  the name, NIP and KRS are locked (409 `identity_locked`), because they name the party to the agreement and
  change only by hand. It writes through the `save_club_payout` RPC, which takes a per-club advisory lock,
  updates the details and appends `club_payout_history` in one transaction. `get-club-payout` gives the owner
  everything, an admin a masked IBAN, and a member 403.
- Login refuses a retired address with 403 `{ error: RETIRED_EMAIL_MESSAGE, code: 'email_retired' }`
  from both `auth-request-code` and `auth-verify-code` (the message and the check in `_shared/deletedEmails.js`,
  called from `_shared/requestCode.js` and `_shared/verifyCode.js`). Code verification and
  session opening live in `_shared/verifyCode.js` (`verifyCodeAndOpenSession`); any form that logs a person
  in on the way must use it, not a copy.
  `isEmailRetired` throws when it cannot read the list: a new caller stops there (500, or no e-mail and an alert),
  and never takes „not known” for „not retired” (matrix F-28).


## Race registration (overview of Plans 1–7)

Organizers create and publish a registration event in the public app; runners register free of charge, or pay through dpay (Plan 3). `PAID_REGISTRATION_ENABLED` in `_shared/registration/flags.js` is `true`: a paid event publishes once it has a payout account, and every money feature is live. `MONEY_FEATURES_FLAG` in `public/src/lib/moneyFeatures.js` must equal it (`public/tests/unit/moneyFeatures.test.js`). Production needs these function secrets: `DPAY_*`, `PUBLIC_SITE_URL`, `PIPELINE_ALERT_EMAIL`, `REGISTRATION_JOBS_SECRET`, `REGISTRATION_WATCHDOG_SECRET` and `SENDGRID_WEBHOOK_PUBLIC_KEY`. It also needs SendGrid's Event Webhook, the Vault secrets and all five registration cron jobs active (paid.md and [docs/supabase-release-runbook.md](../../../docs/supabase-release-runbook.md)). The rulings (P2-R1…, P3-R1…, D3-1…) were kept in plan ledgers under `.superpowers/sdd/`, which is gitignored and not in the repository. Scenario matrix: [docs/registration/scenario-matrix.md](../../../docs/registration/scenario-matrix.md), where every row names its passing test.

- Tables (Supabase-only, plus the display rows below): `registration_settings` (state `draft`/`published`/`closed`, slug, window, `contact_email`, `regulamin_version`, `description`, `charity_url`), `competitions`, `competition_prices`/`price_tiers`, `age_groups`, `kids_groups`, `office_hours`, `event_consents`, `registrations`, `consent_acceptances`, `registration_waitlist`, `registration_pending_changes`, `registration_uploads`, `organizer_agreements`, `organizer_actions`, `organizer_messages`, `club_payout_details`/`club_payout_history`. For payments: `orders`, `order_lines`, `payment_attempts`, `payment_events`, `refunds`, `operator_alerts`, `event_payout_details`/`event_payout_history`, `registration_job_heartbeats`. For a competition change: `registration_changes` (audit of runner actions). And `email_delivery_events` (what SendGrid reported about a registration mail). Gift vouchers (pricing-vouchers-transfers.md): `order_acceptances` (order-level ticks: service regulamin, forfeit sentence), `registration_settings.gift_vouchers_enabled` / `gift_voucher_days`, `competitions.held`, `orders.kind = 'voucher'` with `gift_category_id` / `gift_days` / `gift_valid_until` / `gift_occasion` / `gift_dedication` / `gift_from`, `order_lines.kind = 'voucher'`, `vouchers.gift_order_id` / `holds_slot` / `redeemed_at` / `expired_at` / `reminder_7_sent_at` / `reminder_2_sent_at`. New columns: `orders.kind` (`registration` | `surcharge` | `voucher`) with `surcharge_registration_id` / `surcharge_from_category_id` / `surcharge_to_category_id` / `surcharge_list_price` / `surcharge_price`, `order_lines.kind = 'surcharge'`, `refunds.change_to_category_id`, `registration_settings.runner_competition_change` / `runner_data_edit`. All are service-role only (`REVOKE` from `anon`/`authenticated`); every read and write goes through an edge function or a SECURITY DEFINER RPC.
- RPCs: `create_registration_event`, `save_registration_section` / `stage_registration_section` (draft writes, published stages), `publish_registration_event`, `publish_registration_changes`, `claim_competition_slots`, `register_free`, `registration_public` / `registration_raw` (read models), `purge_registration_contact_data`. For Plan 4's consent requests: `issue_consent_request`, `rotate_consent_request`, `accept_consent_request`, `mark_consent_office`, `claim_consent_reminders`, `claim_consent_resends`, `consent_requests_missing`, `consent_issue_failed` and `release_throttle_slot`. Edge functions: `create-registration-event`, `save-registration-section`, `upload-registration-file`, `publish-registration-event` (actions `publish`, `preview_changes`, `publish_changes`, `discard_changes`), `get-registration-event`, `preview-registration-event`, `register-free`, `list-event-registrations`, `my-event-registrations`, `organizer-status`, `accept-organizer-agreement`, `join-registration-waitlist`, `list-club-registration-events`.
- `create_registration_event` sets `rssi_threshold = -9000` and `min_finish_seconds = 300` explicitly (P2-R1): the column defaults are not trusted for a race the timing host will run.
- Public read model: `GET /api/event?slug=<slug>` (`public/api/event.js`), a Vercel Function that returns `registration_public()` with a `version` hash, cached by the CDN like `/api/results`. A bad slug is 400, a draft or unknown slug 404. The public page never queries Supabase per viewer.
- The `@registration` Vite alias points at `supabase/functions/_shared/registration/` (ages, dates, GPX, slug, checklist, change diff, sections). The same plain-JS modules run in the edge functions, the browser and the tests, so a rule exists once. It is a Vite alias only: a Vercel Function (`public/api/*`) must import by relative path.
- Ownership rule: the `events` and `categories` display fields (name, date, location, slug, club, category names/slugs) are written only at publish (`publish_registration_event`, `publish_registration_changes`). Before that the `events` row is `Szkic`/`szkic-<id>`, private. Sections save into `registration_settings` and its child tables. A published event stages edits in `registration_pending_changes`, and nothing live changes until „Opublikuj zmiany”. The timing host pulls every event except a draft and one whose `timing_mode` is not `leszyrun`. An event with no `registration_settings` row is always pulled (`hostSkipsEvent` in `backend/src/sync/configSync.js`).
- Post-publish locks (`registration_check_locks`, mirrored in the checklist):
  - A competition can never be deleted after publish, only hidden (`hidden_at`). Hiding one, or changing its type or price or the pricing mode, while it is in use (`registration_competition_in_use`: confirmed `taken > 0`, a live order awaiting payment, or a pending, unexpired competition-change surcharge into it) is 409 `competition_locked` / `price_locked`.
  - A limit cannot go below `taken` (confirmed entries; pending orders hold none, P3-R15).
  - The club, slug and `timing_mode` cannot change.
  - The registration window must stay valid and close no later than the end of race day (Warsaw, `closes_at <= event_date + 1`).
  - A custom consent somebody accepted can be neither deleted nor retyped (409 `consent_locked`, P2-R30), because `consent_acceptances` stores only the consent id, so new wording is a new consent. The wizard shows such a consent read-only (`accepted` in `get-registration-event`, owner/admin only).
  - A hidden competition is absent from `/api/event`, the form and `register_free`, and counts nowhere.
- Publishing changes: `preview_changes` returns the diff, the recipient count and the staged `updatedAt`. `publish_changes` with a stale `expectedUpdatedAt` answers 409 `changed`, applies nothing and sends no mail. The change notice to registered runners is opt-in (unchecked) and throttled per event (429 `notice_throttled`).
- `registration_settings.description` and `charity_url` (migration `20261104100000`) are basics fields like the rest: saved in a draft, staged after publish (diff rows „Opis wydarzenia”, „Strona celu”), served by `registration_raw` / `/api/event` as `description` and `charityUrl`. The description is plain text up to 5000 characters. RA1 renders it as text with its line breaks and turns only bare http(s) addresses into links (`public/src/lib/linkify.js`), never HTML. `charity_url` is http(s) only (`rules.webUrl` in `sections.js` and a column CHECK). On a charity event only, it links the cause's name in RA1's „Cel charytatywny” panel (a heart, a rose left edge); a link with no cause name blocks publish (checklist `charity_goal`). A taken slug is reported on Podstawy by the step's autosave (422 `fields.slug` „Ten adres jest już zajęty.”), before publish; publish re-checks it.
- `registration_settings.website_url` (migration `20261106100000`) is the event's own page: a basics field like `charity_url`, with the same http(s) rule and CHECK, staged after publish (diff row „Strona wydarzenia”), served as `websiteUrl`. RA1 shows it under „O wydarzeniu” as „Więcej informacji: <address>”, on every event.
- „Organizator” on RA1 (migration `20261120200000`): `registration_raw`'s `club` is `{ name, legalName, logoUrl, websiteUrl, contactPhone }`, never the club's `contact_email`.
  - The legal name comes from `club_payout_details.legal_name` (else the club name, also in the runner data information).
  - `clubs.website_url` is the club's own site, set in Ustawienia („Strona klubu”, http(s) only: CHECK + `clubWebsite()` in `_shared/clubFields.js`). The club's public `contact_email` / `contact_phone` come from the same form (`clubContactEmail()` / `clubContactPhone()`, the registration e-mail and phone rules).
  - „Kontakt z organizatorem” shows the event's `contact_email` (required) and its phone: `registration_settings.contact_phone` (a basics field, optional, staged after publish, diff row „Telefon kontaktowy”), else the club's `contact_phone`. A club with several events may have a different person on each.
  - The club's e-mail is only offered in Podstawy („Wpisz e-mail klubu”, `get-registration-event`'s `clubContact`), never filled in by itself (P2-R19).
  - Never the NIP, KRS, address or IBAN (W-19b). Club logos render through `ClubLogoTile` (`object-contain` on white), never cropped.
- The poster (`poster_upload_id`, served as `posterUrl`) shows in RA1's „O wydarzeniu”, right of the text (above it on a phone), linking to the full image. It is not the link-preview image: Facebook gets the generated `api/event-og` card. The organizer preview builds its raw with `previewRaw()` (`eventPageModel.js`: `mergePending`, then `withFileUrls`), as `/api/event` does. Without `withFileUrls` the preview showed no regulamin PDF, GPX, extra images or poster while the published page did.
- `registration_settings.charity_percent` (migration `20261107120000`): „Jaki procent dochodu trafia na cel?” on Podstawy, an optional whole number 1..100 (`rules.int` in `sections.js` and a column CHECK), staged after publish (diff row „Procent dochodu na cel”), served as `charityPercent`. On a charity event, RA1's „Cel charytatywny” panel reads „N% dochodu trafia na: <cel>”. RA4's donation chips („Dodatkowa darowizna na cel”, 0 / +5 / +10 zł / inna) start their note with „N% dochodu z zawodów trafia na ten cel.”. A blank percent says nothing, so the page never claims a share the organizer did not state.
- `extras.description` (migration `20261109100000`): „Opis (opcjonalnie)” on each extra in Dodatki, optional plain text up to 500 characters (`EXTRA_DESCRIPTION_MAX` in `sections.js` and a column CHECK), e.g. which part of a charity T-shirt's price pays for it. It travels with the extras list (staged after publish; a changed description is part of the „Dodatki” diff row) and is served as `extras[].description`. The runner reads it under the extra's name in the picker. RA1 (the event page) lists no extras: they are offered in the form only (user decision 2026-11-20). It is not money: no lock blocks it after a sale.
- „Widoczność: Tylko przez link” (`registration_settings.listed`, migration `20261108100000`) publishes an event that no listing shows. It is a basics field saved from the Publikacja step (staged after publish, diff row „Widoczność”; „Widoczność” in the published header opens it).
  - `registration_write_public_rows` writes `events.visibility = 'unlisted'` instead of `'public'` and deletes the event's `calendar_events` row (an admin-rejected one stays rejected).
  - Nothing that serves a page by its address reads `visibility` (RLS on `events` is `USING (true)`; `participants_public`, `start_list`, `/api/event`, `/api/results` and `hostSkipsEvent` ignore it). The page, registration, payment, the start list and the results all work by link.
  - Every listing must filter `visibility = 'public'` (Landing, Home, LeszyrunBanner, `publish-leszyrun-events.js`; `public/tests/unit/eventListing.test.js` counts them), and a new one must too.
  - `/api/event` carries `listed`; RA1, Trasa, the results and the ordinary event page say noindex for an unlisted event (`public/src/lib/eventListing.js`).
  - The organizer sees „UKRYTE — TYLKO PRZEZ LINK” in the wizard header and on the club's event list. The timing admin panel's visibility button (`frontend/src/pages/EventDetail.jsx`) is disabled for it.
- „Moje zapisy” and auto-follow (migration `20261110100000_registration_auto_follow.sql`).
  - The trigger `registration_auto_follow` on `registrations` stars the event (`event_favorites` on its `source = 'leszyrun'` calendar row, `active` or `cancelled`) for `profile_id`, `registered_by_profile_id` and `guardian_profile_id` when an entry becomes `confirmed`. It fires only on that transition, so an unstar sticks. An unlisted event has no calendar row and stars nothing. A failure is a WARNING and never rolls back the registration. The migration backfilled every entry already confirmed.
  - `my-registrations` (session, 401 without) lists every published or closed event where the session bought a `pending`/`paid` order or is on a `confirmed`/`pending_payment` entry, shaped by `_shared/registration/myRegistrations.js` (upcoming soonest first, then past latest first). An entry an organizer transfer moved away is never shown to the old buyer (ruling N-1). Its `vouchers` lists the gift vouchers of the session's paid voucher orders (`buyer_profile_id`) in any status (`shapeMyVouchers`: event, competition, code, status, „ważny do”, order id; never the gift texts; „zwrot w toku” instead of „aktywny” while a full refund of it is reserved or pending at dpay, as the order page's `refundPending`), shown as „Kupione vouchery” under the list, hidden when empty. Its `purchases` are the session's extras shop orders („Zakupy ze sklepiku”, shop.md). The profile tab „Zapisy” (`/profil/zapisy`) and the account menu's „Moje zapisy” read it.
- One e-mail rule: `isValidEmail` in `_shared/registration/emailAddress.js` (runner, added adult, team member, a child's parent, buyer, `contact_email`, transfer invite and accept, organizer transfer, and login through `isLoginEmail`). It refuses two dots in a row, a leading or trailing dot, a non-ASCII local part (letters with diacritics), a domain label starting or ending with `-`, a TLD that is not two or more letters (or `xn--`), whitespace and `,()"\<>`. The old `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` accepted `x@gmail..com`, and a consent e-mail and both reminders went nowhere. Never add another e-mail regex. The forms use `EmailInput` (`public/src/components/registration/EmailInput.jsx`): after blur it shows `emailProblem()` and offers `suggestEmail()` („Czy chodziło o …?”) for a provider typo; the offer never blocks submitting.
- `registration_settings.contact_email` is required to publish, is shown to runners and is the reply-to of organizer mail. It is never the owner's personal address.
- Free registration: `register-free` verifies the address (a code unless the session matches it), refuses a retired address, and calls `register_free`. That RPC claims a slot (`claim_competition_slots`, atomic) and inserts the `registrations` and `participants` rows (no bib) in one transaction. One live registration per event and email, case-insensitive; a cancelled one frees the address. The timing host pulls the new participant through `configSync`.
- Form rulings P2-R31…R33 (migration `20261030000000_registration_form_rulings.sql`):
  - A new event starts with city and club required, ICE optional and nationality off (`FORM_FIELD_DEFAULTS` in `_shared/registration/sections.js` and the `form_fields` column default, kept equal); an existing event keeps the modes it stored.
  - Nationality is a switch like city/club/ICE but defaults to off. It is an ISO 3166-1 alpha-2 code (`_shared/registration/countries.js`, the select's Polish names come from `Intl.DisplayNames`) stored on `registrations.nationality` only, never on `participants` or a timing host. export-my-data includes it, delete-my-account nulls it.
  - The phone is always required: it is no `form_fields` switch, and a stored `phone` mode is ignored by `validatePerson` and dropped by `validateSection`.
  - Image publication is a system acceptance (`event_consents.kind = 'image'`, one per event), created with every event like `regulamin` and `data_info` and worded as a term of the regulamin, not a consent (a mandatory consent is not freely given, Art. 7(4) GDPR). The organizer's consents list only ever touches `custom`, so it can be neither removed nor retyped, and `register_free` refuses a registration without it.
- Runner data information (`public/src/legal/runnerDataInfo.js`, source `docs/legal/zapisy/informacja-o-danych-zawodnika.md`): change both together and bump `RUNNER_DATA_INFO_VERSION` with the document's „Wersja”; `public/tests/unit/runnerDataInfo.test.js` fails when they differ. Image publication is described there as a regulamin term (Art. 6(1)(b) and (f), art. 81 of the copyright act), never as consent.
- `list-event-registrations` is owner/admin only. A club member gets 404: it returns runners' personal data.
- Storage: the public bucket `registration-files` holds files that passed validation: the poster, the regulamin PDF, GPX tracks, extras' images and images in organizer messages. A regulamin PDF or a GPX goes first to the private bucket `registration-pending` through a signed PUT; an image comes in the request as a data URL. `upload-registration-file` checks type, size and content (a PDF magic number, a GPX parsed with no script, an image of sane dimensions) and only then writes the file to `registration-files`. Neither bucket has client storage policies.
- Tests: `tests/registration/**` (node:test against a local Supabase stack, Playwright under `e2e/`) runs in `.github/workflows/registration-tests.yml`. CI adds a scratch Postgres on port 55432, the timing host that `tests/registration/helpers/hostPull.js` pulls an event into, and the mocked dpay (`tests/registration/helpers/dpayMock.js`, port 54398, 54398 + 100n in test slot n). A new scenario gets a matrix row naming its test.
