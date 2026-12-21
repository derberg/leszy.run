// The wrong-code cap of create-order and register-team (Visa harness scan, reworked after the dual
// review of round 2): each account has its own key, voucher-wrong-account:<eventId>:<profile id>,
// 20 an hour. A refused code keeps its slot, an accepted one gives it back, past the cap the answer is
// check-voucher's 429 body. These routes never touch check-voucher's anonymous event key
// (voucher-wrong-event:<eventId>), so a flood there cannot turn a correct code away at the order, and a
// gift voucher's code (random, paid) is never capped at all. LOCAL stack + mock dpay.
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
import { enableGiftVouchers, paidVoucher } from './helpers/giftVouchers.js'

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
const accountKey = (eventId, profileId) => `voucher-wrong-account:${eventId}:${profileId}`
const attempts = async (key) => (await one('otp_throttle', { key }))?.attempts ?? 0
/** A fresh signed-in account → { email, session }. */
async function account(tag) {
  const email = runnerEmail(tag)
  return { email, session: await sessionFor(email) }
}

/** create-order for one runner with `code`, as `who` (a fresh account by default) → { status, body }. */
async function orderWith(event, code, displayedTotal, who = null) {
  const { email, session } = who ?? await account('guess')
  return call('create-order', {
    people: [{ categoryId: event.categoryIds[0], person: grownUp(email), ...(code ? { voucherCode: code } : {}) }],
    acceptedConsentIds: await consentIds(event.eventId), serviceRegulamin: true, displayedTotal,
  }, session)
}

/** register-team for a four-person team with the team's `code` → { status, body }. */
async function teamWith(event, code, displayedTotal, who = null) {
  const { email: me, session } = who ?? await account('captain')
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
  }, session)
}

/** check-voucher's own 429 for the same event, for the body to compare with. */
async function checkVoucher429(event) {
  const { slug } = await one('registration_settings', { event_id: event.eventId })
  const r = await call('check-voucher', { slug, categoryId: event.categoryIds[0], code: 'ZLY-KOD-1' })
  assert.equal(r.status, 429, JSON.stringify(r.body))
  return r.body
}

test('V-68c create-order spends the account\'s own wrong-code cap, never check-voucher\'s event key: wrong keeps a slot, correct gives it back', async () => {
  const event = await createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': PRICE }, competitions: BIEG })
  const v = await makeVoucher(event.eventId, { percent: 15, max_uses: 5 })
  const discounted = PRICE - Math.round(PRICE * 0.15)
  const me = await account('guess')
  const key = accountKey(event.eventId, me.session.profileId)

  const wrong = await orderWith(event, 'ZGADUJE-1', discounted, me)
  assert.equal(wrong.status, 409, JSON.stringify(wrong.body))
  assert.equal(wrong.body.code, 'voucher_invalid')
  assert.equal(await attempts(key), 1, 'the wrong code keeps its slot')

  const right = await orderWith(event, v.code, discounted, me)
  assert.equal(right.status, 201, JSON.stringify(right.body))
  assert.equal(await attempts(key), 1, 'a correct code gives its slot back')
  assert.equal(await attempts(eventKey(event.eventId)), 0, 'check-voucher\'s event key is never spent here')

  // A request with no code judges none: nothing is claimed.
  const plain = await orderWith(event, null, PRICE)
  assert.equal(plain.status, 201, JSON.stringify(plain.body))
})

test('V-68c check-voucher\'s event cap exhausted: a correct organizer code and a gift voucher code still pass create-order', async () => {
  const event = await createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': PRICE }, competitions: BIEG })
  await enableGiftVouchers(event.eventId)
  const v = await makeVoucher(event.eventId, { percent: 15, max_uses: 5 })
  const { voucher: gift } = await paidVoucher(event, { categoryId: event.categoryIds[0] })
  const discounted = PRICE - Math.round(PRICE * 0.15)

  // Anyone can fill the anonymous event key through check-voucher.
  await fillThrottle(eventKey(event.eventId), 50)
  await checkVoucher429(event)

  const organizer = await orderWith(event, v.code, discounted)
  assert.equal(organizer.status, 201, JSON.stringify(organizer.body))
  const redeemed = await orderWith(event, gift.code, 0)
  assert.equal(redeemed.status, 201, JSON.stringify(redeemed.body))
  assert.equal(redeemed.body.data.status, 'paid')
  assert.notEqual((await one('vouchers', { id: gift.id })).redeemed_at, null, 'the gift voucher was redeemed')
  assert.equal((await one('vouchers', { id: v.id })).used, 1)
})

test('V-68c one account past its own cap gets check-voucher\'s 429; another account is unaffected; a gift code is never capped', async () => {
  const event = await createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': PRICE }, competitions: BIEG })
  await enableGiftVouchers(event.eventId)
  const v = await makeVoucher(event.eventId, { percent: 15, max_uses: 5 })
  const { voucher: gift } = await paidVoucher(event, { categoryId: event.categoryIds[0] })
  const discounted = PRICE - Math.round(PRICE * 0.15)
  const guesser = await account('guesser')
  const other = await account('other')

  await fillThrottle(accountKey(event.eventId, guesser.session.profileId), 20)
  const capped = await orderWith(event, v.code, discounted, guesser)
  assert.equal(capped.status, 429, JSON.stringify(capped.body))
  await fillThrottle(eventKey(event.eventId), 50)
  assert.deepEqual(capped.body, await checkVoucher429(event), 'the same 429 body as check-voucher')
  const guess = await orderWith(event, 'ZGADUJE-2', discounted, guesser)
  assert.equal(guess.status, 429, 'no refusal reveals anything past the cap')

  const fine = await orderWith(event, v.code, discounted, other)
  assert.equal(fine.status, 201, JSON.stringify(fine.body))
  assert.equal((await one('vouchers', { id: v.id })).used, 1, 'only the other account used the code')

  // The capped account still redeems a gift voucher: its code claims no slot.
  const redeemed = await orderWith(event, gift.code, 0, guesser)
  assert.equal(redeemed.status, 201, JSON.stringify(redeemed.body))
  assert.equal(redeemed.body.data.status, 'paid')
})

test('V-68c register-team: the team\'s code spends the account\'s own cap; check-voucher\'s full event cap never refuses a correct code', async () => {
  const event = await paidTeamEvent(owner, { price: TEAM_PRICE })
  const v = await makeVoucher(event.eventId, { percent: 15, max_uses: 5 })
  const discounted = TEAM_PRICE - Math.round(TEAM_PRICE * 0.15)
  const me = await account('captain')
  const key = accountKey(event.eventId, me.session.profileId)

  const wrong = await teamWith(event, 'ZGADUJE-1', discounted, me)
  assert.equal(wrong.status, 409, JSON.stringify(wrong.body))
  assert.equal(wrong.body.code, 'voucher_invalid')
  assert.equal(await attempts(key), 1)
  assert.equal(await attempts(eventKey(event.eventId)), 0)

  await fillThrottle(eventKey(event.eventId), 50)
  const right = await teamWith(event, v.code, discounted, me)
  assert.equal(right.status, 201, JSON.stringify(right.body))
  assert.equal(await attempts(key), 1, 'a correct code gives its slot back')

  const capper = await account('capper')
  await fillThrottle(accountKey(event.eventId, capper.session.profileId), 20)
  const capped = await teamWith(event, v.code, discounted, capper)
  assert.equal(capped.status, 429, JSON.stringify(capped.body))
  assert.deepEqual(capped.body, await checkVoucher429(event))
  assert.equal((await one('vouchers', { id: v.id })).used, 1)
  assert.equal((await rows('teams', { category_id: event.categoryIds[0] })).length, 1, 'no team made past the cap')

  const plain = await teamWith(event, null, TEAM_PRICE, capper)
  assert.equal(plain.status, 201, JSON.stringify(plain.body))
})
