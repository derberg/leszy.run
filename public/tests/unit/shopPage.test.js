// The shop page (/events/<slug>/sklep) as pure functions: what is on sale, the cart, the pickup's wording,
// the order's body and where a refusal is shown.
import { it } from 'node:test'
import assert from 'node:assert/strict'
import {
  addRow, changeRow, hoursLabel, pickupView, shopFailure, shopOpen, shopOrderBody, shopPageModel, shopPath, shopSells,
} from '../../src/lib/shopPage.js'
import { SHOP_ORDER_REFUSALS } from '../../../supabase/functions/_shared/registration/shop.js'

const ids = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const variant = (n, label, left) => ({ id: ids(n), label, left })
const PICKUP = {
  place: 'Gliwice, Las Łabędzki', date: '2027-04-18',
  hours: [{ date: '2027-04-17', from: '17:00', to: '20:00', note: null }, { date: '2027-04-18', from: '07:00', to: '09:30', note: 'namiot przy starcie' }],
}
const shirt = (over = {}) => ({
  id: 'x1', name: 'Koszulka 2027', price: 8000, orderUntil: '2027-04-01', shopEnabled: true, description: 'Bawełna.', imageUrl: 'https://x/k.png',
  producer: { name: 'Szwalnia' }, variants: [variant(1, 'S', 0), variant(2, 'M', 3), variant(3, 'L', 50)], ...over,
})
const mug = (over = {}) => ({ id: 'x2', name: 'Kubek', price: 3500, orderUntil: '2027-04-01', shopEnabled: true, variants: [variant(4, 'Kubek', 5)], ...over })
const raw = (over = {}) => ({ slug: 'niebokros-2027', name: 'Niebokros 2027', extras: [shirt(), mug()], shopPickup: PICKUP, ...over })
const NOW = new Date('2027-01-11T22:30:00Z')
const model = (picks = {}, r = raw()) => shopPageModel(r, picks, NOW)

it('SH-83 open only with a pickup and a product on sale until its last Warsaw day', () => {
  assert.equal(shopPath('a-b'), '/events/a-b/sklep')
  assert.equal(shopOpen(raw(), NOW), true)
  assert.equal(shopOpen(raw({ shopPickup: null }), NOW), false)
  assert.equal(shopOpen(raw({ extras: [shirt({ shopEnabled: false })] }), NOW), false)
  assert.equal(shopOpen(raw({ extras: [] }), NOW), false)
  assert.equal(shopOpen(raw(), new Date('2027-04-01T21:59:00Z')), true)
  assert.equal(shopOpen(raw(), new Date('2027-04-01T22:01:00Z')), false)
  assert.equal(shopOpen(null, NOW), false)
})

it('SH-83 the race page links only to a shop with a piece left, though the shop still opens', () => {
  const gone = [shirt({ variants: [variant(1, 'S', 0)] }), mug({ variants: [variant(4, 'Kubek', 0)] })]
  assert.equal(shopSells(raw(), NOW), true)
  assert.equal(shopSells(raw({ extras: [gone[0], mug()] }), NOW), true)
  assert.equal(shopSells(raw({ extras: gone }), NOW), false)
  assert.equal(shopOpen(raw({ extras: gone }), NOW), true)
  // A piece left of what the shop does not sell is not the shop's.
  assert.equal(shopSells(raw({ extras: [gone[0], mug({ shopEnabled: false })] }), NOW), false)
  assert.equal(shopSells(raw({ shopPickup: null }), NOW), false)
})

it('SH-84 the pickup in plain Polish: the place, each day with its hours, and the tick', () => {
  assert.equal(hoursLabel(PICKUP.hours[0]), 'sobota, 17 kwietnia 2027, 17:00–20:00')
  assert.deepEqual(pickupView(PICKUP), {
    place: 'Gliwice, Las Łabędzki',
    hours: ['sobota, 17 kwietnia 2027, 17:00–20:00', 'niedziela, 18 kwietnia 2027, 07:00–09:30 (namiot przy starcie)'],
    tick: 'Rozumiem, że zamówienie odbiorę tylko na miejscu (Gliwice, Las Łabędzki, 18.04.2027) i że nie będzie wysłane.',
  })
})

it('SH-85 an empty cart: the first variant left is offered, nothing is ordered', () => {
  const m = model()
  assert.equal(m.count, 0)
  assert.equal(m.total, 0)
  assert.deepEqual(m.items, [])
  const [x, y] = m.products
  assert.deepEqual(x.rows.map((r) => [r.variantId, r.qty, r.max]), [[ids(2), 0, 3]])
  assert.equal(x.single, false)
  assert.equal(x.canAdd, false)
  assert.equal(y.single, true)
  assert.equal(y.singleLabel, null)
  assert.equal(model({}, raw({ extras: [mug({ variants: [variant(4, 'Biały', 5)] })] })).products[0].singleLabel, 'Biały')
})

it('SH-85 two sizes of one product and a second product; the total is Σ price × pieces', () => {
  const picks = {}
  picks.x1 = changeRow(model(picks).products[0], 0, { qty: 2 })
  assert.equal(model(picks).products[0].canAdd, true)
  picks.x1 = addRow(model(picks).products[0])
  picks.x2 = changeRow(model(picks).products[1], 0, { qty: 1 })
  const m = model(picks)
  assert.deepEqual(m.items, [{ variantId: ids(2), qty: 2 }, { variantId: ids(3), qty: 1 }, { variantId: ids(4), qty: 1 }])
  assert.deepEqual(m.lines.map((l) => [l.label, l.qty, l.amountLabel]), [
    ['Koszulka 2027, M', 2, '160,00 zł'], ['Koszulka 2027, L', 1, '80,00 zł'], ['Kubek', 1, '35,00 zł']])
  assert.equal(m.total, 27500)
  assert.equal(m.count, 4)
  // Each size is on one row only, and S is sold out.
  assert.equal(m.products[0].canAdd, false)
  assert.deepEqual(m.products[0].rows[0].variants.map((v) => [v.label, v.soldOut, v.taken]), [['S', true, false], ['M', false, false], ['L', false, true]])
})

it('SH-85 never more than what is left, nor than 10 pieces; another size keeps the pieces it can', () => {
  const x = model().products[0]
  assert.equal(changeRow(x, 0, { qty: 9 })[0].qty, 3)
  const l = changeRow({ ...x, rows: [{ ...x.rows[0], variantId: ids(3), max: 10 }] }, 0, { qty: 99 })
  assert.equal(l[0].qty, 10)
  assert.equal(changeRow(x, 0, { qty: -1 })[0].qty, 0)
  const big = model({ x1: [{ variantId: ids(3), qty: 8 }] }).products[0]
  assert.deepEqual(changeRow(big, 0, { variantId: ids(2) }), [{ variantId: ids(2), qty: 3 }])
})

it('SH-86 stock gone since the choice: the row stays and says so; a product with nothing left leaves the cart', () => {
  const picks = { x1: [{ variantId: ids(3), qty: 4 }], x2: [{ variantId: ids(4), qty: 1 }] }
  const less = model(picks, raw({ extras: [shirt({ variants: [variant(2, 'M', 1), variant(3, 'L', 2)] }), mug()] }))
  assert.equal(less.products[0].rows[0].problem, 'Zostało tylko 2 szt.')
  assert.equal(less.problem, true)
  assert.equal(less.count, 5)
  const gone = model(picks, raw({ extras: [shirt({ variants: [variant(2, 'M', 1), variant(3, 'L', 0)] }), mug({ variants: [variant(4, 'Kubek', 0)] })] }))
  assert.equal(gone.products[0].rows[0].problem, 'Wyprzedane')
  assert.equal(gone.products[1].soldOut, true)
  assert.deepEqual(gone.items, [{ variantId: ids(3), qty: 4 }])
  assert.equal(gone.allSoldOut, false)
  assert.equal(model({}, raw({ extras: [mug({ variants: [variant(4, 'Kubek', 0)] })] })).allSoldOut, true)
})

it('SH-87 the order sends the pickup exactly as received, both ticks and the shown total, never a price', () => {
  const items = [{ variantId: ids(3), qty: 1 }]
  const body = shopOrderBody({ slug: 's-1', items, buyer: { firstName: ' Ola ', lastName: 'Leśna', email: ' Ola@Example.com ' }, pickup: PICKUP, total: 8000 })
  assert.deepEqual(body, {
    slug: 's-1', items, buyer: { firstName: 'Ola', lastName: 'Leśna', email: 'ola@example.com' },
    serviceRegulamin: true, pickupOnly: true, shownPickup: PICKUP, displayedTotal: 8000,
  })
  assert.equal(body.shownPickup, PICKUP)
  assert.equal(shopOrderBody({ slug: 's', items, buyer: {}, pickup: PICKUP, total: 1, code: '123456' }).code, '123456')
})

it('SH-87 a refusal: the new total or pickup, what to read again, and the step it belongs to', () => {
  const refusal = (code, extra = {}) => ({ status: SHOP_ORDER_REFUSALS[code][0], code, message: SHOP_ORDER_REFUSALS[code][1], ...extra })
  assert.deepEqual(shopFailure(refusal('price_changed', { total: 9000 })),
    { step: 'form', message: SHOP_ORDER_REFUSALS.price_changed[1], fields: {}, total: 9000, retick: true, reload: true })
  const moved = { ...PICKUP, place: 'Zabrze' }
  assert.deepEqual(shopFailure(refusal('pickup_changed', { pickup: moved }), { onCode: true }),
    { step: 'form', message: SHOP_ORDER_REFUSALS.pickup_changed[1], fields: {}, pickup: moved, retick: true })
  for (const code of ['extra_sold_out', 'extra_unavailable', 'shop_closed']) {
    assert.deepEqual(shopFailure(refusal(code)), { step: 'form', message: SHOP_ORDER_REFUSALS[code][1], fields: {}, reload: true })
  }
  assert.deepEqual(shopFailure(refusal('too_many_pending')).myOrders, true)
  assert.equal(shopFailure({ status: 401, code: 'code_required', message: 'x' }).step, 'code')
  assert.equal(shopFailure({ status: 401, message: 'Zły kod.' }, { onCode: true }).step, 'code')
  assert.deepEqual(shopFailure({ status: 403, code: 'email_retired', message: 'r' }).fields, { email: 'r' })
  assert.deepEqual(shopFailure({ status: 422, code: 'fields', message: 'p', fields: { firstName: 'f' } }).fields, { firstName: 'f' })
  // The answer was lost, so the order may have been made: „Moje zapisy” is where it can be paid.
  for (const onCode of [false, true]) {
    assert.deepEqual(shopFailure({}, { onCode }), {
      step: onCode ? 'code' : 'form', message: 'Nie udało się połączyć. Zamówienie mogło już powstać. Sprawdź to, zanim spróbujesz ponownie:', fields: {}, myOrders: true,
    })
  }
  // The server's 404 and 500 answer in English.
  assert.equal(shopFailure({ status: 404, message: 'Not found' }).message, 'Nie znaleźliśmy tego sklepiku. Odśwież stronę.')
  assert.equal(shopFailure({ status: 500, message: 'Internal server error' }).message, 'Coś poszło nie tak. Spróbuj ponownie.')
})
