// Gift voucher, task 5: redeeming a gift voucher's code moves the place it holds into a taken one
// (held − 1, taken + 1) when the entry is confirmed: a 0 zł order at once (create_order), a paid one at
// payment (registration_claim_order), a late payment of an expired one too, unless the voucher
// expired meanwhile (late refund, reason voucher). A spent gift voucher is never revived.
// LOCAL stack + mock dpay.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EDGE_PROXY, localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { acceptAgreement, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { startDpayMock } from './helpers/dpayControl.js'
import {
  attemptFor, competitionOf, confirm, confirmOk, consentIds, db, expireNow, one, orderOf, profileFor, rows, rpc, runnerEmail,
} from './helpers/orders.js'
import { adult, orderGroup, orderGroupOk } from './helpers/groups.js'
import { makeExtra, makeVoucher, vouchersMade } from './helpers/cart.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'
import { assertVoucherInvariant } from './helpers/voucherInvariant.js'
import { assertHeldInvariant, enableGiftVouchers, lockProbe, paidVoucher, setValidUntil } from './helpers/giftVouchers.js'
import { changeOk } from './helpers/competitionChange.js'
import { accept, enableTransfers, inviteOk, organizerTransfer, paidEntry } from './helpers/transfers.js'

const OWNER = 'owner@zatyrani-test.local'
const run = (name, startTime, capacity) => ({ name, discipline: 'run', distanceLabel: name.slice(5), startTime, capacity })

let owner, ownerId, stopMock
before(async () => {
  localEnv()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor(OWNER)
  ownerId = await profileFor(OWNER)
})
after(async () => { if (stopMock) await stopMock() })

const touched = new Set()
const gifts = new Set()
afterEach(async () => {
  for (const categoryId of touched) {
    await assertSlotInvariant(categoryId)
    await assertHeldInvariant(categoryId)
  }
  for (const id of new Set([...gifts, ...vouchersMade])) await assertVoucherInvariant(id)
  touched.clear()
  gifts.clear()
  vouchersMade.clear()
})

async function giftEvent(competitions, prices) {
  const event = await createPublishedPaidEvent(owner, { competitions, prices })
  event.categoryIds.forEach((c) => touched.add(c))
  await enableGiftVouchers(event.eventId)
  return event
}
/** A paid gift voucher for the competition → its vouchers row (remembered for the invariant). */
async function gift(event, categoryId) {
  const { voucher } = await paidVoucher(event, { categoryId })
  gifts.add(voucher.id)
  return voucher
}
const counts = async (categoryId) => {
  const c = await competitionOf(categoryId)
  return { taken: c.taken, held: c.held }
}
const voucherOf = (id) => one('vouchers', { id })
const ip = () => `198.51.100.${crypto.randomInt(1, 255)}`
async function edge(fn, body, session) {
  const res = await fetch(`${localEnv().functionsUrl}/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...EDGE_PROXY, 'x-forwarded-for': ip(), ...(session ? { cookie: session.cookie } : {}) },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json }
}
const runner = (email) => ({ firstName: 'Ola', lastName: 'Leśna', birthDate: '1990-05-01', gender: 'K', email, phone: '600100200' })

/** The redemption as the runner sends it (create-order, the real path) → { status, body }. */
async function redeemOnline(event, categoryId, code, { extras, displayed = 0, email = runnerEmail('redeem') } = {}) {
  return edge('create-order', {
    people: [{ categoryId, person: runner(email), voucherCode: code, ...(extras ? { extras } : {}) }],
    acceptedConsentIds: await consentIds(event.eventId), serviceRegulamin: true, displayedTotal: displayed,
  }, await sessionFor(email))
}

/** A 0 zł create_order with the gift code → the confirmed registration row. */
async function redeemed(event, categoryId, code) {
  const out = await orderGroupOk(event, [adult(categoryId, 'self', runnerEmail('gift'), { voucherCode: code })], { displayed: 0 })
  assert.equal(out.status, 'paid')
  const [reg] = await rows('registrations', { order_id: out.orderId })
  assert.equal(reg.status, 'confirmed')
  return reg
}

/** A pending redemption carrying one extra (so it must be paid) → the create_order result. */
async function pendingRedemption(event, categoryId, code, variant) {
  const out = await orderGroupOk(event, [
    { ...adult(categoryId, 'self', runnerEmail('redeem'), { voucherCode: code }), extras: [{ variantId: variant.id, qty: 1 }] },
  ], { displayed: 4500 })
  assert.equal(out.status, 'pending')
  return out
}

/** An ordinary code (vouchersMade) whose id sorts before `than`: the lock order under test needs it first. */
async function ordinaryBefore(eventId, than, over) {
  const v = await makeVoucher(eventId, { id: `00000000-0000-4000-8000-${crypto.randomBytes(6).toString('hex')}`, ...over })
  assert.ok(v.id < than, `ordinary ${v.id} sorts before gift ${than}`)
  return v
}
const holdVoucher = (id) => (tx) => tx`SELECT 1 FROM public.vouchers WHERE id = ${id} FOR UPDATE`
const voucherFree = (id) => (tx) => tx`SELECT 1 FROM public.vouchers WHERE id = ${id} FOR UPDATE NOWAIT`

function assertSpent(v) {
  assert.equal(v.used, 1)
  assert.equal(v.holds_slot, false)
  assert.ok(v.redeemed_at, 'redeemed_at is set')
}

test('GV-R1 redeem with no extras (0 zł order through create-order): held −1, taken +1, voucher used 1 and redeemed', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 10)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  const voucher = await gift(event, cat)
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })

  const r = await redeemOnline(event, cat, voucher.code)
  assert.equal(r.status, 201, JSON.stringify(r.body))
  const order = await orderOf(r.body.data.orderId)
  assert.deepEqual([order.status, order.total], ['paid', 0])
  const [reg] = await rows('registrations', { order_id: order.id })
  assert.deepEqual([reg.status, reg.voucher_id, reg.price], ['confirmed', voucher.id, 0])
  assertSpent(await voucherOf(voucher.id))
  assert.deepEqual(await counts(cat), { taken: 1, held: 0 })
})

test('GV-R2 redeem with an extra: the pending order keeps the hold; payment moves it (held −1, taken +1)', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 2)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  await orderGroupOk(event, [adult(cat, 'self', runnerEmail('first'))]).then(async (o) => {
    const att = await attemptFor(o.orderId, o.total)
    assert.equal((await confirmOk(o.orderId, att.txn, o.total)).outcome, 'confirmed')
  })
  const voucher = await gift(event, cat)
  assert.deepEqual(await counts(cat), { taken: 1, held: 1 })

  const { variants } = await makeExtra(event, { price: 4500 })
  const r = await redeemOnline(event, cat, voucher.code, { extras: [{ variantId: variants.M.id, qty: 1 }], displayed: 4500 })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  const orderId = r.body.data.orderId
  assert.equal((await orderOf(orderId)).status, 'pending')
  let v = await voucherOf(voucher.id)
  assert.deepEqual([v.used, v.holds_slot, v.redeemed_at], [1, true, null])
  assert.deepEqual(await counts(cat), { taken: 1, held: 1 })

  // Paying is allowed: the order uses its own hold.
  assert.equal((await rpc('registration_order_fits', { p_order_id: orderId })).data, true)
  const att = await attemptFor(orderId, 4500)
  assert.equal((await confirmOk(orderId, att.txn, 4500)).outcome, 'confirmed')
  const [reg] = await rows('registrations', { order_id: orderId })
  assert.equal(reg.status, 'confirmed')
  assertSpent(await voucherOf(voucher.id))
  assert.deepEqual(await counts(cat), { taken: 2, held: 0 })
})

test('GV-R3 the code is refused in another competition (voucher_category) and a second time (voucher_used_up)', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 10), run('Bieg 5 km', '11:00', 10)], { 'Bieg 9 km': 6000, 'Bieg 5 km': 6000 })
  const [cat, other] = event.categoryIds
  const voucher = await gift(event, cat)

  const wrong = await orderGroup(event, [adult(other, 'self', runnerEmail('other'), { voucherCode: voucher.code })], { displayed: 0 })
  assert.equal(wrong.error?.message, 'voucher_category:0', JSON.stringify(wrong))
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
  assert.deepEqual(await counts(other), { taken: 0, held: 0 })

  await redeemed(event, cat, voucher.code)
  assert.deepEqual(await counts(cat), { taken: 1, held: 0 })
  const again = await orderGroup(event, [adult(cat, 'self', runnerEmail('again'), { voucherCode: voucher.code })], { displayed: 0 })
  assert.equal(again.error?.message, 'voucher_used_up:0', JSON.stringify(again))
  assert.deepEqual(await counts(cat), { taken: 1, held: 0 })
  assertSpent(await voucherOf(voucher.id))
})

test('GV-R4 a redemption order that expires gives the use back and keeps the hold; the code then redeems again', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 10)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  const voucher = await gift(event, cat)
  const { variants } = await makeExtra(event, { price: 4500 })
  const out = await pendingRedemption(event, cat, voucher.code, variants.M)

  await expireNow(out.orderId)
  assert.equal((await orderOf(out.orderId)).status, 'expired')
  const v = await voucherOf(voucher.id)
  assert.deepEqual([v.used, v.holds_slot, v.redeemed_at], [0, true, null])
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })

  await redeemed(event, cat, voucher.code)
  assertSpent(await voucherOf(voucher.id))
  assert.deepEqual(await counts(cat), { taken: 1, held: 0 })
})

test('GV-R5 late payment of that expired order re-claims the use and moves the hold; when the voucher expired meanwhile it is refunded (voucher)', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 10)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  const { variants } = await makeExtra(event, { price: 4500 })

  // A: the voucher still holds its place.
  const a = await gift(event, cat)
  const outA = await pendingRedemption(event, cat, a.code, variants.M)
  const attA = await attemptFor(outA.orderId, 4500)
  await expireNow(outA.orderId)
  assert.equal((await voucherOf(a.id)).used, 0)
  const doneA = await confirmOk(outA.orderId, attA.txn, 4500)
  assert.equal(doneA.outcome, 'late_confirmed')
  assert.equal((await rows('registrations', { order_id: outA.orderId }))[0].status, 'confirmed')
  assertSpent(await voucherOf(a.id))
  assert.deepEqual(await counts(cat), { taken: 1, held: 0 })

  // B: the voucher expired meanwhile (the real expiry job: the hold released, expired_at set).
  const b = await gift(event, cat)
  const outB = await pendingRedemption(event, cat, b.code, variants.M)
  const attB = await attemptFor(outB.orderId, 4500)
  await expireNow(outB.orderId)
  assert.deepEqual(await counts(cat), { taken: 1, held: 1 })
  await setValidUntil(b.id, Date.now() - 1_000)
  const expired = await rpc('expire_gift_vouchers', {})
  assert.ifError(expired.error)
  assert.equal(expired.data, 1)
  assert.ok((await voucherOf(b.id)).expired_at, 'expired by the job')
  assert.deepEqual(await counts(cat), { taken: 1, held: 0 })
  const doneB = await confirmOk(outB.orderId, attB.txn, 4500)
  assert.equal(doneB.outcome, 'late_refund', JSON.stringify(doneB))
  assert.equal(doneB.refund.reason, 'voucher')
  const regsB = await rows('registrations', { order_id: outB.orderId })
  assert.equal(regsB.filter((x) => x.status === 'confirmed').length, 0)
  const vb = await voucherOf(b.id)
  assert.deepEqual([vb.used, vb.holds_slot, vb.redeemed_at], [0, false, null])
  assert.deepEqual(await counts(cat), { taken: 1, held: 0 })
})

test('GV-R6 cancelling a confirmed redeemed entry frees its place once; the voucher stays used and is not revived', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 10)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  const voucher = await gift(event, cat)
  const reg = await redeemed(event, cat, voucher.code)
  const before = await voucherOf(voucher.id)
  assert.deepEqual(await counts(cat), { taken: 1, held: 0 })

  const c = await rpc('cancel_registration', { p_registration_id: reg.id, p_reason: 'organizer', p_actor: ownerId })
  assert.ifError(c.error)
  assert.deepEqual(await counts(cat), { taken: 0, held: 0 })
  const after = await voucherOf(voucher.id)
  assertSpent(after)
  assert.equal(after.redeemed_at, before.redeemed_at)

  const { slug } = await one('registration_settings', { event_id: event.eventId })
  const check = await edge('check-voucher', { slug, categoryId: cat, code: voucher.code })
  assert.equal(check.status, 422, JSON.stringify(check.body))
  assert.equal(check.body.code, 'voucher_used_up')
})

test('GV-R7 move, then transfer, then cancel a redeemed entry: the voucher stays spent, one place freed in the end', async () => {
  const event = await giftEvent([run('Bieg 10 km', '10:00', 10), run('Bieg 8 km', '10:20', 10)], { 'Bieg 10 km': 10000, 'Bieg 8 km': 8000 })
  const [source, cheaper] = event.categoryIds
  const voucher = await gift(event, source)
  const reg = await redeemed(event, source, voucher.code)
  const step = async (expected) => {
    assertSpent(await voucherOf(voucher.id))
    assert.deepEqual([await counts(source), await counts(cheaper)], expected)
    for (const c of [source, cheaper]) {
      await assertSlotInvariant(c)
      await assertHeldInvariant(c)
    }
    await assertVoucherInvariant(voucher.id)
  }
  await step([{ taken: 1, held: 0 }, { taken: 0, held: 0 }])

  assert.equal((await changeOk(reg.id, cheaper, 0)).outcome, 'moved')
  await step([{ taken: 0, held: 0 }, { taken: 1, held: 0 }])

  const t = await organizerTransfer(event, reg.id, ownerId, { categoryId: cheaper })
  assert.ifError(t.error)
  const newReg = await one('registrations', { id: t.data.registrationId })
  assert.deepEqual([newReg.status, newReg.voucher_id], ['confirmed', voucher.id])
  await step([{ taken: 0, held: 0 }, { taken: 1, held: 0 }])

  assert.ifError((await rpc('cancel_registration', { p_registration_id: newReg.id, p_reason: 'organizer', p_actor: ownerId })).error)
  await step([{ taken: 0, held: 0 }, { taken: 0, held: 0 }])
})

test('GV-R8 a full competition: a gift redemption still succeeds from its own hold while an ordinary 0 zł registration is full', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 2)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  const first = await orderGroupOk(event, [adult(cat, 'self', runnerEmail('first'))])
  const att = await attemptFor(first.orderId, first.total)
  assert.equal((await confirmOk(first.orderId, att.txn, first.total)).outcome, 'confirmed')
  const voucher = await gift(event, cat)
  assert.deepEqual(await counts(cat), { taken: 1, held: 1 })

  // An ordinary 0 zł entry (an organizer's 100% code) claims at once: full.
  const code100 = await makeVoucher(event.eventId, { percent: 100, max_uses: 5 })
  const zero = await orderGroup(event, [adult(cat, 'self', runnerEmail('zero'), { voucherCode: code100.code })], { displayed: 0 })
  assert.equal(zero.error?.message, `full:${cat}`, JSON.stringify(zero))

  // check-voucher tells the form which code holds a place here (holdsPlace): the gift code, not the organizer's.
  const { slug } = await one('registration_settings', { event_id: event.eventId })
  const giftCheck = await edge('check-voucher', { slug, categoryId: cat, code: voucher.code })
  assert.deepEqual([giftCheck.status, giftCheck.body.data], [200, { percent: 100, price: 0, holdsPlace: true }])
  const plainCheck = await edge('check-voucher', { slug, categoryId: cat, code: code100.code })
  assert.deepEqual([plainCheck.status, plainCheck.body.data?.holdsPlace], [200, false])

  const reg = await redeemed(event, cat, voucher.code)
  assert.equal(reg.voucher_id, voucher.id)
  assertSpent(await voucherOf(voucher.id))
  assert.deepEqual(await counts(cat), { taken: 2, held: 0 })
})

test('GV-R9 one 0 zł order with an ordinary 100% code and a gift code: the vouchers are locked in id order, both entries confirmed', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 10)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  const voucher = await gift(event, cat)
  const plain = await ordinaryBefore(event.eventId, voucher.id, { percent: 100 })
  const people = [
    adult(cat, 'self', runnerEmail('mixed'), { voucherCode: voucher.code }),
    adult(cat, 'adult', runnerEmail('mixed2'), { voucherCode: plain.code }),
  ]
  // While create_order waits for the ordinary code (the lower id), it must not hold the gift voucher yet.
  const { free, result } = await lockProbe({
    hold: holdVoucher(plain.id),
    call: () => orderGroup(event, people, { displayed: 0 }),
    probe: voucherFree(voucher.id),
  })
  assert.equal(free, true, 'the gift voucher (higher id) is not locked before the ordinary code')
  assert.ifError(result.error)
  assert.equal(result.data.status, 'paid')
  const regs = await rows('registrations', { order_id: result.data.orderId })
  assert.deepEqual(regs.map((r) => r.status), ['confirmed', 'confirmed'])
  assert.deepEqual(regs.map((r) => r.voucher_id).sort(), [plain.id, voucher.id].sort())
  assert.equal((await voucherOf(plain.id)).used, 1)
  assertSpent(await voucherOf(voucher.id))
  assert.deepEqual(await counts(cat), { taken: 2, held: 0 })
})

test('GV-R10 late payment of an expired order with an ordinary code and a gift code: the vouchers are locked in id order, confirmed', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 10)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  const voucher = await gift(event, cat)
  const plain = await ordinaryBefore(event.eventId, voucher.id, { percent: 15 })
  const out = await orderGroupOk(event, [
    adult(cat, 'self', runnerEmail('mixed'), { voucherCode: voucher.code }),
    adult(cat, 'adult', runnerEmail('mixed2'), { voucherCode: plain.code }),
  ], { displayed: 5100 })
  assert.equal(out.status, 'pending')
  const att = await attemptFor(out.orderId, 5100)
  await expireNow(out.orderId)
  assert.equal((await voucherOf(plain.id)).used, 0)
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })

  // registration_claim_order re-claims the ordinary code (registration_reclaim_cart) and redeems the gift
  // one: while it waits for the ordinary code (the lower id), it must not hold the gift voucher yet.
  const { free, result } = await lockProbe({
    hold: holdVoucher(plain.id),
    call: () => confirm(out.orderId, att.txn, 5100),
    probe: voucherFree(voucher.id),
  })
  assert.equal(free, true, 'the gift voucher (higher id) is not locked before the ordinary code')
  assert.ifError(result.error)
  assert.equal(result.data.outcome, 'late_confirmed', JSON.stringify(result.data))
  const regs = await rows('registrations', { order_id: out.orderId })
  assert.deepEqual(regs.map((r) => r.status), ['confirmed', 'confirmed'])
  assert.equal((await voucherOf(plain.id)).used, 1)
  assertSpent(await voucherOf(voucher.id))
  assert.deepEqual(await counts(cat), { taken: 2, held: 0 })
})

test('GV-R11 a transfer into a competition whose last places gift vouchers hold is refused (full); the voucher then redeems (sec M1)', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 10), run('Bieg 5 km', '11:00', 2)], { 'Bieg 9 km': 6000, 'Bieg 5 km': 6000 })
  const [from, into] = event.categoryIds
  await enableTransfers(event)
  const holder = await paidEntry(event, { categoryId: from })
  await paidEntry(event, { categoryId: into })
  const voucher = await gift(event, into)
  assert.deepEqual(await counts(into), { taken: 1, held: 1 })

  // The runner's invite, accepted into the held-full competition, and the organizer's transfer: both full.
  const t = await inviteOk(holder.reg.id, holder.profileId)
  // transfer-accept's preview offers only competitions with a free place (the package's own always).
  const preview = await edge('transfer-accept', { token: t.token })
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  assert.deepEqual(preview.body.data.competitions.map((c) => c.categoryId), [from])
  const runnerTry = await accept(event, t.hash, { categoryId: into })
  assert.equal(runnerTry.error?.message, 'full', JSON.stringify(runnerTry))
  const organizerTry = await organizerTransfer(event, holder.reg.id, ownerId, { categoryId: into })
  assert.equal(organizerTry.error?.message, 'full', JSON.stringify(organizerTry))
  assert.deepEqual([await counts(from), await counts(into)], [{ taken: 1, held: 0 }, { taken: 1, held: 1 }])
  assert.equal((await one('registrations', { id: holder.reg.id })).status, 'confirmed')


  const reg = await redeemed(event, into, voucher.code)
  assertSpent(await voucherOf(voucher.id))
  assert.equal(reg.category_id, into)
  assert.deepEqual(await counts(into), { taken: 2, held: 0 })
})

/** Sets a competition's limit directly (some other path overfilled it); LOCAL stack only. */
async function setCapacity(categoryId, capacity) {
  const { error } = await db().from('competitions').update({ capacity }).eq('category_id', categoryId)
  assert.ifError(error)
}

test('GV-R12 a competition already over its limit: the gift voucher still redeems, 0 zł at once and with an extra at payment; an ordinary entry stays full (sec M1)', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 5)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  await orderGroupOk(event, [adult(cat, 'self', runnerEmail('first'))]).then(async (o) => {
    const att = await attemptFor(o.orderId, o.total)
    assert.equal((await confirmOk(o.orderId, att.txn, o.total)).outcome, 'confirmed')
  })
  const zero = await gift(event, cat)
  const paid = await gift(event, cat)
  assert.deepEqual(await counts(cat), { taken: 1, held: 2 })
  // Overfilled by some other path: taken + held = 3 > 1.
  await setCapacity(cat, 1)

  const code100 = await makeVoucher(event.eventId, { percent: 100, max_uses: 5 })
  const plain = await orderGroup(event, [adult(cat, 'self', runnerEmail('plain'), { voucherCode: code100.code })], { displayed: 0 })
  assert.equal(plain.error?.message, `full:${cat}`, JSON.stringify(plain))

  // 0 zł: the hold becomes a taken place in one statement, no capacity test.
  await redeemed(event, cat, zero.code)
  assertSpent(await voucherOf(zero.id))
  assert.deepEqual(await counts(cat), { taken: 2, held: 1 })

  // With an extra: create_order and registration_order_fits let it through, payment moves the hold.
  const { variants } = await makeExtra(event, { price: 4500 })
  const out = await pendingRedemption(event, cat, paid.code, variants.M)
  assert.equal((await rpc('registration_order_fits', { p_order_id: out.orderId })).data, true)
  const att = await attemptFor(out.orderId, 4500)
  assert.equal((await confirmOk(out.orderId, att.txn, 4500)).outcome, 'confirmed')
  assertSpent(await voucherOf(paid.id))
  assert.deepEqual(await counts(cat), { taken: 3, held: 0 })
})
