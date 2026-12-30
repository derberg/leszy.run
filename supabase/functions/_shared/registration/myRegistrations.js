// „Moje zapisy” (/profil/zapisy): every registration event the session is part of, as the buyer of
// an order or as a person on an entry (its own, one it registered, a child it is guardian of).
// The gift vouchers and shop orders it bought are lists of their own.
// Plain ESM: the edge function `my-registrations` reads the rows, this shapes them.
import { warsawToday } from './dates.js'
import { pendingSurcharge } from './entries.js'
import { selfServiceActions } from './selfService.js'
import { giftVoucherStatus } from './giftVouchers.js'

/** Entry statuses listed: live ones only. */
export const LISTED_REGISTRATION_STATUSES = Object.freeze(['confirmed', 'pending_payment'])
/** Order statuses listed: an expired or cancelled order is no longer the buyer's business. */
export const LISTED_ORDER_STATUSES = Object.freeze(['pending', 'paid'])

const byCreated = (a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || String(a.id).localeCompare(String(b.id))

/**
 * Upcoming events first, soonest first (an event with no date last among them), then past events,
 * most recent first. `today` is a Warsaw YYYY-MM-DD; race day itself counts as upcoming.
 */
export function compareEvents(a, b, today) {
  const pastA = a.eventDate != null && a.eventDate < today
  const pastB = b.eventDate != null && b.eventDate < today
  if (pastA !== pastB) return pastA ? 1 : -1
  if (a.eventDate !== b.eventDate) {
    if (a.eventDate == null) return 1
    if (b.eventDate == null) return -1
    return pastA ? b.eventDate.localeCompare(a.eventDate) : a.eventDate.localeCompare(b.eventDate)
  }
  return String(a.eventName ?? '').localeCompare(String(b.eventName ?? ''), 'pl') || String(a.eventId).localeCompare(String(b.eventId))
}

/**
 * Shapes the rows into the answer's `data`.
 * @param {object} p
 * @param {string} p.userId the session's profile id
 * @param {object[]} p.settings registration_settings rows: event_id, slug, name, state, event_date, first_start_time
 * @param {object[]} p.orders orders rows: id, event_id, buyer_profile_id, status, total, expires_at, paid_at, created_at,
 *   kind, surcharge_registration_id, surcharge_to_category_id. A competition change's surcharge
 *   (kind 'surcharge') owns no registration, so it is never an order of its own here (a paid one
 *   would read as an order whose entries all went): an open one the session pays is the entry's
 *   `surcharge` ({ orderId, toCompetition, grosze, expiresAt }, else null), so RA5 can link to it.
 * @param {object[]} p.registrations registrations rows: id, event_id, category_id, status, first_name, last_name, profile_id, created_at
 * @param {object[]} p.competitions competitions rows: category_id, name
 * @param {Map<string, number>} [p.refunded] order id → grosze dpay has paid back (accepted refunds)
 * @param {Set<string>} [p.liveOrderIds] orders that still hold a live entry; a paid order outside it
 *   had every entry cancelled (`cancelled: true`). Omitted, no order is marked.
 * @param {Set<string>} [p.awaitingMe] registration ids waiting for the session's acceptance (ownConsent.js)
 * @param {string|null} [p.email] the session's address (an adult entry at it is the session's to change)
 * @param {Set<string>} [p.captains] registration ids that captain their team
 * @param {object[]} [p.openSurcharges] pending surcharge orders of the listed entries, whoever pays them
 *   (kind, status, expires_at, surcharge_registration_id): any of them hides „Zmień konkurencję”
 * @param {Set<string>} [p.enabledClubs] club ids with registration_enabled; settings rows need club_id
 * @param {Set<string>} [p.agreementClubs] club ids that accepted the organizer agreement (any version)
 *   (clubsWithAgreement in organizer.js): „Zmień konkurencję” only there
 * @param {Map<string, Set<string>>} [p.changeTargets] event id → its visible individual competitions
 *   (changeTargetsByEvent in selfService.js): „Zmień konkurencję” only with another one to go to
 * @param {Map<string, object>} [p.transfers] registration id → its transfer block (transferViews in
 *   transfers.js, the same one my-event-registrations returns); a person without one gets null
 * @param {Date} [p.now]
 * Each person carries `actions: { change, edit }` (selfService.js), registrations rows then also
 * need email, guardian_profile_id, team_id and settings closes_at, runner_competition_change,
 * runner_data_edit; without them both are false.
 */
export function shapeMyRegistrations({ userId, email = null, awaitingMe = new Set(), settings, orders, registrations, competitions, refunded = new Map(), liveOrderIds = null, captains = new Set(), openSurcharges = [], enabledClubs = new Set(), agreementClubs = new Set(), changeTargets = new Map(), transfers = new Map(), now = new Date() }) {
  const settingsOf = new Map(settings.filter((s) => s.state !== 'draft').map((s) => [s.event_id, s]))
  const compName = new Map(competitions.map((c) => [c.category_id, c.name]))
  const events = new Map()
  const eventFor = (eventId) => {
    const s = settingsOf.get(eventId)
    if (!s) return null
    if (!events.has(eventId)) {
      events.set(eventId, {
        eventId,
        slug: s.slug,
        eventName: s.name ?? null,
        eventDate: s.event_date ?? null,
        firstStartTime: s.first_start_time ? String(s.first_start_time).slice(0, 5) : null,
        orders: [],
        people: [],
      })
    }
    return events.get(eventId)
  }

  const isSurcharge = (o) => o.kind === 'surcharge'
  const surcharges = orders.filter((o) => isSurcharge(o) && o.buyer_profile_id === userId)
  const seenOrders = new Set()
  for (const o of [...orders].sort(byCreated)) {
    if (isSurcharge(o) || seenOrders.has(o.id) || o.buyer_profile_id !== userId || !LISTED_ORDER_STATUSES.includes(o.status)) continue
    const ev = eventFor(o.event_id)
    if (!ev) continue
    seenOrders.add(o.id)
    ev.orders.push({
      id: o.id,
      status: o.status,
      total: o.total,
      refunded: refunded.get(o.id) ?? 0,
      cancelled: o.status === 'paid' && liveOrderIds != null && !liveOrderIds.has(o.id),
      expiresAt: o.expires_at ?? null,
      paidAt: o.paid_at ?? null,
      createdAt: o.created_at ?? null,
    })
  }

  const seenRegs = new Set()
  for (const r of [...registrations].sort(byCreated)) {
    if (seenRegs.has(r.id) || !LISTED_REGISTRATION_STATUSES.includes(r.status)) continue
    const ev = eventFor(r.event_id)
    if (!ev) continue
    seenRegs.add(r.id)
    const surcharge = pendingSurcharge(r.id, surcharges, compName, now)
    const anySurcharge = surcharge != null || pendingSurcharge(r.id, openSurcharges, compName, now) != null
    const s = settingsOf.get(r.event_id)
    ev.people.push({
      id: r.id,
      firstName: r.first_name,
      lastName: r.last_name,
      competition: compName.get(r.category_id) ?? null,
      status: r.status,
      mine: r.profile_id != null && r.profile_id === userId,
      needsMyConsent: awaitingMe.has(r.id),
      // The person has their own address; a child's entry is accepted by the parent it waits for.
      asGuardian: awaitingMe.has(r.id) && r.email == null,
      surcharge,
      actions: selfServiceActions({
        reg: r, settings: s, session: { userId, email }, clubEnabled: enabledClubs.has(s.club_id),
        clubAgreement: agreementClubs.has(s.club_id), changeTargets: changeTargets.get(r.event_id) ?? null,
        captain: captains.has(r.id), surchargeOpen: anySurcharge, now,
      }),
      transfer: transfers.get(r.id) ?? null,
    })
  }

  for (const ev of events.values()) {
    // What waits for the session's acceptance, then its own entry, the rest in the order they were made.
    ev.people.sort((a, b) => Number(b.needsMyConsent) - Number(a.needsMyConsent) || Number(b.mine) - Number(a.mine))
  }
  const today = warsawToday(now)
  return [...events.values()]
    .filter((ev) => ev.orders.length > 0 || ev.people.length > 0)
    .sort((a, b) => compareEvents(a, b, today))
}

// The organizer's full refund of the voucher is reserved (reserve_organizer_refund disabled the code)
// and dpay has not settled it: the code does not work, so the row says „zwrot w toku”, as the order
// page's refundPending does (orderFlow.js). A refused refund enables it again; an accepted one is „zwrócony”.
const refundPending = (v, refunded) => v.disabled_at != null && v.redeemed_at == null && v.expired_at == null && !refunded

/**
 * „Kupione vouchery” (/profil/zapisy): the gift vouchers the session bought. Only a paid voucher order
 * that issued its voucher is listed, in any status (aktywny, wykorzystany, wygasły, zwrócony, the
 * order page's word, giftVoucherStatus); an unpaid or expired-unpaid order is left out. A row carries
 * what the buyer's own order page shows of it, never the occasion, dedication or „Od kogo”.
 * Active first, then the rest; each by the event's date as compareEvents orders events, then the
 * latest „ważny do” first.
 * @param {object} p
 * @param {string} p.userId the session's profile id (the order's buyer_profile_id, as order-status checks)
 * @param {object[]} p.settings registration_settings rows: event_id, slug, name, state, event_date
 * @param {object[]} p.orders orders rows: id, event_id, buyer_profile_id, kind, status, gift_category_id
 * @param {object[]} p.vouchers vouchers rows: id, gift_order_id, code, used, valid_until, redeemed_at, expired_at, disabled_at
 * @param {object[]} p.competitions competitions rows: category_id, name
 * @param {object[]} [p.lines] the orders' voucher order_lines: id, order_id, amount
 * @param {Map<string, number>} [p.lineRefunded] order line id → grosze dpay paid back (accepted refunds)
 * @param {Date} [p.now]
 * @returns {{ orderId: string, eventId: string, slug: string, eventName: string|null, eventDate: string|null,
 *   competition: string|null, code: string, status: string, validUntil: string }[]}
 */
export function shapeMyVouchers({ userId, settings, orders, vouchers, competitions, lines = [], lineRefunded = new Map(), now = new Date() }) {
  const settingsOf = new Map(settings.filter((s) => s.state !== 'draft').map((s) => [s.event_id, s]))
  const compName = new Map(competitions.map((c) => [c.category_id, c.name]))
  const voucherOf = new Map(vouchers.map((v) => [v.gift_order_id, v]))
  const lineOf = new Map(lines.map((l) => [l.order_id, l]))
  const out = []
  for (const o of orders) {
    if (o.kind !== 'voucher' || o.status !== 'paid' || o.buyer_profile_id !== userId) continue
    const v = voucherOf.get(o.id)
    const s = settingsOf.get(o.event_id)
    if (!v || !s) continue
    const line = lineOf.get(o.id)
    const refunded = line != null && line.amount > 0 && (lineRefunded.get(line.id) ?? 0) >= line.amount
    out.push({
      orderId: o.id,
      eventId: o.event_id,
      slug: s.slug,
      eventName: s.name ?? null,
      eventDate: s.event_date ?? null,
      competition: compName.get(o.gift_category_id) ?? null,
      code: v.code,
      status: refundPending(v, refunded) ? 'zwrot w toku' : giftVoucherStatus({
        used: v.used, redeemedAt: v.redeemed_at, expiredAt: v.expired_at, validUntil: v.valid_until, refunded,
      }, now),
      validUntil: v.valid_until,
    })
  }
  const today = warsawToday(now)
  return out.sort((a, b) => Number(b.status === 'aktywny') - Number(a.status === 'aktywny')
    || compareEvents(a, b, today)
    || String(b.validUntil).localeCompare(String(a.validUntil))
    || a.orderId.localeCompare(b.orderId))
}

/**
 * „Zakupy ze sklepiku” (/profil/zapisy): the session's extras shop orders, unpaid and paid.
 * @param {object} p
 * @param {string} p.userId the session's profile id
 * @param {(object|null)[]} p.views loadOrderView's results for kind 'shop'
 * @param {Date} [p.now]
 * @returns {{ orderId: string, event: { id, slug, name, date }, items: { lineId, name, variant, qty, amount, refunded }[],
 *   total: number, refunded: number, pickup: { place, hours, date }|null, pickupRemoved: boolean, status: 'pending'|'paid'|'refunded',
 *   createdAt: string, expiresAt: string|null }[]} `total` is what was ordered; `refunded` what dpay gave
 *   back of the products; status 'refunded' once that is all of it. `pickupRemoved`: the club has no pickup now, `pickup` is the
 *   last one told. Unpaid orders first, then events in compareEvents' order, the newest order first within one.
 */
export function shapeMyPurchases({ userId, views, now = new Date() }) {
  const today = warsawToday(now)
  const eventOf = (p) => ({ eventDate: p.event.date, eventName: p.event.name, eventId: p.event.id })
  return views
    .filter((v) => v?.kind === 'shop' && v.order.buyer_profile_id === userId && LISTED_ORDER_STATUSES.includes(v.order.status))
    .map(({ order, settings, shop }) => {
      const refunded = shop.items.reduce((n, i) => n + i.refunded, 0)
      return {
        orderId: order.id,
        event: { id: order.event_id, slug: settings?.slug ?? null, name: settings?.name ?? null, date: settings?.event_date ?? null },
        items: shop.items,
        total: order.total,
        refunded,
        pickup: shop.pickup,
        pickupRemoved: shop.pickupRemoved === true,
        status: order.status === 'paid' && refunded >= order.total ? 'refunded' : order.status,
        createdAt: order.created_at,
        expiresAt: order.expires_at ?? null,
      }
    })
    .sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending')
      || compareEvents(eventOf(a), eventOf(b), today)
      || String(b.createdAt).localeCompare(String(a.createdAt)) || a.orderId.localeCompare(b.orderId))
}
