import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { checkAndIncrement } from '../_shared/throttle.js'
import { dpayConfig, transactionDetails } from '../_shared/dpay.js'
import { isUuid } from '../_shared/registration/organizerEvent.js'
import { orderForSession } from '../_shared/registration/orderAccess.js'
import { json, NOT_FOUND } from '../_shared/registration/registrationRequest.js'
import { loadOrderView, logPaymentEvent, orderAmountsOf, settleConfirmOutcome } from '../_shared/registration/orderFlow.js'
import { transferViews } from '../_shared/registration/transfers.js'
import { acceptedRefundTotals, latePaymentOf } from '../_shared/registration/refundedTotals.js'

// The poll fallback for a missing IPN: only attempts older than this are asked about (dpay's
// IPN normally lands first), at most this many, and at most once per order per CHECK_GAP_MS.
const ATTEMPT_AGE_MS = 15_000
const CHECK_GAP_MS = 10_000
const MAX_CHECKS = 3
// dpay statuses meaning the money arrived (the official SDK's isPaid reads both).
const PAID = new Set(['paid', 'captured'])
// Status reads per order and hour (the order page polls while it waits).
const STATUS_LIMIT = 120

// Asks dpay about the newest unpaid attempts and confirms a paid one, exactly as an IPN
// would (confirm_order is idempotent per attempt, so a late IPN for the same transaction
// gets already_confirmed). The claim is one UPDATE: of two concurrent calls only one polls.
async function poll(admin, req, orderId) {
  const cutoff = new Date(Date.now() - ATTEMPT_AGE_MS).toISOString()
  const { data: attempts, error } = await admin.from('payment_attempts')
    .select('id, dpay_transaction_id, created_at').eq('order_id', orderId).eq('status', 'created')
    .lt('created_at', cutoff).order('created_at', { ascending: false }).limit(MAX_CHECKS)
  if (error) throw error
  if (!attempts?.length) return

  const since = new Date(Date.now() - CHECK_GAP_MS).toISOString()
  const { data: claimed, error: cErr } = await admin.from('orders')
    .update({ last_status_check_at: new Date().toISOString() })
    .eq('id', orderId).eq('status', 'pending')
    .or(`last_status_check_at.is.null,last_status_check_at.lt.${since}`)
    .select('id')
  if (cErr) throw cErr
  if (!claimed?.length) return

  let cfg
  try {
    cfg = dpayConfig(Deno.env)
  } catch (err) {
    console.error('order-status:', err?.message)
    return
  }

  for (const a of attempts) {
    let details
    try {
      details = await transactionDetails(cfg, a.dpay_transaction_id)
    } catch (err) {
      await logPaymentEvent(admin, {
        kind: 'status_check', orderId, attemptId: a.id,
        payload: { txn: a.dpay_transaction_id, ok: false, httpStatus: err?.httpStatus ?? null, message: err?.message ?? null },
      })
      continue
    }
    await logPaymentEvent(admin, {
      kind: 'status_check', orderId, attemptId: a.id,
      payload: { txn: a.dpay_transaction_id, status: details.status, grosze: details.grosze, raw: details.raw },
    })
    // Fail closed: an unrecognised status or amount never confirms.
    if (!PAID.has(details.status) || !Number.isSafeInteger(details.grosze)) continue
    const { data: outcome, error: rpcErr } = await admin.rpc('confirm_order', {
      p_order_id: orderId, p_txn: a.dpay_transaction_id, p_grosze: details.grosze, p_source: 'poll',
    })
    if (rpcErr) {
      console.error('order-status: confirm_order failed:', rpcErr.message)
      continue
    }
    await settleConfirmOutcome(admin, cfg, { ...outcome, orderId, txn: a.dpay_transaction_id })
  }
}

/**
 * The transfer block of the buyer's own lines of a paid order → Map(registrationId → block), through
 * the same transferViews as my-event-registrations. Lines of anybody else (an added adult, a child,
 * a handed-on line) get nothing: only the holder transfers, and nobody else's invite is shown.
 */
async function ownTransferViews(admin, view, userId) {
  if (view.order.status !== 'paid' || !view.settings?.event_id) return new Map()
  const ids = view.lines.filter((l) => !l.transferred && l.profileId && l.profileId === userId).map((l) => l.registrationId)
  if (!ids.length) return new Map()
  const [{ data: regs, error }, { data: settings, error: sErr }] = await Promise.all([
    admin.from('registrations').select('id, profile_id, status, email, guardian_profile_id, birth_date, team_id, consent_state').in('id', ids),
    admin.from('registration_settings').select('event_date, transfer_enabled, transfer_until').eq('event_id', view.settings.event_id).single(),
  ])
  if (error) throw error
  if (sErr) throw sErr
  return transferViews(admin, regs ?? [], settings, userId)
}

/**
 * A gift voucher order's voucher as its buyer sees it (null until the payment issued it, and for good
 * when the payment was refunded instead). The code is in this answer only: the session is the buyer's.
 */
async function voucherBlock(admin, view) {
  const v = view.voucher
  if (!v) return null
  const s = view.settings
  // The organizer printed on the voucher: the club's public name, logo and website (else the event's
  // own page), as RA1's „Organizator” shows them. Never the NIP, address or IBAN.
  let organizer = null
  if (s?.club_id) {
    const [{ data: club, error: cErr }, { data: site, error: sErr }] = await Promise.all([
      admin.from('clubs').select('name, logo_url, website_url').eq('id', s.club_id).maybeSingle(),
      admin.from('registration_settings').select('website_url').eq('event_id', s.event_id).maybeSingle(),
    ])
    if (cErr || sErr) console.error('order-status: organizer read failed:', (cErr ?? sErr).message)
    if (club?.name) {
      organizer = { name: club.name, logoUrl: club.logo_url ?? null, websiteUrl: club.website_url ?? site?.website_url ?? null }
    }
  }
  return {
    code: v.code,
    status: v.status,
    validUntil: v.validUntil,
    inUse: v.inUse,
    refundPending: v.refundPending,
    competition: v.competition,
    isKids: v.isKids === true,
    categoryId: v.categoryId,
    occasion: v.occasion,
    dedication: v.dedication,
    from: v.from,
    event: { name: s?.name ?? null, slug: s?.slug ?? null, eventDate: s?.event_date ?? null, place: s?.town_label ?? null, organizer },
  }
}

// POST { orderId } → 200 { data: { kind: 'registration' | 'surcharge' | 'voucher' | 'shop', status, expiresAt, lines: [{ registrationId, name, firstName,
//   role: self|adult|minor, consentState: accepted|awaiting|office, canFixAddress, competition, ageGroupLabel,
//   kidsGroupLabel (a child's kids' group, else null), mine (the line is the buyer's own entry),
//   startTime, amount, teamId, teamName, isCaptain, transferred (Plan 7: the package was handed on;
//   then role, consentState and ageGroupLabel are null and mine false), transfer (Plan 7, RA5: the
//   my-event-registrations block { allowed, until, pending } on the buyer's own line of a paid order,
//   null on every other line) }], paidOffline (paid at the organizer, never the note), amounts (+ refunded: grosze dpay paid back), event: { slug, name }, closesAt, full, cancelledReason } }
// A surcharge (a competition change paid online) adds fromCompetition, toCompetition, startTime,
// total and lateRefund (a late payment refunded in full; no person's name), and has lines: [].
// A gift voucher order (kind 'voucher') adds total, lateRefund and voucher: { code, status, validUntil,
// inUse (an entry awaiting payment has taken the code), refundPending (the organizer's refund of it
// is reserved, not settled: the code is out of use), competition, isKids (a kids competition), categoryId (the voucher's competition, for its link), occasion, dedication, from,
// event: { name, slug, eventDate, place, organizer: { name, logoUrl, websiteUrl } | null } } | null, lines: [].
// An extras shop order (kind 'shop') adds total, latePayment ('none' | 'returning' | 'unclear' | 'unknown',
// refundedTotals.js, for an expired or cancelled order, else null) and shop: { items: [{ lineId, name, variant,
// qty, amount, refunded (grosze dpay paid back for the line), withdrawnAt (withdraw-shop-order's, or null) }], pickup: { place, hours, date } (the
// current one, or with pickupRemoved true the last one the buyer was told of), pickupChanged (it is not the one the
// buyer ticked last: an unpaid order needs a new tick, sent to pay-order), pickupRemoved, contact:
// { email, phone } }, a paid one buyer: { name, email } (null both once erased), lines: [], and closesAt null: it is payable until expiresAt.
// The order page's state, for the buyer only (401 without a session, 404 otherwise). While the
// order is pending and dpay may have taken the money without an IPN reaching us, it asks dpay
// (see poll) before answering.
Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }

  try {
    const session = await getSession(req, admin)
    if (!session) return json({ error: 'Authorization required' }, 401, req)
    const orderId = body?.orderId
    if (!isUuid(orderId)) return json(NOT_FOUND, 404, req)

    const head = await orderForSession(admin, orderId, session, 'id, status')
    if (!head) return json(NOT_FOUND, 404, req)
    const throttle = await checkAndIncrement(admin, `status:${orderId}`, STATUS_LIMIT, { failOpen: true, windowSeconds: 3600 })
    if (!throttle.allowed) {
      return json({ error: 'Zbyt wiele prób. Spróbuj ponownie później.' }, 429, req,
        { 'retry-after': String(throttle.retryAfterSec) })
    }

    if (head.status === 'pending') {
      try {
        await poll(admin, req, orderId)
      } catch (err) {
        console.error('order-status: poll failed:', err?.message)
      }
    }

    const view = await loadOrderView(admin, orderId)
    // P3-R15: an unpaid order holds no place. When the paid entries already fill the
    // competition the page says so instead of offering „Zapłać” (pay-order refuses too).
    let full = false
    if (view.order.status === 'pending') {
      const { data: fits, error: fitErr } = await admin.rpc('registration_order_fits', { p_order_id: orderId })
      if (fitErr) console.error('order-status: registration_order_fits failed:', fitErr.message)
      else full = fits === false
    }
    // The payment's own answer never fails on the transfer block: without it the line shows no action.
    let transfers = new Map()
    try {
      transfers = await ownTransferViews(admin, view, session.userId)
    } catch (err) {
      console.error('order-status: transfer views failed:', err?.message)
    }
    const refunded = (await acceptedRefundTotals(admin, [orderId])).get(orderId) ?? 0
    // A competition change's surcharge (kind 'surcharge'): the move it pays for, no entry lines and
    // so no consent or transfer block on the page. A gift voucher order (kind 'voucher'): its voucher.
    // An extras shop order (kind 'shop'): its products and pickup.
    let kindFields = {}
    if (view.kind === 'shop') {
      const ended = view.order.status === 'expired' || view.order.status === 'cancelled'
      kindFields = { total: view.order.total, latePayment: ended ? await latePaymentOf(admin, orderId) : null, shop: view.shop }
      // „Odstąp od umowy tutaj” starts with the buyer's own name and address.
      if (view.order.status === 'paid') kindFields.buyer = { name: view.order.buyer_name, email: view.order.buyer_email }
    } else if (view.kind !== 'registration') {
      // lateRefund: a payment that arrived when the surcharge could no longer move the entry (or the
      // voucher could no longer be issued) is being
      // (or was) paid back in full (confirm_order's late_refund, an automatic refund not rejected).
      const { data: late, error: lateErr } = await admin.from('refunds').select('id')
        .eq('order_id', orderId).eq('kind', 'automatic').neq('dpay_status', 'rejected').limit(1)
      if (lateErr) console.error('order-status: late refund read failed:', lateErr.message)
      kindFields = view.kind === 'surcharge'
        ? {
            fromCompetition: view.surcharge.fromCompetition,
            toCompetition: view.surcharge.toCompetition,
            startTime: view.surcharge.startTime,
            total: view.order.total,
            lateRefund: (late ?? []).length > 0,
          }
        : {
            total: view.order.total,
            lateRefund: (late ?? []).length > 0,
            voucher: await voucherBlock(admin, view),
          }
    }
    return json({
      data: {
        kind: view.kind,
        ...kindFields,
        status: view.order.status,
        // „Opłacone u organizatora”: the organizer marked it paid outside the system. The club's
        // note on it never leaves the organizer panel.
        paidOffline: view.order.paid_offline_at != null,
        expiresAt: view.order.expires_at,
        lines: view.lines.map((l) => ({
          registrationId: l.registrationId,
          // A cancelled entry comes after every live one (loadOrderView); the page keeps that order.
          cancelled: l.cancelled === true,
          // Plan 7: a package handed on. The line keeps the recipient's name and nothing else of theirs.
          transferred: l.transferred === true,
          // Ruling N-1: after an organizer transfer the line carries no name at all.
          transferredBy: l.transferred ? (l.transferredBy ?? 'runner') : null,
          name: [l.firstName, l.lastName].filter(Boolean).join(' '),
          firstName: l.firstName,
          role: l.role,
          consentState: l.consentState,
          // „Popraw adres e-mail” (edit-consent-email): the address itself is never here.
          canFixAddress: l.canFixAddress === true,
          competition: l.competition,
          ageGroupLabel: l.ageGroupLabel,
          kidsGroupLabel: l.kidsGroupLabel,
          mine: l.profileId != null && l.profileId === session.userId,
          startTime: l.startTime,
          amount: l.amount,
          teamId: l.teamId,
          teamName: l.teamName,
          isCaptain: l.isCaptain,
          // Plan 7 (RA5): the buyer's own confirmed entry only; null on every other line.
          transfer: transfers.get(l.registrationId) ?? null,
        })),
        amounts: { ...orderAmountsOf(view.order), refunded },
        event: { slug: view.settings?.slug ?? null, name: view.settings?.name ?? null },
        // The order page stops offering „Zapłać” at closes_at, as pay-order does. A shop order does not
        // follow the registration window.
        closesAt: view.kind === 'shop' ? null : (view.settings?.closes_at ?? null),
        full,
        // Why a cancelled order ended: 'full' / 'unavailable' / 'closed' when a payment
        // arrived that could not be accepted (and is refunded), else the cancel reason.
        cancelledReason: view.order.status === 'cancelled' ? view.order.cancelled_reason ?? null : null,
      },
    }, 200, req)
  } catch (err) {
    console.error('order-status error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
