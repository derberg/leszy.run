// Gift voucher, task 7: what the organizer may change while gift vouchers hold places. The close
// cannot move before the latest valid_until (voucher_window_locked); a competition with a hold, or a
// pending voucher order, cannot be hidden or repriced; preview_changes and the wizard warn about the
// active vouchers on a date, close or limit change; the opt-in change notice reaches the buyers of
// active vouchers when the date or the place changes. LOCAL stack + mock dpay + e-mail capture.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { callFn, createPublishedPaidEvent, makeClub } from './helpers/registrationFixtures.js'
import { startDpayMock } from './helpers/dpayControl.js'
import { messagesTo, startCapture, tagsFor } from './helpers/emailCapture.js'
import { buyVoucher, assertHeldInvariant, enableGiftVouchers, paidVoucher, setValidUntil } from './helpers/giftVouchers.js'
import { attemptFor, competitionOf, confirmOk, db, expireNow, one, paidOrderOk, rpc, runnerEmail } from './helpers/orders.js'
import { adult, orderGroupOk } from './helpers/groups.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'

const run = (name, startTime, capacity) => ({ name, discipline: 'run', distanceLabel: name.slice(5), startTime, capacity })
const EVENT_DATE = '2027-03-01'
const CLOSES_ON = '2027-02-28'
const UNTIL = '2027-02-10T23:00:00.000Z' // the Warsaw midnight after 10.02.2027
const isoDay = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const OPENS_ON = isoDay(-1)

let stopMock, stopCapture, clubOwner, clubSlug
before(async () => {
  localEnv()
  stopMock = await startDpayMock()
  stopCapture = await startCapture()
  await resetThrottle()
  // A club of its own with payout details: „Opublikuj zmiany” of a paid event needs them.
  clubSlug = `gv-l-${crypto.randomBytes(4).toString('hex')}`
  const club = await makeClub({ slug: clubSlug })
  const { error } = await db().from('club_payout_details').insert({
    club_id: club.clubId, legal_name: 'Klub', nip: '5260250274', iban: 'PL61109010140000071219812874', address: 'ul. Leśna 1',
  })
  if (error) throw error
  clubOwner = await sessionFor(club.ownerEmail)
})
after(async () => {
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})

const touched = new Set()
afterEach(async () => {
  for (const categoryId of touched) {
    await assertSlotInvariant(categoryId)
    await assertHeldInvariant(categoryId)
  }
  touched.clear()
})

async function giftEvent(competitions = [run('Bieg 9 km', '10:00', 50)]) {
  const prices = Object.fromEntries(competitions.map((c) => [c.name, 6000]))
  const event = await createPublishedPaidEvent(clubOwner, {
    clubSlug, competitions, prices, eventDate: EVENT_DATE, opensOn: OPENS_ON, closesOn: CLOSES_ON,
  })
  event.categoryIds.forEach((c) => touched.add(c))
  event.competitions = competitions
  await enableGiftVouchers(event.eventId)
  return event
}

async function confirmPending(order) {
  const att = await attemptFor(order.orderId, order.total)
  assert.equal((await confirmOk(order.orderId, att.txn, order.total)).outcome, 'confirmed')
}

const save = (event, section, value) => callFn('save-registration-section', clubOwner, { eventId: event.eventId, section, value })
const action = (event, name, extra = {}) => callFn('publish-registration-event', clubOwner, { eventId: event.eventId, action: name, ...extra })
const publish = (event, notify = { send: false }) => action(event, 'publish_changes', { notify })
const discard = (event) => action(event, 'discard_changes')
const closeOn = (event, closesOn) => save(event, 'basics', { opensOn: OPENS_ON, closesOn })
/** The competitions section as the wizard sends it, `over` merged into each item by index. */
const competitionsValue = (event, over = []) => ({
  pricingMode: 'fixed',
  items: event.competitions.map((c, i) => ({
    ...c, kind: 'individual', timed: true, isKids: false, categoryId: event.categoryIds[i], price: '60', ...(over[i] ?? {}),
  })),
})

test('GV-L1 moving closes_at before the latest valid_until is 409 voucher_window_locked (staging and publish_changes)', async () => {
  const event = await giftEvent()
  // Staged before any voucher exists: nothing refuses it yet.
  let r = await closeOn(event, '2027-02-05')
  assert.equal(r.status, 200, JSON.stringify(r.body))

  const { voucher } = await paidVoucher(event)
  await setValidUntil(voucher.id, UNTIL)
  const other = await paidVoucher(event)
  await setValidUntil(other.voucher.id, '2027-01-20T23:00:00.000Z')

  // „Opublikuj zmiany” re-checks the lock on what was staged.
  r = await publish(event)
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'voucher_window_locked')
  assert.equal(r.body.error, 'Nie można skrócić zapisów: niewykorzystane vouchery prezentowe są ważne do 10.02.2027.')
  assert.equal((await one('registration_settings', { event_id: event.eventId })).closes_at.slice(0, 10), '2027-02-28')

  // Staging the same value now is refused, the field named.
  r = await closeOn(event, '2027-02-05')
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'voucher_window_locked')
  assert.equal(r.body.fields.closesOn, 'Nie można skrócić zapisów: niewykorzystane vouchery prezentowe są ważne do 10.02.2027.')
  assert.match(r.body.error, /10\.02\.2027/)
  r = await closeOn(event, '2027-02-09')
  assert.equal(r.body.code, 'voucher_window_locked')

  // The last valid day itself, or later, is allowed.
  r = await closeOn(event, '2027-02-10')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  r = await closeOn(event, '2027-02-11')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  r = await publish(event)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal((await one('registration_settings', { event_id: event.eventId })).closes_at, '2027-02-11T23:00:00+00:00')
})

test('GV-L1b a voucher with a pending redemption still locks the close; a redeemed one does not', async () => {
  const event = await giftEvent()
  const cat = event.categoryIds[0]
  const { voucher } = await paidVoucher(event)
  await setValidUntil(voucher.id, UNTIL)

  // The gift code with a paying second runner: the order waits for payment, the voucher keeps its hold.
  const pending = await orderGroupOk(event, [
    adult(cat, 'self', runnerEmail('gift'), { voucherCode: voucher.code }), adult(cat, 'adult', runnerEmail('friend')),
  ], { displayed: 6000 })
  assert.equal(pending.status, 'pending')
  let v = await one('vouchers', { id: voucher.id })
  assert.deepEqual([v.used, v.holds_slot], [1, true])
  let r = await closeOn(event, '2027-02-01')
  assert.equal(r.body.code, 'voucher_window_locked', JSON.stringify(r.body))

  // Paid: the redeeming entry is confirmed, the voucher is spent, nothing holds the close any more.
  await confirmPending(pending)
  v = await one('vouchers', { id: voucher.id })
  assert.equal(v.holds_slot, false)
  r = await closeOn(event, '2027-02-01')
  assert.equal(r.status, 200, JSON.stringify(r.body))
})

test('GV-L1c an unpaid voucher order locks the close at the date its buyer ticked; once it lapses it does not', async () => {
  const event = await giftEvent()
  const order = await buyVoucher(event)
  const ticked = (await one('orders', { id: order.orderId })).gift_valid_until
  assert.ok(ticked, 'the order stores the date the buyer ticked')
  assert.ok(new Date(ticked) > new Date(`${isoDay(5)}T23:00:00Z`), ticked)
  assert.equal((await db().from('vouchers').select('id').eq('gift_order_id', order.orderId)).data.length, 0)

  // No vouchers row yet: only the pending order says how long the voucher will be valid.
  let r = await closeOn(event, isoDay(5))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'voucher_window_locked')

  // Lapsed unpaid: nothing holds the close.
  await expireNow(order.orderId)
  r = await closeOn(event, isoDay(5))
  assert.equal(r.status, 200, JSON.stringify(r.body))
})

test('GV-L2 hiding or repricing a competition with held > 0 is competition_locked / price_locked; a pending voucher order locks it too', async () => {
  const held = await giftEvent()
  await paidVoucher(held)
  assert.equal((await competitionOf(held.categoryIds[0])).held, 1)
  let r = await save(held, 'competitions', competitionsValue(held, [{ hidden: true }]))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'competition_locked')
  r = await save(held, 'competitions', competitionsValue(held, [{ price: '70' }]))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'price_locked')

  // Two competitions: hiding the only one would leave the event none to publish.
  const pending = await giftEvent([run('Bieg 9 km', '10:00', 50), run('Bieg 5 km', '11:00', 50)])
  const order = await buyVoucher(pending)
  assert.equal((await competitionOf(pending.categoryIds[0])).held, 0)
  r = await save(pending, 'competitions', competitionsValue(pending, [{ hidden: true }]))
  assert.equal(r.body.code, 'competition_locked', JSON.stringify(r.body))
  r = await save(pending, 'competitions', competitionsValue(pending, [{ price: '70' }]))
  assert.equal(r.body.code, 'price_locked', JSON.stringify(r.body))

  await expireNow(order.orderId)
  assert.equal((await one('orders', { id: order.orderId })).status, 'expired')
  r = await save(pending, 'competitions', competitionsValue(pending, [{ hidden: true }]))
  assert.equal(r.status, 200, JSON.stringify(r.body))
  r = await publish(pending)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.notEqual((await competitionOf(pending.categoryIds[0])).hidden_at, null)
})

test('GV-L3s get-registration-event says giftVouchersSold: false before a sale, true after one (Płatności stays for its list)', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 50)])
  const sold = async () => {
    const g = await callFn('get-registration-event', clubOwner, { eventId: event.eventId })
    assert.equal(g.status, 200, JSON.stringify(g.body))
    return g.body.data.giftVouchersSold
  }
  assert.equal(await sold(), false)
  await paidVoucher(event, { categoryId: event.categoryIds[0] })
  assert.equal(await sold(), true)
})

test('GV-L3 preview_changes returns the warning with the count per competition for a date, close or limit change', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 50), run('Bieg 5 km', '11:00', 50)])
  const [a] = event.categoryIds
  for (let i = 0; i < 3; i++) {
    const { voucher } = await paidVoucher(event, { categoryId: a })
    await setValidUntil(voucher.id, i === 0 ? UNTIL : '2027-01-31T23:00:00.000Z')
  }
  const warnings = async () => {
    const r = await action(event, 'preview_changes')
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body.data.giftVoucherWarnings
  }
  const text = 'Masz 3 niewykorzystane vouchery prezentowe (ważne do 10.02.2027).'

  // Nothing staged: no warning.
  assert.deepEqual(await warnings(), [])

  // The organizer's wizard reads the holds (owner/admin).
  const g = await callFn('get-registration-event', clubOwner, { eventId: event.eventId })
  assert.equal(g.status, 200, JSON.stringify(g.body))
  assert.deepEqual(g.body.data.giftVoucherHolds, [{ categoryId: a, name: 'Bieg 9 km', active: 3, validUntil: UNTIL }])

  let r = await save(event, 'basics', { eventDate: '2027-03-02' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(await warnings(), [{ categoryId: null, name: null, active: 3, validUntil: UNTIL, text }])
  await discard(event)

  r = await closeOn(event, '2027-02-20')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(await warnings(), [{ categoryId: null, name: null, active: 3, validUntil: UNTIL, text }])
  await discard(event)

  r = await save(event, 'competitions', competitionsValue(event, [{ capacity: 40 }]))
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(await warnings(), [{ categoryId: a, name: 'Bieg 9 km', active: 3, validUntil: UNTIL, text }])
  await discard(event)

  // A limit change of the competition without vouchers, or a name change: no warning.
  r = await save(event, 'competitions', competitionsValue(event, [{}, { capacity: 40 }]))
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(await warnings(), [])
  await discard(event)
  r = await save(event, 'basics', { name: `Inna nazwa ${crypto.randomBytes(3).toString('hex')}` })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(await warnings(), [])
})

test('GV-L4 the opt-in change notice reaches an active voucher buyer when the place changes, not when only a start time changes', async () => {
  const event = await giftEvent()
  const runner = runnerEmail('l4')
  await paidOrderOk(event, { emails: [runner] })
  const buyer = runnerEmail('buyer')
  await paidVoucher(event, { email: buyer })
  // The buyer of two vouchers who also runs: one message.
  const both = runnerEmail('both')
  await paidOrderOk(event, { emails: [both] })
  await paidVoucher(event, { email: both })
  await paidVoucher(event, { email: both })
  // A redeemed voucher's buyer and an expired voucher's buyer: none.
  const redeemedBuyer = runnerEmail('redeemed')
  const redeemed = await paidVoucher(event, { email: redeemedBuyer })
  const out = await orderGroupOk(event, [adult(event.categoryIds[0], 'self', runnerEmail('gift'), { voucherCode: redeemed.voucher.code })], { displayed: 0 })
  assert.equal(out.status, 'paid')
  const expiredBuyer = runnerEmail('expired')
  const expired = await paidVoucher(event, { email: expiredBuyer })
  await setValidUntil(expired.voucher.id, new Date(Date.now() - 60_000).toISOString())
  const ex = await rpc('expire_gift_vouchers', {})
  assert.ifError(ex.error)
  assert.equal((await one('vouchers', { id: expired.voucher.id })).holds_slot, false)

  let r = await save(event, 'basics', { townLabel: 'Pilchowice', townArea: 'GM. PILCHOWICE · ŚLĄSKIE' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  r = await action(event, 'preview_changes')
  // runner, buyer, both (one address); the redeeming runner is registered too.
  assert.equal(r.body.data.recipientCount, 4, JSON.stringify(r.body))
  assert.equal(r.body.data.buyerCount, 1, 'the buyer who also runs counts as a runner')
  const subject = `Zmiana miejsca ${crypto.randomBytes(3).toString('hex')}`
  r = await publish(event, { send: true, subject, body: 'Start w Pilchowicach.' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.data.notice.recipientCount, 4)
  const got = async (address) => (await messagesTo(address)).filter((m) => m.subject === subject)
  const [toBuyer] = await got(buyer)
  assert.ok(toBuyer, 'the active voucher buyer gets the notice')
  assert.equal(tagsFor(toBuyer, buyer).to_role, 'buyer')
  assert.equal((await got(both)).length, 1)
  assert.equal(tagsFor((await got(both))[0], both).to_role, 'runner')
  assert.equal((await got(runner)).length, 1)
  assert.equal((await got(redeemedBuyer)).length, 0)
  assert.equal((await got(expiredBuyer)).length, 0)

  // A start time change only: the runners, never the buyer (a second event: the notice is hourly).
  const second = await giftEvent()
  const runner2 = runnerEmail('l4b')
  await paidOrderOk(second, { emails: [runner2] })
  const buyer2 = runnerEmail('buyer2')
  await paidVoucher(second, { email: buyer2 })
  r = await save(second, 'competitions', competitionsValue(second, [{ startTime: '10:30' }]))
  assert.equal(r.status, 200, JSON.stringify(r.body))
  r = await action(second, 'preview_changes')
  assert.equal(r.body.data.recipientCount, 1)
  assert.equal(r.body.data.buyerCount, 0)
  const subject2 = `Zmiana godziny ${crypto.randomBytes(3).toString('hex')}`
  r = await publish(second, { send: true, subject: subject2, body: 'Start o 10:30.' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.data.notice.recipientCount, 1)
  assert.equal((await messagesTo(runner2)).filter((m) => m.subject === subject2).length, 1)
  assert.equal((await messagesTo(buyer2)).filter((m) => m.subject === subject2).length, 0)
})
