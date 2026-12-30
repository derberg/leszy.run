// Extras shop, task 10: the order page's rules (lib/shopOrder.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { orderPickup, purchaseRow, shopEndedText, shopOrderItems, shopOrderState } from '../../src/lib/shopOrder.js'

const NOW = new Date('2027-04-01T10:00:00Z')
const SHIRT = { lineId: 'a', name: 'Koszulka 2027', variant: 'L', qty: 2, amount: 16000, refunded: 0 }
const MUG = { lineId: 'b', name: 'Kubek', variant: 'Kubek', qty: 1, amount: 3500, refunded: 0 }
const order = (over = {}, items = [SHIRT, MUG]) => ({
  kind: 'shop', status: 'paid', total: 19500, lateRefund: false, cancelledReason: null, expiresAt: '2027-04-01T12:00:00Z',
  // A second payment given back counts in amounts.refunded: the page never reads that.
  amounts: { total: 19500, refunded: 19500 }, shop: { items }, ...over,
})
const plain = (s) => s.replaceAll('\u00a0', ' ')

test('SH-99 the products: named once, with what is left to collect after refunds', () => {
  const list = shopOrderItems([
    SHIRT, { ...SHIRT, refunded: 8000 }, { ...SHIRT, refunded: 3000 }, { ...MUG, refunded: 3500 },
  ]).map((i) => [i.label, i.qty, i.left, i.gone, plain(i.amountLabel), i.refundedLabel && plain(i.refundedLabel)])
  assert.deepEqual(list, [
    ['Koszulka 2027, L', 2, 2, false, '160,00 zł', null],
    ['Koszulka 2027, L', 2, 1, false, '160,00 zł', '80,00 zł'],
    ['Koszulka 2027, L', 2, 2, false, '160,00 zł', '30,00 zł'],
    ['Kubek', 1, 0, true, '35,00 zł', '35,00 zł'],
  ])
})

test('SH-99 the state: a refund counts by the products, never by a second payment given back', () => {
  assert.deepEqual(shopOrderState(order(), NOW), { state: 'paid', refunded: 0 })
  assert.deepEqual(shopOrderState(order({}, [SHIRT, { ...MUG, refunded: 3500 }]), NOW), { state: 'paid', refunded: 3500 })
  assert.deepEqual(shopOrderState(order({}, [{ ...SHIRT, refunded: 16000 }, { ...MUG, refunded: 3500 }]), NOW), { state: 'refunded', refunded: 19500 })
  assert.equal(shopOrderState(order({ status: 'pending' }), NOW).state, 'pending')
  assert.equal(shopOrderState(order({ status: 'pending', expiresAt: '2027-04-01T10:00:00Z' }), NOW).state, 'timeup', 'before the job expires it')
  assert.equal(shopOrderState(order({ status: 'expired' }), NOW).state, 'expired')
  assert.equal(shopOrderState(order({ status: 'cancelled' }), NOW).state, 'cancelled')
})

test('SH-100 why an order ended: its own words for every reason, and „Nic nie zapłacono” only when nothing was', () => {
  const text = (status, cancelledReason = null, lateRefund = false) => shopEndedText({ status, cancelledReason, lateRefund })
  assert.equal(text('expired'), 'Nic nie zapłacono.')
  assert.match(text('cancelled', 'organizer'), /^Organizator anulował/)
  assert.match(text('cancelled', 'buyer_cancelled'), /na Twoją prośbę/)
  const paidBack = [
    ['expired', null, true], ['cancelled', 'organizer', true], ['cancelled', 'buyer_cancelled', true], ['cancelled', 'dpay_unconfigured', true],
    // The reason itself says that a payment came: a refund the bank refused is still the club's debt.
    ...['stock', 'closed', 'unavailable'].flatMap((r) => [['cancelled', r, true], ['cancelled', r, false]]),
  ].map((a) => text(...a))
  for (const t of paidBack) {
    assert.match(t, /zwracamy (ją )?w całości/i, t)
    assert.doesNotMatch(t, /Nic nie zapłacono/, t)
  }
  assert.equal(new Set(['organizer', 'buyer_cancelled', 'stock', 'closed', 'unavailable'].map((r) => text('cancelled', r, true))).size, 5)
  for (const r of ['attempt_refused', 'create_order_aborted', null]) assert.match(text('cancelled', r), /Nic nie zapłacono/)
  for (const t of [...paidBack, text('expired'), text('cancelled', 'organizer'), text('cancelled', 'buyer_cancelled'), text('cancelled')]) {
    assert.doesNotMatch(t, /zgłoszeni|zapis|konkurencj|start|voucher|undefined|null/i, t)
  }
})

test('SH-101 a pickup the club has removed, or an unknown one, is never worded as a place', () => {
  const pickup = { place: 'Polana', hours: [{ date: '2027-04-17', from: '17:00', to: '20:00', note: null }], date: '2027-04-18' }
  assert.deepEqual(orderPickup({ pickup, pickupRemoved: false }).place, 'Polana')
  assert.deepEqual(orderPickup({ pickup, pickupRemoved: false }).hours, ['sobota, 17 kwietnia 2027, 17:00–20:00'])
  assert.equal(orderPickup({ pickup, pickupRemoved: true }), null)
  assert.equal(orderPickup({ pickup: null, pickupRemoved: false }), null)
})

test('SH-102 a row of „Zakupy ze sklepiku”: payable until its deadline, the pickup while something is left to collect', () => {
  const p = {
    orderId: 'o', event: {}, items: [SHIRT, MUG], total: 19500, refunded: 0, status: 'pending', expiresAt: '2027-04-01T12:00:00Z',
    pickup: { place: 'Polana', hours: [], date: null }, pickupRemoved: false,
  }
  const row = (over) => purchaseRow({ ...p, ...over }, NOW)
  assert.deepEqual([row({}).payable, row({}).pickup], [true, 'Odbiór na miejscu: Polana'])
  assert.equal(row({ expiresAt: '2027-04-01T09:59:00Z' }).payable, false)
  assert.equal(row({ status: 'paid' }).payable, false)
  assert.equal(row({ status: 'paid', pickupRemoved: true }).pickup, 'Zapytaj organizatora o miejsce i godziny odbioru.')
  assert.equal(row({ status: 'refunded' }).pickup, null)
})
