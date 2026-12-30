// What happens around the order RPCs: logging a dpay exchange, raising an operator alert,
// reading an order the way the runner sees it, and acting on a confirm_order outcome
// (the confirmation e-mail, or an automatic refund), and starting a dpay payment for an order.
// Shared by create-order, register-team, pay-order, order-status and dpay-ipn. Runs on the admin
// (service role) client.
//
// Logging is best effort and never blocks a registration or a confirmation: a failed
// payment_events insert is reported to the console (no payload) and as an operator alert.
// Every payload goes through redactDpay first, because the database refuses an `email`
// key at any depth and an address anywhere in the response text.
import { refundTransaction, registerTransaction, transactionDetails } from '../dpay.js'
import { sendEmail } from '../email.js'
import { mailTags } from '../emailTags.js'
import { redactDpay } from './redactDpay.js'
import { orderConfirmationEmail, paymentRefundedEmail, teamConfirmationEmail } from './emails.js'
import { issueOrderConsentRequests, publicSite } from './consentRequests.js'
import { transferredRegistrationIds } from './transfers.js'
import { registrationRole } from './group.js'
import { canEditConsentEmail, editConsentEmailUrl } from './consentEmailEdit.js'
import { kidsGroupLabels } from './kidsGroupLabels.js'
import { deliverSurchargeChange, sendSurchargeRefunded } from './competitionChangeMail.js'
import { giftVoucherIssuedEmail, giftVoucherRefundedEmail } from './giftVoucherMail.js'
import { giftVoucherLink, giftVoucherStatus } from './giftVouchers.js'
import { shopConfirmationEmail, shopRefundedEmail } from './shopMail.js'
import { withdrawnAtOf } from './shop.js'

/**
 * Inserts an operator_alerts row → true when it is stored (or already was, by its key).
 * Never throws. With `dedupeKey` (operator_alerts.dedupe_key,
 * unique) a second alert with the same key is dropped: dpay retries an IPN it did not get
 * `OK` for, and a replay must not page the operator again. confirm_order keys its
 * unknown_attempt / amount_mismatch alerts as '<kind>:<txn>'; use the same form.
 */
export async function raiseAlert(admin, kind, orderId, payload = null, { dedupeKey = null } = {}) {
  try {
    const row = { kind, order_id: orderId ?? null, payload: payload ? redactDpay(payload) : null }
    const table = admin.from('operator_alerts')
    const { error } = dedupeKey
      ? await table.upsert({ ...row, dedupe_key: dedupeKey }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
      : await table.insert(row)
    if (!error) return true
    console.error(`operator alert ${kind} not stored:`, error.message)
  } catch (err) {
    console.error(`operator alert ${kind} not stored:`, err?.message)
  }
  return false
}

/**
 * Appends a payment_events row: kind register | ipn | status_check | refund. `payload` is
 * any object (parsed first, never a raw body); it is redacted here. Never throws.
 */
export async function logPaymentEvent(admin, { kind, orderId = null, attemptId = null, payload = {}, emailSha256 = null, checksumOk = null, response = null }) {
  try {
    const row = {
      kind,
      order_id: orderId,
      payment_attempt_id: attemptId,
      payload: redactDpay(payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : { value: payload }) ?? {},
      email_sha256: emailSha256,
      checksum_ok: checksumOk,
      response: typeof response === 'string' ? redactDpay(response) : null,
    }
    const { error } = await admin.from('payment_events').insert(row)
    if (!error) return true
    console.error(`payment_events ${kind} not stored:`, error.message)
    await raiseAlert(admin, 'payment_event_log_failed', orderId, { kind, attemptId, error: error.message })
  } catch (err) {
    console.error(`payment_events ${kind} not stored:`, err?.message)
    await raiseAlert(admin, 'payment_event_log_failed', orderId, { kind, attemptId, error: String(err?.message ?? err) })
  }
  return false
}

async function rows(query) {
  const { data, error } = await query
  if (error) throw error
  return data ?? []
}

export const PAYMENTS_OFF = 'Płatności online są chwilowo niedostępne.'
export const DPAY_DOWN = 'Nie udało się połączyć z operatorem płatności. Spróbuj ponownie.'

/** registration_check_shop_pickup's refusal as startPaymentAttempt answers it → { refused, pickup? }, or null. */
export function pickupRefusal(error) {
  if (error?.message === 'pickup_missing') return { refused: 'pickup_missing' }
  if (error?.message === 'pickup_changed') return { refused: 'pickup_changed', pickup: JSON.parse(error.details) }
  return null
}

/**
 * Registers a dpay transaction for a pending order and hands out its address (D5-24): the logged
 * register call, then add_payment_attempt, which re-checks under the order lock.
 * → { redirectUrl }, or { refused } and the caller words the answer:
 *   'dpay_unconfigured' (cfg is null), 'dpay_unavailable' (dpay did not register it),
 *   'full' / 'not_payable' (add_payment_attempt refused);
 *   'pickup_changed' with `pickup`, the current one, / 'pickup_missing': a shop order whose buyer did not tick
 *   the pickup there is now. `tick` is their tick given with this payment ({ shownPickup, textVersion, ip,
 *   userAgent }, shop orders only), stored with the attempt.
 * Any other add_payment_attempt error is thrown.
 * `cancelOnFailure` is for an order made by this same request: unless a redirect was handed out,
 * for any reason including a throw, the order is cancelled (P3-R7), and a failed cancel raises
 * `cancel_failed`. A dpay refusal is the exception: the order stays pending and the buyer pays
 * it from the order page (pay-order), because dpay failing is no reason to lose the signup.
 * pay-order leaves it off, because a pending order keeps its payment window.
 */
export async function startPaymentAttempt(admin, cfg, { orderId, total, tick = null, cancelOnFailure = false }) {
  let handedOut = false
  let keepPending = false
  let cancelReason = 'create_order_aborted'
  try {
    if (!cfg) {
      cancelReason = 'dpay_unconfigured'
      return { refused: 'dpay_unconfigured' }
    }
    let txn
    try {
      txn = await registerTransaction(cfg, { orderId, grosze: total })
    } catch (err) {
      console.error('payment attempt: dpay register failed:', err?.httpStatus ?? null, err?.message)
      await logPaymentEvent(admin, {
        kind: 'register', orderId,
        payload: { ok: false, httpStatus: err?.httpStatus ?? null, message: err?.message ?? null, grosze: total },
      })
      keepPending = true
      return { refused: 'dpay_unavailable' }
    }

    const { data: attemptId, error: aErr } = await admin.rpc('add_payment_attempt', {
      p_order_id: orderId, p_txn: txn.transactionId, p_grosze: total, ...(tick ? { p_tick: tick } : {}),
    })
    if (aErr) {
      // A transaction we never hand out: nobody can pay it.
      console.error('payment attempt: add_payment_attempt failed:', aErr.message)
      if (aErr.message === 'full' || aErr.message === 'not_payable') {
        cancelReason = 'attempt_refused'
        return { refused: aErr.message }
      }
      const stale = pickupRefusal(aErr)
      if (stale) {
        cancelReason = 'attempt_refused'
        return stale
      }
      throw aErr
    }
    await logPaymentEvent(admin, {
      kind: 'register', orderId, attemptId,
      payload: { ok: true, transactionId: txn.transactionId, redirectUrl: txn.redirectUrl, grosze: total },
    })
    handedOut = true
    return { redirectUrl: txn.redirectUrl }
  } finally {
    if (cancelOnFailure && !handedOut && !keepPending) {
      try {
        const { error: cErr } = await admin.rpc('cancel_order', { p_order_id: orderId, p_reason: cancelReason })
        if (cErr) throw cErr
      } catch (err) {
        console.error('payment attempt: cancel_order failed:', err?.message)
        await raiseAlert(admin, 'cancel_failed', orderId, { reason: cancelReason })
      }
    }
  }
}

// A name matched case-insensitively and literally (a % or _ in it is not a wildcard).
const likeLiteral = (v) => String(v).replace(/[\\%_]/g, (c) => `\\${c}`)

/**
 * A live registration of the group (any adult's address, or a child by name and birth date) in
 * this buyer's own pending order (a resubmit after leaving the dpay page, or a double click) →
 * that order's id, else null (P3-R8, D4-27).
 */
export async function ownPendingOrder(admin, eventId, people, profileId) {
  const emails = people.map((p) => p.email).filter(Boolean)
  const found = emails.length
    ? await rows(admin.from('registrations').select('order_id')
      .eq('event_id', eventId).in('email', emails).eq('status', 'pending_payment'))
    : []
  for (const m of people.filter((p) => p.role === 'minor')) {
    found.push(...await rows(admin.from('registrations').select('order_id, first_name, last_name')
      .eq('event_id', eventId).is('email', null).eq('birth_date', m.birthDate).eq('status', 'pending_payment')
      .ilike('first_name', likeLiteral(m.firstName)).ilike('last_name', likeLiteral(m.lastName))))
  }
  const ids = [...new Set(found.map((r) => r.order_id).filter(Boolean))]
  if (!ids.length) return null
  // A competition change's surcharge is never a registration's own order; filtered all the same.
  const { data: orders, error: oErr } = await admin.from('orders')
    .select('id').in('id', ids).eq('kind', 'registration').eq('status', 'pending').eq('buyer_profile_id', profileId).limit(1)
  if (oErr) throw oErr
  return orders?.[0]?.id ?? null
}

/**
 * A reader for loadOrderView's `once`: the rows of an event are read once and shared by every order
 * loaded with the same reader. A query builder runs each time it is awaited, so its promise is kept.
 */
export function readOnce() {
  const reads = new Map()
  return (key, read) => {
    if (!reads.has(key)) reads.set(key, Promise.resolve(read()))
    return reads.get(key)
  }
}

/**
 * The order as its buyer sees it, or null when there is none. `once` (readOnce) shares the event's rows
 * between several shop orders.
 * → { kind: 'registration', order, settings, club, lines: [{ registrationId, cancelled, firstName,
 *     lastName, competition, ageGroupLabel, startTime, amount }] }, the live lines first, then the
 *     cancelled ones.
 * A competition change's surcharge (orders.kind = 'surcharge') owns no entry: → { kind: 'surcharge',
 *   order, settings, club, lines: [], surcharge: { registrationId, fromCompetition, toCompetition,
 *   startTime } }, with no consent or transfer block (the entry already went through both).
 * A gift voucher order (orders.kind = 'voucher') owns no entry either: → { kind: 'voucher', order,
 *   settings, club, lines: [], voucher: { id, code, status, validUntil, inUse, refundPending, competition, categoryId, occasion,
 *   dedication, from } | null }, the voucher null until the payment issued it (and for good when the
 *   payment was refunded instead).
 * An extras shop order (orders.kind = 'shop') owns no entry either: → { kind: 'shop', order, settings,
 *   club, lines: [], shop: { items: [{ lineId, name, variant, qty, amount, refunded }], pickup: { place,
 *   hours, date }, pickupRemoved, contact: { email, phone } } }.
 */
export async function loadOrderView(admin, orderId, { once = (_key, read) => read() } = {}) {
  const { data: order, error } = await admin.from('orders').select('*').eq('id', orderId).maybeSingle()
  if (error) throw error
  if (!order) return null
  const [lineRows, settingsRow] = await Promise.all([
    rows(admin.from('order_lines').select('id, kind, amount, qty, registration_id, extra_variant_id').eq('order_id', orderId).order('id')),
    once(`settings:${order.event_id}`, () => admin.from('registration_settings')
      .select('event_id, name, slug, event_date, first_start_time, town_label, place_details, club_id, closes_at, contact_email, contact_phone')
      .eq('event_id', order.event_id).maybeSingle()),
  ])
  if (settingsRow.error) throw settingsRow.error
  const settings = settingsRow.data
  if (order.kind === 'surcharge') return surchargeView(admin, order, settings)
  if (order.kind === 'voucher') return voucherView(admin, order, settings, lineRows)
  if (order.kind === 'shop') return shopView(admin, order, settings, lineRows, once)
  const regIds = lineRows.filter((l) => l.registration_id).map((l) => l.registration_id)
  const regs = regIds.length
    ? await rows(admin.from('registrations')
      .select('id, status, first_name, last_name, email, category_id, age_group_label, kids_group_id, consent_state, profile_id, registered_by_profile_id, guardian_name, guardian_email, guardian_profile_id, guardian_removed_at, guardian_named, team_id')
      .in('id', regIds))
    : []
  const teamIds = [...new Set(regs.map((r) => r.team_id).filter(Boolean))]
  const teams = teamIds.length
    ? await rows(admin.from('teams').select('id, name, captain_registration_id').in('id', teamIds))
    : []
  const teamById = new Map(teams.map((t) => [t.id, t]))
  const catIds = [...new Set(regs.map((r) => r.category_id))]
  const comps = catIds.length
    ? await rows(admin.from('competitions').select('category_id, name, start_time').in('category_id', catIds))
    : []
  const { data: club } = settings?.club_id
    ? await admin.from('clubs').select('name').eq('id', settings.club_id).maybeSingle()
    : { data: null }

  const kidsLabel = await kidsGroupLabels(admin, regs)
  const regById = new Map(regs.map((r) => [r.id, r]))
  const compById = new Map(comps.map((c) => [c.category_id, c]))
  // Carry T7 (b): a line whose package was handed on points at the recipient's registration. The
  // buyer sees it as transferred, with the recipient's name only: no address, role, consent state
  // or account, so nothing of theirs but the name reaches the order page or a confirmation re-send.
  // After an ORGANIZER transfer not even the name (ruling N-1): the payer did not choose that person.
  const transferred = await transferredRegistrationIds(admin, regIds)
  const built = lineRows.filter((l) => l.kind === 'entry').map((l) => {
    const r = regById.get(l.registration_id) ?? {}
    const c = compById.get(r.category_id) ?? {}
    const cancelled = r.status === 'cancelled'
    if (transferred.has(l.registration_id)) {
      const byOrganizer = transferred.get(l.registration_id) === 'organizer'
      return {
        registrationId: l.registration_id,
        cancelled,
        transferred: true,
        transferredBy: byOrganizer ? 'organizer' : 'runner',
        firstName: byOrganizer ? null : (r.first_name ?? null),
        lastName: byOrganizer ? null : (r.last_name ?? null),
        email: null,
        competition: c.name ?? null,
        ageGroupLabel: null,
        kidsGroupLabel: null,
        profileId: null,
        startTime: (c.start_time ?? settings?.first_start_time)?.slice(0, 5) ?? null,
        amount: l.amount,
        role: null,
        consentState: null,
        teamId: r.team_id ?? null,
        teamName: teamById.get(r.team_id)?.name ?? null,
        isCaptain: false,
      }
    }
    return {
      transferred: false,
      cancelled,
      registrationId: l.registration_id,
      firstName: r.first_name ?? null,
      lastName: r.last_name ?? null,
      email: r.email ?? null,
      competition: c.name ?? null,
      ageGroupLabel: r.age_group_label ?? null,
      kidsGroupLabel: (r.kids_group_id && kidsLabel.get(r.kids_group_id)) || null,
      profileId: r.profile_id ?? null,
      startTime: (c.start_time ?? settings?.first_start_time)?.slice(0, 5) ?? null,
      amount: l.amount,
      role: l.registration_id ? registrationRole(r) : null,
      consentState: r.consent_state ?? null,
      parentName: r.guardian_named === true ? r.guardian_name ?? null : null,
      // „Popraw adres e-mail”: the buyer may correct where this person's consent request goes.
      canFixAddress: canEditConsentEmail(r, { profileId: order.buyer_profile_id, eventDate: settings?.event_date }),
      teamId: r.team_id ?? null,
      teamName: teamById.get(r.team_id)?.name ?? null,
      isCaptain: teamById.get(r.team_id)?.captain_registration_id === l.registration_id,
    }
  })
  // The live entries first, in their order, then the cancelled ones (user decision 2026-11-02):
  // the confirmation, its re-send and the order page all read this order.
  const lines = [...built.filter((l) => !l.cancelled), ...built.filter((l) => l.cancelled)]
  return { kind: 'registration', order, settings, club, lines }
}

// loadOrderView of a surcharge: the move it pays for, from → to. It names nobody: the order page
// says „Dopłata: zmiana z <A> na <B>”, and a person's name here could reach a payer who no longer
// holds the entry (ruling N-1; registration_surcharge_buyer bills the holder after any transfer).
async function surchargeView(admin, order, settings) {
  const catIds = [order.surcharge_from_category_id, order.surcharge_to_category_id]
  const [comps, clubRow] = await Promise.all([
    rows(admin.from('competitions').select('category_id, name, start_time').in('category_id', catIds)),
    settings?.club_id
      ? admin.from('clubs').select('name').eq('id', settings.club_id).maybeSingle()
      : { data: null },
  ])
  const compOf = new Map(comps.map((c) => [c.category_id, c]))
  const to = compOf.get(order.surcharge_to_category_id) ?? {}
  return {
    kind: 'surcharge',
    order,
    settings,
    club: clubRow.data ?? null,
    lines: [],
    surcharge: {
      registrationId: order.surcharge_registration_id,
      fromCompetition: compOf.get(order.surcharge_from_category_id)?.name ?? null,
      toCompetition: to.name ?? null,
      startTime: (to.start_time ?? settings?.first_start_time)?.slice(0, 5) ?? null,
    },
  }
}

// loadOrderView of a gift voucher order: the voucher its payment issued, with its status word
// („zwrócony” once accepted refunds of its line reach the line's amount).
async function voucherView(admin, order, settings, lineRows) {
  const [voucherRow, compRow, clubRow] = await Promise.all([
    admin.from('vouchers').select('id, code, used, valid_until, redeemed_at, expired_at, disabled_at')
      .eq('gift_order_id', order.id).maybeSingle(),
    admin.from('competitions').select('name, is_kids').eq('category_id', order.gift_category_id).maybeSingle(),
    settings?.club_id
      ? admin.from('clubs').select('name').eq('id', settings.club_id).maybeSingle()
      : { data: null },
  ])
  if (voucherRow.error) throw voucherRow.error
  if (compRow.error) throw compRow.error
  const v = voucherRow.data
  let voucher = null
  if (v) {
    const line = lineRows.find((l) => l.kind === 'voucher')
    const refunds = line
      ? await rows(admin.from('refunds').select('amount').eq('order_line_id', line.id).eq('dpay_status', 'accepted'))
      : []
    const refunded = line != null && line.amount > 0 && refunds.reduce((n, r) => n + r.amount, 0) >= line.amount
    voucher = {
      id: v.id,
      code: v.code,
      status: giftVoucherStatus({
        used: v.used, redeemedAt: v.redeemed_at, expiredAt: v.expired_at, validUntil: v.valid_until, refunded,
      }, new Date()),
      validUntil: v.valid_until,
      // A use taken by an entry still awaiting payment: the voucher is still „aktywny”, but its texts
      // can no longer change (update_voucher_gift refuses voucher_used).
      inUse: v.used > 0 && v.redeemed_at == null,
      // The organizer's refund of the rest of the line is reserved (reserve_organizer_refund disabled
      // the code) and dpay has not settled it: the code does not work and its texts cannot change.
      // A refused refund enables it again; an accepted one makes it „zwrócony”.
      refundPending: v.disabled_at != null && v.redeemed_at == null && v.expired_at == null && !refunded,
      competition: compRow.data?.name ?? null,
      // A kids competition: the how-to (e-mail, order page) also fits a guardian signing up a child.
      isKids: compRow.data?.is_kids === true,
      // The voucher's competition: its link (giftVoucherLink) opens that competition's form.
      categoryId: order.gift_category_id ?? null,
      occasion: order.gift_occasion,
      dedication: order.gift_dedication ?? null,
      from: order.gift_from ?? null,
    }
  }
  return { kind: 'voucher', order, settings, club: clubRow.data ?? null, lines: [], voucher }
}

// loadOrderView of an extras shop order: what was bought (in the shop's order), where to collect it and
// whom to ask. `refunded` is what dpay accepted back for the line, in grosze; `withdrawnAt` when the buyer
// withdrew from it, or null. The pickup is the current
// one (registration_raw's shopPickup), as the order page must show; when the club has taken the place or
// the hours away, the last one the buyer was told of (pickup_told, else what they ticked), with
// `pickupRemoved: true`: the buyer must not be shown it as valid. `pickupChanged`: the current one is not what
// the buyer ticked last, so an unpaid order asks for a new tick (registration_check_shop_pickup) and the
// confirmation says that it changed. Both sides are jsonb, which writes equal values the same way.
async function shopView(admin, order, settings, lineRows, once) {
  const lineIds = lineRows.map((l) => l.id)
  const [variants, refunds, withdrawals, ticks, clubRow, rawRow] = await Promise.all([
    rows(admin.from('extra_variants').select('id, label, sort_order, extras(name, sort_order)')
      .in('id', lineRows.map((l) => l.extra_variant_id))),
    rows(admin.from('refunds').select('order_line_id, amount').in('order_line_id', lineIds).eq('dpay_status', 'accepted')),
    rows(admin.from('shop_withdrawals').select('withdrawn_at, items').eq('order_id', order.id)),
    rows(admin.from('order_acceptances').select('detail').eq('order_id', order.id).eq('kind', 'pickup_only')
      .order('accepted_at', { ascending: false }).order('id', { ascending: false }).limit(1)),
    settings?.club_id
      ? once(`club:${settings.club_id}`, () => admin.from('clubs').select('name').eq('id', settings.club_id).maybeSingle())
      : { data: null },
    once(`raw:${order.event_id}`, () => admin.rpc('registration_raw', { p_event_id: order.event_id })),
  ])
  if (rawRow.error) throw rawRow.error
  const variantById = new Map(variants.map((v) => [v.id, v]))
  const of = (l) => variantById.get(l.extra_variant_id)
  const items = [...lineRows]
    .sort((a, b) => of(a).extras.sort_order - of(b).extras.sort_order
      || of(a).extras.name.localeCompare(of(b).extras.name, 'pl') || of(a).sort_order - of(b).sort_order)
    .map((l) => ({
      lineId: l.id,
      name: of(l).extras.name,
      variant: of(l).label,
      qty: l.qty,
      amount: l.amount,
      refunded: refunds.filter((r) => r.order_line_id === l.id).reduce((n, r) => n + r.amount, 0),
      withdrawnAt: withdrawnAtOf(withdrawals, l.id),
    }))
  const current = rawRow.data?.shopPickup ?? null
  return {
    kind: 'shop',
    order,
    settings,
    club: clubRow.data ?? null,
    lines: [],
    shop: {
      items,
      pickup: current ?? order.pickup_told ?? ticks[0]?.detail ?? null,
      pickupChanged: current !== null && JSON.stringify(current) !== JSON.stringify(ticks[0]?.detail ?? null),
      pickupRemoved: current === null,
      contact: { email: settings?.contact_email ?? null, phone: settings?.contact_phone ?? null },
    },
  }
}

/** „Odbiór na miejscu — …” for a paid shop order's view, with its tags. */
function shopPaidMail(view) {
  const { event, organizer, orderUrl } = orderEmailArgs(view)
  return {
    ...shopConfirmationEmail({ event, club: organizer, ...view.shop, total: view.order.total, orderUrl }),
    tags: mailTags({ kind: 'shop_confirmation', toRole: 'buyer', eventId: view.order.event_id, orderId: view.order.id }),
  }
}

/** „Twój voucher na …” for a paid voucher order's view, with its tags. */
function voucherIssuedMail(view) {
  const args = orderEmailArgs(view)
  const slug = view.settings?.slug
  return {
    ...giftVoucherIssuedEmail({
      event: args.event,
      order: args.order,
      voucher: view.voucher,
      organizer: args.organizer,
      orderUrl: args.orderUrl,
      voucherUrl: giftVoucherLink(publicSite(), slug, view.voucher.code, view.voucher.categoryId),
      eventUrl: giftVoucherLink(publicSite(), slug, null),
    }),
    tags: mailTags({ kind: 'voucher_confirmation', toRole: 'buyer', eventId: view.order.event_id, orderId: view.order.id }),
  }
}

/**
 * SendGrid tags for an e-mail about a registration order (loadOrderView's view): the buyer's mail
 * names every entry of the order, so a bounce shows on each of them.
 */
export function orderMailTags(view, kind, toRole = 'buyer') {
  return mailTags({
    kind,
    toRole,
    eventId: view.order.event_id,
    registrationIds: (view.lines ?? []).map((l) => l.registrationId),
    orderId: view.order.id,
  })
}

/** The amounts block every answer and e-mail shows. */
export function orderAmountsOf(order) {
  return {
    entryTotal: order.entry_total,
    extrasTotal: order.extras_total,
    donation: order.donation,
    total: order.total,
  }
}

// The order page dpay returns the runner to (the same URL the dpay client builds).
export function orderPageUrl(orderId) {
  const base = (globalThis.Deno?.env.get('PUBLIC_SITE_URL') ?? '').replace(/\/+$/, '')
  return base ? `${base}/zamowienie/${encodeURIComponent(orderId)}` : null
}

/** The arguments every order e-mail builder takes, from loadOrderView's result. */
export function orderEmailArgs(view) {
  const { order, settings, club, lines } = view
  return {
    event: {
      name: settings?.name ?? '',
      slug: settings?.slug ?? null,
      eventDate: settings?.event_date ?? null,
      place: [settings?.town_label, settings?.place_details].filter(Boolean).join(', ') || null,
      contactEmail: settings?.contact_email ?? null,
    },
    order: {
      id: order.id,
      entryTotal: order.entry_total,
      total: order.total,
      paidTransactionId: order.paid_transaction_id,
      paidAt: order.paid_at,
      // „Opłacone poza systemem” (B3): the e-mails say the organizer confirmed it. Never the note.
      paidOffline: order.paid_offline_at != null,
      expiresAt: order.expires_at,
    },
    lines: lines.map((l) => ({ ...l, editEmailUrl: l.canFixAddress ? editConsentEmailUrl(orderPageUrl(order.id), l.registrationId) : null })),
    organizer: { name: club?.name ?? 'Organizator' },
    orderUrl: orderPageUrl(order.id),
  }
}

/**
 * Everything teamConfirmationEmail needs but `paid`, from the stored team: its live members,
 * the captain first, then by leg, then in team_position (a team's rows share one created_at).
 */
export async function teamEmailArgs(admin, teamId) {
  const { data: team, error } = await admin.from('teams')
    .select('id, name, event_id, category_id, captain_registration_id').eq('id', teamId).single()
  if (error) throw error
  const [regs, settingsRow, compRow] = await Promise.all([
    rows(admin.from('registrations')
      .select('id, first_name, last_name, age_group_label, team_leg, team_position, status, consent_state, email, profile_id, registered_by_profile_id, guardian_name, guardian_email, guardian_profile_id, guardian_removed_at, guardian_named')
      .eq('team_id', teamId).in('status', ['confirmed', 'pending_payment'])),
    admin.from('registration_settings').select('name, slug, event_date, town_label, place_details, contact_email').eq('event_id', team.event_id).single(),
    admin.from('competitions').select('name').eq('category_id', team.category_id).single(),
  ])
  if (settingsRow.error) throw settingsRow.error
  if (compRow.error) throw compRow.error
  const settings = settingsRow.data
  const link = `${publicSite()}/events/${encodeURIComponent(settings.slug)}/druzyna/${encodeURIComponent(team.id)}`
  // The e-mail is the captain's: „Popraw adres e-mail” only for a member the captain signed up.
  const captainProfile = regs.find((r) => r.id === team.captain_registration_id)?.profile_id ?? null
  const rank = (r) => (r.id === team.captain_registration_id ? -1 : r.team_leg ?? Number.MAX_SAFE_INTEGER)
  // A captain's package handed on (Plan 7) keeps the captain role on the new row: the line says so.
  const transferred = await transferredRegistrationIds(admin, regs.map((r) => r.id))
  const members = regs
    .sort((a, b) => rank(a) - rank(b) || (a.team_position ?? Number.MAX_SAFE_INTEGER) - (b.team_position ?? Number.MAX_SAFE_INTEGER))
    .map((r) => {
      // Ruling N-1: a member placed by an organizer transfer is not named to the captain's payer.
      const byOrganizer = transferred.get(r.id) === 'organizer'
      return {
        firstName: byOrganizer ? null : r.first_name,
        lastName: byOrganizer ? null : r.last_name,
        ageGroupLabel: r.age_group_label,
        role: r.id === team.captain_registration_id ? 'self' : registrationRole(r),
        // A child whose parent the captain named (guardian_named), not the captain.
        parentName: !byOrganizer && r.guardian_named === true ? r.guardian_name : null,
        consentState: r.consent_state,
        editEmailUrl: !transferred.has(r.id) && canEditConsentEmail(r, { profileId: captainProfile, eventDate: settings.event_date })
          ? editConsentEmailUrl(link, r.id) : null,
        transferred: transferred.has(r.id),
        transferredBy: transferred.get(r.id) ?? null,
      }
    })
  return {
    event: {
      name: settings.name,
      slug: settings.slug,
      eventDate: settings.event_date,
      place: [settings.town_label, settings.place_details].filter(Boolean).join(', ') || null,
      contactEmail: settings.contact_email ?? null,
    },
    team: { name: team.name, competition: compRow.data.name },
    members,
    link,
  }
}

/**
 * A free team's confirmation to its captain. A team with an order goes through
 * sendOrderConfirmation instead. Best effort: never throws, the team stands either way.
 */
export async function sendTeamConfirmation(admin, teamId, to) {
  try {
    const res = await deliverTeamConfirmation(admin, teamId, to)
    if (res && res.ok === false) throw new Error(`e-mail not accepted (${res.status})`)
  } catch (err) {
    console.error('team confirmation email failed:', err?.message)
  }
}

/**
 * The free team's confirmation itself → the sender's answer; throws when it could not be built or
 * sent. sendTeamConfirmation, and the organizer's re-send of a failed one (resend_email).
 */
export async function deliverTeamConfirmation(admin, teamId, to) {
  const { data: team, error } = await admin.from('teams')
    .select('event_id, captain_registration_id').eq('id', teamId).single()
  if (error) throw error
  const tags = mailTags({ kind: 'free_confirmation', toRole: 'captain', eventId: team.event_id, registrationIds: [team.captain_registration_id] })
  return sendEmail({ to, ...teamConfirmationEmail({ ...(await teamEmailArgs(admin, teamId)), paid: null }), noTracking: true, tags })
}

// The order's confirmation: a team's when the order holds one (D5-25), so the first send and the
// job's resend are the same e-mail. A 0 zł order paid nothing, so it says nothing of money (P3-R9).
// Tagged for the buyer (every entry of the order), or for a team's captain, the captain's entry only.
async function confirmationMail(admin, view) {
  const args = orderEmailArgs(view)
  const [held] = await rows(admin.from('registrations').select('team_id')
    .eq('order_id', view.order.id).not('team_id', 'is', null).limit(1))
  if (!held) return { ...orderConfirmationEmail(args), tags: orderMailTags(view, 'order_confirmation') }
  const paid = view.order.total > 0 ? { order: args.order, organizer: args.organizer, orderUrl: args.orderUrl } : null
  const captain = view.lines.find((l) => l.isCaptain)?.registrationId
  const tags = captain
    ? mailTags({ kind: 'order_confirmation', toRole: 'captain', eventId: view.order.event_id, registrationIds: [captain], orderId: view.order.id })
    : orderMailTags(view, 'order_confirmation')
  return { ...teamConfirmationEmail({ ...(await teamEmailArgs(admin, held.team_id)), paid }), tags }
}

/** The order's confirmation, built and sent. → false with no buyer address; throws when not sent. */
async function deliverConfirmation(admin, orderId) {
  const view = await loadOrderView(admin, orderId)
  // A surcharge's confirmation is the change notice (the first send and the job's resend alike).
  if (view?.kind === 'surcharge') return deliverSurchargeChange(admin, orderId)
  if (!view?.order.buyer_email) return false
  if (view.kind === 'voucher') {
    // A voucher the payment did not issue (refunded instead) has nothing to confirm.
    if (!view.voucher) return false
    const { tags, ...mail } = voucherIssuedMail(view)
    const res = await sendEmail({ to: view.order.buyer_email, ...mail, noTracking: true, tags })
    if (res && res.ok === false) throw Object.assign(new Error(`e-mail not accepted (${res.status})`), { status: res.status })
    return true
  }
  // Refunded in full, or withdrawn from, before a lost confirmation was sent again: there is nothing left to collect.
  if (view.kind === 'shop' && view.shop.items.every((i) => i.withdrawnAt || i.refunded >= i.amount)) return false
  // The buyer is told this pickup now, so claim_shop_pickup_notices tells only a later change. Stamped with
  // the value the e-mail shows, never read again: a change made meanwhile differs from it and is told. With the
  // pickup removed the e-mail says whom to ask, and the last known one is stamped: a new one differs from it.
  if (view.kind === 'shop') await stampPickupTold(admin, orderId, view.shop.pickup)
  try {
    const { tags, ...mail } = view.kind === 'shop' ? shopPaidMail(view) : await confirmationMail(admin, view)
    const res = await sendEmail({ to: view.order.buyer_email, ...mail, noTracking: true, tags })
    if (res && res.ok === false) throw Object.assign(new Error(`e-mail not accepted (${res.status})`), { status: res.status })
    return true
  } catch (err) {
    // It certainly did not go out, so the buyer was told nothing: the notice (or the next try) starts from
    // what they knew. Before the claim is given back, so a retry never takes this stamp for that.
    if (view.kind === 'shop' && !err?.deliveryUnknown) {
      await stampPickupTold(admin, orderId, view.order.pickup_told)
        .catch((e) => console.error('pickup_told not put back:', e?.message))
    }
    throw err
  }
}

async function stampPickupTold(admin, orderId, pickup) {
  const { error } = await admin.from('orders').update({ pickup_told: pickup }).eq('id', orderId)
  if (error) throw error
}

/**
 * The organizer's re-send of a paid order's confirmation (resend_email): the same e-mail as the
 * first send and the job's (a team's when the order holds one), to the order's buyer, without the
 * confirmation_sent_at claim, which stays as it is. → { refused: 'not_resendable' } for an order
 * that is not a paid registration order, { refused: 'no_address' } with no buyer address, else
 * { send } (→ the sender's answer; throws when it could not be built or sent).
 */
export async function confirmationResend(admin, orderId) {
  const view = await loadOrderView(admin, orderId)
  if (!view || view.kind !== 'registration' || view.order.status !== 'paid') return { refused: 'not_resendable' }
  if (!view.order.buyer_email) return { refused: 'no_address' }
  return {
    send: async () => {
      const { tags, ...mail } = await confirmationMail(admin, view)
      return sendEmail({ to: view.order.buyer_email, ...mail, noTracking: true, tags })
    },
  }
}

/** How long after payment the job keeps retrying a confirmation SendGrid refused for now. */
export const CONFIRMATION_RETRY_HOURS = 6

/**
 * SendGrid's „not now”: 429, 500 or 503, answered by SendGrid itself, which took nothing, so a later
 * send cannot be a second one. Never 502 or 504: a gateway answers those, possibly after SendGrid
 * accepted the mail, so a retry every 15 minutes could deliver it again and again.
 */
const RETRY_STATUSES = new Set([429, 500, 503])
export const refusedForNow = (err) => !err?.deliveryUnknown && RETRY_STATUSES.has(err?.status)

/**
 * The payment confirmation to the buyer, at most once (P3-R10). Best effort: never throws.
 * Claim, then send: orders.confirmation_sent_at is stamped by one UPDATE … WHERE it is null
 * before the e-mail goes out, and a second caller that finds it stamped sends nothing.
 * A send that certainly failed (an error before the send, or SendGrid's own non-2xx answer)
 * gives the claim back, so registration-jobs sends it 10 minutes after payment. A send whose
 * fate is unknown (`deliveryUnknown`: the 10 s timeout or a broken connection, postToSendGrid)
 * keeps the claim and alerts the operator instead: SendGrid may have taken the mail and answered
 * late, it has no idempotency key, and a second confirmation of a payment is worse than one the
 * operator resends by hand (final review I-4). If this function dies between the claim and the
 * send, nothing is resent either (at most once beats twice). `claimed: true` is the job, which
 * claimed already: a refusal for now (429, 500, 503) within CONFIRMATION_RETRY_HOURS of payment gives
 * the claim back with no alert, so the next run tries again (on 2026-11-23 a SendGrid 503 on both
 * the first send and the job's resend left a paid runner without a confirmation, and the operator
 * had to clear the stamp by hand); any other failure, or a refusal after that, is alerted and never
 * resent. `deliver` is for the unit tests.
 */
export async function sendOrderConfirmation(admin, orderId, { claimed = false, deliver = deliverConfirmation } = {}) {
  let mine = claimed
  try {
    if (!claimed) {
      const { data, error } = await admin.from('orders').update({ confirmation_sent_at: new Date().toISOString() })
        .eq('id', orderId).is('confirmation_sent_at', null).select('id')
      if (error) throw error
      if (!data?.length) return false
      mine = true
    }
    return await deliver(admin, orderId)
  } catch (err) {
    console.error('order confirmation email failed:', err?.message)
    if (claimed && refusedForNow(err) && await releaseForRetry(admin, orderId)) return false
    if (claimed) {
      await raiseAlert(admin, 'confirmation_email_failed', orderId, { error: String(err?.message ?? err) })
    } else if (mine && err?.deliveryUnknown) {
      await raiseAlert(admin, 'confirmation_email_unknown', orderId, { error: String(err?.message ?? err) })
    } else if (mine) {
      const { error } = await admin.from('orders').update({ confirmation_sent_at: null }).eq('id', orderId)
      if (error) console.error('confirmation claim not released:', error.message)
    }
    return false
  }
}

/** Gives the job's claim back while the order was paid less than CONFIRMATION_RETRY_HOURS ago. */
async function releaseForRetry(admin, orderId) {
  const since = new Date(Date.now() - CONFIRMATION_RETRY_HOURS * 3_600_000).toISOString()
  const { data, error } = await admin.from('orders').update({ confirmation_sent_at: null })
    .eq('id', orderId).gte('paid_at', since).select('id')
  if (error) { console.error('confirmation claim not released:', error.message); return false }
  return Boolean(data?.length)
}

async function sendRefundNotice(admin, orderId, grosze, reason) {
  try {
    const view = await loadOrderView(admin, orderId)
    if (view?.kind === 'surcharge') {
      // Its own wording: the surcharge, never „zgłoszenie”; a failure is alerted like any refund mail.
      const sent = await sendSurchargeRefunded(admin, orderId, reason)
      if (sent.error) throw new Error(sent.error)
      return
    }
    if (!view?.order.buyer_email) return
    const args = orderEmailArgs(view)
    if (view.kind === 'voucher') {
      // A voucher's own wording: never „zgłoszenie”.
      const build = (r) => giftVoucherRefundedEmail({ event: args.event, order: args.order, amount: grosze, reason: r })
      let mail
      try { mail = build(reason) } catch { mail = build('late') }
      const tags = mailTags({ kind: 'voucher_refunded', toRole: 'buyer', eventId: view.order.event_id, orderId: view.order.id })
      const res = await sendEmail({ to: view.order.buyer_email, ...mail, tags })
      if (res && res.ok === false) throw new Error(`e-mail not accepted (${res.status})`)
      return
    }
    // A shop order's own wording: the products, never „zgłoszenie”.
    const build = (r) => (view.kind === 'shop'
      ? shopRefundedEmail({ event: args.event, order: args.order, items: view.shop.items, amount: grosze, reason: r })
      : paymentRefundedEmail({ event: args.event, order: args.order, amount: grosze, reason: r }))
    let mail
    try { mail = build(reason) } catch { mail = build('late') } // a reason the e-mail has no sentence for
    const res = await sendEmail({ to: view.order.buyer_email, ...mail, tags: orderMailTags(view, 'auto_refund') })
    if (res && res.ok === false) throw new Error(`e-mail not accepted (${res.status})`)
  } catch (err) {
    // Nobody else tells the runner the money came back: the operator must (final review M6).
    console.error('refund email failed:', err?.message)
    await raiseAlert(admin, 'email_failed', orderId, { template: 'refund', error: String(err?.message ?? err) })
  }
}

// The dpay outcomes settle_refund stores, as refundTransaction names them. `unknown` is never
// retried automatically. `pending` is no longer an answer from dpay (it was the guess for a 409); it
// stays here for a refund an older version stored that way. refundTransaction's `failed` (400) is
// settled by verifyRefund for an organizer refund and is `unknown` for an automatic one, and its
// `blocked` (409) is stored as `rejected`.
const SETTLED = new Set(['accepted', 'rejected', 'insufficient_balance', 'pending', 'unknown'])

/**
 * Our record of one payment attempt's refunds, as compared with dpay's `refunded_amount`:
 * `recorded` the accepted ones, `inFlight` the pending and unknown ones (both in grosze).
 * `excludeId` leaves out the refund being judged.
 */
export async function refundLedger(admin, attemptId, { excludeId = null } = {}) {
  let query = admin.from('refunds').select('amount, dpay_status').eq('payment_attempt_id', attemptId)
  if (excludeId) query = query.neq('id', excludeId)
  const { data, error } = await query
  if (error) throw error
  const pick = (states) => (data ?? []).filter((r) => states.includes(r.dpay_status))
  const sum = (states) => pick(states).reduce((n, r) => n + r.amount, 0)
  return { recorded: sum(['accepted']), recordedCount: pick(['accepted']).length, inFlight: sum(['pending', 'unknown']) }
}

// The /pbl/details read after a 400 gets less than a refund call's time: the organizer is waiting.
const VERIFY_READ_TIMEOUT_MS = 5_000

/**
 * After a 400 from /pbl/refund dpay cannot promise that nothing was refunded: the order may have
 * reached the payment operator before the error (dpay, 2026-11-03). Their advice is to wait about
 * 10 s (/pbl/details is cached), read /pbl/details and check `refunds[]` and `refunded_amount`.
 * Both against our own ledger of the same payment attempt decide:
 *   one more refund and the total grown by exactly this one → accepted (the 400 lied)
 *   the same number of refunds and the same total            → rejected (nothing moved)
 *   anything else, another refund of the attempt pending or unknown (it may be what dpay counts),
 *   or a read that failed → unknown: the operator compares the panel. A refund made in dpay's panel
 *   lands here too, because our ledger does not know it.
 * → { outcome, verify } where verify is what was compared, for the log.
 */
async function verifyRefund(admin, cfg, { attemptId, txn, refundId, grosze }) {
  const delay = cfg.refundVerifyDelayMs ?? 10_000
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
  try {
    if (!attemptId || !Number.isSafeInteger(grosze)) return { outcome: 'unknown', verify: { error: 'no_attempt' } }
    const [details, ledger] = await Promise.all([
      transactionDetails({ ...cfg, timeoutMs: Math.min(cfg.timeoutMs ?? VERIFY_READ_TIMEOUT_MS, VERIFY_READ_TIMEOUT_MS) }, txn),
      refundLedger(admin, attemptId, { excludeId: refundId }),
    ])
    const verify = { dpayRefunded: details.refundedGrosze, dpayCount: details.refundCount, ...ledger }
    if (!Number.isSafeInteger(details.refundedGrosze) || !Number.isSafeInteger(details.refundCount) || ledger.inFlight > 0) {
      return { outcome: 'unknown', verify }
    }
    if (details.refundedGrosze === ledger.recorded + grosze && details.refundCount === ledger.recordedCount + 1) {
      return { outcome: 'accepted', verify }
    }
    if (details.refundedGrosze === ledger.recorded && details.refundCount === ledger.recordedCount) {
      return { outcome: 'rejected', verify }
    }
    return { outcome: 'unknown', verify }
  } catch (err) {
    return { outcome: 'unknown', verify: { error: String(err?.message ?? err) } }
  }
}

/**
 * Acts on one confirm_order result. `outcome` is that result ({ outcome, refund? }) plus
 * the `orderId` and `txn` it was called with.
 *   voucher_issued → „Twój voucher na …” (the gift voucher's confirmation), claimed the same way
 *   shop_paid → „Odbiór na miejscu — …” (the shop order's confirmation), claimed the same way
 *   confirmed / late_confirmed  → the confirmation e-mail, then the consent requests to the
 *     group's added adults (issueOrderConsentRequests, at most once each)
 *   double_payment / late_refund → the full refund at dpay (no value: everything left),
 *     logged, settled (settle_refund), the refund e-mail when dpay accepted it, and an
 *     operator alert for an outcome nobody may retry automatically (rejected, pending,
 *     unknown); insufficient_balance is retried by the job
 *   anything else (already_*, unknown_attempt, amount_mismatch) → nothing more; the RPC
 *     already raised its alert
 * The refund e-mail states the refund's own reason (full, duplicate, closed, cancelled,
 * unavailable, double_payment); an unknown one falls back to the neutral 'late' sentence.
 * Never throws: the payment is already decided in the database.
 */
export async function settleConfirmOutcome(admin, cfg, outcome) {
  const { orderId, txn, refund } = outcome ?? {}
  const kind = outcome?.outcome
  // A competition change's surcharge was paid and the entry moved: no order confirmation and no
  // consent requests (the entry had both when it was registered). The change notice goes here, claimed
  // on the surcharge order's confirmation_sent_at like a confirmation (the job resends a lost one).
  if (kind === 'surcharge_moved') {
    await sendOrderConfirmation(admin, orderId)
    return { emailed: true }
  }
  // A gift voucher was issued („Twój voucher na …”) or a shop order paid („Odbiór na miejscu — …”): one
  // e-mail to the buyer, claimed like a confirmation (the job resends a lost one). Nobody is registered,
  // so there are no consent requests.
  if (kind === 'voucher_issued' || kind === 'shop_paid') {
    await sendOrderConfirmation(admin, orderId)
    return { emailed: true }
  }
  if (kind === 'confirmed' || kind === 'late_confirmed') {
    await sendOrderConfirmation(admin, orderId)
    // Plan 4 ruling 4: the added adults of a paid group are asked now that it is paid, never
    // before. issue_consent_request claims each request once, so a replay sends nothing.
    const consentRequests = await issueOrderConsentRequests(admin, orderId)
    return { emailed: true, consentRequests }
  }
  if ((kind !== 'double_payment' && kind !== 'late_refund') || !refund) return {}

  // P3-R10: claim the call. Of two callers holding the same refund (a crash replay, a second
  // isolate), only the one whose UPDATE stamps requested_at calls dpay.
  try {
    if (!(await claimRefundRequest(admin, refund.refundId))) return { refund: 'already_requested' }
  } catch (err) {
    console.error('refund claim failed:', err?.message)
    await raiseAlert(admin, 'refund_claim_failed', orderId, { refundId: refund.refundId, error: String(err?.message ?? err) })
    return { refund: 'not_requested' }
  }
  const sent = await executeRefund(admin, cfg, {
    orderId, txn, refundId: refund.refundId, messageId: refund.messageId, attemptId: refund.attemptId ?? null,
    grosze: refund.grosze, reason: refund.reason,
  })
  return { refund: sent }
}

/**
 * P3-R10: stamps refunds.requested_at for one refund → true when this caller stamped it (and so
 * may call dpay), false when it was stamped already. Throws on a database error.
 */
export async function claimRefundRequest(admin, refundId) {
  const { data, error } = await admin.from('refunds').update({ requested_at: new Date().toISOString() })
    .eq('id', refundId).is('requested_at', null).select('id')
  if (error) throw error
  return Boolean(data?.length)
}

/**
 * One dpay refund call for a refund this caller has CLAIMED (claimRefundRequest, or the retry
 * job's claim_refund_retries), then its log row, settle_refund, and the follow-up: the refund
 * e-mail when dpay accepted, an operator alert for an outcome nobody may retry automatically
 * (rejected, unknown, blocked). insufficient_balance is left to the retry job.
 * A 400 of an organizer refund is judged by verifyRefund before anything is stored; for an
 * automatic one (called from the IPN, order-status and the jobs, which cannot wait 10 s) it is
 * stored `unknown` and alerted, as nobody retries an automatic refund anyway. A 409 (`blocked`)
 * moved no money and is stored as `rejected`, with the alert `refund_blocked`: the operator writes
 * to dpay.
 * `grosze` is sent as the refund value only with `partial: true`; otherwise dpay refunds what is
 * left of the transaction (an automatic refund is always the whole payment).
 *
 * An organizer refund (Plan 6, D6-18) passes `organizer: true`:
 *   - dpay's 410 is stored as `unknown`, not `rejected` (ruling 3): an earlier refund that was never
 *     confirmed may have taken the money, so the reservation is kept for the operator;
 *   - it settles through `finish_organizer_refund`, never `settle_refund` (which refuses it), and
 *     `onSettled(result)` receives that RPC's answer ({ status, settled, cancelled, hostWithdraw });
 *   - no `sendRefundNotice`: the runner gets the club's organizerRefundEmail from the caller;
 *   - insufficient_balance is never retried, so the caller raises its alert (this function raises
 *     none for it, as for an automatic refund the retry job owns).
 * → the outcome string. Never throws.
 */
export async function executeRefund(admin, cfg, {
  orderId, txn, refundId, messageId, attemptId = null, grosze, reason, partial = false, source = null,
  organizer = false, onSettled = null,
}) {
  let result
  try {
    result = await refundTransaction(cfg, { transactionId: txn, messageId, ...(partial ? { grosze } : {}) })
  } catch (err) {
    result = { outcome: 'unknown', httpStatus: null, message: String(err?.message ?? err) }
  }
  if (organizer && result.httpStatus === 410) result = { ...result, outcome: 'unknown' }
  let verify = null
  if (result.outcome === 'failed' && organizer) {
    const checked = await verifyRefund(admin, cfg, { attemptId, txn, refundId, grosze })
    verify = checked.verify
    result = { ...result, outcome: checked.outcome }
  } else if (result.outcome === 'failed') {
    result = { ...result, outcome: 'unknown' }
  }
  const blocked = result.outcome === 'blocked'
  await logPaymentEvent(admin, {
    kind: 'refund',
    orderId,
    attemptId,
    payload: {
      refundId, reason, grosze, txn, ...(source ? { source } : {}),
      outcome: result.outcome, httpStatus: result.httpStatus, message: result.message, ...(verify ? { verify } : {}),
    },
  })
  let settled = null
  const outcome = blocked ? 'rejected' : SETTLED.has(result.outcome) ? result.outcome : 'unknown'
  const settleFn = organizer ? 'finish_organizer_refund' : 'settle_refund'
  try {
    const { data, error } = await admin.rpc(settleFn, { p_refund_id: refundId, p_outcome: outcome })
    if (error) throw error
    settled = organizer ? data?.settled : data
    if (onSettled) await onSettled(data)
  } catch (err) {
    console.error(`${settleFn} failed:`, err?.message)
    await raiseAlert(admin, 'refund_settle_failed', orderId, { refundId, outcome: result.outcome })
  }
  // 'already_settled': a final state (accepted / rejected) was recorded by someone else; the
  // follow-up belongs to them.
  if (settled === 'already_settled') return result.outcome
  if (result.outcome === 'accepted') {
    if (!organizer) await sendRefundNotice(admin, orderId, grosze, reason === 'double_payment' ? 'double' : (reason ?? 'late'))
  } else if (result.outcome !== 'insufficient_balance') {
    await raiseAlert(admin, `refund_${result.outcome}`, orderId, {
      refundId, txn, grosze, reason, httpStatus: result.httpStatus, ...(verify ? { verify } : {}),
    })
  }
  return result.outcome
}

// dpay statuses meaning the money arrived (the official SDK's isPaid reads both).
const DPAY_PAID = new Set(['paid', 'captured'])

// A dpay 'created' transaction this old can no longer be paid (PBL lives at most 15 minutes,
// BLIK about 2): it counts as a definitive "not paid".
const DEAD_CREATED_MS = 30 * 60_000

/**
 * Asks dpay about an order's unpaid attempts and confirms a paid one through confirm_order,
 * exactly as an IPN would (source 'poll'; confirm_order is idempotent per attempt), then
 * settleConfirmOutcome. Fail closed: an unrecognised status or amount never confirms.
 * `attempts`: [{ id, dpay_transaction_id, created_at }].
 * → { failed: dpay or RPC failures, settled: true only when EVERY attempt got a definitive
 *     non-paid answer ('expired', or 'created' older than DEAD_CREATED_MS) }. 'processing', a
 *     paid status, an unknown status or a failure leave settled false (Task 7 review I2: the
 *     „Zgłoszenie wygasło” notice needs that proof). Never throws.
 */
export async function checkAttemptsAtDpay(admin, cfg, orderId, attempts) {
  let failed = 0
  let settled = attempts.length > 0
  for (const a of attempts) {
    let details
    try {
      details = await transactionDetails(cfg, a.dpay_transaction_id)
    } catch (err) {
      failed++
      settled = false
      await logPaymentEvent(admin, {
        kind: 'status_check', orderId, attemptId: a.id,
        payload: { txn: a.dpay_transaction_id, ok: false, httpStatus: err?.httpStatus ?? null, message: err?.message ?? null, source: 'job' },
      })
      continue
    }
    await logPaymentEvent(admin, {
      kind: 'status_check', orderId, attemptId: a.id,
      payload: { txn: a.dpay_transaction_id, status: details.status, grosze: details.grosze, raw: details.raw, source: 'job' },
    })
    const age = Date.now() - Date.parse(a.created_at ?? 0)
    const dead = details.status === 'expired' || (details.status === 'created' && age >= DEAD_CREATED_MS)
    if (!dead) settled = false
    if (!DPAY_PAID.has(details.status) || !Number.isSafeInteger(details.grosze)) continue
    const { data: outcome, error } = await admin.rpc('confirm_order', {
      p_order_id: orderId, p_txn: a.dpay_transaction_id, p_grosze: details.grosze, p_source: 'poll',
    })
    if (error) {
      failed++
      console.error('confirm_order (job) failed:', error.message)
      continue
    }
    await settleConfirmOutcome(admin, cfg, { ...outcome, orderId, txn: a.dpay_transaction_id })
  }
  return { failed, settled }
}
