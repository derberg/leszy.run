// Gift voucher: the organizer's own reminder to the buyer (organizer-vouchers `remind_gift`,
// „Wyślij przypomnienie” in „Sprzedane vouchery”). An active voucher only; the owner and admins of the
// club only; one per voucher per 24 h, claimed atomically (claim_gift_voucher_manual_reminder) before
// the e-mail goes out; an organizer_actions row with ids only. LOCAL stack + e-mail capture.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { localEnv, resetThrottle, sessionFor, withRetiredListUnreadable } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { messagesTo, startCapture } from './helpers/emailCapture.js'
import { db, one, profileFor, rows, rpc, runnerEmail } from './helpers/orders.js'
import { adult, orderGroupOk } from './helpers/groups.js'
import { assertHeldInvariant, enableGiftVouchers, paidVoucher, setValidUntil } from './helpers/giftVouchers.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'

const OWNER = 'owner@zatyrani-test.local'
const MEMBER = 'member@zatyrani-test.local'
const PRICE = 10000

let owner, member, ownerId, stopCapture
before(async () => {
  localEnv()
  stopCapture = await startCapture()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  ;[owner, member] = await Promise.all([OWNER, MEMBER].map(sessionFor))
  ownerId = await profileFor(OWNER)
})
after(async () => { if (stopCapture) await stopCapture() })

const touched = new Set()
afterEach(async () => {
  for (const c of touched) {
    await assertSlotInvariant(c)
    await assertHeldInvariant(c)
  }
  touched.clear()
})

async function giftEvent() {
  const event = await createPublishedPaidEvent(owner, {
    competitions: [{ name: 'Bieg 9 km', discipline: 'run', distanceLabel: '9 km', startTime: '10:00', capacity: 10 }],
    prices: { 'Bieg 9 km': PRICE },
  })
  event.categoryIds.forEach((c) => touched.add(c))
  await enableGiftVouchers(event.eventId)
  return event
}

async function sold(event) {
  const buyer = runnerEmail('gift-remind')
  const { orderId, voucher } = await paidVoucher(event, { email: buyer })
  return { buyer, orderId, voucher }
}

const remind = (event, id, session = owner) => callFn('organizer-vouchers', session, { eventId: event.eventId, action: 'remind_gift', id })
const listed = async (event, id) => {
  const r = await callFn('organizer-vouchers', owner, { eventId: event.eventId, action: 'list' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body.data.giftVouchers.find((g) => g.id === id)
}
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
async function mailsTo(email, n) {
  for (let i = 0; i < 40; i++) {
    const m = await messagesTo(email)
    if (m.length >= n) return m
    await sleep(250)
  }
  return messagesTo(email)
}
const reminders = async (email) => (await messagesTo(email)).filter((m) => m.subject.startsWith('Przypomnienie: voucher'))

test('the owner reminds the buyer of an active voucher: the e-mail from the club, the stamp, the audit; a second within 24 h → 429', async () => {
  const event = await giftEvent()
  const { buyer, voucher } = await sold(event)
  const before = await listed(event, voucher.id)
  assert.equal(before.remindable, true)
  assert.equal(before.lastReminderAt, null)

  const r = await remind(event, voucher.id)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.ok(Date.parse(r.body.data.remindedAt))

  const [mail] = (await mailsTo(buyer, 2)).filter((m) => m.subject.startsWith('Przypomnienie: voucher'))
  assert.ok(mail, 'the reminder reached the buyer')
  const rs = await one('registration_settings', { event_id: event.eventId })
  assert.equal(mail.subject, `Przypomnienie: voucher na ${rs.name} czeka na wykorzystanie`)
  assert.ok(mail.text.includes(voucher.code))
  assert.ok(mail.text.includes(`?kod=${encodeURIComponent(voucher.code)}&k=${event.categoryIds[0]}`), 'the voucher link with its competition')
  assert.ok(mail.text.includes(`Strona zawodów: `))
  assert.equal(mail.replyTo, rs.contact_email, 'reply-to the event\'s contact address')
  assert.match(mail.fromName, / przez LESZY\.RUN$/)
  // With a reply-to the mail invites a reply (item 9 of the final fix round); „bez opłaty startowej”.
  assert.ok(mail.text.includes('wystarczy odpowiedzieć na tę wiadomość'))
  assert.ok(mail.text.includes('zapisać się bez opłaty startowej.'))

  const stamped = await one('vouchers', { id: voucher.id })
  assert.ok(stamped.manual_reminder_sent_at)
  assert.equal(stamped.reminder_7_sent_at, null, 'the automatic stamps are untouched')
  const audit = await rows('organizer_actions', { target: voucher.id, action: 'gift_voucher_reminded' })
  assert.equal(audit.length, 1)
  assert.equal(audit[0].actor_id, ownerId)
  assert.equal(audit[0].event_id, event.eventId)
  assert.equal(audit[0].payload, null, 'no code, no address')
  assert.ok(Date.parse((await listed(event, voucher.id)).lastReminderAt))

  const again = await remind(event, voucher.id)
  assert.equal(again.status, 429)
  assert.equal(again.body.code, 'reminder_throttled')
  assert.match(again.body.error, /24 godzin/)
  assert.equal((await reminders(buyer)).length, 1, 'no second e-mail')
  assert.equal((await rows('organizer_actions', { target: voucher.id, action: 'gift_voucher_reminded' })).length, 1)

  // 25 hours later the next one goes out.
  const { error } = await db().from('vouchers')
    .update({ manual_reminder_sent_at: new Date(Date.now() - 25 * 3600e3).toISOString() }).eq('id', voucher.id)
  assert.ifError(error)
  assert.equal((await remind(event, voucher.id)).status, 200)
  assert.equal((await mailsTo(buyer, 3)).filter((m) => m.subject.startsWith('Przypomnienie: voucher')).length, 2)
})

test('two clicks at once claim one reminder', async () => {
  const event = await giftEvent()
  const { buyer, voucher } = await sold(event)
  const both = await Promise.all([remind(event, voucher.id), remind(event, voucher.id)])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 429])
  await mailsTo(buyer, 2)
  await sleep(500)
  assert.equal((await reminders(buyer)).length, 1)
})

test('a club member gets 404, as for every voucher action; an unknown or other event\'s voucher is 404', async () => {
  const event = await giftEvent()
  const { voucher } = await sold(event)
  const r = await remind(event, voucher.id, member)
  assert.equal(r.status, 404)
  assert.equal((await one('vouchers', { id: voucher.id })).manual_reminder_sent_at, null)
  assert.equal((await remind(event, '00000000-0000-4000-8000-000000000000')).status, 404)
  assert.equal((await remind(event, 'nope')).status, 404)
  const other = await giftEvent()
  assert.equal((await remind(other, voucher.id)).status, 404)
})

test('used, expired, refund reserved or erased buyer → 409, nothing claimed, nothing sent; the list says not remindable', async () => {
  const event = await giftEvent()

  // Redeemed by an entry.
  const used = await sold(event)
  const out = await orderGroupOk(event, [adult(event.categoryIds[0], 'self', runnerEmail('gift-used'), { voucherCode: used.voucher.code })], { displayed: 0 })
  assert.equal(out.status, 'paid')
  // Past its validity.
  const expired = await sold(event)
  await setValidUntil(expired.voucher.id, Date.now() - 60e3)
  // A refund reserved (pending at dpay).
  const reserved = await sold(event)
  const [line] = await rows('order_lines', { order_id: reserved.orderId })
  const res = await rpc('reserve_organizer_refund', {
    p_line_id: line.id, p_grosze: 1000, p_actor: ownerId, p_request_key: crypto.randomUUID(), p_registration_id: null,
  })
  assert.ifError(res.error)
  for (const { voucher, buyer } of [used, expired, reserved]) {
    assert.equal((await listed(event, voucher.id)).remindable, false, voucher.code)
    const r = await remind(event, voucher.id)
    assert.equal(r.status, 409, JSON.stringify(r.body))
    assert.equal(r.body.code, 'voucher_inactive')
    assert.equal(r.body.error, 'Przypomnienie można wysłać tylko do aktywnego vouchera.')
    assert.equal((await one('vouchers', { id: voucher.id })).manual_reminder_sent_at, null)
    assert.equal((await reminders(buyer)).length, 0)
  }
  // Resolve the reservation so the voucher's money and hold stay consistent.
  const [refund] = await rows('refunds', { order_line_id: line.id })
  assert.ifError((await rpc('finish_organizer_refund', { p_refund_id: refund.id, p_outcome: 'rejected' })).error)

  // The buyer's address erased (delete-my-account nulls it).
  const erased = await sold(event)
  assert.ifError((await db().from('orders').update({ buyer_email: null }).eq('id', erased.orderId)).error)
  assert.equal((await listed(event, erased.voucher.id)).remindable, false)
  const r = await remind(event, erased.voucher.id)
  assert.equal(r.status, 409)
  assert.equal(r.body.code, 'buyer_erased')
  assert.equal((await rows('organizer_actions', { target: erased.voucher.id, action: 'gift_voucher_reminded' })).length, 0)
})

test('a retired buyer address (a deleted account) → 409 buyer_erased before the claim: no stamp, no audit row, not remindable', async () => {
  const event = await giftEvent()
  const { buyer, voucher } = await sold(event)
  const hash = crypto.createHash('sha256').update(buyer.trim().toLowerCase()).digest('hex')
  assert.ifError((await db().from('deleted_email_hashes').upsert({ email_hash: hash }, { onConflict: 'email_hash' })).error)
  assert.equal((await listed(event, voucher.id)).remindable, false)
  const r = await remind(event, voucher.id)
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'buyer_erased')
  assert.equal((await one('vouchers', { id: voucher.id })).manual_reminder_sent_at, null, 'not claimed')
  assert.equal((await rows('organizer_actions', { target: voucher.id, action: 'gift_voucher_reminded' })).length, 0)
  assert.equal((await reminders(buyer)).length, 0)
})

test('F-28 the list of retired addresses cannot be read: no reminder and no claim; a second try sends it', async () => {
  const event = await giftEvent()
  const { buyer, voucher } = await sold(event)
  const r = await withRetiredListUnreadable(() => remind(event, voucher.id))
  assert.equal(r.status, 500, JSON.stringify(r.body))
  assert.equal((await one('vouchers', { id: voucher.id })).manual_reminder_sent_at, null, 'not claimed')
  assert.equal((await reminders(buyer)).length, 0)
  assert.equal((await remind(event, voucher.id)).status, 200)
  assert.equal((await reminders(buyer)).length, 1)
})

test('the claim is service-role only', async () => {
  const { createClient } = await import('@supabase/supabase-js')
  const env = localEnv()
  const anon = createClient(env.url, env.anonKey, { auth: { persistSession: false } })
  const { error } = await anon.rpc('claim_gift_voucher_manual_reminder', {
    p_voucher_id: '00000000-0000-4000-8000-000000000000', p_event_id: '00000000-0000-4000-8000-000000000000',
  })
  assert.ok(error, 'anon cannot call it')
})
