// my-results: which participants are the session's (own confirmed entry, a child it guards, an
// imported participant by address), for the profile tab „Wyniki”. LOCAL stack only; random data.
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { localEnv, resetThrottle, sessionFor, EDGE_PROXY } from './helpers/stack.js'
import { startCapture } from './helpers/emailCapture.js'
import { acceptAgreement, callFn, createPublishedFreeEvent } from './helpers/registrationFixtures.js'
import { db, runnerEmail } from './helpers/orders.js'
import { adult, registerGroup } from './helpers/groups.js'

let owner, stopCapture
before(async () => {
  stopCapture = await startCapture()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => { if (stopCapture) await stopCapture() })
beforeEach(async () => { await resetThrottle() })

async function registerFree(event, email, session, firstName = 'Ola') {
  const { data: consents } = await db().from('event_consents').select('id').eq('event_id', event.eventId)
  const res = await fetch(`${localEnv().functionsUrl}/register-free`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...EDGE_PROXY, cookie: session.cookie },
    body: JSON.stringify({
      categoryId: event.categoryIds[0],
      person: { firstName, lastName: 'Wynikowa', birthDate: '1990-05-01', gender: 'K', email, phone: '600100200' },
      acceptedConsentIds: consents.map((c) => c.id), serviceRegulamin: true,
    }),
  })
  const body = await res.json()
  assert.equal(res.status, 201, JSON.stringify(body))
  const { data: [reg] } = await db().from('registrations').select('id').eq('event_id', event.eventId).eq('email', email.toLowerCase())
  return reg.id
}
const finishedRun = async (categoryId, status = 'finished') => {
  const { error } = await db().from('race_runs').insert({ category_id: categoryId, status })
  assert.equal(error, null)
}
const mine = async (session) => {
  const res = await callFn('my-results', session, {})
  assert.equal(res.status, 200, JSON.stringify(res.body))
  return res.body.data
}

test('401 without a session', async () => {
  assert.equal((await callFn('my-results', null, {})).status, 401)
})

test('own entry: absent until a race run started, then self', async () => {
  const event = await createPublishedFreeEvent(owner)
  const email = runnerEmail('res')
  const session = await sessionFor(email)
  await registerFree(event, email, session)
  assert.deepEqual(await mine(session), [])
  await finishedRun(event.categoryIds[0], 'pending')
  assert.deepEqual(await mine(session), [], 'a pending run is no result')
  await finishedRun(event.categoryIds[0])
  const data = await mine(session)
  assert.equal(data.length, 1)
  assert.equal(data[0].eventId, event.eventId)
  assert.equal(data[0].slug, event.slug)
  assert.equal(data[0].entries.length, 1)
  assert.equal(data[0].entries[0].label, 'self')
  assert.equal(data[0].entries[0].categoryId, event.categoryIds[0])
})

test('a child the session guards is child; an entry it only registered for another address is absent', async () => {
  const event = await createPublishedFreeEvent(owner)
  await finishedRun(event.categoryIds[0])
  const guardianEmail = runnerEmail('guard')
  const guardian = await sessionFor(guardianEmail)
  const kidEmail = runnerEmail('kid')
  const kid = await sessionFor(kidEmail)
  const kidReg = await registerFree(event, kidEmail, kid, 'Kamil')
  let { error } = await db().from('registrations').update({ guardian_profile_id: guardian.profileId }).eq('id', kidReg)
  assert.equal(error, null)
  const data = await mine(guardian)
  assert.equal(data.length, 1)
  assert.deepEqual(data[0].entries.map((e) => [e.firstName, e.label]), [['Kamil', 'child']])

  // Registered by the session for somebody else's address: never theirs.
  const otherEmail = runnerEmail('other')
  const other = await sessionFor(otherEmail)
  const otherReg = await registerFree(event, otherEmail, other, 'Obcy')
  ;({ error } = await db().from('registrations').update({ registered_by_profile_id: guardian.profileId }).eq('id', otherReg))
  assert.equal(error, null)
  const again = await mine(guardian)
  assert.deepEqual(again[0].entries.map((e) => e.firstName), ['Kamil'])
})

test('an imported participant matches by address, case-insensitively and literally', async () => {
  const email = `runner_imp_${crypto.randomUUID().slice(0, 6)}@test.local`
  const session = await sessionFor(email)
  const { data: ev } = await db().from('events').insert({ name: `Import ${crypto.randomUUID()}`, date: '2026-09-01', slug: `imp-${crypto.randomUUID().slice(0, 8)}` }).select('id').single()
  const { data: cat } = await db().from('categories').insert({ event_id: ev.id, name: '10 km', slug: '10km' }).select('id').single()
  await db().from('race_runs').insert({ category_id: cat.id, status: 'finished' })
  const { error } = await db().from('participants').insert([
    { event_id: ev.id, category_id: cat.id, first_name: 'Imp', last_name: 'Ort', email: email.toUpperCase() },
    // `_` would match any character if the address were not escaped
    { event_id: ev.id, category_id: cat.id, first_name: 'Wild', last_name: 'Card', email: email.replace(/_/g, 'X') },
  ])
  assert.equal(error, null)
  const data = await mine(session)
  assert.equal(data.length, 1)
  assert.equal(data[0].eventId, ev.id)
  assert.deepEqual(data[0].entries.map((e) => [e.firstName, e.label]), [['Imp', 'imported']])
})

test('a cancelled entry never appears', async () => {
  const event = await createPublishedFreeEvent(owner)
  await finishedRun(event.categoryIds[0])
  const email = runnerEmail('cxl')
  const session = await sessionFor(email)
  const reg = await registerFree(event, email, session)
  assert.equal((await mine(session)).length, 1)
  const { error } = await db().from('registrations').update({ status: 'cancelled' }).eq('id', reg)
  assert.equal(error, null)
  assert.deepEqual(await mine(session), [])
})

test('an adult entry at the session address with no profile_id is self; the buyer who added it does not get it', async () => {
  const event = await createPublishedFreeEvent(owner)
  await finishedRun(event.categoryIds[0])
  const buyerEmail = runnerEmail('buy')
  const addedEmail = runnerEmail('added')
  const buyer = await sessionFor(buyerEmail)
  const added = await sessionFor(addedEmail)
  const cat = event.categoryIds[0]
  const r = await registerGroup(event, [adult(cat, 'self', buyerEmail), adult(cat, 'adult', addedEmail, { firstName: 'Dodana' })])
  assert.equal(r.error, null, JSON.stringify(r))
  // An office-signed entry has no account link of its own.
  const { error } = await db().from('registrations').update({ profile_id: null }).eq('event_id', event.eventId).eq('email', addedEmail.toLowerCase())
  assert.equal(error, null)
  const data = await mine(added)
  assert.equal(data.length, 1)
  assert.deepEqual(data[0].entries.map((e) => [e.firstName, e.label]), [['Dodana', 'self']])
  const theirs = await mine(buyer)
  assert.ok(!theirs.flatMap((e) => e.entries.map((x) => x.firstName)).includes('Dodana'))
})
