// Extras shop („Sklepik”), task 1: the rules shared by the edge functions, the browser and the tests.
// pickupOf's SQL twin (registration_shop_pickup) is compared in tests/registration/shop-schema.test.js.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  NO_SHIPPING, PICKUP_TEXT_VERSION, PICKUP_TITLE, SHOP_FLAG, SHOP_MAX_LINES, SHOP_MAX_QTY, SHOP_ORDER_REFUSALS,
  SHOP_WITHDRAWAL, SHOP_WITHDRAWAL_MONEY, SHOP_WITHDRAWAL_PAGE, WITHDRAW_BUTTON, WITHDRAW_CONFIRM, pickupOf, pickupTickText, shopLive, shopProducts, validateShopCart, validateWithdrawal,
} from '../../../supabase/functions/_shared/registration/shop.js'
import { localTestSwitchOn } from '../../../supabase/functions/_shared/registration/flags.js'
import { PRICE_CHANGED } from '../../../supabase/functions/_shared/registration/registrationRequest.js'

const HOURS = [{ date: '2027-05-14', from: '17:00', to: '20:00', note: null }]
const SETTINGS = {
  townLabel: 'Nieborowice', placeDetails: 'Boisko', officeSameAsEvent: true, officeAddress: null, eventDate: '2027-05-15',
}

test('SH-1 the constants are the plan\'s values; the shop is off until the legal texts are approved', () => {
  assert.equal(SHOP_FLAG, false)
  assert.equal(PICKUP_TEXT_VERSION, 'pickup-only-2026-12')
  assert.equal(PICKUP_TITLE, 'Tylko odbiór na miejscu')
  assert.equal(NO_SHIPPING, 'Nie wysyłamy zamówień.')
  assert.deepEqual([SHOP_MAX_LINES, SHOP_MAX_QTY], [20, 10])
})

test('SH-1 shopLive needs live money, and the flag or the local test switch', () => {
  assert.equal(shopLive({ moneyLive: true, testSwitch: true }), true)
  assert.equal(shopLive({ moneyLive: false, testSwitch: true }), false)
  assert.equal(shopLive({ moneyLive: true, testSwitch: false }), SHOP_FLAG)
  assert.equal(shopLive({ moneyLive: true }), SHOP_FLAG)
  assert.equal(shopLive({}), false)
  assert.equal(shopLive(), false)
  // The switch is localTestSwitchOn's answer, never the raw environment value.
  assert.equal(shopLive({ moneyLive: true, testSwitch: 'on' }), SHOP_FLAG)
  const on = (supabaseUrl) => shopLive({ moneyLive: true, testSwitch: localTestSwitchOn({ supabaseUrl, testSwitch: 'on' }) })
  assert.equal(on('http://127.0.0.1:54521'), true)
  assert.equal(on('https://example.supabase.co'), SHOP_FLAG, 'never on a deployed project')
})

test('SH-1 pickupTickText names the place and the date', () => {
  assert.equal(pickupTickText({ place: 'SP nr 4, ul. Szkolna 4', date: '2027-05-15' }),
    'Rozumiem, że zamówienie odbiorę tylko na miejscu (SP nr 4, ul. Szkolna 4, 15.05.2027) i że nie będzie wysłane.')
  // A draft without a date (the organizer's preview).
  assert.equal(pickupTickText({ place: 'Boisko', date: null }),
    'Rozumiem, że zamówienie odbiorę tylko na miejscu (Boisko) i że nie będzie wysłane.')
})

test('SH-2 pickupOf: the office\'s own address, else the event\'s place', () => {
  assert.deepEqual(pickupOf(SETTINGS, HOURS), { place: 'Nieborowice, Boisko', hours: HOURS, date: '2027-05-15' })
  assert.equal(pickupOf({ ...SETTINGS, placeDetails: null }, HOURS).place, 'Nieborowice')
  assert.equal(pickupOf({ ...SETTINGS, officeSameAsEvent: false, officeAddress: ' SP, ul. Szkolna 4 ' }, HOURS).place, 'SP, ul. Szkolna 4')
  // An address left over from before „w miejscu startu” was chosen again is not used.
  assert.equal(pickupOf({ ...SETTINGS, officeAddress: 'Stary adres' }, HOURS).place, 'Nieborowice, Boisko')
  assert.equal(pickupOf({ ...SETTINGS, eventDate: null }, HOURS).date, null)
})

test('SH-2 pickupOf is null without a place or any office hours', () => {
  assert.equal(pickupOf(SETTINGS, []), null)
  assert.equal(pickupOf(SETTINGS, undefined), null)
  assert.equal(pickupOf({ ...SETTINGS, townLabel: null, placeDetails: ' ' }, HOURS), null)
  // The office is elsewhere and its address is not given yet: the event's place would be wrong.
  assert.equal(pickupOf({ ...SETTINGS, officeSameAsEvent: false, officeAddress: ' ' }, HOURS), null)
  assert.equal(pickupOf(null, HOURS), null)
})

test('SH-2 pickupOf orders the hours and keeps only their date, from, to and note', () => {
  const h = (date, from, to, note) => ({ id: 'x', date, from, to, ...(note === undefined ? {} : { note }), startsAt: 'y' })
  const input = [
    h('2027-05-15', '07:00', '09:00', 'pakiety'), h('2027-05-14', '17:00', '20:00'),
    h('2027-05-15', '07:00', '09:00'), h('2027-05-15', '07:00', '08:00', 'dzieci'),
  ]
  const copy = structuredClone(input)
  assert.deepEqual(pickupOf(SETTINGS, input).hours, [
    { date: '2027-05-14', from: '17:00', to: '20:00', note: null },
    { date: '2027-05-15', from: '07:00', to: '08:00', note: 'dzieci' },
    { date: '2027-05-15', from: '07:00', to: '09:00', note: null },
    { date: '2027-05-15', from: '07:00', to: '09:00', note: 'pakiety' },
  ])
  assert.deepEqual(input, copy, 'the input is not reordered')
})

test('SH-3 validateShopCart accepts 1–20 variants of 1–10 pieces and returns only id and quantity', () => {
  const id = crypto.randomUUID()
  assert.deepEqual(validateShopCart([{ variantId: id.toUpperCase(), qty: 10, price: 1 }]), { value: [{ variantId: id, qty: 10 }] })
  const twenty = Array.from({ length: 20 }, () => ({ variantId: crypto.randomUUID(), qty: 1 }))
  assert.deepEqual(validateShopCart(twenty), { value: twenty })
})

test('SH-3 validateShopCart refuses a bad cart', () => {
  const id = crypto.randomUUID()
  const one = (over) => [{ variantId: id, qty: 1, ...over }]
  const bad = {
    'not a list': 'x', 'no cart': undefined, 'an object': { 0: one({})[0], length: 1 }, empty: [],
    '21 items': Array.from({ length: 21 }, () => ({ variantId: crypto.randomUUID(), qty: 1 })),
    'qty 0': one({ qty: 0 }), 'qty 11': one({ qty: 11 }), 'qty -1': one({ qty: -1 }), 'qty 1.5': one({ qty: 1.5 }),
    'qty as text': one({ qty: '2' }), 'no qty': one({ qty: undefined }), 'qty NaN': one({ qty: NaN }),
    'not a UUID': one({ variantId: 'abc' }), 'no id': one({ variantId: undefined }), 'an array as id': one({ variantId: [id] }),
    'a null item': [null],
    'a repeated variant': [...one({}), ...one({ qty: 2 })],
    'a repeated variant in another case': [...one({}), ...one({ variantId: id.toUpperCase() })],
  }
  for (const [what, items] of Object.entries(bad)) {
    const r = validateShopCart(items)
    assert.equal(r.value, undefined, what)
    assert.ok(typeof r.error === 'string' && r.error.length > 0, what)
  }
})

test('SH-4 shopProducts: only extras switched on, up to and including „Zamówienia do”', () => {
  const x = (name, over) => ({ name, shopEnabled: true, orderUntil: '2027-05-10', ...over })
  const extras = [x('A'), x('off', { shopEnabled: false }), x('unset', { shopEnabled: undefined }),
    x('past', { orderUntil: '2027-05-09' }), x('later', { orderUntil: '2027-05-11' }), x('no date', { orderUntil: null })]
  assert.deepEqual(shopProducts(extras, '2027-05-10').map((e) => e.name), ['A', 'later'])
  assert.deepEqual(shopProducts(undefined, '2027-05-10'), [])
})

test('SH-5 every refusal of create_shop_order has a status and a Polish text', () => {
  assert.deepEqual(Object.keys(SHOP_ORDER_REFUSALS).sort(), ['extra_sold_out', 'extra_unavailable', 'invalid_buyer_email',
    'invalid_cart', 'not_found', 'pickup_changed', 'price_changed', 'session_required', 'shop_closed', 'too_many_pending'])
  for (const [code, [status, text]] of Object.entries(SHOP_ORDER_REFUSALS)) {
    assert.ok([401, 404, 409, 422].includes(status), code)
    assert.ok(typeof text === 'string' && text.length > 0, code)
  }
  for (const code of ['shop_closed', 'extra_unavailable', 'extra_sold_out', 'price_changed', 'pickup_changed', 'too_many_pending']) {
    assert.equal(SHOP_ORDER_REFUSALS[code][0], 409, code)
  }
  assert.equal(SHOP_ORDER_REFUSALS.price_changed[1], PRICE_CHANGED)
  assert.match(SHOP_ORDER_REFUSALS.extra_sold_out[1], /^Wyprzedane/)
})

test('SH-124 the withdrawal: the labels Article 11a asks for; the shared text names the button and leaves the letter to the organizer', () => {
  assert.equal(WITHDRAW_BUTTON, 'Odstąp od umowy tutaj')
  assert.equal(WITHDRAW_CONFIRM, 'Potwierdź odstąpienie od umowy')
  assert.ok(SHOP_WITHDRAWAL.includes(`„${WITHDRAW_BUTTON}” na stronie zamówienia`), SHOP_WITHDRAWAL)
  assert.match(SHOP_WITHDRAWAL, /Możesz też napisać do organizatora\./)
  assert.doesNotMatch(SHOP_WITHDRAWAL, /zwrócimy|LESZY\.RUN zwróci|tylko|musisz/i)
  // On the order's page the button stands under the text, so the text does not send the buyer to it.
  assert.doesNotMatch(SHOP_WITHDRAWAL_PAGE, /na stronie zamówienia|przycisk/)
  assert.match(SHOP_WITHDRAWAL_PAGE, /Możesz też napisać do organizatora\./)
  for (const said of [...SHOP_WITHDRAWAL_PAGE.split(/(?<=\.) /), SHOP_WITHDRAWAL_MONEY]) assert.ok(SHOP_WITHDRAWAL.includes(said), said)
})

test('SH-124 validateWithdrawal: the name and address tidied, the products once each', () => {
  const [a, b] = [crypto.randomUUID(), crypto.randomUUID()]
  const ok = { lineIds: [a, b.toUpperCase(), a], name: '  Ola \n  Leśna ', email: ' OLA@Test.example ' }
  assert.deepEqual(validateWithdrawal(ok), { value: { lineIds: [a, b], name: 'Ola Leśna', email: 'ola@test.example' } })
  // A buyer's own name on the order can be this long.
  assert.ok(validateWithdrawal({ ...ok, name: 'ł'.repeat(161) }).value)
  assert.deepEqual(Object.keys(validateWithdrawal({ ...ok, name: '', email: 'x' }).fields), ['name', 'email'])
  for (const lineIds of [undefined, [], ['x'], [null], 'x', Array.from({ length: 21 }, () => a)]) assert.equal(validateWithdrawal({ ...ok, lineIds }).lines, true)
  for (const bad of [undefined, null, 5]) assert.ok(validateWithdrawal(bad).lines)
})
