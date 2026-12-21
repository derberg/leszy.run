// Gift voucher, task 4: every capacity check counts taken + held (claim_competition_slots,
// registration_order_fits, change_competition, the limit), and moving a gift-redeemed entry charges
// only the list-price difference, never a refund. LOCAL stack + mock dpay.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EDGE_PROXY, localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedPaidEvent, makeClub } from './helpers/registrationFixtures.js'
import { startDpayMock } from './helpers/dpayControl.js'
import {
  attemptFor, competitionOf, confirmOk, consentIds, createOrder, db, orderOf, orderOk, paidOrderOk, rows, rpc,
  runnerEmail, setSettings,
} from './helpers/orders.js'
import { adult, orderGroup, orderGroupOk } from './helpers/groups.js'
import { makeExtra, makeVoucher, vouchersMade } from './helpers/cart.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'
import { assertHeldInvariant, buyVoucher, enableGiftVouchers, paidVoucher } from './helpers/giftVouchers.js'
import { cancelSurcharge, changeCompetition, changeOk } from './helpers/competitionChange.js'
import { changePreview } from '../../supabase/functions/_shared/registration/changeCompetitionFlow.js'

const run = (name, startTime, capacity) => ({ name, discipline: 'run', distanceLabel: name.slice(5), startTime, capacity })

let owner, stopMock
before(async () => {
  localEnv()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => { if (stopMock) await stopMock() })

const touched = new Set()
afterEach(async () => {
  for (const categoryId of touched) {
    await assertSlotInvariant(categoryId)
    await assertHeldInvariant(categoryId)
  }
  touched.clear()
  vouchersMade.clear()
})

async function giftEvent(competitions, prices, { session = owner, clubSlug } = {}) {
  const event = await createPublishedPaidEvent(session, { competitions, prices, ...(clubSlug ? { clubSlug } : {}) })
  event.categoryIds.forEach((c) => touched.add(c))
  await enableGiftVouchers(event.eventId)
  return event
}
const counts = async (categoryId) => {
  const c = await competitionOf(categoryId)
  return { taken: c.taken, held: c.held }
}
const ip = () => `198.51.100.${crypto.randomInt(1, 255)}`
async function edge(fn, body, session) {
  const res = await fetch(`${localEnv().functionsUrl}/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...EDGE_PROXY, 'x-forwarded-for': ip(), cookie: session.cookie },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json }
}
const runner = (email) => ({ firstName: 'Ola', lastName: 'Leśna', birthDate: '1990-05-01', gender: 'K', email, phone: '600100200' })

/** A confirmed entry redeeming the gift voucher (a 0 zł create_order with its code) → the registration row. */
async function redeemed(event, categoryId, code) {
  const out = await orderGroupOk(event, [adult(categoryId, 'self', runnerEmail('gift'), { voucherCode: code })], { displayed: 0 })
  assert.equal(out.status, 'paid')
  const [reg] = await rows('registrations', { order_id: out.orderId })
  assert.equal(reg.status, 'confirmed')
  assert.equal(reg.price, 0)
  return reg
}

test('GV-K1 a held place blocks the last free registration, the last 0 zł order and a competition change into it', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 2), run('Bieg 5 km', '11:00', 50)], { 'Bieg 9 km': 6000, 'Bieg 5 km': 6000 })
  const [full, other] = event.categoryIds
  await paidOrderOk(event, { categoryId: full })
  await paidVoucher(event, { categoryId: full })
  assert.deepEqual(await counts(full), { taken: 1, held: 1 })

  // A 0 zł cart (an organizer's 100% code) claims at once: full.
  const code100 = await makeVoucher(event.eventId, { percent: 100, max_uses: 5 })
  const zero = await orderGroup(event, [adult(full, 'self', runnerEmail('zero'), { voucherCode: code100.code })], { displayed: 0 })
  assert.equal(zero.error?.message, `full:${full}`, JSON.stringify(zero))

  // A move into it at the same price (moved now, a claim): full.
  const out = await paidOrderOk(event, { categoryId: other })
  const [entry] = await rows('registrations', { order_id: out.orderId })
  assert.equal((await changeCompetition(entry.id, full, 0)).error?.message, 'full')
  const preview = await changePreview(db(), entry.id)
  assert.equal(preview.targets.find((t) => t.categoryId === full).reason, 'full')

  // register-free (the event switched to free pricing on the local stack only).
  await setSettings(event.eventId, { pricing_mode: 'free' })
  const email = runnerEmail('free')
  const r = await edge('register-free', {
    categoryId: full, serviceRegulamin: true, acceptedConsentIds: await consentIds(event.eventId), person: runner(email),
  }, await sessionFor(email))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'full')
  await setSettings(event.eventId, { pricing_mode: 'fixed' })

  assert.deepEqual(await counts(full), { taken: 1, held: 1 })
})

test('GV-K2 a registration order into a competition whose only free place is held is refused, and a pending one is refunded at payment', async () => {
  const event = await giftEvent([run('Bieg 9 km', '10:00', 2)], { 'Bieg 9 km': 6000 })
  const cat = event.categoryIds[0]
  // Created and sent to dpay before the voucher was paid.
  const early = await orderOk(event)
  const att = await attemptFor(early.orderId, early.total)
  await paidOrderOk(event)
  await paidVoucher(event)
  assert.deepEqual(await counts(cat), { taken: 1, held: 1 })

  const email = runnerEmail('late')
  const r = await edge('create-order', {
    categoryId: cat, person: runner(email), acceptedConsentIds: await consentIds(event.eventId),
    serviceRegulamin: true, displayedTotal: 6000,
  }, await sessionFor(email))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'full')
  assert.equal(r.body.error, 'Brak wolnych miejsc w tej konkurencji.', 'the single-person body keeps its answer')

  const done = await confirmOk(early.orderId, att.txn, early.total)
  assert.equal(done.outcome, 'late_refund')
  assert.equal(done.refund.reason, 'full')
  assert.equal((await orderOf(early.orderId)).status, 'cancelled')
  assert.deepEqual(await counts(cat), { taken: 1, held: 1 })
})

test('GV-K3 the limit cannot go below taken + held (capacity_below_taken, message names the vouchers)', async () => {
  // A club of its own with payout details, so „Opublikuj zmiany” of a paid event is not blocked.
  const slug = `gv-k3-${crypto.randomBytes(4).toString('hex')}`
  const club = await makeClub({ slug })
  const { error: pErr } = await db().from('club_payout_details').insert({
    club_id: club.clubId, legal_name: 'Klub', nip: '5260250274', iban: 'PL61109010140000071219812874', address: 'ul. Leśna 1',
  })
  assert.ifError(pErr)
  const clubOwner = await sessionFor(club.ownerEmail)
  const event = await giftEvent([run('Bieg 9 km', '10:00', 10)], { 'Bieg 9 km': 6000 }, { session: clubOwner, clubSlug: slug })
  const cat = event.categoryIds[0]
  await paidOrderOk(event)
  await paidOrderOk(event)
  await paidVoucher(event)
  assert.deepEqual(await counts(cat), { taken: 2, held: 1 })

  const withLimit = (capacity) => callFn('save-registration-section', clubOwner, {
    eventId: event.eventId, section: 'competitions',
    value: { pricingMode: 'fixed', items: [{ ...run('Bieg 9 km', '10:00', capacity), kind: 'individual', timed: true, isKids: false, categoryId: cat, price: '60' }] },
  })
  const publish = () => callFn('publish-registration-event', clubOwner, { eventId: event.eventId, action: 'publish_changes', notify: { send: false } })

  const staged = await withLimit(2)
  let refused = staged
  if (staged.status === 200) refused = await publish()
  assert.equal(refused.status, 409, JSON.stringify(refused.body))
  assert.equal(refused.body.code, 'capacity_below_taken', JSON.stringify(refused.body))
  assert.equal(refused.body.categoryId, cat)
  assert.match(refused.body.error, /\(2\)/)
  assert.match(refused.body.error, /\(1\)/)
  assert.match(refused.body.error, /niewykorzystanych voucherów prezentowych/)
  assert.equal((await competitionOf(cat)).capacity, 10)

  assert.equal((await withLimit(3)).status, 200)
  const ok = await publish()
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.equal((await competitionOf(cat)).capacity, 3)
})

test('GV-K4 registration_order_fits: false for a voucher order when the place went; true for a redemption order using its own hold', async () => {
  const fits = async (orderId) => {
    const r = await rpc('registration_order_fits', { p_order_id: orderId })
    assert.ifError(r.error)
    return r.data
  }
  const event = await giftEvent([run('Bieg 9 km', '10:00', 3), run('Bieg 5 km', '11:00', 2)], { 'Bieg 9 km': 6000, 'Bieg 5 km': 6000 })
  const [cat, small] = event.categoryIds

  await paidVoucher(event, { categoryId: cat })
  const pending = await buyVoucher(event, { categoryId: cat })
  assert.equal(await fits(pending.orderId), true)
  await paidOrderOk(event, { categoryId: cat })
  await paidOrderOk(event, { categoryId: cat })
  assert.deepEqual(await counts(cat), { taken: 2, held: 1 })
  assert.equal(await fits(pending.orderId), false)

  await paidOrderOk(event, { categoryId: small })
  // An ordinary order made while the place was still free (it claims nothing until paid).
  const plain = await createOrder(event, { categoryId: small })
  assert.ifError(plain.error)
  const { voucher } = await paidVoucher(event, { categoryId: small })
  assert.deepEqual(await counts(small), { taken: 1, held: 1 })
  const { variants } = await makeExtra(event, { price: 4500 })
  const redemption = await orderGroupOk(event, [
    { ...adult(small, 'self', runnerEmail('redeem'), { voucherCode: voucher.code }), extras: [{ variantId: variants.M.id, qty: 1 }] },
  ], { displayed: 4500 })
  assert.equal(redemption.status, 'pending')
  assert.equal(await fits(redemption.orderId), true)
  // An ordinary order for the same place does not fit, and a new one is refused (task 5:
  // create_order's full check counts held, less only the order's own gift holds).
  assert.equal(await fits(plain.data.orderId), false)
  assert.equal((await createOrder(event, { categoryId: small })).error?.message, 'full')
})

test('GV-K5 moving a gift-redeemed entry charges only the list-price difference, never refunds', async () => {
  const event = await giftEvent(
    [run('Bieg 10 km', '10:00', 50), run('Bieg 15 km', '10:10', 1), run('Bieg 8 km', '10:20', 50), run('Bieg 11 km', '10:30', 50)],
    { 'Bieg 10 km': 10000, 'Bieg 15 km': 15000, 'Bieg 8 km': 8000, 'Bieg 11 km': 10000 },
  )
  const [source, dearer, cheaper, same] = event.categoryIds
  const { voucher } = await paidVoucher(event, { categoryId: source })
  const entry = await redeemed(event, source, voucher.code)

  const preview = await changePreview(db(), entry.id)
  const target = (id) => preview.targets.find((t) => t.categoryId === id)
  assert.deepEqual([target(dearer).difference, target(dearer).kind, target(dearer).voucherLost], [5000, 'surcharge', false])
  assert.deepEqual([target(cheaper).difference, target(cheaper).kind], [0, 'same'])
  assert.deepEqual([target(same).difference, target(same).kind], [0, 'same'])

  // Dearer: a surcharge of the list prices' difference.
  assert.equal((await changeCompetition(entry.id, dearer, 15000)).error?.message, 'price_changed:5000')
  const sur = await changeOk(entry.id, dearer, 5000)
  assert.deepEqual([sur.outcome, sur.grosze], ['surcharge', 5000])
  const order = await orderOf(sur.orderId)
  assert.deepEqual([order.total, order.surcharge_list_price, order.surcharge_price], [5000, 15000, 5000])
  assert.ifError((await cancelSurcharge(sur.orderId)).error)

  // Equal and cheaper: moved, nothing given back, the entry still 0 zł.
  assert.equal((await changeOk(entry.id, same, 0)).outcome, 'moved')
  assert.equal((await changeOk(entry.id, cheaper, 0)).outcome, 'moved')
  const after = (await rows('registrations', { id: entry.id }))[0]
  assert.deepEqual([after.category_id, after.price, after.refunded, after.list_price], [cheaper, 0, 0, 8000])
  assert.equal((await rows('refunds', { order_id: entry.order_id })).length, 0)

  // The dearer target's one place is now held by another gift voucher: full, for the preview and the RPC.
  await paidVoucher(event, { categoryId: dearer })
  assert.deepEqual(await counts(dearer), { taken: 0, held: 1 })
  const full = (await changePreview(db(), entry.id)).targets.find((t) => t.categoryId === dearer)
  // The voucher covers its own competition (10 km, 100 zł), wherever the entry went since (sec L1).
  assert.deepEqual([full.difference, full.reason], [5000, 'full'])
  assert.equal((await changeCompetition(entry.id, dearer, 5000)).error?.message, 'full')
})

test('GV-K6 a gift-redeemed entry never pays the same move up twice: A → B paid, back to A, A → B again costs 0 (sec L1)', async () => {
  const event = await giftEvent(
    [run('Bieg 10 km', '10:00', 50), run('Bieg 15 km', '10:10', 50), run('Bieg 20 km', '10:20', 50)],
    { 'Bieg 10 km': 10000, 'Bieg 15 km': 15000, 'Bieg 20 km': 20000 },
  )
  const [a, b, c] = event.categoryIds
  const { voucher } = await paidVoucher(event, { categoryId: a })
  const entry = await redeemed(event, a, voucher.code)

  // A → B: 50 zł, paid.
  const sur = await changeOk(entry.id, b, 5000)
  assert.equal(sur.outcome, 'surcharge')
  const att = await attemptFor(sur.orderId, 5000)
  assert.equal((await confirmOk(sur.orderId, att.txn, 5000)).outcome, 'surcharge_moved')
  let row = (await rows('registrations', { id: entry.id }))[0]
  assert.deepEqual([row.category_id, row.price, row.refunded], [b, 5000, 0])

  // Back to A: nothing given back (owner ruling 2026-12-20).
  assert.equal((await changeOk(entry.id, a, 0)).outcome, 'moved')
  assert.equal((await rows('refunds', { order_id: sur.orderId })).length, 0)

  // A → B again: the 50 zł already paid covers it; the preview says the same.
  const preview = await changePreview(db(), entry.id)
  const target = (id) => preview.targets.find((t) => t.categoryId === id)
  assert.deepEqual([target(b).difference, target(b).kind], [0, 'same'])
  assert.deepEqual([target(c).difference, target(c).kind], [5000, 'surcharge'])
  assert.equal((await changeCompetition(entry.id, b, 5000)).error?.message, 'price_changed:0')
  assert.equal((await changeOk(entry.id, b, 0)).outcome, 'moved')
  row = (await rows('registrations', { id: entry.id }))[0]
  assert.deepEqual([row.category_id, row.price, row.refunded], [b, 5000, 0])

  // B → C (200 zł): only the part not paid yet, 50 zł.
  const up = await changeOk(entry.id, c, 5000)
  assert.deepEqual([up.outcome, up.grosze], ['surcharge', 5000])
  assert.ifError((await cancelSurcharge(up.orderId)).error)
})
