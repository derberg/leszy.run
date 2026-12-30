// Extras shop („Sklepik”), task 1: the schema and registration_shop_pickup, with its JS twin pickupOf.
// LOCAL stack only; every event and address is random, so reruns pass.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { localEnv, sessionFor } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedFreeEvent, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { rand } from './helpers/orders.js'
import { pickupOf } from '../../supabase/functions/_shared/registration/shop.js'

let owner, sqlClient, event
before(async () => {
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
  event = await createPublishedPaidEvent(owner)
})
after(async () => { if (sqlClient) await sqlClient.end() })

function sql() {
  if (!sqlClient) sqlClient = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  return sqlClient
}

/** The statement must be refused by exactly this CHECK. */
async function refused(statement, constraint, what) {
  await assert.rejects(statement, (e) => {
    assert.equal(e.code, '23514', `${what}: ${e.message}`)
    assert.equal(e.constraint_name, constraint, what)
    return true
  }, what)
}

const PRODUCER = { producer_name: 'Szwalnia Sp. z o.o.', producer_address: 'ul. Krawiecka 1, 44-100 Gliwice', producer_email: 'gpsr@szwalnia.example' }

const insertExtra = (over) => sql()`insert into public.extras ${sql()({
  event_id: event.eventId, name: 'Koszulka', price: 8000, order_until: '2099-01-01', ...over,
})} returning *`

const insertOrder = (over) => sql()`insert into public.orders ${sql()({
  event_id: event.eventId, buyer_email: `shop-${rand()}@test.local`, kind: 'shop',
  entry_total: 0, extras_total: 11500, donation: 0, total: 11500,
  expires_at: new Date(Date.now() + 86_400_000).toISOString(), ...over,
})} returning *`

test('SH-6 an extra is not in the shop by default, and joins it only priced and with its producer', async () => {
  const [plain] = await insertExtra({ price: 0 })
  assert.equal(plain.shop_enabled, false)
  for (const col of ['producer_name', 'producer_address', 'producer_email', 'eu_responsible', 'safety_info']) assert.equal(plain[col], null, col)

  await refused(insertExtra({ shop_enabled: true, ...PRODUCER, price: 0 }), 'extras_shop_check', 'price 0')
  for (const col of Object.keys(PRODUCER)) {
    await refused(insertExtra({ shop_enabled: true, ...PRODUCER, [col]: null }), 'extras_shop_check', `no ${col}`)
  }
  const [good] = await insertExtra({ shop_enabled: true, ...PRODUCER })
  assert.equal(good.shop_enabled, true)
  await refused(sql()`update public.extras set price = 0 where id = ${good.id}`, 'extras_shop_check', 'price set to 0 later')
  await refused(sql()`update public.extras set producer_email = null where id = ${good.id}`, 'extras_shop_check', 'e-mail cleared later')
  await sql()`update public.extras set shop_enabled = false, producer_email = null where id = ${good.id}`
})

test('SH-6 the product texts have limits, and a blank text is no text', async () => {
  const limits = { producer_name: 120, producer_address: 200, producer_email: 254, eu_responsible: 300, safety_info: 1000 }
  for (const [col, max] of Object.entries(limits)) {
    const [row] = await insertExtra({ [col]: 'ż'.repeat(max) })
    assert.equal(row[col].length, max, col)
    for (const [what, value] of [['too long', 'ż'.repeat(max + 1)], ['empty', ''], ['untrimmed', ' a']]) {
      await refused(insertExtra({ [col]: value }), `extras_${col}_check`, `${col} ${what}`)
    }
  }
})

test('SH-7 a shop order is extras only: no entry, donation, tier or zero total', async () => {
  const [good] = await insertOrder({})
  assert.equal(good.kind, 'shop')
  assert.equal(good.pickup_notice_sent_at, null)
  assert.equal(good.pickup_told, null)

  await refused(insertOrder({ donation: 500, total: 12000 }), 'orders_shop_check', 'a donation')
  await refused(insertOrder({ entry_total: 500, total: 12000 }), 'orders_shop_check', 'an entry total')
  await refused(insertOrder({ extras_total: 0, total: 0 }), 'orders_shop_check', 'total 0')
  await refused(insertOrder({ tier_id: event.tierId }), 'orders_shop_check', 'a tier')
  await refused(insertOrder({ kind: 'sklep' }), 'orders_kind_check', 'an unknown kind')
  // The shop's CHECK leaves the other kinds alone: a registration order keeps its donation and tier.
  const [reg] = await insertOrder({ kind: 'registration', entry_total: 6000, donation: 500, total: 18000, tier_id: event.tierId })
  assert.equal(reg.kind, 'registration')
})

test('SH-7 a shop order holds an extra line with no registration, and the pickup tick with what was shown', async () => {
  const [order] = await insertOrder({})
  const [extra] = await insertExtra({ shop_enabled: true, ...PRODUCER })
  const [variant] = await sql()`insert into public.extra_variants (extra_id, label, stock) values (${extra.id}, 'L', 5) returning id`
  const [line] = await sql()`insert into public.order_lines (order_id, kind, extra_variant_id, qty, amount)
    values (${order.id}, 'extra', ${variant.id}, 1, 11500) returning *`
  assert.equal(line.registration_id, null)

  const detail = { place: 'Boisko', hours: [{ date: '2027-05-14', from: '17:00', to: '20:00', note: null }], date: '2027-05-15' }
  const [tick] = await sql()`insert into public.order_acceptances (order_id, kind, text_version, detail)
    values (${order.id}, 'pickup_only', 'pickup-only-2026-12', ${sql().json(detail)}) returning kind, detail`
  assert.deepEqual({ ...tick }, { kind: 'pickup_only', detail })
  for (const kind of ['service_regulamin', 'gift_voucher_forfeit']) {
    await sql()`insert into public.order_acceptances (order_id, kind, text_version) values (${order.id}, ${kind}, 'v')`
  }
  // The buyer ticks again when the pickup changes before the payment; every other tick is given once.
  await sql()`insert into public.order_acceptances (order_id, kind, text_version, detail)
    values (${order.id}, 'pickup_only', 'pickup-only-2026-12', ${sql().json({ ...detail, place: 'Hala' })})`
  for (const kind of ['service_regulamin', 'gift_voucher_forfeit']) {
    await assert.rejects(sql()`insert into public.order_acceptances (order_id, kind, text_version) values (${order.id}, ${kind}, 'v')`,
      { code: '23505', constraint_name: 'order_acceptances_order_kind_key' }, `${kind} twice`)
  }
  await refused(sql()`insert into public.order_acceptances (order_id, kind, text_version) values (${order.id}, 'other', 'v')`,
    'order_acceptances_kind_check', 'an unknown kind')
})

const dbPickup = async (eventId) => (await sql()`select public.registration_shop_pickup(${eventId}) as p`)[0].p

/** The pickup from both sides: SQL from the live rows, JS from get-registration-event. They must agree. */
async function bothPickups(eventId, what) {
  const r = await callFn('get-registration-event', owner, { eventId })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const js = pickupOf(r.body.data.settings, r.body.data.officeHours)
  const db = await dbPickup(eventId)
  assert.deepEqual(js, db, what)
  return db
}

test('SH-8 registration_shop_pickup names where and when buyers collect, as pickupOf does', async () => {
  const e = await createPublishedFreeEvent(owner, {
    placeDetails: 'Boisko, ul. Leśna 1',
    office: {
      sameAsEvent: true,
      hours: [
        { date: '2027-01-29', from: '07:00', to: '09:00', note: 'pakiety' }, { date: '2027-01-28', from: '17:00', to: '20:00' },
        { date: '2027-01-29', from: '07:00', to: '09:00', note: 'dzieci' }, { date: '2027-01-29', from: '07:00', to: '09:00' },
      ],
    },
  })
  assert.deepEqual(await bothPickups(e.eventId, 'at the event'), {
    place: 'Nieborowice, Boisko, ul. Leśna 1', date: e.eventDate,
    hours: [
      { date: '2027-01-28', from: '17:00', to: '20:00', note: null },
      { date: '2027-01-29', from: '07:00', to: '09:00', note: null },
      { date: '2027-01-29', from: '07:00', to: '09:00', note: 'dzieci' },
      { date: '2027-01-29', from: '07:00', to: '09:00', note: 'pakiety' },
    ],
  })
  const set = (cols) => sql()`update public.registration_settings set ${sql()(cols)} where event_id = ${e.eventId}`
  await set({ place_details: null })
  assert.equal((await bothPickups(e.eventId, 'no details')).place, 'Nieborowice')
  await set({ office_address: 'SP nr 4, ul. Szkolna 4' })
  assert.equal((await bothPickups(e.eventId, 'an unused address')).place, 'Nieborowice')
  await set({ office_same_as_event: false })
  assert.equal((await bothPickups(e.eventId, 'own office')).place, 'SP nr 4, ul. Szkolna 4')

  // NULL: the office is elsewhere without an address, no place at all, no office hours, no such event.
  await set({ office_address: null })
  assert.equal(await bothPickups(e.eventId, 'elsewhere, no address'), null)
  await set({ office_same_as_event: true, town_label: null })
  assert.equal(await bothPickups(e.eventId, 'no place'), null)
  await set({ town_label: 'Nieborowice' })
  assert.ok(await bothPickups(e.eventId, 'complete again'))
  await sql()`delete from public.office_hours where event_id = ${e.eventId}`
  assert.equal(await bothPickups(e.eventId, 'no office hours'), null)
  assert.equal(await dbPickup('00000000-0000-4000-8000-000000000000'), null)
})

test('SH-8 registration_shop_pickup shows Warsaw hours in summer and winter', async () => {
  const e = await createPublishedFreeEvent(owner)
  await sql()`insert into public.office_hours (event_id, starts_at, ends_at) values
    (${e.eventId}, '2027-07-01T05:00:00Z', '2027-07-01T22:00:00Z'), (${e.eventId}, '2027-01-01T05:00:00Z', '2027-01-01T07:30:00Z')`
  assert.deepEqual((await bothPickups(e.eventId, 'both seasons')).hours, [
    { date: '2027-01-01', from: '06:00', to: '08:30', note: null },
    { date: '2027-07-01', from: '07:00', to: '00:00', note: null },
  ])
})

test('SH-8 registration_shop_pickup is internal and stable', async () => {
  const fn = 'public.registration_shop_pickup(uuid)'
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const [r] = await sql()`select has_function_privilege(${role}, ${fn}, 'EXECUTE') as ok`
    assert.equal(r.ok, false, role)
  }
  const [p] = await sql()`select provolatile from pg_proc where oid = ${fn}::regprocedure`
  assert.equal(p.provolatile, 's')
})
