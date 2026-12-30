import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { getCorsHeaders, guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { logOrganizerAction } from '../_shared/organizer.js'
import { checkAndIncrement } from '../_shared/throttle.js'
import { sendEmail } from '../_shared/email.js'
import { isUuid, loadOrganizerEvent } from '../_shared/registration/organizerEvent.js'
import { confirmationResend, deliverTeamConfirmation, loadOrderView, orderEmailArgs, orderMailTags, settleConfirmOutcome } from '../_shared/registration/orderFlow.js'
import { paymentReminderEmail } from '../_shared/registration/emails.js'
import { issueConsentRequests, publicSite, rotateAndSend } from '../_shared/registration/consentRequests.js'
import { validatePerson } from '../_shared/registration/person.js'
import { checkEdit } from '../_shared/registration/editCheck.js'
import { personContexts } from '../_shared/registration/registrationRequest.js'
import { TEAM_NAME_MESSAGE } from '../_shared/registration/team.js'
import { releaseSlot, sendOnAllowance, trySend } from '../_shared/registration/organizerMail.js'
import { callTransferRpc, organizerTransferRefusal, sendAcceptedTransferEmail } from '../_shared/registration/transfers.js'
import { dpayConfig, DpayConfigError } from '../_shared/dpay.js'
import { changeRefusal, PAYING_CLOSES_BEFORE_MS } from '../_shared/registration/competitionChange.js'
import { changePreview, runChange } from '../_shared/registration/changeCompetitionFlow.js'
import { sendSurchargeEmail } from '../_shared/registration/competitionChangeMail.js'
import { issueView } from '../_shared/registration/deliveryIssues.js'
import { freeConfirmationResend } from '../_shared/registration/freeConfirmation.js'
import { refundNoticeArgs, refundResend } from '../_shared/registration/refundNotice.js'
import { EMAIL_INVALID_MESSAGE, isValidEmail } from '../_shared/registration/emailAddress.js'
import { isEmailRetired, normalizeEmail, RETIRED_EMAIL_MESSAGE } from '../_shared/deletedEmails.js'
import { clearSuppressions } from '../_shared/sendgridSuppressions.js'
import { RESENDABLE_KINDS } from '../_shared/emailTags.js'
import { warsawDayStart } from '../_shared/registration/dates.js'

function json(body, status, req, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  })
}

const NOT_FOUND = { error: 'Not found' }
const DAY = 86400
// An organizer bringing a person in (an organizer transfer, like a squad edit in team-squad).
const ORGANIZER_PEOPLE_PER_DAY = 100
const FIELD_MESSAGE = 'Sprawdź to pole.'
const ACTIONS = ['extend', 'remind_payment', 'cancel', 'edit', 'rename_team', 'partner', 'transfer', 'mark_paid_offline', 'offline_note',
  'change_competition_preview', 'change_competition', 'surcharge_cancel', 'surcharge_remind', 'resend_email', 'edit_email',
  'email_details', 'cancel_shop_order']
// A competition change's surcharge order (its event read from the order row, never the client).
const SURCHARGE_ACTIONS = new Set(['surcharge_cancel', 'surcharge_remind'])
// Actions whose target is an order named by its id alone.
const ORDER_ID_ACTIONS = new Set([...SURCHARGE_ACTIONS, 'cancel_shop_order'])
// The order actions: the target is an order, named directly or through one of its registrations.
const ORDER_ACTIONS = new Set(['extend', 'remind_payment', 'mark_paid_offline', 'offline_note'])
// „Opłacone poza systemem”: the club's own note on the order (orders.offline_note's CHECK).
const OFFLINE_NOTE_MAX = 300

// Every refusal of the RPCs this function calls, by the message they raise.
const REFUSALS = {
  expired: [409, 'Zgłoszenie wygasło.'],
  invalid_until: [422, 'Termin wpłaty nie może przekroczyć zamknięcia zapisów.'],
  paid: [409, 'To zgłoszenie jest już opłacone.'],
  cancelled: [409, 'To zgłoszenie jest anulowane.'],
  full: [409, 'Brak wolnych miejsc w tej konkurencji.'],
  paying_closed: [409, 'Płatność online jest już zamknięta: kończy się godzinę przed zamknięciem zapisów.'],
  no_address: [409, 'Zamawiający nie ma już adresu e-mail.'],
  already_cancelled: [409, 'To zgłoszenie jest już anulowane.'],
  transferred: [409, 'Pakiet został przekazany innej osobie.'],
  not_live: [409, 'To zgłoszenie nie jest już aktywne.'],
  payment_received: [409, 'Płatność za to zgłoszenie jest w toku. Spróbuj za kilka minut.'],
  below_team_min: [409, 'Drużyna miałaby za mało osób. Anuluj kapitana, żeby anulować całą drużynę.'],
  edits_closed: [409, 'Po zamknięciu zapisów dane zmienia się w panelu pomiaru.'],
  ineligible: [422, 'Ta osoba nie spełnia wymagań wiekowych konkurencji.'],
  role_change: [409, 'Data urodzenia zmieniłaby zgłoszenie dziecka na zgłoszenie dorosłego albo odwrotnie.'],
  duplicate: [409, 'Ta osoba jest już zapisana na te zawody.'],
  edit_invalid: [422, 'Popraw zaznaczone pola.'],
  invalid_field: [422, 'Popraw zaznaczone pola.'],
  invalid_team_name: [422, TEAM_NAME_MESSAGE],
  team_name_taken: [409, 'Ta nazwa drużyny jest już zajęta.'],
  team_inactive: [409, 'To zgłoszenie nie jest już aktywne.'],
  invalid_partner: [422, 'Nieznany partner.'],
  invalid_note: [422, `Wpisz notatkę (do ${OFFLINE_NOTE_MAX} znaków).`],
  free: [409, 'To zgłoszenie jest bezpłatne.'],
  erased: [409, 'Dane tego zgłoszenia zostały usunięte.'],
  race_day: [409, 'Od dnia zawodów nie można już oznaczyć wpłaty.'],
  unavailable: [409, 'Konkurencja jest ukryta albo wydarzenie nie jest opublikowane.'],
  voucher: [409, 'Kod rabatowy z tego zamówienia został już wykorzystany.'],
  stock: [409, 'Dodatku z tego zamówienia nie ma już w magazynie.'],
  not_offline: [409, 'To zamówienie nie jest opłacone poza systemem.'],
  not_found: [404, NOT_FOUND.error],
  // resend_email: an issue SendGrid would drop again unchanged (a bounce, a suppressed address), or a
  // mail whose subject is gone (the order is no longer one to confirm, the consent was given).
  not_resendable: [409, 'Tego e-maila nie da się wysłać ponownie.'],
  // extend / remind_payment on a competition change's surcharge order: it has its own reminder and
  // a window the change set (final review).
  surcharge_order: [409, 'To jest dopłata za zmianę konkurencji — użyj „Przypomnij o dopłacie”.'],
  // extend / remind_payment / mark_paid_offline on a gift voucher order (extend_order_window and
  // organizer_mark_paid_offline raise it too): the buyer pays it online, which issues the voucher.
  voucher_order: [409, 'To jest zamówienie vouchera w prezencie: opłaca je tylko kupujący, online.'],
  // The same three on an extras shop order (raised by those two RPCs as well).
  shop_order: [409, 'To jest zamówienie ze sklepiku: opłaca je tylko kupujący, online.'],
  // organizer_mark_paid_offline on a competition change's surcharge order (task 4), cancel_surcharge
  // on another order: the change's own copy.
  ...Object.fromEntries(['surcharge', 'not_surcharge'].map((c) => {
    const r = changeRefusal(c)
    return [c, [r.status, r.error]]
  })),
}

// cancel_shop_order's refusals, by the order's status: an order without an entry in its own words.
const SHOP_CANCEL_REFUSALS = {
  paid: 'To zamówienie jest już opłacone.',
  cancelled: 'To zamówienie jest już anulowane.',
  expired: 'To zamówienie już wygasło.',
}

// What the change's difference refund answers when dpay did not take it: the entry has moved
// already (change_competition committed), so every copy says so.
const CHANGE_REFUND = {
  rejected: 'Konkurencję zmieniono, ale operator płatności odrzucił zwrot różnicy. Zwróć ją później przez „Zwróć wpłatę”.',
  insufficient_balance: 'Konkurencję zmieniono, ale operator płatności odrzucił zwrot różnicy: brak środków. Zwróć ją po doładowaniu salda przez „Zwróć wpłatę”.',
  blocked: 'Konkurencję zmieniono, ale operator płatności blokuje zwroty tej wpłaty. Pieniądze nie zostały zwrócone. Zgłosiliśmy to i wyjaśniamy z operatorem.',
}
// change_competition's 422s are about the chosen competition, except a team entry's.
const CHANGE_ENTRY_422 = new Set(['team_competition'])

/** The note as stored (trimmed), or null when it is empty or too long. */
function offlineNote(value) {
  if (typeof value !== 'string') return null
  const note = value.trim()
  return note.length >= 1 && note.length <= OFFLINE_NOTE_MAX ? note : null
}

/** A refusal by code. Every 422 carries `fields` (field → message), so the dialog marks the field. */
const refuse = (req, code, fields = undefined) => {
  const [status, error] = REFUSALS[code]
  return json(fields ? { error, code, fields } : { error, code }, status, req)
}

/**
 * An RPC error mapped to its 4xx answer; anything unexpected is thrown (a 500). `fieldsFor(code)`
 * names the fields of a 422: the SQL raises a code, never a field, so an edit marks every field it
 * touched (review M5).
 */
function refusalOrThrow(req, error, fieldsFor = () => undefined) {
  const msg = error?.message ?? ''
  if (REFUSALS[msg]) return refuse(req, msg, REFUSALS[msg][0] === 422 ? fieldsFor(msg) : undefined)
  throw error
}

async function single(query) {
  const { data, error } = await query
  if (error) throw error
  return data
}

/** The event a request's target belongs to, derived on the server (unknown → null). */
async function targetOf(admin, action, body) {
  if (action === 'rename_team') {
    if (!isUuid(body.teamId)) return null
    const team = await single(admin.from('teams').select('id, event_id').eq('id', body.teamId).maybeSingle())
    return team && { eventId: team.event_id, teamId: team.id }
  }
  if (ORDER_ID_ACTIONS.has(action)) {
    if (!isUuid(body.orderId)) return null
    const order = await single(admin.from('orders').select('id, event_id, kind').eq('id', body.orderId).maybeSingle())
    return order && { eventId: order.event_id, orderId: order.id, orderKind: order.kind }
  }
  if (ORDER_ACTIONS.has(action)) {
    let orderId = body.orderId
    if (!isUuid(orderId) && isUuid(body.registrationId)) {
      const reg = await single(admin.from('registrations').select('order_id').eq('id', body.registrationId).maybeSingle())
      orderId = reg?.order_id
    }
    if (!isUuid(orderId)) return null
    const order = await single(admin.from('orders').select('id, event_id, kind').eq('id', orderId).maybeSingle())
    return order && { eventId: order.event_id, orderId: order.id, orderKind: order.kind }
  }
  if (!isUuid(body.registrationId)) return null
  const reg = await single(admin.from('registrations').select('id, event_id').eq('id', body.registrationId).maybeSingle())
  return reg && { eventId: reg.event_id, registrationId: reg.id }
}

// „Przypomnij o wpłacie”: Plan 3's reminder e-mail, now. Refused for an order nobody can pay any more
// (D6-27, as pay-order refuses it), once online payment has stopped an hour before closes_at (review
// M2), and once per order per 24 h (`pay-remind:<orderId>`). Only a sent e-mail spends that
// allowance: a refused or timed-out send gives the slot back and answers { failed } (review M1).
async function remindPayment(admin, settings, orderId) {
  const order = await single(admin.from('orders').select('id, status, expires_at').eq('id', orderId).single())
  if (order.status === 'paid') return { refused: 'paid' }
  if (order.status === 'cancelled') return { refused: 'cancelled' }
  if (order.status !== 'pending' || (order.expires_at && Date.parse(order.expires_at) <= Date.now())) return { refused: 'expired' }
  if (!settings.closes_at || Date.now() >= Date.parse(settings.closes_at) - PAYING_CLOSES_BEFORE_MS) return { refused: 'paying_closed' }
  const { data: fits, error } = await admin.rpc('registration_order_fits', { p_order_id: orderId })
  if (error) throw error
  if (fits === false) return { refused: 'full' }
  const view = await loadOrderView(admin, orderId)
  if (!view?.order.buyer_email) return { refused: 'no_address' }
  const args = orderEmailArgs(view)
  const mail = paymentReminderEmail({ event: args.event, order: args.order, payUrl: `${publicSite()}/zamowienie/${encodeURIComponent(orderId)}` })
  const key = `pay-remind:${orderId}`
  return sendOnAllowance({
    claim: () => checkAndIncrement(admin, key, 1, { windowSeconds: DAY }),
    release: releaseSlot(admin, key),
    send: () => sendEmail({ to: view.order.buyer_email, ...mail, tags: orderMailTags(view, 'payment_reminder') }),
  })
}

/** A competition change refusal as the panel's answer: a 422 names the field, price_changed the real difference. */
function changeAnswer(req, refused) {
  const r = changeRefusal(refused.refused)
  const body = { error: r.error, code: r.code }
  if (r.status === 422) body.fields = CHANGE_ENTRY_422.has(r.code) ? {} : { categoryId: r.error }
  if (refused.difference !== undefined) body.difference = refused.difference
  if (refused.remaining !== undefined) body.remaining = refused.remaining
  return json(body, r.status, req)
}

// „Przypomnij o dopłacie”: the surcharge request again, as remind_payment does for an order: refused
// for a surcharge nobody can pay any more, once online payment has stopped an hour before closes_at
// and into a full competition, and once per order per 24 h (the same `pay-remind:<orderId>` key).
// Only a sent e-mail spends that allowance.
async function remindSurcharge(admin, settings, orderId) {
  const order = await single(admin.from('orders').select('id, status, expires_at, buyer_email').eq('id', orderId).single())
  if (order.status === 'paid') return { refused: 'paid' }
  if (order.status === 'cancelled') return { refused: 'cancelled' }
  if (order.status !== 'pending' || (order.expires_at && Date.parse(order.expires_at) <= Date.now())) return { refused: 'expired' }
  if (!settings.closes_at || Date.now() >= Date.parse(settings.closes_at) - PAYING_CLOSES_BEFORE_MS) return { refused: 'paying_closed' }
  const { data: fits, error } = await admin.rpc('registration_order_fits', { p_order_id: orderId })
  if (error) throw error
  if (fits === false) return { refused: 'full' }
  if (!order.buyer_email) return { refused: 'no_address' }
  const key = `pay-remind:${orderId}`
  return sendOnAllowance({
    claim: () => checkAndIncrement(admin, key, 1, { windowSeconds: DAY }),
    release: releaseSlot(admin, key),
    send: async () => {
      const sent = await sendSurchargeEmail(admin, orderId, { reminder: true })
      if (!sent.sent) throw new Error(sent.error ?? 'not sent')
      return { ok: true }
    },
  })
}

// „Wyślij ponownie” (spec §6): the e-mail SendGrid reported as not delivered, sent again by the path
// that built it the first time. 3 per 24 h; a mail to an order's buyer names every entry of the
// order, so its re-send is counted once per order whichever row asked (Review Focus 1).
const RESEND_LIMIT = 3
const ORDER_RESEND_KINDS = new Set(['order_confirmation', 'payment_reminder', 'surcharge_request', 'refund'])
const RESEND_THROTTLED = 'Wysłano już 3 razy w ciągu doby.'

/**
 * The open delivery issue of (registration, kind), read the way the panel reads it
 * (registration_email_issues, issueView), never from the client. With several roles (a refund's
 * payer and runner copies) `toRole` picks one; otherwise the newest that can be sent again, else
 * the newest. → null when there is none.
 */
async function openIssue(admin, eventId, registrationId, kind, toRole) {
  let query = admin.rpc('registration_email_issues', { p_event: eventId })
    .eq('registration_id', registrationId).eq('kind', kind)
  if (typeof toRole === 'string') query = query.eq('to_role', toRole)
  const { data, error } = await query
  if (error) throw error
  if (!data?.length) return null
  const reg = await single(admin.from('registrations')
    .select('id, profile_id, registered_by_profile_id, consent_state, guardian_name, guardian_profile_id, guardian_removed_at, guardian_named')
    .eq('id', registrationId).single())
  const issues = data
    .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
    .map((row) => ({ row, view: issueView(row, reg) }))
  return issues.find((i) => i.view.canResend) ?? issues[0]
}

/**
 * The dispatch of one issue → { send } (the mail, ready to go once the allowance is claimed),
 * { refused: code }, or for the two reminders { remind } (their own path claims its own
 * `pay-remind:<orderId>` allowance and sends).
 */
async function resendPlan(admin, settings, issue) {
  const { kind, to_role: toRole, registration_id: registrationId } = issue
  const orderId = issue.order_id
  if (kind === 'consent_request') return { consent: true }
  if (kind === 'payment_reminder' || kind === 'surcharge_request') {
    if (!orderId) return { refused: 'not_resendable' }
    const order = await single(admin.from('orders').select('id, kind').eq('id', orderId).maybeSingle())
    if (!order || order.kind !== (kind === 'surcharge_request' ? 'surcharge' : 'registration')) return { refused: 'not_resendable' }
    return { remind: kind === 'surcharge_request' ? () => remindSurcharge(admin, settings, orderId) : () => remindPayment(admin, settings, orderId) }
  }
  if (kind === 'order_confirmation') {
    if (!orderId) return { refused: 'not_resendable' }
    return confirmationResend(admin, orderId)
  }
  if (kind === 'free_confirmation') {
    if (toRole !== 'captain') return freeConfirmationResend(admin, registrationId)
    // A free team's confirmation goes to its captain (sendTeamConfirmation).
    const reg = await single(admin.from('registrations').select('team_id, email, status, order_id').eq('id', registrationId).single())
    if (!reg.team_id || reg.order_id || reg.status !== 'confirmed') return { refused: 'not_resendable' }
    if (!reg.email) return { refused: 'no_address' }
    return { send: () => deliverTeamConfirmation(admin, reg.team_id, reg.email) }
  }
  if (kind === 'refund') {
    if (!isUuid(issue.ref_id)) return { refused: 'not_resendable' }
    const refund = await single(admin.from('refunds')
      .select('id, order_id, order_line_id, amount, kind, dpay_status').eq('id', issue.ref_id).maybeSingle())
    if (!refund || refund.kind !== 'organizer' || refund.dpay_status !== 'accepted' || (orderId && refund.order_id !== orderId)) {
      return { refused: 'not_resendable' }
    }
    const args = await refundNoticeArgs(admin, refund)
    if (!args || args.settings.club_id !== settings.club_id) return { refused: 'not_resendable' }
    return refundResend(admin, args.settings, args.refund, toRole)
  }
  return { refused: 'not_resendable' }
}

/**
 * A resendPlan that is not the consent request's, carried out with no allowance of its own (the
 * reminders still claim their `pay-remind:<orderId>`) → { sent } | { failed } | { refused } | { throttled }.
 */
async function runPlan(plan) {
  if (plan.remind) return plan.remind()
  const sent = await trySend(plan.send)
  return sent.ok ? { sent: true } : { failed: true }
}

// „Popraw e-mail” (spec §5): organizer_edit_email's refusals, in this action's own words.
const EDIT_EMAIL_REFUSALS = {
  not_editable: [409, 'Tego adresu nie można zmienić: należy do konta tej osoby.'],
  race_day: [409, 'Od dnia zawodów nie można już zmienić adresu e-mail.'],
  duplicate: [409, 'Ten adres e-mail ma już inne zgłoszenie na te zawody.'],
  not_live: REFUSALS.not_live,
  not_found: REFUSALS.not_found,
  invalid_email: [422, EMAIL_INVALID_MESSAGE],
}

// Each edit mails the new address (the consent request), so it is capped per entry and spends the
// event's organizer-people allowance as an organizer transfer does (review: never a mail cannon).
const EMAIL_EDITS_PER_DAY = 3

/** The role an edited field's mail goes to (emailTags.js). */
const EDITED_ROLE = { email: 'runner', guardian_email: 'guardian' }

// POST { action, registrationId | orderId | teamId, … } → the organizer's actions on one entry that
// move no money (B3). The event comes from the target row, never from the client.
//   extend          { orderId | registrationId, until }  → 200 { data: { expiresAt } }
//                   „Przedłuż termin wpłaty”: up to 14 days and never past closes_at (ruling 2). It
//                   reserves no place (D6-13). 409 expired, 422 invalid_until, 409 surcharge_order
//                   for a competition change's surcharge (extend and remind_payment alike). 409
//                   voucher_order for a gift voucher order, shop_order for an extras shop order (extend,
//                   remind_payment, mark_paid_offline).
//   remind_payment  { orderId | registrationId }          → 200 { data: { sent: true } }
//                   409 paid / cancelled / expired, 409 paying_closed (from an hour before
//                   closes_at), 409 full (D6-27), 409 no_address, 429 a second within 24 h,
//                   502 email_failed when the e-mail did not go out (no allowance spent).
//   cancel          { registrationId }                    → 200 { data: { cancelled, hostWithdraw } }
//                   cancel_registration: a pending entry cancels its whole order (D6-24, no refund),
//                   a captain the whole team, a confirmed entry is cancelled without a refund.
//   edit            { registrationId, fields }            → 200 { data: { changed, ageGroupLabel } }
//                   422 invalid_person, edit_invalid, invalid_field or ineligible, each with
//                   `fields`; 409 edits_closed after closes_at.
//   rename_team     { teamId, name }                      → 200 { data: { name } }
//                   409 team_name_taken, 422 invalid_team_name.
//   partner         { registrationId, partnerId | null } → 200 { data: { partnerId, changed } }
//                   B3 „Partner”: attributes a live entry to one of the event's partners, or clears
//                   it (Plan 7). 409 not_live, 422 invalid_partner (unknown or another event's)
//                   with `fields: { partnerId }`.
//   transfer        { registrationId, person, categoryId } → 200 { data: { registrationId,
//                   consentState: 'awaiting', hostWithdraw, consentRequestSent, holderNotified } }
//                   organizer_transfer (ruling 4, any time before 00:00 Warsaw on the race day),
//                   then Plan 4's consent request to the new adult, naming the club as the source
//                   of the data, and „Pakiet przekazany” to the old holder (ruling N-1: never the new holder's name
//                   or address). 422 invalid_person with `fields`, 409 race_day / recipient_minor /
//                   price_differs / duplicate / pending_elsewhere / not_transferable / gone / …
//   mark_paid_offline { orderId | registrationId, note } → 200 { data: { outcome, registrations, emailed } }
//                   „Opłacone poza systemem”: organizer_mark_paid_offline confirms the whole order at
//                   its frozen total, as a dpay payment would (slots all or none, an expired order's
//                   uses and stock again), until 00:00 Warsaw on the race day; then the normal
//                   confirmation e-mail and consent requests (settleConfirmOutcome). The note (1..300
//                   characters) stays on the order and never reaches the runner, the audit or a log.
//                   422 invalid_note with `fields: { note }`; 409 paid / cancelled / free / erased /
//                   payment_received / race_day / unavailable / duplicate / full / voucher / stock.
//   offline_note    { orderId | registrationId, note }  → 200 { data: { note } }
//                   Changes that note. 409 not_offline for an order not marked; 422 invalid_note.
//                   409 surcharge for a competition change's surcharge order (paid online only).
//   change_competition_preview { registrationId }     → 200 { data: { entry: { registrationId, categoryId,
//                   held, offlinePaid }, targets: [{ categoryId, name, listPrice, price, difference, kind,
//                   voucherKept, extrasNotOffered, eligible, reason?, offlineAck? }] } }
//                   „Zmień konkurencję”: every other visible individual competition at change_competition's
//                   price (changeCompetitionFlow.js). An entry that cannot move at all answers its refusal
//                   (409 not_live / edits_closed / refund_pending / surcharge_open / transfer_open, 422
//                   team_competition).
//   change_competition { registrationId, categoryId, expectedDifference, requestKey, offlineAck? }
//                   change_competition, then: same price → 200 { outcome: 'moved' } and „Zmieniono
//                   konkurencję”; cheaper → the difference refunded through dpay as organizer-refund does
//                   (200 accepted, 202 „Zwrot niepotwierdzony.”, 409 rejected / insufficient_balance /
//                   refund_blocked, each with data.moved: the entry has moved whatever dpay said); an
//                   entry paid outside LESZY.RUN needs offlineAck (409 offline_paid) → 200
//                   moved_offline_refund, the club gives the difference back by hand; dearer → 200
//                   { outcome: 'surcharge', orderId, expiresAt } and the surcharge e-mail to its payer.
//                   409 price_changed with `difference`, 422s with `fields: { categoryId }`, 503 when a
//                   dpay refund is needed and dpay is not configured. The same requestKey is a replay.
//   surcharge_cancel { orderId }                       → 200 { data: { cancelled: true } }
//                   cancel_surcharge; 409 paid / expired / cancelled, 409 not_surcharge for another order.
//   surcharge_remind { orderId }                       → 200 { data: { sent: true } }
//                   The surcharge e-mail again, as remind_payment (same `pay-remind:<orderId>` allowance).
//   resend_email    { registrationId, kind, toRole? }   → 200 { data: { sent: true } }
//                   „Wyślij ponownie”: the mail of the entry's open delivery issue of that kind
//                   (registration_email_issues), sent again by the path that built it (spec §6).
//                   404 when there is no open issue of that kind, 409 not_resendable (a bounce or a
//                   suppression on an unchanged address, or nothing left to send), 409 no_address,
//                   429 past 3 per 24 h (`email-resend:order:<orderId>` for a mail to an order's
//                   buyer, else `email-resend:<registrationId>`; the reminders' and the consent
//                   request's own allowances apply too), 502 email_failed (every allowance given back).
//   edit_email      { registrationId, email }           → 200 { data: { field, resent: [kind] } }
//                   „Popraw e-mail” (spec §5): organizer_edit_email corrects an added adult's address
//                   (field 'email', the participant's too) or a named parent's ('guardian_email'),
//                   links an account that already uses it, takes it off SendGrid's suppression
//                   lists, then sends the open consent request to it (always, rotated) and every
//                   other failed mail of that address that can be sent again, with no re-send
//                   allowance. A failed send leaves the edit in place (absent from `resent`).
//                   422 invalid_email with `fields.email`, 409 email_retired / not_editable /
//                   race_day (from 00:00 Warsaw on event_date; allowed after closes_at) / duplicate
//                   (the runner's address on another live entry) / not_live.
//   email_details   { registrationId }                  → 200 { data: { field, email } }
//                   What „Popraw e-mail” shows (spec §4: the current address, shown only there): the
//                   address of the entry's open delivery issue the organizer may correct (issueView's
//                   canEdit, the panel's own rule), 'email' or 'guardian_email'. 404 when no open issue
//                   of the entry is editable. A read: nothing is logged, as for change_competition_preview.
//   cancel_shop_order { orderId, eventId? }            → 200 { data: { cancelled: true } }
//                   „Anuluj zamówienie” on an unpaid purchase without an entry: cancel_order, which
//                   gives the pieces back. A payment that still arrives is refunded in full. 409 paid /
//                   cancelled / expired, 409 not_shop_order for another kind, 404 when eventId is not its event.
// The owner or an admin of the event's club: a member 403, an outsider or a disabled club 404, an
// unknown target 404. Every change writes one organizer_actions row naming its target; no personal
// value goes into the payload or a log.
Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })
  const session = await getSession(req, admin)
  if (!session) return json({ error: 'Authorization required' }, 401, req)

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }

  try {
    const action = body?.action
    if (!ACTIONS.includes(action)) return json({ error: 'Nieznana operacja.', code: 'invalid_action' }, 400, req)
    const target = await targetOf(admin, action, body)
    if (!target) return json(NOT_FOUND, 404, req)
    const loaded = await loadOrganizerEvent(admin, target.eventId, session, { write: true, req })
    if (loaded instanceof Response) return loaded
    const { settings } = loaded
    const actor = session.userId
    const log = (name, targetId, payload = null) => logOrganizerAction(admin, req, {
      actorId: actor, clubId: settings.club_id, eventId: settings.event_id, action: name, target: targetId, payload,
    })

    if ((action === 'extend' || action === 'remind_payment') && target.orderKind === 'surcharge') {
      return refuse(req, 'surcharge_order')
    }
    if ((action === 'extend' || action === 'remind_payment' || action === 'mark_paid_offline') && target.orderKind === 'voucher') {
      return refuse(req, 'voucher_order')
    }
    if ((action === 'extend' || action === 'remind_payment' || action === 'mark_paid_offline') && target.orderKind === 'shop') {
      return refuse(req, 'shop_order')
    }

    if (action === 'cancel_shop_order') {
      // The event is the order's own; the panel names the one it shows, and another is refused.
      if (body.eventId !== undefined && body.eventId !== target.eventId) return json(NOT_FOUND, 404, req)
      if (target.orderKind !== 'shop') return json({ error: 'To nie jest zamówienie ze sklepiku.', code: 'not_shop_order' }, 409, req)
      const { data: done, error } = await admin.rpc('cancel_order', { p_order_id: target.orderId, p_reason: 'organizer_cancelled' })
      if (error) throw error
      if (!done) {
        const { status } = await single(admin.from('orders').select('status').eq('id', target.orderId).single())
        return json({ error: SHOP_CANCEL_REFUSALS[status], code: status }, 409, req)
      }
      await log('shop_order_cancelled', target.orderId)
      return json({ data: { cancelled: true } }, 200, req)
    }

    if (action === 'extend') {
      const until = typeof body.until === 'string' ? new Date(body.until) : null
      const untilFields = () => ({ until: REFUSALS.invalid_until[1] })
      if (!until || Number.isNaN(until.getTime())) return refuse(req, 'invalid_until', untilFields())
      const { data, error } = await admin.rpc('extend_order_window', {
        p_order_id: target.orderId, p_until: until.toISOString(), p_actor: actor,
      })
      if (error) return refusalOrThrow(req, error, untilFields)
      await log('window_extended', target.orderId, { until: data })
      return json({ data: { expiresAt: data } }, 200, req)
    }

    if (action === 'remind_payment') {
      const out = await remindPayment(admin, settings, target.orderId)
      if (out.refused) return refuse(req, out.refused)
      if (out.throttled) {
        return json({ error: 'Przypomnienie o wpłacie można wysłać raz na dobę.', code: 'throttled' }, 429, req,
          { 'Retry-After': String(out.throttled) })
      }
      if (out.failed) {
        return json({ error: 'Nie udało się wysłać przypomnienia. Spróbuj ponownie za chwilę.', code: 'email_failed' }, 502, req)
      }
      await log('payment_reminded', target.orderId, { sent: true })
      return json({ data: { sent: true } }, 200, req)
    }

    if (action === 'cancel') {
      const { data, error } = await admin.rpc('cancel_registration', {
        p_registration_id: target.registrationId, p_reason: 'organizer', p_actor: actor,
      })
      if (error) return refusalOrThrow(req, error)
      const cancelled = data?.cancelled ?? []
      const hostWithdraw = data?.hostWithdraw === true
      await log('registration_cancelled', target.registrationId, { cancelled, hostWithdraw })
      return json({ data: { cancelled, hostWithdraw } }, 200, req)
    }

    if (action === 'edit') {
      const checked = await checkEdit(admin, settings, target.registrationId, body.fields)
      if (checked.invalid) {
        return json({ error: 'Popraw zaznaczone pola.', code: 'invalid_person', fields: checked.invalid }, 422, req)
      }
      const fields = Object.fromEntries(checked.keys.map((k) => [k, body.fields[k]]))
      const { data, error } = await admin.rpc('organizer_edit_registration', {
        p_registration_id: target.registrationId, p_fields: fields, p_actor: actor,
      })
      if (error) {
        return refusalOrThrow(req, error, (code) => (code === 'ineligible'
          ? { birthDate: REFUSALS.ineligible[1] }
          : Object.fromEntries(checked.keys.map((k) => [k, FIELD_MESSAGE]))))
      }
      // Which fields, never their values: the audit keeps no personal data the purge would miss.
      await log('registration_edited', target.registrationId, { fields: checked.keys, changed: data?.changed === true })
      return json({ data: { changed: data?.changed === true, ageGroupLabel: data?.ageGroupLabel ?? null } }, 200, req)
    }

    if (action === 'partner') {
      // Clearing takes an explicit null: a missing or misnamed key must not wipe the attribution.
      // Every 422 names the field, so PartnerDialog marks the choice (9b).
      const partnerFields = () => ({ partnerId: REFUSALS.invalid_partner[1] })
      if (!('partnerId' in body)) return refuse(req, 'invalid_partner', partnerFields())
      const { partnerId } = body
      if (partnerId !== null && !isUuid(partnerId)) return refuse(req, 'invalid_partner', partnerFields())
      const { data, error } = await admin.rpc('set_registration_partner', {
        p_registration_id: target.registrationId, p_partner_id: partnerId, p_actor: actor,
      })
      if (error) return refusalOrThrow(req, error, partnerFields)
      await log('registration_partner_set', target.registrationId, { partnerId, changed: data?.changed === true })
      return json({ data: { partnerId, changed: data?.changed === true } }, 200, req)
    }

    if (action === 'transfer') {
      // Ruling 4: after transfer_until the organizer types the recipient in, until 00:00 Warsaw on
      // the race day. The new entry is an adult awaiting consent: Plan 4's request follows, naming
      // the organizer as the source of the data (carry T7 c).
      const categoryId = body.categoryId
      const competition = isUuid(categoryId)
        ? await single(admin.from('competitions').select('*').eq('category_id', categoryId).eq('event_id', settings.event_id).maybeSingle())
        : null
      if (!competition) {
        return json({ error: 'Popraw zaznaczone pola.', code: 'invalid_person', fields: { categoryId: 'Wybierz konkurencję.' } }, 422, req)
      }
      const context = (await personContexts(admin, settings, [competition])).get(competition.category_id)
      const checked = validatePerson(body.person ?? {}, { ...context, now: new Date() })
      if (!checked.ok) return json({ error: 'Popraw zaznaczone pola.', code: 'invalid_person', fields: checked.errors }, 422, req)
      const { isMinor: _minor, ...person } = checked.value
      // Final review M-1: each transfer e-mails a consent request to an address the organizer typed,
      // so it spends the event's organizer-people allowance, as an organizer's squad edit does
      // (100 per event per 24 h, fail closed). A refused transfer gives its slot back.
      const peopleKey = `organizer-people:${settings.event_id}`
      const claim = await checkAndIncrement(admin, peopleKey, ORGANIZER_PEOPLE_PER_DAY, { windowSeconds: DAY })
      if (!claim.allowed) {
        return json({ error: 'Zbyt wiele prób. Spróbuj ponownie później.', code: 'throttled' }, 429, req,
          { 'Retry-After': String(claim.retryAfterSec ?? 60) })
      }
      const { data, error } = await callTransferRpc(admin, 'organizer_transfer', {
        p_registration_id: target.registrationId, p_person: person, p_category_id: competition.category_id, p_actor: actor,
      })
      if (error) {
        try { await releaseSlot(admin, peopleKey)() } catch (err) { console.error('organizer-entry-action: slot not given back:', err?.message) }
        const refused = organizerTransferRefusal(error.message)
        if (!refused) throw error
        return json(refused.body, refused.status, req)
      }
      // The entry has moved: nothing below may turn that into a 500 (M-1). A failure is logged by
      // id and reported as not sent; registration-jobs issues a missing consent request and
      // re-sends the old holder's notice.
      let consentRequestSent = false
      let holderNotified = false
      try {
        const club = settings.club_id
          ? await single(admin.from('clubs').select('name').eq('id', settings.club_id).maybeSingle())
          : null
        consentRequestSent = (await issueConsentRequests(admin, [data.registrationId],
          { registeredBy: club?.name?.trim() || 'Organizator zawodów' })) > 0
      } catch (err) {
        console.error('organizer-entry-action: consent request not issued:', `registration ${data.registrationId}`, err?.message)
      }
      // M-2: the old holder is told the package moved; ruling N-1: never to whom.
      holderNotified = await sendAcceptedTransferEmail(admin, {
        id: data.transferId, kind: 'organizer', status: 'accepted', event_id: settings.event_id,
        registration_id: target.registrationId, new_registration_id: data.registrationId,
      }, 'holder_emailed_at')
      const hostWithdraw = data.hostWithdraw === true
      // Ids only: the recipient's data stays out of the audit row.
      try {
        await log('registration_transferred', target.registrationId,
          { newRegistrationId: data.registrationId, categoryId: competition.category_id, hostWithdraw })
      } catch (err) {
        console.error('organizer-entry-action: transfer not logged:', target.registrationId, err?.message)
      }
      return json({
        data: { registrationId: data.registrationId, consentState: 'awaiting', hostWithdraw, consentRequestSent, holderNotified },
      }, 200, req)
    }

    if (action === 'change_competition_preview') {
      const preview = await changePreview(admin, target.registrationId)
      if (!preview) return json(NOT_FOUND, 404, req)
      if (preview.refusal) return changeAnswer(req, { refused: preview.refusal })
      return json({ data: preview }, 200, req)
    }

    if (action === 'change_competition') {
      const { categoryId, expectedDifference, requestKey } = body
      if (!isUuid(categoryId)) return changeAnswer(req, { refused: 'not_found' })
      if (!Number.isInteger(expectedDifference) || !isUuid(requestKey)) {
        return json({ error: 'Nieprawidłowe żądanie.', code: 'invalid_request' }, 400, req)
      }
      let cfg = null
      try {
        cfg = dpayConfig(Deno.env)
      } catch (err) {
        if (!(err instanceof DpayConfigError)) throw err
        console.error('organizer-entry-action: dpay not configured:', err.message)
      }
      const out = await runChange(admin, cfg, {
        registrationId: target.registrationId, categoryId, expectedDifference, requestKey,
        actor, actorKind: 'organizer', offlineAck: body.offlineAck === true,
      }, { log })
      if (out.refused) return changeAnswer(req, out)
      const data = { outcome: out.outcome, grosze: out.grosze, categoryId: out.toCategoryId, emailed: out.emailed }
      if (out.outcome === 'surcharge') return json({ data: { ...data, orderId: out.orderId, expiresAt: out.expiresAt } }, 200, req)
      if (out.outcome !== 'refund') return json({ data }, 200, req)
      // The difference refund, answered as organizer-refund answers a refund in that state; the
      // entry has moved whatever dpay said.
      const refundData = { ...data, status: out.refund.status, refundIds: out.refund.refundIds, moved: true }
      if (out.refund.status === 'accepted') return json({ data: refundData }, 200, req)
      if (out.refund.status === 'unknown') return json({ data: refundData, message: 'Zwrot niepotwierdzony.' }, 202, req)
      const code = out.refund.status === 'blocked' ? 'refund_blocked' : out.refund.status
      return json({ error: CHANGE_REFUND[out.refund.status] ?? CHANGE_REFUND.rejected, code, data: refundData }, 409, req)
    }

    if (SURCHARGE_ACTIONS.has(action)) {
      if (target.orderKind !== 'surcharge') return refuse(req, 'not_surcharge')
      if (action === 'surcharge_cancel') {
        const { data, error } = await admin.rpc('cancel_surcharge', { p_order_id: target.orderId, p_reason: 'organizer_cancelled' })
        if (error) return refusalOrThrow(req, error)
        if (!data?.cancelled) return refuse(req, data?.status === 'paid' ? 'paid' : data?.status === 'expired' ? 'expired' : 'cancelled')
        await log('surcharge_cancelled', target.orderId)
        return json({ data: { cancelled: true } }, 200, req)
      }
      const out = await remindSurcharge(admin, settings, target.orderId)
      if (out.refused) return refuse(req, out.refused)
      if (out.throttled) {
        return json({ error: 'Przypomnienie o dopłacie można wysłać raz na dobę.', code: 'throttled' }, 429, req,
          { 'Retry-After': String(out.throttled) })
      }
      if (out.failed) {
        return json({ error: 'Nie udało się wysłać przypomnienia. Spróbuj ponownie za chwilę.', code: 'email_failed' }, 502, req)
      }
      await log('surcharge_reminded', target.orderId, { sent: true })
      return json({ data: { sent: true } }, 200, req)
    }

    if (action === 'mark_paid_offline' || action === 'offline_note') {
      const note = offlineNote(body.note)
      if (!note) return refuse(req, 'invalid_note', { note: REFUSALS.invalid_note[1] })
      if (action === 'offline_note') {
        const { data, error } = await admin.from('orders').update({ offline_note: note })
          .eq('id', target.orderId).not('paid_offline_at', 'is', null).select('id')
        if (error) throw error
        if (!data?.length) return refuse(req, 'not_offline')
        // The note is the club's text and may name people: ids only in the audit.
        await log('offline_note_edited', target.orderId)
        return json({ data: { note } }, 200, req)
      }
      const { data, error } = await admin.rpc('organizer_mark_paid_offline', {
        p_order_id: target.orderId, p_actor: actor, p_note: note,
      })
      if (error) return refusalOrThrow(req, error, () => ({ note: REFUSALS.invalid_note[1] }))
      const registrations = data?.registrations ?? []
      // The order is paid in the database: what follows never turns that into a 500. The confirmation
      // is claimed on the order (a failure is re-sent by registration-jobs), the consent requests are
      // issued once each (the job issues a missing one).
      let emailed = false
      try {
        const settled = await settleConfirmOutcome(admin, null, { outcome: data?.outcome, orderId: target.orderId })
        emailed = settled?.emailed === true
      } catch (err) {
        console.error('organizer-entry-action: offline confirmation follow-up failed:', target.orderId, err?.message)
      }
      try {
        await log('order_marked_paid_offline', target.orderId, { registrations, outcome: data?.outcome ?? null })
      } catch (err) {
        console.error('organizer-entry-action: offline mark not logged:', target.orderId, err?.message)
      }
      return json({ data: { outcome: data?.outcome ?? null, registrations, emailed } }, 200, req)
    }

    if (action === 'resend_email') {
      const found = typeof body.kind === 'string'
        ? await openIssue(admin, settings.event_id, target.registrationId, body.kind, body.toRole)
        : null
      if (!found) return json(NOT_FOUND, 404, req)
      if (!found.view.canResend) return refuse(req, 'not_resendable')
      const issue = found.row
      const plan = await resendPlan(admin, settings, issue)
      if (plan.refused) return refuse(req, plan.refused)

      const key = ORDER_RESEND_KINDS.has(issue.kind) && issue.to_role === 'buyer' && issue.order_id
        ? `email-resend:order:${issue.order_id}`
        : `email-resend:${target.registrationId}`
      const throttled = (retryAfter, error = RESEND_THROTTLED) =>
        json({ error, code: 'throttled' }, 429, req, { 'Retry-After': String(retryAfter ?? 60) })
      const failed = () => json({ error: 'Nie udało się wysłać e-maila. Spróbuj ponownie za chwilę.', code: 'email_failed' }, 502, req)
      // Fail closed: this sends e-mail to an address somebody else typed.
      const slot = await checkAndIncrement(admin, key, RESEND_LIMIT, { windowSeconds: DAY, failOpen: false })
      if (!slot.allowed) return throttled(slot.retryAfterSec)
      const keys = [key]
      const giveBack = async () => {
        for (const k of keys) {
          try { await releaseSlot(admin, k)() } catch (err) { console.error('organizer-entry-action: resend slot not given back:', err?.message) }
        }
      }

      let out
      try {
        if (!plan.consent) {
          out = await runPlan(plan)
          if (out.throttled) {
            await giveBack()
            return throttled(out.throttled, issue.kind === 'surcharge_request'
              ? 'Przypomnienie o dopłacie można wysłać raz na dobę.'
              : 'Przypomnienie o wpłacie można wysłać raz na dobę.')
          }
        } else if (plan.consent) {
          // Remind-consent's own 3 per 24 h counts this too (spec §6).
          const consentKey = `consent-remind:${target.registrationId}`
          const consentSlot = await checkAndIncrement(admin, consentKey, RESEND_LIMIT, { windowSeconds: DAY, failOpen: false })
          if (!consentSlot.allowed) {
            await giveBack()
            return throttled(consentSlot.retryAfterSec, 'Prośbę o zgodę można wysłać najwyżej 3 razy na dobę.')
          }
          keys.push(consentKey)
          // A first-mail wording: whoever it was for never got the link.
          const sent = await rotateAndSend(admin, target.registrationId, { reminder: false })
          out = sent === 'sent' ? { sent: true } : sent === 'not_awaiting' ? { refused: 'not_resendable' } : { failed: true }
        }
      } catch (err) {
        await giveBack()
        throw err
      }
      if (!out.sent) {
        await giveBack()
        if (out.refused) return refuse(req, out.refused)
        return failed()
      }
      // Ids only: never the address the mail went to.
      try {
        await log('email_resent', target.registrationId, { registrationId: target.registrationId, kind: issue.kind })
      } catch (err) {
        console.error('organizer-entry-action: resend not logged:', target.registrationId, err?.message)
      }
      return json({ data: { sent: true } }, 200, req)
    }

    if (action === 'email_details') {
      const read = await admin.rpc('registration_email_issues', { p_event: settings.event_id })
        .eq('registration_id', target.registrationId)
      if (read.error) throw read.error
      const reg = await single(admin.from('registrations')
        .select('id, email, guardian_email, profile_id, registered_by_profile_id, consent_state, guardian_name, guardian_profile_id, guardian_removed_at, guardian_named')
        .eq('id', target.registrationId).single())
      // „Popraw e-mail” stops at 00:00 Warsaw on race day, as loadEntries' editOpen.
      const editOpen = !settings.event_date || new Date() < warsawDayStart(settings.event_date)
      const editable = (read.data ?? []).map((i) => issueView(i, reg, { editOpen })).find((v) => v.canEdit)
      const field = editable ? (editable.toRole === 'guardian' ? 'guardian_email' : 'email') : null
      if (!field || !reg[field]) return json(NOT_FOUND, 404, req)
      return json({ data: { field, email: reg[field] } }, 200, req)
    }

    if (action === 'edit_email') {
      const email = typeof body.email === 'string' ? normalizeEmail(body.email) : ''
      if (!isValidEmail(email)) {
        return json({ error: EMAIL_INVALID_MESSAGE, code: 'invalid_email', fields: { email: EMAIL_INVALID_MESSAGE } }, 422, req)
      }
      if (await isEmailRetired(admin, email)) return json({ error: RETIRED_EMAIL_MESSAGE, code: 'email_retired' }, 409, req)
      // Fail closed, both before the RPC; both given back when the edit is refused or fails.
      const editKey = `email-edit:${target.registrationId}`
      const peopleKey = `organizer-people:${settings.event_id}`
      const claimed = []
      const giveBackEdit = async () => {
        for (const k of claimed) {
          try { await releaseSlot(admin, k)() } catch (err) { console.error('organizer-entry-action: edit slot not given back:', err?.message) }
        }
      }
      const editSlot = await checkAndIncrement(admin, editKey, EMAIL_EDITS_PER_DAY, { windowSeconds: DAY, failOpen: false })
      if (!editSlot.allowed) {
        return json({ error: 'Adres tego zgłoszenia zmieniono już 3 razy w ciągu doby.', code: 'throttled' }, 429, req,
          { 'Retry-After': String(editSlot.retryAfterSec ?? 60) })
      }
      claimed.push(editKey)
      const peopleSlot = await checkAndIncrement(admin, peopleKey, ORGANIZER_PEOPLE_PER_DAY, { windowSeconds: DAY, failOpen: false })
      if (!peopleSlot.allowed) {
        await giveBackEdit()
        return json({ error: 'Zbyt wiele zmian w zgłoszeniach tego wydarzenia w ciągu doby. Spróbuj ponownie później.', code: 'throttled' }, 429, req,
          { 'Retry-After': String(peopleSlot.retryAfterSec ?? 60) })
      }
      claimed.push(peopleKey)
      // Read before the update: an issue is open only while its address is the entry's current one,
      // so after the edit the failed mails would no longer be listed.
      let issues, data, error
      try {
        const read = await admin.rpc('registration_email_issues', { p_event: settings.event_id })
          .eq('registration_id', target.registrationId)
        if (read.error) throw read.error
        issues = read.data
        ;({ data, error } = await admin.rpc('organizer_edit_email', {
          p_registration: target.registrationId, p_email: email, p_actor: actor,
        }))
      } catch (err) {
        await giveBackEdit()
        throw err
      }
      if (error) {
        await giveBackEdit()
        const refusal = EDIT_EMAIL_REFUSALS[error.message]
        if (!refusal) throw error
        const fields = refusal[0] === 422 ? { email: refusal[1] } : undefined
        return json({ error: refusal[1], code: error.message, ...(fields ? { fields } : {}) }, refusal[0], req)
      }
      const field = data.field
      // The address is saved: nothing below turns that into an error (a failed re-send is resent: []).
      const resent = []
      try {
        await clearSuppressions(email)
        // An open consent request always goes to the new address, so the link that went to the
        // wrong one dies, whether or not its mail failed; it is never sent twice.
        if (await rotateAndSend(admin, target.registrationId, { reminder: false }) === 'sent') resent.push('consent_request')
        // Every other failed mail of the edited address that can be sent again: the address changed,
        // so a bounce is worth a new try too. No re-send allowance is spent (spec §5).
        const role = EDITED_ROLE[field]
        for (const issue of issues ?? []) {
          if (issue.to_role !== role || issue.kind === 'consent_request' || !RESENDABLE_KINDS.includes(issue.kind)) continue
          try {
            const plan = await resendPlan(admin, settings, issue)
            if (plan.refused || plan.consent) continue
            if ((await runPlan(plan)).sent) resent.push(issue.kind)
          } catch (err) {
            console.error('organizer-entry-action: re-send after an e-mail edit failed:', target.registrationId, issue.kind, err?.message)
          }
        }
      } catch (err) {
        console.error('organizer-entry-action: follow-up of an e-mail edit failed:', target.registrationId, err?.message)
      }
      // Ids and field names only: never the address.
      try {
        await log('entry_email_changed', target.registrationId,
          { registrationId: target.registrationId, field, linkedProfile: data.linkedProfile ?? null, resent })
      } catch (err) {
        console.error('organizer-entry-action: e-mail edit not logged:', target.registrationId, err?.message)
      }
      return json({ data: { field, resent } }, 200, req)
    }

    // rename_team
    const { data, error } = await admin.rpc('rename_team', { p_team_id: target.teamId, p_name: body.name ?? '', p_actor: actor })
    if (error) return refusalOrThrow(req, error, () => ({ name: TEAM_NAME_MESSAGE }))
    await log('team_renamed', target.teamId)
    return json({ data: { name: data } }, 200, req)
  } catch (err) {
    console.error('organizer-entry-action error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
