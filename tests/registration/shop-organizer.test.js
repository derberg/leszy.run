// Extras shop („Sklepik”), task 8: the club's panel. „Zakupy bez zapisu” in list-event-registrations,
// the hand-out list, the income, and organizer-entry-action cancel_shop_order. LOCAL stack plus the
// mocked dpay and the e-mail capture.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { resetThrottle, sessionFor } from './helpers/stack.js'
import { messagesTo, startCapture } from './helpers/emailCapture.js'
import { acceptAgreement, callFn } from './helpers/registrationFixtures.js'
import { dpayMode, dpayReset, startDpayMock } from './helpers/dpayControl.js'
import { attemptFor, confirmOk, db, one, orderOf, orderOk, rows, runnerEmail, setSettings } from './helpers/orders.js'
import { adult, orderGroupOk } from './helpers/groups.js'
import { assertStockInvariant, buyShop, expiredFor, makeProduct, paidShopAtDpay, shopEvent, shopWithAttempt, soldOf } from './helpers/shop.js'
import { warsawToday } from '../../supabase/functions/_shared/registration/dates.js'

const SHIRT = 8000
const MUG = 3500
const DELETED = 'Usunięte konto'

let owner, adminS, member, outsider, stopCapture, stopMock
before(async () => {
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await dpayReset()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
  adminS = await sessionFor('admin@zatyrani-test.local')
  member = await sessionFor('member@zatyrani-test.local')
  outsider = await sessionFor(runnerEmail('outsider'))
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

/** A race with a T-shirt and a mug in the shop, and one paid runner who ordered a T-shirt. */
async function race() {
  const event = await shopEvent(owner)
  const shirt = await makeProduct(event, { name: 'Koszulka', price: SHIRT, variants: [['M', 20]] })
  const mug = await makeProduct(event, { name: 'Kubek', price: MUG, variants: [['Kubek', 20]] })
  await db().from('extras').update({ sort_order: 1 }).eq('id', mug.extra.id).throwOnError()
  const M = shirt.variants.M
  const K = mug.variants.Kubek
  for (const v of [M, K]) variantsSeen.add(v.id)
  const cat = event.categoryIds[0]
  const total = event.prices[cat] + SHIRT
  const runner = await orderGroupOk(event, [{ ...adult(cat, 'self', runnerEmail('biegacz')), extras: [{ variantId: M.id, qty: 1 }] }], { displayed: total })
  assert.equal((await confirmOk(runner.orderId, (await attemptFor(runner.orderId, total)).txn, total)).outcome, 'confirmed')
  return { event, eventId: event.eventId, M, K, shirtId: shirt.extra.id }
}
const both = (r) => [{ variantId: r.M.id, qty: 2 }, { variantId: r.K.id, qty: 1 }]
const list = async (eventId, session = owner) => {
  const r = await callFn('list-event-registrations', session, { eventId })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body
}
const extrasExport = async (eventId, format, filter) => {
  const r = await callFn('export-event-registrations', owner, { eventId, kind: 'extras', format, filter })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body.data
}
const cancel = (orderId, session = owner, extra = {}) => callFn('organizer-entry-action', session, { action: 'cancel_shop_order', orderId, ...extra })
const refund = (lineId, grosze) => callFn('organizer-refund', owner, { lineId, grosze, requestKey: crypto.randomUUID() })
const lineOf = (order, name) => order.lines.find((l) => l.name.startsWith(name))
const audience = async (eventId) => (await callFn('send-organizer-message', owner, {
  eventId, audience: { status: 'all', teams: 'members' }, subject: 'Test', body: 'Test', mode: 'preview',
})).body

test('SH-74 shop orders are a list of their own: nothing of the runners\' rows, counts, chips or messages changes', async () => {
  const r = await race()
  const before = await list(r.eventId)
  const audienceBefore = await audience(r.eventId)
  assert.deepEqual([before.shopOrders, before.counts.shopIncome], [[], 0])

  const email = runnerEmail('sklep-lista')
  const paid = await paidShopAtDpay(r.event, { email, items: both(r) })
  const unpaid = await buyShop(r.event, { items: [{ variantId: r.K.id, qty: 1 }] })
  const expired = await buyShop(r.event, { items: [{ variantId: r.K.id, qty: 1 }] })
  await expiredFor(expired.orderId, 1)
  const cancelled = await buyShop(r.event, { items: [{ variantId: r.K.id, qty: 1 }] })
  assert.equal((await cancel(cancelled.orderId)).status, 200)

  const after = await list(r.eventId)
  assert.deepEqual(after.data, before.data)
  assert.deepEqual([after.extras, after.partners, after.competitions, after.teams], [before.extras, before.partners, before.competitions, before.teams])
  const runners = ({ shopIncome: _s, dpayFee: _d, ...rest }) => rest
  assert.deepEqual(runners(after.counts), runners(before.counts))
  assert.equal(after.counts.shopIncome, 2 * SHIRT + MUG)
  assert.deepEqual(await audience(r.eventId), audienceBefore)

  assert.deepEqual(after.shopOrders.map((o) => [o.orderId, o.status]), [[paid.orderId, 'paid'], [unpaid.orderId, 'awaiting']], 'expired and cancelled are not listed')
  const [p, u] = after.shopOrders
  assert.deepEqual(Object.keys(p).sort(), [
    'buyerName', 'cancellable', 'createdAt', 'expiresAt', 'items', 'lines', 'orderId', 'refundUnconfirmed', 'refundable', 'refunded', 'status', 'total',
  ])
  assert.ok(!JSON.stringify(after).includes(email), 'no buyer e-mail')
  assert.deepEqual([p.buyerName, p.total, p.refunded, p.refundable, p.cancellable], ['Ola Leśna', 2 * SHIRT + MUG, 0, true, false])
  assert.deepEqual(p.items.map((i) => [i.name, i.variant, i.qty, i.amount]), [['Koszulka', 'M', 2, 2 * SHIRT], ['Kubek', 'Kubek', 1, MUG]])
  assert.deepEqual([u.refundable, u.cancellable, u.expiresAt === null], [false, true, false])
  assert.equal(after.data.length, 1)

  assert.equal((await list(r.eventId, adminS)).shopOrders.length, 2)
  for (const s of [member, outsider]) assert.equal((await callFn('list-event-registrations', s, { eventId: r.eventId })).status, 404)
})

test('SH-75 the hand-out list and the income, before and after refunds from the list', async () => {
  const r = await race()
  const email = runnerEmail('sklep-dodatki')
  await paidShopAtDpay(r.event, { email, items: both(r) })
  await buyShop(r.event, { items: [{ variantId: r.M.id, qty: 5 }] })

  const pdf = await extrasExport(r.eventId, 'pdf')
  assert.deepEqual(pdf.list.totals.map((t) => [t.extra, t.count]), [['Koszulka', 3], ['Kubek', 1]])
  assert.deepEqual(pdf.list.handout.map((i) => [i.competition, i.extra, i.qty]), [
    ['Bieg 9 km', 'Koszulka', 1], ['bez zapisu', 'Koszulka', 2], ['bez zapisu', 'Kubek', 1],
  ])
  assert.deepEqual(pdf.list.awaiting, [])
  assert.ok(!JSON.stringify(pdf).includes('@'), 'the PDF has no address')
  const { csv } = await extrasExport(r.eventId, 'csv')
  assert.ok(csv.includes(email) && csv.includes('"bez zapisu"'), csv)
  assert.ok(!(await callFn('export-event-registrations', owner, { eventId: r.eventId })).body.data.csv.includes(email), 'never in the entries\' CSV')
  assert.deepEqual((await extrasExport(r.eventId, 'pdf', { categoryId: r.event.categoryIds[0] })).list.handout.map((i) => i.competition), ['Bieg 9 km'])
  for (const s of [member, outsider]) {
    assert.equal((await callFn('export-event-registrations', s, { eventId: r.eventId, kind: 'extras', format: 'csv' })).status, 404)
  }

  const [bought] = (await list(r.eventId)).shopOrders
  assert.equal((await refund(lineOf(bought, 'Koszulka').id, SHIRT)).status, 200)
  let now = await list(r.eventId)
  assert.deepEqual([now.shopOrders[0].status, now.shopOrders[0].refunded, now.shopOrders[0].refundable], ['paid', SHIRT, true])
  assert.equal(now.counts.shopIncome, SHIRT + MUG)
  assert.deepEqual((await extrasExport(r.eventId, 'pdf')).list.totals.map((t) => [t.extra, t.count]), [['Koszulka', 2], ['Kubek', 1]])

  // No answer from dpay: the money is not proved gone, so the income keeps it, as an entry's does.
  await dpayMode({ refundFails: true })
  assert.equal((await refund(lineOf(bought, 'Kubek').id, MUG)).status, 202)
  await dpayMode({ refundFails: false })
  now = await list(r.eventId)
  assert.deepEqual([now.shopOrders[0].status, now.shopOrders[0].refundUnconfirmed, now.counts.shopIncome], ['refund_unconfirmed', MUG, SHIRT + MUG])
})

test('SH-75 a fully refunded purchase stays listed with nothing to hand out; from race day nothing can be refunded', async () => {
  const r = await race()
  await paidShopAtDpay(r.event, { items: [{ variantId: r.K.id, qty: 1 }] })
  await paidShopAtDpay(r.event, { items: [{ variantId: r.K.id, qty: 1 }] })
  const [first] = (await list(r.eventId)).shopOrders
  assert.equal((await refund(first.lines[0].id, MUG)).status, 200)
  const now = await list(r.eventId)
  assert.deepEqual(now.shopOrders.map((o) => [o.status, o.refundable]), [['refunded', false], ['paid', true]])
  assert.equal(now.counts.shopIncome, MUG)
  assert.deepEqual((await extrasExport(r.eventId, 'pdf')).list.totals.map((t) => [t.extra, t.count]), [['Koszulka', 1], ['Kubek', 1]])

  await setSettings(r.eventId, { event_date: warsawToday() })
  assert.deepEqual((await list(r.eventId)).shopOrders.map((o) => o.refundable), [false, false])
})

test('SH-76 a buyer who deleted the account reads „Usunięte konto”, stays to be handed out and can be refunded', async () => {
  const r = await race()
  const email = runnerEmail('sklep-usuniety')
  const o = await paidShopAtDpay(r.event, { email, items: [{ variantId: r.K.id, qty: 1 }] })
  await db().from('auth_codes').insert({
    email, code_hash: crypto.createHash('sha256').update('123456').digest('hex'),
    purpose: 'delete_account', expires_at: new Date(Date.now() + 600_000).toISOString(),
  }).throwOnError()
  assert.equal((await callFn('delete-my-account', await sessionFor(email), { action: 'confirm', code: '123456' })).status, 200)
  const [row] = (await list(r.eventId)).shopOrders
  assert.deepEqual([row.orderId, row.buyerName, row.refundable], [o.orderId, DELETED, true])
  assert.ok((await extrasExport(r.eventId, 'pdf')).list.handout.some((i) => i.name === DELETED && i.extra === 'Kubek'))
  const { csv } = await extrasExport(r.eventId, 'csv')
  assert.ok(csv.includes(`"${DELETED}"`) && !csv.includes(email))
  assert.equal((await refund(row.lines[0].id, MUG)).status, 200)
})

test('SH-77 the club cancels an unpaid shop order: the stock comes back, one audit row with ids only', async () => {
  const r = await race()
  const email = runnerEmail('sklep-anuluj')
  const o = await shopWithAttempt(r.event, { email, items: [{ variantId: r.K.id, qty: 3 }] })
  assert.equal((await cancel(o.orderId, member)).status, 403)
  assert.equal((await cancel(o.orderId, outsider)).status, 404)
  assert.equal((await cancel(o.orderId, owner, { eventId: (await shopEvent(owner)).eventId })).status, 404, 'another event of the same club')
  assert.equal(await soldOf(r.K.id), 3)

  const done = await cancel(o.orderId, adminS, { eventId: r.eventId })
  assert.deepEqual([done.status, done.body.data], [200, { cancelled: true }], JSON.stringify(done.body))
  const stored = await orderOf(o.orderId)
  assert.deepEqual([stored.status, stored.cancelled_reason], ['cancelled', 'organizer_cancelled'])
  assert.equal(await soldOf(r.K.id), 0)
  const audit = await rows('organizer_actions', { event_id: r.eventId, action: 'shop_order_cancelled' })
  assert.deepEqual(audit.map((a) => [a.target, a.payload]), [[o.orderId, null]])
  assert.equal((await messagesTo(email)).length, 0)

  const again = await cancel(o.orderId)
  assert.deepEqual([again.status, again.body.code, again.body.error], [409, 'cancelled', 'To zamówienie jest już anulowane.'])
  const late = await buyShop(r.event, { items: [{ variantId: r.K.id, qty: 1 }] })
  await expiredFor(late.orderId, 1)
  await db().rpc('expire_orders').throwOnError()
  assert.equal((await cancel(late.orderId)).body.code, 'expired')
})

test('SH-77 a paid shop order, an entry\'s order and an unknown one are not cancelled this way', async () => {
  const r = await race()
  const paid = await paidShopAtDpay(r.event, { items: [{ variantId: r.K.id, qty: 1 }] })
  const no = await cancel(paid.orderId)
  assert.deepEqual([no.status, no.body.code, no.body.error], [409, 'paid', 'To zamówienie jest już opłacone.'])
  const entry = await orderOk(r.event)
  const other = await cancel(entry.orderId)
  assert.deepEqual([other.status, other.body.code], [409, 'not_shop_order'])
  assert.equal((await orderOf(entry.orderId)).status, 'pending')
  assert.equal((await cancel(crypto.randomUUID())).status, 404)
  assert.equal((await cancel('x')).status, 404)
  assert.equal((await rows('organizer_actions', { event_id: r.eventId, action: 'shop_order_cancelled' })).length, 0)
})

test('SH-79 a longer window, a reminder or an offline payment is refused for a shop order in its own words', async () => {
  const r = await race()
  const o = await buyShop(r.event, { items: [{ variantId: r.K.id, qty: 1 }] })
  const until = new Date(Date.now() + 86_400_000).toISOString()
  for (const body of [{ action: 'extend', until }, { action: 'remind_payment' }, { action: 'mark_paid_offline', note: 'gotówka' }]) {
    const res = await callFn('organizer-entry-action', owner, { ...body, orderId: o.orderId })
    assert.deepEqual([res.status, res.body.code, res.body.error],
      [409, 'shop_order', 'To jest zamówienie ze sklepiku: opłaca je tylko kupujący, online.'], body.action)
  }
  assert.equal((await one('orders', { id: o.orderId })).status, 'pending')
})
