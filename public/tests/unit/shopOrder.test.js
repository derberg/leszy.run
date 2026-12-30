// Extras shop, task 10: the order page's rules (lib/shopOrder.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { orderPickup, purchaseRow, shopEndedText, shopOrderItems, shopOrderState, withdrawalItems } from '../../src/lib/shopOrder.js'

const NOW = new Date('2027-04-01T10:00:00Z')
const SHIRT = { lineId: 'a', name: 'Koszulka 2027', variant: 'L', qty: 2, amount: 16000, refunded: 0 }
const MUG = { lineId: 'b', name: 'Kubek', variant: 'Kubek', qty: 1, amount: 3500, refunded: 0 }
const order = (over = {}, items = [SHIRT, MUG]) => ({
  kind: 'shop', status: 'paid', total: 19500, latePayment: null, cancelledReason: null, expiresAt: '2027-04-01T12:00:00Z',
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
  assert.deepEqual(shopOrderState(order()), { state: 'paid', refunded: 0 })
  assert.deepEqual(shopOrderState(order({}, [SHIRT, { ...MUG, refunded: 3500 }])), { state: 'paid', refunded: 3500 })
  assert.deepEqual(shopOrderState(order({}, [{ ...SHIRT, refunded: 16000 }, { ...MUG, refunded: 3500 }])), { state: 'refunded', refunded: 19500 })
  assert.equal(shopOrderState(order({ status: 'pending' })).state, 'pending')
  assert.equal(shopOrderState(order({ status: 'expired' })).state, 'expired')
  assert.equal(shopOrderState(order({ status: 'cancelled' })).state, 'cancelled')
})

const REASONS = ['organizer_cancelled', 'buyer_cancelled', 'stock', 'closed', 'unavailable']
const ended = (status, cancelledReason, latePayment) => shopEndedText({ status, cancelledReason, latePayment })

test('SH-100 why an order ended: its own words for every reason, and „Nie odnotowaliśmy wpłaty” only when that is known', () => {
  assert.equal(ended('expired', null, 'none'), 'Nie odnotowaliśmy wpłaty.')
  assert.equal(ended('cancelled', 'organizer_cancelled', 'none'), 'Organizator anulował to zamówienie. Nie odnotowaliśmy wpłaty.')
  assert.equal(ended('cancelled', 'buyer_cancelled', 'none'), 'Zamówienie anulowano na Twoją prośbę. Nie odnotowaliśmy wpłaty.')
  for (const r of ['dpay_unconfigured', 'attempt_refused', 'create_order_aborted', null]) assert.match(ended('cancelled', r, 'none'), /Nie odnotowaliśmy wpłaty/)
  assert.equal(new Set(REASONS.map((r) => ended('cancelled', r, 'returning'))).size, 5)

  const cases = [['expired', null], ...[...REASONS, 'dpay_unconfigured', null].map((r) => ['cancelled', r])]
  for (const [status, reason] of cases) {
    const at = `${status} ${reason}`
    assert.match(ended(status, reason, 'returning'), /Płatność dotarła .*Zwracamy ją w całości\.$/, at)
    // dpay refused the refund, or nobody knows whether it went out: no promise, the club is asked.
    assert.match(ended(status, reason, 'unclear'), /Płatność dotarła .*Zwrot nie jest jeszcze potwierdzony\. Zapytaj o niego organizatora\.$/, at)
    assert.doesNotMatch(ended(status, reason, 'unclear'), /Zwracamy/, at)
    // The read failed (or an answer without the field): nothing is claimed about the money.
    for (const unknown of ['unknown', undefined]) assert.match(ended(status, reason, unknown), /Zapytaj .*organizatora/, at)
    for (const late of ['returning', 'unclear', 'unknown', undefined]) {
      assert.doesNotMatch(ended(status, reason, late), /Nie odnotowaliśmy wpłaty/, `${at} ${late}`)
    }
    for (const late of ['none', 'returning', 'unclear', 'unknown']) {
      assert.doesNotMatch(ended(status, reason, late), /zgłoszeni|zapis|konkurencj|start|voucher|undefined|null/i)
    }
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
  // No pickup now, so no payment: the row still has its deadline and leads to the order.
  assert.deepEqual([row({}).action, row({ pickupRemoved: true }).action, row({ status: 'paid' }).action], ['Zapłać', 'Zamówienie', 'Zamówienie'])
  assert.equal(row({ pickupRemoved: true }).payable, true)
  assert.equal(row({ status: 'paid' }).payable, false)
  assert.equal(row({ status: 'paid', pickupRemoved: true }).pickup, 'Zapytaj organizatora o miejsce i godziny odbioru.')
  assert.equal(row({ status: 'refunded' }).pickup, null)
})

const AT = '2027-03-30T22:30:00.123+00:00'
test('SH-126 a withdrawn product: its date and hour in Warsaw, nothing left to withdraw from, nothing to collect', () => {
  const list = shopOrderItems([{ ...SHIRT, withdrawnAt: AT, refunded: 8000 }, MUG, { ...MUG, lineId: 'c', refunded: 3500 }, { ...MUG, lineId: 'd', refunded: 3500, withdrawnAt: AT }])
  assert.deepEqual(list.map((i) => [i.withdrawnLabel, i.withdrawable]), [['31.03.2027, 00:30', false], [null, true], [null, false], ['31.03.2027, 00:30', false]])
  assert.deepEqual(withdrawalItems([{ ...SHIRT, refunded: 8000 }, { ...MUG, withdrawnAt: AT }]).map((i) => [i.lineId, i.label, i.left]), [['a', 'Koszulka 2027, L', 1]])
})

test('SH-126 the state: withdrawn once nothing is left to collect without a statement, refunded once all came back', () => {
  const state = (items) => shopOrderState(order({}, items)).state
  assert.equal(state([{ ...SHIRT, withdrawnAt: AT }, MUG]), 'paid')
  assert.equal(state([{ ...SHIRT, withdrawnAt: AT }, { ...MUG, withdrawnAt: AT }]), 'withdrawn')
  assert.equal(state([{ ...SHIRT, withdrawnAt: AT }, { ...MUG, refunded: 3500 }]), 'withdrawn')
  assert.equal(state([{ ...SHIRT, withdrawnAt: AT, refunded: 16000 }, { ...MUG, refunded: 3500 }]), 'refunded')
  const p = { orderId: 'o', event: {}, total: 19500, refunded: 0, status: 'paid', pickup: { place: 'Polana', hours: [], date: null }, pickupRemoved: false }
  assert.equal(purchaseRow({ ...p, items: [{ ...SHIRT, withdrawnAt: AT }, { ...MUG, withdrawnAt: AT }] }, NOW).pickup, 'Odstąpienie od umowy złożone.')
  assert.equal(purchaseRow({ ...p, items: [{ ...SHIRT, withdrawnAt: AT }, MUG] }, NOW).pickup, 'Odbiór na miejscu: Polana')
})
