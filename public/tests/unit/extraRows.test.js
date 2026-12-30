import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addVariant, assignExtraIds, competitionOn, extraRow, extraSold, extrasSection, newExtraRow, pictureError, toggleCompetition, withClubProducer,
} from '../../src/lib/extraRows.js'

const C1 = '11111111-1111-4111-8111-111111111111'
const C2 = '22222222-2222-4222-8222-222222222222'
const X1 = '33333333-3333-4333-8333-333333333333'
const V1 = '44444444-4444-4444-8444-444444444444'
const V2 = '55555555-5555-4555-8555-555555555555'

const server = (over = {}) => ({
  id: X1, name: 'Koszulka', imageUploadId: null, price: 4500, orderUntil: '2027-11-20', categoryIds: [],
  variants: [{ id: V1, label: 'M', stock: 40, sold: 0 }, { id: V2, label: 'L', stock: 100000, sold: 0 }], ...over,
})

test('A5b a server extra becomes a card: price as text, „no limit” as an empty field', () => {
  const r = extraRow(server())
  assert.equal(r.price, '45')
  assert.deepEqual(r.variants.map((v) => [v.label, v.stock]), [['M', '40'], ['L', '']])
  assert.deepEqual(r.saved.variants, [{ id: V1, label: 'M', stock: 40 }, { id: V2, label: 'L', stock: 100000 }])
})

test('A5b a whole new card is sent; an empty limit is MAX_STOCK; an untouched new card is left out without errors', () => {
  const filled = { ...newExtraRow(), name: 'Posiłek', price: '20', orderUntil: '2027-11-20' }
  filled.variants = [{ ...filled.variants[0], label: 'Wege', stock: '' }]
  const s = extrasSection([filled, newExtraRow()], { state: 'draft', eventDate: '2027-12-05' })
  assert.equal(s.ok, true)
  assert.deepEqual(s.value.items, [{
    name: 'Posiłek', description: null, imageUploadId: null, price: '20', orderUntil: '2027-11-20', categoryIds: [], variants: [{ label: 'Wege', stock: 100000 }],
  }])
  assert.deepEqual(s.cardErrors, {})
})

test('W-86 a card carries the description: empty is none, a description alone starts a card, too long is refused on its field', () => {
  const r = extraRow(server({ description: '35 zł to koszt koszulki.' }))
  assert.equal(r.description, '35 zł to koszt koszulki.')
  assert.equal(r.saved.description, '35 zł to koszt koszulki.')
  assert.equal(extraRow(server()).description, '')
  const cleared = extrasSection([{ ...r, description: '  ' }], { state: 'published', eventDate: '2027-12-05' })
  assert.equal(cleared.value.items[0].description, null)
  const long = { ...r, description: 'x'.repeat(501) }
  const s = extrasSection([long], { state: 'draft', eventDate: '2027-12-05' })
  assert.equal(s.cardErrors[r.key].fields.description, 'Opis może mieć najwyżej 500 znaków.')
  assert.equal(s.value.items[0].description, '35 zł to koszt koszulki.')
  const onlyDescription = { ...newExtraRow(), description: 'Opis' }
  assert.ok(extrasSection([onlyDescription], { state: 'draft' }).cardErrors[onlyDescription.key])
})

test('A5b a saved card mid-edit sends its last whole value; the errors name the field and the variant', () => {
  const r = extraRow(server())
  const edited = { ...r, name: '', variants: [{ ...r.variants[0], label: '' }, r.variants[1]] }
  const s = extrasSection([edited], { state: 'draft', eventDate: '2027-12-05' })
  assert.equal(s.value.items[0].name, 'Koszulka')
  assert.equal(s.cardErrors[r.key].fields.name, 'Podaj nazwę dodatku.')
  assert.equal(s.cardErrors[r.key].variants[r.variants[0].key].label, 'Podaj nazwę wariantu.')
  assert.equal(s.cardErrors[r.key].fields.label, undefined)
})

test('A5b an order deadline after the race day is refused on its field', () => {
  const r = { ...extraRow(server()), orderUntil: '2027-12-06' }
  const s = extrasSection([r], { state: 'draft', eventDate: '2027-12-05' })
  assert.equal(s.cardErrors[r.key].fields.orderUntil, 'Zamówienia najpóźniej w dniu zawodów.')
})

test('V-71 a sold variant cannot drop below what sold; the card says so on the variant', () => {
  const r = extraRow(server({ variants: [{ id: V1, label: 'M', stock: 10, sold: 3 }] }))
  assert.equal(extraSold(r), true)
  const s = extrasSection([{ ...r, variants: [{ ...r.variants[0], stock: '2' }] }], { state: 'published', eventDate: '2027-12-05' })
  assert.equal(s.cardErrors[r.key].variants[r.variants[0].key].stock, 'Sprzedano 3: limit nie może być mniejszy.')
  assert.equal(s.value.items[0].variants[0].stock, 10)
})

test('A5b ids from a save reach the cards and variants sent without one; a variant added meanwhile stays new', () => {
  const card = { ...newExtraRow(), name: 'Czapka', price: '30', orderUntil: '2027-11-20' }
  card.variants = [{ ...card.variants[0], label: 'Uni' }]
  const s = extrasSection([card], { state: 'draft' })
  const later = s.rows.map((r) => addVariant(r))
  const next = assignExtraIds(later, s.sentKeys, s.sentVariantKeys, [X1], [[V1]])
  assert.equal(next[0].id, X1)
  assert.deepEqual(next[0].variants.map((v) => v.id), [V1, null])
  assert.equal(next[0].saved.id, X1)
  assert.deepEqual(next[0].saved.variants.map((v) => v.id), [V1])
})

test('A5b competition chips: none chosen means all; turning one off keeps the rest; the last one stays on', () => {
  const all = [C1, C2]
  assert.equal(competitionOn([], C1), true)
  assert.deepEqual(toggleCompetition([], all, C2), [C1])
  assert.deepEqual(toggleCompetition([C1], all, C2), [])
  assert.deepEqual(toggleCompetition([C1], all, C1), [C1])
})

const IMG = '66666666-6666-4666-8666-666666666666'
const SHOP_OFF = { shopEnabled: false, producerName: null, producerAddress: null, producerEmail: null, euResponsible: null, safetyInfo: null }
const PRODUCER = { producerName: 'Szwalnia', producerAddress: 'ul. Krawiecka 1, Gliwice', producerEmail: 'gpsr@szwalnia.example' }
const LIVE = { state: 'draft', eventDate: '2027-12-05', shopLive: true }

test('SH-66 while the shop is live every item carries the six shop fields, blank ones as null; while it is not, none', () => {
  const on = server({ imageUploadId: IMG, shopEnabled: true, ...PRODUCER, safetyInfo: 'Prać w 30°C.' })
  const plain = { ...newExtraRow(), name: 'Posiłek', price: '20', orderUntil: '2027-11-20' }
  plain.variants = [{ ...plain.variants[0], label: 'Wege' }]
  const rows = [extraRow(on), plain]
  const live = extrasSection(rows, LIVE)
  assert.equal(live.ok, true)
  const shopOf = (x) => Object.fromEntries(Object.keys(SHOP_OFF).map((k) => [k, x[k]]))
  assert.deepEqual(shopOf(live.value.items[0]), { shopEnabled: true, ...PRODUCER, euResponsible: null, safetyInfo: 'Prać w 30°C.' })
  assert.deepEqual(shopOf(live.value.items[1]), SHOP_OFF)

  const off = extrasSection(rows, { ...LIVE, shopLive: false })
  assert.equal(off.ok, true)
  assert.deepEqual(off.cardErrors, {})
  for (const x of off.value.items) assert.deepEqual(Object.keys(x).filter((k) => k in SHOP_OFF), [])

  // A half-typed card sends its last whole value: without the shop's fields too.
  const typing = extrasSection([{ ...rows[0], price: 'x' }], { ...LIVE, shopLive: false })
  assert.equal(typing.value.items.length, 1)
  assert.equal(typing.value.items[0].id, rows[0].id)
  assert.deepEqual(Object.keys(typing.value.items[0]).filter((k) => k in SHOP_OFF), [])
})

test('SH-81 a loaded shop product that lost its picture is marked, and nothing else', () => {
  const lost = extraRow(server({ shopEnabled: true, ...PRODUCER }))
  assert.deepEqual(pictureError(lost, LIVE), { fields: { imageUploadId: 'Dodaj zdjęcie produktu.' }, variants: {} })
  assert.equal(pictureError({ ...lost, imageUploadId: IMG }, LIVE), null)
  assert.equal(pictureError({ ...lost, shopEnabled: false }, LIVE), null)
  assert.equal(pictureError(lost, { ...LIVE, shopLive: false }), null)
})

test('SH-67 the switch on without a price, picture or producer names each field, and the last whole value is sent', () => {
  const r = extraRow(server({ price: 0 }))
  const s = extrasSection([{ ...r, shopEnabled: true }], LIVE)
  assert.deepEqual(s.cardErrors[r.key].fields, {
    price: 'W sklepiku cena musi być wyższa od 0.', imageUploadId: 'Dodaj zdjęcie produktu.',
    producerName: 'Podaj dane producenta.', producerAddress: 'Podaj dane producenta.', producerEmail: 'Podaj dane producenta.',
  })
  assert.equal(s.value.items[0].shopEnabled, false)
  const whole = extrasSection([{ ...r, price: '80', imageUploadId: IMG, shopEnabled: true, ...PRODUCER }], LIVE)
  assert.deepEqual(whole.cardErrors, {})
  assert.equal(whole.value.items[0].shopEnabled, true)
})

test('SH-67 a wrong producer e-mail is refused with the switch off too; a producer alone starts a card', () => {
  const r = { ...extraRow(server()), producerEmail: 'gpsr@szwalnia' }
  assert.deepEqual(extrasSection([r], LIVE).cardErrors[r.key].fields, { producerEmail: 'Podaj poprawny adres e-mail.' })
  const card = { ...newExtraRow(), producerName: 'Szwalnia' }
  assert.ok(extrasSection([card], LIVE).cardErrors[card.key])
})

test('SH-68 „Producentem jest klub” replaces name, address and e-mail as one set: what is not known becomes blank, the rest of the card stays', () => {
  const row = { ...extraRow(server()), producerName: 'Szwalnia', producerAddress: 'ul. Krawiecka 1', producerEmail: 'gpsr@szwalnia.example', euResponsible: 'Importer UE', safetyInfo: 'Prać w 30°C.' }
  const set = (r) => [r.producerName, r.producerAddress, r.producerEmail]
  assert.deepEqual(set(withClubProducer(row, { name: 'Klub Leśny', address: 'ul. Leśna 1', email: 'klub@las.example' })), ['Klub Leśny', 'ul. Leśna 1', 'klub@las.example'])
  const admin = withClubProducer(row, { name: 'Klub Leśny', address: undefined, email: null })
  assert.deepEqual(set(admin), ['Klub Leśny', '', ''])
  assert.deepEqual({ ...admin, producerName: 'Szwalnia', producerAddress: 'ul. Krawiecka 1', producerEmail: 'gpsr@szwalnia.example' }, row)
  assert.deepEqual(set(withClubProducer(row, {})), ['', '', ''])
})
