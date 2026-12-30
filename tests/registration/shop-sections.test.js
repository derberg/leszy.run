// Extras shop („Sklepik”), task 2: the shop's product data through save-registration-section, staging
// and publishing, and what /api/event and the organizer preview serve of it. LOCAL stack only; every
// event is random, so reruns pass.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EDGE_PROXY, localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedFreeEvent } from './helpers/registrationFixtures.js'
import { db } from './helpers/orders.js'
import { mergePending } from '../../public/src/lib/eventPageModel.js'

const PRODUCER = {
  producerName: 'Szwalnia Sp. z o.o.', producerAddress: 'ul. Krawiecka 1, 44-100 Gliwice', producerEmail: 'gpsr@szwalnia.example',
  euResponsible: null, safetyInfo: 'Prać w 30°C.',
}
const PUBLIC_PRODUCER = {
  name: PRODUCER.producerName, address: PRODUCER.producerAddress, email: PRODUCER.producerEmail, euResponsible: null, safetyInfo: 'Prać w 30°C.',
}
const STORED = {
  shop_enabled: true, producer_name: PRODUCER.producerName, producer_address: PRODUCER.producerAddress,
  producer_email: PRODUCER.producerEmail, eu_responsible: null, safety_info: 'Prać w 30°C.',
}
const OFFICE = { sameAsEvent: true, hours: [{ date: '2027-01-28', from: '17:00', to: '20:00' }] }
const PICKUP_LABEL = 'Sklepik: podaj miejsce i godziny biura zawodów'

let owner, eventApi, hadPayout = true, clubId
before(async () => {
  const { url, anonKey } = localEnv()
  process.env.VITE_SUPABASE_URL = url
  process.env.VITE_SUPABASE_ANON_KEY = anonKey
  process.env.REGISTRATION_MONEY_TEST = 'on'
  ;({ default: eventApi } = await import('../../public/api/event.js'))
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
  // A priced extra takes money, so publishing needs the club's payout details.
  clubId = (await db().from('clubs').select('id').eq('slug', 'zatyrani-test').single().throwOnError()).data.id
  hadPayout = (await db().from('club_payout_details').select('club_id').eq('club_id', clubId).throwOnError()).data.length > 0
  if (!hadPayout) {
    const r = await callFn('update-club-payout', owner, { clubId, legalName: 'Stowarzyszenie Testowe', nip: '5260250274', address: 'ul. Leśna 1, 44-100 Gliwice' })
    assert.equal(r.status, 200, JSON.stringify(r.body))
  }
})
after(async () => {
  if (!hadPayout) await db().from('club_payout_details').delete().eq('club_id', clubId)
})

async function call(fn, body, headers = {}) {
  const res = await fetch(`${localEnv().functionsUrl}/${fn}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...EDGE_PROXY, cookie: owner.cookie, ...headers }, body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}
const OFF = { 'x-registration-money': 'off' }
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.data }
const save = (eventId, value, headers) => call('save-registration-section', { eventId, section: 'extras', value }, headers)
const publish = (eventId, over = {}) => call('publish-registration-event', { eventId, action: 'publish', ...over })
const publishChanges = (eventId) => publish(eventId, { action: 'publish_changes', notify: { send: false } })

async function getEvent(slug, headers = {}) {
  const res = { statusCode: 0, setHeader() {}, end(body) { this.body = body } }
  await eventApi({ url: `/api/event?slug=${slug}`, method: 'GET', headers }, res)
  return { status: res.statusCode, body: JSON.parse(res.body) }
}

async function image(eventId) {
  const { data } = await db().from('registration_uploads')
    .insert({ event_id: eventId, kind: 'extra', path: `${eventId}/extra/${crypto.randomUUID()}.jpg` }).select('id').single().throwOnError()
  return data.id
}
const shirt = (event, over = {}) => ({
  name: 'Koszulka', price: '80', orderUntil: event.eventDate, categoryIds: [], variants: [{ label: 'M', stock: 10 }], ...over,
})
const shopShirt = async (event, over = {}) =>
  shirt(event, { imageUploadId: await image(event.eventId), shopEnabled: true, ...PRODUCER, ...over })
/** The shop columns of the event's one extra. */
async function stored(eventId) {
  const { data } = await db().from('extras').select(Object.keys(STORED).join(', ')).eq('event_id', eventId).single().throwOnError()
  return data
}
const draft = (over) => createPublishedFreeEvent(owner, { publish: false, office: OFFICE, ...over })
/** The items a client older than the shop sends for the event's extras: ids, none of the shop's keys. */
async function oldClientItems(event, over = {}) {
  const { extras } = ok(await call('get-registration-event', { eventId: event.eventId }))
  return extras.map((x) => shirt(event, {
    id: x.id, imageUploadId: x.imageUploadId, variants: x.variants.map(({ id, label, stock }) => ({ id, label, stock })), ...over,
  }))
}

test('SH-9 a draft saves the shop fields and the wizard reads them back; the switch is refused without a producer, and while the shop is not live', async () => {
  const event = await draft()
  const good = await shopShirt(event)
  const bad = await save(event.eventId, { items: [{ ...good, producerName: ' ', price: '0', imageUploadId: null }] })
  assert.equal(bad.status, 422)
  assert.deepEqual(bad.body.fields, {
    price: 'W sklepiku cena musi być wyższa od 0.', imageUploadId: 'Dodaj zdjęcie produktu.', producerName: 'Podaj dane producenta.',
  })
  const off = await save(event.eventId, { items: [good] }, OFF)
  assert.equal(off.status, 422)
  assert.deepEqual(Object.keys(off.body.fields), ['shopEnabled'])

  ok(await save(event.eventId, { items: [good] }))
  assert.deepEqual(await stored(event.eventId), STORED)
  const read = ok(await call('get-registration-event', { eventId: event.eventId }))
  assert.equal(read.shopLive, true)
  const { shopEnabled, producerName, producerAddress, producerEmail, euResponsible, safetyInfo } = read.extras[0]
  assert.deepEqual({ shopEnabled, producerName, producerAddress, producerEmail, euResponsible, safetyInfo }, { shopEnabled: true, ...PRODUCER })
  assert.equal(ok(await call('get-registration-event', { eventId: event.eventId }, OFF)).shopLive, false)
})

test('SH-10 a draft item without the new keys keeps what is stored, and cannot break the shop\'s rules', async () => {
  const event = await draft()
  ok(await save(event.eventId, { items: [await shopShirt(event)] }))
  for (const headers of [{}, OFF]) {
    ok(await save(event.eventId, { items: await oldClientItems(event, { name: 'Koszulka 2027' }) }, headers))
    assert.deepEqual(await stored(event.eventId), STORED)
  }
  const free = await save(event.eventId, { items: await oldClientItems(event, { price: '0' }) })
  assert.equal(free.status, 422)
  assert.equal(free.body.fields.price, 'W sklepiku cena musi być wyższa od 0.')
  // Keys that are sent are written, a blank as null.
  ok(await save(event.eventId, { items: (await oldClientItems(event)).map((x) => ({ ...x, shopEnabled: false, producerName: '' })) }))
  assert.deepEqual(await stored(event.eventId), { ...STORED, shop_enabled: false, producer_name: null })
})

test('SH-11 the first publish with a shop product waits for the pickup place and hours', async () => {
  const event = await draft({ office: null })
  ok(await save(event.eventId, { items: [await shopShirt(event)] }))
  const r = await publish(event.eventId)
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.deepEqual(r.body.blocking, [{ key: 'shop_pickup', label: PICKUP_LABEL }])
  ok(await call('save-registration-section', { eventId: event.eventId, section: 'office', value: OFFICE }))
  assert.equal(ok(await publish(event.eventId)).state, 'published')
})

test('SH-12 published: the switch is staged, shown as „Dodatki”, kept by an old client\'s save, and applied', async () => {
  const event = await createPublishedFreeEvent(owner, { office: OFFICE })
  ok(await save(event.eventId, { items: [shirt(event)] }))
  ok(await publishChanges(event.eventId))
  assert.equal((await stored(event.eventId)).shop_enabled, false)

  const [item] = await oldClientItems(event)
  ok(await save(event.eventId, { items: [{ ...item, imageUploadId: await image(event.eventId), shopEnabled: true, ...PRODUCER }] }))
  assert.equal((await stored(event.eventId)).shop_enabled, false, 'staged only')
  const { diff } = ok(await publish(event.eventId, { action: 'preview_changes' }))
  assert.deepEqual(diff.map((d) => d.label), ['Dodatki'])
  assert.match(diff[0].after[0], /można kupić bez zapisu, producent: Szwalnia Sp\. z o\.o\./)

  const { data: staged } = await db().from('registration_pending_changes').select('payload').eq('event_id', event.eventId).single().throwOnError()
  const imageUploadId = staged.payload.extras.items[0].image_upload_id
  ok(await save(event.eventId, { items: [{ ...item, name: 'Koszulka 2027', imageUploadId }] }))
  ok(await publishChanges(event.eventId))
  assert.deepEqual(await stored(event.eventId), STORED)

  // The office hours go away: the changes wait.
  ok(await call('save-registration-section', { eventId: event.eventId, section: 'office', value: { hours: [] } }))
  const r = await publishChanges(event.eventId)
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.deepEqual(r.body.blocking, [{ key: 'shop_pickup', label: PICKUP_LABEL }])
})

test('SH-132 removing an extra or a variant that only expired or cancelled orders name: 409 says that orders use it and how to end its sale', async () => {
  const event = await createPublishedFreeEvent(owner, { office: OFFICE })
  ok(await save(event.eventId, { items: [shirt(event, { variants: [{ label: 'M', stock: 10 }, { label: 'L', stock: 10 }] })] }))
  ok(await publishChanges(event.eventId))
  const [item] = await oldClientItems(event)
  const [M, L] = item.variants
  const setState = (state) => db().from('registration_settings').update({ state }).eq('event_id', event.eventId).throwOnError()
  const says = (r) => {
    assert.deepEqual([r.status, r.body.code], [409, 'locked'], JSON.stringify(r.body))
    assert.match(r.body.error, /zamówienia, także wygasłe i anulowane\..*„Zamówienia do”.*limit 0/)
  }
  // A shop order and a runner's, both over: nothing is sold, the lines stay.
  for (const order of [
    { kind: 'shop', status: 'expired', entry_total: 0, extras_total: 8000, total: 8000 },
    { kind: 'registration', status: 'cancelled', entry_total: 6000, extras_total: 8000, total: 14000 },
  ]) {
    await db().from('order_lines').delete().eq('extra_variant_id', M.id).throwOnError()
    const { data } = await db().from('orders').insert({
      event_id: event.eventId, buyer_email: 'sklep-usun@test.local', donation: 0, expires_at: new Date().toISOString(), ...order,
    }).select('id').single().throwOnError()
    await db().from('order_lines').insert({ order_id: data.id, kind: 'extra', extra_variant_id: M.id, qty: 1, amount: 8000 }).throwOnError()
    for (const items of [[], [{ ...item, variants: [L] }]]) {
      ok(await save(event.eventId, { items }))
      says(await publishChanges(event.eventId))
      await setState('draft')
      const refused = await save(event.eventId, { items })
      await setState('published')
      says(refused)
    }
  }
  // What the message offers is accepted while the order is there.
  ok(await save(event.eventId, { items: [{ ...item, orderUntil: '2020-01-01', variants: [{ ...M, stock: 0 }, L] }] }))
  ok(await publishChanges(event.eventId))
})

/** A published event whose one plain extra is live, and that extra as an old client sends it. */
async function publishedWithShirt() {
  const event = await createPublishedFreeEvent(owner, { office: OFFICE })
  ok(await save(event.eventId, { items: [shirt(event, { imageUploadId: await image(event.eventId) })] }))
  ok(await publishChanges(event.eventId))
  const [item] = await oldClientItems(event)
  return { event, item }
}

test('SH-10 published, the shop closed meanwhile: an old client\'s save keeps the staged switch and producer, and they are published', async () => {
  const { event, item } = await publishedWithShirt()
  ok(await save(event.eventId, { items: [{ ...item, shopEnabled: true, ...PRODUCER }] }))
  ok(await save(event.eventId, { items: [{ ...item, name: 'Koszulka 2027' }] }, OFF))
  ok(await publishChanges(event.eventId))
  assert.deepEqual(await stored(event.eventId), STORED)
})

test('SH-10 published: an old client\'s save keeps the shop fields of a new, still staged extra, and they are published', async () => {
  for (const headers of [{}, OFF]) {
    const event = await createPublishedFreeEvent(owner, { office: OFFICE })
    const imageUploadId = await image(event.eventId)
    ok(await save(event.eventId, { items: [shirt(event, { imageUploadId, shopEnabled: true, ...PRODUCER })] }))
    ok(await save(event.eventId, { items: [shirt(event, { imageUploadId, price: '90' })] }, headers))
    ok(await publishChanges(event.eventId))
    assert.deepEqual(await stored(event.eventId), STORED)
  }
})

test('SH-9 the shop\'s rules run on the values as they will be stored: a field error on save, for a draft and a published event', async () => {
  const inDraft = await draft()
  ok(await save(inDraft.eventId, { items: [await shopShirt(inDraft)] }))
  const { event, item } = await publishedWithShirt()
  ok(await save(event.eventId, { items: [{ ...item, shopEnabled: true, ...PRODUCER }] }))
  for (const [eventId, x] of [[inDraft.eventId, (await oldClientItems(inDraft))[0]], [event.eventId, item]]) {
    for (const headers of [{}, OFF]) {
      const blank = await save(eventId, { items: [{ ...x, producerName: '' }] }, headers)
      assert.equal(blank.status, 422)
      assert.deepEqual(blank.body.fields, { producerName: 'Podaj dane producenta.' })
      const free = await save(eventId, { items: [{ ...x, price: '0' }] }, headers)
      assert.equal(free.status, 422)
      assert.deepEqual(free.body.fields, { price: 'W sklepiku cena musi być wyższa od 0.' })
    }
  }
})

test('SH-13 /api/event and the preview: producer data for every extra that has it, the pickup while the shop sells, neither while it is not live', async () => {
  const event = await draft()
  ok(await save(event.eventId, { items: [
    await shopShirt(event), shirt(event, { name: 'Kubek', ...PRODUCER }), shirt(event, { name: 'Medal' }),
  ] }))
  const slug = new URL(ok(await publish(event.eventId)).url).pathname.split('/').pop()
  const pickup = { place: 'Nieborowice', date: event.eventDate, hours: [{ ...OFFICE.hours[0], note: null }] }
  const seen = (raw) => [raw.extras.map((x) => [x.name, x.shopEnabled, 'producer' in x ? x.producer : 'absent']), raw.shopPickup]
  const live = [[['Koszulka', true, PUBLIC_PRODUCER], ['Kubek', false, PUBLIC_PRODUCER], ['Medal', false, 'absent']], pickup]
  const off = [[['Koszulka', false, 'absent'], ['Kubek', false, 'absent'], ['Medal', false, 'absent']], null]

  const page = await getEvent(slug)
  assert.equal(page.status, 200)
  assert.deepEqual(seen(page.body), live)
  assert.deepEqual(seen((await getEvent(slug, OFF)).body), off)
  assert.ok(!JSON.stringify((await getEvent(slug, OFF)).body).includes('Szwalnia'))
  const preview = async (headers) => ok(await call('preview-registration-event', { eventId: event.eventId, withPending: true }, headers)).raw
  assert.deepEqual(seen(await preview()), live)
  assert.deepEqual(seen(await preview(OFF)), off)

  // „Zamówienia do” passed: nothing on sale, no pickup.
  await db().from('extras').update({ order_until: '2020-01-01' }).eq('event_id', event.eventId).throwOnError()
  assert.equal((await getEvent(slug)).body.shopPickup, null)
})

test('SH-15 the preview lays the staged switch over the live page, and drops it while the shop is not live', async () => {
  const event = await createPublishedFreeEvent(owner, { office: OFFICE })
  ok(await save(event.eventId, { items: [await shopShirt(event)] }))
  const shown = async (headers) => {
    const { raw, pending } = ok(await call('preview-registration-event', { eventId: event.eventId, withPending: true }, headers))
    return mergePending(raw, pending)
  }
  const on = await shown()
  assert.equal(on.extras[0].shopEnabled, true)
  assert.deepEqual(on.extras[0].producer, PUBLIC_PRODUCER)
  assert.equal(on.shopPickup.place, 'Nieborowice')
  const off = await shown(OFF)
  assert.equal(off.extras[0].shopEnabled, false)
  assert.equal('producer' in off.extras[0], false)
  assert.equal(off.shopPickup, null)
})
