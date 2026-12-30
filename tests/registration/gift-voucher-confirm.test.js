// Gift voucher, task 3: paying a voucher order issues the voucher (confirm_order's voucher branch,
// registration_confirm_voucher), holds one place, or refunds the payment in full when the place or the
// sale is gone; the confirmation e-mail and its resend by registration-jobs. LOCAL stack + mock dpay.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { localEnv, resetThrottle, sessionFor, waitForRest, withRetiredListUnreadable } from './helpers/stack.js'
import { messagesTo, startCapture, tagsFor } from './helpers/emailCapture.js'
import { CAPTURE_PORT } from './helpers/emailCaptureServer.js'
import { acceptAgreement, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { dpayMode, dpayReset, payMock, startDpayMock } from './helpers/dpayControl.js'
import { DPAY_MOCK_PORT } from './helpers/dpayMock.js'
import {
  attemptFor, competitionOf, confirmOk, db, expireNow, one, orderOf, paidOrderOk, rows, rpc, runnerEmail, setSettings,
} from './helpers/orders.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'
import { assertHeldInvariant, buyVoucher, enableGiftVouchers, paidVoucher, setValidUntil } from './helpers/giftVouchers.js'
import { forfeitSentence, giftValidUntil } from '../../supabase/functions/_shared/registration/giftVouchers.js'
import { dpayConfig, registerTransaction } from '../../supabase/functions/_shared/dpay.js'
import { settleConfirmOutcome } from '../../supabase/functions/_shared/registration/orderFlow.js'
import { retireEmail } from '../../supabase/functions/_shared/deletedEmails.js'

const JOBS_SECRET = readFileSync(new URL('./functions.env', import.meta.url), 'utf8')
  .match(/^REGISTRATION_JOBS_SECRET=(.*)$/m)?.[1]?.trim()
const nodeCfg = () => dpayConfig({
  DPAY_SERVICE: 'mock-service', DPAY_SECRET: 'mock-secret',
  DPAY_API_BASE: `http://127.0.0.1:${DPAY_MOCK_PORT}`, DPAY_PANEL_BASE: `http://127.0.0.1:${DPAY_MOCK_PORT}`,
  DPAY_IPN_URL: `${localEnv().url}/functions/v1/dpay-ipn`, PUBLIC_SITE_URL: 'http://localhost:5173',
})
// The e-mail code reads Deno.env: in node it goes to this slot's capture server, as in the functions.
const DENO_ENV = { EMAIL_CAPTURE_URL: `http://127.0.0.1:${CAPTURE_PORT}/send`, PUBLIC_SITE_URL: 'http://localhost:5173' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CODE_RE = /^[B-DF-HJ-NP-TV-XZ]{3}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/
const PRICE = 6000
const SUBJECT = 'Twój voucher na '

let owner, stopCapture, stopMock
before(async () => {
  localEnv()
  globalThis.Deno = { env: { get: (k) => DENO_ENV[k] } }
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => {
  delete globalThis.Deno
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})

const touched = new Set()
afterEach(async () => {
  for (const categoryId of touched) {
    await assertSlotInvariant(categoryId)
    await assertHeldInvariant(categoryId)
  }
  touched.clear()
})

async function giftEvent() {
  const event = await createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': PRICE } })
  event.categoryIds.forEach((c) => touched.add(c))
  await enableGiftVouchers(event.eventId)
  return event
}
async function vouchersOf(orderId) {
  return rows('vouchers', { gift_order_id: orderId })
}
async function setCompetition(categoryId, values) {
  const { error } = await db().from('competitions').update(values).eq('category_id', categoryId)
  if (error) throw error
}
async function mailTo(email, n = 1) {
  for (let i = 0; i < 30; i++) {
    const m = await messagesTo(email)
    if (m.length >= n) return m
    await sleep(200)
  }
  return messagesTo(email)
}
async function jobs() {
  const res = await fetch(`${localEnv().functionsUrl}/registration-jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-jobs-secret': JOBS_SECRET }, body: '{}',
  })
  assert.equal(res.status, 200)
  return (await res.json()).data
}
/** A voucher order bought and a dpay attempt for it → { orderId, total, txn, email }. */
async function boughtWithAttempt(event, opts = {}) {
  const email = opts.email ?? runnerEmail('gift-c')
  const { orderId, total } = await buyVoucher(event, { ...opts, email })
  const { txn } = await attemptFor(orderId, total)
  return { orderId, total, txn, email }
}
/** The late refund every refusal gives: the whole payment back, nothing issued, no place held. */
async function assertLateRefund(out, { orderId, total }, reason, heldBefore, categoryId) {
  assert.equal(out.outcome, 'late_refund', JSON.stringify(out))
  assert.equal(out.refund?.reason, reason)
  assert.equal(out.refund?.grosze, total)
  const refunds = await rows('refunds', { order_id: orderId })
  assert.deepEqual(refunds.map((f) => [f.kind, f.reason, f.amount]), [['automatic', reason, total]])
  assert.equal((await vouchersOf(orderId)).length, 0, 'no voucher')
  assert.equal((await competitionOf(categoryId)).held, heldBefore, 'no place held')
  assert.notEqual((await orderOf(orderId)).status, 'paid')
}

test('GV-C1 paying a voucher order issues a 100% single-use code linked to the competition and holds one place', async () => {
  const event = await giftEvent()
  const [categoryId] = event.categoryIds
  const before = await competitionOf(categoryId)
  const rs = await one('registration_settings', { event_id: event.eventId })
  const { orderId, total, txn, email } = await boughtWithAttempt(event)

  const out = await confirmOk(orderId, txn, total)
  assert.equal(out.outcome, 'voucher_issued')
  assert.equal(out.orderId, orderId)
  const order = await orderOf(orderId)
  assert.equal(order.status, 'paid')
  assert.equal(order.paid_transaction_id, txn)

  const [v] = await vouchersOf(orderId)
  assert.ok(v, 'a voucher row')
  assert.equal(out.voucherId, v.id)
  assert.deepEqual([v.event_id, v.percent, v.max_uses, v.used, v.holds_slot, v.partner_id, v.disabled_at],
    [event.eventId, 100, 1, 0, true, null, null])
  assert.match(v.code, CODE_RE)
  const want = giftValidUntil({ paidAt: new Date(order.paid_at), days: 30, closesAt: new Date(rs.closes_at) })
  assert.equal(new Date(v.valid_until).toISOString(), want.toISOString())
  assert.deepEqual((await rows('voucher_competitions', { voucher_id: v.id })).map((l) => l.category_id), [categoryId])

  const after_ = await competitionOf(categoryId)
  assert.deepEqual([after_.taken, after_.held], [before.taken, before.held + 1])

  // The settle path (dpay-ipn, order-status) sends „Twój voucher na …” once, to the buyer.
  const settled = await settleConfirmOutcome(db(), nodeCfg(), { ...out, orderId, txn })
  assert.deepEqual(settled, { emailed: true })
  const mail = (await mailTo(email)).filter((m) => m.subject.startsWith(SUBJECT))
  assert.equal(mail.length, 1)
  assert.equal(mail[0].subject, `${SUBJECT}${rs.name}`)
  assert.ok(mail[0].text.includes(v.code), 'the code')
  assert.ok(mail[0].text.includes(forfeitSentence(v.valid_until)), 'the forfeit sentence')
  assert.ok(mail[0].text.includes(`/zamowienie/${orderId}`), 'the order page')
  assert.ok(mail[0].text.includes(`/events/${rs.slug}?kod=${v.code}&k=${categoryId}`), 'the voucher link opens its competition\'s form')
  assert.deepEqual(
    [tagsFor(mail[0], email).kind, tagsFor(mail[0], email).to_role, tagsFor(mail[0], email).order_id],
    ['voucher_confirmation', 'buyer', orderId])
  assert.ok((await orderOf(orderId)).confirmation_sent_at, 'claimed')

  await settleConfirmOutcome(db(), nodeCfg(), { ...out, orderId, txn })
  await sleep(300)
  assert.equal((await messagesTo(email)).filter((m) => m.subject.startsWith(SUBJECT)).length, 1, 'once')
})

test('GV-C2 a full competition at payment refunds in full (late_refund full), no voucher', async () => {
  const event = await giftEvent()
  const [categoryId] = event.categoryIds
  // A real mock transaction, paid with its IPN dropped, so dpay accepts the refund below.
  await dpayReset()
  const email = runnerEmail('gift-full')
  const { orderId, total } = await buyVoucher(event, { email })
  const reg = await registerTransaction(nodeCfg(), { orderId, grosze: total })
  await dpayMode({ dropIpn: true })
  const { txn } = await attemptFor(orderId, total, reg.transactionId)
  await payMock(reg.transactionId, 'paid')
  const bought = { orderId, total, txn, email }
  await paidOrderOk(event, { categoryId })
  const c = await competitionOf(categoryId)
  await setCompetition(categoryId, { capacity: c.taken + c.held })

  const out = await confirmOk(bought.orderId, bought.txn, bought.total)
  await assertLateRefund(out, bought, 'full', c.held, categoryId)
  assert.equal((await orderOf(bought.orderId)).cancelled_reason, 'full')

  // The settle path refunds at dpay and tells the buyer in the voucher's own words.
  const settled = await settleConfirmOutcome(db(), nodeCfg(), { ...out, orderId: bought.orderId, txn: bought.txn })
  assert.equal(settled.refund, 'accepted')
  const mail = (await mailTo(bought.email)).filter((m) => m.subject.startsWith('Zwrot płatności za voucher'))
  assert.equal(mail.length, 1)
  assert.match(mail[0].text, /ostatnie wolne miejsca/)
  assert.equal(tagsFor(mail[0], bought.email).kind, 'voucher_refunded')
  assert.equal((await messagesTo(bought.email)).filter((m) => m.subject.startsWith(SUBJECT)).length, 0, 'no voucher mail')
  await dpayReset()
})

test('GV-C3 a payment later than 7 days + 5 min before close refunds (closed); a hidden competition refunds (unavailable)', async () => {
  const event = await giftEvent()
  const [categoryId] = event.categoryIds
  const rs = await one('registration_settings', { event_id: event.eventId })
  const held = (await competitionOf(categoryId)).held

  const late = await boughtWithAttempt(event)
  const hidden = await boughtWithAttempt(event)
  await setSettings(event.eventId, { closes_at: new Date(Date.now() + 7 * 86400_000 - 6 * 60_000).toISOString() })
  await assertLateRefund(await confirmOk(late.orderId, late.txn, late.total), late, 'closed', held, categoryId)
  await setSettings(event.eventId, { closes_at: rs.closes_at })

  await setCompetition(categoryId, { hidden_at: new Date().toISOString() })
  await assertLateRefund(await confirmOk(hidden.orderId, hidden.txn, hidden.total), hidden, 'unavailable', held, categoryId)
})

test('GV-C3b within the 5-minute grace of the 7-day cut a payment still issues the voucher', async () => {
  const event = await giftEvent()
  const bought = await boughtWithAttempt(event)
  const close = new Date(Date.now() + 7 * 86400_000 - 4 * 60_000).toISOString()
  await setSettings(event.eventId, { closes_at: close })
  // The order's validity as create_order caps it at the close (sec L2: a close earlier than the
  // validity the buyer accepted refunds, GV-C3d).
  const { error } = await db().from('orders').update({ gift_valid_until: close }).eq('id', bought.orderId)
  if (error) throw error
  const out = await confirmOk(bought.orderId, bought.txn, bought.total)
  assert.equal(out.outcome, 'voucher_issued')
  const [v] = await vouchersOf(bought.orderId)
  const rs = await one('registration_settings', { event_id: event.eventId })
  assert.equal(new Date(v.valid_until).getTime(), new Date(rs.closes_at).getTime(), 'capped at the close')
})

test('GV-C3c an expired voucher order paid after its own gift_valid_until refunds in full (late_refund gift_expired): no voucher, held unchanged, the refund e-mail says why', async () => {
  const event = await giftEvent()
  const [categoryId] = event.categoryIds
  // A real mock transaction, paid with its IPN dropped, so dpay accepts the refund below.
  await dpayReset()
  const email = runnerEmail('gift-late')
  const { orderId, total } = await buyVoucher(event, { email })
  const reg = await registerTransaction(nodeCfg(), { orderId, grosze: total })
  await dpayMode({ dropIpn: true })
  const { txn } = await attemptFor(orderId, total, reg.transactionId)
  await payMock(reg.transactionId, 'paid')
  const bought = { orderId, total, txn, email }
  await expireNow(orderId)
  assert.equal((await orderOf(orderId)).status, 'expired')
  // The validity the order fixed has passed by the time the payment lands (the sale itself is still open).
  const { error } = await db().from('orders').update({ gift_valid_until: new Date(Date.now() - 60_000).toISOString() }).eq('id', orderId)
  if (error) throw error
  const held = (await competitionOf(categoryId)).held

  const out = await confirmOk(orderId, txn, total)
  await assertLateRefund(out, bought, 'gift_expired', held, categoryId)
  assert.equal((await orderOf(orderId)).status, 'expired')

  const settled = await settleConfirmOutcome(db(), nodeCfg(), { ...out, orderId, txn })
  assert.equal(settled.refund, 'accepted')
  const mail = (await mailTo(email)).filter((m) => m.subject.startsWith('Zwrot płatności za voucher'))
  assert.equal(mail.length, 1)
  assert.match(mail[0].text, /po upływie daty ważności vouchera/)
  assert.equal((await messagesTo(email)).filter((m) => m.subject.startsWith(SUBJECT)).length, 0, 'no voucher mail')
  await dpayReset()
})

test('GV-C3d an expired voucher order paid late after the close moved before its validity refunds in full (late_refund close_moved, its own e-mail sentence), never a shorter voucher (sec L2)', async () => {
  const event = await giftEvent()
  const [categoryId] = event.categoryIds
  // A real mock transaction, paid with its IPN dropped, so dpay accepts the refund below.
  await dpayReset()
  const email = runnerEmail('gift-close-moved')
  const { orderId, total } = await buyVoucher(event, { email })
  const reg = await registerTransaction(nodeCfg(), { orderId, grosze: total })
  await dpayMode({ dropIpn: true })
  const { txn } = await attemptFor(orderId, total, reg.transactionId)
  await payMock(reg.transactionId, 'paid')
  const bought = { orderId, total, txn, email }
  await expireNow(bought.orderId)
  const order = await orderOf(bought.orderId)
  assert.equal(order.status, 'expired')
  // The organizer moves the close two days before the validity the buyer accepted (an expired order is
  // no lock), still more than 7 days ahead, so the sale's own 7-day cut does not apply.
  const close = new Date(Date.parse(order.gift_valid_until) - 2 * 86400_000)
  assert.ok(close.getTime() > Date.now() + 8 * 86400_000, `the fixture's validity is far enough ahead: ${order.gift_valid_until}`)
  await setSettings(event.eventId, { closes_at: close.toISOString() })
  const held = (await competitionOf(categoryId)).held

  const out = await confirmOk(bought.orderId, bought.txn, bought.total)
  await assertLateRefund(out, bought, 'close_moved', held, categoryId)

  // The refund e-mail names the moved close, never the 7-day cut.
  const settled = await settleConfirmOutcome(db(), nodeCfg(), { ...out, orderId, txn })
  assert.equal(settled.refund, 'accepted')
  const mail = (await mailTo(email)).filter((m) => m.subject.startsWith('Zwrot płatności za voucher'))
  assert.equal(mail.length, 1)
  assert.match(mail[0].text, /Organizator przesunął zamknięcie zapisów przed datę ważności vouchera/)
  assert.doesNotMatch(mail[0].text, /7 dni/)
  await dpayReset()

  // With the close still after the validity the late payment issues the voucher at the order's date.
  const ok = await boughtWithAttempt(event)
  await expireNow(ok.orderId)
  const okOrder = await orderOf(ok.orderId)
  await setSettings(event.eventId, { closes_at: new Date(Date.parse(okOrder.gift_valid_until) + 86400_000).toISOString() })
  assert.equal((await confirmOk(ok.orderId, ok.txn, ok.total)).outcome, 'voucher_issued')
  const [v] = await vouchersOf(ok.orderId)
  assert.equal(new Date(v.valid_until).getTime(), new Date(okOrder.gift_valid_until).getTime())
})

test('GV-C4 a replayed IPN gives already_confirmed and no second voucher; a cancelled order refunds (late_refund cancelled)', async () => {
  const event = await giftEvent()
  const [categoryId] = event.categoryIds
  const held = (await competitionOf(categoryId)).held
  const bought = await boughtWithAttempt(event)
  assert.equal((await confirmOk(bought.orderId, bought.txn, bought.total)).outcome, 'voucher_issued')
  assert.equal((await confirmOk(bought.orderId, bought.txn, bought.total)).outcome, 'already_confirmed')
  assert.equal((await vouchersOf(bought.orderId)).length, 1)
  assert.equal((await competitionOf(categoryId)).held, held + 1, 'held once')

  const cancelled = await boughtWithAttempt(event)
  const r = await rpc('cancel_order', { p_order_id: cancelled.orderId, p_reason: 'buyer' })
  assert.equal(r.error, null)
  assert.equal(r.data, true)
  const out = await confirmOk(cancelled.orderId, cancelled.txn, cancelled.total)
  await assertLateRefund(out, cancelled, 'cancelled', held + 1, categoryId)
})

test('GV-C4b a second payment of a paid voucher order is refunded in full, and its e-mail says so, never that it came late', async () => {
  const event = await giftEvent()
  const [categoryId] = event.categoryIds
  await dpayReset()
  const email = runnerEmail('gift-twice')
  const bought = await buyVoucher(event, { email })
  // Two payment pages opened, both paid. The second is a real mock transaction, its IPN dropped, so
  // dpay accepts the refund.
  const first = await attemptFor(bought.orderId, bought.total)
  const reg = await registerTransaction(nodeCfg(), { orderId: bought.orderId, grosze: bought.total })
  await dpayMode({ dropIpn: true })
  await attemptFor(bought.orderId, bought.total, reg.transactionId)
  await payMock(reg.transactionId, 'paid')
  assert.equal((await confirmOk(bought.orderId, first.txn, bought.total)).outcome, 'voucher_issued')

  const out = await confirmOk(bought.orderId, reg.transactionId, bought.total)
  assert.equal(out.outcome, 'double_payment')
  assert.equal(out.refund.grosze, bought.total)
  const settled = await settleConfirmOutcome(db(), nodeCfg(), { ...out, orderId: bought.orderId, txn: reg.transactionId })
  assert.equal(settled.refund, 'accepted')
  const mail = (await mailTo(email)).filter((m) => m.subject.startsWith('Zwrot płatności za voucher'))
  assert.equal(mail.length, 1)
  assert.match(mail[0].text, /Voucher był już opłacony, a ta płatność była kolejną\. Jej zwrot nie zmienia nic w Twoim voucherze\./)
  assert.doesNotMatch(mail[0].text, /nie mógł już zostać wydany/)
  assert.equal((await orderOf(bought.orderId)).status, 'paid')
  const vouchers = await rows('vouchers', { gift_order_id: bought.orderId })
  assert.deepEqual(vouchers.map((v) => [v.used, v.disabled_at]), [[0, null]])
  await dpayReset()
  touched.add(categoryId)
})

test('GV-C5 the job re-sends a lost voucher confirmation once; never to an erased or retired address', async () => {
  const event = await giftEvent()
  const elevenMinutesAgo = new Date(Date.now() - 11 * 60_000).toISOString()
  const setOrder = async (id, values) => {
    const { error } = await db().from('orders').update(values).eq('id', id)
    if (error) throw error
  }
  // Three paid vouchers whose settle never ran (no confirmation_sent_at), paid 11 minutes ago.
  const lost = await paidVoucher(event, { email: runnerEmail('gift-lost') })
  const erased = await paidVoucher(event, { email: runnerEmail('gift-erased') })
  const retiredEmail = runnerEmail('gift-retired')
  const retired = await paidVoucher(event, { email: retiredEmail })
  assert.ok(lost.voucher && erased.voucher && retired.voucher, 'paidVoucher returns the issued voucher')
  for (const o of [lost, erased, retired]) await setOrder(o.orderId, { paid_at: elevenMinutesAgo })
  await setOrder(erased.orderId, { buyer_email: null }) // delete-my-account erased the buyer
  await retireEmail(db(), retiredEmail)
  const lostOrder = await orderOf(lost.orderId)

  const first = await jobs()
  assert.ok(first.voucherConfirmationsResent >= 1, JSON.stringify(first))
  const mail = (await mailTo(lostOrder.buyer_email)).filter((m) => m.subject.startsWith(SUBJECT))
  assert.equal(mail.length, 1)
  assert.ok(mail[0].text.includes(lost.voucher.code))
  assert.ok((await orderOf(lost.orderId)).confirmation_sent_at, 'claimed')

  assert.equal((await orderOf(erased.orderId)).confirmation_sent_at, null, 'an erased buyer is never claimed')
  assert.ok((await orderOf(retired.orderId)).confirmation_sent_at, 'a retired address is claimed, so never retried')
  await sleep(300)
  assert.equal((await messagesTo(retiredEmail)).length, 0, 'nothing to a retired address')

  const second = await jobs()
  assert.equal(second.voucherConfirmationsResent, 0)
  await sleep(300)
  assert.equal((await messagesTo(lostOrder.buyer_email)).filter((m) => m.subject.startsWith(SUBJECT)).length, 1, 'once')

  for (const o of [lost, erased, retired]) {
    const { data, error } = await db().from('operator_alerts').select('kind').eq('order_id', o.orderId)
      .in('kind', ['email_failed', 'confirmation_email_failed', 'confirmation_email_unknown'])
    assert.equal(error, null)
    assert.deepEqual(data, [], `no e-mail alert for ${o.orderId}`)
  }
})

test('F-28 the list of retired addresses cannot be read: the job sends neither a lost confirmation nor a reminder, and alerts', async () => {
  const event = await giftEvent()
  const lost = await paidVoucher(event, { email: runnerEmail('gift-unread') })
  const reminded = await paidVoucher(event, { email: runnerEmail('gift-unread-rem') })
  const old = new Date(Date.now() - 11 * 60_000).toISOString()
  await db().from('orders').update({ paid_at: old }).eq('id', lost.orderId).throwOnError()
  const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString()
  await db().from('orders').update({ confirmation_sent_at: old, paid_at: inDays(-10) }).eq('id', reminded.orderId).throwOnError()
  await setValidUntil(reminded.voucher.id, inDays(5))
  await waitForRest()
  await withRetiredListUnreadable(jobs)
  await jobs()
  await sleep(300)
  for (const [o, kind] of [[lost, 'confirmation_email_failed'], [reminded, 'email_failed']]) {
    assert.deepEqual(await messagesTo((await orderOf(o.orderId)).buyer_email), [])
    const alerts = (await rows('operator_alerts', { order_id: o.orderId })).map((a) => a.kind)
    assert.deepEqual(alerts, [kind])
  }
})
