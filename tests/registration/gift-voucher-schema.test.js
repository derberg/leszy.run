// Gift voucher („Voucher w prezencie”), Task 1: the schema, the organizer's Płatności setting and the
// read model. LOCAL stack only; every event and address is random, so reruns pass.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { authenticatedClient, localEnv, sessionFor } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedFreeEvent, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { db, rand } from './helpers/orders.js'
import { createClient } from '@supabase/supabase-js'

let owner, sqlClient
before(async () => {
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => { if (sqlClient) await sqlClient.end() })

function sql() {
  if (!sqlClient) sqlClient = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  return sqlClient
}

/** The error a statement raised ({ code, constraint, message }), or null when it ran. */
async function failure(promise) {
  try { await promise } catch (e) { return { code: e.code, constraint: e.constraint_name, message: e.message } }
  return null
}

const paidEvent = () => createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': 9900 } })

async function settingsOf(eventId) {
  const [row] = await sql()`select gift_vouchers_enabled, gift_voucher_days from public.registration_settings where event_id = ${eventId}`
  return row
}

/** A voucher order inserted by hand (service role), as create_voucher_order will write it. */
async function voucherOrder(event, over = {}) {
  const row = {
    event_id: event.eventId, buyer_email: `buyer-${rand()}@test.local`, kind: 'voucher',
    entry_total: 9900, extras_total: 0, donation: 0, total: 9900,
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    gift_category_id: event.categoryIds[0], gift_days: 30, gift_occasion: 'prezent',
    gift_valid_until: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    ...over,
  }
  const [o] = await sql()`insert into public.orders ${sql()(row)} returning *`
  return o
}

const orderInsert = (row) => sql()`insert into public.orders ${sql()(row)}`

test('GV-S1 settings default off and 30 days; days outside 7..90 refused', async () => {
  const event = await paidEvent()
  assert.deepEqual({ ...(await settingsOf(event.eventId)) }, { gift_vouchers_enabled: false, gift_voucher_days: 30 })
  for (const days of [6, 91]) {
    const f = await failure(sql()`update public.registration_settings set gift_voucher_days = ${days} where event_id = ${event.eventId}`)
    assert.equal(f?.code, '23514', String(days))
  }
  for (const days of [7, 90]) {
    await sql()`update public.registration_settings set gift_voucher_days = ${days} where event_id = ${event.eventId}`
    assert.equal((await settingsOf(event.eventId)).gift_voucher_days, days)
  }
  const [c] = await sql()`select held from public.competitions where category_id = ${event.categoryIds[0]}`
  assert.equal(c.held, 0)
  assert.equal((await failure(sql()`update public.competitions set held = -1 where category_id = ${event.categoryIds[0]}`))?.code, '23514')
})

test('GV-S2 anon and authenticated cannot read or write order_acceptances', async () => {
  const event = await paidEvent()
  const order = await voucherOrder(event)
  const [seeded] = await sql()`insert into public.order_acceptances (order_id, kind, text_version, detail, ip, user_agent)
    values (${order.id}, 'gift_voucher_forfeit', 'gift-voucher-forfeit-2026-12', ${sql().json({ validUntil: '2027-02-10T23:00:00Z' })}, '10.0.0.1', 'test')
    returning id`
  const { url, anonKey } = localEnv()
  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
  for (const [name, client] of [['anon', anon], ['authenticated', authenticatedClient()]]) {
    const read = await client.from('order_acceptances').select('*').eq('order_id', order.id)
    assert.equal(read.error?.code, '42501', `${name} select: ${JSON.stringify(read)}`)
    const write = await client.from('order_acceptances')
      .insert({ order_id: order.id, kind: 'service_regulamin', text_version: 'x' })
    assert.equal(write.error?.code, '42501', `${name} insert: ${JSON.stringify(write)}`)
  }
  for (const role of ['anon', 'authenticated']) {
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
      const [r] = await sql()`select has_table_privilege(${role}, 'public.order_acceptances', ${priv}) as ok`
      assert.equal(r.ok, false, `${role} ${priv}`)
    }
  }
  const [rls] = await sql()`select relrowsecurity from pg_class where oid = 'public.order_acceptances'::regclass`
  assert.equal(rls.relrowsecurity, true)
  const svc = await db().from('order_acceptances').select('id, kind, text_version, detail').eq('order_id', order.id)
  assert.equal(svc.error, null)
  assert.deepEqual(svc.data, [{ id: seeded.id, kind: 'gift_voucher_forfeit', text_version: 'gift-voucher-forfeit-2026-12', detail: { validUntil: '2027-02-10T23:00:00Z' } }])
  // One acceptance of each kind per order; an unknown kind or an empty version is refused.
  assert.equal((await failure(sql()`insert into public.order_acceptances (order_id, kind, text_version) values (${order.id}, 'gift_voucher_forfeit', 'v2')`))?.code, '23505')
  assert.equal((await failure(sql()`insert into public.order_acceptances (order_id, kind, text_version) values (${order.id}, 'other', 'v')`))?.code, '23514')
  assert.equal((await failure(sql()`insert into public.order_acceptances (order_id, kind, text_version) values (${order.id}, 'service_regulamin', '')`))?.code, '23514')
})

test('GV-S3 a voucher order without gift columns, or a registration order with them, is refused', async () => {
  const event = await paidEvent()
  const base = {
    event_id: event.eventId, buyer_email: 'k@test.local', entry_total: 9900, extras_total: 0, donation: 0, total: 9900,
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  }
  const gift = {
    gift_category_id: event.categoryIds[0], gift_days: 30, gift_occasion: 'prezent',
    gift_valid_until: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  }
  const refused = async (row, what) => {
    const f = await failure(orderInsert(row))
    assert.equal(f?.code, '23514', what)
    assert.equal(f?.constraint, 'orders_voucher_columns_check', what)
  }
  await refused({ ...base, kind: 'voucher', ...gift, gift_category_id: null }, 'no competition')
  await refused({ ...base, kind: 'voucher', ...gift, gift_occasion: null }, 'no occasion')
  await refused({ ...base, kind: 'registration', gift_occasion: 'prezent' }, 'registration with an occasion')
  // Task 11 fix: a voucher order carries its fixed validity, and no other order does.
  for (const [row, what] of [[{ ...base, kind: 'voucher', ...gift, gift_valid_until: null }, 'voucher without a validity'],
    [{ ...base, kind: 'registration', gift_valid_until: gift.gift_valid_until }, 'registration with a validity']]) {
    const f = await failure(orderInsert(row))
    assert.equal(f?.constraint, 'orders_gift_valid_until_check', what)
  }
  await refused({ ...base, kind: 'registration', gift_dedication: 'Dla Ani' }, 'registration with a dedication')
  await refused({ ...base, kind: 'voucher', ...gift, extras_total: 100, total: 10000 }, 'extras on a voucher')
  await refused({ ...base, kind: 'voucher', ...gift, donation: 100, total: 10000 }, 'donation on a voucher')
  // Column CHECKs: an unknown occasion, 121 characters of dedication, 41 of „Od kogo”.
  assert.equal((await failure(orderInsert({ ...base, kind: 'voucher', ...gift, gift_occasion: 'imieniny' })))?.code, '23514')
  assert.equal((await failure(orderInsert({ ...base, kind: 'voucher', ...gift, gift_dedication: 'ż'.repeat(121) })))?.code, '23514')
  assert.equal((await failure(orderInsert({ ...base, kind: 'voucher', ...gift, gift_from: 'a'.repeat(41) })))?.code, '23514')
  // A well-formed voucher order with a voucher line; a voucher line never names a registration.
  const order = await voucherOrder(event, { gift_dedication: 'ż'.repeat(120), gift_from: 'a'.repeat(40) })
  assert.equal(order.kind, 'voucher')
  const [line] = await sql()`insert into public.order_lines (order_id, kind, amount) values (${order.id}, 'voucher', 9900) returning *`
  assert.equal(line.kind, 'voucher')
  assert.equal(line.registration_id, null)
  const [reg] = await sql()`insert into public.registrations (event_id, category_id, status, consent_state, first_name, last_name, birth_date, gender, email)
    values (${event.eventId}, ${event.categoryIds[0]}, 'confirmed', 'accepted', 'Ola', 'Test', '1990-05-01', 'K', ${`r-${rand()}@test.local`}) returning id`
  const f = await failure(sql()`insert into public.order_lines (order_id, kind, amount, registration_id) values (${order.id}, 'voucher', 9900, ${reg.id})`)
  assert.equal(f?.constraint, 'order_lines_voucher_registration_check')
})

/** A gift voucher row and its competition link, inserted by hand as registration_confirm_voucher will. */
async function giftVoucher(event) {
  const order = await voucherOrder(event)
  const [v] = await sql()`insert into public.vouchers (event_id, code, percent, max_uses, valid_until, gift_order_id, holds_slot)
    values (${event.eventId}, ${`GV-${rand().toUpperCase()}`}, 100, 1, now() + interval '30 days', ${order.id}, true) returning *`
  await sql()`insert into public.voucher_competitions (voucher_id, category_id) values (${v.id}, ${event.categoryIds[0]})`
  return v
}

test('GV-S4 a gift voucher keeps code, percent, valid_until and its link', async () => {
  const event = await paidEvent()
  const v = await giftVoucher(event)
  const guarded = async (statement, what) => {
    const f = await failure(statement)
    assert.equal(f?.message, 'gift_voucher', what)
  }
  await guarded(sql()`update public.vouchers set code = 'OTHER-CODE' where id = ${v.id}`, 'code')
  await guarded(sql()`update public.vouchers set percent = 50 where id = ${v.id}`, 'percent')
  await guarded(sql()`update public.vouchers set max_uses = 2 where id = ${v.id}`, 'max_uses')
  await guarded(sql()`update public.vouchers set valid_until = now() + interval '90 days' where id = ${v.id}`, 'valid_until')
  await guarded(sql()`update public.vouchers set note = 'x' where id = ${v.id}`, 'note')
  await guarded(sql()`update public.vouchers set gift_order_id = null where id = ${v.id}`, 'gift_order_id')
  await guarded(sql()`delete from public.vouchers where id = ${v.id}`, 'delete')
  await guarded(sql()`delete from public.voucher_competitions where voucher_id = ${v.id}`, 'unlink')
  const second = await sql()`select category_id from public.competitions where event_id = ${event.eventId} and category_id <> ${event.categoryIds[0]}`
  const [other] = second.length ? second : await sql()`
    with c as (insert into public.categories (event_id, name, slug) values (${event.eventId}, 'Drugi', ${`drugi-${rand()}`}) returning id)
    insert into public.competitions (category_id, event_id, name, capacity, sort_order) select id, ${event.eventId}, 'Drugi', 10, 1 from c
    returning category_id`
  await guarded(sql()`insert into public.voucher_competitions (voucher_id, category_id) values (${v.id}, ${other.category_id})`, 'second link')
  // What the jobs change stays changeable: the hold, the use, the stamps, disabling.
  await sql()`update public.vouchers set used = 1, holds_slot = false, redeemed_at = now(), reminder_7_sent_at = now(), disabled_at = now() where id = ${v.id}`
  const [after] = await sql()`select code, percent, used, holds_slot from public.vouchers where id = ${v.id}`
  assert.deepEqual({ ...after }, { code: v.code, percent: 100, used: 1, holds_slot: false })
  const links = await sql()`select category_id from public.voucher_competitions where voucher_id = ${v.id}`
  assert.deepEqual(links.map((l) => l.category_id), [event.categoryIds[0]])

  // An ordinary voucher: the organizer edits and deletes it as before.
  const [plain] = await sql()`insert into public.vouchers (event_id, code, percent, max_uses) values (${event.eventId}, ${`PL-${rand().toUpperCase()}`}, 20, 5) returning id`
  await sql()`insert into public.voucher_competitions (voucher_id, category_id) values (${plain.id}, ${event.categoryIds[0]})`
  await sql()`insert into public.voucher_competitions (voucher_id, category_id) values (${plain.id}, ${other.category_id})`
  await sql()`delete from public.voucher_competitions where voucher_id = ${plain.id} and category_id = ${other.category_id}`
  await sql()`update public.vouchers set code = ${`NEW-${rand().toUpperCase()}`} where id = ${plain.id}`
  await sql()`delete from public.vouchers where id = ${plain.id}`
  const [n] = await sql()`select count(*)::int as n from public.vouchers where id = ${plain.id}`
  assert.equal(n.n, 0)

  // vouchers_gift_check: a gift voucher is 100 %, single use, dated, no partner; an ordinary one holds no slot.
  const order = await voucherOrder(event)
  const bad = (cols) => failure(sql()`insert into public.vouchers ${sql()({ event_id: event.eventId, code: `B-${rand().toUpperCase()}`, ...cols })}`)
  assert.equal((await bad({ percent: 50, max_uses: 1, valid_until: new Date(Date.now() + 86_400_000), gift_order_id: order.id }))?.constraint, 'vouchers_gift_check')
  assert.equal((await bad({ percent: 100, max_uses: 2, valid_until: new Date(Date.now() + 86_400_000), gift_order_id: order.id }))?.constraint, 'vouchers_gift_check')
  assert.equal((await bad({ percent: 100, max_uses: 1, gift_order_id: order.id }))?.constraint, 'vouchers_gift_check')
  assert.equal((await bad({ percent: 20, max_uses: 5, holds_slot: true }))?.constraint, 'vouchers_gift_check')
  assert.equal((await bad({ percent: 100, max_uses: 1, valid_until: new Date(Date.now() + 86_400_000), gift_order_id: order.id, holds_slot: true, expired_at: new Date() }))?.constraint, 'vouchers_gift_check')
  // One voucher per gift order.
  assert.equal((await bad({ percent: 100, max_uses: 1, valid_until: new Date(Date.now() + 86_400_000), gift_order_id: (await sql()`select gift_order_id from public.vouchers where id = ${v.id}`)[0].gift_order_id }))?.code, '23505')
})

test('GV-S5 registration_raw carries giftVouchers and held', async () => {
  const free = await createPublishedFreeEvent(owner)
  await sql()`update public.registration_settings set gift_vouchers_enabled = true where event_id = ${free.eventId}`
  let raw = (await db().rpc('registration_raw', { p_event_id: free.eventId })).data
  assert.deepEqual(raw.giftVouchers, { enabled: false, days: 30 })

  const paid = await paidEvent()
  raw = (await db().rpc('registration_raw', { p_event_id: paid.eventId })).data
  assert.deepEqual(raw.giftVouchers, { enabled: false, days: 30 })
  await sql()`update public.registration_settings set gift_vouchers_enabled = true where event_id = ${paid.eventId}`
  raw = (await db().rpc('registration_raw', { p_event_id: paid.eventId })).data
  assert.deepEqual(raw.giftVouchers, { enabled: true, days: 30 })
  assert.ok(raw.competitions.length > 0)
  for (const c of raw.competitions) assert.equal(c.held, 0)
  await sql()`update public.competitions set held = 2 where category_id = ${paid.categoryIds[0]}`
  const pub = (await db().rpc('registration_public', { p_slug: paid.slug })).data
  assert.deepEqual(pub.giftVouchers, { enabled: true, days: 30 })
  assert.equal(pub.competitions.find((c) => c.categoryId === paid.categoryIds[0]).held, 2)
})

test('GV-S6 saving payments with giftVouchersEnabled and giftVoucherDays stages after publish and shows two diff rows', async () => {
  const event = await paidEvent()
  const r = await callFn('save-registration-section', owner,
    { eventId: event.eventId, section: 'payments', value: { giftVouchersEnabled: true, giftVoucherDays: 21 } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual({ ...(await settingsOf(event.eventId)) }, { gift_vouchers_enabled: false, gift_voucher_days: 30 })
  const [pending] = await sql()`select payload, changed_fields from public.registration_pending_changes where event_id = ${event.eventId}`
  assert.deepEqual(pending.payload.payments, { gift_vouchers_enabled: true, gift_voucher_days: 21 })
  assert.deepEqual([...pending.changed_fields].sort(), ['payments.gift_voucher_days', 'payments.gift_vouchers_enabled'])
  const preview = await callFn('publish-registration-event', owner, { eventId: event.eventId, action: 'preview_changes' })
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  const diff = preview.body.data.diff
  assert.ok(diff.some((d) => d.label === 'Vouchery na prezent' && d.before === 'Nie' && d.after === 'Tak'), JSON.stringify(diff))
  assert.ok(diff.some((d) => d.label === 'Ważność vouchera' && d.before === '30 dni' && d.after === '21 dni'), JSON.stringify(diff))
  // „Opublikuj zmiany” applies the staged section through apply_registration_section (publish itself
  // needs a payout account this shortcut event lacks).
  await sql()`select public.apply_registration_section(${event.eventId}, 'payments', ${sql().json(pending.payload.payments)}, false)`
  assert.deepEqual({ ...(await settingsOf(event.eventId)) }, { gift_vouchers_enabled: true, gift_voucher_days: 21 })
  // A payments save without the keys keeps both.
  await sql()`select public.apply_registration_section(${event.eventId}, 'payments', ${sql().json({ payment_window_hours: 24 })}, false)`
  assert.deepEqual({ ...(await settingsOf(event.eventId)) }, { gift_vouchers_enabled: true, gift_voucher_days: 21 })
  // 6 days is refused by the section's validator.
  const bad = await callFn('save-registration-section', owner,
    { eventId: event.eventId, section: 'payments', value: { giftVoucherDays: 6 } })
  assert.equal(bad.status, 422)
  assert.equal(bad.body.fields.giftVoucherDays, 'Ważność vouchera: od 7 do 90 dni.')
})

test('GV-S7 a competition with gift vouchers held is in use, and its limit cannot go below taken + held', async () => {
  const event = await paidEvent()
  const cat = event.categoryIds[0]
  const inUse = async () => (await db().rpc('registration_competition_in_use', { p_category_id: cat })).data
  assert.equal(await inUse(), false)
  // A pending, unexpired voucher order for it.
  const order = await voucherOrder(event)
  assert.equal(await inUse(), true)
  await sql()`update public.orders set expires_at = now() - interval '1 minute' where id = ${order.id}`
  assert.equal(await inUse(), false, 'an expired pending order holds nothing')
  await sql()`update public.competitions set held = 1 where category_id = ${cat}`
  assert.equal(await inUse(), true)

  // taken 2 and held 3: a limit of 4 is refused, 5 is the lowest allowed.
  await sql()`update public.competitions set held = 3, taken = 2 where category_id = ${cat}`
  const [c] = await sql()`select * from public.competitions where category_id = ${cat}`
  const [price] = await sql()`select amount from public.competition_prices where category_id = ${cat}`
  const item = (capacity) => ({
    category_id: cat, name: c.name, kind: 'individual', discipline: c.discipline, distance_label: c.distance_label,
    start_time: '10:00', capacity, min_age: null, max_age: null, is_kids: false, timed: true, gpx_upload_id: null, price: price.amount,
  })
  const apply = (capacity) => sql()`select public.apply_registration_section(${event.eventId}, 'competitions',
    ${sql().json({ pricing_mode: 'fixed', items: [item(capacity)] })}, false)`
  const f = await failure(apply(4))
  assert.match(f?.message ?? '', /^capacity_below_taken:/)
  await apply(5)
  const [after] = await sql()`select capacity from public.competitions where category_id = ${cat}`
  assert.equal(after.capacity, 5)
})
