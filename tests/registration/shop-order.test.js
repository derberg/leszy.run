// Extras shop („Sklepik”), task 3: a shop order in the database. create_shop_order, its payment
// (confirm_order's shop branch, registration_confirm_shop), expiry, cancelling, and the functions that
// read orders of every kind. LOCAL stack only; every event and address is random.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import postgres from 'postgres'
import { localEnv, sessionFor } from './helpers/stack.js'
import { acceptAgreement, createPublishedFreeEvent, createPublishedPaidEvent, makeClub } from './helpers/registrationFixtures.js'
import {
  attemptFor, confirm, confirmOk, db, expireNow, minutesFromNow, newTxn, one, orderOf, orderOk, profileFor, rand, rows, rpc, runnerEmail, setSettings,
} from './helpers/orders.js'
import { warsawDay } from './helpers/cart.js'
import {
  assertStockInvariant, buyShop, createShopOrder, expiredFor, makeProduct, paidShop, setExtra, shopArgs, shopEvent, shopWithAttempt,
  shownPickup, soldOf, pickupTicks, retick,
} from './helpers/shop.js'
import { warsawDayAfter } from '../../supabase/functions/_shared/registration/dates.js'
import { PICKUP_TEXT_VERSION, SHOP_ORDER_REFUSALS, validateShopCart } from '../../supabase/functions/_shared/registration/shop.js'
import { SERVICE_REGULAMIN_VERSION } from '../../supabase/functions/_shared/registration/giftVouchers.js'

const HOUR = 3_600_000
let owner, sqlClient
before(async () => {
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => { if (sqlClient) await sqlClient.end() })
const sql = () => (sqlClient ??= postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} }))

const variantsSeen = new Set()
afterEach(async () => {
  for (const id of variantsSeen) await assertStockInvariant(id)
  variantsSeen.clear()
})

/** A race with one product (sizes M and L) → { event, extra, M, L }. */
async function shop({ eventOpts, stock = 10, ...product } = {}) {
  const event = await shopEvent(owner, eventOpts)
  const { extra, variants: { M, L } } = await makeProduct(event, { price: 8000, variants: [['M', stock], ['L', stock]], ...product })
  variantsSeen.add(M.id).add(L.id)
  return { event, extra, M, L }
}
const piece = (variant, qty = 1) => [{ variantId: variant.id, qty }]
const near = (iso, ms, what) => assert.ok(Math.abs(new Date(iso).getTime() - ms) < 60_000, `${what}: ${iso}`)
async function refusedWith(event, opts, message) {
  const r = await createShopOrder(event, opts)
  assert.equal(r.error?.message, message)
  assert.ok(Object.hasOwn(SHOP_ORDER_REFUSALS, message.split(':')[0]), message)
}
async function noRunner(eventId) {
  for (const table of ['registrations', 'participants']) assert.equal((await rows(table, { event_id: eventId })).length, 0, table)
}
/** One full automatic refund, the order not paid. */
async function assertLateRefund(out, { orderId, total }, reason) {
  assert.equal(out.outcome, 'late_refund', JSON.stringify(out))
  assert.deepEqual([out.refund.reason, out.refund.grosze], [reason, total])
  assert.deepEqual((await rows('refunds', { order_id: orderId })).map((f) => [f.kind, f.reason, f.amount]), [['automatic', reason, total]])
  assert.notEqual((await orderOf(orderId)).status, 'paid')
}

// ---------------------------------------------------------------- buying

test('SH-20 a shop order holds its stock, stores its lines and both ticks, and is paid without a runner', async () => {
  const { event, M, L } = await shop()
  const mug = await makeProduct(event, { name: 'Kubek', price: 3500, variants: [['Kubek', 5]] })
  const K = mug.variants.Kubek
  variantsSeen.add(K.id)
  const email = runnerEmail('shop')
  const order = await buyShop(event, { email, items: [...piece(M, 2), ...piece(L), ...piece(K)] })
  assert.equal(order.total, 3 * 8000 + 3500)
  near(order.expiresAt, Date.now() + 24 * HOUR, 'the 24 h window')

  const o = await orderOf(order.orderId)
  assert.deepEqual([o.kind, o.status, o.entry_total, o.extras_total, o.donation, o.total, o.tier_id, o.buyer_email, o.buyer_name],
    ['shop', 'pending', 0, order.total, 0, order.total, null, email, 'Ola Leśna'])
  assert.equal(o.buyer_profile_id, await profileFor(email))
  const lines = await rows('order_lines', { order_id: o.id })
  assert.deepEqual(lines.map((l) => [l.kind, l.registration_id, l.extra_variant_id, l.qty, l.amount]).sort(),
    [['extra', null, M.id, 2, 16000], ['extra', null, L.id, 1, 8000], ['extra', null, K.id, 1, 3500]].sort())
  assert.deepEqual([await soldOf(M.id), await soldOf(L.id), await soldOf(K.id)], [2, 1, 1])

  const ticks = Object.fromEntries((await rows('order_acceptances', { order_id: o.id })).map((t) => [t.kind, t]))
  assert.deepEqual(Object.keys(ticks).sort(), ['pickup_only', 'service_regulamin'])
  const shown = await shownPickup(event.eventId)
  assert.ok(shown.place && shown.hours.length && shown.date)
  assert.deepEqual([ticks.pickup_only.text_version, ticks.pickup_only.detail], [PICKUP_TEXT_VERSION, shown])
  assert.deepEqual([ticks.service_regulamin.text_version, ticks.service_regulamin.detail], [SERVICE_REGULAMIN_VERSION, null])
  for (const t of Object.values(ticks)) assert.deepEqual([t.ip, t.user_agent], ['203.0.113.9', 'test'])

  const { txn } = await attemptFor(o.id, order.total)
  const out = await confirmOk(o.id, txn, order.total)
  assert.deepEqual(out, { outcome: 'shop_paid', orderId: o.id })
  const paid = await orderOf(o.id)
  assert.deepEqual([paid.status, paid.paid_transaction_id], ['paid', txn])
  assert.ok(paid.paid_at)
  assert.equal(await soldOf(M.id), 2, 'paying claims nothing twice')
  await noRunner(event.eventId)
})

test('SH-21 the buyer must be an account, and the address its own', async () => {
  const { event, M } = await shop()
  await refusedWith(event, { items: piece(M), profileId: null }, 'session_required')
  await refusedWith(event, { items: piece(M), profileId: crypto.randomUUID() }, 'session_required')
  await refusedWith(event, { items: piece(M), sendEmail: runnerEmail('else') }, 'invalid_buyer_email')
  assert.equal((await createShopOrder(event, { items: piece(M), sendEmail: null })).error, null)
})

test('SH-21 the shop is closed: a draft, an unpublished event, a disabled club, no pickup place; an unknown event is not found', async () => {
  const { event, M } = await shop()
  const shown = await shownPickup(event.eventId)
  const opts = { items: piece(M), meta: { shownPickup: shown } }
  await refusedWith({ eventId: crypto.randomUUID() }, opts, 'not_found')
  const draft = await createPublishedFreeEvent(owner, { publish: false })
  await refusedWith(draft, opts, 'shop_closed')

  await setSettings(event.eventId, { state: 'closed' })
  await refusedWith(event, opts, 'shop_closed')
  await setSettings(event.eventId, { state: 'published', office_same_as_event: false, office_address: null })
  await refusedWith(event, opts, 'shop_closed')
  await setSettings(event.eventId, { office_same_as_event: true })
  assert.equal((await createShopOrder(event, opts)).error, null, 'open again')

  const slug = `shop-off-${rand()}`
  const club = await makeClub({ slug })
  const theirs = await shopEvent(await sessionFor(club.ownerEmail), { clubSlug: slug })
  const { variants } = await makeProduct(theirs, { variants: [['M', 3]] })
  variantsSeen.add(variants.M.id)
  assert.equal((await createShopOrder(theirs, { items: piece(variants.M) })).error, null)
  await makeClub({ slug, enabled: false })
  await refusedWith(theirs, { items: piece(variants.M) }, 'shop_closed')
})

test('SH-21 create_shop_order refuses every cart validateShopCart refuses, with nothing written', async () => {
  const { event, M, L } = await shop()
  const id = M.id
  const carts = [
    null, {}, [], 'x', [null], [1], [{}], [{ variantId: id }], [{ variantId: id, qty: 0 }], [{ variantId: id, qty: 11 }],
    [{ variantId: id, qty: 1.5 }], [{ variantId: id, qty: '1' }], [{ variantId: id, qty: -1 }], [{ variantId: 'x', qty: 1 }],
    [{ variantId: 5, qty: 1 }], [{ variantId: id, qty: 1e12 }],
    [{ variantId: id, qty: 1 }, { variantId: id.toUpperCase(), qty: 1 }],
    Array.from({ length: 21 }, () => ({ variantId: crypto.randomUUID(), qty: 1 })),
  ]
  for (const items of carts) {
    assert.ok(validateShopCart(items).error, `JS accepts ${JSON.stringify(items)}`)
    await refusedWith(event, { items, displayedTotal: 8000 }, 'invalid_cart')
  }
  assert.equal((await rows('orders', { event_id: event.eventId })).length, 0)
  const good = [{ variantId: id.toUpperCase(), qty: 10 }, { variantId: L.id, qty: 1, price: 1 }]
  assert.ok(validateShopCart(good).value)
  assert.equal((await createShopOrder(event, { items: good, displayedTotal: 11 * 8000 })).error, null)
})

test('SH-21 a cart above 99 999 999 grosze is refused with nothing written; the largest one below it passes', async () => {
  const { event, extra, M } = await shop()
  await setExtra(extra.id, { price: 10_000_000 })
  await refusedWith(event, { items: piece(M, 10) }, 'invalid_cart')
  assert.equal((await rows('orders', { event_id: event.eventId })).length, 0)
  assert.equal(await soldOf(M.id), 0)
  await setExtra(extra.id, { price: 9_999_999 })
  assert.equal((await buyShop(event, { items: piece(M, 10) })).total, 99_999_990)
})

test('SH-21 a product off the shop, past „Zamówienia do”, of another race or unknown is unavailable; an entry limit does not matter', async () => {
  const { event, extra, M } = await shop({ orderUntil: warsawDay(0) })
  const other = await shop()
  assert.equal((await createShopOrder(event, { items: piece(M) })).error, null, '„Zamówienia do” today still sells')
  await refusedWith(event, { items: [...piece(M), ...piece(other.M)] }, 'extra_unavailable')
  await refusedWith(event, { items: [{ variantId: crypto.randomUUID(), qty: 1 }], displayedTotal: 1 }, 'extra_unavailable')

  await setExtra(extra.id, { order_until: warsawDay(-1) })
  await refusedWith(event, { items: piece(M), meta: { shownPickup: await shownPickup(other.event.eventId) } }, 'extra_unavailable')
  await setExtra(extra.id, { order_until: event.eventDate, shop_enabled: false })
  await refusedWith(event, { items: piece(M), meta: { shownPickup: null } }, 'extra_unavailable')

  const { variants } = await makeProduct(event, { name: 'Buff', categoryIds: [event.categoryIds[0]] })
  variantsSeen.add(variants.M.id)
  assert.equal((await createShopOrder(event, { items: piece(variants.M) })).error, null)
})

test('SH-21 sold out rolls the whole cart back; a changed price or pickup claims nothing', async () => {
  const { event, extra, M, L } = await shop({ stock: 2 })
  await refusedWith(event, { items: [...piece(M), ...piece(L, 3)] }, 'extra_sold_out')
  await refusedWith(event, { items: [...piece(M, 3), ...piece(L)] }, 'extra_sold_out')

  await refusedWith(event, { items: piece(M), displayedTotal: 7999 }, 'price_changed:8000')
  const shown = await shownPickup(event.eventId)
  await setExtra(extra.id, { price: 9000 })
  await refusedWith(event, { items: piece(M, 2), displayedTotal: 16000 }, 'price_changed:18000')

  for (const shownPickup of [
    null, {}, { ...shown, place: 'Gdzie indziej' }, { ...shown, date: '2020-01-01' }, { ...shown, hours: [] },
    { ...shown, hours: [{ ...shown.hours[0], from: '16:00' }] },
  ]) await refusedWith(event, { items: piece(M), meta: { shownPickup } }, 'pickup_changed')
  await setSettings(event.eventId, { place_details: 'Nowa hala' })
  await refusedWith(event, { items: piece(M), meta: { shownPickup: shown } }, 'pickup_changed')
  assert.equal((await rows('orders', { event_id: event.eventId })).length, 0)
  assert.deepEqual([await soldOf(M.id), await soldOf(L.id)], [0, 0])
  assert.equal((await createShopOrder(event, { items: piece(M) })).error, null, 'with the new price and place')
})

test('SH-21 at most two unpaid shop orders per buyer and race; paid, expired and other buyers\' orders do not count', async () => {
  const { event, M } = await shop()
  const email = runnerEmail('shop')
  const paid = await paidShop(event, { email, items: piece(M) })
  const first = await buyShop(event, { email, items: piece(M) })
  await buyShop(event, { email, items: piece(M) })
  await refusedWith(event, { email, items: piece(M) }, 'too_many_pending')
  assert.equal((await createShopOrder(event, { items: piece(M) })).error, null, 'another buyer')
  await expiredFor(first.orderId, 1)
  assert.equal((await createShopOrder(event, { email, items: piece(M) })).error, null, 'one of them lapsed')
  assert.equal((await orderOf(paid.orderId)).status, 'paid')
})

test('SH-22 the shop sells and takes payment before registration opens and after it closes; a full race does not matter', async () => {
  const { event, M } = await shop()
  const { error } = await db().from('competitions').update({ capacity: 1, taken: 1 }).eq('category_id', event.categoryIds[0])
  assert.equal(error, null)
  await setSettings(event.eventId, { opens_at: minutesFromNow(60), closes_at: minutesFromNow(600) })
  await paidShop(event, { items: piece(M) })
  await setSettings(event.eventId, { opens_at: minutesFromNow(-600), closes_at: minutesFromNow(-60) })
  const { orderId, total } = await paidShop(event, { items: piece(M) })
  assert.equal((await orderOf(orderId)).total, total)
  assert.equal(await soldOf(M.id), 2)
})

test('SH-23 an unpaid order lives 24 h, or to the end of the earliest „Zamówienia do” day of its cart', async () => {
  const { event, M } = await shop()
  const today = warsawDay(0)
  const tonight = await makeProduct(event, { name: 'Dziś', orderUntil: today, variants: [['M', 5]] })
  variantsSeen.add(tonight.variants.M.id)
  const both = await buyShop(event, { items: [...piece(M), ...piece(tonight.variants.M)] })
  assert.equal(new Date(both.expiresAt).getTime(), new Date(warsawDayAfter(today)).getTime())
  assert.equal(new Date((await orderOf(both.orderId)).expires_at).getTime(), new Date(both.expiresAt).getTime())
  near((await buyShop(event, { items: piece(M) })).expiresAt, Date.now() + 24 * HOUR, 'the other alone')
})

test('SH-24 expiring and cancelling an unpaid order give its stock back once', async () => {
  const { event, M } = await shop()
  const a = await buyShop(event, { items: piece(M, 2) })
  const email = runnerEmail('shop')
  const b = await buyShop(event, { email, items: piece(M, 3) })
  const c = await buyShop(event, { items: piece(M) })
  assert.equal(await soldOf(M.id), 6)
  await expireNow(a.orderId)
  assert.equal((await orderOf(a.orderId)).status, 'expired')
  assert.equal(await soldOf(M.id), 4)
  await rpc('expire_orders', {})
  assert.equal(await soldOf(M.id), 4, 'once')

  const buyer = await profileFor(email)
  assert.equal((await rpc('buyer_cancel_order', { p_order_id: b.orderId, p_profile_id: crypto.randomUUID() })).data, 'not_found')
  assert.equal((await rpc('buyer_cancel_order', { p_order_id: b.orderId, p_profile_id: buyer })).data, 'cancelled')
  assert.equal((await rpc('buyer_cancel_order', { p_order_id: b.orderId, p_profile_id: buyer })).data, 'cancelled_already')
  assert.equal(await soldOf(M.id), 1)
  assert.equal((await rpc('organizer_cancel_order', { p_order_id: c.orderId, p_actor: owner.profileId })).data, 'cancelled')
  assert.equal(await soldOf(M.id), 0)
})

// ---------------------------------------------------------------- paying

test('SH-25 the race unpublished, the club disabled, the product off, its date past and no pickup: a payment in time still counts', async () => {
  const slug = `shop-review-${rand()}`
  const club = await makeClub({ slug })
  const event = await shopEvent(await sessionFor(club.ownerEmail), { clubSlug: slug })
  const { extra, variants: { M } } = await makeProduct(event, { variants: [['M', 3]] })
  variantsSeen.add(M.id)
  const order = await buyShop(event, { items: piece(M) })
  const inGrace = await shopWithAttempt(event, { items: piece(M) })
  await setExtra(extra.id, { shop_enabled: false, order_until: warsawDay(-1) })
  await makeClub({ slug, enabled: false })
  await setSettings(event.eventId, { state: 'closed' })
  // The buyer may still start the payment, too, while there is a pickup.
  const { txn } = await attemptFor(order.orderId, order.total)
  await setSettings(event.eventId, { office_same_as_event: false, office_address: null })
  assert.equal((await confirmOk(order.orderId, txn, order.total)).outcome, 'shop_paid')
  await expiredFor(inGrace.orderId, 4)
  assert.equal((await confirmOk(inGrace.orderId, inGrace.txn, inGrace.total)).outcome, 'shop_paid', 'within the 5-minute grace')
  assert.equal(await soldOf(M.id), 2)
})

test('SH-25 within the grace after the expiry job: paid when the stock can still be had, else refunded in full', async () => {
  const { event, extra, M } = await shop({ stock: 2 })
  const a = await shopWithAttempt(event, { items: piece(M, 2) })
  const b = await shopWithAttempt(event, { items: piece(M, 2) }).catch((e) => e)
  assert.match(b.message, /extra_sold_out/)
  await expiredFor(a.orderId, 2)
  await rpc('expire_orders', {})
  assert.deepEqual([(await orderOf(a.orderId)).status, await soldOf(M.id)], ['expired', 0])
  await setExtra(extra.id, { shop_enabled: false })
  assert.equal((await confirmOk(a.orderId, a.txn, a.total)).outcome, 'shop_paid')
  assert.equal(await soldOf(M.id), 2, 're-claimed')

  await setExtra(extra.id, { shop_enabled: true })
  const second = await shop({ stock: 1 })
  const late = await shopWithAttempt(second.event, { items: [...piece(second.M), ...piece(second.L)] })
  await expiredFor(late.orderId, 2)
  await rpc('expire_orders', {})
  await paidShop(second.event, { items: piece(second.L) })
  await assertLateRefund(await confirmOk(late.orderId, late.txn, late.total), late, 'stock')
  assert.deepEqual([await soldOf(second.M.id), await soldOf(second.L.id)], [0, 1], 'all of the cart or none')
})

test('SH-26 later than the grace: honoured only while every product is still sold in the shop and in stock', async () => {
  const { event, extra, M, L } = await shop()
  const mug = await makeProduct(event, { name: 'Kubek', price: 3500, variants: [['K', 5]] })
  const K = mug.variants.K
  variantsSeen.add(K.id)
  const late = async (sweep) => {
    const o = await shopWithAttempt(event, { items: [...piece(M), ...piece(K)] })
    await expiredFor(o.orderId, 6)
    if (sweep) await rpc('expire_orders', {})
    return o
  }
  // Whether or not the expiry job already ran.
  for (const sweep of [true, false]) {
    const ok = await late(sweep)
    const sold = await soldOf(M.id)
    assert.equal((await confirmOk(ok.orderId, ok.txn, ok.total)).outcome, 'shop_paid')
    assert.equal(await soldOf(M.id), sweep ? sold + 1 : sold)

    for (const [change, back, reason] of [
      [() => setExtra(mug.extra.id, { shop_enabled: false }), () => setExtra(mug.extra.id, { shop_enabled: true }), 'unavailable'],
      [() => setExtra(mug.extra.id, { order_until: warsawDay(-1) }), () => setExtra(mug.extra.id, { order_until: event.eventDate }), 'closed'],
      [() => setSettings(event.eventId, { state: 'closed' }), () => setSettings(event.eventId, { state: 'published' }), 'unavailable'],
    ]) {
      const o = await late(sweep)
      await change()
      await assertLateRefund(await confirmOk(o.orderId, o.txn, o.total), o, reason)
      assert.equal((await orderOf(o.orderId)).status, sweep ? 'expired' : 'cancelled')
      assert.equal(await soldOf(M.id), sweep ? sold + 1 : sold, 'its stock is free')
      // The same notification again changes nothing.
      assert.equal((await confirmOk(o.orderId, o.txn, o.total)).outcome, 'already_handled')
      await back()
    }
  }
  const gone = await late(true)
  const { error } = await db().from('extra_variants').update({ stock: await soldOf(K.id) }).eq('id', K.id)
  assert.equal(error, null)
  await assertLateRefund(await confirmOk(gone.orderId, gone.txn, gone.total), gone, 'stock')
  assert.equal((await one('extras', { id: extra.id })).shop_enabled, true)
  assert.equal(await soldOf(L.id), 0)
})

test('SH-26 a late payment for a disabled club is refunded', async () => {
  const slug = `shop-late-${rand()}`
  const club = await makeClub({ slug })
  const event = await shopEvent(await sessionFor(club.ownerEmail), { clubSlug: slug })
  const { variants: { M } } = await makeProduct(event, { variants: [['M', 3]] })
  variantsSeen.add(M.id)
  const o = await shopWithAttempt(event, { items: piece(M) })
  await expiredFor(o.orderId, 6)
  await makeClub({ slug, enabled: false })
  await assertLateRefund(await confirmOk(o.orderId, o.txn, o.total), o, 'unavailable')
  assert.equal(await soldOf(M.id), 0)
})

test('SH-26 a payment on an expired order whose buyer is erased goes back in full once, in the grace too, and claims no stock', async () => {
  const { event, M } = await shop()
  for (const minutes of [2, 30]) {
    const o = await shopWithAttempt(event, { items: piece(M) })
    await expiredFor(o.orderId, minutes)
    await rpc('expire_orders', {})
    const { error } = await db().from('orders').update({ buyer_email: null, buyer_name: null }).eq('id', o.orderId)
    assert.equal(error, null)
    await assertLateRefund(await confirmOk(o.orderId, o.txn, o.total), o, 'unavailable')
    assert.equal((await confirmOk(o.orderId, o.txn, o.total)).outcome, 'already_handled')
    assert.equal((await rows('refunds', { order_id: o.orderId })).length, 1)
    assert.deepEqual([(await orderOf(o.orderId)).status, await soldOf(M.id)], ['expired', 0], `${minutes} min`)
  }
})

test('SH-146 a payment on a pending order whose buyer is erased (its cancel failed) goes back in full once and gives the stock back', async () => {
  const { event, M, L } = await shop()
  // Open, past its deadline within the grace, and later: the expiry job has not come to it.
  for (const minutes of [null, 2, 30]) {
    const o = await shopWithAttempt(event, { items: [...piece(M, 2), ...piece(L)] })
    if (minutes != null) await expiredFor(o.orderId, minutes)
    assert.ifError((await db().from('orders').update({ buyer_email: null, buyer_name: null }).eq('id', o.orderId)).error)
    assert.deepEqual([await soldOf(M.id), await soldOf(L.id)], [2, 1])
    await assertLateRefund(await confirmOk(o.orderId, o.txn, o.total), o, 'unavailable')
    const after = await orderOf(o.orderId)
    assert.deepEqual([after.status, after.cancelled_reason, after.paid_at], ['cancelled', 'unavailable', null], `${minutes} min`)
    assert.deepEqual([await soldOf(M.id), await soldOf(L.id)], [0, 0])
    assert.equal((await confirmOk(o.orderId, o.txn, o.total)).outcome, 'already_handled')
    await rpc('expire_orders', {})
    assert.equal((await rows('refunds', { order_id: o.orderId })).length, 1)
    assert.deepEqual([await soldOf(M.id), await soldOf(L.id)], [0, 0], 'given back once')
  }
})

test('SH-27 a second payment, a wrong amount, an unknown transaction and a cancelled order behave as for any order', async () => {
  const { event, M } = await shop()
  const o = await shopWithAttempt(event, { items: piece(M) })
  const second = await attemptFor(o.orderId, o.total)
  assert.equal((await confirmOk(o.orderId, newTxn(), o.total)).outcome, 'unknown_attempt')
  assert.equal((await confirmOk(o.orderId, o.txn, o.total - 1)).outcome, 'amount_mismatch')
  assert.equal((await orderOf(o.orderId)).status, 'pending')
  assert.equal((await rows('refunds', { order_id: o.orderId })).length, 0)
  assert.equal((await confirmOk(o.orderId, o.txn, o.total)).outcome, 'shop_paid')
  assert.equal((await confirmOk(o.orderId, o.txn, o.total)).outcome, 'already_confirmed')
  const out = await confirmOk(o.orderId, second.txn, o.total)
  assert.deepEqual([out.outcome, out.refund.grosze], ['double_payment', o.total])
  assert.equal((await confirmOk(o.orderId, second.txn, o.total)).outcome, 'already_handled')
  assert.equal((await rows('refunds', { order_id: o.orderId })).length, 1)
  assert.deepEqual([(await orderOf(o.orderId)).status, await soldOf(M.id)], ['paid', 1])

  const c = await shopWithAttempt(event, { items: piece(M) })
  await rpc('cancel_order', { p_order_id: c.orderId, p_reason: 'buyer_cancelled' })
  await assertLateRefund(await confirmOk(c.orderId, c.txn, c.total), c, 'cancelled')
  assert.equal(await soldOf(M.id), 1)
})

test('SH-27 no payment starts on an expired or cancelled shop order, or for another amount', async () => {
  const { event, M } = await shop()
  const o = await buyShop(event, { items: piece(M) })
  const attempt = (grosze) => rpc('add_payment_attempt', { p_order_id: o.orderId, p_txn: newTxn(), p_grosze: grosze })
  assert.equal((await attempt(o.total + 1)).error?.message, 'amount_mismatch')
  await expiredFor(o.orderId, 1)
  assert.equal((await attempt(o.total)).error?.message, 'not_payable')
  await rpc('cancel_order', { p_order_id: o.orderId, p_reason: 'buyer_cancelled' })
  assert.equal((await attempt(o.total)).error?.message, 'not_payable')
})

const payAgain = (o, tick, grosze = o.total) => rpc('add_payment_attempt', {
  p_order_id: o.orderId, p_txn: newTxn(), p_grosze: grosze, ...(tick === undefined ? {} : { p_tick: tick }),
})
const attemptsOf = async (o) => (await rows('payment_attempts', { order_id: o.orderId })).length

test('SH-135 the pickup changed after the order: no payment without a tick for the current one; that tick is added, the old one stays', async () => {
  const { event, M } = await shop()
  const o = await shopWithAttempt(event, { items: piece(M) })
  assert.equal((await payAgain(o)).error, null, 'an unchanged pickup asks nothing')
  assert.equal((await pickupTicks(o.orderId)).length, 1)
  const first = await shownPickup(event.eventId)

  const refused = async (tick, what) => {
    const before = [await attemptsOf(o), await pickupTicks(o.orderId)]
    const { error } = await payAgain(o, tick)
    assert.equal(error?.message, 'pickup_changed', what)
    assert.deepEqual(JSON.parse(error.details), await shownPickup(event.eventId), `${what}: the current pickup`)
    assert.deepEqual([await attemptsOf(o), await pickupTicks(o.orderId)], before, `${what}: nothing written`)
  }
  await setSettings(event.eventId, { place_details: 'Hala' })
  const second = await shownPickup(event.eventId)
  await refused(undefined, 'no tick')
  await refused(null, 'a null tick')
  await refused(await retick(event.eventId, { shownPickup: first }), 'the old pickup')
  for (const shownPickup of [null, undefined, {}, 'Hala', { ...second, hours: [] }]) await refused(await retick(event.eventId, { shownPickup }), `a wrong tick ${JSON.stringify(shownPickup)}`)

  // Two quick changes: the tick for the one in between is refused, too.
  await setSettings(event.eventId, { place_details: 'Szkoła' })
  await refused(await retick(event.eventId, { shownPickup: second }), 'the pickup in between')

  // A good tick is not stored when no payment opens.
  const tick = await retick(event.eventId)
  assert.equal((await payAgain(o, tick, o.total + 1)).error?.message, 'amount_mismatch')
  assert.equal((await pickupTicks(o.orderId)).length, 1)

  assert.equal((await payAgain(o, tick)).error, null)
  const [old, now, ...more] = await pickupTicks(o.orderId)
  assert.equal(more.length, 0)
  assert.deepEqual([old.detail, old.ip, old.user_agent], [first, '203.0.113.9', 'test'])
  assert.deepEqual([now.detail, now.text_version, now.ip, now.user_agent],
    [await shownPickup(event.eventId), PICKUP_TEXT_VERSION, '203.0.113.77', 'second browser'])
  assert.ok(now.accepted_at > old.accepted_at)

  // The newest tick counts from now on, and the same one is not stored twice.
  assert.equal((await payAgain(o)).error, null)
  assert.equal((await payAgain(o, tick)).error, null)
  assert.equal((await pickupTicks(o.orderId)).length, 2)
  // Back to the first place: what the buyer ticked last is another one.
  await setSettings(event.eventId, { place_details: null })
  await refused(undefined, 'back to the first pickup')
  assert.equal((await payAgain(o, await retick(event.eventId, { ip: 'not an ip', userAgent: 'x'.repeat(600) }))).error, null)
  const last = (await pickupTicks(o.orderId)).at(-1)
  assert.deepEqual([last.detail, last.ip, last.user_agent.length], [first, null, 500])
})

test('SH-136 the pickup removed: no payment starts, with a tick or without; one already open is honoured', async () => {
  const { event, M } = await shop()
  const o = await shopWithAttempt(event, { items: piece(M) })
  const ticked = await retick(event.eventId)
  await setSettings(event.eventId, { office_same_as_event: false, office_address: null })
  for (const tick of [undefined, ticked, { ...ticked, shownPickup: null }]) assert.equal((await payAgain(o, tick)).error?.message, 'pickup_missing')
  assert.deepEqual([await attemptsOf(o), (await pickupTicks(o.orderId)).length], [1, 1])
  assert.equal((await confirmOk(o.orderId, o.txn, o.total)).outcome, 'shop_paid')
  assert.equal((await payAgain(o)).error?.message, 'not_payable')
})

test('SH-136 an entry\'s payment knows no pickup: with a tick or without, nothing is checked or stored', async () => {
  const event = await createPublishedPaidEvent(owner)
  assert.equal(await shownPickup(event.eventId), null)
  const o = await orderOk(event)
  for (const tick of [undefined, { shownPickup: { place: 'X' }, textVersion: 'v', ip: null, userAgent: null }]) assert.equal((await payAgain(o, tick)).error, null)
  assert.equal(await attemptsOf(o), 2)
  assert.equal((await rows('order_acceptances', { order_id: o.orderId })).length, 0)
})

// ---------------------------------------------------------------- the functions that read every order

test('SH-28 a shop order is never marked paid offline nor extended', async () => {
  const { event, M } = await shop()
  const o = await buyShop(event, { items: piece(M) })
  const offline = await rpc('organizer_mark_paid_offline', { p_order_id: o.orderId, p_actor: owner.profileId, p_note: 'gotówka' })
  assert.equal(offline.error?.message, 'shop_order')
  const extended = await rpc('extend_order_window', { p_order_id: o.orderId, p_until: minutesFromNow(60 * 48), p_actor: owner.profileId })
  assert.equal(extended.error?.message, 'shop_order')
  const after_ = await orderOf(o.orderId)
  assert.deepEqual([after_.status, new Date(after_.expires_at).getTime()], ['pending', new Date(o.expiresAt).getTime()])
})

test('SH-28 a sold product keeps its price and stays, an unpaid order counting; the switch and „Zamówienia do” stay free', async () => {
  const { event, extra, M, L } = await shop()
  const lock = async (over, variants = [M, L]) => {
    const item = {
      id: extra.id, name: extra.name, price: 8000, order_until: event.eventDate, category_ids: [],
      variants: variants.map((v) => ({ id: v.id, label: v.label, stock: 10 })), ...over,
    }
    try {
      await sql()`select public.registration_check_locks(${event.eventId}, 'extras', ${sql().json({ items: [item] })})`
      return null
    } catch (e) { return e.message }
  }
  assert.equal(await lock({ price: 9000 }), null, 'nothing sold yet')
  const o = await buyShop(event, { items: piece(M, 2) })
  assert.equal(await lock({ price: 9000 }), 'extra_locked')
  assert.equal(await lock({}, [L]), 'extra_locked')
  assert.equal(await lock({ variants: [{ id: M.id, label: 'M', stock: 1 }] }), 'extra_locked')
  assert.equal(await lock({ shop_enabled: false, order_until: warsawDay(-1) }), null)
  await rpc('cancel_order', { p_order_id: o.orderId, p_reason: 'buyer_cancelled' })
  assert.equal(await lock({ price: 9000 }), null, 'free again')
})

test('SH-28 the jobs: a lost confirmation is claimed once and only as a shop order; no reminder, no „wygasło”, no orphan release', async () => {
  const { event, M } = await shop()
  const paid = await paidShop(event, { items: piece(M) })
  const erased = await paidShop(event, { items: piece(M) })
  const pending = await buyShop(event, { items: piece(M) })
  const lapsed = await buyShop(event, { items: piece(M) })
  await expiredFor(lapsed.orderId, 180)
  await rpc('expire_orders', {})
  const set = (id, values) => sql()`update public.orders set ${sql()(values)} where id = ${id}`
  const claim = async (fn, args = { p_limit: 1000 }) => {
    const { data, error } = await rpc(fn, args)
    assert.equal(error, null, `${fn}: ${error?.message}`)
    return data
  }
  assert.ok(!(await claim('claim_shop_confirmations')).includes(paid.orderId), 'paid just now')
  const old = new Date(Date.now() - 11 * 60_000).toISOString()
  await set(paid.orderId, { paid_at: old })
  await set(erased.orderId, { paid_at: old, buyer_email: null, buyer_name: null })
  await set(pending.orderId, { created_at: new Date(Date.now() - 26 * HOUR).toISOString(), expires_at: minutesFromNow(30) })
  for (const fn of ['claim_confirmation_resends', 'claim_voucher_confirmations', 'claim_surcharge_confirmations',
    'claim_payment_reminders', 'claim_surcharge_reminders', 'claim_expired_notices', 'claim_surcharge_expired_notices']) {
    const got = await claim(fn)
    for (const id of [paid, erased, pending, lapsed].map((x) => x.orderId)) assert.ok(!got.includes(id), fn)
  }
  await claim('release_orphan_orders', {})
  assert.equal((await orderOf(pending.orderId)).status, 'pending', 'it may be paid from the order page until it expires')

  const got = await claim('claim_shop_confirmations')
  assert.ok(got.includes(paid.orderId))
  assert.ok(!got.includes(erased.orderId), 'a deleted account gets no e-mail')
  assert.ok((await orderOf(paid.orderId)).confirmation_sent_at)
  assert.ok(!(await claim('claim_shop_confirmations')).includes(paid.orderId), 'once')
})

test('SH-28 the 30-day purge clears an unpaid shop order\'s buyer and the ticks\' ip; a paid one keeps them', async () => {
  const { event, M } = await shop()
  const paid = await paidShop(event, { items: piece(M) })
  const lapsed = await buyShop(event, { items: piece(M) })
  await expiredFor(lapsed.orderId, 31 * 24 * 60)
  await rpc('expire_orders', {})
  assert.equal((await rpc('purge_expired_registrations', {})).error, null)
  const gone = await orderOf(lapsed.orderId)
  assert.deepEqual([gone.buyer_email, gone.buyer_name], [null, null])
  for (const t of await rows('order_acceptances', { order_id: lapsed.orderId })) assert.deepEqual([t.ip, t.user_agent], [null, null])
  assert.ok((await orderOf(paid.orderId)).buyer_email)
  for (const t of await rows('order_acceptances', { order_id: paid.orderId })) assert.ok(t.ip)
})

test('SH-28 an organizer refund of a shop line works without a registration, and puts nothing back in stock', async () => {
  const { event, M } = await shop()
  const o = await paidShop(event, { items: piece(M, 2) })
  const [line] = await rows('order_lines', { order_id: o.orderId })
  const reserved = await rpc('reserve_organizer_refund', {
    p_line_id: line.id, p_grosze: 8000, p_actor: owner.profileId, p_request_key: `shop-${rand()}`, p_registration_id: null,
  })
  assert.equal(reserved.error, null, reserved.error?.message)
  const done = await rpc('finish_organizer_refund', { p_refund_id: reserved.data.refundId, p_outcome: 'accepted' })
  assert.deepEqual([done.error, done.data?.settled, done.data?.cancelled], [null, 'settled', []])
  assert.equal((await one('order_lines', { id: line.id })).refunded, 8000)
  assert.deepEqual([(await orderOf(o.orderId)).status, await soldOf(M.id)], ['paid', 2])
})

test('SH-29 only the service role calls create_shop_order and claim_shop_confirmations; registration_confirm_shop is internal', async () => {
  const grants = await sql()`
    select p.proname, r.rolname, has_function_privilege(r.rolname, p.oid, 'execute') as ok
      from pg_proc p, pg_roles r
     where p.pronamespace = 'public'::regnamespace and r.rolname in ('anon', 'authenticated', 'service_role')
       and p.proname in ('create_shop_order', 'claim_shop_confirmations', 'registration_confirm_shop', 'confirm_order',
                         'add_payment_attempt', 'organizer_mark_paid_offline', 'extend_order_window', 'registration_check_shop_pickup')`
  assert.equal(grants.length, 24)
  for (const g of grants) {
    assert.equal(g.ok, g.rolname === 'service_role' && g.proname !== 'registration_confirm_shop', `${g.proname} ${g.rolname}`)
  }
  const { event, M } = await shop()
  const args = await shopArgs(event, { items: piece(M) })
  assert.equal((await confirm(crypto.randomUUID(), newTxn(), 1)).data.outcome, 'unknown_attempt')
  assert.equal((await rpc('create_shop_order', args)).error, null)
})
