// Gift voucher, task 9: the buyer's data under export-my-data, delete-my-account and the 30-day
// contact purge, and „Moje zapisy”. The voucher order is the buyer's: export carries it with its
// code, occasion, dedication, „Od kogo” and both order acceptances. Erasure takes the buyer's name,
// address, dedication, „Od kogo” and the acceptances' ip/ua, and keeps the voucher, its code and the
// held place (the code is the bearer right): it still redeems, and no mail goes to the erased buyer.
// The contact purge nulls the dedication and „Od kogo” 30 days after the race. A voucher order is no
// entry: my-registrations never lists its event, only the paid voucher under `vouchers`.
// LOCAL stack + mock dpay + the e-mail capture server.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { messagesTo, startCapture } from './helpers/emailCapture.js'
import { acceptAgreement, callFn, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { startDpayMock } from './helpers/dpayControl.js'
import { db, expireNow, one, orderOf, rows, rpc, runnerEmail } from './helpers/orders.js'
import { adult, orderGroupOk } from './helpers/groups.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'
import { assertVoucherInvariant } from './helpers/voucherInvariant.js'
import { assertHeldInvariant, buyVoucher, enableGiftVouchers, paidVoucher, setValidUntil } from './helpers/giftVouchers.js'
import { GIFT_FORFEIT_VERSION, SERVICE_REGULAMIN_VERSION } from '../../supabase/functions/_shared/registration/giftVouchers.js'

const OWNER = 'owner@zatyrani-test.local'
const DAY = 86_400_000
const JOBS_SECRET = readFileSync(new URL('./functions.env', import.meta.url), 'utf8')
  .match(/^REGISTRATION_JOBS_SECRET=(.*)$/m)?.[1]?.trim()
const GIFT = { occasion: 'urodziny', dedication: 'Wszystkiego najlepszego, Ola!', from: 'Ciocia Basia' }

let owner, stopCapture, stopMock
before(async () => {
  localEnv()
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor(OWNER)
  // Earlier data on the stack: every reminder due is claimed now, so the counts below are this file's.
  for (let i = 0; i < 20; i++) if (!(await jobs()).giftVoucherReminders) break
})
after(async () => {
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})

const touched = new Set()
const gifts = new Set()
afterEach(async () => {
  for (const categoryId of touched) {
    await assertSlotInvariant(categoryId)
    await assertHeldInvariant(categoryId)
  }
  for (const id of gifts) await assertVoucherInvariant(id)
  touched.clear()
  gifts.clear()
})

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex')
const isoDay = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10)

async function jobs() {
  const res = await fetch(`${localEnv().functionsUrl}/registration-jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-jobs-secret': JOBS_SECRET }, body: '{}',
  })
  const body = await res.json()
  assert.equal(res.status, 200, JSON.stringify(body))
  return body.data
}

async function giftEvent() {
  const event = await createPublishedPaidEvent(owner, {
    competitions: [{ name: 'Bieg 9 km', discipline: 'run', distanceLabel: '9 km', startTime: '10:00', capacity: 10 }],
    prices: { 'Bieg 9 km': 6000 },
  })
  event.categoryIds.forEach((c) => touched.add(c))
  await enableGiftVouchers(event.eventId)
  return event
}

/** A paid gift voucher bought by a fresh account → { event, email, session, orderId, voucher }. */
async function boughtGift(event) {
  const email = runnerEmail('gift-buyer')
  const { orderId, voucher } = await paidVoucher(event, { email, gift: GIFT })
  gifts.add(voucher.id)
  return { email, session: await sessionFor(email), orderId, voucher }
}

async function deleteAccount(email, session) {
  const { error } = await db().from('auth_codes').insert({
    email, code_hash: sha256('123456'), purpose: 'delete_account', expires_at: new Date(Date.now() + 600000).toISOString(),
  })
  assert.ifError(error)
  const r = await callFn('delete-my-account', session, { action: 'confirm', code: '123456' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
}

test('GV-G1 export-my-data of the buyer carries the voucher order, its code, occasion, dedication, from and the two acceptances', async () => {
  const event = await giftEvent()
  const g = await boughtGift(event)

  const r = await callFn('export-my-data', g.session, {})
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const order = r.body.orders.find((o) => o.id === g.orderId)
  assert.ok(order, 'the voucher order is exported')
  assert.equal(order.kind, 'voucher')
  assert.equal(order.buyer_email, g.email)
  assert.deepEqual(order.voucher, {
    competition: 'Bieg 9 km',
    code: g.voucher.code,
    valid_until: g.voucher.valid_until,
    status: 'aktywny',
    occasion: 'urodziny',
    dedication: GIFT.dedication,
    from: GIFT.from,
  })
  const acc = [...order.acceptances].sort((a, b) => a.kind.localeCompare(b.kind))
  assert.deepEqual(acc.map((a) => [a.kind, a.text_version]), [
    ['gift_voucher_forfeit', GIFT_FORFEIT_VERSION],
    ['service_regulamin', SERVICE_REGULAMIN_VERSION],
  ])
  for (const a of acc) {
    assert.ok(a.accepted_at, 'accepted_at is exported')
    // The buyer's own ip and user agent are theirs.
    assert.equal(a.ip, '203.0.113.9')
    assert.equal(a.user_agent, 'test')
  }
  assert.ok(acc[0].detail?.validUntil, 'the forfeit tick keeps the date the buyer saw')
  assert.equal(acc[1].detail, null)
})

test('GV-G2 delete-my-account nulls dedication, from, buyer name and address and the acceptances ip/ua; the code still redeems; no mail to the erased buyer', async () => {
  const event = await giftEvent()
  const g = await boughtGift(event)
  const before = await one('vouchers', { id: g.voucher.id })

  await deleteAccount(g.email, g.session)

  const o = await orderOf(g.orderId)
  assert.deepEqual([o.buyer_email, o.buyer_name, o.gift_dedication, o.gift_from], [null, null, null, null])
  assert.equal(o.status, 'paid')
  assert.equal(o.gift_occasion, 'urodziny', 'the occasion names nobody and stays')
  const acc = await rows('order_acceptances', { order_id: g.orderId })
  assert.equal(acc.length, 2, 'the acceptances stay as evidence of the no-refund term')
  for (const a of acc) assert.deepEqual([a.ip, a.user_agent], [null, null])
  const after = await one('vouchers', { id: g.voucher.id })
  assert.deepEqual(after, before, 'the voucher row, its code and the hold are untouched')
  assert.equal(after.holds_slot, true)

  // Before redemption: neither the 7-day reminder (due: paid 20 days ago, valid 6 more days) nor a
  // lost confirmation (paid 11 minutes ago, never sent) reaches the erased buyer.
  await setValidUntil(g.voucher.id, Date.now() + 6 * DAY)
  const longAgo = new Date(Date.now() - 20 * DAY).toISOString()
  const sent = await db().from('orders').update({ paid_at: longAgo, confirmation_sent_at: longAgo }).eq('id', g.orderId)
  assert.ifError(sent.error)
  const run = await jobs()
  assert.equal(run.giftVoucherReminders, 0, JSON.stringify(run))
  const v = await one('vouchers', { id: g.voucher.id })
  assert.deepEqual([v.reminder_7_sent_at, v.reminder_2_sent_at], [null, null])
  const lately = new Date(Date.now() - 11 * 60_000).toISOString()
  const lost = await db().from('orders').update({ paid_at: lately, confirmation_sent_at: null }).eq('id', g.orderId)
  assert.ifError(lost.error)
  const claimed = await rpc('claim_voucher_confirmations', { p_limit: 500 })
  assert.ifError(claimed.error)
  assert.equal((claimed.data ?? []).includes(g.orderId), false, 'the erased buyer\'s order is never claimed')
  assert.equal((await orderOf(g.orderId)).confirmation_sent_at, null)
  assert.equal((await messagesTo(g.email)).length, 0)
  const { data: alerts, error: alErr } = await db().from('operator_alerts').select('kind').eq('order_id', g.orderId)
  assert.ifError(alErr)
  assert.deepEqual(alerts, [])

  // The code is the bearer right: the recipient still redeems it.
  const out = await orderGroupOk(event, [adult(event.categoryIds[0], 'self', runnerEmail('gift-recipient'), { voucherCode: g.voucher.code })], { displayed: 0 })
  assert.equal(out.status, 'paid')
  const [reg] = await rows('registrations', { order_id: out.orderId })
  assert.equal(reg.status, 'confirmed')
})

test('GV-G3 the contact purge 30 days after the race nulls dedication and from', async () => {
  const event = await giftEvent()
  const g = await boughtGift(event)
  const recent = await giftEvent()
  const r = await boughtGift(recent)
  for (const [e, days] of [[event, -31], [recent, -29]]) {
    const moved = await db().from('registration_settings').update({ event_date: isoDay(days) }).eq('event_id', e.eventId)
    assert.ifError(moved.error)
  }

  const purged = await db().rpc('purge_registration_contact_data')
  assert.ifError(purged.error)

  const o = await orderOf(g.orderId)
  assert.deepEqual([o.gift_dedication, o.gift_from], [null, null])
  assert.equal(o.gift_occasion, 'urodziny')
  assert.equal(o.buyer_email, g.email, 'the buyer address is the accounting record, not contact data')
  const kept = await orderOf(r.orderId)
  assert.deepEqual([kept.gift_dedication, kept.gift_from], [GIFT.dedication, GIFT.from])
})

test('GV-G4 my-registrations of a buyer with only a voucher order lists no event; the paid voucher is under `vouchers`, without the gift texts', async () => {
  const event = await giftEvent()
  const g = await boughtGift(event)
  const res = await callFn('my-registrations', g.session, {})
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.deepEqual(res.body.data, [])
  const rs = await one('registration_settings', { event_id: event.eventId })
  const [v] = res.body.vouchers
  assert.equal(res.body.vouchers.length, 1)
  assert.equal(Date.parse(v.validUntil), Date.parse(g.voucher.valid_until))
  assert.deepEqual({ ...v, validUntil: null }, {
    orderId: g.orderId, eventId: event.eventId, slug: rs.slug, eventName: rs.name, eventDate: rs.event_date,
    competition: 'Bieg 9 km', code: g.voucher.code, status: 'aktywny', validUntil: null,
  })
  assert.doesNotMatch(JSON.stringify(res.body), /Wszystkiego najlepszego|Ciocia Basia/)
})

test('GV-G4b my-registrations: another account sees nobody\'s voucher; an unpaid voucher order is not listed; an expired voucher stays listed as wygasły', async () => {
  const event = await giftEvent()
  const g = await boughtGift(event)
  const stranger = await sessionFor(runnerEmail('gift-stranger'))
  const other = await callFn('my-registrations', stranger, {})
  assert.equal(other.status, 200, JSON.stringify(other.body))
  assert.deepEqual(other.body.vouchers, [])

  // The same buyer starts a second voucher order and does not pay it.
  const unpaid = await buyVoucher(event, { email: g.email, gift: GIFT })
  await setValidUntil(g.voucher.id, new Date(Date.now() - DAY).toISOString())
  const res = await callFn('my-registrations', g.session, {})
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.deepEqual(res.body.vouchers.map((v) => [v.orderId, v.status]), [[g.orderId, 'wygasły']])
  assert.ok(!res.body.vouchers.some((v) => v.orderId === unpaid.orderId))
  await expireNow(unpaid.orderId)
})

test('GV-G5 the expired-order purge takes ip and user agent off the acceptances of a voucher order that expired unpaid 30+ days ago; a recent one and a paid one keep them', async () => {
  const event = await giftEvent()
  const old = await buyVoucher(event, { email: runnerEmail('gift-lapsed'), gift: GIFT })
  const recent = await buyVoucher(event, { email: runnerEmail('gift-lapsed'), gift: GIFT })
  const paid = await boughtGift(event)
  await expireNow(old.orderId)
  await expireNow(recent.orderId)
  for (const [id, days] of [[old.orderId, 31], [recent.orderId, 29]]) {
    const { error } = await db().from('orders').update({ expires_at: new Date(Date.now() - days * DAY).toISOString() }).eq('id', id)
    assert.ifError(error)
  }
  assert.equal((await orderOf(old.orderId)).status, 'expired')

  const first = await db().rpc('purge_expired_registrations')
  assert.ifError(first.error)
  assert.ok(first.data >= 2, `the two acceptances are counted, got ${first.data}`)

  const lapsed = await rows('order_acceptances', { order_id: old.orderId })
  assert.equal(lapsed.length, 2, 'the rows stay')
  for (const a of lapsed) assert.deepEqual([a.ip, a.user_agent], [null, null])
  const o = await orderOf(old.orderId)
  assert.deepEqual([o.buyer_email, o.buyer_name], [null, null], 'no money moved: the buyer goes too')
  for (const id of [recent.orderId, paid.orderId]) {
    for (const a of await rows('order_acceptances', { order_id: id })) {
      assert.deepEqual([a.ip, a.user_agent], ['203.0.113.9', 'test'])
    }
  }
})

test('GV-G6 the expired-order purge also nulls the dedication and „Od kogo” of a voucher order that expired unpaid or was cancelled 30+ days ago; the occasion, a recent one and a paid one keep them (sec L3)', async () => {
  const event = await giftEvent()
  const lapsed = await buyVoucher(event, { email: runnerEmail('gift-lapsed'), gift: GIFT })
  const cancelled = await buyVoucher(event, { email: runnerEmail('gift-cancelled'), gift: GIFT })
  const recent = await buyVoucher(event, { email: runnerEmail('gift-recent'), gift: GIFT })
  const paid = await boughtGift(event)
  await expireNow(lapsed.orderId)
  await expireNow(recent.orderId)
  for (const [id, values] of [
    [lapsed.orderId, { expires_at: new Date(Date.now() - 31 * DAY).toISOString() }],
    [recent.orderId, { expires_at: new Date(Date.now() - 29 * DAY).toISOString() }],
    [cancelled.orderId, { status: 'cancelled', cancelled_at: new Date(Date.now() - 31 * DAY).toISOString() }],
  ]) {
    const { error } = await db().from('orders').update(values).eq('id', id)
    assert.ifError(error)
  }
  const texts = async (id) => {
    const o = await orderOf(id)
    return [o.gift_occasion, o.gift_dedication, o.gift_from]
  }
  assert.deepEqual(await texts(lapsed.orderId), [GIFT.occasion, GIFT.dedication, GIFT.from])

  const r = await db().rpc('purge_expired_registrations')
  assert.ifError(r.error)
  for (const id of [lapsed.orderId, cancelled.orderId]) {
    assert.deepEqual(await texts(id), [GIFT.occasion, null, null], 'the texts go, the occasion stays')
  }
  for (const id of [recent.orderId, paid.orderId]) {
    assert.deepEqual(await texts(id), [GIFT.occasion, GIFT.dedication, GIFT.from])
  }
  // A second run finds nothing more to null.
  const again = await db().rpc('purge_expired_registrations')
  assert.ifError(again.error)
  assert.deepEqual(await texts(lapsed.orderId), [GIFT.occasion, null, null])
})
