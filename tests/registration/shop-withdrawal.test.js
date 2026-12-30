// Extras shop („Sklepik”), task 10b: „Odstąp od umowy tutaj” (Article 11a of Directive 2011/83/EU).
// withdraw-shop-order, file_shop_withdrawal, the two e-mails and their re-send, the panel's mark, export,
// deletion and the purges. LOCAL stack plus the mocked dpay and the e-mail capture.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { authenticatedClient, localEnv, resetThrottle, sessionFor, withRetiredListUnreadable } from './helpers/stack.js'
import { fetchEdge } from './helpers/retiredWorkerRetry.js'
import { messagesTo, startCapture, tagsFor } from './helpers/emailCapture.js'
import { CAPTURE_PORT } from './helpers/emailCaptureServer.js'
import { acceptAgreement, callFn } from './helpers/registrationFixtures.js'
import { startDpayMock } from './helpers/dpayControl.js'
import { db, one, orderOf, paidOrderOk, profileFor, rows, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import { enableGiftVouchers, paidVoucher } from './helpers/giftVouchers.js'
import { assertStockInvariant, buyShop, makeProduct, paidShop, paidShopAtDpay, shopEvent, soldOf } from './helpers/shop.js'
import { isoDay } from '../../supabase/functions/_shared/registration/emails.js'
import { warsawDateTime, warsawToday } from '../../supabase/functions/_shared/registration/dates.js'
import { sendOrderConfirmation } from '../../supabase/functions/_shared/registration/orderFlow.js'
import { retireEmail } from '../../supabase/functions/_shared/deletedEmails.js'
import { runJobs } from '../../supabase/functions/_shared/registration/jobsRun.js'
import { sendWithdrawalMail } from '../../supabase/functions/_shared/registration/shopWithdrawal.js'

const JOBS_SECRET = readFileSync(new URL('./functions.env', import.meta.url), 'utf8')
  .match(/^REGISTRATION_JOBS_SECRET=(.*)$/m)?.[1]?.trim()
const OWNER = 'owner@zatyrani-test.local'
const SHIRT = 8000
const MUG = 3500

let owner, stopCapture, stopMock, sql
before(async () => {
  globalThis.Deno = { env: { get: (k) => (k === 'EMAIL_CAPTURE_URL' ? `http://127.0.0.1:${CAPTURE_PORT}/send` : undefined) } }
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor(OWNER)
  sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
})
after(async () => {
  await sql.end()
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})
const variantsSeen = new Set()
afterEach(async () => {
  for (const id of variantsSeen) await assertStockInvariant(id)
  variantsSeen.clear()
})

/** A race of its own contact address with a shirt and a mug in the shop. */
async function shop({ contact = runnerEmail('klub') } = {}) {
  const event = await shopEvent(owner)
  await setSettings(event.eventId, { contact_email: contact })
  const M = (await makeProduct(event, { name: 'Koszulka', price: SHIRT, variants: [['M', 20]] })).variants.M
  const mug = await makeProduct(event, { name: 'Kubek', price: MUG, variants: [['Kubek', 20]] })
  await db().from('extras').update({ sort_order: 9 }).eq('id', mug.extra.id).throwOnError()
  const K = mug.variants.Kubek
  for (const v of [M, K]) variantsSeen.add(v.id)
  return { event, eventId: event.eventId, contact, M, K, items: [{ variantId: M.id, qty: 2 }, { variantId: K.id, qty: 1 }] }
}
/** A paid order of two shirts and a mug → { orderId, email, session, shirt, mug } (line ids). */
async function bought(s, { email = runnerEmail('odstap'), pay = paidShop } = {}) {
  const { orderId } = await pay(s.event, { email, items: s.items })
  const lines = await rows('order_lines', { order_id: orderId })
  const line = (v) => lines.find((l) => l.extra_variant_id === v.id).id
  return { orderId, email, session: await sessionFor(email), shirt: line(s.M), mug: line(s.K) }
}
const withdraw = (o, over = {}, session = o.session) => callFn('withdraw-shop-order', session, {
  orderId: o.orderId, lineIds: [o.shirt, o.mug], name: 'Ola Leśna', email: o.email, ...over,
})
const statements = (orderId) => rows('shop_withdrawals', { order_id: orderId })
const receipts = async (email) => (await messagesTo(email)).filter((m) => m.subject.startsWith('Potwierdzenie odstąpienia od umowy — '))
const toClub = async (email) => (await messagesTo(email)).filter((m) => m.subject.startsWith('Odstąpienie od umowy — '))
const age = (id, minutes) => sql`update public.shop_withdrawals set withdrawn_at = now() - ${`${minutes} minutes`}::interval where id = ${id}`
/** As if the last try of both e-mails was `minutes` ago. */
const triedAgo = (id, minutes) => sql`update public.shop_withdrawals set receipt_claimed_at = now() - ${`${minutes} minutes`}::interval,
  club_claimed_at = now() - ${`${minutes} minutes`}::interval where id = ${id}`
/** As if both e-mails were never accepted. */
const notAccepted = (id) => sql`update public.shop_withdrawals set receipt_sent_at = null, club_sent_at = null where id = ${id}`
const receiptOf = (r) => r.body.data.withdrawals.map((w) => w.receipt)
const mailAlerts = async (orderId) => (await rows('operator_alerts', { order_id: orderId })).filter((a) => a.kind === 'email_failed')
async function refundLine(lineId, grosze) {
  const r = await rpc('reserve_organizer_refund', {
    p_line_id: lineId, p_grosze: grosze, p_actor: await profileFor(OWNER), p_request_key: crypto.randomUUID(), p_registration_id: null,
  })
  assert.ifError(r.error)
  assert.ifError((await rpc('finish_organizer_refund', { p_refund_id: r.data.refundId, p_outcome: 'accepted' })).error)
}
async function jobs() {
  const res = await fetchEdge(`${localEnv().functionsUrl}/registration-jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-jobs-secret': JOBS_SECRET }, body: '{}',
  })
  assert.equal(res.status, 200)
  const { data } = await res.json()
  assert.ok(!data.deferred.includes('shop_withdrawal_mails'), JSON.stringify(data))
  return data
}

test('SH-113 the whole order: one statement dated by the database, a receipt and the club\'s e-mail; no money or stock moves', async () => {
  const s = await shop()
  const o = await bought(s)
  const receiptTo = runnerEmail('odstap-inny')
  const before = await orderOf(o.orderId)
  const r = await withdraw(o, { name: '  Aleksandra   Leśna ', email: ` ${receiptTo.toUpperCase()} `, withdrawnAt: '2020-01-01T00:00:00Z' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const [w, more] = await statements(o.orderId)
  assert.equal(more, undefined)
  assert.deepEqual([w.name, w.email], ['Aleksandra Leśna', receiptTo])
  assert.ok(Math.abs(Date.parse(w.withdrawn_at) - Date.now()) < 60_000, 'never the client\'s date')
  const items = [
    { lineId: o.shirt, name: 'Koszulka', variant: 'M', qty: 2, amount: 2 * SHIRT },
    { lineId: o.mug, name: 'Kubek', variant: 'Kubek', qty: 1, amount: MUG },
  ]
  assert.deepEqual(w.items, items)
  assert.deepEqual(receiptOf(r), ['sent'])
  assert.equal(r.body.data.withdrawals.length, 1)
  const [shown] = r.body.data.withdrawals
  assert.equal(Date.parse(shown.withdrawnAt), Date.parse(w.withdrawn_at))
  assert.deepEqual([shown.email, shown.items], [receiptTo, items])

  const when = warsawDateTime(w.withdrawn_at)
  assert.match(when, /^\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}$/)
  const [receipt, twice] = await receipts(receiptTo)
  assert.equal(twice, undefined)
  for (const body of [receipt.text, receipt.html]) {
    for (const part of [when, 'Aleksandra Leśna', receiptTo, o.orderId, 'Koszulka, M × 2', 'Kubek × 1', s.contact, 'Odstępuję od umowy']) {
      assert.ok(body.includes(part), `${part}: ${body}`)
    }
  }
  assert.equal(tagsFor(receipt, receiptTo).kind, 'shop_withdrawal_receipt')
  assert.equal(receipt.noTracking, true)
  const [club, again] = await toClub(s.contact)
  assert.equal(again, undefined)
  const slug = (await one('clubs', { id: (await one('registration_settings', { event_id: s.eventId })).club_id })).slug
  for (const body of [club.text, club.html]) {
    for (const part of [when, 'Aleksandra Leśna', receiptTo, 'Koszulka, M × 2', `/klub/${slug}/wydarzenia/${s.eventId}/zgloszenia`, 'Zwróć wpłatę']) {
      assert.ok(body.includes(part), `${part}: ${body}`)
    }
    assert.ok(!body.includes(o.email), 'only the address of the statement')
  }
  assert.equal(club.replyTo, receiptTo)

  assert.deepEqual(await orderOf(o.orderId), before, 'the order itself does not change')
  assert.deepEqual(await rows('refunds', { order_id: o.orderId }), [])
  assert.deepEqual([await soldOf(s.M.id), await soldOf(s.K.id)], [2, 1])
})

test('SH-114 one product of two, then the other; a partly refunded line is withdrawn for what is left', async () => {
  const s = await shop()
  const o = await bought(s)
  await refundLine(o.shirt, SHIRT)
  assert.equal((await withdraw(o, { lineIds: [o.shirt] })).status, 200)
  let status = (await callFn('order-status', o.session, { orderId: o.orderId })).body.data
  assert.deepEqual(status.buyer, { name: 'Ola Leśna', email: o.email })
  const [first] = await statements(o.orderId)
  assert.deepEqual(first.items, [{ lineId: o.shirt, name: 'Koszulka', variant: 'M', qty: 1, amount: SHIRT }])
  assert.deepEqual(status.shop.items.map((i) => [i.name, i.withdrawnAt && Date.parse(i.withdrawnAt)]),
    [['Koszulka', Date.parse(first.withdrawn_at)], ['Kubek', null]])

  // A page that is out of date sends both: only the new one makes a statement.
  const r = await withdraw(o)
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.data.withdrawals.map((w) => w.items.map((i) => i.name)), [['Koszulka'], ['Kubek']])
  assert.deepEqual((await statements(o.orderId)).map((w) => w.items.length), [1, 1])
  status = (await callFn('order-status', o.session, { orderId: o.orderId })).body.data
  assert.ok(status.shop.items.every((i) => i.withdrawnAt))
  assert.equal((await receipts(o.email)).length, 2)
  assert.equal((await toClub(s.contact)).length, 2)
})

test('SH-115 only the buyer\'s session: nobody without one, no stranger, not the club; a foreign origin is refused', async () => {
  const s = await shop()
  const o = await bought(s)
  assert.equal((await withdraw(o, {}, null)).status, 401)
  const stranger = await sessionFor(runnerEmail('obcy'))
  for (const who of [stranger, owner]) assert.equal((await withdraw(o, {}, who)).status, 404)
  for (const orderId of [crypto.randomUUID(), 'x', undefined]) assert.equal((await withdraw(o, { orderId })).status, 404)
  const res = await fetchEdge(`${localEnv().functionsUrl}/withdraw-shop-order`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}',
  })
  assert.equal(res.status, 403)
  assert.deepEqual(await statements(o.orderId), [])
})

test('SH-116 refused: an unpaid or fully refunded order, a runner\'s and a voucher order, wrong products, a bad name or address', async () => {
  const s = await shop()
  const email = runnerEmail('odstap-nie')
  const session = await sessionFor(email)
  const none = async (o, code, status = 409) => {
    const r = await withdraw({ session, email, ...o }, o.over)
    assert.deepEqual([r.status, r.body.code], [status, code], JSON.stringify(r.body))
    assert.deepEqual(await statements(o.orderId), [])
  }
  const unpaid = await buyShop(s.event, { email, items: [s.items[1]] })
  const [line] = await rows('order_lines', { order_id: unpaid.orderId })
  await none({ orderId: unpaid.orderId, over: { lineIds: [line.id] } }, 'not_paid')

  const back = await bought(s, { email })
  await refundLine(back.shirt, 2 * SHIRT)
  await refundLine(back.mug, MUG)
  await none(back, 'nothing_left')

  const runner = await paidOrderOk(s.event)
  const runnerSession = await sessionFor((await orderOf(runner.orderId)).buyer_email)
  const [entry] = await rows('order_lines', { order_id: runner.orderId })
  await none({ orderId: runner.orderId, session: runnerSession, over: { lineIds: [entry.id] } }, 'not_shop')
  await enableGiftVouchers(s.eventId)
  const gift = await paidVoucher(s.event, { email })
  const [giftLine] = await rows('order_lines', { order_id: gift.orderId })
  await none({ orderId: gift.orderId, over: { lineIds: [giftLine.id] } }, 'not_shop')

  const o = await bought(s, { email })
  for (const lineIds of [undefined, [], ['x'], 'x', [entry.id], [o.mug, entry.id], Array.from({ length: 21 }, () => crypto.randomUUID())]) {
    await none({ ...o, over: { lineIds } }, 'invalid_lines', 422)
  }
  for (const [over, field] of [[{ name: ' ' }, 'name'], [{ name: 'a\u0000b' }, 'name'], [{ name: 'x'.repeat(201) }, 'name'], [{ email: 'ola@' }, 'email'], [{ email: undefined }, 'email']]) {
    const r = await withdraw(o, over)
    assert.deepEqual([r.status, r.body.code, Object.keys(r.body.fields)], [422, 'fields', [field]], JSON.stringify(r.body))
  }
  assert.deepEqual(await statements(o.orderId), [])
})

test('SH-117 a double click and concurrent requests make one statement and one e-mail each', async () => {
  const s = await shop()
  const o = await bought(s)
  const all = await Promise.all(Array.from({ length: 5 }, () => withdraw(o)))
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200, 200])
  assert.equal(new Set(all.map((r) => r.body.data.withdrawals[0].withdrawnAt)).size, 1, 'everybody reads the same date')
  const later = await withdraw(o, { name: 'Ktoś Inny', email: runnerEmail('drugi') })
  assert.deepEqual([later.status, later.body.data.withdrawals[0].email, receiptOf(later)], [200, o.email, ['sent']])
  const [w, more] = await statements(o.orderId)
  assert.equal(more, undefined)
  assert.equal(w.name, 'Ola Leśna')
  await age(w.id, 20)
  await triedAgo(w.id, 20)
  await jobs()
  assert.deepEqual([(await receipts(o.email)).length, (await toClub(s.contact)).length], [1, 1])

  // The two products at once from two tabs: each in one statement only.
  const p = await bought(s)
  await Promise.all([withdraw(p, { lineIds: [p.shirt] }), withdraw(p, { lineIds: [p.mug] }), withdraw(p)])
  const lines = (await statements(p.orderId)).flatMap((x) => x.items.map((i) => i.lineId))
  assert.deepEqual(lines.sort(), [p.shirt, p.mug].sort())
})

test('SH-118 refused for now: the statement stays with its date, the job sends each e-mail once 15 minutes later, a repeat says so', async () => {
  const s = await shop({ contact: runnerEmail('bounce') })
  const o = await bought(s)
  const r = await withdraw(o, { email: runnerEmail('bounce') })
  assert.deepEqual([r.status, receiptOf(r)], [200, ['retry']], JSON.stringify(r.body))
  const [w] = await statements(o.orderId)
  assert.deepEqual([w.receipt_sent_at, w.club_sent_at], [null, null])
  assert.ok(w.receipt_claimed_at && w.club_claimed_at)

  // The addresses work again.
  const [buyer, club] = [runnerEmail('odstap-ok'), runnerEmail('klub-ok')]
  await db().from('shop_withdrawals').update({ email: buyer }).eq('id', w.id).throwOnError()
  await setSettings(s.eventId, { contact_email: club })
  await age(w.id, 60)
  await triedAgo(w.id, 14)
  const { withdrawn_at: date } = (await statements(o.orderId))[0]
  await jobs()
  assert.deepEqual([await receipts(buyer), await toClub(club)], [[], []], 'not before 15 minutes')
  assert.deepEqual(receiptOf(await withdraw(o)), ['retry'])
  await triedAgo(w.id, 16)
  await jobs()
  await triedAgo(w.id, 16)
  await jobs()
  const [receipt, clubMail] = [await receipts(buyer), await toClub(club)]
  assert.deepEqual([receipt.length, clubMail.length], [1, 1])
  for (const m of [receipt[0], clubMail[0]]) assert.ok(m.text.includes(warsawDateTime(date)), 'the date of the statement, not of the e-mail')
  assert.equal((await statements(o.orderId))[0].withdrawn_at, date)
  assert.deepEqual(receiptOf(await withdraw(o)), ['sent'])
  assert.deepEqual(await mailAlerts(o.orderId), [])
})

test('SH-118 no answer from the sender: never „sent” until it is accepted; the job sends again, a second copy does no harm', async () => {
  const s = await shop({ contact: runnerEmail('noanswer') })
  const o = await bought(s)
  const email = runnerEmail('noanswer')
  assert.deepEqual(receiptOf(await withdraw(o, { email })), ['retry'])
  assert.deepEqual(receiptOf(await withdraw(o, { email })), ['retry'], 'a repeat reads no acceptance from the claim')
  assert.deepEqual([(await receipts(email)).length, (await toClub(s.contact)).length], [1, 1], 'a repeat sends nothing itself')
  const [w] = await statements(o.orderId)
  await triedAgo(w.id, 16)
  await jobs()
  assert.deepEqual([(await receipts(email)).length, (await toClub(s.contact)).length], [2, 2])
  assert.deepEqual(receiptOf(await withdraw(o)), ['sent'])

  // SendGrid's own timeout, as postToSendGrid throws it.
  await sql`update public.shop_withdrawals set receipt_claimed_at = null, receipt_sent_at = null where id = ${w.id}`
  const lost = () => Promise.reject(Object.assign(new Error('no answer'), { deliveryUnknown: true }))
  assert.equal(await sendWithdrawalMail(db(), w.id, 'receipt', { deliver: lost }), 'retry')
  assert.equal(await sendWithdrawalMail(db(), w.id, 'receipt'), 'retry', 'claimed already: nothing is sent')
  assert.equal((await receipts(email)).length, 2)
  assert.deepEqual(await mailAlerts(o.orderId), [])
})

test('SH-118 the function died between the claim and the send, or before the claim: the job sends both', async () => {
  const s = await shop()
  for (const claimed of [true, false]) {
    const o = await bought(s)
    await withdraw(o)
    const [w] = await statements(o.orderId)
    const club = (await toClub(s.contact)).length
    await notAccepted(w.id)
    if (!claimed) await sql`update public.shop_withdrawals set receipt_claimed_at = null, club_claimed_at = null where id = ${w.id}`
    assert.deepEqual(receiptOf(await withdraw(o)), ['retry'])
    await jobs()
    assert.equal((await receipts(o.email)).length, 1, 'not within 15 minutes')
    await age(w.id, 16)
    if (claimed) await triedAgo(w.id, 16)
    await jobs()
    assert.deepEqual([(await receipts(o.email)).length, (await toClub(s.contact)).length], [2, club + 1])
    assert.deepEqual(receiptOf(await withdraw(o)), ['sent'])
  }
})

test('SH-118 refused for good: alerted at once without a name or address, never sent again, and the buyer is told', async () => {
  const s = await shop({ contact: runnerEmail('refuse400') })
  const o = await bought(s)
  assert.deepEqual(receiptOf(await withdraw(o, { email: runnerEmail('refuse400') })), ['failed'])
  assert.deepEqual(receiptOf(await withdraw(o)), ['failed'])
  const [w] = await statements(o.orderId)
  const buyer = runnerEmail('odstap-ok')
  await db().from('shop_withdrawals').update({ email: buyer }).eq('id', w.id).throwOnError()
  await age(w.id, 60)
  await triedAgo(w.id, 60)
  await jobs()
  assert.deepEqual(await receipts(buyer), [])
  const alerts = await mailAlerts(o.orderId)
  assert.deepEqual(alerts.map((a) => a.payload.template).sort(), ['shop_withdrawal_club', 'shop_withdrawal_receipt'])
  assert.doesNotMatch(JSON.stringify(alerts), /Leśna|@/)
})

test('SH-118 given up 6 hours after the statement: one last try, one alert each; „retry” is said only until then', async () => {
  const s = await shop({ contact: runnerEmail('bounce') })
  const o = await bought(s)
  await withdraw(o, { email: runnerEmail('bounce') })
  const [w] = await statements(o.orderId)
  await age(w.id, 5 * 60 + 50)
  await triedAgo(w.id, 16)
  await jobs()
  assert.deepEqual(await mailAlerts(o.orderId), [], 'still trying')
  await age(w.id, 6 * 60 + 1)
  assert.deepEqual(receiptOf(await withdraw(o)), ['retry'], 'one more try is due')
  await triedAgo(w.id, 16)
  await jobs()
  assert.deepEqual(receiptOf(await withdraw(o)), ['failed'])
  await triedAgo(w.id, 16)
  await jobs()
  const alerts = await mailAlerts(o.orderId)
  assert.deepEqual(alerts.map((a) => a.payload.template).sort(), ['shop_withdrawal_club', 'shop_withdrawal_receipt'])
  assert.doesNotMatch(JSON.stringify(alerts), /Leśna|@/)
})

test('SH-118 a day after the statement nothing is sent or promised any more; an e-mail with no trace is given up, one alert each', async () => {
  const s = await shop()
  const o = await bought(s)
  await withdraw(o)
  const [w] = await statements(o.orderId)
  await notAccepted(w.id)
  const sent = async () => [(await receipts(o.email)).length, (await toClub(s.contact)).length]
  await triedAgo(w.id, 60)
  await age(w.id, 23 * 60 + 50)
  assert.deepEqual(receiptOf(await withdraw(o)), ['retry'])
  await jobs()
  assert.deepEqual(await sent(), [2, 2])
  assert.deepEqual(await mailAlerts(o.orderId), [])

  await notAccepted(w.id)
  await triedAgo(w.id, 60)
  await age(w.id, 24 * 60 + 1)
  assert.deepEqual(receiptOf(await withdraw(o)), ['failed'])
  // A run with no time left for any e-mail still gives them up.
  for (let i = 0; i < 2; i++) {
    const data = await runJobs(db(), null, { site: 'http://x', alertTo: 'x@x.example', budgetMs: 11_000 })
    assert.ok(data.deferred.includes('shop_withdrawal_mails'), JSON.stringify(data))
  }
  await jobs()
  assert.deepEqual(await sent(), [2, 2])
  const [after] = await statements(o.orderId)
  assert.ok(after.receipt_failed_at && after.club_failed_at, JSON.stringify(after))
  assert.deepEqual([after.receipt_sent_at, after.club_sent_at], [null, null])
  const alerts = await mailAlerts(o.orderId)
  assert.deepEqual(alerts.map((a) => a.payload.template).sort(), ['shop_withdrawal_club', 'shop_withdrawal_receipt'])
  assert.doesNotMatch(JSON.stringify(alerts), /Leśna|@/)
})

test('SH-118 a day after the statement: an accepted e-mail is left alone, and the receipt of an erased or retired address gives no alert', async () => {
  const s = await shop()
  const [accepted, erased, retired] = [await bought(s), await bought(s), await bought(s)]
  const gone = runnerEmail('odstap-konto')
  await withdraw(accepted)
  await withdraw(erased)
  await withdraw(retired, { email: gone })
  for (const o of [erased, retired]) await notAccepted((await statements(o.orderId))[0].id)
  await db().from('shop_withdrawals').update({ name: null, email: null }).eq('order_id', erased.orderId).throwOnError()
  assert.ifError((await retireEmail(db(), gone)).error)
  for (const o of [accepted, erased, retired]) await age((await statements(o.orderId))[0].id, 24 * 60 + 1)
  await jobs()
  const [kept] = await statements(accepted.orderId)
  assert.deepEqual([kept.receipt_failed_at, kept.club_failed_at, await mailAlerts(accepted.orderId)], [null, null, []])
  for (const o of [erased, retired]) {
    assert.deepEqual((await mailAlerts(o.orderId)).map((a) => a.payload.template), ['shop_withdrawal_club'])
  }
  assert.ok((await statements(retired.orderId))[0].receipt_failed_at)
})

test('SH-118 a refusal of our key, our account or a slow request is for now; any other 4xx is for good', async () => {
  const s = await shop()
  const o = await bought(s)
  await withdraw(o)
  const [w] = await statements(o.orderId)
  const refuse = (status, options) => sendWithdrawalMail(db(), w.id, 'receipt', {
    claimed: true, ...options, deliver: () => Promise.reject(Object.assign(new Error('refused'), { status })),
  })
  await notAccepted(w.id)
  for (const status of [401, 403, 408, 429, 500, 503]) assert.equal(await refuse(status), 'retry', String(status))
  assert.deepEqual(await mailAlerts(o.orderId), [])
  assert.equal(await refuse(401, { last: true }), 'failed', 'within the same 6 hours')
  assert.equal((await mailAlerts(o.orderId)).length, 1)
  for (const status of [400, 413]) {
    await sql`update public.shop_withdrawals set receipt_failed_at = null where id = ${w.id}`
    assert.equal(await refuse(status), 'failed', String(status))
  }
})

test('SH-118 the receipt of each statement has its own state; an address of a deleted account gets no re-send and no alert', async () => {
  const s = await shop()
  const o = await bought(s)
  await withdraw(o, { lineIds: [o.shirt] })
  const gone = runnerEmail('bounce')
  assert.deepEqual(receiptOf(await withdraw(o, { lineIds: [o.mug], email: gone })), ['retry'])
  assert.deepEqual(receiptOf(await withdraw(o)), ['sent', 'retry'])
  const w = (await statements(o.orderId)).find((x) => x.email === gone)
  assert.ifError((await retireEmail(db(), gone)).error)
  await triedAgo(w.id, 16)
  await jobs()
  assert.deepEqual(receiptOf(await withdraw(o)), ['sent', 'failed'])
  assert.deepEqual(await mailAlerts(o.orderId), [])
})

test('F-28 the list of retired addresses cannot be read: the receipt waits and goes out later; a day after the statement the operator is told', async () => {
  const s = await shop()
  const o = await bought(s)
  await withRetiredListUnreadable(async () => assert.deepEqual(receiptOf(await withdraw(o)), ['retry']))
  assert.deepEqual([(await receipts(o.email)).length, (await toClub(s.contact)).length], [0, 1], 'the club\'s e-mail does not depend on it')
  const [w] = await statements(o.orderId)
  await triedAgo(w.id, 16)
  await jobs()
  assert.equal((await receipts(o.email)).length, 1)
  assert.deepEqual(await mailAlerts(o.orderId), [])

  await notAccepted(w.id)
  await age(w.id, 24 * 60 + 1)
  await withRetiredListUnreadable(jobs)
  assert.deepEqual((await mailAlerts(o.orderId)).map((a) => a.payload.template).sort(), ['shop_withdrawal_club', 'shop_withdrawal_receipt'])
  assert.equal((await receipts(o.email)).length, 1)
})

/** The club's refund of a line, reserved and asked for at dpay; with an outcome, answered. → finish(outcome) */
async function refundInFlight(lineId, grosze, outcome = null) {
  const r = await rpc('reserve_organizer_refund', {
    p_line_id: lineId, p_grosze: grosze, p_actor: await profileFor(OWNER), p_request_key: crypto.randomUUID(), p_registration_id: null,
  })
  assert.ifError(r.error)
  const finish = async (p_outcome) => assert.ifError((await rpc('finish_organizer_refund', { p_refund_id: r.data.refundId, p_outcome })).error)
  if (outcome) await finish(outcome)
  return finish
}
const plain = (m) => m.text.replaceAll('\u00a0', ' ')

test('SH-145 a refund of a withdrawn product in flight or unconfirmed: the club\'s e-mail says so, and only of that product; the panel offers no second one', async () => {
  const s = await shop()
  const o = await bought(s)
  await refundInFlight(o.shirt, 2 * SHIRT)
  assert.equal((await withdraw(o)).status, 200)
  const text = plain((await toClub(s.contact))[0])
  assert.ok(text.includes('- Koszulka, M × 2: 160,00 zł. Zwrot 160,00 zł jest już w toku.\n- Kubek × 1: 35,00 zł\n'), text)
  assert.ok(text.includes('Do zwrotu zostaje 35,00 zł.'), text)
  const { body } = await callFn('list-event-registrations', owner, { eventId: s.eventId })
  const [listed] = body.shopOrders
  assert.equal(listed.status, 'refund_unconfirmed')
  assert.deepEqual(listed.lines.map((l) => l.amount - l.refunded), [0, MUG])

  const p = await bought(s)
  await refundInFlight(p.mug, 1000, 'unknown')
  await withdraw(p, { lineIds: [p.mug] })
  assert.ok(plain((await toClub(s.contact)).at(-1)).includes('- Kubek × 1: 35,00 zł. Zwrot 10,00 zł jest już w toku.\n'))
})

test('SH-145 the refund is answered before a lost e-mail goes out again: accepted is „już zwrócono”, refused is not named', async () => {
  const s = await shop()
  for (const [outcome, said] of [['accepted', 'Już zwrócono 70,00 zł.'], ['rejected', null]]) {
    const o = await bought(s)
    const before = (await toClub(s.contact)).length
    const finish = await refundInFlight(o.shirt, 7000)
    assert.equal((await withdraw(o, { lineIds: [o.shirt] })).status, 200)
    const [w] = await statements(o.orderId)
    await notAccepted(w.id)
    await finish(outcome)
    await triedAgo(w.id, 16)
    await jobs()
    const mails = await toClub(s.contact)
    assert.equal(mails.length, before + 2)
    const text = plain(mails.at(-1))
    assert.doesNotMatch(text, /w toku/)
    if (said) assert.ok(text.includes(said) && text.includes('Do zwrotu zostaje 90,00 zł.'), text)
    else assert.doesNotMatch(text, /zwrócono|Do zwrotu zostaje/)
  }
})

test('SH-119 from race day, in a closed race, with the shop off and the pickup gone: still accepted; the club settles directly', async () => {
  const s = await shop()
  const o = await bought(s)
  await setSettings(s.eventId, { event_date: warsawToday(new Date(Date.now() - 20 * 86_400_000)), state: 'closed' })
  await db().from('extras').update({ shop_enabled: false }).eq('event_id', s.eventId).throwOnError()
  await db().from('office_hours').delete().eq('event_id', s.eventId).throwOnError()
  const res = await fetchEdge(`${localEnv().functionsUrl}/withdraw-shop-order`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `leszy_session=${o.session.token}`, 'x-registration-money': 'off' },
    body: JSON.stringify({ orderId: o.orderId, lineIds: [o.shirt, o.mug], name: 'Ola Leśna', email: o.email }),
  })
  assert.equal(res.status, 200, await res.text())
  const [club] = await toClub(s.contact)
  assert.match(club.text, /rozlicz się z kupującym bezpośrednio/)
  assert.ok(!club.text.includes('Zwróć wpłatę'), club.text)
  assert.equal((await receipts(o.email)).length, 1)
})

test('SH-120 nobody but the service role reads or files a statement, and not even it edits or deletes one', async () => {
  const s = await shop()
  const o = await bought(s)
  await withdraw(o)
  const [w] = await statements(o.orderId)
  const anon = (await import('@supabase/supabase-js')).createClient(localEnv().url, localEnv().anonKey)
  for (const client of [anon, authenticatedClient()]) {
    assert.ok((await client.from('shop_withdrawals').select('*')).error)
    assert.ok((await client.rpc('file_shop_withdrawal', {
      p_order_id: o.orderId, p_profile_id: o.session.profileId, p_line_ids: [o.shirt], p_name: 'x', p_email: 'x@x.example',
    })).error)
    assert.ok((await client.rpc('claim_shop_withdrawal_mails', { p_mail: 'receipt', p_limit: 1 })).error)
  }
  for (const values of [{ withdrawn_at: '2020-01-01T00:00:00Z' }, { items: [] }, { order_id: crypto.randomUUID() }]) {
    assert.ok((await db().from('shop_withdrawals').update(values).eq('id', w.id)).error, JSON.stringify(values))
  }
  assert.ok((await db().from('shop_withdrawals').delete().eq('id', w.id)).error)
  assert.ok((await db().from('shop_withdrawals').insert({ order_id: o.orderId, items: w.items, name: 'x', email: 'x@x.example' })).error)
  assert.deepEqual(await statements(o.orderId), [w])
  const [{ rls }] = await sql`select relrowsecurity as rls from pg_class where oid = 'public.shop_withdrawals'::regclass`
  assert.equal(rls, true)
})

test('SH-121 export, the purges and account deletion: the statement is the buyer\'s, kept with a paid order, its name and address erased with the account', async () => {
  const s = await shop()
  const o = await bought(s)
  await withdraw(o, { lineIds: [o.mug] })
  const [w] = await statements(o.orderId)
  // Somebody else's statement whose receipt went to this person's address.
  const other = await bought(s)
  await withdraw(other, { email: o.email, name: 'Jan Inny' })

  const [theirStatement] = await statements(other.orderId)
  const everything = (await callFn('export-my-data', o.session, {})).body
  const exported = everything.orders.find((x) => x.id === o.orderId)
  assert.deepEqual(exported.shop.withdrawals, [{
    withdrawn_at: w.withdrawn_at, name: 'Ola Leśna', email: o.email, items: [{ name: 'Kubek', variant: 'Kubek', qty: 1, amount: MUG }],
  }])
  assert.ok(!JSON.stringify(everything).includes('Jan Inny') && !JSON.stringify(everything).includes(other.orderId))
  assert.deepEqual(everything.shop_withdrawal_receipts, [{ email: o.email, withdrawn_at: theirStatement.withdrawn_at }])
  // Whoever filed it has it on the order, with the address they typed.
  const filer = (await callFn('export-my-data', other.session, {})).body
  assert.deepEqual([filer.shop_withdrawal_receipts, filer.orders.find((x) => x.id === other.orderId).shop.withdrawals[0].email], [[], o.email])
  const strangers = (await callFn('export-my-data', await sessionFor(runnerEmail('obcy')), {})).body
  assert.ok(!JSON.stringify(strangers).includes(o.orderId))

  await setSettings(s.eventId, { event_date: warsawToday(new Date(Date.now() - 31 * 86_400_000)) })
  for (const fn of ['purge_expired_registrations', 'purge_registration_contact_data']) assert.ifError((await rpc(fn)).error)
  assert.deepEqual(await statements(o.orderId), [w], 'kept with the payment record')

  await db().from('shop_withdrawals').update({ receipt_sent_at: null, club_sent_at: null }).eq('id', w.id).throwOnError()
  await db().from('auth_codes').insert({
    email: o.email, code_hash: crypto.createHash('sha256').update('123456').digest('hex'),
    purpose: 'delete_account', expires_at: new Date(Date.now() + 600_000).toISOString(),
  }).throwOnError()
  assert.equal((await callFn('delete-my-account', o.session, { action: 'confirm', code: '123456' })).status, 200)
  const [erased] = await statements(o.orderId)
  assert.deepEqual(erased, { ...w, name: null, email: null, receipt_sent_at: null, club_sent_at: null })
  const [theirs] = await statements(other.orderId)
  assert.deepEqual([theirs.name, theirs.email], ['Jan Inny', null])
  assert.equal((await withdraw(o)).status, 401)

  // A lost e-mail to the club still goes out, naming nobody; none goes to the erased buyer.
  const [sentToBuyer, sentToClub] = [(await receipts(o.email)).length, (await toClub(s.contact)).length]
  await triedAgo(w.id, 16)
  await jobs()
  assert.equal((await receipts(o.email)).length, sentToBuyer)
  const club = await toClub(s.contact)
  assert.equal(club.length, sentToClub + 1)
  assert.ok(club.at(-1).text.includes('Usunięte konto') && !club.at(-1).text.includes(o.email), club.at(-1).text)
})

test('SH-122 the club\'s panel, the hand-out list and the exports mark the withdrawn products until they are refunded', async () => {
  const s = await shop()
  const o = await bought(s, { pay: paidShopAtDpay })
  await withdraw(o, { lineIds: [o.shirt] })
  const [w] = await statements(o.orderId)
  const list = async () => (await callFn('list-event-registrations', owner, { eventId: s.eventId })).body
  const [order] = (await list()).shopOrders
  assert.deepEqual(order.items.map((i) => [i.name, i.withdrawnAt && Date.parse(i.withdrawnAt)]), [['Koszulka', Date.parse(w.withdrawn_at)], ['Kubek', null]])
  assert.deepEqual([order.status, order.refundable], ['paid', true])
  assert.ok(!JSON.stringify(order).includes('@'))
  const handout = async (format) => (await callFn('export-event-registrations', owner, { eventId: s.eventId, kind: 'extras', format })).body.data
  const pdf = (await handout('pdf')).list
  assert.deepEqual(pdf.handout.map((i) => [i.extra, i.qty, i.withdrawnAt != null]), [['Koszulka', 2, true], ['Kubek', 1, false]])
  assert.deepEqual(pdf.totals.map((t) => [t.extra, t.count]), [['Kubek', 1]], 'nothing withdrawn is to be handed out')
  const { csv } = await handout('csv')
  assert.ok(csv.includes(`"nie wydawać: odstąpienie od umowy ${isoDay(warsawToday(new Date(w.withdrawn_at)))}"`), csv)

  const r = await callFn('organizer-refund', owner, { lineId: o.shirt, grosze: SHIRT, requestKey: crypto.randomUUID() })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const [mail] = (await messagesTo(o.email)).filter((m) => m.subject.startsWith('Zwrot '))
  assert.ok(!mail.text.includes('Do odbioru'), mail.text)
  assert.equal((await callFn('organizer-refund', owner, { lineId: o.shirt, grosze: SHIRT, requestKey: crypto.randomUUID() })).status, 200)
  assert.deepEqual((await handout('pdf')).list.handout.map((i) => i.extra), ['Kubek'])
})

test('SH-123 no other e-mail sends the buyer to collect withdrawn products', async () => {
  const s = await shop()
  const [all, part] = [await bought(s), await bought(s)]
  await withdraw(all)
  await withdraw(part, { lineIds: [part.shirt] })
  assert.equal(await sendOrderConfirmation(db(), all.orderId), false)
  assert.equal(await sendOrderConfirmation(db(), part.orderId), true)
  const confirmations = async (o) => (await messagesTo(o.email)).filter((m) => m.subject.startsWith('Odbiór na miejscu — '))
  assert.equal((await confirmations(all)).length, 0)
  const [mail] = await confirmations(part)
  assert.match(mail.text.replaceAll('\u00a0', ' '), /Koszulka, M × 2: 160,00 zł \(odstąpienie od umowy \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}\)/)

  for (const o of [all, part]) {
    await db().from('orders').update({ confirmation_sent_at: new Date(Date.now() - 30 * 60_000).toISOString() }).eq('id', o.orderId).throwOnError()
  }
  await setSettings(s.eventId, { place_details: 'Hala sportowa' })
  await jobs()
  const notices = async (o) => (await messagesTo(o.email)).filter((m) => m.subject.startsWith('Zmiana odbioru — ')).length
  assert.deepEqual([await notices(all), await notices(part)], [0, 1])
})
