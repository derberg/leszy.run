// Extras shop („Sklepik”), task 5: the club's refund of a shop line through organizer-refund (reserve →
// dpay → finish) and its one e-mail to the buyer, which names the product and never an entry. A refund
// puts no pieces back in stock. LOCAL stack plus the mocked dpay and the e-mail capture.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { fetchEdge } from './helpers/retiredWorkerRetry.js'
import { messagesTo, startCapture, tagsFor } from './helpers/emailCapture.js'
import { acceptAgreement, callFn } from './helpers/registrationFixtures.js'
import { dpayMode, dpayRefunds, dpayReset, startDpayMock } from './helpers/dpayControl.js'
import { db, one, orderOf, profileFor, rows, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import { assertStockInvariant, buyShop, makeProduct, paidShopAtDpay, shopEvent, soldOf } from './helpers/shop.js'
import { INSUFFICIENT, RACE_DAY, REJECTED, UNCONFIRMED, exceedsCopy } from './helpers/organizerRefund.js'
import { warsawToday } from '../../supabase/functions/_shared/registration/dates.js'

const JOBS_SECRET = readFileSync(new URL('./functions.env', import.meta.url), 'utf8')
  .match(/^REGISTRATION_JOBS_SECRET=(.*)$/m)?.[1]?.trim()
const OWNER = 'owner@zatyrani-test.local'
const SHIRT = 8000
const MUG = 3500
const ENTRY_WORDS = /zgłoszeni|zapis|konkurencj|start|voucher/i
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let owner, ownerId, stopCapture, stopMock
before(async () => {
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await dpayReset()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor(OWNER)
  ownerId = await profileFor(OWNER)
})
after(async () => {
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})

const variantsSeen = new Set()
afterEach(async () => {
  await dpayReset()
  for (const id of variantsSeen) await assertStockInvariant(id)
  variantsSeen.clear()
})

/** A paid order of two T-shirts (M) and a mug → { event, M, K, email, orderId, txn, shirt, mug } (the lines). */
async function paid() {
  const event = await shopEvent(owner)
  const M = (await makeProduct(event, { name: 'Koszulka', price: SHIRT, variants: [['M', 10]] })).variants.M
  const K = (await makeProduct(event, { name: 'Kubek', price: MUG, variants: [['Kubek', 10]] })).variants.Kubek
  for (const v of [M, K]) variantsSeen.add(v.id)
  const email = runnerEmail('shop-refund')
  const order = await paidShopAtDpay(event, { email, items: [{ variantId: M.id, qty: 2 }, { variantId: K.id, qty: 1 }] })
  const lines = await rows('order_lines', { order_id: order.orderId })
  const lineOf = (v) => lines.find((l) => l.extra_variant_id === v.id)
  return { event, M, K, email, ...order, shirt: lineOf(M), mug: lineOf(K) }
}
const refund = (lineId, grosze, session = owner) =>
  callFn('organizer-refund', session, { lineId, grosze, requestKey: crypto.randomUUID() })
const reservedAndAccepted = async (lineId, grosze) => {
  const r = await rpc('reserve_organizer_refund', {
    p_line_id: lineId, p_grosze: grosze, p_actor: ownerId, p_request_key: crypto.randomUUID(), p_registration_id: null,
  })
  assert.ifError(r.error)
  const f = await rpc('finish_organizer_refund', { p_refund_id: r.data.refundId, p_outcome: 'accepted' })
  assert.ifError(f.error)
  return r.data.refundId
}
async function mails(email, n) {
  for (let i = 0; i < 40 && (await messagesTo(email)).length < n; i++) await sleep(200)
  await sleep(300)
  return messagesTo(email)
}
async function jobs() {
  const res = await fetchEdge(`${localEnv().functionsUrl}/registration-jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-jobs-secret': JOBS_SECRET }, body: '{}',
  })
  assert.equal(res.status, 200)
  return (await res.json()).data
}
const alertsOf = async (orderId) => (await rows('operator_alerts', { order_id: orderId })).map((a) => a.kind)

test('SH-46 a full refund of one product: the money at dpay, the stock as it was, one e-mail naming it', async () => {
  const o = await paid()
  const rs = await one('registration_settings', { event_id: o.event.eventId })
  const r = await refund(o.shirt.id, 2 * SHIRT)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual([r.body.data.status, r.body.data.cancelled], ['accepted', []])
  assert.deepEqual((await dpayRefunds()).map((x) => [x.txnId, x.grosze]), [[o.txn, 2 * SHIRT]])
  assert.equal((await one('order_lines', { id: o.shirt.id })).refunded, 2 * SHIRT)
  assert.equal((await orderOf(o.orderId)).status, 'paid')
  assert.equal(await soldOf(o.M.id), 2, 'a refund puts nothing back in stock')

  const [mail, ...more] = await mails(o.email, 1)
  assert.equal(more.length, 0, 'one e-mail')
  assert.equal(mail.subject, `Zwrot 160,00 zł — ${rs.name}`)
  assert.ok(mail.text.includes('Koszulka, M × 2'), mail.text)
  assert.match(mail.text, /nie czeka już na odbiór/)
  assert.ok(!mail.text.includes('Kubek'), 'only the refunded product')
  assert.doesNotMatch(mail.text.replaceAll(rs.name, ''), ENTRY_WORDS)
  const tags = tagsFor(mail, o.email)
  assert.deepEqual([tags.kind, tags.to_role, tags.order_id, tags.ref_id], ['refund', 'buyer', o.orderId, r.body.data.refundId])
  assert.ok((await one('refunds', { id: r.body.data.refundId })).runner_notified_at)
})

test('SH-47 partial refunds: each its own e-mail with what is left to collect; never more than was paid', async () => {
  const o = await paid()
  assert.equal((await refund(o.shirt.id, 3000)).status, 200)
  assert.equal((await refund(o.shirt.id, 5000)).status, 200)
  const over = await refund(o.shirt.id, 8001)
  assert.deepEqual([over.status, over.body.code, over.body.error], [409, 'exceeds', exceedsCopy(8000)])
  assert.equal((await refund(o.shirt.id, 8000)).status, 200)

  const sent = await mails(o.email, 3)
  const about = (amount) => sent.filter((m) => m.subject.startsWith(`Zwrot ${amount}`))
  assert.equal(sent.length, 3)
  assert.match(about('30,00')[0].text, /Do odbioru na miejscu zostaje: Koszulka, M × 2\./)
  assert.match(about('50,00')[0].text, /Do odbioru na miejscu zostaje: Koszulka, M × 1\./, 'a whole piece came back')
  assert.match(about('50,00')[0].text, /Łącznie zwrócono 80,00 zł z 160,00 zł\./)
  assert.doesNotMatch(about('30,00')[0].text, /Łącznie/)
  assert.match(about('80,00')[0].text, /nie czeka już na odbiór/)
  assert.equal(await soldOf(o.M.id), 2)
})

test('SH-48 refused on race day, on an unpaid order, and for anybody but the club\'s owner or admin', async () => {
  const o = await paid()
  const pending = await buyShop(o.event, { items: [{ variantId: o.M.id, qty: 1 }] })
  const [line] = await rows('order_lines', { order_id: pending.orderId })
  const unpaid = await refund(line.id, SHIRT)
  assert.deepEqual([unpaid.status, unpaid.body.code, unpaid.body.error], [409, 'not_paid', 'To zamówienie nie jest opłacone.'])
  assert.equal((await refund(o.mug.id, MUG, await sessionFor(o.email))).status, 404)

  await setSettings(o.event.eventId, { event_date: warsawToday() })
  const late = await refund(o.mug.id, MUG)
  assert.deepEqual([late.status, late.body.code, late.body.error], [409, 'race_day', RACE_DAY])
  assert.equal((await rows('refunds', { order_id: o.orderId })).length, 0)
  assert.equal((await messagesTo(o.email)).length, 0)
})

test('SH-49 dpay refuses, has no funds, or gives no answer: the reservation goes back or stays, the buyer hears nothing', async () => {
  const o = await paid()
  await dpayMode({ refundRejected: true })
  const rejected = await refund(o.mug.id, MUG)
  assert.deepEqual([rejected.status, rejected.body.error], [409, REJECTED])
  await dpayMode({ refundRejected: false, refundInsufficient: true })
  const poor = await refund(o.mug.id, MUG)
  assert.deepEqual([poor.status, poor.body.error], [409, INSUFFICIENT])
  assert.equal((await one('order_lines', { id: o.mug.id })).refunded, 0)
  await dpayMode({ refundInsufficient: false, refundFails: true })
  const unknown = await refund(o.mug.id, MUG)
  assert.deepEqual([unknown.status, unknown.body.message], [202, UNCONFIRMED])
  assert.equal((await one('order_lines', { id: o.mug.id })).refunded, MUG, 'reserved until the operator resolves it')
  await sleep(500)
  assert.equal((await messagesTo(o.email)).length, 0)
})

test('SH-50 the job sends a refund e-mail that never went out, once', async () => {
  const o = await paid()
  const refundId = await reservedAndAccepted(o.mug.id, MUG)
  await jobs()
  await jobs()
  const sent = await mails(o.email, 1)
  assert.equal(sent.length, 1)
  assert.ok(sent[0].text.includes('Kubek × 1'), sent[0].text)
  assert.ok((await one('refunds', { id: refundId })).runner_notified_at)
})

test('SH-51 a lost confirmation sent after refunds: without the product given back, with the part refund and the new total', async () => {
  const o = await paid()
  await reservedAndAccepted(o.mug.id, MUG)
  await reservedAndAccepted(o.shirt.id, SHIRT)
  const { error } = await db().from('orders').update({ paid_at: new Date(Date.now() - 11 * 60_000).toISOString() }).eq('id', o.orderId)
  assert.ifError(error)
  await jobs()
  const sent = (await mails(o.email, 3)).filter((m) => m.subject.startsWith('Odbiór na miejscu — '))
  assert.equal(sent.length, 1)
  assert.ok(!sent[0].text.includes('Kubek'), sent[0].text)
  assert.ok(sent[0].text.includes('Koszulka, M × 2') && sent[0].text.includes('zwrócono 80,00 zł, do odbioru 1 szt.'), sent[0].text)
  assert.match(sent[0].text, /Razem po zwrotach: 80,00 zł/)
  assert.ok(!sent[0].text.includes('195,00 zł'))
})

test('SH-52 the buyer deleted the account: the club still refunds, no e-mail is attempted, nothing is alerted as failed', async () => {
  const o = await paid()
  const session = await sessionFor(o.email)
  const { error } = await db().from('auth_codes').insert({
    email: o.email, code_hash: crypto.createHash('sha256').update('123456').digest('hex'),
    purpose: 'delete_account', expires_at: new Date(Date.now() + 600_000).toISOString(),
  })
  assert.ifError(error)
  assert.equal((await callFn('delete-my-account', session, { action: 'confirm', code: '123456' })).status, 200)
  const lines = await rows('order_lines', { order_id: o.orderId })
  assert.deepEqual(lines.map((l) => l.qty).sort(), [1, 2], 'the goods to hand out stay')
  const before = (await messagesTo(o.email)).length

  const r = await refund(o.mug.id, MUG)
  assert.deepEqual([r.status, r.body.data?.status], [200, 'accepted'], JSON.stringify(r.body))
  await jobs()
  assert.equal((await messagesTo(o.email)).length, before)
  assert.deepEqual((await alertsOf(o.orderId)).filter((k) => /email|failed/.test(k)), [])
})
