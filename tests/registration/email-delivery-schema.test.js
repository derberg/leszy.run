// E-mail delivery issues, task 2: the email_delivery_events table, registration_email_issues() and
// its 30-day purge (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md §3, §7).
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { admin, localEnv, sessionFor, authenticatedClient } from './helpers/stack.js'
import { acceptAgreement, createPublishedFreeEvent, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { orderOk, runnerEmail, profileFor } from './helpers/orders.js'

const db = () => admin()
const hash = (address) => crypto.createHash('sha256').update(address.toLowerCase(), 'utf8').digest('hex')
const warsawToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(new Date())
const isoDay = (offset) => {
  const [y, m, d] = warsawToday().split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10)
}
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString()

let owner
before(async () => {
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})

async function freeRunner() {
  const event = await createPublishedFreeEvent(owner)
  const { data: consents } = await db().from('event_consents').select('id').eq('event_id', event.eventId)
  const email = `Delivery-${crypto.randomBytes(4).toString('hex')}@Test.local`
  const { data, error } = await db().rpc('register_free', {
    p_category_id: event.categoryIds[0],
    p_people: [{ firstName: 'Ola', lastName: 'Leśna', birthDate: '1990-05-01', gender: 'K', email, phone: '600100200', club: 'Klub' }],
    p_profile_id: null,
    p_meta: { consentIds: consents.map((c) => c.id), ip: '203.0.113.9', userAgent: 'UA' },
  })
  assert.ifError(error)
  const { data: reg } = await db().from('registrations').select('id, email').eq('id', data.registrations[0].id).single()
  return { event, regId: reg.id, email: reg.email }
}

const row = (over) => ({
  sg_event_id: `sg-${crypto.randomUUID()}`,
  sg_message_id: `msg-${crypto.randomUUID()}`,
  kind: 'free_confirmation',
  to_role: 'runner',
  outcome: 'bounced',
  reason: '550 mailbox unavailable',
  occurred_at: minutesAgo(10),
  ...over,
})

async function insert(rows) {
  const r = await db().from('email_delivery_events').insert(rows)
  assert.ifError(r.error)
}

async function issues(eventId) {
  const r = await db().rpc('registration_email_issues', { p_event: eventId })
  assert.ifError(r.error)
  return r.data
}

test('anon and authenticated can neither read nor write email_delivery_events nor call registration_email_issues', async () => {
  const { url, anonKey } = localEnv()
  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
  for (const [who, client] of [['anon', anon], ['authenticated', authenticatedClient()]]) {
    const sel = await client.from('email_delivery_events').select('id').limit(1)
    assert.ok(sel.error, `${who} select refused`)
    assert.match(sel.error.message, /permission denied/)
    const ins = await client.from('email_delivery_events').insert(row({ registration_id: crypto.randomUUID(), event_id: crypto.randomUUID() }))
    assert.ok(ins.error, `${who} insert refused`)
    assert.match(ins.error.message, /permission denied/)
    const fn = await client.rpc('registration_email_issues', { p_event: crypto.randomUUID() })
    assert.ok(fn.error, `${who} rpc refused`)
    assert.match(fn.error.message, /permission denied/)
  }
})

test('the same SendGrid event for the same registration is stored once; an unknown kind, role or outcome is refused', async () => {
  const { event, regId, email } = await freeRunner()
  const first = row({ registration_id: regId, event_id: event.eventId, address_sha256: hash(email) })
  await insert(first)
  const dup = await db().from('email_delivery_events').insert({ ...first })
  assert.ok(dup.error, 'duplicate refused')
  assert.equal(dup.error.code, '23505')
  for (const bad of [{ kind: 'newsletter' }, { to_role: 'stranger' }, { outcome: 'opened' }, { reason: 'x'.repeat(301) }]) {
    const r = await db().from('email_delivery_events').insert(row({ registration_id: regId, event_id: event.eventId, address_sha256: hash(email), ...bad }))
    assert.ok(r.error, `refused: ${JSON.stringify(bad).slice(0, 40)}`)
  }
})

test('an open issue: the newest event of the current address is not delivered', async () => {
  const { event, regId, email } = await freeRunner()
  await insert(row({ registration_id: regId, event_id: event.eventId, address_sha256: hash(email), occurred_at: minutesAgo(30) }))
  let out = await issues(event.eventId)
  assert.equal(out.length, 1)
  assert.equal(out[0].registration_id, regId)
  assert.equal(out[0].kind, 'free_confirmation')
  assert.equal(out[0].to_role, 'runner')
  assert.equal(out[0].outcome, 'bounced')
  assert.equal(out[0].reason, '550 mailbox unavailable')

  // A newer delivered event of the same (registration, kind, role) closes it.
  await insert(row({ registration_id: regId, event_id: event.eventId, address_sha256: hash(email), outcome: 'delivered', reason: null, occurred_at: minutesAgo(5) }))
  out = await issues(event.eventId)
  assert.deepEqual(out, [])
})

test('an event for another address (the e-mail was corrected since) is no open issue', async () => {
  const { event, regId } = await freeRunner()
  await insert(row({ registration_id: regId, event_id: event.eventId, address_sha256: hash('old-address@test.local') }))
  assert.deepEqual(await issues(event.eventId), [])
})

test('a later event for the OLD address does not hide a failure on the new one', async () => {
  const { event, regId, email } = await freeRunner()
  // The new (current) address bounced; afterwards SendGrid reports a delivery to the old address.
  await insert(row({ registration_id: regId, event_id: event.eventId, address_sha256: hash(email), occurred_at: minutesAgo(30) }))
  await insert(row({ registration_id: regId, event_id: event.eventId, address_sha256: hash('old-address@test.local'), outcome: 'delivered', reason: null, occurred_at: minutesAgo(5) }))
  const out = await issues(event.eventId)
  assert.equal(out.length, 1)
  assert.equal(out[0].registration_id, regId)
  assert.equal(out[0].outcome, 'bounced')
})

test('a row whose own event_id is another event is no issue of this event', async () => {
  const { event, regId, email } = await freeRunner()
  await insert(row({ registration_id: regId, event_id: crypto.randomUUID(), address_sha256: hash(email) }))
  assert.deepEqual(await issues(event.eventId), [])
})

test('a buyer issue compares the order\'s buyer_email', async () => {
  const event = await createPublishedPaidEvent(owner)
  const buyer = runnerEmail('buyer')
  const runner = runnerEmail('runner')
  const out = await orderOk(event, { emails: [runner], buyerEmail: buyer, profileId: await profileFor(buyer) })
  const { data: regs } = await db().from('registrations').select('id').eq('order_id', out.orderId)
  const regId = regs[0].id
  await insert(row({ registration_id: regId, event_id: event.eventId, order_id: out.orderId, kind: 'payment_reminder', to_role: 'buyer', outcome: 'dropped', address_sha256: hash(buyer) }))
  // The same kind to the runner's address with the buyer role is not the buyer's address.
  await insert(row({ registration_id: regId, event_id: event.eventId, order_id: out.orderId, kind: 'order_confirmation', to_role: 'buyer', address_sha256: hash(runner) }))
  const found = await issues(event.eventId)
  assert.equal(found.length, 1)
  assert.equal(found[0].kind, 'payment_reminder')
  assert.equal(found[0].to_role, 'buyer')
  assert.equal(found[0].outcome, 'dropped')
})

test('a buyer issue of a surcharge order compares that order\'s buyer, not the entry\'s original order\'s', async () => {
  const { paidEntry } = await import('./helpers/transfers.js')
  const { surchargeOk } = await import('./helpers/competitionChange.js')
  const event = await createPublishedPaidEvent(owner, {
    competitions: [
      { name: 'Bieg 9 km', discipline: 'run', distanceLabel: '9 km', startTime: '09:00', capacity: 50 },
      { name: 'Bieg 21 km', discipline: 'run', distanceLabel: '21 km', startTime: '09:30', capacity: 50 },
    ],
    prices: { 'Bieg 9 km': 6000, 'Bieg 21 km': 8000 },
  })
  const a = await paidEntry(event)
  const s = await surchargeOk(a.reg.id, event.categoryIds[1], 2000)
  // After a package transfer the surcharge bills the holder, not the original buyer.
  const holder = runnerEmail('holder2')
  const upd = await db().from('orders').update({ buyer_email: holder }).eq('id', s.orderId)
  assert.ifError(upd.error)
  const base = { registration_id: a.reg.id, event_id: event.eventId, to_role: 'buyer' }
  await insert(row({ ...base, order_id: s.orderId, kind: 'surcharge_request', address_sha256: hash(holder) }))
  // The original buyer's address on the surcharge order's row is not that order's buyer.
  await insert(row({ ...base, order_id: s.orderId, kind: 'payment_reminder', address_sha256: hash(a.email) }))
  // A row with no order_id falls back to the entry's own order.
  await insert(row({ ...base, order_id: null, kind: 'order_confirmation', address_sha256: hash(a.email) }))
  const found = (await issues(event.eventId)).map((x) => x.kind).sort()
  assert.deepEqual(found, ['order_confirmation', 'surcharge_request'])
})

test('a guardian issue compares the child\'s guardian_email', async () => {
  const { registerGroup, adult, minor } = await import('./helpers/groups.js')
  const event = await createPublishedFreeEvent(owner, {
    competitions: [{ name: 'Bieg dzieci 1 km', discipline: 'run', distanceLabel: '1 km', startTime: '09:00', capacity: 50 }],
  })
  const parent = runnerEmail('guardian')
  const r = await registerGroup(event, [adult(event.categoryIds[0], 'self', parent), minor(event.categoryIds[0])], { profileId: await profileFor(parent) })
  assert.ifError(r.error)
  const childId = r.data.registrations.find((x) => x.role === 'minor').id
  const { data: child } = await db().from('registrations').select('guardian_email').eq('id', childId).single()
  await insert(row({ registration_id: childId, event_id: event.eventId, kind: 'consent_request', to_role: 'guardian', outcome: 'blocked', address_sha256: hash(child.guardian_email) }))
  await insert(row({ registration_id: childId, event_id: event.eventId, kind: 'consent_request', to_role: 'runner', address_sha256: hash(child.guardian_email) }))
  const found = await issues(event.eventId)
  assert.equal(found.length, 1, 'a child has no own address, so the runner-role row is not open')
  assert.equal(found[0].to_role, 'guardian')
  assert.equal(found[0].outcome, 'blocked')
})

test('the purge deletes an event\'s delivery rows 30 days after the race and keeps a recent event\'s', async () => {
  const old = await freeRunner()
  const recent = await freeRunner()
  for (const [x, days] of [[old, 31], [recent, 29]]) {
    await insert(row({ registration_id: x.regId, event_id: x.event.eventId, address_sha256: hash(x.email) }))
    const moved = await db().from('registration_settings').update({ event_date: isoDay(-days) }).eq('event_id', x.event.eventId)
    assert.ifError(moved.error)
  }
  const run = await db().rpc('purge_registration_contact_data')
  assert.ifError(run.error)
  const { data: o } = await db().from('email_delivery_events').select('id').eq('registration_id', old.regId)
  assert.equal(o.length, 0)
  const { data: n } = await db().from('email_delivery_events').select('id').eq('registration_id', recent.regId)
  assert.equal(n.length, 1)
})
