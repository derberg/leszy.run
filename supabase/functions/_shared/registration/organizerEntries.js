// The organizer panel's rows (B3): every registration of one event, read on the service role and
// shaped for the panel and the CSV. Shared by list-event-registrations and
// export-event-registrations, so the export holds exactly what the panel shows. The caller has
// already checked that the session is the owner or an admin of the event's club.
import { refundsInFlight } from './refundInFlight.js'
import { allRows } from './allRows.js'
import { dpayCommission } from './money.js'
import { paymentStatusOf, registrationRole } from './group.js'
import { entryMoney, entryStatusKey, pendingSurcharge, shopOrderStatus, unconfirmedRefundGrosze } from './entries.js'
import { extrasText } from './extrasList.js'
import { entryOwedDetails } from './memberDetails.js'
import { issueView } from './deliveryIssues.js'
import { warsawDayStart } from './dates.js'
import { fitsPlaces, freePlaces } from './capacity.js'
import { maskGiftCode } from './giftVouchers.js'
import { withdrawnAtOf } from './shop.js'

const LIVE = new Set(['confirmed', 'pending_payment'])
const ID_CHUNK = 100
// An entry whose person deleted the account reads „Usunięte konto Usunięte konto”: not a name.
const DELETED = 'Usunięte konto'
const ORGANIZER = 'Organizator'
const fullName = (r) => (r.first_name === DELETED ? null : `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim())
const roleOf = registrationRole

const REG_COLUMNS = 'id, category_id, order_id, first_name, last_name, birth_date, gender, phone, city, club, nationality, ' +
  'ice_name, ice_phone, email, age_group_label, status, created_at, price, list_price, refunded, partner_id, voucher_id, participant_id, profile_id, ' +
  'registered_by_profile_id, consent_state, guardian_profile_id, guardian_name, guardian_removed_at, guardian_named, team_id'

// Who registered each added adult and child, by the rule consentRequests.js names the buyer
// in the consent e-mail; everything but the display name comes from rows already read.
async function registeredByNames(admin, regs, orderOf, eventId) {
  // Carry T7 (c): an entry the organizer's own transfer created came from the organizer, not from
  // the original buyer whose order it keeps (registeredBy.js names the club the same way).
  const moved = await allRows(() => admin.from('transfers').select('id, new_registration_id')
    .eq('event_id', eventId).eq('kind', 'organizer').order('id'))
  const byOrganizer = new Set(moved.map((t) => t.new_registration_id))
  const byProfile = new Map()
  // Lowest precedence first; a later set overrides. Within a list the latest row wins.
  const latestFirst = regs.filter((r) => LIVE.has(r.status)).reverse()
  const ids = [...new Set(regs.filter((r) => roleOf(r) !== 'self').map((r) => r.registered_by_profile_id).filter(Boolean))]
  // One request per ID_CHUNK ids: every id travels in the GET URL, and a large event has hundreds of payers.
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK)
    const profiles = await allRows(() => admin.from('profiles').select('id, display_name').in('id', chunk).is('deleted_at', null).order('id'))
    // A deleted account's display name („Uczestnik anonimowy”) names nobody: left out above.
    for (const p of profiles) if (p.display_name?.trim()) byProfile.set(p.id, p.display_name.trim())
  }
  const setFirst = (rows, key, name) => {
    const seen = new Set()
    for (const x of rows) {
      const n = name(x)
      if (!x[key] || !n || seen.has(x[key])) continue
      seen.add(x[key])
      byProfile.set(x[key], n)
    }
  }
  setFirst(latestFirst.filter((r) => r.guardian_profile_id), 'guardian_profile_id', (r) => r.guardian_name?.trim())
  setFirst(latestFirst.filter((r) => r.profile_id && roleOf(r) === 'self'), 'profile_id', fullName)
  return (r) => (byOrganizer.has(r.id) ? ORGANIZER : null)
    || orderOf.get(r.order_id)?.buyer_name?.trim() || byProfile.get(r.registered_by_profile_id) || null
}

const groupBy = (items, key) => {
  const out = new Map()
  for (const item of items) {
    const k = item[key]
    if (k == null) continue
    if (!out.has(k)) out.set(k, [])
    out.get(k).push(item)
  }
  return out
}

/**
 * Every registration of the event in sign-up order, with the panel's fields.
 * `guardianEmail: true` (the exports) adds a child's guardian address (the CSV's „E-mail opiekuna”) and
 * a shop buyer's (`email`); the panel gets neither. → { rows, counts, teams, competitions, event, partners,
 * extras, shopOrders }
 *
 * Rows keep Plans 2–5's fields (id, name, competition, ageGroupLabel, status, createdAt,
 * paymentStatus, expiresAt, role, consentState, guardianName, guardianRemoved, registeredBy, team)
 * and add:
 *   categoryId, firstName, lastName, birthDate, gender, phone, city, club, nationality, iceName,
 *   icePhone, email     the person, for „Edytuj dane” and the CSV (a deleted account: names null)
 *   bib                 participants.bib_number, null when none
 *   orderId, price      the entry's order and price
 *   lines               [{ id, kind, amount, refunded }]: the order lines of this registration,
 *                       a competition change's surcharge line only once its own order is paid
 *                       (entries.js entryMoney); the refund dialog refunds each against its order.
 *                       An entry a gift voucher paid for (redeemed) also carries the voucher order's
 *                       line, { kind: 'voucher', gift: true }: refunded to the voucher's buyer
 *   paidAmount          the total of the lines whose own order is paid
 *   entryRefunded       registrations.refunded: everything given back of the entry and its
 *                       surcharges, a difference refunded outside the system included
 *   surcharge           { orderId, toCompetition, grosze, expiresAt } while a dearer competition
 *                       change waits for its payment, else null
 *   paidOffline         the order was marked „opłacone poza systemem” (statusKey 'paid_offline')
 *   offlineNote         the club's note on that order, null otherwise (organizer only)
 *   orderTotal          the order's frozen total, null without an order
 *   refunded            the extras' refunds plus entryRefunded, reservations included
 *   refundUnconfirmed   grosze of organizer refunds dpay has not confirmed (in `refunded` too)
 *   statusKey           entryStatusKey, from this row's own refunds and participant
 *   autoRefundReason    'full' when the order was refunded automatically for a full competition
 *   partnerId, partnerName  the entry's partner (event_partners, hidden ones too), null when none
 *   refundPending           a refund of the entry waits for dpay (V-87): no transfer is offered
 *   transferTo          the competitions an organizer transfer may move the entry to (same price
 *                       in its frozen tier, visible, individual; a captain's own), [] when none
 *   voucherCode         the code the entry was bought with, null when none; a gift voucher's masked
 *                       (maskGiftCode, NBK-••••-••RM)
 *   missingFields       what a team member still owes (memberDetails.js: the captain gave only the
 *                       name, birth date, gender and e-mail), [] when nothing; the panel's „brak danych”
 *   extras              every extra line of the entry, paid or not: [{ lineId, extraId, name, variantId,
 *                       variant, qty, amount, refunded, extraOrder, variantOrder }], in the event's order
 *                       (extra, then variant: sort_order, id; the two indexes are that order)
 *   withdrawn           the participant is withdrawn („Nie startuje”) or removed
 *   deliveryIssues      the open e-mail delivery problems SendGrid reported about this entry
 *                       (registration_email_issues, deliveryIssues.js issueView), newest first:
 *                       [{ kind, toRole, outcome, reason, at, label, canResend, canEdit }], [] when
 *                       none; never an address
 * partners are the event's: [{ id, name, count }], count = the live entries attributed to each
 * (pending_payment or confirmed, not lapsed). Organizer-only, like the rows (V-38).
 * shopOrders are the purchases without an entry (orders.kind 'shop'), oldest first, never among the rows,
 * the counts per person or the extras' units: the paid ones and the unpaid ones still open for payment
 * (an expired or cancelled one is left out: it holds no goods and no money). Each
 * { orderId, buyerName (a deleted account „Usunięte konto”), items (as a row's `extras`, plus withdrawnAt: when the buyer withdrew from it, or null), total,
 * refunded, refundUnconfirmed, createdAt, expiresAt, status (shopOrderStatus), lines [{ id, kind, name,
 * amount, refunded }] for the refund dialog, refundable (money left, before race day), cancellable };
 * counts.shopIncome is their paid money less refunds, an unconfirmed refund still in, grosze.
 * extras are the event's extras in its order: [{ id, name, count }], count = units (qty) on live
 * entries (pending_payment or confirmed, not lapsed).
 * counts are per person (D5-32), with people's places (placesLeft) and teams' (teamPlacesLeft) apart;
 * counts.dpayFee is dpay's commission on the event so far (money.js dpayCommission), grosze;
 * counts.deliveryIssues: the rows with at least one open delivery issue;
 * counts.giftVoucherIncome: the paid gift vouchers' money not on any row (not redeemed, or redeemed
 * by no entry still listed), grosze, unconfirmed refunds still in; counts.giftVouchersActive: the
 * gift vouchers holding a place;
 * counts.offlineTotal / offlineOrders: the orders marked „opłacone poza systemem”, their totals in
 * grosze and their number, never added to the online income;
 * competitions are the visible ones (entryCounts' limit), in the event's order; a team carries
 * `captainId` (the row its ⋯ acts on) and the event its `slug` (the squad page's address).
 */
export async function loadEntries(admin, settings, { guardianEmail = false, now = new Date() } = {}) {
  const eventId = settings.event_id
  const regColumns = guardianEmail ? `${REG_COLUMNS}, guardian_email` : REG_COLUMNS
  const [regs, comps, orders, teamRows, lineRows, refundRows, participants, partnerRows, voucherRows, priceRows, attemptRows, extraRows, withdrawalRows, issueRows] = await Promise.all([
    allRows(() => admin.from('registrations').select(regColumns)
      .eq('event_id', eventId).order('created_at').order('id')),
    // In the event's own order (the wizard's), which the panel's chips follow.
    allRows(() => admin.from('competitions').select('category_id, name, capacity, taken, held, hidden_at, kind, sort_order')
      .eq('event_id', eventId).order('sort_order').order('category_id')),
    allRows(() => admin.from('orders').select(`id, kind, total, status, expires_at, buyer_name, tier_id, paid_offline_at, offline_note, surcharge_registration_id, surcharge_to_category_id, created_at${guardianEmail ? ', buyer_email' : ''}`)
      .eq('event_id', eventId).order('id')),
    allRows(() => admin.from('teams').select('id, name, category_id, captain_registration_id, released_at').eq('event_id', eventId).order('id')),
    allRows(() => admin.from('order_lines').select('id, order_id, kind, registration_id, amount, refunded, extra_variant_id, qty, orders!inner(event_id)')
      .eq('orders.event_id', eventId).order('id')),
    allRows(() => admin.from('refunds').select('id, order_id, payment_attempt_id, order_line_id, kind, reason, dpay_status, amount, orders!inner(event_id)')
      .eq('orders.event_id', eventId).order('id')),
    allRows(() => admin.from('participants').select('id, registration_id, bib_number, removed_at, withdrawn_at')
      .eq('event_id', eventId).not('registration_id', 'is', null).order('id')),
    allRows(() => admin.from('event_partners').select('id, name').eq('event_id', eventId).order('id')),
    allRows(() => admin.from('vouchers').select('id, code, gift_order_id, holds_slot, redeemed_at').eq('event_id', eventId).order('id')),
    allRows(() => admin.from('competition_prices').select('category_id, tier_id, amount, competitions!inner(event_id)')
      .eq('competitions.event_id', eventId).order('category_id').order('tier_id')),
    // Only for dpay's commission (counts.dpayFee): every payment dpay took.
    allRows(() => admin.from('payment_attempts').select('id, grosze, status, orders!inner(event_id)')
      .eq('orders.event_id', eventId).in('status', ['paid', 'refunded']).order('id')),
    // The extras list (dodatki), in the event's order (the wizard's).
    allRows(() => admin.from('extras').select('id, name, sort_order')
      .eq('event_id', eventId).order('sort_order').order('id')),
    // What shop buyers withdrew from, with neither the name nor the address.
    allRows(() => admin.from('shop_withdrawals').select('id, order_id, withdrawn_at, items, orders!inner(event_id)')
      .eq('orders.event_id', eventId).order('id')),
    // The open e-mail delivery problems (one per registration, kind and recipient role).
    allRows(() => admin.rpc('registration_email_issues', { p_event: eventId })
      .order('registration_id').order('kind').order('to_role')),
  ])
  const extraIds = extraRows.map((x) => x.id)
  const variantRows = extraIds.length
    ? await allRows(() => admin.from('extra_variants').select('id, extra_id, label, sort_order')
      .in('extra_id', extraIds).order('extra_id').order('sort_order').order('id'))
    : []
  // extraOrder / variantOrder: the index in the event's order (sort_order, then id), which the
  // extras list sorts its totals by.
  const extraOf = new Map(extraRows.map((x, i) => [x.id, { ...x, order: i }]))
  const variantOf = new Map()
  for (const x of extraRows) {
    variantRows.filter((v) => v.extra_id === x.id)
      .forEach((v, i) => variantOf.set(v.id, { ...v, order: i }))
  }
  /** The row's extras from every one of its extra lines, paid or not (entryMoney's lines aside). */
  function extrasOf(regLines) {
    return regLines.filter((l) => l.kind === 'extra' && variantOf.has(l.extra_variant_id))
      .map((l) => {
        const v = variantOf.get(l.extra_variant_id)
        const x = extraOf.get(v.extra_id)
        return {
          lineId: l.id, extraId: x.id, name: x.name, variantId: v.id, variant: v.label,
          qty: l.qty, amount: l.amount, refunded: l.refunded ?? 0, extraOrder: x.order, variantOrder: v.order,
        }
      })
      .sort((a, b) => a.extraOrder - b.extraOrder || a.variantOrder - b.variantOrder || (a.lineId < b.lineId ? -1 : 1))
  }
  // V-87 (M-1): ⋯ „Przekaż pakiet” is not offered while a refund of the entry waits for dpay.
  const inFlight = await refundsInFlight(admin, regs.filter((r) => r.status === 'confirmed').map((r) => r.id))
  const partnerName = new Map(partnerRows.map((p) => [p.id, p.name]))
  // A gift voucher's code is masked (maskGiftCode): the organizer never gets one in full.
  const voucherCode = new Map(voucherRows.map((v) => [v.id, v.gift_order_id ? maskGiftCode(v.code) : v.code]))
  // Gift vouchers (a paid voucher order each): a redeemed one's line is shown on the row of the entry
  // it paid for (giftLineFor), so the organizer refunds it there, to the buyer; every other paid
  // voucher's money is counts.giftVoucherIncome.
  const giftLines = new Map(lineRows.filter((l) => l.kind === 'voucher').map((l) => [l.order_id, l]))
  const giftVouchers = voucherRows.filter((v) => v.gift_order_id)
  const giftOf = new Map(giftVouchers.map((v) => [v.id, v]))
  // The one row per redeemed voucher: its confirmed entry, else (cancelled, moved on) the newest.
  const giftRowOf = new Map()
  for (const r of regs) {
    const v = r.voucher_id ? giftOf.get(r.voucher_id) : null
    if (!v?.redeemed_at) continue
    const held = giftRowOf.get(v.id)
    if (!held || r.status === 'confirmed' || held.status !== 'confirmed') giftRowOf.set(v.id, r)
  }
  const giftRowIds = new Set([...giftRowOf.values()].map((r) => r.id))
  /** The redeemed gift voucher's line for this row, `gift: true`, or null. */
  const giftLineFor = (r) => {
    if (!giftRowIds.has(r.id)) return null
    const v = giftOf.get(r.voucher_id)
    const l = giftLines.get(v.gift_order_id)
    return l && orderOf.get(l.order_id)?.status === 'paid' ? l : null
  }
  const nameOf = new Map(comps.map((c) => [c.category_id, c.name]))
  const orderOf = new Map(orders.map((o) => [o.id, o]))
  const regOf = new Map(regs.map((r) => [r.id, r]))
  const linesOf = groupBy(lineRows, 'registration_id')
  const refundsOfLine = groupBy(refundRows, 'order_line_id')
  const participantOf = new Map(participants.map((p) => [p.registration_id, p]))
  const fullRefundOrders = new Set(refundRows.filter((f) => f.kind === 'automatic' && f.reason === 'full').map((f) => f.order_id))
  const teamOf = new Map(teamRows.map((t) => {
    const members = regs.filter((r) => r.team_id === t.id && LIVE.has(r.status))
    return [t.id, {
      id: t.id,
      name: t.name,
      size: members.length,
      consentAccepted: members.filter((r) => r.consent_state !== 'awaiting').length,
      fee: regOf.get(t.captain_registration_id)?.price ?? 0,
    }]
  }))
  const orderOfReg = (r) => (r.order_id ? orderOf.get(r.order_id) : null)
  // TransferDialog's competitions (B3, Plan 7): apply_transfer's rules for the target, as the
  // client can see them. A confirmed entry moves to a visible individual competition whose list
  // price in the entry's frozen tier equals its own (ruling 2; a free entry, with no tier, to a
  // 0 zł one), a team captain only within the team's competition. The RPC decides; this list only
  // keeps the select from offering what it would refuse.
  const priceOf = new Map(priceRows.map((p) => [`${p.category_id}:${p.tier_id}`, p.amount]))
  // A hidden competition is no target, except the entry's own: apply_transfer refuses `unavailable`
  // only for a move INTO a hidden one, so a transfer within it stays allowed (9b I-2).
  const individual = comps.filter((c) => c.kind !== 'team')
  function transferTo(r) {
    if (r.status !== 'confirmed') return []
    // A captain stays in the team's competition, with no price check here: the SQL still compares
    // (price_differs), but the own competition's cell in the order's frozen tier is locked once the
    // competition is in use (ruling 9, A8), and a confirmed team makes it in use, so the list price
    // still equals that cell (9b M-4).
    if (r.team_id) return [r.category_id]
    const tier = orderOfReg(r)?.tier_id ?? null
    const listPrice = r.list_price ?? 0
    return individual
      .filter((c) => !c.hidden_at || c.category_id === r.category_id)
      // A move into another competition needs a free place there (apply_transfer's `full`, sec M1).
      .filter((c) => c.category_id === r.category_id || fitsPlaces(c, 1))
      .filter((c) => (tier ? priceOf.get(`${c.category_id}:${tier}`) ?? null : 0) === listPrice)
      .map((c) => c.category_id)
  }

  /**
   * giftVoucherIncome: what paid gift vouchers not shown on any row hold (line amount less its
   * refunds, an unconfirmed refund still counted, as entryCounts' clubIncome does), grosze.
   * giftVouchersActive: the gift vouchers that hold a place now.
   */
  function giftVoucherCounts() {
    let income = 0
    for (const v of giftVouchers) {
      if (giftRowOf.has(v.id) && giftLineFor(giftRowOf.get(v.id))) continue
      const l = giftLines.get(v.gift_order_id)
      if (!l || orderOf.get(l.order_id)?.status !== 'paid') continue
      income += l.amount - (l.refunded ?? 0) + unconfirmedRefundGrosze({ refunds: refundsOfLine.get(l.id) ?? [] })
    }
    return { giftVoucherIncome: income, giftVouchersActive: giftVouchers.filter((v) => v.holds_slot).length }
  }

  const visible = comps.filter((c) => !c.hidden_at)
  // placesLeft: capacity minus confirmed entries and the places paid gift vouchers hold, over the
  // visible competitions. Entries awaiting payment hold no place (P3-R15), so they do not lower
  // it. A team competition's places are teams (D5-28), so they never join a person's: placesLeft is the individual
  // competitions' (null on an event of team competitions only), teamPlacesLeft the team
  // competitions' (null when there is none).
  const isTeam = (c) => c.kind === 'team'
  const left = (list) => list.filter((c) => !c.hidden_at)
    .reduce((n, c) => n + freePlaces({ capacity: c.capacity ?? 0, taken: c.taken ?? 0, held: c.held }), 0)
  const teamComps = comps.filter(isTeam)
  const placesLeft = teamComps.length && teamComps.length === comps.length ? null : left(comps.filter((c) => !isTeam(c)))
  const teamPlacesLeft = teamComps.length ? left(teamComps) : null
  // „Opłacone poza systemem”: the money the organizer took outside LESZY.RUN, never part of the
  // online income. Each marked order at its frozen total.
  const offline = orders.filter((o) => o.status === 'paid' && o.paid_offline_at)
  const counts = {
    paid: 0, awaiting: 0, free: 0, placesLeft, teamPlacesLeft, awaitingConsent: 0,
    dpayFee: dpayCommission({ attempts: attemptRows, refunds: refundRows }),
    offlineTotal: offline.reduce((n, o) => n + o.total, 0),
    offlineOrders: offline.length,
    deliveryIssues: 0,
    ...giftVoucherCounts(),
  }
  const linesOfOrder = groupBy(lineRows, 'order_id')
  const refundOpen = !settings.event_date || now < warsawDayStart(settings.event_date)
  const withdrawalsOf = groupBy(withdrawalRows, 'order_id')
  const shopOrders = orders
    .filter((o) => o.kind === 'shop' && (o.status === 'paid' || (o.status === 'pending' && !(Date.parse(o.expires_at) <= now.getTime()))))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .map((o) => {
      const items = extrasOf(linesOfOrder.get(o.id) ?? [])
        .map((i) => ({ ...i, withdrawnAt: withdrawnAtOf(withdrawalsOf.get(o.id) ?? [], i.lineId) }))
      const refunds = items.flatMap((i) => refundsOfLine.get(i.lineId) ?? [])
      const refunded = items.reduce((n, i) => n + i.refunded, 0)
      return {
        orderId: o.id,
        buyerName: o.buyer_name?.trim() || DELETED,
        ...(guardianEmail ? { email: o.buyer_email } : {}),
        items,
        total: o.total,
        refunded,
        refundUnconfirmed: unconfirmedRefundGrosze({ refunds }),
        createdAt: o.created_at,
        expiresAt: o.status === 'pending' ? o.expires_at : null,
        status: shopOrderStatus({ status: o.status, total: o.total, refunded }, refunds),
        lines: items.map((i) => ({ id: i.lineId, kind: 'extra', name: extrasText([{ ...i, refunded: 0 }]), amount: i.amount, refunded: i.refunded })),
        refundable: o.status === 'paid' && refundOpen && refunded < o.total,
        cancellable: o.status === 'pending',
      }
    })
  counts.shopIncome = shopOrders.filter((o) => o.status !== 'awaiting')
    .reduce((n, o) => n + o.total - o.refunded + o.refundUnconfirmed, 0)
  const registeredBy = await registeredByNames(admin, regs, orderOf, eventId)
  // „Popraw e-mail” stops at 00:00 Warsaw on race day, like every other change of the entry.
  const editOpen = !settings.event_date || now < warsawDayStart(settings.event_date)
  const issuesOf = groupBy(issueRows, 'registration_id')
  const deliveryIssuesOf = (r) => (issuesOf.get(r.id) ?? [])
    .slice().sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
    .map((i) => issueView(i, r, { editOpen }))

  const rows = regs.map((r) => {
    const order = orderOfReg(r)
    const team = teamOf.get(r.team_id)
    const paymentStatus = paymentStatusOf(r, order, team?.fee)
    if (paymentStatus) counts[paymentStatus] += 1
    const role = roleOf(r)
    const guardianRemoved = role === 'minor' && r.guardian_removed_at != null
    if (r.status === 'confirmed' && r.consent_state === 'awaiting') counts.awaitingConsent += 1
    const money = entryMoney(r, { lines: linesOf.get(r.id) ?? [], orderOf })
    const { lines } = money
    // Gift voucher: the voucher's line (paid by its buyer) is the entry's money too, refunded to the
    // buyer; it is in paidAmount and refunded like any paid line.
    const giftLine = giftLineFor(r)
    if (giftLine) {
      lines.push({ id: giftLine.id, kind: 'voucher', amount: giftLine.amount, refunded: giftLine.refunded, gift: true })
      money.paidAmount += giftLine.amount
      money.refunded += giftLine.refunded
    }
    // Only refunds of this row's own lines: an order-level automatic refund belongs to no one row.
    const refunds = lines.flatMap((l) => refundsOfLine.get(l.id) ?? [])
    const participant = participantOf.get(r.id) ?? null
    const expiresAt = paymentStatus === 'awaiting' ? (order?.expires_at ?? null) : null
    const deleted = r.first_name === DELETED
    const row = {
      id: r.id,
      // A deleted account's entry carries the pair „Usunięte konto” „Usunięte konto”: shown once.
      name: deleted ? DELETED : `${r.first_name} ${r.last_name}`,
      competition: nameOf.get(r.category_id) ?? null,
      categoryId: r.category_id,
      ageGroupLabel: r.age_group_label,
      status: r.status,
      createdAt: r.created_at,
      paymentStatus,
      expiresAt,
      role,
      consentState: r.consent_state,
      guardianName: role === 'minor' && !guardianRemoved ? (r.guardian_name ?? null) : null,
      guardianRemoved,
      registeredBy: role === 'self' ? null : registeredBy(r),
      team: team ? { id: team.id, name: team.name, size: team.size, consentAccepted: team.consentAccepted } : null,
      firstName: deleted ? null : r.first_name,
      lastName: deleted ? null : r.last_name,
      birthDate: r.birth_date,
      gender: r.gender,
      phone: r.phone,
      city: r.city,
      club: r.club,
      nationality: r.nationality,
      iceName: r.ice_name,
      icePhone: r.ice_phone,
      email: r.email,
      bib: participant?.bib_number ?? null,
      orderId: r.order_id,
      price: r.price,
      lines,
      paidAmount: money.paidAmount,
      entryRefunded: money.entryRefunded,
      surcharge: pendingSurcharge(r.id, orders, nameOf, now),
      // Paid outside the system (B3 „POZA SYSTEMEM”): no refund through dpay, not in the online
      // income. The note is the club's, for the organizer only.
      paidOffline: order?.status === 'paid' && order.paid_offline_at != null,
      offlineNote: order?.status === 'paid' && order.paid_offline_at != null ? (order.offline_note ?? null) : null,
      orderTotal: order?.total ?? null,
      refunded: money.refunded,
      refundUnconfirmed: unconfirmedRefundGrosze({ refunds }),
      autoRefundReason: order && fullRefundOrders.has(order.id) ? 'full' : null,
      partnerId: r.partner_id ?? null,
      partnerName: r.partner_id ? (partnerName.get(r.partner_id) ?? null) : null,
      voucherCode: r.voucher_id ? (voucherCode.get(r.voucher_id) ?? null) : null,
      transferTo: transferTo(r),
      refundPending: inFlight.has(r.id),
      missingFields: entryOwedDetails(r, settings, now),
      extras: extrasOf(linesOf.get(r.id) ?? []),
      // The runner will not start (participants.withdrawn_at, „Nie startuje”) or was removed.
      withdrawn: participant != null && (participant.withdrawn_at != null || participant.removed_at != null),
      deliveryIssues: deliveryIssuesOf(r),
    }
    if (row.deliveryIssues.length) counts.deliveryIssues += 1
    row.statusKey = entryStatusKey({ ...row, refunds, participant }, now)
    if (guardianEmail) row.guardianEmail = role === 'minor' ? (r.guardian_email ?? null) : null
    return row
  })

  const teams = teamRows.filter((t) => !t.released_at).map((t) => {
    const team = teamOf.get(t.id)
    const captain = regOf.get(t.captain_registration_id)
    const paymentStatus = captain ? paymentStatusOf(captain, orderOfReg(captain), team.fee) : null
    return {
      ...team,
      captainId: t.captain_registration_id,
      competition: nameOf.get(t.category_id) ?? null,
      captain: captain ? fullName(captain) : null,
      status: captain?.status ?? null,
      paymentStatus,
      paidOffline: paymentStatus === 'paid' && orderOfReg(captain)?.paid_offline_at != null,
      expiresAt: paymentStatus === 'awaiting' ? (orderOfReg(captain)?.expires_at ?? null) : null,
    }
  })

  const partnerCount = new Map()
  for (const row of rows) {
    if (row.partnerId && LIVE.has(row.status) && row.statusKey !== 'expired') {
      partnerCount.set(row.partnerId, (partnerCount.get(row.partnerId) ?? 0) + 1)
    }
  }
  const partners = partnerRows
    .map((p) => ({ id: p.id, name: p.name, count: partnerCount.get(p.id) ?? 0 }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'))

  // The event's extras with the units live entries ordered (paid or awaiting payment, not lapsed).
  const extraUnits = new Map()
  for (const row of rows) {
    if (!LIVE.has(row.status) || row.statusKey === 'expired') continue
    for (const e of row.extras) extraUnits.set(e.extraId, (extraUnits.get(e.extraId) ?? 0) + (e.qty ?? 0))
  }
  const extras = extraRows.map((x) => ({ id: x.id, name: x.name, count: extraUnits.get(x.id) ?? 0 }))

  return {
    rows,
    counts,
    partners,
    extras,
    shopOrders,
    teams,
    competitions: visible.map((c) => ({ id: c.category_id, name: c.name, capacity: c.capacity, taken: c.taken, held: c.held ?? 0, kind: c.kind })),
    event: { name: settings.name, slug: settings.slug ?? null, eventDate: settings.event_date, closesAt: settings.closes_at, state: settings.state },
  }
}
