// The event-wide wrong-code cap (voucher-wrong-event:<eventId>, 50 an hour) on every path that judges
// a voucher code: check-voucher had it, create-order and register-team did not, so an attacker with
// many verified addresses could guess organizer-chosen codes there, bounded only by the per-IP and
// per-buyer limits (Visa harness scan). A refused code keeps its slot, an accepted one gives it back,
// past the cap the answer is check-voucher's 429. LOCAL stack + mock dpay.
import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { localEnv, resetThrottle, sessionFor, EDGE_PROXY, fillThrottle } from './helpers/stack.js'
import { acceptAgreement, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { startDpayMock } from './helpers/dpayControl.js'
import { consentIds, one, rows, runnerEmail } from './helpers/orders.js'
import { makeVoucher, vouchersMade } from './helpers/cart.js'
import { assertVoucherInvariant } from './helpers/voucherInvariant.js'
import { paidTeamEvent, teamName } from './helpers/teams.js'

const PRICE = 6000
const TEAM_PRICE = 24000
const BIEG = [{ name: 'Bieg 9 km', discipline: 'run', distanceLabel: '9 km', startTime: '10:00', capacity: 200 }]

let owner, stopMock
before(async () => {
  localEnv()
  stopMock = await startDpayMock()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => { if (stopMock) await stopMock() })
beforeEach(async () => { await resetThrottle() })
afterEach(async () => {
  const ids = [...vouchersMade]
  vouchersMade.clear()
  for (const id of ids) await assertVoucherInvariant(id)
})

const ip = () => `198.51.100.${crypto.randomInt(1, 255)}`
async function call(fn, body, session) {
  const res = await fetch(`${localEnv().functionsUrl}/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip(), ...EDGE_PROXY, ...(session ? { cookie: session.cookie } : {}) },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json }
}
const grownUp = (email, over = {}) => ({ firstName: 'Ola', lastName: 'Leśna', birthDate: '1990-05-01', gender: 'K', email, phone: '600100200', ...over })
const child = (over = {}) => ({ firstName: 'Zosia', lastName: 'Leśna', birthDate: '2016-05-05', gender: 'K', phone: '600100200', ...over })
const eventKey = (eventId) => `voucher-wrong-event:${eventId}`
const spent = async (eventId) => (await one('otp_throttle', { key: eventKey(eventId) }))?.attempts ?? 0

/** create-order for one runner with `code` → { status, body }. */
async function orderWith(event, code, displayedTotal) {
  const email = runnerEmail('guess')
  return call('create-order', {
    people: [{ categoryId: event.categoryIds[0], person: grownUp(email), ...(code ? { voucherCode: code } : {}) }],
    acceptedConsentIds: await consentIds(event.eventId), serviceRegulamin: true, displayedTotal,
  }, await sessionFor(email))
}

/** register-team for a four-person team with the team's `code` → { status, body }. */
async function teamWith(event, code, displayedTotal) {
  const me = runnerEmail('captain')
  const surname = `Leśna${crypto.randomBytes(3).toString('hex')}`
  return call('register-team', {
    categoryId: event.categoryIds[0], teamName: teamName(), membersConsent: true,
    members: [
      { person: grownUp(me) },
      { person: grownUp(runnerEmail('adult'), { firstName: 'Piotr', lastName: 'Borowy', gender: 'M' }) },
      { person: child({ lastName: surname }), guardianConsent: true },
      { person: child({ firstName: 'Staś', lastName: surname, gender: 'M' }), guardianConsent: true },
    ],
    acceptedConsentIds: await consentIds(event.eventId), serviceRegulamin: true, displayedTotal,
    ...(code ? { voucherCode: code } : {}),
  }, await sessionFor(me))
}

/** check-voucher's own 429 for the same event, for the body to compare with. */
async function checkVoucher429(event) {
  const { slug } = await one('registration_settings', { event_id: event.eventId })
  const r = await call('check-voucher', { slug, categoryId: event.categoryIds[0], code: 'ZLY-KOD-1' })
  assert.equal(r.status, 429, JSON.stringify(r.body))
  return r.body
}

test('V-68c create-order spends the event\'s wrong-code cap: a wrong code keeps a slot, a correct one gives it back, past the cap 429 like check-voucher', async () => {
  const event = await createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': PRICE }, competitions: BIEG })
  const v = await makeVoucher(event.eventId, { percent: 15, max_uses: 5 })
  const discounted = PRICE - Math.round(PRICE * 0.15)

  const wrong = await orderWith(event, 'ZGADUJE-1', discounted)
  assert.equal(wrong.status, 409, JSON.stringify(wrong.body))
  assert.equal(wrong.body.code, 'voucher_invalid')
  assert.equal(await spent(event.eventId), 1, 'the wrong code keeps its slot')

  const right = await orderWith(event, v.code, discounted)
  assert.equal(right.status, 201, JSON.stringify(right.body))
  assert.equal(await spent(event.eventId), 1, 'a correct code under the cap gives its slot back')

  // Cap reached (the event's 50 wrong codes): a code is answered 429 before create_order judges it.
  await fillThrottle(eventKey(event.eventId), 50)
  const capped = await orderWith(event, v.code, discounted)
  assert.equal(capped.status, 429, JSON.stringify(capped.body))
  assert.deepEqual(capped.body, await checkVoucher429(event))
  const guess = await orderWith(event, 'ZGADUJE-2', discounted)
  assert.equal(guess.status, 429, 'no refusal reveals anything past the cap')
  assert.equal((await one('vouchers', { id: v.id })).used, 1, 'only the order under the cap used the code')

  // A request with no code judges none: the cap does not touch it.
  const plain = await orderWith(event, null, PRICE)
  assert.equal(plain.status, 201, JSON.stringify(plain.body))
})

test('V-68c register-team spends the event\'s wrong-code cap for the team\'s code: wrong keeps a slot, correct gives it back, past the cap 429 like check-voucher', async () => {
  const event = await paidTeamEvent(owner, { price: TEAM_PRICE })
  const v = await makeVoucher(event.eventId, { percent: 15, max_uses: 5 })
  const discounted = TEAM_PRICE - Math.round(TEAM_PRICE * 0.15)

  const wrong = await teamWith(event, 'ZGADUJE-1', discounted)
  assert.equal(wrong.status, 409, JSON.stringify(wrong.body))
  assert.equal(wrong.body.code, 'voucher_invalid')
  assert.equal(await spent(event.eventId), 1)

  const right = await teamWith(event, v.code, discounted)
  assert.equal(right.status, 201, JSON.stringify(right.body))
  assert.equal(await spent(event.eventId), 1)

  await fillThrottle(eventKey(event.eventId), 50)
  const capped = await teamWith(event, v.code, discounted)
  assert.equal(capped.status, 429, JSON.stringify(capped.body))
  assert.deepEqual(capped.body, await checkVoucher429(event))
  assert.equal((await one('vouchers', { id: v.id })).used, 1)
  assert.equal((await rows('teams', { category_id: event.categoryIds[0] })).length, 1, 'no team made past the cap')

  const plain = await teamWith(event, null, TEAM_PRICE)
  assert.equal(plain.status, 201, JSON.stringify(plain.body))
})
