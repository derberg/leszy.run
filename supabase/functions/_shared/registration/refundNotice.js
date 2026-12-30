// The club's refund e-mail for an accepted organizer refund (Plan 6). One copy, two callers:
//   - organizer-refund, right after dpay accepted (onFailure 'release': a definite failure gives
//     the claim back, so the job below sends it);
//   - registration-jobs' refund_emails step (D6-23), the catch-up for every accepted organizer
//     refund whose runner_notified_at is still null: a released claim, a claim that failed, a
//     function that died after the settle, or an `unknown` refund the operator resolved to
//     accepted (resolve_organizer_refund). It never releases (onFailure 'keep'): a job e-mail
//     that fails after its claim is alerted, never resent.
//
// At most once: refunds.runner_notified_at is claimed by one UPDATE … WHERE it is null before
// anything is sent. The mail goes to the payer (the order's buyer, whose money it is) and, in the
// same request with a personalization each, to the entry's own adult runner when that address
// differs (ruling S2). A child has no address; the payer is the guardian or paid for them. A team's
// refund goes to its captain only (user decision 2026-11-02): a line of a member who is not the
// captain (an extra) mails the payer and the captain, never the member.
// A line a package transfer moved gets two separate sends, one per copy (Plan 7): the claim covers
// both, so it is given back only when neither copy can have gone out. When one copy went out and
// the other did not, the claim is kept and the alert names the failed copy (`copy`) and its own
// status: releasing it would send the delivered copy a second time (follow-up NB-1).
// A gift voucher's line (orders.kind 'voucher') mails its buyer the refund and, when it cancelled
// the redeemed entry, that entry's runner a cancellation notice without an amount, or, when the
// runner's address is the buyer's, names the cancelled entry in the buyer's refund (voucherCopies).
// An extras shop order's line (orders.kind 'shop') has no entry: one e-mail, to its buyer, naming the
// product (shopCopies). A buyer who deleted the account has no address left: nothing is sent or alerted.
// No address reaches a log or an alert.
import { sendEmailToEach } from '../email.js'
import { mailTags } from '../emailTags.js'
import { organizerRefundEmail } from './emails.js'
import { giftEntryCancelledEmail, giftVoucherRefundedEmail } from './giftVoucherMail.js'
import { clubSender } from './organizerSender.js'
import { trySend } from './organizerMail.js'
import { loadOrderView, orderPageUrl, raiseAlert } from './orderFlow.js'
import { shopOrganizerRefundEmail } from './shopMail.js'
import { transferredRegistrationIds } from './transfers.js'

async function single(query) {
  const { data, error } = await query
  if (error) throw error
  return data
}

/**
 * The runner's address for a refund of this registration's line: its own, or for a team member who
 * is not the captain, the captain's (a team's refund e-mail goes to the captain only, user decision
 * 2026-11-02). Null when there is none (a child, a deleted account).
 */
async function refundRunnerAddress(admin, registrationId, reg) {
  const own = { email: reg?.email ?? null, registrationId, role: 'runner' }
  if (!reg?.team_id) return own
  const team = await single(admin.from('teams').select('captain_registration_id').eq('id', reg.team_id).maybeSingle())
  if (!team?.captain_registration_id || team.captain_registration_id === registrationId) return { ...own, role: team?.captain_registration_id ? 'captain' : 'runner' }
  const captain = await single(admin.from('registrations').select('email').eq('id', team.captain_registration_id).maybeSingle())
  return { email: captain?.email ?? null, registrationId: team.captain_registration_id, role: 'captain' }
}

/**
 * The refund e-mail's copies, as notifyRefundRunner sends them → null with no address at all, else
 * { copies: [{ copy, addresses, mail }], sender, tagsFor }. The payer (the order's buyer) and the
 * entry's runner (its own address, or a team's captain): one message to both, or after a package
 * transfer two separate copies, 'payer' and 'holder'. Throws when it cannot be built.
 */
async function refundCopies(admin, settings, { refundId, orderId, registrationId, grosze, cancelled }) {
  const [order, reg, club] = await Promise.all([
    single(admin.from('orders').select('buyer_email, event_id, kind').eq('id', orderId).single()),
    registrationId
      ? single(admin.from('registrations').select('first_name, last_name, email, team_id').eq('id', registrationId).maybeSingle())
      : null,
    single(admin.from('clubs').select('name').eq('id', settings.club_id).single()),
  ])
  if (order?.kind === 'voucher') return voucherCopies(admin, settings, { refundId, orderId, order, grosze })
  if (order?.kind === 'shop') return shopCopies(admin, settings, { refundId, orderId, order, club, grosze })
  // A team's refund goes to its captain only (user decision 2026-11-02), never to another member:
  // a member's own line (an extra) is the captain's to hear about, like the team's fee.
  const runner = await refundRunnerAddress(admin, registrationId, reg)
  const runnerEmail = runner.email
  const to = [...new Set([order?.buyer_email, runnerEmail].filter(Boolean).map((a) => a.toLowerCase()))]
  if (!to.length) return null
  const deleted = reg?.first_name === 'Usunięte konto'
  const named = deleted || !reg ? null : { firstName: reg.first_name, lastName: reg.last_name }
  const base = { event: { name: settings.name }, grosze, cancelled, organizer: { name: club.name } }
  const sender = await clubSender(admin, settings)
  // A line a package transfer moved (Plan 7): its holder did not pay. The holder's copy says the
  // money goes back to whoever paid, also when the payer's address is gone (an account deleted,
  // NB-2): the money still goes to the payer's card, never the holder's. The payer's copy, sent
  // only when there is a payer address, names the holder only after a runner's transfer
  // (ruling N-1). Otherwise one message to both, as before.
  const kind = registrationId ? (await transferredRegistrationIds(admin, [registrationId])).get(registrationId) : undefined
  const buyer = order?.buyer_email?.toLowerCase() ?? null
  const holder = runnerEmail?.toLowerCase() ?? null
  // The payer's copy names the line's entry; the runner's (or holder's, or captain's) its own.
  const roleOf = (address) => (address === buyer ? 'buyer' : (kind ? 'holder' : runner.role))
  const tagsFor = (address) => mailTags({
    kind: 'refund',
    toRole: roleOf(address),
    eventId: order.event_id,
    registrationIds: [address === buyer ? registrationId : runner.registrationId],
    orderId,
    refId: refundId,
  })
  let copies
  if (kind && buyer !== holder) {
    copies = []
    if (buyer) copies.push({ copy: 'payer', addresses: [buyer], mail: organizerRefundEmail({ ...base, person: kind === 'organizer' ? null : named }) })
    if (holder) copies.push({ copy: 'holder', addresses: [holder], mail: organizerRefundEmail({ ...base, person: named, paidByOther: true }) })
  } else {
    copies = [{ copy: null, addresses: to, mail: organizerRefundEmail({ ...base, person: named }) }]
  }
  return { copies, sender, tagsFor, roleOf }
}

/**
 * The entry this voucher refund cancelled, or null: the registration on the order's gift voucher that
 * finish_organizer_refund cancelled in the same transaction that stored the acceptance (cancelled_at
 * equals the refund's responded_at, both now()). Works for the function's send and the job's catch-up.
 */
async function cancelledGiftEntry(admin, { refundId, orderId }) {
  const [refund, voucher] = await Promise.all([
    single(admin.from('refunds').select('responded_at, dpay_status').eq('id', refundId).single()),
    single(admin.from('vouchers').select('id').eq('gift_order_id', orderId).maybeSingle()),
  ])
  if (!voucher || refund?.dpay_status !== 'accepted' || !refund.responded_at) return null
  const regs = await single(admin.from('registrations')
    .select('id, first_name, last_name, email, guardian_email, team_id, category_id')
    .eq('voucher_id', voucher.id).eq('status', 'cancelled').eq('cancelled_at', refund.responded_at)
    .order('created_at', { ascending: false }).limit(1))
  return regs?.[0] ?? null
}

/**
 * A gift voucher's refund (its order's one line): the money goes back to the voucher's buyer, so the
 * refund e-mail goes to the buyer only (giftVoucherRefundedEmail, reason 'organizer'), never to a
 * runner who redeemed the code (gift voucher spec, „Refund after redemption”). When the refund
 * cancelled the redeemed entry, that entry's runner (an adult's own address, a team member's
 * captain, a child's guardian) gets the club's cancellation notice (giftEntryCancelledEmail, no
 * amount) as a copy of its own, 'holder'. When it is the buyer's own address, there is one e-mail:
 * the buyer's refund also says that entry (its competition, the event) was cancelled. Both from the
 * club. Null with no address at all.
 */
async function voucherCopies(admin, settings, { refundId, orderId, order, grosze }) {
  const buyer = order.buyer_email?.toLowerCase() ?? null
  const reg = await cancelledGiftEntry(admin, { refundId, orderId })
  let runner = null
  let cancelledEntry = null
  if (reg) {
    const own = await refundRunnerAddress(admin, reg.id, reg)
    runner = own.email
      ? { ...own, email: own.email.toLowerCase() }
      : (reg.guardian_email ? { email: reg.guardian_email.toLowerCase(), registrationId: reg.id, role: 'guardian' } : null)
    if (runner?.email === buyer) {
      // The buyer is the one told about the entry: their refund names it (regulamin §5 ust. 11).
      const { name: competition } = await single(admin.from('competitions').select('name').eq('category_id', reg.category_id).single())
      cancelledEntry = {
        competition,
        person: reg.first_name === 'Usunięte konto' ? null : { firstName: reg.first_name, lastName: reg.last_name },
      }
      runner = null
    }
  }
  if (!buyer && !runner) return null
  const sender = await clubSender(admin, settings)
  const copies = []
  if (buyer) {
    copies.push({ copy: runner ? 'payer' : null, addresses: [buyer],
      mail: giftVoucherRefundedEmail({ event: { name: settings.name }, order: { id: orderId }, amount: grosze, reason: 'organizer', cancelledEntry }) })
  }
  if (runner) {
    const deleted = reg.first_name === 'Usunięte konto'
    const { name: club } = await single(admin.from('clubs').select('name').eq('id', settings.club_id).single())
    copies.push({ copy: 'holder', addresses: [runner.email], mail: giftEntryCancelledEmail({
      event: { name: settings.name },
      person: deleted ? null : { firstName: reg.first_name, lastName: reg.last_name },
      organizer: { name: club },
      contactEmail: settings.contact_email ?? null,
    }) })
  }
  const roleOf = (address) => (address === buyer ? 'buyer' : runner.role)
  const tagsFor = (address) => (address === buyer
    ? mailTags({ kind: 'voucher_refunded', toRole: 'buyer', eventId: order.event_id, orderId, refId: refundId })
    : mailTags({ kind: 'voucher_entry_cancelled', toRole: runner.role, eventId: order.event_id,
      registrationIds: [runner.registrationId], orderId, refId: refundId }))
  return { copies, sender, tagsFor, roleOf }
}

/** A shop line's refund: one copy, to the order's buyer, naming the product. Null with no address. */
async function shopCopies(admin, settings, { refundId, orderId, order, club, grosze }) {
  const buyer = order.buyer_email?.toLowerCase()
  if (!buyer) return null
  const [refund, view, sender] = await Promise.all([
    single(admin.from('refunds').select('order_line_id').eq('id', refundId).single()),
    loadOrderView(admin, orderId),
    clubSender(admin, settings),
  ])
  const mail = shopOrganizerRefundEmail({
    event: { name: settings.name },
    item: view.shop.items.find((i) => i.lineId === refund.order_line_id),
    grosze,
    organizer: { name: club.name },
    orderUrl: orderPageUrl(orderId),
  })
  const roleOf = () => 'buyer'
  const tagsFor = () => mailTags({ kind: 'refund', toRole: 'buyer', eventId: order.event_id, orderId, refId: refundId })
  return { copies: [{ copy: null, addresses: [buyer], mail }], sender, tagsFor, roleOf }
}

/**
 * The organizer's re-send of one refund e-mail that did not arrive (resend_email): the copy that
 * went to `toRole`'s address (the payer for 'buyer', the runner, captain or holder otherwise), to
 * that address only, the same e-mail as the first send. refunds.runner_notified_at is neither read
 * nor touched: the refund was notified; this repeats it. `refund` is refundNoticeArgs' refund.
 * → { refused: 'no_address' } when that address is gone, else { send } (→ the sender's answer).
 */
export async function refundResend(admin, settings, refund, toRole) {
  const built = await refundCopies(admin, settings, refund)
  for (const c of built?.copies ?? []) {
    const address = c.addresses.find((a) => built.roleOf(a) === toRole)
    if (address) return { send: () => sendEmailToEach([address], { ...c.mail, ...built.sender, tags: built.tagsFor }) }
  }
  return { refused: 'no_address' }
}

/**
 * Sends the refund e-mail once. Never throws.
 * @param {object} admin service-role client
 * @param {{ club_id: string, name: string, contact_email?: string|null }} settings the event's registration_settings
 * @param {{ refundId: string, orderId: string, registrationId: string|null, grosze: number, cancelled: boolean }} refund
 * @param {{ onFailure?: 'release'|'keep' }} [opts]
 * @returns {Promise<'sent'|'claimed_elsewhere'|'no_address'|'failed'|'unknown'>}
 *   failed: a copy did not go out. When nothing went out, with 'release' the claim was given back,
 *   with 'keep' it was kept and `refund_email_failed` raised; when the other copy of a moved line
 *   went out, the claim is kept and `refund_email_failed` names the failed copy, whatever
 *   `onFailure` says. unknown: a send timed out, the claim kept and `refund_email_unknown` raised
 *   (the mail may have gone and is never resent blindly).
 */
export async function notifyRefundRunner(admin, settings, { refundId, orderId, registrationId, grosze, cancelled }, { onFailure = 'release' } = {}) {
  const alert = (kind, step, err, dedupeKey = null, extra = {}) =>
    raiseAlert(admin, kind, orderId, { refundId, step, error: String(err?.message ?? err ?? ''), ...extra }, { dedupeKey })
  const notAccepted = (status) => (status ? `e-mail not accepted (${status})` : 'not sent')
  try {
    const { data: claimed, error } = await admin.from('refunds').update({ runner_notified_at: new Date().toISOString() })
      .eq('id', refundId).is('runner_notified_at', null).select('id')
    if (error) throw error
    if (!claimed?.length) return 'claimed_elsewhere'
  } catch (err) {
    console.error('refund e-mail: claim failed:', err?.message)
    // Review M5: the job meets a failing claim every 15 min; one alert per refund is enough.
    await alert('refund_email_failed', 'claim', err, `refund_email_claim:${refundId}`)
    return 'failed'
  }
  // One entry per send: { copy, ok, unknown, status }. `copy` is 'payer' or 'holder' for a moved
  // line's two copies, null for the one message of every other refund.
  let sends
  try {
    const built = await refundCopies(admin, settings, { refundId, orderId, registrationId, grosze, cancelled })
    if (!built) return 'no_address'
    sends = []
    for (const c of built.copies) {
      sends.push({ copy: c.copy, ...(await trySend(() => sendEmailToEach(c.addresses, { ...c.mail, ...built.sender, tags: built.tagsFor }))) })
    }
  } catch (err) {
    console.error('refund e-mail: not built:', err?.message)
    sends = [{ copy: null, ok: false, unknown: false }]
  }
  if (sends.every((s) => s.ok)) return 'sent'
  const copyOf = (s) => (s.copy ? { copy: s.copy } : {})
  // A copy that went out, or may have (a timeout), must never be sent again: the claim stays and
  // every copy that did not go out is alerted on its own, with its own status.
  if (sends.some((s) => s.ok || s.unknown)) {
    let unknown = false
    for (const s of sends.filter((x) => !x.ok)) {
      if (s.unknown) {
        unknown = true
        await alert('refund_email_unknown', 'send', 'no answer from the sender', null, copyOf(s))
      } else {
        await alert('refund_email_failed', 'send', notAccepted(s.status), null, copyOf(s))
      }
    }
    return unknown ? 'unknown' : 'failed'
  }
  // Nothing went out: the claim may be given back, and every copy will be sent again.
  if (onFailure === 'keep') {
    for (const s of sends) await alert('refund_email_failed', 'send', notAccepted(s.status), null, copyOf(s))
    return 'failed'
  }
  try {
    const { error } = await admin.from('refunds').update({ runner_notified_at: null }).eq('id', refundId)
    if (error) throw error
  } catch (err) {
    console.error('refund e-mail: claim not released:', err?.message)
    await alert('refund_email_failed', 'release', err)
  }
  return 'failed'
}

/**
 * The job's view of one accepted organizer refund: everything notifyRefundRunner needs.
 * `cancelled` is what finish_organizer_refund decided: the accepted refunds cover the whole line
 * and the entry is cancelled. → { settings, refund } | null when the line or the event is gone.
 */
export async function refundNoticeArgs(admin, { id, order_id: orderId, order_line_id: lineId, amount }) {
  const line = await single(admin.from('order_lines').select('id, amount, registration_id').eq('id', lineId).maybeSingle())
  const order = await single(admin.from('orders').select('event_id').eq('id', orderId).maybeSingle())
  if (!line || !order) return null
  const settings = await single(admin.from('registration_settings')
    .select('club_id, name, contact_email').eq('event_id', order.event_id).maybeSingle())
  if (!settings) return null
  const [accepted, reg] = await Promise.all([
    single(admin.from('refunds').select('amount').eq('order_line_id', lineId).eq('dpay_status', 'accepted')),
    line.registration_id
      ? single(admin.from('registrations').select('status').eq('id', line.registration_id).maybeSingle())
      : null,
  ])
  const covered = (accepted ?? []).reduce((n, r) => n + r.amount, 0) >= line.amount
  return {
    settings,
    refund: {
      refundId: id, orderId, registrationId: line.registration_id, grosze: amount,
      cancelled: covered && reg?.status === 'cancelled',
    },
  }
}
