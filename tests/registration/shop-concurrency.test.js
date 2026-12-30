// Extras shop, task 3: shop orders racing runners, each other, the expiry job and late payments for the
// same stock. Every call runs on its own PostgREST connection at the same time. Invariants: `sold` is the
// qty on pending and paid orders and never passes the stock; every refusal is the named one, never a
// CHECK violation or a deadlock. LOCAL stack only.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { localEnv, sessionFor } from './helpers/stack.js'
import { acceptAgreement } from './helpers/registrationFixtures.js'
import { confirm, newTxn, orderOf, rows, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import { adult, groupMeta, isDeadlock, orderGroup } from './helpers/groups.js'
import { lockProbe } from './helpers/giftVouchers.js'
import { assertStockInvariant, buyShop, expiredFor, makeProduct, shopArgs, shopEvent, shopWithAttempt, shownPickup, soldOf } from './helpers/shop.js'

const ROUNDS = 20
let event
before(async () => {
  await acceptAgreement('zatyrani-test')
  event = await shopEvent(await sessionFor('owner@zatyrani-test.local'))
})

const jitter = (fn) => new Promise((resolve) => setTimeout(resolve, Math.random() * 12)).then(fn)
function outcomes(rs) {
  assert.deepEqual(rs.filter(isDeadlock).map((r) => r.error.message), [], 'no deadlock')
  assert.deepEqual(rs.filter((r) => r.error?.code === '23514').map((r) => r.error.message), [], 'no CHECK violation')
  return { ok: rs.filter((r) => !r.error), errors: rs.filter((r) => r.error).map((r) => r.error.message) }
}

test(`SH-30 one piece left, ${ROUNDS} rounds: two shop buyers and a runner at once → exactly one gets it`, async () => {
  const [cat] = event.categoryIds
  const meta = await groupMeta(event.eventId)
  const won = { shop: 0, runner: 0 }
  for (let round = 0; round < ROUNDS; round++) {
    // Two variants with one piece each, named in opposite orders: the claims must not meet crosswise.
    const { variants: { M, L } } = await makeProduct(event, { variants: [['M', 1], ['L', 1]] })
    const cart = [{ variantId: M.id, qty: 1 }, { variantId: L.id, qty: 1 }]
    const reversed = [...cart].reverse()
    const [a, b] = await Promise.all([shopArgs(event, { items: cart }), shopArgs(event, { items: reversed })])
    const runner = { ...adult(cat, 'self', runnerEmail('race')), extras: reversed }
    const rs = await Promise.all([
      jitter(() => rpc('create_shop_order', a)),
      jitter(() => rpc('create_shop_order', b)),
      jitter(() => orderGroup(event, [runner], { displayed: event.prices[cat] + 2 * 4500, meta })),
    ])
    const { ok, errors } = outcomes(rs)
    assert.equal(ok.length, 1, `round ${round}: ${JSON.stringify(errors)}`)
    assert.ok(errors.every((e) => e === 'extra_sold_out' || e === 'extra_sold_out:0'), JSON.stringify(errors))
    won[rs[2].error ? 'shop' : 'runner'] += 1
    for (const v of [M, L]) {
      assert.equal(await soldOf(v.id), 1)
      await assertStockInvariant(v.id)
    }
  }
  console.log(`SH-30: ${JSON.stringify(won)}`)
})

test(`SH-31 ${ROUNDS} rounds: two late payments and a new buyer for the last piece → one gets it, the others' money goes back in full`, async () => {
  let kept = 0
  for (let round = 0; round < ROUNDS; round++) {
    const { variants: { M } } = await makeProduct(event, { variants: [['M', 1]] })
    const items = [{ variantId: M.id, qty: 1 }]
    const late = []
    for (let i = 0; i < 2; i++) {
      const o = await shopWithAttempt(event, { items })
      await expiredFor(o.orderId, i === 0 ? 2 : 30)
      await rpc('expire_orders', {})
      late.push(o)
    }
    const fresh = await shopArgs(event, { items })
    const rs = await Promise.all([
      ...late.map((o) => jitter(() => confirm(o.orderId, o.txn, o.total))),
      jitter(() => rpc('create_shop_order', fresh)),
    ])
    outcomes(rs)
    const paid = rs.slice(0, 2).map((r) => { assert.equal(r.error, null, r.error?.message); return r.data })
    const winners = paid.filter((p) => p.outcome === 'shop_paid').length + (rs[2].error ? 0 : 1)
    assert.equal(winners, 1, JSON.stringify(rs))
    if (rs[2].error) kept += 1
    for (const [i, p] of paid.entries()) {
      const refunds = await rows('refunds', { order_id: late[i].orderId })
      const { status } = await orderOf(late[i].orderId)
      if (p.outcome === 'shop_paid') assert.deepEqual([status, refunds.length], ['paid', 0])
      else assert.deepEqual([p.refund.reason, status, refunds.map((f) => f.amount)], ['stock', 'expired', [late[i].total]])
    }
    await assertStockInvariant(M.id)
  }
  console.log(`SH-31: a late payment won ${kept} of ${ROUNDS}`)
})

test(`SH-32 ${ROUNDS} rounds: the payment, the expiry job and a cancel of one order at once → paid with its stock, or refunded without it`, async () => {
  const seen = {}
  for (let round = 0; round < ROUNDS; round++) {
    const { variants: { M } } = await makeProduct(event, { variants: [['M', 3]] })
    const o = await shopWithAttempt(event, { items: [{ variantId: M.id, qty: 2 }] })
    await expiredFor(o.orderId, 1)
    const rs = await Promise.all([
      jitter(() => confirm(o.orderId, o.txn, o.total)),
      jitter(() => rpc('expire_orders', {})),
      jitter(() => rpc('cancel_order', { p_order_id: o.orderId, p_reason: 'buyer_cancelled' })),
    ])
    assert.deepEqual(outcomes(rs).errors, [])
    const { outcome } = rs[0].data
    seen[outcome] = (seen[outcome] ?? 0) + 1
    const { status } = await orderOf(o.orderId)
    const refunds = (await rows('refunds', { order_id: o.orderId })).map((f) => [f.kind, f.reason, f.amount])
    if (outcome === 'shop_paid') assert.deepEqual([status, refunds], ['paid', []])
    else assert.deepEqual([outcome, status, refunds], ['late_refund', 'cancelled', [['automatic', 'cancelled', o.total]]])
    assert.equal(await soldOf(M.id), status === 'paid' ? 2 : 0)
    await assertStockInvariant(M.id)
  }
  console.log(`SH-32: ${JSON.stringify(seen)}`)
})

test('SH-33 one buyer, six orders at once → two, the rest too_many_pending', async () => {
  const { variants: { M } } = await makeProduct(event, { variants: [['M', 50]] })
  const args = await shopArgs(event, { items: [{ variantId: M.id, qty: 1 }] })
  const { ok, errors } = outcomes(await Promise.all(Array.from({ length: 6 }, () => rpc('create_shop_order', args))))
  assert.equal(ok.length, 2)
  assert.deepEqual([...new Set(errors)], ['too_many_pending'])
  assert.equal(await soldOf(M.id), 2)
})

test('SH-137 the club changes the pickup while the buyer clicks „Zapłać”: the payment waits for the change and is refused', async () => {
  const { variants: { M } } = await makeProduct(event, { variants: [['M', 5]] })
  const o = await buyShop(event, { items: [{ variantId: M.id, qty: 1 }] })
  const old = await shownPickup(event.eventId)
  const sql = postgres(localEnv().dbUrl, { max: 2, onnotice: () => {} })
  const club = await sql.reserve()
  try {
    await club`BEGIN`
    await club`UPDATE public.registration_settings SET place_details = 'Hala' WHERE event_id = ${event.eventId}`
    const [{ pid }] = await club`SELECT pg_backend_pid() AS pid`
    const paying = rpc('add_payment_attempt', { p_order_id: o.orderId, p_txn: newTxn(), p_grosze: o.total }).then((r) => r)
    let waits = false
    for (let i = 0; i < 400 && !waits; i++) {
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid}::int = ANY (pg_blocking_pids(pid))`
      waits = n > 0
      if (!waits) await new Promise((r) => setTimeout(r, 25))
    }
    await club`COMMIT`
    const { error } = await paying
    assert.ok(waits, 'the payment waited for the club')
    assert.equal(error?.message, 'pickup_changed')
    const now = await shownPickup(event.eventId)
    assert.notDeepEqual(now, old)
    assert.deepEqual(JSON.parse(error.details), now)
    assert.equal((await rows('payment_attempts', { order_id: o.orderId })).length, 0)
  } finally {
    club.release()
    await sql.end()
    await setSettings(event.eventId, { place_details: null })
  }
  await assertStockInvariant(M.id)
})

test('SH-34 lock order: a new order and a late payment both wait on the settings before they take a variant', async () => {
  const { variants: { M } } = await makeProduct(event, { variants: [['M', 5]] })
  const items = [{ variantId: M.id, qty: 1 }]
  const settings = (tx) => tx`SELECT 1 FROM public.registration_settings WHERE event_id = ${event.eventId} FOR UPDATE`
  const variant = (tx) => tx`SELECT 1 FROM public.extra_variants WHERE id = ${M.id} FOR UPDATE NOWAIT`
  const args = await shopArgs(event, { items })
  const created = await lockProbe({ hold: settings, call: () => rpc('create_shop_order', args), probe: variant })
  assert.deepEqual([created.free, created.result.error], [true, null])

  const o = await shopWithAttempt(event, { items })
  await expiredFor(o.orderId, 10)
  const paid = await lockProbe({ hold: settings, call: () => confirm(o.orderId, o.txn, o.total), probe: variant })
  assert.deepEqual([paid.free, paid.result.data?.outcome], [true, 'shop_paid'])
  await buyShop(event, { items })
  await assertStockInvariant(M.id)
})
