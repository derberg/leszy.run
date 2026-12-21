// Gift voucher for a kids competition (owner decision 2026-12-21). A voucher is sold for a paid
// individual competition whether or not it is a kids one; a team one never. A child's entry from it is
// made by the guardian through the group/minor flow („Nie startuję”: the guardian is the buyer of the
// order, the child the one person registered), and the code works on that child's card as on an
// adult's: bound to its competition, start fee 0, the hold becomes the child's place, never capped as
// a wrong guess. Downstream: the organizer's refund cancels the child's entry and tells the guardian,
// a competition change charges the list-price difference, the child's entry is not transferable, and
// B3, the start list, „Kupione vouchery”, export-my-data and delete-my-account treat it like any other
// child's entry. LOCAL stack + mock dpay + e-mail capture.
import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EDGE_PROXY, fillThrottle, localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { dpayMode, dpayReset, payMock, startDpayMock } from './helpers/dpayControl.js'
import { messagesTo, startCapture } from './helpers/emailCapture.js'
import {
  attemptFor, competitionOf, confirmOk, consentIds, db, one, profileFor, rows, runnerEmail,
} from './helpers/orders.js'
import { adult, groupMeta, minor, orderGroup, orderGroupOk } from './helpers/groups.js'
import { cancelSurcharge, changeCompetition, changeOk } from './helpers/competitionChange.js'
import { invite, organizerTransfer } from './helpers/transfers.js'
import { assertSlotInvariant } from './helpers/slotInvariant.js'
import { assertVoucherInvariant } from './helpers/voucherInvariant.js'
import { assertHeldInvariant, buyVoucher, createVoucherOrder, enableGiftVouchers, paidVoucher } from './helpers/giftVouchers.js'
import { nodeDpay } from './helpers/organizerRefund.js'
import { registerTransaction } from '../../supabase/functions/_shared/dpay.js'

const OWNER = 'owner@zatyrani-test.local'
const ADULT_PRICE = 6000
const KIDS_PRICE = 2000
const FAMILY_PRICE = 3000
const run = (name, startTime, over = {}) => ({ name, discipline: 'run', distanceLabel: name.split(' ').slice(-2).join(' '), startTime, capacity: 20, ...over })

let owner, ownerId, stopMock, stopCapture
before(async () => {
  localEnv()
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor(OWNER)
  ownerId = await profileFor(OWNER)
})
after(async () => {
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})
beforeEach(async () => { await dpayReset() })

const touched = new Set()
const gifts = new Set()
afterEach(async () => {
  await dpayMode({ refundRejected: false, dropIpn: false })
  for (const categoryId of touched) {
    await assertSlotInvariant(categoryId)
    await assertHeldInvariant(categoryId)
  }
  for (const id of gifts) await assertVoucherInvariant(id)
  touched.clear()
  gifts.clear()
})

/**
 * „Bieg 9 km” (adult, no age limit), „Bieg dzieci 1 km” (kids, up to 15) and „Bieg rodzinny 2 km”
 * (kids, no age limit: a grown-up may run it too) → the event with { c9, kids, family }.
 */
async function kidsEvent() {
  const event = await createPublishedPaidEvent(owner, {
    competitions: [
      run('Bieg 9 km', '10:00'),
      run('Bieg dzieci 1 km', '09:00', { maxAge: 15, isKids: true }),
      run('Bieg rodzinny 2 km', '09:30', { isKids: true }),
    ],
    prices: { 'Bieg 9 km': ADULT_PRICE, 'Bieg dzieci 1 km': KIDS_PRICE, 'Bieg rodzinny 2 km': FAMILY_PRICE },
  })
  event.categoryIds.forEach((c) => touched.add(c))
  const [c9, kids, family] = event.categoryIds
  for (const id of [kids, family]) assert.equal((await competitionOf(id)).is_kids, true)
  await enableGiftVouchers(event.eventId)
  event.name = (await one('registration_settings', { event_id: event.eventId })).name
  return Object.assign(event, { c9, kids, family })
}

/** A gift voucher paid through a transaction the dpay mock holds as paid (refundable there). */
async function paidGift(event, categoryId, buyer = runnerEmail('gift-buyer')) {
  const { orderId, total } = await buyVoucher(event, { categoryId, email: buyer })
  const { transactionId } = await registerTransaction(nodeDpay(), { orderId, grosze: total })
  await attemptFor(orderId, total, transactionId)
  await dpayMode({ dropIpn: true })
  await payMock(transactionId, 'paid')
  await dpayMode({ dropIpn: false })
  assert.equal((await confirmOk(orderId, transactionId, total)).outcome, 'voucher_issued')
  const voucher = await one('vouchers', { gift_order_id: orderId })
  gifts.add(voucher.id)
  const [line] = await rows('order_lines', { order_id: orderId })
  return { orderId, buyer, voucher, line }
}

const ip = () => `198.51.100.${crypto.randomInt(1, 255)}`
async function edge(fn, body, session) {
  const res = await fetch(`${localEnv().functionsUrl}/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...EDGE_PROXY, 'x-forwarded-for': ip(), ...(session ? { cookie: session.cookie } : {}) },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
async function waitForMail(email, n) {
  for (let i = 0; i < 40; i++) {
    const msgs = await messagesTo(email)
    if (msgs.length >= n) return msgs
    await sleep(250)
  }
  return messagesTo(email)
}

const CHILD = { firstName: 'Zosia', lastName: 'Leśna', birthDate: '2016-05-05', gender: 'K', phone: '600100200' }
const grownUp = (email, over = {}) => ({ firstName: 'Ola', lastName: 'Leśna', birthDate: '1990-05-01', gender: 'K', email, phone: '600100200', ...over })

/**
 * The guardian's create-order from the voucher link of a kids competition, as the form sends it:
 * „Nie startuję” (the guardian is the buyer, no entry of their own) and the child's card with the code.
 */
async function guardianRedeems(event, code, { categoryId = event.kids, guardian = runnerEmail('guardian'), child = {} } = {}) {
  const session = await sessionFor(guardian)
  const res = await edge('create-order', {
    people: [{ categoryId, person: { ...CHILD, ...child }, guardianConsent: true, voucherCode: code }],
    buyer: { firstName: 'Ola', lastName: 'Leśna', email: guardian },
    acceptedConsentIds: await consentIds(event.eventId), serviceRegulamin: true, displayedTotal: 0,
  }, session)
  return { ...res, guardian, session }
}
/** guardianRedeems that must confirm → { reg, guardian, session, orderId }. */
async function childEntry(event, code, opts) {
  const r = await guardianRedeems(event, code, opts)
  assert.equal(r.status, 201, JSON.stringify(r.body))
  assert.equal(r.body.data.status, 'paid')
  const [reg] = await rows('registrations', { order_id: r.body.data.orderId })
  return { reg, guardian: r.guardian, session: r.session, orderId: r.body.data.orderId }
}

test('GV-KID-B1 a voucher is sold and issued for a paid kids competition, at its own price; a team competition never', async () => {
  const event = await kidsEvent()
  const bought = await buyVoucher(event, { categoryId: event.kids })
  assert.equal(bought.total, KIDS_PRICE)
  assert.equal((await one('orders', { id: bought.orderId })).gift_category_id, event.kids)

  const buyer = runnerEmail('gift-kids')
  const { orderId, voucher } = await paidVoucher(event, { categoryId: event.kids, email: buyer })
  gifts.add(voucher.id)
  assert.equal(voucher.holds_slot, true)
  const kids = await competitionOf(event.kids)
  assert.deepEqual([kids.taken, kids.held], [0, 1])
  const [link] = await rows('voucher_competitions', { voucher_id: voucher.id })
  assert.equal(link.category_id, event.kids)

  // The buyer's order page knows it is a kids competition (the how-to then fits a guardian).
  const st = await edge('order-status', { orderId }, await sessionFor(buyer))
  assert.equal(st.status, 200, JSON.stringify(st.body))
  assert.deepEqual([st.body.data.voucher.competition, st.body.data.voucher.isKids], ['Bieg dzieci 1 km', true])
  const adultGift = await paidVoucher(event, { categoryId: event.c9 })
  gifts.add(adultGift.voucher.id)
  const st2 = await edge('order-status', { orderId: adultGift.orderId }, await sessionFor((await one('orders', { id: adultGift.orderId })).buyer_email))
  assert.equal(st2.body.data.voucher.isKids, false)

  // A team competition stays excluded, kids or not.
  const { error } = await db().from('competitions').update({ kind: 'team', team_min: 2, team_max: 4 }).eq('category_id', event.family)
  assert.ifError(error)
  assert.equal((await createVoucherOrder(event, { categoryId: event.family })).error?.message, 'not_eligible')
})

test('GV-KID-R1 the guardian redeems on the child\'s card (Nie startuję): 0 zł, the hold becomes the child\'s place, the guardian is the buyer and contact; the wrong-code cap is not spent', async () => {
  const event = await kidsEvent()
  const { voucher } = await paidVoucher(event, { categoryId: event.kids })
  gifts.add(voucher.id)
  const guardian = runnerEmail('guardian')
  // The guardian's account has used up its wrong-code cap: a gift code claims no slot.
  const key = `voucher-wrong-account:${event.eventId}:${await profileFor(guardian)}`
  await fillThrottle(key, 20)

  const { reg, orderId } = await childEntry(event, voucher.code, { guardian })
  assert.equal((await one('otp_throttle', { key })).attempts, 20, 'the gift code spent no slot')
  assert.deepEqual(
    [reg.status, reg.category_id, reg.email, reg.guardian_email, reg.guardian_name, reg.voucher_id, reg.price, reg.list_price],
    ['confirmed', event.kids, null, guardian, 'Ola Leśna', voucher.id, 0, KIDS_PRICE])
  const order = await one('orders', { id: orderId })
  assert.deepEqual([order.total, order.status, order.buyer_email], [0, 'paid', guardian])
  const v = await one('vouchers', { id: voucher.id })
  assert.deepEqual([v.used, v.holds_slot, Boolean(v.redeemed_at)], [1, false, true])
  const kids = await competitionOf(event.kids)
  assert.deepEqual([kids.taken, kids.held], [1, 0], 'held − 1, taken + 1')
  // The minors-only rules hold: the child's acceptances are the guardian's.
  const acc = await rows('consent_acceptances', { registration_id: reg.id })
  assert.ok(acc.length > 0)
  for (const a of acc) assert.equal(a.accepted_as, 'guardian')

  // The same child again with another voucher: one live entry per name and birth date.
  const again = await paidVoucher(event, { categoryId: event.kids })
  gifts.add(again.voucher.id)
  const dup = await guardianRedeems(event, again.voucher.code)
  assert.equal(dup.status, 409, JSON.stringify(dup.body))
  assert.equal(dup.body.code, 'duplicate')
  assert.equal((await one('vouchers', { id: again.voucher.id })).used, 0)
})

test('GV-KID-R2 the code binds the competition only: a child\'s card in an adult competition, an adult\'s card in a kids one without an upper age; elsewhere voucher_category; the age rule still decides', async () => {
  const event = await kidsEvent()
  // An adult competition's voucher on a child's card (the guardian does not run): the competition has no age limit.
  const adultGift = await paidVoucher(event, { categoryId: event.c9 })
  gifts.add(adultGift.voucher.id)
  const guardian = runnerEmail('guardian-c9')
  const out = await orderGroupOk(event, [minor(event.c9, { voucherCode: adultGift.voucher.code })], { buyerEmail: guardian, displayed: 0 })
  assert.equal(out.status, 'paid')
  const [child] = await rows('registrations', { order_id: out.orderId })
  assert.deepEqual([child.email, child.guardian_email, child.voucher_id, child.status], [null, guardian, adultGift.voucher.id, 'confirmed'])

  // A kids competition without an upper age: a grown-up may use its voucher for themself.
  const familyGift = await paidVoucher(event, { categoryId: event.family })
  gifts.add(familyGift.voucher.id)
  const parent = runnerEmail('parent-family')
  const mine = await orderGroupOk(event, [adult(event.family, 'self', parent, { voucherCode: familyGift.voucher.code })], { displayed: 0 })
  const [own] = await rows('registrations', { order_id: mine.orderId })
  assert.deepEqual([own.email, own.guardian_email, own.status, own.price], [parent, null, 'confirmed', 0])

  // A kids voucher on another competition's card: refused, nothing spent.
  const kidsGift = await paidVoucher(event, { categoryId: event.kids })
  gifts.add(kidsGift.voucher.id)
  const wrong = await orderGroup(event, [minor(event.c9, { voucherCode: kidsGift.voucher.code, firstName: 'Staś' })], { buyerEmail: guardian, displayed: 0 })
  assert.equal(wrong.error?.message, 'voucher_category:0')
  // A grown-up on the kids competition up to 15: its age rule refuses them, the code is not spent.
  const old = runnerEmail('too-old')
  const res = await edge('create-order', {
    people: [{ categoryId: event.kids, person: grownUp(old), voucherCode: kidsGift.voucher.code }],
    acceptedConsentIds: await consentIds(event.eventId), serviceRegulamin: true, displayedTotal: 0,
  }, await sessionFor(old))
  assert.equal(res.status, 400, JSON.stringify(res.body))
  assert.equal(res.body.code, 'invalid_person')
  const v = await one('vouchers', { id: kidsGift.voucher.id })
  assert.deepEqual([v.used, v.holds_slot], [0, true])
})

test('GV-KID-F1 the organizer refunds a used kids voucher: the child\'s entry is cancelled, the guardian gets the cancellation, the buyer the refund; one e-mail when the guardian bought it', async () => {
  const event = await kidsEvent()
  const g = await paidGift(event, event.kids)
  const { reg, guardian } = await childEntry(event, g.voucher.code)
  assert.deepEqual([(await competitionOf(event.kids)).taken, (await competitionOf(event.kids)).held], [1, 0])

  const res = await callFn('organizer-refund', owner, { lineId: g.line.id, grosze: KIDS_PRICE, requestKey: crypto.randomUUID(), registrationId: reg.id })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.data.status, 'accepted')
  const after = await one('registrations', { id: reg.id })
  assert.equal(after.status, 'cancelled')
  assert.deepEqual([(await competitionOf(event.kids)).taken, (await competitionOf(event.kids)).held], [0, 0])
  const v = await one('vouchers', { id: g.voucher.id })
  assert.deepEqual([v.used, Boolean(v.redeemed_at)], [1, true], 'the voucher stays spent')

  const toGuardian = (await waitForMail(guardian, 1)).filter((m) => m.subject === `Zgłoszenie anulowane — ${event.name}`)
  assert.equal(toGuardian.length, 1, 'the guardian is told, the child has no address')
  assert.match(toGuardian[0].text, /anulował zgłoszenie: Zosia Leśna\./)
  assert.doesNotMatch(toGuardian[0].text, /zł/, 'no amount: the money went to the buyer')
  const toBuyer = (await waitForMail(g.buyer, 1)).filter((m) => m.subject === `Zwrot płatności za voucher — ${event.name}`)
  assert.equal(toBuyer.length, 1)

  // The guardian bought the voucher themself: one e-mail, the refund naming the child's cancelled entry.
  const own = runnerEmail('guardian-buyer')
  const g2 = await paidGift(event, event.kids, own)
  const second = await childEntry(event, g2.voucher.code, { guardian: own, child: { firstName: 'Staś', gender: 'M' } })
  const res2 = await callFn('organizer-refund', owner, { lineId: g2.line.id, grosze: KIDS_PRICE, requestKey: crypto.randomUUID(), registrationId: second.reg.id })
  assert.equal(res2.status, 200, JSON.stringify(res2.body))
  const mails = (await waitForMail(own, 1)).filter((m) => m.subject.startsWith('Zwrot płatności za voucher'))
  assert.equal(mails.length, 1)
  assert.equal(mails[0].subject, `Zwrot płatności za voucher i anulowanie zapisu — ${event.name}`)
  assert.match(mails[0].text, /Zapis na Bieg dzieci 1 km, .*\(Staś Leśna\), opłacony tym voucherem, został anulowany\./)
  assert.equal((await messagesTo(own)).filter((m) => m.subject.startsWith('Zgłoszenie anulowane')).length, 0)
})

test('GV-KID-C1 a child\'s gift entry changes competition on the usual rules: the list-price difference to a dearer kids or adult competition, 0 to a cheaper one, never a refund', async () => {
  const event = await kidsEvent()
  const { voucher } = await paidVoucher(event, { categoryId: event.kids })
  gifts.add(voucher.id)
  const { reg } = await childEntry(event, voucher.code)

  // Kids → kids (dearer): 3000 − 2000.
  assert.equal((await changeCompetition(reg.id, event.family, 0)).error?.message, `price_changed:${FAMILY_PRICE - KIDS_PRICE}`)
  const toFamily = await changeOk(reg.id, event.family, FAMILY_PRICE - KIDS_PRICE)
  assert.deepEqual([toFamily.outcome, toFamily.grosze], ['surcharge', FAMILY_PRICE - KIDS_PRICE])
  const sur = await one('orders', { id: toFamily.orderId })
  assert.deepEqual([sur.kind, sur.total, sur.surcharge_list_price], ['surcharge', FAMILY_PRICE - KIDS_PRICE, FAMILY_PRICE])
  assert.ifError((await cancelSurcharge(toFamily.orderId)).error)

  // Kids → the adult 9 km (no age limit): the child may run it; 6000 − 2000.
  const toAdult = await changeOk(reg.id, event.c9, ADULT_PRICE - KIDS_PRICE)
  assert.deepEqual([toAdult.outcome, toAdult.grosze], ['surcharge', ADULT_PRICE - KIDS_PRICE])
  assert.ifError((await cancelSurcharge(toAdult.orderId)).error)

  // Cheaper: move the entry to the family run first by a 0 zł path (a fresh child, family voucher), then down.
  const familyGift = await paidVoucher(event, { categoryId: event.family })
  gifts.add(familyGift.voucher.id)
  const { reg: second } = await childEntry(event, familyGift.voucher.code, { categoryId: event.family, child: { firstName: 'Staś', gender: 'M' } })
  const down = await changeOk(second.id, event.kids, 0)
  assert.equal(down.outcome, 'moved')
  const moved = await one('registrations', { id: second.id })
  assert.deepEqual([moved.category_id, moved.price, moved.refunded, moved.email], [event.kids, 0, 0, null])
  assert.equal((await rows('refunds', { order_id: moved.order_id })).length, 0)
})

test('GV-KID-D1 downstream of a child\'s gift entry: not transferable, B3 and the start list as any child\'s entry, the buyer\'s „Kupione vouchery” says wykorzystany, export and erasure as for any child', async () => {
  const event = await kidsEvent()
  const buyer = runnerEmail('gift-giver')
  const { voucher } = await paidVoucher(event, { categoryId: event.kids, email: buyer })
  gifts.add(voucher.id)
  const { reg, guardian, session } = await childEntry(event, voucher.code)

  // Package transfer: a child's entry never moves (the pre-existing rule), by the guardian or the organizer.
  await db().from('registration_settings').update({ transfer_enabled: true }).eq('event_id', event.eventId)
  assert.equal((await invite(reg.id, await profileFor(guardian))).result.error?.message, 'not_transferable')
  assert.equal((await organizerTransfer(event, reg.id, ownerId, { categoryId: event.kids })).error?.message, 'not_transferable')

  // B3: the child's row, the guardian named, the voucher's money on the gift line, no buyer.
  const b3 = await callFn('list-event-registrations', owner, { eventId: event.eventId })
  assert.equal(b3.status, 200, JSON.stringify(b3.body))
  const row = b3.body.data.find((x) => x.id === reg.id)
  assert.deepEqual([row.role, row.guardianName, row.competition], ['minor', 'Ola Leśna', 'Bieg dzieci 1 km'])
  assert.ok(row.lines.some((l) => l.kind === 'voucher' && l.gift === true && l.amount === KIDS_PRICE), JSON.stringify(row.lines))
  assert.doesNotMatch(JSON.stringify(row), new RegExp(buyer.replace(/[.]/g, '\\.')))

  // The start list counts it paid (a voucher brought it to 0 zł).
  const { data: list, error } = await db().rpc('start_list', { p_event_id: event.eventId })
  assert.ifError(error)
  const kids = list.competitions.find((c) => c.categoryId === event.kids)
  assert.deepEqual([kids.isKids, kids.paid, kids.free], [true, 1, 0])

  // The voucher's buyer: „wykorzystany”, never the child's data.
  const my = await callFn('my-registrations', await sessionFor(buyer), {})
  assert.equal(my.status, 200, JSON.stringify(my.body))
  assert.deepEqual(my.body.vouchers.map((v) => [v.competition, v.status]), [['Bieg dzieci 1 km', 'wykorzystany']])
  assert.doesNotMatch(JSON.stringify(my.body), /Zosia/)

  // The guardian's export has the child's entry as guardian, and never the voucher's buyer.
  const ex = await callFn('export-my-data', session, {})
  assert.equal(ex.status, 200, JSON.stringify(ex.body))
  assert.deepEqual(ex.body.registrations_as_guardian.map((r) => r.id), [reg.id])
  assert.doesNotMatch(JSON.stringify(ex.body), new RegExp(buyer.replace(/[.]/g, '\\.')))

  // The guardian deletes the account: the child's entry stays (its place, the voucher spent), the guardian's contact goes.
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex')
  const { error: cErr } = await db().from('auth_codes').insert({
    email: guardian, code_hash: sha('123456'), purpose: 'delete_account', expires_at: new Date(Date.now() + 600000).toISOString(),
  })
  assert.ifError(cErr)
  const del = await callFn('delete-my-account', session, { action: 'confirm', code: '123456' })
  assert.equal(del.status, 200, JSON.stringify(del.body))
  const kept = await one('registrations', { id: reg.id })
  assert.deepEqual([kept.status, kept.guardian_email, kept.guardian_name, Boolean(kept.guardian_removed_at), kept.voucher_id],
    ['confirmed', null, 'Usunięte konto', true, voucher.id])
  const k = await competitionOf(event.kids)
  assert.deepEqual([k.taken, k.held], [1, 0])
})

test('GV-KID-M1 the organizer\'s reminder of a kids voucher says it can be used to sign up a child', async () => {
  const event = await kidsEvent()
  const buyer = runnerEmail('gift-remind-kids')
  const { voucher } = await paidVoucher(event, { categoryId: event.kids, email: buyer })
  gifts.add(voucher.id)
  const r = await callFn('organizer-vouchers', owner, { eventId: event.eventId, action: 'remind_gift', id: voucher.id })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const [mail] = (await waitForMail(buyer, 1)).filter((m) => m.subject.startsWith('Przypomnienie: voucher'))
  assert.ok(mail, 'the reminder reached the buyer')
  assert.ok(mail.text.includes('zapisać się albo zapisać dziecko bez opłaty startowej.'), mail.text)
  assert.ok(mail.text.includes(`?kod=${encodeURIComponent(voucher.code)}&k=${event.kids}`))
})

test('GV-KID-G1 the group RPC directly: a child plus the guardian\'s own paid entry in one order, the child\'s code covering only the child', async () => {
  const event = await kidsEvent()
  const { voucher } = await paidVoucher(event, { categoryId: event.kids })
  gifts.add(voucher.id)
  const me = runnerEmail('parent-runs')
  const out = await orderGroupOk(event, [adult(event.c9, 'self', me), minor(event.kids, { voucherCode: voucher.code })],
    { displayed: ADULT_PRICE, meta: await groupMeta(event.eventId) })
  assert.equal(out.status, 'pending', 'the parent\'s own 9 km is paid online')
  const regs = await rows('registrations', { order_id: out.orderId })
  const child = regs.find((r) => r.email == null)
  assert.deepEqual([child.voucher_id, child.price, child.guardian_email], [voucher.id, 0, me])
  // Paid: the hold becomes the child's place, the parent claims a free one.
  const { txn } = await attemptFor(out.orderId, ADULT_PRICE)
  assert.equal((await confirmOk(out.orderId, txn, ADULT_PRICE)).outcome, 'confirmed')
  const k = await competitionOf(event.kids)
  assert.deepEqual([k.taken, k.held], [1, 0])
  assert.equal((await competitionOf(event.c9)).taken, 1)
})
