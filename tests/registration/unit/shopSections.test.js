// Extras shop („Sklepik”), task 2: the product fields in the extras section, the checklist, the diff,
// and what a runner may see of them. The database half is tests/registration/shop-sections.test.js.
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { validateSection } from '../../../supabase/functions/_shared/registration/sections.js'
import { publishChecklist } from '../../../supabase/functions/_shared/registration/checklist.js'
import { changeDiff, mergedChecklistInput, officeHoursOf } from '../../../supabase/functions/_shared/registration/changeDiff.js'
import {
  SHOP_FIELDS, keepStoredShop, payloadWithoutShop, producerOf, rawForShop, storedShopFor,
} from '../../../supabase/functions/_shared/registration/shop.js'
import { shopLiveFor } from '../../../supabase/functions/_shared/registration/moneyLive.js'

const IMAGE = '33333333-3333-4333-8333-333333333333'
const PRODUCER = {
  producerName: 'Szwalnia Sp. z o.o.', producerAddress: 'ul. Krawiecka 1, 44-100 Gliwice', producerEmail: 'gpsr@szwalnia.example',
}
const STORED = {
  shop_enabled: true, producer_name: 'Szwalnia Sp. z o.o.', producer_address: 'ul. Krawiecka 1, 44-100 Gliwice',
  producer_email: 'gpsr@szwalnia.example', eu_responsible: null, safety_info: 'Prać w 30°C.',
}
const EXTRA = (over = {}) => ({
  name: 'Koszulka', price: '80', orderUntil: '2026-11-25', imageUploadId: IMAGE, categoryIds: [], variants: [{ label: 'M', stock: 30 }], ...over,
})
const check = (over, ctx = {}) =>
  validateSection('extras', { items: [EXTRA(over)] }, { state: 'draft', eventDate: '2026-12-06', shopLive: true, ...ctx })

// ---------------------------------------------------------------- the section

test('SH-9 a shop product passes as snake_case; blank texts are null, the e-mail is lower-cased', () => {
  const r = check({ shopEnabled: true, ...PRODUCER, producerName: '  Szwalnia Sp. z o.o. ', producerEmail: ' GPSR@szwalnia.example', euResponsible: '  ', safetyInfo: 'Prać w 30°C.' })
  assert.equal(r.ok, true, JSON.stringify(r))
  const [x] = r.value.items
  assert.deepEqual(Object.fromEntries(Object.values(SHOP_FIELDS).map((c) => [c, x[c]])), STORED)
})

test('SH-9 an item without the new keys says nothing about them; each key sent is written', () => {
  const [x] = check({}).value.items
  for (const c of Object.values(SHOP_FIELDS)) assert.equal(c in x, false, c)
  const [y] = check({ shopEnabled: false, safetyInfo: '' }).value.items
  assert.equal(y.shop_enabled, false)
  assert.equal(y.safety_info, null)
  assert.equal('producer_name' in y, false)
})

test('SH-9 in the shop: a price above 0, a picture and the producer, each with its error', () => {
  const on = { shopEnabled: true, ...PRODUCER }
  assert.deepEqual(check({ ...on, price: '0' }).errors, { price: 'W sklepiku cena musi być wyższa od 0.' })
  assert.deepEqual(check({ ...on, imageUploadId: null }).errors, { imageUploadId: 'Dodaj zdjęcie produktu.' })
  for (const key of Object.keys(PRODUCER)) {
    for (const blank of ['', '  ', null, undefined]) assert.deepEqual(check({ ...on, [key]: blank }).errors, { [key]: 'Podaj dane producenta.' }, `${key} ${blank}`)
  }
  // The field's own error comes first.
  assert.match(check({ ...on, price: 'x' }).errors.price, /^Podaj cenę/)
  assert.equal(check({ ...on, producerEmail: 'a@gmail..com' }).errors.producerEmail, 'Podaj poprawny adres e-mail.')
  // „Zamówienia do” is required on every extra, in the shop or not.
  for (const over of [on, {}]) assert.deepEqual(Object.keys(check({ ...over, orderUntil: null }).errors), ['orderUntil'])
})

test('SH-9 outside the shop nothing of it is required, but what is typed is checked', () => {
  assert.equal(check({ shopEnabled: false, price: '0', imageUploadId: null, producerName: '', producerAddress: '', producerEmail: '' }).ok, true)
  assert.equal(check({ producerEmail: 'jan@' }).errors.producerEmail, 'Podaj poprawny adres e-mail.')
  assert.equal(check({ shopEnabled: 'tak' }).ok, false)
  for (const [key, max] of Object.entries({ producerName: 120, producerAddress: 200, euResponsible: 300, safetyInfo: 1000 })) {
    assert.equal(check({ [key]: 'ż'.repeat(max) }).ok, true, key)
    assert.ok(check({ [key]: 'ż'.repeat(max + 1) }).errors[key], key)
  }
})

test('SH-9 while the shop is not live the switch is refused, and the producer may be filled in', () => {
  for (const shopLive of [false, undefined]) {
    assert.deepEqual(check({ shopEnabled: true, ...PRODUCER }, { shopLive }).errors, { shopEnabled: 'Sklepik będzie dostępny wkrótce.' })
    assert.equal(check({ shopEnabled: false, ...PRODUCER }, { shopLive }).ok, true)
  }
})

test('SH-10 keepStoredShop fills only the keys an item lacks', () => {
  const item = { id: 'x1', name: 'Koszulka' }
  assert.deepEqual(keepStoredShop(item, STORED), { ...item, ...STORED })
  assert.deepEqual(keepStoredShop({ ...item, shop_enabled: false, safety_info: null }, STORED), { ...item, ...STORED, shop_enabled: false, safety_info: null })
  assert.deepEqual(keepStoredShop(item, undefined), item)
})

test('SH-10 storedShopFor: the staged fields over the live ones by id; a staged extra with no id by a name only it has', () => {
  const A = '44444444-4444-4444-8444-444444444444'
  const off = { ...STORED, shop_enabled: false }
  const find = (sent, staged, live = []) => sent.map(storedShopFor({ sent, staged, live })).map((r) => r?.shop_enabled ?? null)
  assert.deepEqual(find([{ id: A.toUpperCase() }], [{ id: A, ...STORED }], [{ id: A, ...off }]), [true])
  assert.deepEqual(find([{ id: A }], [{ id: A, name: 'Kubek' }], [{ id: A, ...off }]), [false], 'staged without the fields')
  const cup = { id: null, name: 'Kubek', ...STORED }
  assert.deepEqual(find([{ name: ' Kubek ' }, { name: 'Czapka' }], [cup]), [true, null])
  assert.deepEqual(find([{ name: 'kubek' }], [cup]), [null], 'the exact name')
  assert.deepEqual(find([{ name: 'Kubek' }, { name: 'Kubek' }], [cup]), [null, null], 'sent twice')
  assert.deepEqual(find([{ name: 'Kubek' }], [cup, cup]), [null], 'staged twice')
  assert.deepEqual(find([{ name: 'Kubek' }], [{ ...cup, id: A }]), [null], 'a staged one with an id is matched by it')
})

test('SH-9 stored shop fields count in the rules and in the value; an own error stays; a sent switch is still refused while the shop is off', () => {
  const at = (over, shopLive) => check(over, { shopLive, storedShop: () => STORED })
  for (const shopLive of [true, false]) {
    const [x] = at({ price: '90' }, shopLive).value.items
    assert.deepEqual(Object.fromEntries(Object.keys(STORED).map((c) => [c, x[c]])), STORED)
    assert.deepEqual(at({ producerName: '' }, shopLive).errors, { producerName: 'Podaj dane producenta.' })
    assert.deepEqual(at({ price: '0', imageUploadId: null }, shopLive).errors, { price: 'W sklepiku cena musi być wyższa od 0.', imageUploadId: 'Dodaj zdjęcie produktu.' })
    assert.deepEqual(at({ producerEmail: 'a@' }, shopLive).errors, { producerEmail: 'Podaj poprawny adres e-mail.' })
    assert.equal(at({ shopEnabled: false, producerName: '' }, shopLive).ok, true)
  }
  assert.deepEqual(at({ shopEnabled: true }, false).errors, { shopEnabled: 'Sklepik będzie dostępny wkrótce.' })
})

// ---------------------------------------------------------------- the checklist

const SETTINGS = { office_same_as_event: true, town_label: 'Nieborowice', place_details: 'Boisko', office_address: null, event_date: '2026-12-06', pricing_mode: 'free' }
const HOURS = [{ starts_at: '2026-12-05T16:00:00Z', ends_at: '2026-12-05T18:00:00Z', note: null }]
const LIVE_EXTRA = {
  id: 'x1', name: 'Koszulka', description: null, image_upload_id: IMAGE, price: 8000, order_until: '2026-11-25', category_ids: [],
  variants: [{ id: 'v1', label: 'M', stock: 30 }], ...STORED,
}
const { shop_enabled: _on, producer_name: _n, producer_address: _a, producer_email: _e, eu_responsible: _r, safety_info: _s, ...OLD_CLIENT } = LIVE_EXTRA
const LIVE = { settings: SETTINGS, competitions: [], officeHours: HOURS, extras: [LIVE_EXTRA] }
const shopItems = (input, over = {}) => publishChecklist({ ...input, hasAgreement: true, ...over }).blocking.filter((b) => b.key.startsWith('shop_'))
const PICKUP_ITEM = { key: 'shop_pickup', label: 'Sklepik: podaj miejsce i godziny biura zawodów' }

test('SH-11 a shop product needs the pickup place and office hours, judged on the event as it will be', () => {
  assert.deepEqual(shopItems(mergedChecklistInput(LIVE, {})), [])
  assert.deepEqual(shopItems(mergedChecklistInput({ ...LIVE, officeHours: [] }, {})), [PICKUP_ITEM])
  assert.deepEqual(shopItems(mergedChecklistInput(LIVE, { office: { hours: [] } })), [PICKUP_ITEM])
  assert.deepEqual(shopItems(mergedChecklistInput(LIVE, { office: { office_same_as_event: false } })), [PICKUP_ITEM], 'elsewhere, no address')
  assert.deepEqual(shopItems(mergedChecklistInput({ ...LIVE, officeHours: [] }, { office: { hours: [{ date: '2026-12-05', from: '17:00', to: '19:00' }] } })), [])
  // An old client's staged item keeps the live switch, so the rule still holds.
  assert.deepEqual(shopItems(mergedChecklistInput({ ...LIVE, officeHours: [] }, { extras: { items: [OLD_CLIENT] } })), [PICKUP_ITEM])
  // Switched off, or the shop not live: no rule.
  assert.deepEqual(shopItems(mergedChecklistInput({ ...LIVE, officeHours: [] }, { extras: { items: [{ ...LIVE_EXTRA, shop_enabled: false }] } })), [])
  assert.deepEqual(shopItems(mergedChecklistInput({ ...LIVE, officeHours: [] }, {}), { shopLive: false }), [])
})

test('SH-11 the checklist reads get-registration-event\'s camelCase too, and asks for a lost picture', () => {
  const event = {
    settings: { officeSameAsEvent: true, townLabel: 'Nieborowice' }, officeHours: officeHoursOf(HOURS),
    extras: [{ price: 8000, orderUntil: '2026-11-25', shopEnabled: true, imageUploadId: IMAGE }],
  }
  assert.deepEqual(shopItems(event), [])
  assert.deepEqual(shopItems({ ...event, officeHours: [] }), [PICKUP_ITEM])
  assert.deepEqual(shopItems({ ...event, extras: [{ ...event.extras[0], imageUploadId: null }] }).map((b) => b.key), ['shop_image'])
})

// ---------------------------------------------------------------- the diff

test('SH-12 a changed switch or product text is a „Dodatki” row; an item without the keys changes nothing', () => {
  const off = { ...LIVE, extras: [{ ...LIVE_EXTRA, shop_enabled: false }] }
  const [row, ...rest] = changeDiff(off, { extras: { items: [LIVE_EXTRA] } })
  assert.deepEqual(rest, [])
  assert.equal(row.label, 'Dodatki')
  assert.doesNotMatch(row.before[0], /bez zapisu/)
  assert.match(row.after[0], /można kupić bez zapisu/)

  const [text] = changeDiff(LIVE, { extras: { items: [{ ...LIVE_EXTRA, eu_responsible: 'EU Rep GmbH, Berlin' }] } })
  assert.match(text.after[0], /osoba odpowiedzialna w UE: EU Rep GmbH, Berlin/)
  for (const c of Object.values(SHOP_FIELDS)) {
    const value = c === 'shop_enabled' ? false : 'inna wartość'
    assert.equal(changeDiff(LIVE, { extras: { items: [{ ...LIVE_EXTRA, [c]: value }] } }).length, 1, c)
  }
  assert.deepEqual(changeDiff(LIVE, { extras: { items: [LIVE_EXTRA] } }), [])
  assert.deepEqual(changeDiff(LIVE, { extras: { items: [OLD_CLIENT] } }), [])
})

// ---------------------------------------------------------------- what a runner sees

const PUBLIC_PRODUCER = { name: 'Szwalnia Sp. z o.o.', address: 'ul. Krawiecka 1, 44-100 Gliwice', email: 'gpsr@szwalnia.example', euResponsible: null, safetyInfo: 'Prać w 30°C.' }
const RAW = {
  state: 'published', shopPickup: { place: 'Nieborowice', hours: [], date: '2026-12-06' },
  extras: [
    { id: 'shop', orderUntil: '2026-11-25', shopEnabled: true, producer: PUBLIC_PRODUCER },
    { id: 'entry-only', orderUntil: '2026-11-25', shopEnabled: false, producer: PUBLIC_PRODUCER },
    { id: 'no-data', orderUntil: '2026-11-25', shopEnabled: false, producer: null },
  ],
}

test('SH-13 producerOf: the data when there is any, else null', () => {
  assert.deepEqual(producerOf(STORED), PUBLIC_PRODUCER)
  assert.equal(producerOf({ shop_enabled: false, producer_name: null }), null)
})

test('SH-13 rawForShop: producer data for every extra that has it, only while the shop is live', () => {
  const live = rawForShop(RAW, { live: true, today: '2026-11-25' })
  assert.deepEqual(live.extras.map((x) => [x.id, x.shopEnabled, x.producer]), [
    ['shop', true, PUBLIC_PRODUCER], ['entry-only', false, PUBLIC_PRODUCER], ['no-data', false, undefined],
  ])
  assert.equal('producer' in live.extras[2], false)
  const off = rawForShop(RAW, { live: false, today: '2026-11-25' })
  for (const x of off.extras) {
    assert.equal(x.shopEnabled, false)
    assert.equal('producer' in x, false)
  }
  assert.equal(off.shopPickup, null)
  assert.equal(RAW.extras[0].shopEnabled, true, 'the input is not changed')
})

test('SH-13 rawForShop: the pickup only while a shop product is on sale', () => {
  const pickup = (raw, today) => rawForShop({ ...RAW, ...raw }, { live: true, today }).shopPickup
  assert.deepEqual(pickup({}, '2026-11-25'), RAW.shopPickup)
  assert.equal(pickup({}, '2026-11-26'), null, 'after „Zamówienia do”')
  assert.equal(pickup({ extras: [RAW.extras[1]] }, '2026-11-25'), null, 'nothing in the shop')
  assert.equal(pickup({ state: 'closed' }, '2026-11-25'), null)
  // An event from before the migration.
  assert.deepEqual(rawForShop({ state: 'published', extras: [{ id: 'a', orderUntil: '2026-11-25' }] }, { live: true, today: '2026-11-25' }),
    { state: 'published', extras: [{ id: 'a', orderUntil: '2026-11-25', shopEnabled: false }], shopPickup: null })
})

test('SH-13 payloadWithoutShop drops the staged shop fields and nothing else', () => {
  const payload = { basics: { name: 'Bieg' }, extras: { items: [LIVE_EXTRA] } }
  assert.deepEqual(payloadWithoutShop(payload), { basics: { name: 'Bieg' }, extras: { items: [OLD_CLIENT] } })
  assert.equal(payload.extras.items[0].shop_enabled, true, 'the input is not changed')
  assert.deepEqual(payloadWithoutShop({ basics: {} }), { basics: {} })
  assert.equal(payloadWithoutShop(null), null)
})

// ---------------------------------------------------------------- is it live

const savedDeno = globalThis.Deno
afterEach(() => {
  if (savedDeno === undefined) delete globalThis.Deno
  else globalThis.Deno = savedDeno
})

test('SH-13 shopLiveFor: only on the local test stack until SHOP_FLAG is on, and the off header closes it there', () => {
  const live = (url, sw, headers = {}) => {
    globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: url, REGISTRATION_MONEY_TEST: sw })[k] } }
    return shopLiveFor(new Request('http://localhost/x', { headers }))
  }
  assert.equal(live('https://abc.supabase.co', undefined), false)
  assert.equal(live('https://abc.supabase.co', 'on'), false)
  assert.equal(live('http://kong:8000', undefined), false)
  assert.equal(live('http://kong:8000', 'on'), true)
  assert.equal(live('http://kong:8000', 'on', { 'x-registration-money': 'off' }), false)
})
