// Extras shop („Sklepik”): /api/event's copy of the flag and of rawForShop. A Vercel Function may not
// import from supabase/, so these tests are what keeps the two sides equal.
import { it } from 'node:test'
import assert from 'node:assert/strict'
import { SHOP_FLAG, shopLiveForApi, withShop } from '../../src/lib/shopFeatures.js'
import { orderableExtras } from '../../src/lib/cartModel.js'
import { mergePending } from '../../src/lib/eventPageModel.js'
import { stagedEvent } from '../../src/lib/stagedEvent.js'
import * as shop from '../../../supabase/functions/_shared/registration/shop.js'

const PRODUCER = { name: 'Szwalnia', address: 'ul. Krawiecka 1, Gliwice', email: 'gpsr@szwalnia.example', euResponsible: null, safetyInfo: null }
const LOCAL = 'http://127.0.0.1:54521'

it('SH-14 the public copy of the flag is shop.js\'s SHOP_FLAG', () => {
  assert.equal(SHOP_FLAG, shop.SHOP_FLAG)
})

it('SH-14 live only with the flag, or with the local test switch and no off header', () => {
  const live = (url, sw, header = null) => shopLiveForApi({ VITE_SUPABASE_URL: url, REGISTRATION_MONEY_TEST: sw }, header)
  assert.equal(live('https://abc.supabase.co', 'on'), SHOP_FLAG)
  assert.equal(live(LOCAL, undefined), SHOP_FLAG)
  assert.equal(live(LOCAL, 'on'), true)
  assert.equal(live(LOCAL, 'on', 'off'), SHOP_FLAG)
  assert.equal(shopLiveForApi(undefined, null), SHOP_FLAG)
})

it('SH-14 withShop answers exactly as rawForShop', () => {
  const extras = [
    { id: 'a', orderUntil: '2026-11-25', shopEnabled: true, producer: PRODUCER },
    { id: 'b', orderUntil: '2026-12-01', shopEnabled: false, producer: PRODUCER },
    { id: 'c', orderUntil: '2026-12-01', shopEnabled: false, producer: null },
    { id: 'd', orderUntil: '2026-12-01' },
  ]
  for (const state of ['published', 'closed']) {
    for (const list of [extras, extras.slice(1), []]) {
      const raw = { state, name: 'Bieg', extras: list, shopPickup: { place: 'Nieborowice', hours: [], date: '2026-12-06' } }
      for (const live of [true, false]) {
        for (const today of ['2026-11-25', '2026-11-26']) {
          assert.deepEqual(withShop(raw, { live, today }), shop.rawForShop(raw, { live, today }), JSON.stringify([state, list.length, live, today]))
        }
      }
    }
  }
})

it('SH-14 the runner\'s picker gets the producer\'s data of an extra that has it, in the shop or not', () => {
  const x = { id: 'x', name: 'Kubek', price: 3500, orderUntil: '2026-12-01', categoryIds: [], variants: [], shopEnabled: false }
  const [has, none] = orderableExtras([{ ...x, producer: PRODUCER }, x], 'c1', new Date('2026-11-10T12:00:00Z'))
  assert.deepEqual(has.producer, PRODUCER)
  assert.equal(none.producer, null)
})

// ---------------------------------------------------------------- staged changes

const ITEM = { id: 'x1', name: 'Koszulka', image_upload_id: null, price: 8000, order_until: '2026-11-25', category_ids: [], variants: [] }
const STAGED = {
  shop_enabled: true, producer_name: PRODUCER.name, producer_address: PRODUCER.address, producer_email: PRODUCER.email, eu_responsible: null, safety_info: null,
}
const NOW = new Date('2026-11-10T12:00:00Z')

it('SH-15 the preview shows staged shop fields, and keeps the live ones of an item without them', () => {
  const raw = {
    state: 'published', eventDate: '2026-12-06', town: { label: 'Nieborowice', placeDetails: 'Boisko' },
    office: { sameAsEvent: true, address: null, hours: [{ date: '2026-12-05', from: '17:00', to: '19:00', note: null }] },
    extras: [{ id: 'x1', name: 'Koszulka', shopEnabled: false, orderUntil: '2026-11-25', variants: [] }], competitions: [], shopPickup: null,
  }
  const on = mergePending(raw, { payload: { extras: { items: [{ ...ITEM, ...STAGED }] } } }, NOW)
  assert.equal(on.extras[0].shopEnabled, true)
  assert.deepEqual(on.extras[0].producer, PRODUCER)
  assert.deepEqual(on.shopPickup, { place: 'Nieborowice, Boisko', hours: raw.office.hours, date: '2026-12-06' })

  // The same product live: an old client's item keeps it, and a staged office moves the pickup.
  const kept = mergePending(on, { payload: { extras: { items: [ITEM] }, office: { office_same_as_event: false, office_address: 'SP nr 4' } } }, NOW)
  assert.equal(kept.extras[0].shopEnabled, true)
  assert.deepEqual(kept.extras[0].producer, PRODUCER)
  assert.equal(kept.shopPickup.place, 'SP nr 4')

  const off = mergePending(on, { payload: { extras: { items: [{ ...ITEM, ...STAGED, shop_enabled: false }] } } }, NOW)
  assert.equal(off.shopPickup, null)
})

it('SH-15 the wizard shows staged shop fields, and the live ones of an item without them', () => {
  const live = { id: 'x1', name: 'Koszulka', shopEnabled: true, producerName: 'Szwalnia', producerAddress: 'Gliwice', producerEmail: 'a@b.pl', euResponsible: null, safetyInfo: 'Prać w 30°C.', variants: [] }
  const shown = (item) => stagedEvent({ settings: {}, extras: [live], pending: { payload: { extras: { items: [item] } } } }).extras[0]
  const pick = (x) => Object.keys(shop.SHOP_FIELDS).map((k) => x[k])
  assert.deepEqual(pick(shown({ ...ITEM, ...STAGED, safety_info: null })), [true, PRODUCER.name, PRODUCER.address, PRODUCER.email, null, null])
  assert.deepEqual(pick(shown(ITEM)), pick(live))
  assert.deepEqual(pick(shown({ ...ITEM, id: null })), [false, null, null, null, null, null])
})
