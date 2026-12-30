// Extras shop („Sklepik”), task 6: „Zmiana odbioru — …” to the buyers of paid shop orders when the
// club changes the place, the hours or the race's date. claim_shop_pickup_notices and the job's
// shop_pickup_notices step, and the confirmation's stamp of the pickup it shows. LOCAL stack plus the
// e-mail capture. A claim covers every race, so the assertions are per order, never on the counts.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { localEnv, resetThrottle, sessionFor, withRetiredListUnreadable } from './helpers/stack.js'
import { fetchEdge } from './helpers/retiredWorkerRetry.js'
import { messagesTo, startCapture, tagsFor } from './helpers/emailCapture.js'
import { CAPTURE_PORT } from './helpers/emailCaptureServer.js'
import { acceptAgreement } from './helpers/registrationFixtures.js'
import { confirmOk, db, newTxn, one, orderOf, paidOrderOk, profileFor, rows, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import { buyShop, makeProduct, paidShop, pickupTicks, retick, shopEvent, shopWithAttempt, shownPickup } from './helpers/shop.js'
import { retireEmail } from '../../supabase/functions/_shared/deletedEmails.js'
import { warsawToday } from '../../supabase/functions/_shared/registration/dates.js'
import { loadOrderView, readOnce, sendOrderConfirmation } from '../../supabase/functions/_shared/registration/orderFlow.js'
import { runJobs } from '../../supabase/functions/_shared/registration/jobsRun.js'

const JOBS_SECRET = readFileSync(new URL('./functions.env', import.meta.url), 'utf8')
  .match(/^REGISTRATION_JOBS_SECRET=(.*)$/m)?.[1]?.trim()
const OWNER = 'owner@zatyrani-test.local'
const SHIRT = 8000
const MINUTE = 60_000
const ago = (minutes) => new Date(Date.now() - minutes * MINUTE).toISOString()

let owner, stopCapture
before(async () => {
  // SH-63 sends a confirmation from this process, to the same e-mail capture as the functions.
  globalThis.Deno = { env: { get: (k) => (k === 'EMAIL_CAPTURE_URL' ? `http://127.0.0.1:${CAPTURE_PORT}/send` : undefined) } }
  stopCapture = await startCapture()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor(OWNER)
})
after(async () => { if (stopCapture) await stopCapture() })

const setOrder = async (id, values) => assert.ifError((await db().from('orders').update(values).eq('id', id)).error)
const movePlace = (event, place) => setSettings(event.eventId, { place_details: place })
async function setHours(event, from, to) {
  const { date } = (await shownPickup(event.eventId)).hours[0]
  const at = (time) => new Date(`${date}T${time}:00Z`).toISOString()
  assert.ifError((await db().from('office_hours').update({ starts_at: at(from), ends_at: at(to) }).eq('event_id', event.eventId)).error)
}
async function shop() {
  const event = await shopEvent(owner, { placeDetails: 'Polana Leśna' })
  const { variants: { M } } = await makeProduct(event, { name: 'Koszulka', price: SHIRT, variants: [['M', 20]] })
  return { event, M }
}
/** A paid order whose confirmation went out long ago → { orderId, email, ticked }. */
async function buyer({ event, M }, tag = 'pickup', qty = 1) {
  const email = runnerEmail(tag)
  const ticked = await shownPickup(event.eventId)
  const { orderId } = await paidShop(event, { email, items: [{ variantId: M.id, qty }] })
  await setOrder(orderId, { confirmation_sent_at: ago(30) })
  return { orderId, email, ticked }
}
async function refundAll(orderId, grosze) {
  const [line] = await rows('order_lines', { order_id: orderId })
  const r = await rpc('reserve_organizer_refund', {
    p_line_id: line.id, p_grosze: grosze, p_actor: await profileFor(OWNER), p_request_key: crypto.randomUUID(), p_registration_id: null,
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
  assert.ok(!data.deferred.includes('shop_pickup_notices'), JSON.stringify(data))
  return data
}
/** The buyer's „Zmiana odbioru” e-mails, oldest first. The job answers after it sent them. */
const notices = async (email) => (await messagesTo(email)).filter((m) => m.subject.startsWith('Zmiana odbioru — '))
const claim = async () => {
  const r = await rpc('claim_shop_pickup_notices', { p_limit: 1000 })
  assert.ifError(r.error)
  return r.data
}
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 1440 * MINUTE).toISOString().slice(0, 10)
const dmy = (iso) => iso.split('-').reverse().join('.')

test('SH-57 a changed place, changed hours and a changed race date each send one e-mail with the old and the new pickup', async () => {
  const s = await shop()
  const b = await buyer(s)
  await jobs()
  assert.equal((await notices(b.email)).length, 0, 'nothing changed yet')

  let told = b.ticked
  const changes = [
    [() => movePlace(s.event, 'Hala sportowa'), (p) => p.place],
    [() => setHours(s.event, '08:00', '09:30'), (p) => `${p.hours[0].from}–${p.hours[0].to}`],
    [() => setSettings(s.event.eventId, { event_date: addDays(told.date, 1) }), (p) => dmy(p.date)],
  ]
  for (const [i, [change, shown]] of changes.entries()) {
    await change()
    const now = await shownPickup(s.event.eventId)
    assert.notEqual(shown(now), shown(told))
    await jobs()
    await jobs()
    const sent = await notices(b.email)
    assert.equal(sent.length, i + 1, 'once per change')
    const mail = sent.at(-1)
    for (const body of [mail.text, mail.html]) {
      assert.ok(body.includes(shown(now)) && body.includes(shown(told)), body)
      assert.ok(body.indexOf(shown(now)) < body.indexOf(shown(told)), 'the new one first')
      assert.ok(body.includes(`/zamowienie/${b.orderId}`))
    }
    assert.equal(tagsFor(mail, b.email).kind, 'shop_pickup_changed')
    const o = await orderOf(b.orderId)
    assert.deepEqual(o.pickup_told, now)
    assert.ok(o.pickup_notice_sent_at)
    told = now
  }
})

test('SH-58 two quick changes send one e-mail with the last value; a change taken back sends nothing unless it was told', async () => {
  const s = await shop()
  const b = await buyer(s)
  const before = (await one('registration_settings', { event_id: s.event.eventId })).place_details
  await movePlace(s.event, 'Szkoła')
  await movePlace(s.event, before)
  await jobs()
  assert.equal((await notices(b.email)).length, 0, 'back at what the buyer ticked')

  await movePlace(s.event, 'Szkoła')
  await movePlace(s.event, 'Hala sportowa')
  await jobs()
  const [mail, more] = await notices(b.email)
  assert.equal(more, undefined)
  assert.ok(mail.text.includes('Hala sportowa') && !mail.text.includes('Szkoła'), mail.text)

  await movePlace(s.event, before)
  await jobs()
  const sent = await notices(b.email)
  assert.equal(sent.length, 2, 'the buyer was sent to the hall, so the way back is told too')
  assert.ok(sent[1].text.indexOf('Hala sportowa') > sent[1].text.indexOf(b.ticked.place), sent[1].text)
})

test('SH-59 only buyers with something left to collect: no runner, no unpaid, refunded, erased or retired buyer', async () => {
  const s = await shop()
  const part = await buyer(s, 'pickup-part', 2)
  const full = await buyer(s, 'pickup-full')
  const erased = await buyer(s, 'pickup-erased')
  const retired = await buyer(s, 'pickup-retired')
  await refundAll(part.orderId, SHIRT)
  await refundAll(full.orderId, SHIRT)
  await setOrder(erased.orderId, { buyer_email: null })
  await retireEmail(db(), retired.email)
  const unpaid = runnerEmail('pickup-unpaid')
  const pending = await buyShop(s.event, { email: unpaid, items: [{ variantId: s.M.id, qty: 1 }] })
  const runner = await paidOrderOk(s.event)
  const runnerOrder = await orderOf(runner.orderId)

  await movePlace(s.event, 'Hala sportowa')
  await jobs()
  assert.equal((await notices(part.email)).length, 1, 'one of two pieces still waits')
  for (const email of [full.email, erased.email, retired.email, unpaid, runnerOrder.buyer_email]) {
    assert.equal((await notices(email)).length, 0, email)
  }
  for (const id of [full.orderId, erased.orderId, pending.orderId, runner.orderId]) {
    assert.equal((await orderOf(id)).pickup_notice_sent_at, null)
  }
  for (const id of [erased.orderId, retired.orderId]) {
    assert.deepEqual((await rows('operator_alerts', { order_id: id })).filter((a) => /email/.test(a.kind)), [])
  }
})

test('F-28 the list of retired addresses cannot be read: no „Zmiana odbioru”, an alert for the operator', async () => {
  const s = await shop()
  const b = await buyer(s, 'pickup-unread')
  await movePlace(s.event, 'Hala sportowa')
  await withRetiredListUnreadable(jobs)
  assert.deepEqual(await notices(b.email), [])
  assert.deepEqual((await rows('operator_alerts', { order_id: b.orderId })).map((a) => [a.kind, a.payload.template]), [['email_failed', 'shop_pickup_changed']])
})

test('SH-60 up to the end of race day by the current date, in a published or a closed race', async () => {
  const today = warsawToday()
  const s = await shop()
  const b = await buyer(s)
  const claimed = async () => (await claim()).some((r) => r.order_id === b.orderId)
  await setSettings(s.event.eventId, { event_date: addDays(today, -1), place_details: 'Hala sportowa' })
  assert.equal(await claimed(), false, 'the race is over')
  await setSettings(s.event.eventId, { event_date: today })
  assert.equal(await claimed(), true, 'race day')
  await setSettings(s.event.eventId, { event_date: addDays(today, 40), state: 'closed' })
  assert.equal(await claimed(), true, 'moved to a later day, and closed')
  assert.equal(await claimed(), false, 'told')
})

test('SH-61 a removed pickup sends nothing until there is a new one', async () => {
  const s = await shop()
  const b = await buyer(s)
  const { date, from, to } = b.ticked.hours[0]
  assert.ifError((await db().from('office_hours').delete().eq('event_id', s.event.eventId)).error)
  assert.equal(await shownPickup(s.event.eventId), null)
  await jobs()
  assert.equal((await notices(b.email)).length, 0)
  assert.equal((await orderOf(b.orderId)).pickup_told, null)

  assert.ifError((await db().from('office_hours').insert({
    event_id: s.event.eventId, starts_at: `${date}T06:00:00Z`, ends_at: `${date}T07:00:00Z`,
  })).error)
  await jobs()
  const [mail] = await notices(b.email)
  const now = (await shownPickup(s.event.eventId)).hours[0]
  assert.ok(mail.text.includes(`${now.from}–${now.to}`) && mail.text.includes(`${from}–${to}`), mail.text)
})

test('SH-62 a failed send is alerted once and never repeated', async () => {
  const s = await shop()
  const b = await buyer(s, 'bounce')
  await movePlace(s.event, 'Hala sportowa')
  await jobs()
  await jobs()
  const alerts = await rows('operator_alerts', { order_id: b.orderId })
  assert.deepEqual(alerts.map((a) => [a.kind, a.payload.template]), [['email_failed', 'shop_pickup_changed']])
  assert.ok(!JSON.stringify(alerts[0].payload).includes(b.email))
  assert.deepEqual((await orderOf(b.orderId)).pickup_told, await shownPickup(s.event.eventId), 'the claim is kept')
})

test('SH-63 the confirmation tells a change made between the tick and the payment, and it is not told again', async () => {
  const s = await shop()
  const email = runnerEmail('pickup-late')
  const { orderId } = await paidShop(s.event, { email, items: [{ variantId: s.M.id, qty: 1 }] })
  await movePlace(s.event, 'Hala sportowa')
  await jobs()
  assert.equal((await notices(email)).length, 0, 'the confirmation has not gone out: it will show the new place')

  await setOrder(orderId, { paid_at: ago(11) })
  await jobs()
  const confirmations = (await messagesTo(email)).filter((m) => m.subject.startsWith('Odbiór na miejscu — '))
  assert.equal(confirmations.length, 1)
  assert.ok(confirmations[0].text.includes('Hala sportowa'), confirmations[0].text)
  const o = await orderOf(orderId)
  assert.deepEqual(o.pickup_told, await shownPickup(s.event.eventId))
  assert.equal(o.pickup_notice_sent_at, null)

  await setOrder(orderId, { confirmation_sent_at: ago(30) })
  await jobs()
  assert.equal((await notices(email)).length, 0)
  await movePlace(s.event, 'Szkoła')
  await jobs()
  assert.equal((await notices(email)).length, 1)
})

const CHANGED = 'Od złożenia zamówienia zmieniło się miejsce lub czas odbioru.'
const confirmationOf = async (email) => {
  const sent = (await messagesTo(email)).filter((m) => m.subject.startsWith('Odbiór na miejscu — '))
  assert.equal(sent.length, 1)
  return sent[0]
}

test('SH-140 a payment open at dpay when the pickup changes is honoured; the confirmation names the new pickup and says it changed', async () => {
  const s = await shop()
  const items = [{ variantId: s.M.id, qty: 1 }]
  const [email, same] = [runnerEmail('pickup-open'), runnerEmail('pickup-same')]
  const open = await shopWithAttempt(s.event, { email, items })
  const unchanged = await paidShop(s.event, { email: same, items })
  assert.equal(await sendOrderConfirmation(db(), unchanged.orderId), true)
  await movePlace(s.event, 'Hala sportowa')
  assert.equal((await confirmOk(open.orderId, open.txn, open.total)).outcome, 'shop_paid')
  assert.equal(await sendOrderConfirmation(db(), open.orderId), true)

  const mail = await confirmationOf(email)
  for (const body of [mail.text, mail.html]) assert.ok(body.includes(CHANGED) && body.includes('Hala sportowa') && !body.includes('Polana Leśna'), body)
  const quiet = await confirmationOf(same)
  for (const body of [quiet.text, quiet.html]) assert.ok(!body.includes(CHANGED), body)
  await setOrder(open.orderId, { confirmation_sent_at: ago(30) })
  await jobs()
  assert.equal((await notices(email)).length, 0, 'told already')
})

test('SH-140 ticked again before the payment: the newest tick is what the buyer knows, for the confirmation and for the notice', async () => {
  const s = await shop()
  const [email, lost] = [runnerEmail('pickup-two'), runnerEmail('pickup-two-lost')]
  const buy = async (to) => {
    const o = await buyShop(s.event, { email: to, items: [{ variantId: s.M.id, qty: 1 }] })
    return { ...o, txn: newTxn() }
  }
  const [a, b] = [await buy(email), await buy(lost)]
  await movePlace(s.event, 'Hala sportowa')
  const second = await shownPickup(s.event.eventId)
  for (const o of [a, b]) {
    assert.ifError((await rpc('add_payment_attempt', { p_order_id: o.orderId, p_txn: o.txn, p_grosze: o.total, p_tick: await retick(s.event.eventId) })).error)
    assert.equal((await pickupTicks(o.orderId)).length, 2)
    assert.equal((await confirmOk(o.orderId, o.txn, o.total)).outcome, 'shop_paid')
  }
  assert.equal(await sendOrderConfirmation(db(), a.orderId), true)
  const mail = await confirmationOf(email)
  assert.ok(mail.text.includes('Hala sportowa') && !mail.text.includes(CHANGED), mail.text)

  // A confirmation that never told anything: one row, from the newest tick, and none while it is current.
  await setOrder(b.orderId, { confirmation_sent_at: ago(30) })
  const mine = async () => (await claim()).filter((r) => r.order_id === b.orderId)
  assert.deepEqual(await mine(), [])
  await movePlace(s.event, 'Szkoła')
  assert.deepEqual((await mine()).map((r) => [r.before, r.after]), [[second, await shownPickup(s.event.eventId)]])
})

test('SH-63 a change while the confirmation is being sent is told by the next notice', async () => {
  const s = await shop()
  const email = runnerEmail('pickup-race')
  const { orderId } = await paidShop(s.event, { email, items: [{ variantId: s.M.id, qty: 1 }] })
  const shown = await shownPickup(s.event.eventId)
  // The club saves the new place just after the confirmation read the old one.
  const admin = db()
  const racing = new Proxy(admin, {
    get(target, key) {
      if (key !== 'rpc') return typeof target[key] === 'function' ? target[key].bind(target) : target[key]
      return async (fn, args) => {
        const r = await target.rpc(fn, args)
        if (fn === 'registration_raw') await movePlace(s.event, 'Hala sportowa')
        return r
      }
    },
  })
  assert.equal(await sendOrderConfirmation(racing, orderId), true)
  assert.deepEqual((await orderOf(orderId)).pickup_told, shown, 'what the e-mail shows, not what is stored now')

  await setOrder(orderId, { confirmation_sent_at: ago(30) })
  const [row] = (await claim()).filter((r) => r.order_id === orderId)
  assert.deepEqual([row.before, row.after], [shown, await shownPickup(s.event.eventId)])
})

test('SH-109 the pickup is removed before the confirmation goes out, at once or re-sent by the job: it says whom to ask; a new pickup is told', async () => {
  const s = await shop()
  const buy = async (tag) => {
    const email = runnerEmail(tag)
    const { orderId } = await paidShop(s.event, { email, items: [{ variantId: s.M.id, qty: 1 }] })
    return { orderId, email }
  }
  const atOnce = await buy('pickup-gone')
  const resent = await buy('pickup-gone-job')
  const ticked = await shownPickup(s.event.eventId)
  const { date } = ticked.hours[0]
  assert.ifError((await db().from('office_hours').delete().eq('event_id', s.event.eventId)).error)

  assert.equal(await sendOrderConfirmation(db(), atOnce.orderId), true)
  await setOrder(resent.orderId, { paid_at: ago(11) })
  await jobs()
  for (const b of [atOnce, resent]) {
    const sent = (await messagesTo(b.email)).filter((m) => m.subject.startsWith('Odbiór na miejscu — '))
    assert.equal(sent.length, 1)
    for (const body of [sent[0].text, sent[0].html]) {
      assert.ok(body.includes('Zapytaj organizatora o miejsce i godziny odbioru.') && body.includes('zapisy@klub.example'), body)
      assert.ok(!body.includes('Polana Leśna') && !body.includes(ticked.hours[0].from), body)
    }
    assert.deepEqual((await orderOf(b.orderId)).pickup_told, ticked, 'the last known one')
    await setOrder(b.orderId, { confirmation_sent_at: ago(30) })
  }

  assert.ifError((await db().from('office_hours').insert({
    event_id: s.event.eventId, starts_at: `${date}T06:00:00Z`, ends_at: `${date}T07:00:00Z`,
  })).error)
  await jobs()
  for (const b of [atOnce, resent]) assert.equal((await notices(b.email)).length, 1)
})

/** A claimed confirmation sent through a stubbed SendGrid: `status`, or a broken connection for null. Nothing leaves. */
async function confirmThrough(status, orderId) {
  const { Deno: deno, fetch: realFetch } = globalThis
  globalThis.Deno = { env: { get: (k) => (k === 'SENDGRID_API_KEY' ? 'test-key' : undefined) } }
  globalThis.fetch = (url, init) => {
    if (!String(url?.url ?? url).startsWith('https://api.sendgrid.com/')) return realFetch(url, init)
    return status ? Promise.resolve(new Response('', { status })) : Promise.reject(new TypeError('connection reset'))
  }
  try { return await sendOrderConfirmation(db(), orderId, { claimed: true }) } finally { Object.assign(globalThis, { Deno: deno, fetch: realFetch }) }
}

test('SH-80 a confirmation that certainly failed leaves the change to the notice; one that may have arrived does not', async () => {
  const s = await shop()
  const buy = async (tag) => {
    const email = runnerEmail(tag)
    const { orderId } = await paidShop(s.event, { email, items: [{ variantId: s.M.id, qty: 1 }] })
    await setOrder(orderId, { confirmation_sent_at: ago(0) })
    return { orderId, email }
  }
  const refused = await buy('pickup-refused')
  const lost = await buy('pickup-lost')
  const retried = await buy('pickup-retried')
  await movePlace(s.event, 'Hala sportowa')
  const now = await shownPickup(s.event.eventId)

  assert.equal(await confirmThrough(400, refused.orderId), false)
  assert.equal((await orderOf(refused.orderId)).pickup_told, null, 'as before: the tick')
  // Refused for now, then for good: the second failure must not put back the first one's stamp.
  assert.equal(await confirmThrough(503, retried.orderId), false)
  assert.equal((await orderOf(retried.orderId)).confirmation_sent_at, null, 'the claim is given back')
  assert.equal(await confirmThrough(400, retried.orderId), false)
  assert.equal((await orderOf(retried.orderId)).pickup_told, null)
  assert.equal(await confirmThrough(null, lost.orderId), false)
  assert.deepEqual((await orderOf(lost.orderId)).pickup_told, now, 'SendGrid may have sent it')

  for (const o of [refused, lost, retried]) await setOrder(o.orderId, { confirmation_sent_at: ago(30) })
  await jobs()
  assert.deepEqual([(await notices(refused.email)).length, (await notices(retried.email)).length, (await notices(lost.email)).length], [1, 1, 0])
})

test('SH-134 a run sends the refund e-mails before the pickup notices, so many notices never hold a refund back', async () => {
  const calls = []
  const nothing = { data: [], error: null, count: 0 }
  const query = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? (ok) => ok(nothing) : () => query), apply: () => query })
  const admin = {
    from: (table) => { calls.push(table); return query },
    rpc: (fn) => { calls.push(fn); return query },
  }
  // Without dpay settings only the refund_emails step reads `refunds`.
  await runJobs(admin, null, { site: 'http://x', alertTo: 'x@x.example', budgetMs: 100_000 })
  const [refunds, notices] = ['refunds', 'claim_shop_pickup_notices'].map((c) => calls.indexOf(c))
  assert.ok(refunds >= 0 && notices > refunds, JSON.stringify(calls))
})

test('SH-80 a run that stops at its cap of 200 notices reports the step as deferred', async () => {
  let batches = 0
  // Every other step finds nothing; the claim never runs dry. The orders are unknown, so nothing is sent.
  const nothing = { data: [], error: null, count: 0 }
  const query = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? (ok) => ok(nothing) : () => query), apply: () => query })
  const admin = {
    from: () => query,
    rpc: (fn) => {
      if (fn !== 'claim_shop_pickup_notices') return query
      batches += 1
      return Promise.resolve({ data: Array.from({ length: 5 }, () => ({ order_id: crypto.randomUUID(), before: null, after: null })), error: null })
    },
  }
  const data = await runJobs(admin, null, { site: 'http://x', alertTo: 'x@x.example', budgetMs: 100_000 })
  assert.equal(batches, 40)
  assert.ok(data.deferred.includes('shop_pickup_notices'), JSON.stringify(data))
})

test('SH-64 overlapping runs claim an order once; only the service role may claim', async () => {
  const s = await shop()
  const ids = []
  for (let i = 0; i < 4; i++) ids.push((await buyer(s)).orderId)
  await movePlace(s.event, 'Hala sportowa')
  const claimed = (await Promise.all(Array.from({ length: 6 }, claim))).flat().map((r) => r.order_id).filter((id) => ids.includes(id))
  assert.deepEqual(claimed.sort(), ids.sort())

  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  try {
    const grants = await sql`
      select r.rolname, has_function_privilege(r.rolname, 'public.claim_shop_pickup_notices(integer)', 'execute') as ok
        from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') order by 1`
    assert.deepEqual(grants.map((g) => g.ok), [false, false, true])
  } finally { await sql.end() }
})

test('SH-56 several shop orders of a race read its data once, with the same result', async () => {
  const s = await shop()
  const ids = [(await buyer(s)).orderId, (await buyer(s)).orderId]
  const alone = await Promise.all(ids.map((id) => loadOrderView(db(), id)))
  const admin = db()
  const reads = []
  const counting = {
    from: (table) => { reads.push(table); return admin.from(table) },
    rpc: (fn, args) => { reads.push(fn); return admin.rpc(fn, args) },
  }
  const once = readOnce()
  assert.deepEqual(await Promise.all(ids.map((id) => loadOrderView(counting, id, { once }))), alone)
  for (const shared of ['registration_settings', 'clubs', 'registration_raw']) {
    assert.equal(reads.filter((r) => r === shared).length, 1, shared)
  }
})
