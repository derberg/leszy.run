// Gift voucher, task 6: the registration-jobs step `gift_vouchers`. An unused gift voucher past its
// valid_until expires (expire_gift_vouchers: the held place released, the code disabled, no refund),
// unless a redemption order awaiting payment holds its one use; its buyer is reminded 7 and 2 days
// before it expires (claim_gift_voucher_reminders), each reminder at most once.
// LOCAL stack + mock dpay + the e-mail capture server.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { EDGE_PROXY, localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { messagesTo, startCapture } from './helpers/emailCapture.js'
import { acceptAgreement, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { startDpayMock } from './helpers/dpayControl.js'
import { attemptFor, competitionOf, confirm, db, expireNow, one, orderOf, rows, rpc, runnerEmail } from './helpers/orders.js'
import { adult, orderGroupOk } from './helpers/groups.js'
import { makeExtra } from './helpers/cart.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'
import { assertVoucherInvariant } from './helpers/voucherInvariant.js'
import { assertHeldInvariant, enableGiftVouchers, lockProbe, paidVoucher, setValidUntil } from './helpers/giftVouchers.js'
import { giftValidUntilLabel } from '../../supabase/functions/_shared/registration/giftVouchers.js'

const OWNER = 'owner@zatyrani-test.local'
const DAY = 86_400_000
const JOBS_SECRET = readFileSync(new URL('./functions.env', import.meta.url), 'utf8')
  .match(/^REGISTRATION_JOBS_SECRET=(.*)$/m)?.[1]?.trim()
const run = (name, capacity) => ({ name, discipline: 'run', distanceLabel: name.slice(5), startTime: '10:00', capacity })

let owner, stopCapture, stopMock
before(async () => {
  localEnv()
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor(OWNER)
  // Earlier data on the stack: everything due is claimed now, so the counts below are this file's.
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function jobs() {
  const res = await fetch(`${localEnv().functionsUrl}/registration-jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-jobs-secret': JOBS_SECRET }, body: '{}',
  })
  const body = await res.json()
  assert.equal(res.status, 200, JSON.stringify(body))
  return body.data
}

async function giftEvent(capacity = 10) {
  const event = await createPublishedPaidEvent(owner, { competitions: [run('Bieg 9 km', capacity)], prices: { 'Bieg 9 km': 6000 } })
  event.categoryIds.forEach((c) => touched.add(c))
  await enableGiftVouchers(event.eventId)
  return event
}

/**
 * A paid gift voucher whose order was paid `paidDaysAgo` days ago and whose „Twój voucher” went out
 * (so the confirmations step leaves it alone), valid until `validInMs` from now → { voucher, order, email }.
 */
async function gift(event, { paidDaysAgo = 20, validInMs, email = runnerEmail('gift') } = {}) {
  const { orderId, voucher } = await paidVoucher(event, { email })
  gifts.add(voucher.id)
  const paidAt = new Date(Date.now() - paidDaysAgo * DAY).toISOString()
  const { error } = await db().from('orders').update({ paid_at: paidAt, confirmation_sent_at: paidAt }).eq('id', orderId)
  assert.ifError(error)
  if (validInMs != null) await setValidUntil(voucher.id, Date.now() + validInMs)
  return { voucher: await voucherOf(voucher.id), order: await orderOf(orderId), email }
}
const voucherOf = (id) => one('vouchers', { id })
const counts = async (categoryId) => {
  const c = await competitionOf(categoryId)
  return { taken: c.taken, held: c.held }
}
const expire = async () => {
  const r = await rpc('expire_gift_vouchers', {})
  assert.ifError(r.error)
  return r.data
}

/** A pending redemption of the code carrying one extra (so it waits for payment) → create_order's result. */
async function pendingRedemption(event, code, variant) {
  const out = await orderGroupOk(event, [
    { ...adult(event.categoryIds[0], 'self', runnerEmail('redeem'), { voucherCode: code }), extras: [{ variantId: variant.id, qty: 1 }] },
  ], { displayed: 4500 })
  assert.equal(out.status, 'pending')
  return out
}

async function checkVoucher(event, code) {
  const { slug } = await one('registration_settings', { event_id: event.eventId })
  const res = await fetch(`${localEnv().functionsUrl}/check-voucher`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...EDGE_PROXY, 'x-forwarded-for': `198.51.100.${crypto.randomInt(1, 255)}` },
    body: JSON.stringify({ slug, categoryId: event.categoryIds[0], code }),
  })
  return { status: res.status, body: await res.json() }
}

// The reminders name the last valid day (never „za N dni”); which one went out is in the voucher's stamps.
const reminderMail = async (email) =>
  (await messagesTo(email)).filter((m) => / jest ważny do \d\d\.\d\d\.\d{4}$/.test(m.subject))

test('GV-E1 an unused voucher past valid_until expires: hold released, disabled, expired_at set; a check of the code is refused', async () => {
  const event = await giftEvent()
  const cat = event.categoryIds[0]
  const { voucher } = await gift(event, { validInMs: -1_000 })
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })

  assert.equal(await expire(), 1)
  const v = await voucherOf(voucher.id)
  assert.equal(v.holds_slot, false)
  assert.ok(v.expired_at, 'expired_at is set')
  assert.ok(v.disabled_at, 'disabled_at is set')
  assert.equal(v.used, 0)
  assert.equal(v.redeemed_at, null)
  assert.deepEqual(await counts(cat), { taken: 0, held: 0 })

  const check = await checkVoucher(event, voucher.code)
  assert.equal(check.status, 422, JSON.stringify(check.body))
  assert.equal(check.body.code, 'voucher_invalid')
  assert.equal(await expire(), 0)
  assert.deepEqual(await counts(cat), { taken: 0, held: 0 })
})

test('GV-E2 reminders: 7 days and 2 days before, once each; a 7-day voucher bought 5 days before close gets only the 2-day one; a used voucher gets none', async () => {
  const event = await giftEvent()
  const { name } = await one('registration_settings', { event_id: event.eventId })
  const seven = await gift(event, { validInMs: 6 * DAY })
  const two = await gift(event, { paidDaysAgo: 5, validInMs: 1 * DAY })
  const used = await gift(event, { validInMs: 1 * DAY })
  const { variants } = await makeExtra(event, { price: 4500 })
  await pendingRedemption(event, used.voucher.code, variants.M)
  assert.equal((await voucherOf(used.voucher.id)).used, 1)

  const first = await jobs()
  assert.equal(first.giftVoucherReminders, 2, JSON.stringify(first))
  await sleep(300)
  const s = await voucherOf(seven.voucher.id)
  assert.ok(s.reminder_7_sent_at, '7-day stamp set')
  assert.equal(s.reminder_2_sent_at, null)
  const sevenMail = await reminderMail(seven.email)
  assert.equal(sevenMail.length, 1)
  assert.equal(sevenMail[0].subject, `Twój voucher na ${name} jest ważny do ${giftValidUntilLabel(s.valid_until)}`)
  assert.ok(sevenMail[0].text.includes(seven.voucher.code))
  assert.match(sevenMail[0].text, new RegExp(`/events/[a-z0-9-]+\\?kod=${seven.voucher.code}&k=[0-9a-f-]{36}`), 'the voucher link with its competition')

  const t = await voucherOf(two.voucher.id)
  assert.equal(t.reminder_7_sent_at, null, 'its 7-day moment precedes the purchase')
  assert.ok(t.reminder_2_sent_at, '2-day stamp set')
  assert.equal((await reminderMail(two.email)).length, 1)

  const u = await voucherOf(used.voucher.id)
  assert.deepEqual([u.reminder_7_sent_at, u.reminder_2_sent_at], [null, null])
  assert.equal((await messagesTo(used.email)).length, 0)

  const second = await jobs()
  assert.equal(second.giftVoucherReminders, 0, JSON.stringify(second))
  await sleep(300)
  assert.equal((await messagesTo(seven.email)).length, 1)
  assert.equal((await messagesTo(two.email)).length, 1)
  assert.equal(second.giftVouchersExpired, 0)
})

test('GV-E3 a voucher with a pending redemption order is not expired; when that order lapses the next run expires it; redeem vs expire never deadlocks', async () => {
  const event = await giftEvent(50)
  const cat = event.categoryIds[0]
  const { variants } = await makeExtra(event, { price: 4500, variants: [['M', 100]] })

  const { voucher } = await gift(event)
  const out = await pendingRedemption(event, voucher.code, variants.M)
  await setValidUntil(voucher.id, Date.now() - 1_000)
  assert.equal(await expire(), 0)
  let v = await voucherOf(voucher.id)
  assert.deepEqual([v.holds_slot, v.used, v.expired_at], [true, 1, null])
  assert.deepEqual(await counts(cat), { taken: 0, held: 1 })
  // No reminder either while the use is taken.
  assert.equal((await rpc('claim_gift_voucher_reminders', { p_days: 2 })).data?.includes(voucher.id) ?? false, false)

  await expireNow(out.orderId)
  assert.equal((await voucherOf(voucher.id)).used, 0)
  assert.equal(await expire(), 1)
  v = await voucherOf(voucher.id)
  assert.deepEqual([v.holds_slot, v.used], [false, 0])
  assert.ok(v.expired_at)
  assert.deepEqual(await counts(cat), { taken: 0, held: 0 })

  // The race: a late payment of an expired redemption order against the expiry, 20 rounds.
  const outcomes = { late_confirmed: 0, late_refund: 0 }
  for (let i = 0; i < 20; i++) {
    const { voucher: g } = await gift(event)
    const o = await pendingRedemption(event, g.code, variants.M)
    const att = await attemptFor(o.orderId, 4500)
    await expireNow(o.orderId)
    await setValidUntil(g.id, Date.now() - 1_000)
    // The expiry starts 0–40 ms after the payment, so both orders of arrival are exercised.
    const [paid, expired] = await Promise.all([
      confirm(o.orderId, att.txn, 4500),
      sleep((i % 5) * 10).then(() => rpc('expire_gift_vouchers', {})),
    ])
    assert.ifError(paid.error)
    assert.ifError(expired.error)
    const after = await voucherOf(g.id)
    const regs = await rows('registrations', { order_id: o.orderId })
    if (paid.data.outcome === 'late_confirmed') {
      assert.ok(after.redeemed_at, 'confirmed → redeemed')
      assert.equal(after.expired_at, null)
      assert.equal(regs.filter((r) => r.status === 'confirmed').length, 1)
    } else {
      assert.equal(paid.data.outcome, 'late_refund', JSON.stringify(paid.data))
      assert.equal(paid.data.refund.reason, 'voucher')
      assert.ok(after.expired_at, 'refunded → expired')
      assert.equal(after.redeemed_at, null)
      assert.equal(regs.filter((r) => r.status === 'confirmed').length, 0)
    }
    assert.equal(after.holds_slot, false)
    outcomes[paid.data.outcome]++
    const c = await counts(cat)
    assert.ok(c.held >= 0)
    assert.equal(c.held, 0)
    await assertSlotInvariant(cat)
    await assertHeldInvariant(cat)
    await assertVoucherInvariant(g.id)
  }
  assert.equal(outcomes.late_confirmed + outcomes.late_refund, 20, `every round one of the two outcomes: ${JSON.stringify(outcomes)}`)
})

test('GV-E4 a failed reminder send raises email_failed and is not resent', async () => {
  const event = await giftEvent()
  const { voucher, order } = await gift(event, { validInMs: 1 * DAY, email: runnerEmail('bounce') })

  const first = await jobs()
  assert.equal(first.giftVoucherReminders, 0, 'a failed send is not counted')
  const v = await voucherOf(voucher.id)
  assert.ok(v.reminder_2_sent_at, 'the claim is kept')
  const alerts = async () => {
    const { data, error } = await db().from('operator_alerts').select('kind, payload').eq('order_id', order.id)
    assert.ifError(error)
    return data
  }
  const a = await alerts()
  assert.equal(a.length, 1, JSON.stringify(a))
  assert.equal(a[0].kind, 'email_failed')
  assert.equal(a[0].payload.template, 'gift_voucher_reminder')
  assert.equal(a[0].payload.voucherId, voucher.id)

  const second = await jobs()
  assert.equal(second.giftVoucherReminders, 0)
  assert.equal((await voucherOf(voucher.id)).reminder_2_sent_at, v.reminder_2_sent_at)
  assert.equal((await alerts()).length, 1, 'never resent, so never alerted again')
})

test('GV-E5 the expiry locks every due competition before any voucher: waiting for a competition it holds no voucher', async () => {
  const event = await createPublishedPaidEvent(owner, {
    competitions: [run('Bieg 9 km', 10), run('Bieg 5 km', 10)], prices: { 'Bieg 9 km': 6000, 'Bieg 5 km': 6000 },
  })
  event.categoryIds.forEach((c) => touched.add(c))
  await enableGiftVouchers(event.eventId)
  const [low, high] = [...event.categoryIds].sort()
  const { voucher: first } = await paidVoucher(event, { categoryId: low })
  const { voucher: second } = await paidVoucher(event, { categoryId: high })
  gifts.add(first.id)
  gifts.add(second.id)
  await expire()
  await setValidUntil(first.id, Date.now() - 1_000)
  await setValidUntil(second.id, Date.now() - 1_000)

  const { free, result } = await lockProbe({
    hold: (tx) => tx`SELECT 1 FROM public.competitions WHERE category_id = ${high} FOR UPDATE`,
    call: () => rpc('expire_gift_vouchers', {}),
    probe: (tx) => tx`SELECT 1 FROM public.vouchers WHERE id = ${first.id} FOR UPDATE NOWAIT`,
  })
  assert.equal(free, true, 'no voucher is locked while a due competition is still awaited')
  assert.ifError(result.error)
  assert.ok(result.data >= 2, JSON.stringify(result.data))
  for (const v of [first, second]) {
    const after = await voucherOf(v.id)
    assert.equal(after.holds_slot, false)
    assert.ok(after.expired_at)
  }
  assert.deepEqual([await counts(low), await counts(high)], [{ taken: 0, held: 0 }, { taken: 0, held: 0 }])
})
