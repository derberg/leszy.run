// The acceptance without the e-mailed link: a signed-in person sees the entry somebody else made for
// them and accepts it (awaiting_consent_for, ownConsent.js; consent-request / accept-consent with
// { registrationId }), and the 15 minutes between two consent e-mails. Scenarios G-90…G-92 in
// docs/registration/scenario-matrix.md. LOCAL stack only; every event and address is random.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { resetThrottle, sessionFor } from './helpers/stack.js'
import { messagesTo, startCapture } from './helpers/emailCapture.js'
import { acceptAgreement, callFn, createPublishedFreeEvent } from './helpers/registrationFixtures.js'
import { consentIds, db, one, rows, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import { adult, groupMeta, minor, registerGroup } from './helpers/groups.js'
import { captain, freeTeamEvent, teamOk } from './helpers/teams.js'
import { newToken } from '../../supabase/functions/_shared/registration/tokens.js'

let owner, stopCapture
before(async () => {
  stopCapture = await startCapture()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => { if (stopCapture) await stopCapture() })

const regOf = (id) => one('registrations', { id })
const update = async (id, patch) => assert.ifError((await db().from('registrations').update(patch).eq('id', id)).error)
const TWO = [
  { name: 'Bieg 9 km', discipline: 'run', distanceLabel: '9 km', startTime: '10:00', capacity: 50 },
  { name: 'Bieg 5 km', discipline: 'run', distanceLabel: '5 km', startTime: '11:00', capacity: 50 },
]

/** A free group with an added adult awaiting; `issue` false leaves no request (the e-mail never went). */
async function group({ issue = true } = {}) {
  const event = await createPublishedFreeEvent(owner, { competitions: TWO })
  const payer = await sessionFor(runnerEmail('payer'))
  const payerEmail = (await one('profiles', { id: payer.profileId })).email
  const email = runnerEmail('added')
  const r = await registerGroup(event, [
    adult(event.categoryIds[0], 'self', payerEmail), adult(event.categoryIds[0], 'adult', email, { firstName: 'Piotr' }),
  ], { profileId: payer.profileId })
  assert.ifError(r.error)
  const id = r.data.registrations.find((x) => x.role === 'adult').id
  let token = null
  if (issue) {
    const t = await newToken()
    assert.equal((await rpc('issue_consent_request', { p_registration_id: id, p_token_hash: t.hash })).data, true)
    token = t.token
  }
  return { event, payer, email, id, token, me: await sessionFor(email) }
}
const listed = async (session, id) => {
  const r = await callFn('my-registrations', session, {})
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body.data.flatMap((e) => e.people).find((p) => p.id === id)
}
const onEvent = async (session, event, id) => (await callFn('my-event-registrations', session, { slug: (await one('registration_settings', { event_id: event.eventId })).slug }))
  .body.data.find((p) => p.id === id)
const accept = (session, id, ids, over = {}) => callFn('accept-consent', session,
  { registrationId: id, acceptedConsentIds: ids, shownConsentIds: ids, serviceRegulamin: true, ...over })

test('G-90 the person sees the entry at once on both lists, whatever the case of the address, with no other action; nobody else is asked', async () => {
  const ctx = await group()
  await update(ctx.id, { email: ctx.email.toUpperCase() })
  const mine = await listed(ctx.me, ctx.id)
  assert.deepEqual([mine.needsMyConsent, mine.mine, mine.asGuardian, mine.actions, mine.transfer], [true, false, false, { change: false, edit: false }, null])
  const row = await onEvent(ctx.me, ctx.event, ctx.id)
  assert.deepEqual([row.needsMyConsent, row.consentState, row.canFixAddress, row.actions], [true, 'awaiting', false, { change: false, edit: false }])
  assert.equal((await callFn('my-registrations', ctx.me, {})).body.data.flatMap((e) => e.people).length, 1, 'the payer\'s own entry is not shown')

  assert.equal((await listed(ctx.payer, ctx.id)).needsMyConsent, false, 'the payer sees it, and is not the one to accept')
  assert.equal(await listed(await sessionFor(runnerEmail('stranger')), ctx.id), undefined)

  for (const patch of [{ consent_state: 'accepted' }, { consent_state: 'office' }, { consent_state: 'awaiting', status: 'cancelled' }]) {
    await update(ctx.id, patch)
    assert.equal(await listed(ctx.me, ctx.id), undefined, JSON.stringify(patch))
  }
  await update(ctx.id, { status: 'confirmed', consent_state: 'awaiting' })
  assert.ifError((await db().from('consent_requests').update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq('registration_id', ctx.id)).error)
  assert.equal(await listed(ctx.me, ctx.id), undefined, 'past the race day nothing can be accepted')
})

test('G-90 before the acceptance the server refuses a competition change, a data edit and a transfer, also for an entry already linked to the account', async () => {
  const ctx = await group()
  await setSettings(ctx.event.eventId, { runner_competition_change: true, runner_data_edit: true })
  for (const linked of [null, ctx.me.profileId]) {
    await update(ctx.id, { profile_id: linked })
    for (const body of [{ action: 'targets' }, { action: 'change', categoryId: ctx.event.categoryIds[1], expectedDifference: 0, requestKey: 'k' },
      { action: 'details' }, { action: 'edit', fields: { city: 'Gliwice' } }]) {
      const r = await callFn('my-entry-action', ctx.me, { registrationId: ctx.id, ...body })
      assert.deepEqual([r.status, r.body.code], [409, 'consent_awaiting'], body.action)
    }
  }
  const r = await callFn('transfer-invite', ctx.me, { action: 'create', registrationId: ctx.id, toEmail: runnerEmail('next') })
  assert.deepEqual([r.status, r.body.code], [409, 'consent_awaiting'])
  assert.equal((await regOf(ctx.id)).category_id, ctx.event.categoryIds[0])
})

for (const issue of [true, false]) {
  test(`G-91 accepting without the link (${issue ? 'the e-mailed request is spent with it' : 'no request was ever issued'}): the same consents as /zgoda records`, async () => {
    const ctx = await group({ issue })
    const page = await callFn('consent-request', ctx.me, { registrationId: ctx.id })
    assert.equal(page.status, 200, JSON.stringify(page.body))
    assert.equal(page.body.data.person.firstName, 'Piotr')
    assert.doesNotMatch(JSON.stringify(page.body), /token/i)
    const ids = page.body.data.consents.map((c) => c.id)
    assert.deepEqual([...ids].sort(), [...await consentIds(ctx.event.eventId)].sort())

    assert.deepEqual([(await accept(ctx.me, ctx.id, ids.slice(1), { shownConsentIds: ids })).body.code, (await accept(ctx.me, ctx.id, ids, { serviceRegulamin: false })).body.code],
      ['consents_required', 'consents_required'])
    const done = await accept(ctx.me, ctx.id, ids, { edits: { city: 'Gliwice' } })
    assert.equal(done.status, 200, JSON.stringify(done.body))
    const reg = await regOf(ctx.id)
    assert.deepEqual([reg.consent_state, reg.profile_id, reg.city], ['accepted', ctx.me.profileId, 'Gliwice'])

    // The same event through the link: another added adult, the same rows but for the person.
    const other = await group()
    const link = await callFn('consent-request', other.me, { token: other.token })
    const linkIds = link.body.data.consents.map((c) => c.id)
    assert.equal((await callFn('accept-consent', other.me, { token: other.token, acceptedConsentIds: linkIds, shownConsentIds: linkIds, serviceRegulamin: true })).status, 200)
    const shape = async (id) => (await rows('consent_acceptances', { registration_id: id }))
      .map((a) => [a.consent_kind, a.accepted_as, a.regulamin_version, a.consent_id != null, a.user_agent != null].join('|')).sort()
    assert.deepEqual(await shape(ctx.id), await shape(other.id))
    assert.ok((await rows('consent_acceptances', { registration_id: ctx.id })).every((a) => a.accepted_by_profile_id === ctx.me.profileId))

    if (issue) assert.equal((await callFn('consent-request', null, { token: ctx.token })).status, 410, 'the e-mailed link is spent')
    assert.equal((await callFn('consent-request', ctx.me, { registrationId: ctx.id })).status, 410)
    assert.equal((await accept(ctx.me, ctx.id, ids)).status, 410)
    const after = await listed(ctx.me, ctx.id)
    assert.deepEqual([after.needsMyConsent, after.mine], [false, true])
  })
}

test('G-91 only the addressee: nobody 401; the payer, a stranger, a malformed or unknown id 404, on the read and on the acceptance', async () => {
  const ctx = await group()
  const ids = await consentIds(ctx.event.eventId)
  assert.equal((await callFn('consent-request', null, { registrationId: ctx.id })).status, 401)
  assert.equal((await accept(null, ctx.id, ids)).status, 401)
  for (const [session, id] of [[ctx.payer, ctx.id], [await sessionFor(runnerEmail('stranger')), ctx.id], [ctx.me, 'nope'], [ctx.me, '00000000-0000-4000-8000-000000000000'], [ctx.me, 7]]) {
    assert.equal((await callFn('consent-request', session, { registrationId: id })).status, 404)
    assert.equal((await accept(session, id, ids)).status, 404)
  }
  assert.equal((await regOf(ctx.id)).consent_state, 'awaiting')
})

test('G-91 a team child\'s named parent sees the child and accepts as guardian; the captain does not', async () => {
  const event = await freeTeamEvent(owner)
  const cat = event.categoryIds[0]
  const parentEmail = runnerEmail('parent')
  const cap = captain()
  const team = await teamOk(event, {
    members: [cap, adult(cat, 'adult'), { ...minor(cat), guardian: { name: 'Marta Leśna', email: parentEmail } }],
    meta: await groupMeta(event.eventId),
  })
  const id = team.registrations[2].id
  const parent = await sessionFor(parentEmail)
  const mine = await listed(parent, id)
  assert.deepEqual([mine.needsMyConsent, mine.asGuardian], [true, true])
  assert.equal((await onEvent(parent, event, id)).needsMyConsent, true)
  const cs = await sessionFor(cap.email)
  assert.equal((await listed(cs, id)).needsMyConsent, false)
  assert.equal((await callFn('consent-request', cs, { registrationId: id })).status, 404)

  const page = await callFn('consent-request', parent, { registrationId: id })
  assert.equal(page.body.data.asGuardian, true)
  const ids = page.body.data.consents.map((c) => c.id)
  assert.equal((await accept(parent, id, ids)).body.code, 'consents_required', 'the guardian\'s box')
  assert.equal((await accept(parent, id, ids, { guardianConsent: true })).status, 200)
  const reg = await regOf(id)
  assert.deepEqual([reg.consent_state, reg.guardian_profile_id, reg.profile_id], ['accepted', parent.profileId, null])
  assert.ok((await rows('consent_acceptances', { registration_id: id })).every((a) => a.accepted_as === 'guardian'))
  assert.equal((await onEvent(parent, event, id)).needsMyConsent, false, 'still on the parent\'s RA5 afterwards')
})

test('G-92 the next consent e-mail waits 15 minutes after the last one, of any kind; two clicks at once send one; a refusal costs no reminder', async () => {
  const ctx = await group()
  const remind = () => callFn('remind-consent', ctx.payer, { registrationId: ctx.id })
  const mailed = (minutes) => db().from('consent_requests').update({ emailed_at: new Date(Date.now() - minutes * 60_000).toISOString() }).eq('registration_id', ctx.id)
  await mailed(4)
  const soon = await remind()
  assert.deepEqual([soon.status, soon.body.code, soon.body.error], [429, 'too_soon', 'E-mail wysłaliśmy przed chwilą. Następny możesz wysłać za 11 minut.'])
  await mailed(13.5)
  assert.equal((await remind()).body.error, 'E-mail wysłaliśmy przed chwilą. Następny możesz wysłać za 2 minuty.')
  assert.equal((await db().from('otp_throttle').select('key').eq('key', `consent-remind:${ctx.id}`)).data.length, 0)

  await mailed(16)
  const both = await Promise.all([remind(), remind(), remind()])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 429, 429])
  assert.equal((await messagesTo(ctx.email)).filter((m) => /^Przypomnienie: /.test(m.subject)).length, 1)
  assert.equal((await remind()).body.code, 'too_soon')
})
