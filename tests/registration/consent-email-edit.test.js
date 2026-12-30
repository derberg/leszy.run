// „Popraw adres e-mail”: the person who registered somebody else corrects the address the consent
// request goes to (edit-consent-email, registrant_edit_consent_email), and the confirmation e-mail's
// PS that links there. Scenarios G-84…G-87 in docs/registration/scenario-matrix.md.
// LOCAL stack only; every event and address is random.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { admin, resetThrottle, sessionFor, withRetiredListUnreadable } from './helpers/stack.js'
import { messagesTo, startCapture } from './helpers/emailCapture.js'
import { acceptAgreement, callFn, createPublishedFreeEvent, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { attemptFor, confirmOk, db, one, profileFor, rows, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import { adult, minor, orderGroupOk, registerGroup } from './helpers/groups.js'
import { captain, freeTeamEvent, teamOk } from './helpers/teams.js'
import { freeConfirmationMail } from '../../supabase/functions/_shared/registration/freeConfirmation.js'
import { hashToken, newToken } from '../../supabase/functions/_shared/registration/tokens.js'
import { warsawToday } from '../../supabase/functions/_shared/registration/dates.js'

const TOKEN_RE = /\/zgoda#([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let owner, stopCapture
before(async () => {
  stopCapture = await startCapture()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => { if (stopCapture) await stopCapture() })

async function waitForMail(email, pred = () => true) {
  for (let i = 0; i < 40; i++) {
    const found = (await messagesTo(email)).filter(pred)
    if (found.length) return found
    await sleep(250)
  }
  return []
}
const tokenOf = (mail) => TOKEN_RE.exec(mail.text ?? JSON.stringify(mail))?.[1]
const regOf = (id) => one('registrations', { id })
const edit = (session, registrationId, email) => callFn('edit-consent-email', session, { registrationId, action: 'save', email })
const read = (session, registrationId) => callFn('edit-consent-email', session, { registrationId, action: 'get' })

/** A request in the database whose token the test holds. */
async function issue(registrationId) {
  const { token, hash } = await newToken()
  const r = await rpc('issue_consent_request', { p_registration_id: registrationId, p_token_hash: hash })
  assert.ifError(r.error)
  assert.equal(r.data, true)
  return token
}

async function group() {
  const event = await createPublishedFreeEvent(owner)
  const buyer = runnerEmail('buyer')
  const added = runnerEmail('typo')
  const r = await registerGroup(event, [adult(event.categoryIds[0], 'self', buyer), adult(event.categoryIds[0], 'adult', added)],
    { profileId: await profileFor(buyer) })
  assert.ifError(r.error)
  const [selfId, addedId] = [...r.data.registrations].sort((a, b) => a.index - b.index).map((x) => x.id)
  return { event, buyer, added, selfId, addedId, token: await issue(addedId), payer: await sessionFor(buyer) }
}

test('G-85 the payer corrects the address: entry and participant changed, the old link dead, a new one mailed, the change logged without an address', async () => {
  await resetThrottle()
  const ctx = await group()
  const now = await read(ctx.payer, ctx.addedId)
  assert.deepEqual([now.status, now.body.data], [200, { field: 'email', email: ctx.added }])
  const good = runnerEmail('good')
  const r = await edit(ctx.payer, ctx.addedId, ` ${good.toUpperCase()} `)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body.data, { field: 'email', sent: true })

  const reg = await regOf(ctx.addedId)
  assert.equal(reg.email, good)
  assert.equal(reg.consent_state, 'awaiting')
  assert.equal((await one('participants', { id: reg.participant_id })).email, good)
  const [mail] = await waitForMail(good)
  assert.ok(mail, 'the new link')
  const fresh = tokenOf(mail)
  assert.equal((await callFn('consent-request', null, { token: ctx.token })).status, 410)
  assert.equal((await callFn('consent-request', null, { token: fresh })).status, 200)
  assert.equal((await messagesTo(ctx.added)).length, 0)

  const log = await rows('registration_changes', { registration_id: ctx.addedId })
  assert.equal(log.length, 1)
  assert.equal(log[0].kind, 'data')
  assert.deepEqual(log[0].fields, ['email'])
  assert.equal(log[0].actor_profile_id, await profileFor(ctx.buyer))
  assert.ok(!JSON.stringify(log).includes('@'))
})

test('G-86 nobody else may read or change it: 401, 404 for a stranger, the added person and the organizer; the payer\'s own entry has no such edit', async () => {
  await resetThrottle()
  const ctx = await group()
  const good = runnerEmail('good')
  assert.equal((await edit(null, ctx.addedId, good)).status, 401)
  for (const s of [await sessionFor(runnerEmail('stranger')), owner]) {
    assert.equal((await read(s, ctx.addedId)).status, 404)
    assert.equal((await edit(s, ctx.addedId, good)).status, 404)
  }
  assert.equal((await edit(ctx.payer, 'nope', good)).status, 404)
  assert.equal((await edit(ctx.payer, ctx.selfId, good)).status, 409)
  assert.equal((await regOf(ctx.addedId)).email, ctx.added)
  assert.equal((await regOf(ctx.selfId)).email, ctx.buyer)
  // The RPC decides for itself too, and no client role may call it.
  const other = await profileFor(runnerEmail('other'))
  const direct = await rpc('registrant_edit_consent_email', { p_registration: ctx.addedId, p_email: good, p_actor: other })
  assert.equal(direct.error?.message, 'not_found')
  const nobody = await rpc('registrant_edit_consent_email', { p_registration: ctx.addedId, p_email: good, p_actor: null })
  assert.equal(nobody.error?.message, 'not_found')
})

test('G-86 refused: accepted, the payer\'s own address, the same or a broken one, a taken one, an address behind an account, race day', async () => {
  await resetThrottle()
  const ctx = await group()
  const code = async (email) => { const r = await edit(ctx.payer, ctx.addedId, email); return [r.status, r.body.code] }
  assert.deepEqual(await code(ctx.buyer), [422, 'own_address'])
  assert.deepEqual(await code(ctx.added.toUpperCase()), [422, 'unchanged'])
  assert.deepEqual(await code('a@gmail..com'), [422, 'invalid_email'])
  const own = await rpc('registrant_edit_consent_email', { p_registration: ctx.addedId, p_email: ctx.buyer, p_actor: await profileFor(ctx.buyer) })
  assert.equal(own.error?.message, 'own_address')

  const taken = runnerEmail('taken')
  const t = await registerGroup(ctx.event, [adult(ctx.event.categoryIds[0], 'self', taken)], { profileId: await profileFor(taken) })
  assert.ifError(t.error)
  assert.deepEqual(await code(taken), [409, 'duplicate'])

  const date = (await one('registration_settings', { event_id: ctx.event.eventId })).event_date
  await setSettings(ctx.event.eventId, { event_date: warsawToday() })
  assert.deepEqual(await code(runnerEmail('late')), [409, 'race_day'])
  const shown = await callFn('edit-consent-email', ctx.payer, { registrationId: ctx.addedId, action: 'get' })
  assert.deepEqual([shown.status, shown.body.code, shown.body.data], [409, 'race_day', undefined])
  await setSettings(ctx.event.eventId, { event_date: date })

  // An address with an account: linked, as registration links it, and closed to a further edit.
  const account = runnerEmail('account')
  await profileFor(account)
  assert.equal((await edit(ctx.payer, ctx.addedId, account)).status, 200)
  assert.deepEqual(await code(runnerEmail('again')), [409, 'not_editable'])
  assert.equal((await read(ctx.payer, ctx.addedId)).body.code, 'not_editable')

  const two = await group()
  assert.ifError((await admin().from('registrations').update({ consent_state: 'accepted' }).eq('id', two.addedId)).error)
  const r = await edit(two.payer, two.addedId, runnerEmail('late'))
  assert.deepEqual([r.status, r.body.code], [409, 'not_awaiting'])
})

test('G-86 3 changes per entry in 24 h; a refused one gives the entry\'s slot back; 10 tries per account', async () => {
  await resetThrottle()
  const ctx = await group()
  const taken = ctx.buyer.replace('@', '.x@')
  const t = await registerGroup(ctx.event, [adult(ctx.event.categoryIds[0], 'self', taken)], { profileId: await profileFor(taken) })
  assert.ifError(t.error)
  assert.equal((await edit(ctx.payer, ctx.addedId, taken)).status, 409)
  for (let i = 0; i < 3; i++) assert.equal((await edit(ctx.payer, ctx.addedId, runnerEmail(`n${i}`))).status, 200)
  const fourth = await edit(ctx.payer, ctx.addedId, runnerEmail('n4'))
  assert.deepEqual([fourth.status, fourth.body.code], [429, 'throttled'])

  const two = await group()
  const used = runnerEmail('used')
  assert.ifError((await registerGroup(two.event, [adult(two.event.categoryIds[0], 'self', used)], { profileId: await profileFor(used) })).error)
  for (let i = 0; i < 10; i++) assert.equal((await edit(two.payer, two.addedId, used)).status, 409)
  assert.equal((await edit(two.payer, two.addedId, used)).status, 429, 'the duplicate answer is not an unlimited lookup')
})

test('G-85 an entry an organizer transfer created is not the acting organizer\'s sign-up', async () => {
  await resetThrottle()
  const ctx = await group()
  const profile = await profileFor('owner@zatyrani-test.local')
  assert.ifError((await admin().from('registrations').update({ registered_by_profile_id: profile }).eq('id', ctx.addedId)).error)
  assert.equal((await read(owner, ctx.addedId)).status, 200, 'their own sign-up')
  const other = await regOf(ctx.selfId)
  const ins = await admin().from('transfers').insert({
    event_id: ctx.event.eventId, registration_id: other.id, new_registration_id: ctx.addedId, kind: 'organizer', status: 'accepted',
    accepted_at: new Date().toISOString(),
  })
  assert.ifError(ins.error)
  assert.equal((await read(owner, ctx.addedId)).status, 404)
  const direct = await rpc('registrant_edit_consent_email', { p_registration: ctx.addedId, p_email: runnerEmail('x'), p_actor: profile })
  assert.equal(direct.error?.message, 'not_found')
})

test('G-87 register-free: the confirmation\'s PS links the address field; a re-send after the acceptance has none; the page read offers the edit', async () => {
  await resetThrottle()
  const event = await createPublishedFreeEvent(owner)
  const buyer = runnerEmail('buyer')
  const payer = await sessionFor(buyer)
  const [cat] = event.categoryIds
  const person = (firstName, email) => ({ firstName, lastName: 'Testowa', birthDate: '1988-03-01', gender: 'K', email, phone: '600100200' })
  const consents = (await rows('event_consents', { event_id: event.eventId })).map((c) => c.id)
  const r = await callFn('register-free', payer, {
    people: [{ categoryId: cat, person: person('Ola', buyer) }, { categoryId: cat, person: person('Anna', runnerEmail('anna')) }],
    acceptedConsentIds: consents, serviceRegulamin: true,
  })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  const anna = r.body.data.registrations[1].id
  const [mail] = await waitForMail(buyer)
  assert.match(mail.subject, /^Zapis potwierdzony — /)
  assert.ok(mail.text.includes('PS Anna Testowa: tej osoby nie widać jeszcze na liście startowej.'), mail.text)
  assert.ok(mail.text.includes(`/events/${event.slug}/zapisano?popraw=${anna}`), mail.text)

  const mine = await callFn('my-event-registrations', payer, { slug: event.slug })
  assert.deepEqual(mine.body.data.map((x) => [x.firstName, x.canFixAddress]).sort(), [['Anna', true], ['Ola', false]])
  assert.ok(!JSON.stringify(mine.body).includes('anna'), 'the address is not in the list')

  // The mail reads the consent state as it is now, not as it was at sign-up.
  const settings = await one('registration_settings', { event_id: event.eventId })
  const again = () => freeConfirmationMail(db(), settings, {
    competitions: new Map([[cat, { name: 'Bieg', start_time: null }]]), payerFirstName: 'Ola',
    people: r.body.data.registrations.map((x, i) => ({
      registrationId: x.id, role: i ? 'adult' : 'self', firstName: i ? 'Anna' : 'Ola', lastName: 'Testowa', categoryId: cat, ageGroupLabel: null,
    })),
  })
  assert.ok((await again()).text.includes('PS Anna Testowa'))
  assert.ifError((await db().from('registrations').update({ consent_state: 'accepted' }).eq('id', anna)).error)
  const later = await again()
  assert.ok(!later.text.includes('PS '), later.text)
  assert.match(later.subject, /^Jesteście na liście — /)
})

test('G-87 a paid group and a team: order-status and team-squad offer the edit to the payer only; a named parent\'s address is the guardian\'s', async () => {
  await resetThrottle()
  const event = await createPublishedPaidEvent(owner)
  const buyer = runnerEmail('buyer')
  const added = runnerEmail('added')
  const people = [adult(event.categoryIds[0], 'self', buyer), adult(event.categoryIds[0], 'adult', added)]
  const { orderId, total } = await orderGroupOk(event, people, { profileId: await profileFor(buyer) })
  const payer = await sessionFor(buyer)
  const before = await callFn('order-status', payer, { orderId })
  assert.ok(before.body.data.lines.every((l) => l.canFixAddress === false), 'unpaid: nobody was asked yet')
  const { txn } = await attemptFor(orderId, total)
  await confirmOk(orderId, txn, total)
  const paid = await callFn('order-status', payer, { orderId })
  assert.deepEqual(paid.body.data.lines.map((l) => [l.role, l.canFixAddress]).sort(), [['adult', true], ['self', false]])

  const team = await freeTeamEvent(owner)
  const [cat] = team.categoryIds
  const cap = captain()
  const parent = runnerEmail('parent')
  const out = await teamOk(team, { members: [cap, adult(cat, 'adult'), { ...minor(cat), guardian: { name: 'Marta Testowa', email: parent } }] })
  const childId = out.registrations[2].id
  const capSession = await sessionFor(cap.email)
  const teamId = (await regOf(childId)).team_id
  const squad = await callFn('team-squad', capSession, { teamId, action: 'get' })
  assert.equal(squad.body.data.members.filter((m) => m.canFixAddress).length, 2)
  const club = await callFn('team-squad', owner, { teamId, action: 'get' })
  assert.equal(club.body.data.members.filter((m) => m.canFixAddress).length, 0)
  assert.deepEqual((await read(capSession, childId)).body.data, { field: 'guardian_email', email: parent })
  const fixed = runnerEmail('fixed')
  assert.equal((await edit(capSession, childId, fixed)).status, 200)
  assert.equal((await regOf(childId)).guardian_email, fixed)
  assert.match((await waitForMail(fixed))[0].subject, /^Zapisano dziecko na /)
  assert.deepEqual((await rows('registration_changes', { registration_id: childId }))[0].fields, ['guardianEmail'])
})

test('G-85 when the new e-mail is not accepted the old link is dead all the same and the job may re-send', async () => {
  await resetThrottle()
  const ctx = await group()
  const r = await rpc('registrant_edit_consent_email', { p_registration: ctx.addedId, p_email: runnerEmail('good'), p_actor: await profileFor(ctx.buyer) })
  assert.ifError(r.error)
  const request = await one('consent_requests', { registration_id: ctx.addedId })
  assert.notEqual(request.token_hash, await hashToken(ctx.token))
  assert.equal(request.emailed_at, null)
  assert.equal(request.resend_claimed_at, null)
  assert.equal((await callFn('consent-request', null, { token: ctx.token })).status, 410)
})

test('F-28 the list of retired addresses cannot be read: the address stays, and the attempt is given back', async () => {
  const ctx = await group()
  const good = runnerEmail('good')
  await withRetiredListUnreadable(async () => {
    for (let i = 0; i < 4; i++) assert.equal((await edit(ctx.payer, ctx.addedId, good)).status, 500)
  })
  assert.equal((await regOf(ctx.addedId)).email, ctx.added)
  assert.equal((await edit(ctx.payer, ctx.addedId, good)).status, 200, 'none of the 3 a day was used up')
})
