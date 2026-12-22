// Gift voucher, task 2: buying. create_voucher_order (GV-B1, GV-B2) and the create-voucher-order edge
// function (GV-B3…GV-B5). LOCAL stack plus the mocked dpay; every event and address is random.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EDGE_PROXY, localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { lastCodeFor, startCapture } from './helpers/emailCapture.js'
import { acceptAgreement, callFn, createPublishedFreeEvent, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { adult, orderGroupOk } from './helpers/groups.js'
import { makeExtra } from './helpers/cart.js'
import { dpayReset, startDpayMock } from './helpers/dpayControl.js'
import { DPAY_MOCK_PORT } from './helpers/dpayMock.js'
import { attemptFor, competitionOf, confirmOk, db, one, paidOrderOk, profileFor, rows, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'
import {
  GIFT_FROM_PAST, assertHeldInvariant, buyVoucher, createVoucherOrder, enableGiftVouchers, paidVoucher, setValidUntil,
} from './helpers/giftVouchers.js'
import {
  GIFT_FORFEIT_VERSION, SERVICE_REGULAMIN_VERSION, VOUCHER_ORDER_REFUSALS, giftValidUntil, giftValidUntilLabel,
} from '../../supabase/functions/_shared/registration/giftVouchers.js'
import { GIFT_FROM_TEST_HEADER } from '../../supabase/functions/_shared/registration/moneyLive.js'

let owner, stopCapture, stopMock
before(async () => {
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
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

const PRICE = 6000
async function giftEvent(opts = {}) {
  const event = await createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': PRICE }, ...opts })
  event.categoryIds.forEach((c) => touched.add(c))
  event.closesAt = (await one('registration_settings', { event_id: event.eventId })).closes_at
  return event
}

/** The date the page shows by the forfeit tick now (30 days, the default). */
const shownFor = (event, days = 30) => giftValidUntil({ paidAt: new Date(), days, closesAt: new Date(event.closesAt) }).toISOString()
const DAY = 86400_000

async function ordersOfEvent(eventId) {
  const { data, error } = await db().from('orders').select('id').eq('event_id', eventId)
  if (error) throw error
  return data.map((o) => o.id)
}
async function acceptancesOf(orderIds) {
  if (orderIds.length === 0) return []
  const { data, error } = await db().from('order_acceptances').select('*').in('order_id', orderIds)
  if (error) throw error
  return data
}
/** Rows of orders and order_acceptances of the event: a refusal writes neither. */
async function writes(eventId) {
  const orders = await ordersOfEvent(eventId)
  return { orders: orders.length, acceptances: (await acceptancesOf(orders)).length }
}

// ---------------------------------------------------------------- the RPC

test('GV-B1 a signed-in buyer gets a pending voucher order with one voucher line and two acceptances, no slot', async () => {
  const event = await giftEvent()
  await enableGiftVouchers(event.eventId)
  const [categoryId] = event.categoryIds
  const before = await competitionOf(categoryId)
  const rs = await one('registration_settings', { event_id: event.eventId })

  const email = runnerEmail('gift-b1')
  const buyer = await sessionFor(email)
  const out = await buyVoucher(event, {
    email, profileId: buyer.profileId,
    gift: { occasion: 'urodziny', dedication: '  Sto lat, Aniu!  ', from: 'Tata' },
    displayedTotal: PRICE,
  })
  assert.equal(out.total, PRICE)

  const order = await one('orders', { id: out.orderId })
  assert.equal(order.kind, 'voucher')
  assert.equal(order.status, 'pending')
  assert.equal(order.buyer_profile_id, buyer.profileId)
  assert.equal(order.buyer_email, email)
  assert.equal(order.buyer_name, 'Ola Leśna')
  assert.deepEqual([order.entry_total, order.extras_total, order.donation, order.total], [PRICE, 0, 0, PRICE])
  assert.equal(order.tier_id, event.tierId)
  assert.equal(order.gift_category_id, categoryId)
  assert.equal(order.gift_days, 30)
  assert.deepEqual([order.gift_occasion, order.gift_dedication, order.gift_from], ['urodziny', 'Sto lat, Aniu!', 'Tata'])
  const closesAt = new Date(rs.closes_at).getTime()
  const expires = new Date(order.expires_at).getTime()
  assert.ok(expires <= closesAt - 7 * 86400_000, 'expires at least a week before the close')
  assert.ok(expires <= Date.now() + 24 * 3600_000 + 5_000, 'expires within 24 h')
  assert.equal(new Date(out.expiresAt).getTime(), expires)
  assert.ok(new Date(out.validUntil).getTime() <= closesAt)

  const lines = await rows('order_lines', { order_id: out.orderId })
  assert.deepEqual(lines.map((l) => [l.kind, l.registration_id, l.qty, l.amount]), [['voucher', null, 1, PRICE]])

  const acceptances = (await acceptancesOf([out.orderId])).sort((a, b) => a.kind.localeCompare(b.kind))
  assert.deepEqual(acceptances.map((a) => [a.kind, a.text_version]),
    [['gift_voucher_forfeit', GIFT_FORFEIT_VERSION], ['service_regulamin', SERVICE_REGULAMIN_VERSION]])
  // The forfeit tick keeps the server's date, which is the day the buyer saw; the order fixes it.
  assert.equal(new Date(acceptances[0].detail.validUntil).toISOString(), new Date(out.validUntil).toISOString())
  assert.equal(new Date(order.gift_valid_until).toISOString(), new Date(out.validUntil).toISOString())
  for (const a of acceptances) assert.deepEqual([a.ip, a.user_agent], ['203.0.113.9', 'test'])

  const after_ = await competitionOf(categoryId)
  assert.deepEqual([after_.taken, after_.held], [before.taken, before.held], 'a pending voucher order holds no place')
})

test('GV-B2 refusals: off, team (a kids competition sells, GV-KID-B1), free event, 6 days 23 h before close, full (taken + held), stale price, third pending order, before the start date', async () => {
  const event = await giftEvent({
    competitions: [
      { name: 'Bieg 9 km', discipline: 'run', distanceLabel: '9 km', startTime: '10:00', capacity: 50 },
      { name: 'Bieg dzieci', discipline: 'run', distanceLabel: '1 km', startTime: '09:00', capacity: 50 },
      { name: 'Sztafeta', discipline: 'run', distanceLabel: '4 x 2 km', startTime: '11:00', capacity: 50 },
    ],
  })
  const [main, kids, team] = event.categoryIds
  const set = async (categoryId, values) => {
    const { error } = await db().from('competitions').update(values).eq('category_id', categoryId)
    if (error) throw error
  }
  await set(kids, { is_kids: true })
  await set(team, { kind: 'team', team_min: 2, team_max: 4 })

  const refused = async (want, opts, ev = event) => {
    const before = await writes(ev.eventId)
    const r = await createVoucherOrder(ev, opts)
    assert.equal(r.error?.message, want, `${want}: ${JSON.stringify(r.error ?? r.data)}`)
    assert.deepEqual(await writes(ev.eventId), before, `${want} wrote nothing`)
  }

  await refused('gift_vouchers_off', {})
  await enableGiftVouchers(event.eventId)
  // A kids competition sells one since 2026-12-21 (GV-KID-B1); a team competition never.
  const kidsOrder = await createVoucherOrder(event, { categoryId: kids })
  assert.ifError(kidsOrder.error)
  await refused('not_eligible', { categoryId: team })
  const free = await createPublishedFreeEvent(owner)
  free.categoryIds.forEach((c) => touched.add(c))
  await enableGiftVouchers(free.eventId)
  await refused('not_eligible', { displayedTotal: 0 }, free)

  const rs = await one('registration_settings', { event_id: event.eventId })
  await setSettings(event.eventId, { closes_at: new Date(Date.now() + (7 * 24 - 1) * 3600_000).toISOString() })
  await refused('closed', {})
  await setSettings(event.eventId, { closes_at: rs.closes_at })

  // capacity 3: two paid entries and one place held by a gift voucher.
  await paidVoucher(event, { categoryId: main })
  await paidOrderOk(event, { categoryId: main })
  await paidOrderOk(event, { categoryId: main })
  await set(main, { capacity: 3 })
  const full = await competitionOf(main)
  assert.deepEqual([full.capacity, full.taken, full.held], [3, 2, 1])
  await refused('full', {})
  await set(main, { capacity: 50 })

  await refused(`price_changed:${PRICE}`, { displayedTotal: PRICE - 100 })

  const email = runnerEmail('gift-pending')
  await buyVoucher(event, { email })
  await buyVoucher(event, { email })
  await refused('too_many_pending', { email })

  await refused('not_yet', { meta: { giftFrom: new Date(Date.now() + 86400_000).toISOString() } })
})

test('GV-B9 the ticked date must be the server\'s: another Warsaw day (later, earlier, missing) → valid_until_changed, nothing written', async () => {
  const event = await giftEvent()
  await enableGiftVouchers(event.eventId)
  const server = shownFor(event)
  for (const shown of [new Date(Date.parse(server) + DAY).toISOString(), new Date(Date.parse(server) - DAY).toISOString(), '', 'nonsense']) {
    const before = await writes(event.eventId)
    const r = await createVoucherOrder(event, { meta: { shownValidUntil: shown } })
    assert.match(r.error?.message ?? '', /^valid_until_changed:/, shown)
    assert.equal(new Date(r.error.message.slice('valid_until_changed:'.length)).toISOString(), server, shown)
    assert.deepEqual(await writes(event.eventId), before, `${shown} wrote nothing`)
  }
  // Another instant of the same Warsaw day is the same date.
  const sameDay = new Date(Date.parse(server) - 3600_000).toISOString()
  const ok = await createVoucherOrder(event, { meta: { shownValidUntil: sameDay } })
  assert.equal(ok.error, null)
  const [acc] = (await acceptancesOf([ok.data.orderId])).filter((a) => a.kind === 'gift_voucher_forfeit')
  assert.equal(new Date(acc.detail.validUntil).toISOString(), server, 'the server\'s date is stored, never the client\'s')
})

test('GV-B10 the voucher gets the order\'s date: confirm copies gift_valid_until, and a payment a day later keeps the ticked date', async () => {
  const event = await giftEvent()
  await enableGiftVouchers(event.eventId)
  const { orderId, voucher } = await paidVoucher(event)
  const order = await one('orders', { id: orderId })
  assert.equal(new Date(voucher.valid_until).toISOString(), new Date(order.gift_valid_until).toISOString())

  // An order made „yesterday” (its fixed date a day earlier) and paid now: the voucher keeps that date.
  const later = await buyVoucher(event)
  const ticked = new Date(Date.parse(later.validUntil) - DAY).toISOString()
  const { error } = await db().from('orders').update({ gift_valid_until: ticked }).eq('id', later.orderId)
  if (error) throw error
  const att = await attemptFor(later.orderId, later.total)
  assert.equal((await confirmOk(later.orderId, att.txn, later.total)).outcome, 'voucher_issued')
  const v = await one('vouchers', { gift_order_id: later.orderId })
  assert.equal(new Date(v.valid_until).toISOString(), ticked)
})

// ---------------------------------------------------------------- create-voucher-order

const randomIp = () => `198.51.100.${crypto.randomInt(1, 255)}`
async function call(body, { session = null, ip = randomIp(), headers = {} } = {}) {
  const res = await fetch(`${localEnv().functionsUrl}/create-voucher-order`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', ...EDGE_PROXY, 'x-forwarded-for': ip,
      ...(session ? { cookie: session.cookie } : {}), ...headers,
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, text, setCookie: res.headers.get('set-cookie') }
}

const voucherBody = (event, email, over = {}) => ({
  slug: event.slug, categoryId: event.categoryIds[0], occasion: 'prezent',
  buyer: { firstName: 'Ola', lastName: 'Leśna', email },
  serviceRegulamin: true, forfeit: true, displayedTotal: PRICE, shownValidUntil: shownFor(event), ...over,
})

test('GV-B3 create-voucher-order: kill switch off → 409 payments; before GIFT_VOUCHERS_FROM → 409 not_yet', async () => {
  const event = await giftEvent()
  await enableGiftVouchers(event.eventId)
  const email = runnerEmail('gift-b3')
  const session = await sessionFor(email)

  // With PAID_REGISTRATION_ENABLED true the x-registration-money header is ignored (money-live.test.js,
  // V-90): the kill switch itself is covered by voucherSaleGate in unit/giftVouchers.test.js. Here the
  // header changes nothing, and the start date still refuses.
  const tomorrow = new Date(Date.now() + 86400_000).toISOString()
  const r = await call(voucherBody(event, email), {
    session, headers: { 'x-registration-money': 'off', [GIFT_FROM_TEST_HEADER]: tomorrow },
  })
  assert.equal(r.status, 409, r.text)
  assert.equal(r.body.code, 'not_yet')
  assert.equal(r.body.error, VOUCHER_ORDER_REFUSALS.not_yet[1])
  assert.equal((await ordersOfEvent(event.eventId)).length, 0)

  // The same request after the start date passes the gate (and buys).
  const ok = await call(voucherBody(event, email), { session, headers: { [GIFT_FROM_TEST_HEADER]: GIFT_FROM_PAST } })
  assert.equal(ok.status, 201, ok.text)
  assert.equal((await ordersOfEvent(event.eventId)).length, 1)
})

test('GV-B4 create-voucher-order: missing forfeit tick → 422 acceptances; dedication of 121 chars → 422 fields.dedication', async () => {
  const event = await giftEvent()
  await enableGiftVouchers(event.eventId)
  const email = runnerEmail('gift-b4')
  const session = await sessionFor(email)

  const noTick = await call(voucherBody(event, email, { forfeit: false }), { session })
  assert.equal(noTick.status, 422, noTick.text)
  assert.equal(noTick.body.code, 'acceptances')

  const long = await call(voucherBody(event, email, { dedication: 'ż'.repeat(121) }), { session })
  assert.equal(long.status, 422, long.text)
  assert.equal(long.body.code, 'fields')
  assert.ok(long.body.fields?.dedication, long.text)

  const badBuyer = await call(voucherBody(event, email, { buyer: { firstName: '', lastName: 'x'.repeat(81), email: 'x@gmail..com' } }), { session })
  assert.equal(badBuyer.status, 422, badBuyer.text)
  assert.deepEqual(Object.keys(badBuyer.body.fields).sort(), ['email', 'firstName', 'lastName'])

  assert.equal((await ordersOfEvent(event.eventId)).length, 0)
})

async function requestCode(email) {
  const res = await fetch(`${localEnv().functionsUrl}/auth-request-code`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }),
  })
  assert.equal(res.status, 200, await res.text())
  let found = null
  for (let i = 0; i < 20 && !found; i++) {
    found = await lastCodeFor(email)
    if (!found) await new Promise((r) => setTimeout(r, 250))
  }
  assert.ok(found, 'login email captured')
  return found
}

test('GV-B5 create-voucher-order: e-mail code flow opens a session and returns a dpay redirect; throttles order:<email> and order-ip:<ip>', async () => {
  await dpayReset()
  const event = await giftEvent()
  await enableGiftVouchers(event.eventId)
  const email = runnerEmail('gift-b5')
  const ip = randomIp()

  const anonymous = await call(voucherBody(event, email), { ip })
  assert.equal(anonymous.status, 401, anonymous.text)
  assert.equal(anonymous.body.code, 'code_required')
  assert.equal((await ordersOfEvent(event.eventId)).length, 0)

  const loginCode = await requestCode(email)
  const r = await call(voucherBody(event, email, { code: loginCode, dedication: 'Na start!', from: 'Ania' }), { ip })
  assert.equal(r.status, 201, r.text)
  assert.ok(r.body.data.redirectUrl.startsWith(`http://localhost:${DPAY_MOCK_PORT}/pay/`), r.text)
  assert.match(r.setCookie ?? '', /leszy_session=/)

  const order = await one('orders', { id: r.body.data.orderId })
  assert.deepEqual([order.kind, order.status, order.buyer_email, order.buyer_name, order.total],
    ['voucher', 'pending', email, 'Ola Leśna', PRICE])
  assert.deepEqual([order.gift_dedication, order.gift_from], ['Na start!', 'Ania'])
  const attempts = await rows('payment_attempts', { order_id: order.id })
  assert.deepEqual(attempts.map((a) => [a.grosze, a.status]), [[PRICE, 'created']])
  assert.equal((await acceptancesOf([order.id])).length, 2)

  const { data: keys, error } = await db().from('otp_throttle').select('key').in('key', [`order:${email}`, `order-ip:${ip}`])
  if (error) throw error
  assert.deepEqual(keys.map((k) => k.key).sort(), [`order-ip:${ip}`, `order:${email}`])
})

test('GV-B11 create-voucher-order: a tampered later date → 409 valid_until_changed with the server\'s date, no order', async () => {
  const event = await giftEvent()
  await enableGiftVouchers(event.eventId)
  const email = runnerEmail('gift-b11')
  const session = await sessionFor(email)
  const server = shownFor(event)
  const before = await writes(event.eventId)
  const r = await call(voucherBody(event, email, { shownValidUntil: new Date(Date.parse(server) + DAY).toISOString() }), { session })
  assert.equal(r.status, 409)
  assert.equal(r.body.code, 'valid_until_changed')
  assert.equal(r.body.validUntil, server)
  assert.equal(r.body.error, `Data ważności vouchera zmieniła się na ${giftValidUntilLabel(server)}. Zaznacz ją ponownie.`)
  assert.deepEqual(await writes(event.eventId), before)
})

// ---------------------------------------------------------------- the order page (task 12)

/** A paid gift voucher bought by a fresh account → { event, orderId, voucher, buyer (session), email }. */
async function boughtGift(label, gift = { occasion: 'prezent' }) {
  const event = await giftEvent()
  await enableGiftVouchers(event.eventId)
  const email = runnerEmail(label)
  const buyer = await sessionFor(email)
  const { orderId, voucher } = await paidVoucher(event, { email, profileId: buyer.profileId, gift })
  return { event, orderId, voucher, buyer, email }
}
const giftOf = async (orderId) => {
  const o = await one('orders', { id: orderId })
  return { occasion: o.gift_occasion, dedication: o.gift_dedication, from: o.gift_from }
}

test('GV-B6 order-status for a voucher order: the buyer sees the code and status; anybody else 404 with no voucher', async () => {
  const { event, orderId, voucher, buyer } = await boughtGift('gift-b6', { occasion: 'urodziny', dedication: 'Sto lat', from: 'Tata' })
  const rs = await one('registration_settings', { event_id: event.eventId })

  const r = await callFn('order-status', buyer, { orderId })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const d = r.body.data
  assert.equal(d.kind, 'voucher')
  assert.equal(d.status, 'paid')
  assert.equal(d.total, PRICE)
  assert.equal(d.lateRefund, false)
  assert.equal(d.voucher.code, voucher.code)
  assert.equal(d.voucher.status, 'aktywny')
  assert.equal(new Date(d.voucher.validUntil).toISOString(), new Date(voucher.valid_until).toISOString())
  assert.equal(d.voucher.competition, 'Bieg 9 km')
  // The PDF's QR and the order page's link carry it (giftVoucherLink's `k`).
  assert.equal(d.voucher.categoryId, event.categoryIds[0])
  assert.deepEqual([d.voucher.occasion, d.voucher.dedication, d.voucher.from], ['urodziny', 'Sto lat', 'Tata'])
  // The organizer printed on the voucher: the club's public name, logo and website (else the event's
  // own page), and nothing else of the club.
  const club = await one('clubs', { id: rs.club_id })
  assert.deepEqual(d.voucher.event, {
    name: rs.name, slug: rs.slug, eventDate: rs.event_date, place: rs.town_label ?? null,
    organizer: { name: club.name, logoUrl: club.logo_url ?? null, websiteUrl: club.website_url ?? rs.website_url ?? null },
  })

  const other = await sessionFor(runnerEmail('gift-b6-other'))
  const o = await callFn('order-status', other, { orderId })
  assert.equal(o.status, 404)
  assert.equal(o.body.data, undefined)
  assert.ok(!JSON.stringify(o.body).includes(voucher.code), 'the code is in no other answer')

  // A pending voucher order has no voucher yet.
  const email = runnerEmail('gift-b6-pending')
  const pendingBuyer = await sessionFor(email)
  const pending = await buyVoucher(event, { email, profileId: pendingBuyer.profileId })
  const p = await callFn('order-status', pendingBuyer, { orderId: pending.orderId })
  assert.equal(p.status, 200, JSON.stringify(p.body))
  assert.deepEqual([p.body.data.kind, p.body.data.status, p.body.data.voucher], ['voucher', 'pending', null])
})

test('GV-B7 update-voucher-gift: the buyer changes the texts of an unused voucher; used, expired or refunded → 409 voucher_used', async () => {
  const { orderId, buyer } = await boughtGift('gift-b7')
  const ok = await callFn('update-voucher-gift', buyer, { orderId, occasion: 'urodziny', dedication: 'Sto lat' })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.deepEqual(ok.body.data, { occasion: 'urodziny', dedication: 'Sto lat', from: null })
  assert.deepEqual(await giftOf(orderId), { occasion: 'urodziny', dedication: 'Sto lat', from: null })

  // Nobody but the buyer, and no session at all.
  const other = await sessionFor(runnerEmail('gift-b7-other'))
  assert.equal((await callFn('update-voucher-gift', other, { orderId, occasion: 'swieta' })).status, 404)
  assert.equal((await callFn('update-voucher-gift', null, { orderId, occasion: 'swieta' })).status, 401)
  assert.deepEqual(await giftOf(orderId), { occasion: 'urodziny', dedication: 'Sto lat', from: null })

  const refused = async (id, session) => {
    const before = await giftOf(id)
    const r = await callFn('update-voucher-gift', session, { orderId: id, occasion: 'walentynki', dedication: 'Zmiana', from: 'Ktoś' })
    assert.equal(r.status, 409, JSON.stringify(r.body))
    assert.deepEqual([r.body.code, r.body.error], ['voucher_used', 'Voucher został już wykorzystany.'])
    assert.deepEqual(await giftOf(id), before, 'row unchanged')
  }

  // Redeemed: a confirmed 0 zł entry with the code.
  const used = await boughtGift('gift-b7-used')
  const out = await orderGroupOk(used.event, [adult(used.event.categoryIds[0], 'self', runnerEmail('gift-b7-runner'), { voucherCode: used.voucher.code })], { displayed: 0 })
  assert.equal(out.status, 'paid')
  await refused(used.orderId, used.buyer)

  // Expired by the job.
  const expired = await boughtGift('gift-b7-expired')
  await setValidUntil(expired.voucher.id, Date.now() - 1_000)
  assert.ifError((await rpc('expire_gift_vouchers', {})).error)
  assert.ok((await one('vouchers', { id: expired.voucher.id })).expired_at)
  await refused(expired.orderId, expired.buyer)

  // Past its valid_until while the expiry job has not run yet (final review Minor 5): refused as well.
  const lapsed = await boughtGift('gift-b7-lapsed')
  await setValidUntil(lapsed.voucher.id, Date.now() - 1_000)
  assert.equal((await one('vouchers', { id: lapsed.voucher.id })).expired_at, null, 'the job has not run')
  await refused(lapsed.orderId, lapsed.buyer)

  // Refunded in full (the organizer's reserve and dpay's acceptance).
  const refunded = await boughtGift('gift-b7-refunded')
  const [line] = await rows('order_lines', { order_id: refunded.orderId })
  const reserved = await rpc('reserve_organizer_refund', {
    p_line_id: line.id, p_grosze: PRICE, p_actor: await profileFor('owner@zatyrani-test.local'),
    p_request_key: crypto.randomUUID(), p_registration_id: null,
  })
  assert.ifError(reserved.error)
  assert.ifError((await rpc('finish_organizer_refund', { p_refund_id: reserved.data.refundId, p_outcome: 'accepted' })).error)
  await refused(refunded.orderId, refunded.buyer)
  assert.equal((await callFn('order-status', refunded.buyer, { orderId: refunded.orderId })).body.data.voucher.status, 'zwrócony')
})

test('GV-B8 update-voucher-gift: a 121-character dedication → 422 fields.dedication, row unchanged; the RPC refuses it too', async () => {
  const { orderId, buyer } = await boughtGift('gift-b8', { occasion: 'prezent', dedication: 'Pierwsza', from: 'Ania' })
  const r = await callFn('update-voucher-gift', buyer, { orderId, occasion: 'prezent', dedication: 'ż'.repeat(121) })
  assert.equal(r.status, 422, JSON.stringify(r.body))
  assert.equal(r.body.code, 'fields')
  assert.ok(r.body.fields?.dedication, JSON.stringify(r.body))
  assert.deepEqual(await giftOf(orderId), { occasion: 'prezent', dedication: 'Pierwsza', from: 'Ania' })

  const rpcRefused = await rpc('update_voucher_gift', {
    p_order_id: orderId, p_profile_id: buyer.profileId, p_gift: { occasion: 'prezent', dedication: 'ż'.repeat(121) },
  })
  assert.equal(rpcRefused.error?.message, 'invalid_gift')
  const notBuyer = await rpc('update_voucher_gift', {
    p_order_id: orderId, p_profile_id: await profileFor(runnerEmail('gift-b8-other')), p_gift: { occasion: 'prezent' },
  })
  assert.equal(notBuyer.error?.message, 'not_found')
  // 120 characters is fine.
  const ok = await callFn('update-voucher-gift', buyer, { orderId, occasion: 'swieta', dedication: 'ż'.repeat(120), from: '' })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.deepEqual(await giftOf(orderId), { occasion: 'swieta', dedication: 'ż'.repeat(120), from: null })
})

test('GV-B12 a redemption awaiting payment: order-status keeps „aktywny” with inUse true, and the edit is refused (409 voucher_used)', async () => {
  const { event, orderId, voucher, buyer } = await boughtGift('gift-b12', { occasion: 'prezent', dedication: 'Pierwsza' })
  const before = await callFn('order-status', buyer, { orderId })
  assert.deepEqual([before.body.data.voucher.status, before.body.data.voucher.inUse], ['aktywny', false])

  const { variants } = await makeExtra(event)
  const pending = await orderGroupOk(event, [
    { ...adult(event.categoryIds[0], 'self', runnerEmail('gift-b12-runner'), { voucherCode: voucher.code }), extras: [{ variantId: variants.M.id, qty: 1 }] },
  ], { displayed: 4500 })
  assert.equal(pending.status, 'pending')

  const r = await callFn('order-status', buyer, { orderId })
  assert.deepEqual([r.body.data.voucher.status, r.body.data.voucher.inUse], ['aktywny', true])
  const edit = await callFn('update-voucher-gift', buyer, { orderId, occasion: 'swieta' })
  assert.deepEqual([edit.status, edit.body.code], [409, 'voucher_used'])
  assert.deepEqual(await giftOf(orderId), { occasion: 'prezent', dedication: 'Pierwsza', from: null })
})

test('GV-B12b a reserved refund of the voucher: order-status says refundPending (no edit offered), and the edit is refused', async () => {
  const { orderId, buyer } = await boughtGift('gift-b12b', { occasion: 'prezent', dedication: 'Pierwsza' })
  const before = await callFn('order-status', buyer, { orderId })
  assert.equal(before.body.data.voucher.refundPending, false)
  const [line] = await rows('order_lines', { order_id: orderId })
  const reserved = await rpc('reserve_organizer_refund', {
    p_line_id: line.id, p_grosze: line.amount, p_actor: buyer.profileId, p_request_key: crypto.randomUUID(), p_registration_id: null,
  })
  assert.ifError(reserved.error)

  const r = await callFn('order-status', buyer, { orderId })
  assert.deepEqual([r.body.data.voucher.status, r.body.data.voucher.inUse, r.body.data.voucher.refundPending], ['aktywny', false, true])
  const edit = await callFn('update-voucher-gift', buyer, { orderId, occasion: 'swieta' })
  assert.deepEqual([edit.status, edit.body.code], [409, 'voucher_used'])
  // dpay refuses: the voucher is in use again and editable.
  assert.ifError((await rpc('finish_organizer_refund', { p_refund_id: reserved.data.refundId, p_outcome: 'rejected' })).error)
  const after = await callFn('order-status', buyer, { orderId })
  assert.equal(after.body.data.voucher.refundPending, false)
})
