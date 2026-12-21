// Gift voucher, task 8: refunds of a gift voucher. The organizer refunds a voucher order's line
// (organizer-refund, the ordinary reserve → dpay → finish path); the money always goes back on the
// voucher order's payment, to its buyer. Unused: a full refund disables the code at reservation and,
// once accepted, releases the held place exactly once; dpay's refusal re-enables the code; a pending
// redemption refuses it (voucher_in_use). Redeemed: refunding the voucher line from the entry's B3 row
// cancels the entry (once all of its money is back), the voucher stays spent. A partial refund
// changes nothing but money. LOCAL stack + mock dpay + e-mail capture.
import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EDGE_PROXY, localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { dpayMode, dpayReset, payMock, startDpayMock } from './helpers/dpayControl.js'
import { messagesTo, startCapture, tagsFor } from './helpers/emailCapture.js'
import {
  attemptFor, competitionOf, confirmOk, consentIds, db, expireNow, minutesFromNow, one, profileFor, rows, rpc, runnerEmail,
  setSettings,
} from './helpers/orders.js'
import { adult, orderGroupOk } from './helpers/groups.js'
import { makeExtra, vouchersMade } from './helpers/cart.js'
import { surchargeOk } from './helpers/competitionChange.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'
import { assertVoucherInvariant } from './helpers/voucherInvariant.js'
import { assertHeldInvariant, buyVoucher, enableGiftVouchers } from './helpers/giftVouchers.js'
import { nodeDpay } from './helpers/organizerRefund.js'
import { registerTransaction } from '../../supabase/functions/_shared/dpay.js'
import { warsawToday } from '../../supabase/functions/_shared/registration/dates.js'

const OWNER = 'owner@zatyrani-test.local'
const PRICE = 10000
const run = (name, startTime, capacity = 10) => ({ name, discipline: 'run', distanceLabel: name.slice(5), startTime, capacity })

let owner, ownerId, stopMock, stopCapture
before(async () => {
  localEnv()
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor(OWNER)
  ownerId = await profileFor(OWNER)
})
after(async () => {
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})
beforeEach(async () => { await dpayReset() })

const touched = new Set()
const gifts = new Set()
afterEach(async () => {
  await dpayMode({ refundRejected: false, dropIpn: false })
  for (const categoryId of touched) {
    await assertSlotInvariant(categoryId)
    await assertHeldInvariant(categoryId)
  }
  for (const id of new Set([...gifts, ...vouchersMade])) await assertVoucherInvariant(id)
  touched.clear()
  gifts.clear()
  vouchersMade.clear()
})

async function giftEvent(competitions = [run('Bieg 9 km', '10:00')], prices = { 'Bieg 9 km': PRICE }) {
  const event = await createPublishedPaidEvent(owner, { competitions, prices })
  event.categoryIds.forEach((c) => touched.add(c))
  await enableGiftVouchers(event.eventId)
  return event
}

/**
 * A gift voucher bought and paid through a transaction the dpay mock holds as paid (so it can be
 * refunded there) → { orderId, txn, buyer, voucher, line }.
 */
async function paidGift(event, { categoryId = event.categoryIds[0] } = {}) {
  const buyer = runnerEmail('buyer')
  const { orderId, total } = await buyVoucher(event, { categoryId, email: buyer })
  const { transactionId } = await registerTransaction(nodeDpay(), { orderId, grosze: total })
  await attemptFor(orderId, total, transactionId)
  await dpayMode({ dropIpn: true })
  await payMock(transactionId, 'paid')
  await dpayMode({ dropIpn: false })
  assert.equal((await confirmOk(orderId, transactionId, total)).outcome, 'voucher_issued')
  const voucher = await one('vouchers', { gift_order_id: orderId })
  gifts.add(voucher.id)
  const [line] = await rows('order_lines', { order_id: orderId })
  assert.equal(line.kind, 'voucher')
  return { orderId, txn: transactionId, buyer, voucher, line }
}

const key = () => crypto.randomUUID()
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
const voucherOf = (id) => one('vouchers', { id })
const counts = async (categoryId) => {
  const c = await competitionOf(categoryId)
  return { taken: c.taken, held: c.held }
}
const refund = (lineId, grosze, registrationId) =>
  callFn('organizer-refund', owner, { lineId, grosze, requestKey: key(), ...(registrationId ? { registrationId } : {}) })
const reserve = (lineId, grosze, registrationId = null) => rpc('reserve_organizer_refund', {
  p_line_id: lineId, p_grosze: grosze, p_actor: ownerId, p_request_key: key(), p_registration_id: registrationId,
})
const finish = (refundId, outcome) => rpc('finish_organizer_refund', { p_refund_id: refundId, p_outcome: outcome })

async function waitForMail(email, n) {
  for (let i = 0; i < 40; i++) {
    const msgs = await messagesTo(email)
    if (msgs.length >= n) return msgs
    await sleep(250)
  }
  return messagesTo(email)
}

const ip = () => `198.51.100.${crypto.randomInt(1, 255)}`
async function edge(fn, body, session) {
  const res = await fetch(`${localEnv().functionsUrl}/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...EDGE_PROXY, 'x-forwarded-for': ip(), ...(session ? { cookie: session.cookie } : {}) },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}
async function checkVoucher(event, code) {
  const { slug } = await one('registration_settings', { event_id: event.eventId })
  return edge('check-voucher', { slug, categoryId: event.categoryIds[0], code })
}
const runner = (email) => ({ firstName: 'Ola', lastName: 'Leśna', birthDate: '1990-05-01', gender: 'K', email, phone: '600100200' })
/** The runner's create-order with the code (the real redemption path) → { status, body }. */
async function redeemOnline(event, code, email = runnerEmail('redeem')) {
  return edge('create-order', {
    people: [{ categoryId: event.categoryIds[0], person: runner(email), voucherCode: code }],
    acceptedConsentIds: await consentIds(event.eventId), serviceRegulamin: true, displayedTotal: 0,
  }, await sessionFor(email))
}
/** A confirmed 0 zł redemption of the code → the registration row. */
async function redeemed(event, code, categoryId = event.categoryIds[0], email = runnerEmail('gift')) {
  const out = await orderGroupOk(event, [adult(categoryId, 'self', email, { voucherCode: code })], { displayed: 0 })
  assert.equal(out.status, 'paid')
  const [reg] = await rows('registrations', { order_id: out.orderId })
  assert.equal(reg.status, 'confirmed')
  return reg
}
async function entriesOf(event) {
  const r = await callFn('list-event-registrations', owner, { eventId: event.eventId })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body
}

test('GV-F1 refunding an unused voucher in full (accepted) releases the hold and disables the code; the buyer gets the refund e-mail', async () => {
  const event = await giftEvent()
  const cat = event.categoryIds[0]
  const name = (await one('registration_settings', { event_id: event.eventId })).name

  // The two steps, one at a time (the RPCs organizer-refund calls): the reservation disables the code
  // and keeps the hold; the acceptance releases the hold once.
  const a = await paidGift(event)
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
  const r = await reserve(a.line.id, PRICE)
  assert.ifError(r.error)
  let va = await voucherOf(a.voucher.id)
  assert.ok(va.disabled_at, 'disabled at reservation')
  assert.equal(va.holds_slot, true)
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
  assert.ifError((await finish(r.data.refundId, 'accepted')).error)
  va = await voucherOf(a.voucher.id)
  assert.deepEqual([va.holds_slot, Boolean(va.disabled_at), va.used], [false, true, 0])
  assert.deepEqual(await counts(cat), { taken: 0, held: 0 })
  // Settled twice: nothing moves again.
  const again = await finish(r.data.refundId, 'accepted')
  assert.equal(again.data.settled, 'already_settled')
  assert.deepEqual(await counts(cat), { taken: 0, held: 0 })

  // Through organizer-refund: dpay accepts, the buyer is told, the code is dead.
  const b = await paidGift(event)
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
  const res = await refund(b.line.id, PRICE)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.deepEqual([res.body.data.status, res.body.data.cancelled], ['accepted', []])
  const vb = await voucherOf(b.voucher.id)
  assert.deepEqual([vb.holds_slot, Boolean(vb.disabled_at), vb.used, vb.redeemed_at], [false, true, 0, null])
  assert.deepEqual(await counts(cat), { taken: 0, held: 0 })
  assert.equal((await one('order_lines', { id: b.line.id })).refunded, PRICE)
  const [f] = await rows('refunds', { order_id: b.orderId })
  assert.deepEqual([f.kind, f.dpay_status, f.amount, f.order_line_id], ['organizer', 'accepted', PRICE, b.line.id])

  const mails = await waitForMail(b.buyer, 1)
  const refundMails = mails.filter((m) => m.subject === `Zwrot płatności za voucher — ${name}`)
  assert.equal(refundMails.length, 1, JSON.stringify(mails.map((m) => m.subject)))
  assert.match(refundMails[0].text, /Organizator zwrócił płatność za voucher\./)
  assert.match(refundMails[0].text, /100,00 zł/)
  assert.deepEqual(tagsFor(refundMails[0], b.buyer), {
    app: 'leszyrun', kind: 'voucher_refunded', to_role: 'buyer', event_id: event.eventId, order_id: b.orderId,
    ref_id: res.body.data.refundId,
  })

  const check = await checkVoucher(event, b.voucher.code)
  assert.deepEqual([check.status, check.body.code], [422, 'voucher_invalid'])
  const redeem = await redeemOnline(event, b.voucher.code)
  assert.equal(redeem.status, 409, JSON.stringify(redeem.body))
  assert.equal(redeem.body.code, 'voucher_invalid')
})

test('GV-F2 a rejected full refund re-enables the code and keeps the hold', async () => {
  const event = await giftEvent()
  const cat = event.categoryIds[0]
  const g = await paidGift(event)
  await dpayMode({ refundRejected: true })
  const res = await refund(g.line.id, PRICE)
  assert.equal(res.status, 409, JSON.stringify(res.body))
  assert.equal(res.body.code, 'rejected')
  assert.equal((await one('order_lines', { id: g.line.id })).refunded, 0)
  const v = await voucherOf(g.voucher.id)
  assert.deepEqual([v.disabled_at, v.holds_slot, v.used], [null, true, 0])
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
  const check = await checkVoucher(event, g.voucher.code)
  assert.equal(check.status, 200, JSON.stringify(check.body))
  assert.equal(check.body.data.percent, 100)
})

test('GV-F2b a rejected partial refund leaves the code disabled while the reservation of the rest is still pending', async () => {
  const event = await giftEvent()
  const g = await paidGift(event)
  // A partial reservation, then (after dpay's one-at-a-time window) the rest of the line: the code goes out of use.
  const part = await reserve(g.line.id, 1000)
  assert.ifError(part.error)
  const { error } = await db().from('refunds')
    .update({ created_at: minutesFromNow(-20), requested_at: minutesFromNow(-20) }).eq('id', part.data.refundId)
  assert.ifError(error)
  const rest = await reserve(g.line.id, PRICE - 1000)
  assert.ifError(rest.error)
  assert.ok((await voucherOf(g.voucher.id)).disabled_at)
  // dpay refuses the partial one: the rest is still reserved, so the code stays out of use.
  assert.ifError((await finish(part.data.refundId, 'rejected')).error)
  assert.ok((await voucherOf(g.voucher.id)).disabled_at, 'still disabled while the rest is reserved')
  assert.equal((await one('order_lines', { id: g.line.id })).refunded, PRICE - 1000)
  // dpay refuses the rest too: the code works again and keeps its place.
  assert.ifError((await finish(rest.data.refundId, 'rejected')).error)
  const v = await voucherOf(g.voucher.id)
  assert.deepEqual([v.disabled_at, v.holds_slot], [null, true])
})

test('GV-F3 a full refund while a redemption order is pending → 409 voucher_in_use; a redemption after a reserved refund → voucher_invalid', async () => {
  const event = await giftEvent()
  const cat = event.categoryIds[0]
  const { variants } = await makeExtra(event, { price: 4500 })

  // A pending redemption (code + an extra, unpaid) holds the use.
  const a = await paidGift(event)
  const pending = await orderGroupOk(event, [
    { ...adult(cat, 'self', runnerEmail('redeem'), { voucherCode: a.voucher.code }), extras: [{ variantId: variants.M.id, qty: 1 }] },
  ], { displayed: 4500 })
  assert.equal(pending.status, 'pending')
  assert.equal((await voucherOf(a.voucher.id)).used, 1)
  const refused = await refund(a.line.id, PRICE)
  assert.equal(refused.status, 409, JSON.stringify(refused.body))
  assert.deepEqual([refused.body.code, refused.body.error],
    ['voucher_in_use', 'Voucher jest właśnie wykorzystywany w nieopłaconym zgłoszeniu. Spróbuj po jego wygaśnięciu.'])
  assert.deepEqual(await rows('refunds', { order_id: a.orderId }), [])
  const va = await voucherOf(a.voucher.id)
  assert.deepEqual([va.disabled_at, va.holds_slot], [null, true])
  // A partial refund changes nothing but money: allowed while the redemption waits.
  const part = await reserve(a.line.id, 1000)
  assert.ifError(part.error)
  assert.ifError((await finish(part.data.refundId, 'accepted')).error)
  assert.equal((await voucherOf(a.voucher.id)).disabled_at, null)
  // Once the redemption order lapses the use is back and the full refund goes through.
  const att = await attemptFor(pending.orderId, 4500) // the runner opened the payment before it lapsed
  await expireNow(pending.orderId)
  const rest = await reserve(a.line.id, PRICE - 1000)
  assert.ifError(rest.error)
  assert.ok((await voucherOf(a.voucher.id)).disabled_at)
  // A late payment of the lapsed redemption arrives while the refund is reserved: refunded (voucher),
  // never confirmed on the voucher; the hold stays until the refund settles.
  const late = await confirmOk(pending.orderId, att.txn, 4500)
  assert.equal(late.outcome, 'late_refund', JSON.stringify(late))
  assert.equal(late.refund.reason, 'voucher')
  assert.equal((await rows('registrations', { order_id: pending.orderId })).filter((x) => x.status === 'confirmed').length, 0)
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
  assert.ifError((await finish(rest.data.refundId, 'accepted')).error)
  assert.deepEqual(await counts(cat), { taken: 0, held: 0 })

  // A refund reserved first: the code is out of use, create-order refuses it and writes nothing.
  const b = await paidGift(event)
  const reserved = await reserve(b.line.id, PRICE)
  assert.ifError(reserved.error)
  const email = runnerEmail('late')
  const redeem = await redeemOnline(event, b.voucher.code, email)
  assert.equal(redeem.status, 409, JSON.stringify(redeem.body))
  assert.equal(redeem.body.code, 'voucher_invalid')
  const { data: regs } = await db().from('registrations')
    .select('id').eq('event_id', event.eventId).eq('email', email)
  assert.deepEqual(regs, [])
  assert.equal((await voucherOf(b.voucher.id)).used, 0)
  // dpay refuses after all: the code works again and still holds its place.
  assert.ifError((await finish(reserved.data.refundId, 'rejected')).error)
  const vb = await voucherOf(b.voucher.id)
  assert.deepEqual([vb.disabled_at, vb.holds_slot], [null, true])
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
})

test('GV-F4 B3 refund of a redeemed entry uses the voucher line: the money goes to the voucher buyer, the entry is cancelled, the voucher stays spent', async () => {
  const event = await giftEvent()
  const cat = event.categoryIds[0]
  const name = (await one('registration_settings', { event_id: event.eventId })).name
  const g = await paidGift(event)
  const unused = await paidGift(event)
  const reg = await redeemed(event, g.voucher.code)
  assert.deepEqual(await counts(cat), { taken: 1, held: 1 })

  const before = await entriesOf(event)
  const row = before.data.find((x) => x.id === reg.id)
  const giftLine = row.lines.find((l) => l.kind === 'voucher')
  assert.deepEqual(giftLine, { id: g.line.id, kind: 'voucher', amount: PRICE, refunded: 0, gift: true })
  assert.equal(row.paidAmount, PRICE)
  // The redeemed voucher's money is on its row; the unused one's is counted apart.
  assert.equal(before.counts.giftVoucherIncome, PRICE)
  assert.equal(before.counts.giftVouchersActive, 1)

  // A dialog opened on another entry's row is refused.
  const other = await redeemed(event, unused.voucher.code)
  const wrong = await refund(g.line.id, PRICE, other.id)
  assert.equal(wrong.status, 409, JSON.stringify(wrong.body))
  assert.equal(wrong.body.code, 'entry_changed')

  const res = await refund(giftLine.id, PRICE, reg.id)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.deepEqual([res.body.data.status, res.body.data.cancelled], ['accepted', [reg.id]])
  const [f] = await rows('refunds', { order_id: g.orderId })
  assert.deepEqual([f.dpay_status, f.amount, f.order_line_id], ['accepted', PRICE, g.line.id])
  assert.deepEqual(await rows('refunds', { order_id: reg.order_id }), [])
  assert.equal((await one('registrations', { id: reg.id })).status, 'cancelled')
  assert.deepEqual(await counts(cat), { taken: 1, held: 0 }) // `other` stays
  const v = await voucherOf(g.voucher.id)
  assert.equal(v.used, 1)
  assert.ok(v.redeemed_at, 'still redeemed')
  assert.equal(v.holds_slot, false)

  const mails = await waitForMail(g.buyer, 1)
  assert.equal(mails.filter((m) => m.subject === `Zwrot płatności za voucher — ${name}`).length, 1)
  // The runner is told the entry was cancelled, from the club, with no amount; never the refund mail.
  const runnerMails = await waitForMail(reg.email, 1)
  assert.equal(runnerMails.filter((m) => /Zwrot/.test(m.subject)).length, 0)
  const notice = runnerMails.filter((m) => m.subject === `Zgłoszenie anulowane — ${name}`)
  assert.equal(notice.length, 1, JSON.stringify(runnerMails.map((m) => m.subject)))
  assert.match(notice[0].text, /anulował zgłoszenie: /)
  assert.match(notice[0].text, /wróciła do osoby, która go kupiła/)
  assert.match(notice[0].text, /\(zapisy@klub\.example\)/)
  assert.ok(!/zł/.test(notice[0].text), 'no amount')
  assert.equal(notice[0].replyTo, 'zapisy@klub.example')
  assert.match(notice[0].fromName, / przez LESZY\.RUN$/)
  assert.deepEqual(tagsFor(notice[0], reg.email), {
    app: 'leszyrun', kind: 'voucher_entry_cancelled', to_role: 'runner', event_id: event.eventId,
    registration_ids: reg.id, order_id: g.orderId, ref_id: res.body.data.refundId,
  })

  const after = await entriesOf(event)
  const gone = after.data.find((x) => x.id === reg.id)
  assert.deepEqual(gone.lines.find((l) => l.kind === 'voucher'), { id: g.line.id, kind: 'voucher', amount: PRICE, refunded: PRICE, gift: true })
  assert.equal(after.counts.giftVoucherIncome, 0)
  assert.equal(after.counts.giftVouchersActive, 0)
})

test('GV-F4b a gift entry ends only when the voucher (to the buyer) and its surcharge (to the runner) are both back', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00'), run('Bieg 21 km', '09:00')], { 'Bieg 9 km': PRICE, 'Bieg 21 km': PRICE + 2000 })
  const [c9, c21] = event.categoryIds
  const g = await paidGift(event, { categoryId: c9 })
  const reg = await redeemed(event, g.voucher.code, c9)
  // The runner pays the move's surcharge (the list-price difference) through dpay.
  const s = await surchargeOk(reg.id, c21, 2000)
  const { transactionId } = await registerTransaction(nodeDpay(), { orderId: s.orderId, grosze: 2000 })
  await attemptFor(s.orderId, 2000, transactionId)
  await dpayMode({ dropIpn: true })
  await payMock(transactionId, 'paid')
  await dpayMode({ dropIpn: false })
  assert.equal((await confirmOk(s.orderId, transactionId, 2000)).outcome, 'surcharge_moved')
  const [surLine] = await rows('order_lines', { order_id: s.orderId })
  const row = (await entriesOf(event)).data.find((x) => x.id === reg.id)
  assert.deepEqual(row.lines.map((l) => l.kind).sort(), ['entry', 'surcharge', 'voucher'])

  // The surcharge alone: back to the runner's payment, the entry stays.
  const sur = await refund(surLine.id, 2000, reg.id)
  assert.equal(sur.status, 200, JSON.stringify(sur.body))
  assert.deepEqual(sur.body.data.cancelled, [])
  assert.equal((await one('registrations', { id: reg.id })).status, 'confirmed')
  // Then the voucher: back to the buyer, and now the entry ends.
  const vr = await refund(g.line.id, PRICE, reg.id)
  assert.equal(vr.status, 200, JSON.stringify(vr.body))
  assert.deepEqual(vr.body.data.cancelled, [reg.id])
  assert.equal((await one('registrations', { id: reg.id })).status, 'cancelled')
  assert.deepEqual(await counts(c21), { taken: 0, held: 0 })
  assert.deepEqual(await counts(c9), { taken: 0, held: 0 })
})

test('GV-F4c a voucher refund that cancels the buyer\'s own redeemed entry sends one e-mail, the refund naming the cancelled entry', async () => {
  const event = await giftEvent()
  const name = (await one('registration_settings', { event_id: event.eventId })).name
  const competition = (await one('competitions', { category_id: event.categoryIds[0] })).name
  const g = await paidGift(event)
  const reg = await redeemed(event, g.voucher.code, event.categoryIds[0], g.buyer)
  const res = await refund(g.line.id, PRICE, reg.id)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.deepEqual(res.body.data.cancelled, [reg.id])
  await sleep(1000)
  const mails = await messagesTo(g.buyer)
  assert.deepEqual(mails.map((m) => m.subject), [`Zwrot płatności za voucher i anulowanie zapisu — ${name}`])
  // The promised cancellation notice (regulamin §5 ust. 11) is in the refund itself.
  const [mail] = mails
  assert.ok(mail.text.includes(`Zapis na ${competition}, ${name} (${reg.first_name} ${reg.last_name}), opłacony tym voucherem, został anulowany.`), mail.text)
  assert.ok(mail.text.includes('Organizator zwrócił płatność za voucher.'))
  assert.match(mail.fromName, / przez LESZY\.RUN$/)
  assert.deepEqual(tagsFor(mail, g.buyer), {
    app: 'leszyrun', kind: 'voucher_refunded', to_role: 'buyer', event_id: event.eventId,
    order_id: g.orderId, ref_id: res.body.data.refundId,
  })
})

test('GV-F5 a partial refund of the voucher line leaves the code valid and the hold in place', async () => {
  const event = await giftEvent()
  const cat = event.categoryIds[0]
  const g = await paidGift(event)
  const res = await refund(g.line.id, 1000)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.data.status, 'accepted')
  const v = await voucherOf(g.voucher.id)
  assert.deepEqual([v.disabled_at, v.holds_slot, v.used], [null, true, 0])
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
  assert.equal((await one('order_lines', { id: g.line.id })).refunded, 1000)
  const check = await checkVoucher(event, g.voucher.code)
  assert.equal(check.status, 200, JSON.stringify(check.body))
  assert.equal(check.body.data.percent, 100)
  const listed = await entriesOf(event)
  assert.equal(listed.counts.giftVoucherIncome, PRICE - 1000)
  assert.equal(listed.counts.giftVouchersActive, 1)
})

test('GV-F6 refunds stop at 00:00 Warsaw on race day (race_day)', async () => {
  const event = await giftEvent()
  const cat = event.categoryIds[0]
  const g = await paidGift(event)
  await setSettings(event.eventId, { closes_at: minutesFromNow(-1), event_date: warsawToday(new Date()) })
  const res = await refund(g.line.id, PRICE)
  assert.equal(res.status, 409, JSON.stringify(res.body))
  assert.equal(res.body.code, 'race_day')
  const v = await voucherOf(g.voucher.id)
  assert.deepEqual([v.disabled_at, v.holds_slot, v.used], [null, true, 0])
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
  assert.deepEqual(await rows('refunds', { order_id: g.orderId }), [])
})

// Owner decision 2026-12-21: the organizer never gets a gift voucher's full code (a club owner or
// admin could redeem a buyer's voucher before the recipient). Every organizer answer masks it
// (prefix and last 2 characters),
// whatever the voucher's status (ruling: masked always), and the actions work by id.
test('GV-O5 the organizer never gets a gift code in full (list for owner and admin, codes CSV, B3 list and CSV); remind and refund work by id', async () => {
  const event = await giftEvent()
  const active = await paidGift(event)
  const used = await paidGift(event)
  const reg = await redeemed(event, used.voucher.code)
  // The prefix and the last 2 characters: 6 of the 8 random symbols hidden.
  const masked = (code) => `${code.slice(0, 3)}-••••-••${code.slice(-2)}`
  const full = [active.voucher.code, used.voucher.code]
  const noFullCode = (what, text) => {
    for (const code of full) {
      assert.ok(!text.includes(code), `${what} carries ${code}`)
      // Anchored on the code's own dashes, so a UUID or a number that happens to hold the same
      // characters ("-43" in an id) never fails the test.
      assert.ok(!text.includes(code.slice(0, 8)) && !text.includes(`${code.slice(4, 8)}-`), `${what} carries the middle of ${code}`)
      assert.ok(!text.includes(`-${code.slice(9)}`) && !text.includes(`-${code.slice(9, 11)}••`), `${what} carries the first half of the last group of ${code}`)
    }
  }

  const list = await callFn('organizer-vouchers', owner, { eventId: event.eventId, action: 'list' })
  assert.equal(list.status, 200, JSON.stringify(list.body))
  noFullCode('list', JSON.stringify(list.body))
  // The club's admin reads the same masked list.
  const byAdmin = await callFn('organizer-vouchers', await sessionFor('admin@zatyrani-test.local'), { eventId: event.eventId, action: 'list' })
  assert.equal(byAdmin.status, 200, JSON.stringify(byAdmin.body))
  noFullCode('admin\'s list', JSON.stringify(byAdmin.body))
  assert.deepEqual(byAdmin.body.data.giftVouchers.map((g) => g.code).sort(), full.map(masked).sort())
  const giftOf = (id) => list.body.data.giftVouchers.find((g) => g.id === id)
  assert.deepEqual([giftOf(active.voucher.id).code, giftOf(active.voucher.id).status], [masked(active.voucher.code), 'aktywny'])
  assert.deepEqual([giftOf(used.voucher.id).code, giftOf(used.voucher.id).status], [masked(used.voucher.code), 'wykorzystany'])

  const csv = await callFn('organizer-vouchers', owner, { eventId: event.eventId, action: 'export' })
  assert.equal(csv.status, 200, JSON.stringify(csv.body))
  noFullCode('codes CSV', csv.body.data.csv)
  assert.ok(csv.body.data.csv.includes(`"${masked(active.voucher.code)}";`), 'the masked code in the CSV')

  const entries = await entriesOf(event)
  noFullCode('B3 list', JSON.stringify(entries))
  assert.equal(entries.data.find((x) => x.id === reg.id).voucherCode, masked(used.voucher.code))
  const b3csv = await callFn('export-event-registrations', owner, { eventId: event.eventId })
  assert.equal(b3csv.status, 200, JSON.stringify(b3csv.body))
  noFullCode('B3 CSV', JSON.stringify(b3csv.body))

  // „Wyślij przypomnienie” by the list's id: the buyer gets the full code, the organizer's notice does not.
  const remind = await callFn('organizer-vouchers', owner, { eventId: event.eventId, action: 'remind_gift', id: giftOf(active.voucher.id).id })
  assert.equal(remind.status, 200, JSON.stringify(remind.body))
  noFullCode('remind answer', JSON.stringify(remind.body))
  const mail = (await waitForMail(active.buyer, 2)).find((m) => m.subject.startsWith('Przypomnienie: voucher'))
  assert.ok(mail?.text.includes(active.voucher.code), 'the buyer\'s reminder carries the code')

  // „Zwróć wpłatę” by the list's lineId: accepted, the hold released; the answer carries no code.
  const res = await refund(giftOf(active.voucher.id).lineId, PRICE)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.data.status, 'accepted')
  noFullCode('refund answer', JSON.stringify(res.body))
  assert.equal((await voucherOf(active.voucher.id)).holds_slot, false)
  const after = await callFn('organizer-vouchers', owner, { eventId: event.eventId, action: 'list' })
  noFullCode('list after the refund', JSON.stringify(after.body))
  assert.equal(after.body.data.giftVouchers.find((g) => g.id === active.voucher.id).status, 'zwrócony')
})
