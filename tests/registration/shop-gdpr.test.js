// Extras shop („Sklepik”), task 5: the buyer's data in export-my-data, delete-my-account and the
// purges, by the gift voucher order's rules, and the purchases in my-registrations. LOCAL stack.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { resetThrottle, sessionFor } from './helpers/stack.js'
import { messagesTo, startCapture } from './helpers/emailCapture.js'
import { acceptAgreement, callFn } from './helpers/registrationFixtures.js'
import { confirmOk, db, expireNow, newTxn, one, orderOf, profileFor, rows, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import {
  assertStockInvariant, buyShop, makeProduct, paidShop, pickupTicks, retick, shopEvent, shopWithAttempt, shownPickup, soldOf,
} from './helpers/shop.js'
import { PICKUP_TEXT_VERSION } from '../../supabase/functions/_shared/registration/shop.js'
import { SERVICE_REGULAMIN_VERSION } from '../../supabase/functions/_shared/registration/giftVouchers.js'

const OWNER = 'owner@zatyrani-test.local'
const DAY = 86_400_000
const SHIRT = 8000
const MUG = 3500

let owner, stopCapture
before(async () => {
  stopCapture = await startCapture()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor(OWNER)
})
after(async () => { if (stopCapture) await stopCapture() })

const variantsSeen = new Set()
afterEach(async () => {
  for (const id of variantsSeen) await assertStockInvariant(id)
  variantsSeen.clear()
})

async function shop() {
  const event = await shopEvent(owner)
  const M = (await makeProduct(event, { name: 'Koszulka', price: SHIRT, variants: [['M', 20]] })).variants.M
  const K = (await makeProduct(event, { name: 'Kubek', price: MUG, variants: [['Kubek', 20]] })).variants.Kubek
  for (const v of [M, K]) variantsSeen.add(v.id)
  return { event, M, K, items: [{ variantId: M.id, qty: 2 }, { variantId: K.id, qty: 1 }] }
}
async function deleteAccount(email, session) {
  const { error } = await db().from('auth_codes').insert({
    email, code_hash: crypto.createHash('sha256').update('123456').digest('hex'),
    purpose: 'delete_account', expires_at: new Date(Date.now() + 600_000).toISOString(),
  })
  assert.ifError(error)
  const r = await callFn('delete-my-account', session, { action: 'confirm', code: '123456' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
}
async function refundLine(lineId, grosze) {
  const r = await rpc('reserve_organizer_refund', {
    p_line_id: lineId, p_grosze: grosze, p_actor: await profileFor(OWNER), p_request_key: crypto.randomUUID(), p_registration_id: null,
  })
  assert.ifError(r.error)
  assert.ifError((await rpc('finish_organizer_refund', { p_refund_id: r.data.refundId, p_outcome: 'accepted' })).error)
}
const traces = async (orderId) => (await rows('order_acceptances', { order_id: orderId })).map((a) => [a.ip, a.user_agent])
const setOrder = async (id, values) => assert.ifError((await db().from('orders').update(values).eq('id', id)).error)
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString()

test('SH-53 export-my-data: the shop order, its products and both ticks; nobody else\'s', async () => {
  const s = await shop()
  const email = runnerEmail('shop-export')
  const { orderId } = await paidShop(s.event, { email, items: s.items })
  const other = await paidShop(s.event, { items: [{ variantId: s.K.id, qty: 1 }] })
  const [mug] = (await rows('order_lines', { order_id: orderId })).filter((l) => l.extra_variant_id === s.K.id)
  await refundLine(mug.id, 500)

  const r = await callFn('export-my-data', await sessionFor(email), {})
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const o = r.body.orders.find((x) => x.id === orderId)
  assert.deepEqual([o.kind, o.status, o.buyer_email, o.buyer_name, o.amounts.total, o.voucher, o.surcharge],
    ['shop', 'paid', email, 'Ola Leśna', 2 * SHIRT + MUG, null, null])
  assert.deepEqual([...o.shop.items].sort((a, b) => a.name.localeCompare(b.name)), [
    { name: 'Koszulka', variant: 'M', qty: 2, amount: 2 * SHIRT, refunded: 0 },
    { name: 'Kubek', variant: 'Kubek', qty: 1, amount: MUG, refunded: 500 },
  ])
  assert.equal(o.refunds.length, 1)
  const ticks = [...o.acceptances].sort((a, b) => a.kind.localeCompare(b.kind))
  assert.deepEqual(ticks.map((t) => [t.kind, t.text_version, t.ip, t.user_agent]), [
    ['pickup_only', PICKUP_TEXT_VERSION, '203.0.113.9', 'test'],
    ['service_regulamin', SERVICE_REGULAMIN_VERSION, '203.0.113.9', 'test'],
  ])
  assert.deepEqual(ticks[0].detail, await shownPickup(s.event.eventId))
  assert.ok(ticks.every((t) => t.accepted_at))
  assert.ok(!JSON.stringify(r.body).includes(other.orderId))
})

test('SH-54 delete-my-account: a paid order loses the name, the address and the ticks\' ip and browser; the rest stays', async () => {
  const s = await shop()
  const email = runnerEmail('shop-delete')
  const session = await sessionFor(email)
  const paid = await paidShop(s.event, { email, items: s.items })
  const lines = await rows('order_lines', { order_id: paid.orderId })
  const pending = await shopWithAttempt(s.event, { email, items: [{ variantId: s.M.id, qty: 1 }] })
  assert.equal(await soldOf(s.M.id), 3)
  await deleteAccount(email, session)

  const o = await orderOf(paid.orderId)
  assert.deepEqual([o.buyer_email, o.buyer_name, o.status, o.total, o.paid_transaction_id],
    [null, null, 'paid', 2 * SHIRT + MUG, paid.txn])
  const byId = (a, b) => a.id.localeCompare(b.id)
  assert.deepEqual((await rows('order_lines', { order_id: paid.orderId })).sort(byId), lines.sort(byId))
  assert.deepEqual(await traces(paid.orderId), [[null, null], [null, null]])
  const [tick] = (await rows('order_acceptances', { order_id: paid.orderId })).filter((a) => a.kind === 'pickup_only')
  assert.deepEqual(tick.detail, await shownPickup(s.event.eventId), 'the evidence of what was accepted stays')

  const gone = await orderOf(pending.orderId)
  assert.deepEqual([gone.status, gone.cancelled_reason, gone.buyer_email, gone.buyer_name], ['cancelled', 'account_deleted', null, null])
  assert.equal(await soldOf(s.M.id), 2, 'the unpaid pieces are back in stock')

  await setOrder(paid.orderId, { paid_at: new Date(Date.now() - 11 * 60_000).toISOString(), confirmation_sent_at: null })
  const claimed = await rpc('claim_shop_confirmations', { p_limit: 500 })
  assert.ifError(claimed.error)
  assert.ok(!(claimed.data ?? []).includes(paid.orderId))
  assert.equal((await messagesTo(email)).filter((m) => m.subject.startsWith('Odbiór')).length, 0)
})

test('SH-55 the purge: a buyer of an order unpaid or cancelled for 30 days goes; a newer and a paid one stay, also after the race', async () => {
  const s = await shop()
  const items = [{ variantId: s.K.id, qty: 1 }]
  const buy = async () => (await buyShop(s.event, { items, email: runnerEmail('shop-purge') })).orderId
  const [lapsed, recent, cancelled] = [await buy(), await buy(), await buy()]
  const paid = (await paidShop(s.event, { items })).orderId
  for (const id of [lapsed, recent]) await expireNow(id)
  assert.ifError((await rpc('cancel_order', { p_order_id: cancelled, p_reason: 'buyer_cancelled' })).error)
  await setOrder(lapsed, { expires_at: daysAgo(31) })
  await setOrder(recent, { expires_at: daysAgo(29) })
  await setOrder(cancelled, { cancelled_at: daysAgo(31) })
  await setSettings(s.event.eventId, { event_date: daysAgo(31).slice(0, 10) })

  for (const fn of ['purge_expired_registrations', 'purge_registration_contact_data']) assert.ifError((await rpc(fn)).error)
  for (const id of [lapsed, cancelled]) {
    const o = await orderOf(id)
    assert.deepEqual([o.buyer_email, o.buyer_name], [null, null])
    assert.deepEqual(await traces(id), [[null, null], [null, null]])
  }
  for (const id of [recent, paid]) {
    const o = await orderOf(id)
    assert.ok(o.buyer_email && o.buyer_name === 'Ola Leśna')
    assert.deepEqual(await traces(id), [['203.0.113.9', 'test'], ['203.0.113.9', 'test']])
  }
})

/** An unpaid order ticked for the first pickup, then for a second one with its (still open) payment. */
async function tickedTwice(s, email) {
  const o = await buyShop(s.event, { email, items: [{ variantId: s.K.id, qty: 1 }] })
  const first = await shownPickup(s.event.eventId)
  await setSettings(s.event.eventId, { place_details: `Hala ${o.orderId}` })
  const txn = newTxn()
  assert.ifError((await rpc('add_payment_attempt', { p_order_id: o.orderId, p_txn: txn, p_grosze: o.total, p_tick: await retick(s.event.eventId) })).error)
  return { ...o, txn, details: [first, await shownPickup(s.event.eventId)] }
}

test('SH-141 two pickup ticks: both are exported, both lose the ip and the browser on deletion and in the purge, and both stay as evidence', async () => {
  const s = await shop()
  const email = runnerEmail('shop-two-ticks')
  const session = await sessionFor(email)
  const paid = await tickedTwice(s, email)
  assert.equal((await confirmOk(paid.orderId, paid.txn, paid.total)).outcome, 'shop_paid')
  const r = await callFn('export-my-data', session, {})
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const ticks = r.body.orders.find((x) => x.id === paid.orderId).acceptances.filter((t) => t.kind === 'pickup_only')
  assert.deepEqual(ticks.map((t) => [t.detail, t.ip, t.user_agent]), [
    [paid.details[0], '203.0.113.9', 'test'], [paid.details[1], '203.0.113.77', 'second browser'],
  ])
  await deleteAccount(email, session)
  assert.deepEqual(await traces(paid.orderId), Array(3).fill([null, null]))
  assert.deepEqual((await pickupTicks(paid.orderId)).map((t) => t.detail), paid.details)

  const lapsed = await tickedTwice(s, runnerEmail('shop-two-purge'))
  await expireNow(lapsed.orderId)
  await setOrder(lapsed.orderId, { expires_at: daysAgo(31) })
  assert.ifError((await rpc('purge_expired_registrations')).error)
  assert.deepEqual(await traces(lapsed.orderId), Array(3).fill([null, null]))
  assert.deepEqual((await pickupTicks(lapsed.orderId)).map((t) => t.detail), lapsed.details)
})

test('SH-56 my-registrations: shop orders are `purchases`, never an event with entries; unpaid and paid, never expired or a stranger\'s', async () => {
  const s = await shop()
  const email = runnerEmail('shop-mine')
  const session = await sessionFor(email)
  const paid = await paidShop(s.event, { email, items: s.items })
  const pending = await buyShop(s.event, { email, items: [{ variantId: s.K.id, qty: 1 }] })
  const expired = await buyShop(s.event, { email, items: [{ variantId: s.K.id, qty: 1 }] })
  await expireNow(expired.orderId)
  const rs = await one('registration_settings', { event_id: s.event.eventId })
  const read = async (as = session) => {
    const r = await callFn('my-registrations', as, {})
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.deepEqual(r.body.data, [])
    return r.body.purchases
  }

  const list = await read()
  assert.deepEqual(list.map((p) => [p.orderId, p.status]).sort(), [[paid.orderId, 'paid'], [pending.orderId, 'pending']].sort())
  const p = list.find((x) => x.orderId === paid.orderId)
  const lines = await rows('order_lines', { order_id: paid.orderId })
  const lineOf = (v) => lines.find((l) => l.extra_variant_id === v.id).id
  assert.deepEqual(p.event, { id: s.event.eventId, slug: rs.slug, name: rs.name, date: rs.event_date })
  assert.deepEqual(p.items, [
    { lineId: lineOf(s.M), name: 'Koszulka', variant: 'M', qty: 2, amount: 2 * SHIRT, refunded: 0, withdrawnAt: null },
    { lineId: lineOf(s.K), name: 'Kubek', variant: 'Kubek', qty: 1, amount: MUG, refunded: 0, withdrawnAt: null },
  ])
  assert.deepEqual([p.total, p.refunded, p.pickup], [2 * SHIRT + MUG, 0, await shownPickup(s.event.eventId)])

  await refundLine(lineOf(s.M), 2 * SHIRT)
  await refundLine(lineOf(s.K), MUG)
  const back = (await read()).find((x) => x.orderId === paid.orderId)
  assert.deepEqual([back.status, back.refunded], ['refunded', 2 * SHIRT + MUG])
  assert.deepEqual(await read(await sessionFor(runnerEmail('shop-stranger'))), [])
})
