// Plan 3, task 7: the payment window jobs (P-36…P-39h in docs/registration/scenario-matrix.md),
// and task 11's heartbeats the registration-watchdog function reads (P-55; the watchdog itself: watchdog.test.js).
//   pg_cron: expire_orders and release_orphan_orders every 5 min, registration-jobs every 15 min
//            (pg_net → the function, both Vault secrets), purge_expired_registrations daily.
//   registration-jobs: dpay check before expiry (M6), reminders, „Zgłoszenie wygasło”, lost
//            confirmations (P3-R10), refund retries after 406, never-sent refunds (P3-R10),
//            the operator alert digest.
// LOCAL stack plus the mocked dpay. Never real dpay, never production. Every event and address is
// random, and the job is drained before the tests, so a stack holding earlier data still passes.
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import postgres from 'postgres'
import { admin, localEnv, resetThrottle, sessionFor, EDGE_PROXY, waitForRest } from './helpers/stack.js'
import { messagesTo, startCapture, tagsFor } from './helpers/emailCapture.js'
import { CAPTURE_PORT } from './helpers/emailCaptureServer.js'
import { acceptAgreement, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { dpayMode, dpayRefunds, dpayReset, payMock, startDpayMock } from './helpers/dpayControl.js'
import { DPAY_MOCK_PORT } from './helpers/dpayMock.js'
import {
  attemptFor, competitionOf, confirm, confirmOk, consentIds, db, expireNow, orderOf, orderOk, paidOrderOk, profileFor, registrationsOf,
  rows, rpc, runnerEmail, totalFor,
} from './helpers/orders.js'
import { adult, orderGroupOk } from './helpers/groups.js'
import { dpayConfig, refundTransaction } from '../../supabase/functions/_shared/dpay.js'
import { raiseAlert, settleConfirmOutcome } from '../../supabase/functions/_shared/registration/orderFlow.js'
import { jobsSettings, runJobsAndBeat } from '../../supabase/functions/_shared/registration/jobsRun.js'

const OPERATOR = 'operator@leszy.test' // PIPELINE_ALERT_EMAIL in functions.env
const BIEG = (capacity) => [{ name: 'Bieg 9 km', discipline: 'run', distanceLabel: '9 km', startTime: '10:00', capacity }]
const HOUR = 3_600_000
const MIN = 60_000

// The value the local functions run with (functions.env), and the Vault seeds the same one.
const JOBS_SECRET = readFileSync(new URL('./functions.env', import.meta.url), 'utf8')
  .match(/^REGISTRATION_JOBS_SECRET=(.*)$/m)?.[1]?.trim()

// The same mock dpay the functions use, reached from the host.
const nodeCfg = () => dpayConfig({
  DPAY_SERVICE: 'mock-service', DPAY_SECRET: 'mock-secret',
  DPAY_API_BASE: `http://127.0.0.1:${DPAY_MOCK_PORT}`, DPAY_PANEL_BASE: `http://127.0.0.1:${DPAY_MOCK_PORT}`,
  DPAY_IPN_URL: `${localEnv().url}/functions/v1/dpay-ipn`, PUBLIC_SITE_URL: 'http://localhost:5173',
})

let owner, stopCapture, stopMock
before(async () => {
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
  await drain()
})
after(async () => {
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})
beforeEach(async () => { await dpayReset() })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ago = (ms) => new Date(Date.now() - ms).toISOString()
const paidEvent = (capacity = 50, paymentWindowHours = 168) =>
  createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': 6000 }, competitions: BIEG(capacity), paymentWindowHours })

async function jobs({ secret = JOBS_SECRET, method = 'POST', headers, body: payload = {} } = {}) {
  const res = await fetch(`${localEnv().functionsUrl}/registration-jobs`, {
    method,
    headers: headers ?? { 'content-type': 'application/json', ...(secret === null ? {} : { 'x-jobs-secret': secret }) },
    body: method === 'POST' ? JSON.stringify(payload) : undefined,
  })
  const text = await res.text()
  let body
  try { body = JSON.parse(text) } catch { body = { raw: text } }
  return { status: res.status, body }
}

/** order-status as the buyer (the order page's read). */
async function callStatus(session, orderId) {
  const res = await fetch(`${localEnv().functionsUrl}/order-status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...EDGE_PROXY, cookie: session.cookie },
    body: JSON.stringify({ orderId }),
  })
  return { status: res.status, body: await res.json() }
}

async function jobsOk() {
  const r = await jobs()
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body.data
}

const CLAIMED = ['reminders', 'expiredNotices', 'confirmationsResent', 'refundRetries', 'refundEmails', 'alertsEmailed']
// Runs the job until a run claims nothing, so the backlog of earlier test runs is gone.
async function drain() {
  for (let i = 0; i < 80; i++) {
    const data = await jobsOk()
    if (CLAIMED.every((k) => !data[k])) return
  }
  throw new Error('registration-jobs never drained')
}

async function setOrder(orderId, values) {
  const { error } = await db().from('orders').update(values).eq('id', orderId)
  if (error) throw error
}

const subjects = (msgs) => msgs.map((m) => m.subject.split(' — ')[0]).sort()

async function waitForMail(email, n = 1) {
  for (let i = 0; i < 30; i++) {
    const msgs = await messagesTo(email)
    if (msgs.length >= n) return msgs
    await sleep(200)
  }
  return messagesTo(email)
}

async function call(fn, body, session) {
  const res = await fetch(`${localEnv().functionsUrl}/${fn}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', ...EDGE_PROXY, 'x-forwarded-for': `198.51.100.${crypto.randomInt(1, 255)}`,
      ...(session ? { cookie: session.cookie } : {}),
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json }
}

/** A pending order through create-order (a real mock transaction) → { event, email, runner, orderId, txn }. */
async function pendingOrder({ event, tag = 'job' } = {}) {
  const ev = event ?? await paidEvent()
  const email = runnerEmail(tag)
  const runner = await sessionFor(email)
  const r = await call('create-order', {
    categoryId: ev.categoryIds[0],
    person: { firstName: 'Ola', lastName: 'Leśna', birthDate: '1990-05-01', gender: 'K', email, phone: '600100200' },
    acceptedConsentIds: await consentIds(ev.eventId),
    serviceRegulamin: true,
    displayedTotal: totalFor(6000, 1, false),
  }, runner)
  assert.equal(r.status, 201, JSON.stringify(r.body))
  const { orderId } = r.body.data
  const [attempt] = await rows('payment_attempts', { order_id: orderId })
  return { event: ev, email, runner, orderId, txn: attempt.dpay_transaction_id }
}

/**
 * A paid order whose second paid transaction was recorded for refund by confirm_order but never
 * sent to dpay (the IPN never reached us: dropIpn) → { orderId, email, refund, outcome, second }.
 */
async function recordedDoubleRefund(tag) {
  const { orderId, runner, email } = await pendingOrder({ tag })
  assert.equal((await call('pay-order', { orderId }, runner)).status, 200)
  await dpayMode({ dropIpn: true })
  const { data: attempts, error } = await db().from('payment_attempts').select('dpay_transaction_id')
    .eq('order_id', orderId).order('created_at')
  assert.ifError(error)
  const [first, second] = attempts.map((a) => ({ id: a.dpay_transaction_id }))
  await payMock(first.id, 'paid')
  await payMock(second.id, 'paid')
  const total = (await orderOf(orderId)).total
  assert.equal((await confirmOk(orderId, first.id, total)).outcome, 'confirmed')
  const outcome = await confirmOk(orderId, second.id, total)
  assert.equal(outcome.outcome, 'double_payment')
  const [refund] = await rows('refunds', { order_id: orderId })
  return { orderId, email, refund, outcome, second }
}

const alertsOf = async (orderId) => (await rows('operator_alerts', { order_id: orderId })).map((a) => a.kind).sort()

// ---------------------------------------------------------------- P-36 schedules

test('P-36 cron.job holds the expiry, orphan release, jobs call and purge with their schedules (where pg_cron is installed)', async (t) => {
  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  try {
    const [has] = await sql`select to_regclass('cron.job') as t`
    if (!has.t) return t.skip('no cron.job on this stack')
    const jobsRows = await sql`select jobname, schedule, command, active from cron.job where jobname like 'registration-%' order by jobname`
    const byName = Object.fromEntries(jobsRows.map((j) => [j.jobname, j]))
    assert.equal(byName['registration-expire-orders']?.schedule, '*/5 * * * *')
    assert.match(byName['registration-expire-orders'].command, /public\.expire_orders\(\)/)
    assert.match(byName['registration-expire-orders'].command, /registration_job_heartbeat\('registration-expire-orders'\)/)
    assert.equal(byName['registration-release-orphan-orders']?.schedule, '2-59/5 * * * *')
    assert.match(byName['registration-release-orphan-orders'].command, /public\.release_orphan_orders\(\)/)
    assert.equal(byName['registration-jobs']?.schedule, '*/15 * * * *')
    assert.match(byName['registration-jobs'].command, /net\.http_post/)
    assert.match(byName['registration-jobs'].command, /registration_jobs_url/)
    assert.match(byName['registration-jobs'].command, /registration_jobs_secret/)
    assert.match(byName['registration-jobs'].command, /x-jobs-secret/)
    assert.equal(byName['registration-purge-expired']?.schedule, '45 1 * * *')
    assert.match(byName['registration-purge-expired'].command, /public\.purge_expired_registrations\(\)/)
    // cron.schedule by name replaces: each job exactly once.
    assert.equal(jobsRows.filter((j) => j.jobname === 'registration-jobs').length, 1)
    // seed.sql deactivates them on a test stack (production keeps them active).
    const flags = await sql`select jobname, active from cron.job where jobname like 'registration-%'`
    assert.ok(flags.every((j) => j.active === false), JSON.stringify(flags))
  } finally {
    await sql.end({ timeout: 1 })
  }
})

test('P-36 the registration-jobs cron command, run by hand, reaches the function through pg_net and the Vault secrets', async (t) => {
  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  try {
    const [has] = await sql`select to_regclass('cron.job') as t`
    if (!has.t) return t.skip('no cron.job on this stack')
    const [job] = await sql`select command from cron.job where jobname = 'registration-jobs'`
    assert.ok(job, 'the job exists')
    const [{ id }] = await sql.unsafe(job.command.trim().replace(/;?\s*$/, '').replace(/^select\s+/i, 'select ') + ' as id')
    let response
    for (let i = 0; i < 120 && !response; i++) {
      const [row] = await sql`select status_code, content from net._http_response where id = ${id}`
      if (row?.status_code) response = row
      else await sleep(500)
    }
    assert.ok(response, 'pg_net got an answer')
    assert.equal(response.status_code, 200, response.content)
    assert.ok('reminders' in JSON.parse(response.content).data)
  } finally {
    await sql.end({ timeout: 1 })
  }
})

// ---------------------------------------------------------------- P3-R7 orphan release

// A forced failure for one order (a registrations trigger raising for its rows), the stand-in for
// any defect that makes one order's update fail. Since P3-R15 no slot count is touched on
// expiry or orphan release, so a broken count can no longer be the cause.
async function withBrokenOrder(orderId, fn) {
  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  const name = `zz_test_fail_${crypto.randomBytes(3).toString('hex')}`
  try {
    await sql.unsafe(`
      CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
      BEGIN
        IF NEW.order_id = '${orderId}'::uuid THEN RAISE EXCEPTION 'forced failure'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER ${name} BEFORE UPDATE ON public.registrations FOR EACH ROW EXECUTE FUNCTION public.${name}();`)
    await fn()
  } finally {
    await sql.unsafe(`DROP TRIGGER IF EXISTS ${name} ON public.registrations; DROP FUNCTION IF EXISTS public.${name}();`)
    await sql.end({ timeout: 1 })
  }
}

test('P3-R7 release_orphan_orders cancels a pending order with no payment attempt after 15 min (taken untouched, P3-R15); younger or attempted orders stay', async () => {
  const event = await paidEvent()
  const cat = event.categoryIds[0]
  const orphan = await orderOk(event)
  const young = await orderOk(event)
  const attempted = await orderOk(event)
  await attemptFor(attempted.orderId, attempted.total)
  await setOrder(orphan.orderId, { created_at: ago(16 * MIN) })
  await setOrder(young.orderId, { created_at: ago(14 * MIN) })
  await setOrder(attempted.orderId, { created_at: ago(16 * MIN) })
  assert.equal((await competitionOf(cat)).taken, 0)

  const r = await db().rpc('release_orphan_orders')
  assert.ifError(r.error)
  assert.ok(r.data >= 1)

  const o = await orderOf(orphan.orderId)
  assert.equal(o.status, 'cancelled')
  assert.equal(o.cancelled_reason, 'no_payment_attempt')
  assert.deepEqual((await registrationsOf(orphan.orderId)).map((x) => x.status), ['cancelled'])
  assert.equal((await orderOf(young.orderId)).status, 'pending')
  assert.equal((await orderOf(attempted.orderId)).status, 'pending')
  assert.equal((await competitionOf(cat)).taken, 0)
})

test('P3-R7 an orphan whose release fails stays pending with one orphan_release_failed alert, and never blocks the others', async () => {
  const broken = await orderOk(await paidEvent())
  const fine = await orderOk(await paidEvent())
  await setOrder(broken.orderId, { created_at: ago(16 * MIN) })
  await setOrder(fine.orderId, { created_at: ago(16 * MIN) })
  await withBrokenOrder(broken.orderId, async () => {
    for (let i = 0; i < 2; i++) assert.ifError((await db().rpc('release_orphan_orders')).error)
  })
  assert.equal((await orderOf(broken.orderId)).status, 'pending')
  assert.equal((await orderOf(fine.orderId)).status, 'cancelled')
  assert.deepEqual(await alertsOf(broken.orderId), ['orphan_release_failed'])
})

// ---------------------------------------------------------------- P-37 reminders

test('P-37 a 168 h window: no reminder 73 h before expiry, one 72 h before, none on the next run; a 24 h window never gets one', async () => {
  const event = await paidEvent()
  const { orderId, email } = await pendingOrder({ event, tag: 'remind' })
  const created = Date.now() - 95 * HOUR
  await setOrder(orderId, { created_at: new Date(created).toISOString(), expires_at: new Date(created + 168 * HOUR).toISOString() })
  await jobsOk()
  assert.equal((await orderOf(orderId)).reminder_sent_at, null)
  assert.deepEqual(await messagesTo(email), [])

  const created96 = Date.now() - 96 * HOUR - MIN
  await setOrder(orderId, { created_at: new Date(created96).toISOString(), expires_at: new Date(created96 + 168 * HOUR).toISOString() })
  await Promise.all([jobsOk(), jobsOk()])
  await jobsOk()
  const msgs = await waitForMail(email)
  await sleep(300)
  assert.deepEqual(subjects(await messagesTo(email)), ['Zgłoszenie czeka na wpłatę'])
  assert.match(msgs[0].text, new RegExp(`/zamowienie/${orderId}`))
  const regIds = (await db().from('registrations').select('id').eq('order_id', orderId)).data.map((r) => r.id).sort()
  const tags = tagsFor(msgs[0], email)
  assert.deepEqual({ ...tags, registration_ids: tags.registration_ids?.split(',').sort().join(',') }, {
    app: 'leszyrun', kind: 'payment_reminder', to_role: 'buyer', event_id: event.eventId, registration_ids: regIds.join(','), order_id: orderId,
  })
  assert.ok((await orderOf(orderId)).reminder_sent_at)

  const day = await pendingOrder({ event: await paidEvent(50, 24), tag: 'day' })
  const c24 = Date.now() - 23 * HOUR - 50 * MIN
  await setOrder(day.orderId, { created_at: new Date(c24).toISOString(), expires_at: new Date(c24 + 24 * HOUR).toISOString() })
  await jobsOk()
  assert.equal((await orderOf(day.orderId)).reminder_sent_at, null)
  assert.deepEqual(await messagesTo(day.email), [])
})

// ---------------------------------------------------------------- P-38 expired notices

test('P-38 an expired order → one „Zgłoszenie wygasło” with a link to register again, even with two concurrent runs', async () => {
  const { orderId, email, event, txn } = await pendingOrder({ tag: 'expired' })
  await payMock(txn, 'declined') // dpay says 'expired': the proof the notice needs
  await db().from('payment_attempts').update({ created_at: ago(MIN) }).eq('dpay_transaction_id', txn)
  assert.ok(await expireNow(orderId) >= 1)
  assert.equal((await orderOf(orderId)).status, 'expired')
  await Promise.all([jobsOk(), jobsOk(), jobsOk()])
  await jobsOk()
  const msgs = await waitForMail(email)
  await sleep(300)
  assert.deepEqual(subjects(await messagesTo(email)), ['Zgłoszenie wygasło'])
  const { data: settings } = await db().from('registration_settings').select('slug').eq('event_id', event.eventId).single()
  assert.match(msgs[0].text, new RegExp(`/events/${settings.slug}`))
  assert.ok((await orderOf(orderId)).expired_notified_at)
})

test('P-38 an expired order whose late payment was refunded gets no „Zgłoszenie wygasło”', async () => {
  const event = await paidEvent(1)
  const { orderId, txn, email } = await pendingOrder({ event, tag: 'exprefund' })
  await dpayMode({ dropIpn: true })
  await payMock(txn, 'paid')
  await expireNow(orderId)
  await paidOrderOk(event) // the only slot is paid for meanwhile
  const out = await confirm(orderId, txn, (await orderOf(orderId)).total, 'ipn')
  assert.ifError(out.error)
  assert.equal(out.data.outcome, 'late_refund')
  await jobsOk()
  await sleep(300)
  assert.ok(!subjects(await messagesTo(email)).includes('Zgłoszenie wygasło'))
})

// ---------------------------------------------------------------- M6 dpay check before expiry

test('M6 a pending order about to expire whose payment IPN was lost is confirmed by the job, not expired', async () => {
  const { orderId, txn, email } = await pendingOrder({ tag: 'lostipn' })
  await dpayMode({ dropIpn: true })
  await payMock(txn, 'paid')
  await setOrder(orderId, { expires_at: new Date(Date.now() + 10 * MIN).toISOString() })
  // The dpay check skips an attempt younger than 15 s, as order-status does.
  await db().from('payment_attempts').update({ created_at: ago(MIN) }).eq('dpay_transaction_id', txn)
  await jobsOk()
  assert.equal((await orderOf(orderId)).status, 'paid')
  await waitForMail(email)
  assert.deepEqual(subjects(await messagesTo(email)), ['Opłacone'])
})

test('M6 an expired order whose payment IPN was lost is confirmed late by the job, and gets no „Zgłoszenie wygasło”', async () => {
  const { orderId, txn, email } = await pendingOrder({ tag: 'lostexp' })
  await dpayMode({ dropIpn: true })
  await payMock(txn, 'paid')
  await db().from('payment_attempts').update({ created_at: ago(MIN) }).eq('dpay_transaction_id', txn)
  await expireNow(orderId)
  await jobsOk()
  assert.equal((await orderOf(orderId)).status, 'paid')
  await waitForMail(email)
  await sleep(300)
  assert.deepEqual(subjects(await messagesTo(email)), ['Opłacone'])
})

// ---------------------------------------------------------------- P-39 secret

test('P-39 a wrong or missing secret, or a GET → 404 and no e-mail', async () => {
  const { orderId, email } = await pendingOrder({ tag: 'secret' })
  await expireNow(orderId)
  for (const r of [await jobs({ secret: 'wrong' }), await jobs({ secret: null }), await jobs({ secret: `${JOBS_SECRET}x` }),
    await jobs({ method: 'GET', headers: { 'x-jobs-secret': JOBS_SECRET } })]) {
    assert.equal(r.status, 404, JSON.stringify(r.body))
  }
  await sleep(300)
  assert.deepEqual(await messagesTo(email), [])
  assert.equal((await orderOf(orderId)).expired_notified_at, null)
})

// ---------------------------------------------------------------- P-39 operator alerts

test('P-39 an alert from a double payment (P-30) → one operator e-mail naming the order; the next run sends it again to nobody', async () => {
  const { orderId } = await recordedDoubleRefund('alertmail')
  assert.ok((await alertsOf(orderId)).includes('double_payment'))
  await jobsOk()
  await jobsOk()
  await jobsOk()
  const digests = (await messagesTo(OPERATOR)).filter((m) => m.text.includes(orderId))
  assert.equal(digests.length, 1)
  assert.match(digests[0].text, /double_payment/)
  const alerts = await rows('operator_alerts', { order_id: orderId })
  assert.ok(alerts.every((a) => a.emailed_at))
})

// ---------------------------------------------------------------- P-39b refund retry

test('P-39b a 406 refund is retried after next_retry_at with the mock now accepting → accepted; two concurrent runs → one dpay refund', async () => {
  const { orderId, email, second } = await recordedDoubleRefund('retry')
  // The first dpay call happened (406): send it the way the IPN path would.
  await dpayMode({ refundInsufficient: true })
  const [refund0] = await rows('refunds', { order_id: orderId })
  await settleConfirmOutcome(db(), nodeCfg(), {
    outcome: 'double_payment', orderId, txn: second.id,
    refund: { refundId: refund0.id, messageId: refund0.message_id, grosze: refund0.amount, reason: refund0.reason, attemptId: refund0.payment_attempt_id },
  })
  let [refund] = await rows('refunds', { order_id: orderId })
  assert.equal(refund.dpay_status, 'insufficient_balance')
  assert.ok(refund.requested_at)
  assert.ok(refund.next_retry_at)

  await jobsOk()
  assert.equal((await rows('refunds', { order_id: orderId }))[0].attempts, 0, 'not retried before next_retry_at')

  await dpayMode({ refundInsufficient: false })
  const { error } = await db().from('refunds').update({ next_retry_at: ago(MIN) }).eq('id', refund.id)
  assert.ifError(error)
  await Promise.all([jobsOk(), jobsOk(), jobsOk()])
  ;[refund] = await rows('refunds', { order_id: orderId })
  assert.equal(refund.dpay_status, 'accepted')
  assert.equal(refund.attempts, 1)
  assert.equal(refund.next_retry_at, null)
  assert.deepEqual((await dpayRefunds()).map((r) => [r.txnId, r.grosze]), [[second.id, refund.amount]])
  await waitForMail(email, 1)
  await sleep(300)
  assert.ok(subjects(await messagesTo(email)).includes('Płatność zwrócona'))
})

test('P-39b the 24th failed retry raises refund_retry_exhausted and nothing retries it again', async () => {
  const { orderId, second } = await recordedDoubleRefund('exhaust')
  await dpayMode({ refundInsufficient: true })
  const [r0] = await rows('refunds', { order_id: orderId })
  const { error } = await db().from('refunds')
    .update({ dpay_status: 'insufficient_balance', attempts: 23, next_retry_at: ago(MIN), requested_at: ago(HOUR) }).eq('id', r0.id)
  assert.ifError(error)
  await jobsOk()
  let [refund] = await rows('refunds', { order_id: orderId })
  assert.equal(refund.attempts, 24)
  assert.equal(refund.dpay_status, 'insufficient_balance')
  assert.equal(refund.next_retry_at, null, 'an exhausted refund no longer looks due (M4)')
  assert.ok((await alertsOf(orderId)).includes('refund_retry_exhausted'))

  await dpayMode({ refundInsufficient: false })
  await db().from('refunds').update({ next_retry_at: ago(MIN) }).eq('id', refund.id)
  await jobsOk()
  ;[refund] = await rows('refunds', { order_id: orderId })
  assert.equal(refund.attempts, 24)
  assert.equal(refund.dpay_status, 'insufficient_balance')
  assert.equal((await dpayRefunds()).filter((r) => r.txnId === second.id).length, 0)
})

// ---------------------------------------------------------------- P3-R10 refund claim

test('P3-R10 settleConfirmOutcome claims refunds.requested_at before dpay: two concurrent calls → one dpay refund; an already claimed refund → none', async () => {
  const { orderId, outcome, second } = await recordedDoubleRefund('claim')
  const args = { ...outcome, orderId, txn: second.id }
  await Promise.all([settleConfirmOutcome(db(), nodeCfg(), args), settleConfirmOutcome(db(), nodeCfg(), args)])
  assert.equal((await dpayRefunds()).filter((r) => r.txnId === second.id).length, 1)
  const [refund] = await rows('refunds', { order_id: orderId })
  assert.ok(refund.requested_at)
  assert.equal(refund.dpay_status, 'accepted')

  const other = await recordedDoubleRefund('claimed')
  await db().from('refunds').update({ requested_at: new Date().toISOString() }).eq('id', other.refund.id)
  await settleConfirmOutcome(db(), nodeCfg(), { ...other.outcome, orderId: other.orderId, txn: other.second.id })
  assert.equal((await dpayRefunds()).filter((r) => r.txnId === other.second.id).length, 0)
  assert.equal((await rows('refunds', { order_id: other.orderId }))[0].dpay_status, 'pending')
})

test('P3-R10 an automatic refund never sent to dpay for 10 min → one refund_never_sent alert however often the job runs; a younger one → none', async () => {
  const old = await recordedDoubleRefund('neversent')
  const young = await recordedDoubleRefund('notyet')
  await db().from('refunds').update({ created_at: ago(11 * MIN) }).eq('id', old.refund.id)
  await db().from('refunds').update({ created_at: ago(5 * MIN) }).eq('id', young.refund.id)
  await Promise.all([jobsOk(), jobsOk()])
  await jobsOk()
  assert.equal((await alertsOf(old.orderId)).filter((k) => k === 'refund_never_sent').length, 1)
  assert.equal((await alertsOf(young.orderId)).filter((k) => k === 'refund_never_sent').length, 0)
  assert.equal((await rows('refunds', { order_id: old.orderId }))[0].requested_at, null, 'the sweep alerts, it never sends')
})

// ---------------------------------------------------------------- P3-R10 lost confirmation

test('P3-R10 the IPN path stamps confirmation_sent_at; a confirmed order with no stamp after 10 min gets one confirmation from concurrent runs', async () => {
  const sent = await pendingOrder({ tag: 'stamped' })
  await payMock(sent.txn, 'paid')
  await waitForMail(sent.email)
  assert.ok((await orderOf(sent.orderId)).confirmation_sent_at)

  const event = await paidEvent()
  const lost = await orderOk(event)
  const { txn } = await attemptFor(lost.orderId, lost.total)
  assert.equal((await confirmOk(lost.orderId, txn, lost.total)).outcome, 'confirmed')
  const { data: reg } = await db().from('registrations').select('email').eq('order_id', lost.orderId).single()
  assert.equal((await orderOf(lost.orderId)).confirmation_sent_at, null)
  await jobsOk()
  assert.deepEqual(await messagesTo(reg.email), [], 'not before 10 min')

  await setOrder(lost.orderId, { paid_at: ago(11 * MIN) })
  await Promise.all([jobsOk(), jobsOk(), jobsOk()])
  await jobsOk()
  await waitForMail(reg.email)
  await sleep(300)
  assert.deepEqual(subjects(await messagesTo(reg.email)), ['Opłacone'])
  assert.ok((await orderOf(lost.orderId)).confirmation_sent_at)
  await sleep(300)
  assert.deepEqual(subjects(await messagesTo(sent.email)), ['Opłacone'], 'the stamped one is never resent')
})

// ---------------------------------------------------------------- D3-8 purge

test('D3-8 purge_expired_registrations anonymises registrations of orders expired 30+ days ago; 29 days, confirmed and freshly cancelled untouched; a second run returns 0', async () => {
  const event = await paidEvent()
  const old = await orderOk(event)
  const recent = await orderOk(event)
  const paid = await orderOk(event)
  const cancelled = await orderOk(event)
  const { txn } = await attemptFor(old.orderId, old.total)
  await expireNow(old.orderId)
  await expireNow(recent.orderId)
  const p = await attemptFor(paid.orderId, paid.total)
  await confirmOk(paid.orderId, p.txn, paid.total)
  assert.ifError((await db().rpc('cancel_order', { p_order_id: cancelled.orderId, p_reason: 'test' })).error)
  await setOrder(old.orderId, { expires_at: ago(30 * 24 * HOUR + HOUR) })
  await setOrder(recent.orderId, { expires_at: ago(29 * 24 * HOUR) })
  for (const o of [paid, cancelled]) await setOrder(o.orderId, { expires_at: ago(40 * 24 * HOUR) })

  const before = {}
  for (const o of [old, recent, paid, cancelled]) before[o.orderId] = (await registrationsOf(o.orderId))[0]
  const oldOrderBefore = await orderOf(old.orderId)

  const first = await db().rpc('purge_expired_registrations')
  assert.ifError(first.error)
  assert.ok(first.data >= 1)

  const [r] = await registrationsOf(old.orderId)
  assert.equal(r.first_name, 'Usunięte zgłoszenie')
  assert.equal(r.last_name, 'Usunięte zgłoszenie')
  for (const k of ['email', 'phone', 'birth_date', 'city', 'club', 'ice_name', 'ice_phone', 'nationality', 'guardian_name', 'guardian_email', 'profile_id']) {
    assert.equal(r[k], null, k)
  }
  assert.equal(r.status, 'expired')
  const acc = await rows('consent_acceptances', { registration_id: r.id })
  assert.ok(acc.length > 0)
  assert.ok(acc.every((a) => a.ip === null && a.user_agent === null))
  // No money moved (the attempt was never paid): the buyer's address goes too, nothing else (P3-R12).
  assert.deepEqual(await orderOf(old.orderId), { ...oldOrderBefore, buyer_email: null })
  assert.equal((await rows('payment_attempts', { dpay_transaction_id: txn })).length, 1)

  for (const o of [recent, paid, cancelled]) {
    const [x] = await registrationsOf(o.orderId)
    assert.deepEqual(x, before[o.orderId], `${o.orderId} untouched`)
    const a = await rows('consent_acceptances', { registration_id: x.id })
    assert.ok(a.every((y) => y.ip !== null), 'device traces kept')
  }

  const second = await db().rpc('purge_expired_registrations')
  assert.ifError(second.error)
  assert.equal(second.data, 0)
})

test('P3-R12 the purge anonymises cancelled unpaid registrations 30 days after cancellation and nulls buyer_email only where no money moved', async () => {
  const event = await paidEvent()
  const orphan = await orderOk(event)
  const fresh = await orderOk(event)
  const moved = await orderOk(event)
  await setOrder(orphan.orderId, { created_at: ago(31 * 24 * HOUR) })
  assert.equal(await (async () => { const r = await db().rpc('release_orphan_orders'); assert.ifError(r.error); return (await orderOf(orphan.orderId)).cancelled_reason })(), 'no_payment_attempt')
  assert.ifError((await db().rpc('cancel_order', { p_order_id: fresh.orderId, p_reason: 'test' })).error)
  // An expired order whose late payment was refunded: money moved, the order is an accounting record.
  const a = await attemptFor(moved.orderId, moved.total)
  await expireNow(moved.orderId)
  assert.ifError((await db().from('payment_attempts').update({ status: 'refunded', paid_at: ago(31 * 24 * HOUR) }).eq('id', a.id)).error)
  await setOrder(orphan.orderId, { cancelled_at: ago(30 * 24 * HOUR + HOUR) })
  await setOrder(fresh.orderId, { cancelled_at: ago(29 * 24 * HOUR) })
  await setOrder(moved.orderId, { expires_at: ago(31 * 24 * HOUR) })
  const freshReg = (await registrationsOf(fresh.orderId))[0]
  const movedBuyer = (await orderOf(moved.orderId)).buyer_email

  assert.ifError((await db().rpc('purge_expired_registrations')).error)

  const [o] = await registrationsOf(orphan.orderId)
  assert.equal(o.status, 'cancelled')
  assert.equal(o.first_name, 'Usunięte zgłoszenie')
  assert.equal(o.email, null)
  assert.ok((await rows('consent_acceptances', { registration_id: o.id })).every((x) => x.ip === null && x.user_agent === null))
  assert.equal((await orderOf(orphan.orderId)).buyer_email, null)

  assert.deepEqual((await registrationsOf(fresh.orderId))[0], freshReg, '29 days after cancellation: untouched')
  assert.ok((await orderOf(fresh.orderId)).buyer_email)

  assert.equal((await registrationsOf(moved.orderId))[0].first_name, 'Usunięte zgłoszenie')
  assert.equal((await orderOf(moved.orderId)).buyer_email, movedBuyer, 'money moved: the buyer stays')
})

// ---------------------------------------------------------------- C1 expire_orders isolation

test('C1 expire_orders: one order whose expiry fails stays pending with one expire_failed alert; every other due order expires', async () => {
  const brokenEvent = await paidEvent()
  const healthyEvent = await paidEvent()
  const broken = await orderOk(brokenEvent)
  const healthy = await orderOk(healthyEvent)
  await setOrder(broken.orderId, { expires_at: ago(MIN) })
  await setOrder(healthy.orderId, { expires_at: ago(MIN) })
  await withBrokenOrder(broken.orderId, async () => {
    for (let i = 0; i < 2; i++) {
      const r = await db().rpc('expire_orders')
      assert.ifError(r.error)
    }
    assert.equal((await orderOf(healthy.orderId)).status, 'expired')
    assert.equal((await competitionOf(healthyEvent.categoryIds[0])).taken, 0)
    assert.deepEqual((await registrationsOf(healthy.orderId)).map((x) => x.status), ['expired'])
    assert.equal((await orderOf(broken.orderId)).status, 'pending')
    assert.deepEqual(await alertsOf(broken.orderId), ['expire_failed'])
  })
  assert.ifError((await db().rpc('expire_orders')).error)
  assert.equal((await orderOf(broken.orderId)).status, 'expired', 'expires once the defect is gone')
})

// ---------------------------------------------------------------- I1 stalled refunds

test('I1 a refund claimed 15+ min ago with no dpay answer → one refund_stalled alert, no dpay call; a 406 whose retry claim crashed → one alert; a real 409 → none', async () => {
  const crashed = await recordedDoubleRefund('stall')
  const retry = await recordedDoubleRefund('stallretry')
  const answered = await recordedDoubleRefund('stall409')
  const set = (id, v) => db().from('refunds').update(v).eq('id', id)
  assert.ifError((await set(crashed.refund.id, { created_at: ago(20 * MIN), requested_at: ago(16 * MIN), responded_at: null })).error)
  assert.ifError((await set(retry.refund.id, {
    created_at: ago(3 * HOUR), dpay_status: 'insufficient_balance', next_retry_at: null, attempts: 3,
    requested_at: ago(16 * MIN), responded_at: ago(HOUR),
  })).error)
  assert.ifError((await set(answered.refund.id, { created_at: ago(20 * MIN), requested_at: ago(16 * MIN), responded_at: ago(16 * MIN - 2000) })).error)

  for (let i = 0; i < 3; i++) await jobsOk()
  assert.equal((await alertsOf(crashed.orderId)).filter((k) => k === 'refund_stalled').length, 1)
  assert.equal((await alertsOf(retry.orderId)).filter((k) => k === 'refund_stalled').length, 1)
  assert.equal((await alertsOf(answered.orderId)).filter((k) => k.startsWith('refund_stalled') || k === 'refund_never_sent').length, 0)
  assert.equal((await dpayRefunds()).length, 0, 'a stall is alerted, never re-sent')
  assert.equal((await rows('refunds', { order_id: crashed.orderId }))[0].dpay_status, 'pending')
})

// ---------------------------------------------------------------- I2 notices need proof

test('I2 an expired order checked by order-status 2 min ago and paid at dpay with the IPN lost gets no „Zgłoszenie wygasło”; the next check confirms it late', async () => {
  const { orderId, txn, email } = await pendingOrder({ tag: 'recent' })
  await dpayMode({ dropIpn: true })
  await payMock(txn, 'paid')
  await db().from('payment_attempts').update({ created_at: ago(MIN) }).eq('dpay_transaction_id', txn)
  await expireNow(orderId)
  await setOrder(orderId, { last_status_check_at: ago(2 * MIN) })
  await jobsOk()
  let o = await orderOf(orderId)
  assert.equal(o.status, 'expired')
  assert.equal(o.expired_notified_at, null)
  assert.equal(o.dpay_checked_at, null)

  await setOrder(orderId, { last_status_check_at: ago(11 * MIN) })
  for (let i = 0; i < 3; i++) await jobsOk()
  o = await orderOf(orderId)
  assert.equal(o.status, 'paid')
  await waitForMail(email)
  await sleep(300)
  assert.deepEqual(subjects(await messagesTo(email)), ['Opłacone'])
})

test('I2 dpay answering processing → no notice and no proof; once dpay says expired, one notice', async () => {
  const { orderId, txn, email } = await pendingOrder({ tag: 'processing' })
  await db().from('payment_attempts').update({ created_at: ago(MIN) }).eq('dpay_transaction_id', txn)
  await expireNow(orderId)
  await dpayMode({ detailsStatus: 'processing' })
  await jobsOk()
  let o = await orderOf(orderId)
  assert.equal(o.expired_notified_at, null)
  assert.equal(o.dpay_checked_at, null)
  await sleep(300)
  assert.deepEqual(await messagesTo(email), [])

  await dpayMode({ detailsStatus: null })
  await payMock(txn, 'declined')
  await setOrder(orderId, { last_status_check_at: ago(11 * MIN) })
  await jobsOk()
  o = await orderOf(orderId)
  assert.ok(o.dpay_checked_at)
  assert.ok(o.expired_notified_at)
  await waitForMail(email)
  assert.deepEqual(subjects(await messagesTo(email)), ['Zgłoszenie wygasło'])
})

test('I2-a an order with 4 unpaid attempts, the oldest paid with the IPN lost: the 3 checked are declined, yet no proof and no „Zgłoszenie wygasło”', async () => {
  const { orderId, runner, email } = await pendingOrder({ tag: 'fourattempts' })
  for (let i = 0; i < 3; i++) assert.equal((await call('pay-order', { orderId }, runner)).status, 200)
  await dpayMode({ dropIpn: true })
  const { data: attempts, error } = await db().from('payment_attempts').select('dpay_transaction_id')
    .eq('order_id', orderId).order('created_at')
  assert.ifError(error)
  assert.equal(attempts.length, 4)
  const [oldest, ...newer] = attempts.map((a) => a.dpay_transaction_id)
  await payMock(oldest, 'paid')
  for (const txn of newer) await payMock(txn, 'declined')
  // Oldest first, a minute apart, all past the 15 s age filter.
  for (const [i, txn] of [oldest, ...newer].entries()) {
    await db().from('payment_attempts').update({ created_at: ago((10 - i) * MIN) }).eq('dpay_transaction_id', txn)
  }
  await expireNow(orderId)
  await jobsOk()
  const o = await orderOf(orderId)
  assert.ok(o.last_status_check_at, 'checked this run')
  assert.equal(o.dpay_checked_at, null, 'three of four attempts is no proof')
  assert.equal(o.expired_notified_at, null)
  await sleep(300)
  assert.deepEqual(await messagesTo(email), [])
})

// ---------------------------------------------------------------- I3 time budget

test('I3 a hanging dpay: the run answers inside its budget, the operator digest and reminders still go out, unchecked orders get no notice', async () => {
  await dpayMode({ detailsHang: true })
  const event = await paidEvent()
  const waiting = []
  for (let i = 0; i < 12; i++) {
    const o = await orderOk(event)
    const { txn } = await attemptFor(o.orderId, o.total)
    await db().from('payment_attempts').update({ created_at: ago(MIN) }).eq('dpay_transaction_id', txn)
    await expireNow(o.orderId)
    const { data: reg } = await db().from('registrations').select('email').eq('order_id', o.orderId).single()
    waiting.push({ orderId: o.orderId, email: reg.email })
  }
  const remind = await orderOk(event)
  const created = Date.now() - 96 * HOUR - MIN
  await setOrder(remind.orderId, { created_at: new Date(created).toISOString(), expires_at: new Date(created + 168 * HOUR).toISOString() })
  const { data: remindReg } = await db().from('registrations').select('email').eq('order_id', remind.orderId).single()
  assert.ifError((await db().from('operator_alerts').insert({ kind: 'budget_probe', order_id: remind.orderId, payload: { probe: true } })).error)

  const t0 = Date.now()
  const r = await jobs({ body: { budgetMs: 30_000 } })
  const took = Date.now() - t0
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.ok(took < 40_000, `answered in ${took} ms`)
  assert.ok(r.body.data.deferred.includes('dpay_check'), JSON.stringify(r.body.data))

  await waitForMail(remindReg.email)
  assert.deepEqual(subjects(await messagesTo(remindReg.email)), ['Zgłoszenie czeka na wpłatę'])
  assert.ok((await messagesTo(OPERATOR)).some((m) => m.text.includes('budget_probe') && m.text.includes(remind.orderId)))
  for (const w of waiting) {
    assert.equal((await orderOf(w.orderId)).expired_notified_at, null)
    assert.deepEqual(await messagesTo(w.email), [])
  }
})

// ---------------------------------------------------------------- grants

test('P-36 anon and authenticated cannot execute the new job functions', async () => {
  const { url, anonKey, jwtSecret } = localEnv()
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const head = b64({ alg: 'HS256', typ: 'JWT' })
  const claims = b64({ role: 'authenticated', sub: crypto.randomUUID(), aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600 })
  const sig = crypto.createHmac('sha256', jwtSecret).update(`${head}.${claims}`).digest('base64url')
  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const authed = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${head}.${claims}.${sig}` } },
  })
  const calls = [
    ['release_orphan_orders', {}], ['purge_expired_registrations', {}], ['claim_payment_reminders', {}],
    ['claim_expired_notices', {}], ['claim_confirmation_resends', {}], ['stalled_refunds', {}],
    ['claim_refund_retries', {}], ['registration_job_heartbeat', { p_job: 'registration-jobs' }],
  ]
  for (const client of [anon, authed]) {
    for (const [fn, args] of calls) {
      const { error } = await client.rpc(fn, args)
      assert.ok(error, `${fn} refused`)
      assert.match(error.message, /permission denied/, fn)
    }
  }
  // service_role may (the claims are exercised through the function above).
  assert.ifError((await admin().rpc('release_orphan_orders')).error)
  assert.ifError((await admin().rpc('purge_expired_registrations')).error)
})

// ---------------------------------------------------------------- P-55 heartbeats (task 11, P3-R11 I6)

const HEARTBEAT_JOBS = {
  'registration-expire-orders': 300,
  'registration-release-orphan-orders': 300,
  'registration-jobs': 900,
  'registration-purge-expired': 86400,
  'registration-watchdog': 3600, // P3-R18, stamped by the watchdog when pg_cron calls it
  'weekly-digest': 302400, // the weekly digest of watched races, half a week so one missed Monday alerts
}

async function heartbeat(job) {
  const { data, error } = await db().from('registration_job_heartbeats').select('*').eq('job', job).single()
  if (error) throw error
  return data
}

async function ageHeartbeat(job) {
  const { error } = await db().from('registration_job_heartbeats').update({ last_ok_at: ago(HOUR) }).eq('job', job)
  if (error) throw error
}

test('P-55 one heartbeat row per registration job with its interval; anon and authenticated read nothing; an unknown job is refused', async () => {
  const { data, error } = await db().from('registration_job_heartbeats').select('job, interval_seconds, last_ok_at')
  assert.ifError(error)
  assert.deepEqual(Object.fromEntries(data.map((r) => [r.job, r.interval_seconds])), HEARTBEAT_JOBS)
  assert.ok(data.every((r) => r.last_ok_at))

  const { url, anonKey } = localEnv()
  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const read = await anon.from('registration_job_heartbeats').select('job')
  assert.ok(read.error, 'anon cannot select')

  const unknown = await admin().rpc('registration_job_heartbeat', { p_job: 'no-such-job' })
  assert.equal(unknown.error?.message, 'unknown_job')
})

test('P-55 each SQL job\'s cron command, run by hand, stamps its heartbeat (where pg_cron is installed)', async (t) => {
  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  try {
    const [has] = await sql`select to_regclass('cron.job') as t`
    if (!has.t) return t.skip('no cron.job on this stack')
    for (const job of ['registration-expire-orders', 'registration-release-orphan-orders', 'registration-purge-expired']) {
      await ageHeartbeat(job)
      const [row] = await sql`select command from cron.job where jobname = ${job}`
      assert.match(row.command, new RegExp(`registration_job_heartbeat\\('${job}'\\)`), job)
      await sql.unsafe(row.command)
      const beat = await heartbeat(job)
      assert.ok(Date.now() - Date.parse(beat.last_ok_at) < 60_000, `${job} stamped: ${beat.last_ok_at}`)
    }
  } finally {
    await sql.end({ timeout: 1 })
  }
})

test('P-55 a registration-jobs run stamps its heartbeat; a refused call (wrong secret) does not', async () => {
  await ageHeartbeat('registration-jobs')
  const refused = await jobs({ secret: 'wrong' })
  assert.equal(refused.status, 404)
  assert.ok(Date.now() - Date.parse((await heartbeat('registration-jobs')).last_ok_at) > 30 * MIN, 'not stamped by a refused call')
  await jobsOk()
  assert.ok(Date.now() - Date.parse((await heartbeat('registration-jobs')).last_ok_at) < 60_000, 'stamped by a run')
})

// ---------------------------------------------------------------- P3-R16 no dpay settings

test('P3-R16 jobsSettings: no dpay settings is not an error (cfg null); no PIPELINE_ALERT_EMAIL is', () => {
  const none = jobsSettings({ PIPELINE_ALERT_EMAIL: OPERATOR, PUBLIC_SITE_URL: 'https://example.test/' })
  assert.equal(none.cfg, null)
  assert.equal(none.dpayMissing, true)
  assert.equal(none.site, 'https://example.test')
  assert.equal(jobsSettings({ PIPELINE_ALERT_EMAIL: OPERATOR }).site, 'https://www.leszy.run')
  assert.ok(jobsSettings({ DPAY_SERVICE: 'x' }).error)
  const full = jobsSettings({
    PIPELINE_ALERT_EMAIL: OPERATOR, DPAY_SERVICE: 's', DPAY_SECRET: 'k', DPAY_API_BASE: 'http://a.test',
    DPAY_PANEL_BASE: 'http://a.test', DPAY_IPN_URL: 'http://a.test/ipn', PUBLIC_SITE_URL: 'http://s.test',
  })
  assert.equal(full.dpayMissing, false)
  assert.equal(full.site, 'http://s.test')
})

test('P3-R16 a run without dpay settings skips the dpay steps (reported, no alert), runs the digest and notices, and stamps the heartbeat', async () => {
  // The function's code, run here with an environment that has no DPAY_* (the served functions
  // always have the mock's): e-mail goes to this slot's capture.
  const env = { PIPELINE_ALERT_EMAIL: OPERATOR, EMAIL_CAPTURE_URL: `http://127.0.0.1:${CAPTURE_PORT}/send`, PUBLIC_SITE_URL: 'http://localhost:5173' }
  const hadDeno = 'Deno' in globalThis
  const prev = globalThis.Deno
  globalThis.Deno = { env: { get: (k) => env[k] } }
  try {
    await drain()
    const event = await paidEvent()
    const email = runnerEmail('nodpay')
    const { orderId } = await orderOk(event, { emails: [email] })
    assert.ok(await expireNow(orderId) >= 1)
    const marker = `nodpay-${crypto.randomBytes(4).toString('hex')}`
    assert.ok(await raiseAlert(db(), 'jobs_step_failed', null, { step: marker }))
    await ageHeartbeat('registration-jobs')
    const startedAt = new Date().toISOString()

    const settings = jobsSettings(env)
    assert.equal(settings.dpayMissing, true)
    const data = await runJobsAndBeat(db(), settings, {})

    assert.deepEqual(data.skipped, {
      refund_retries: 'dpay_not_configured', dpay_check: 'dpay_not_configured', external_refunds: 'dpay_not_configured',
    })
    assert.equal(data.externalRefundsChecked, 0)
    assert.equal(data.checked, 0)
    assert.equal(data.refundRetries, 0)
    assert.ok(data.expiredNotices >= 1)
    assert.ok(data.alertsEmailed >= 1)
    assert.ok(!('refund_emails' in data.skipped), 'the refund e-mail catch-up needs no dpay (D6-23)')
    assert.deepEqual(subjects(await waitForMail(email)), ['Zgłoszenie wygasło'])
    const digests = await messagesTo(OPERATOR)
    assert.ok(digests.some((m) => m.text.includes(marker)), 'the digest went out')
    const { data: fresh, error } = await db().from('operator_alerts').select('kind, payload').gte('created_at', startedAt)
    assert.ifError(error)
    assert.deepEqual(fresh, [], 'a skipped dpay step raises no alert')
    assert.ok(Date.now() - Date.parse((await heartbeat('registration-jobs')).last_ok_at) < 60_000, 'heartbeat stamped')
  } finally {
    if (hadDeno) globalThis.Deno = prev
    else delete globalThis.Deno
  }
})

// ---------------------------------------------------------------- Plan 6 Task 5: organizer refunds

const ORG_PRICE = 6000
const OWNER = 'owner@zatyrani-test.local'
const REPO = fileURLToPath(new URL('../../', import.meta.url))

/** A confirmed one-person paid entry (no dpay call: the attempt is recorded and confirmed directly). */
async function paidEntry(event, email = runnerEmail('orgref')) {
  const out = await orderOk(event, { emails: [email] })
  const { txn } = await attemptFor(out.orderId, out.total)
  assert.equal((await confirmOk(out.orderId, txn, out.total)).outcome, 'confirmed')
  const [l] = await rows('order_lines', { order_id: out.orderId })
  return { orderId: out.orderId, txn, email, registrationId: l.registration_id, lineId: l.id }
}

async function rpcOk(fn, args) {
  const { data, error } = await rpc(fn, args)
  assert.ifError(error)
  return data
}

/** An organizer refund reserved and claimed for dpay (requested_at), as organizer-refund leaves it before the call. */
async function reservedRefund(entry, grosze) {
  const r = await rpcOk('reserve_organizer_refund', {
    p_line_id: entry.lineId, p_grosze: grosze, p_actor: await profileFor(OWNER), p_request_key: crypto.randomUUID(),
  })
  const { error } = await db().from('refunds').update({ requested_at: new Date().toISOString() }).eq('id', r.refundId)
  assert.ifError(error)
  return r.refundId
}

/** An organizer refund dpay answered with a timeout or a 5xx: stored `unknown`, the money still reserved. */
async function unknownRefund(entry, grosze) {
  const id = await reservedRefund(entry, grosze)
  assert.equal((await rpcOk('finish_organizer_refund', { p_refund_id: id, p_outcome: 'unknown' })).status, 'unknown')
  return id
}

const refundRow = async (id) => (await rows('refunds', { id }))[0]
const refundMails = async (email) => (await messagesTo(email)).filter((m) => m.subject.startsWith('Zwrot '))

test('O-40 an organizer refund claimed 16 min ago with no dpay answer → one refund_stalled alert, no dpay call; the next run → none; 14 min → none', async () => {
  const event = await paidEvent()
  const old = await paidEntry(event)
  const young = await paidEntry(event)
  const oldId = await reservedRefund(old, 1000)
  const youngId = await reservedRefund(young, 1000)
  const set = (id, v) => db().from('refunds').update(v).eq('id', id)
  assert.ifError((await set(oldId, { created_at: ago(17 * MIN), requested_at: ago(16 * MIN) })).error)
  assert.ifError((await set(youngId, { created_at: ago(15 * MIN), requested_at: ago(14 * MIN) })).error)

  await jobsOk()
  const stalled = await rows('operator_alerts', { order_id: old.orderId, kind: 'refund_stalled' })
  assert.equal(stalled.length, 1)
  assert.equal(stalled[0].payload.refundId, oldId)
  assert.equal(stalled[0].payload.reason, 'organizer')
  await jobsOk()
  assert.equal((await rows('operator_alerts', { order_id: old.orderId, kind: 'refund_stalled' })).length, 1, 'deduplicated')
  assert.equal((await alertsOf(young.orderId)).filter((k) => k.startsWith('refund_')).length, 0)
  assert.equal((await dpayRefunds()).length, 0, 'a stall is alerted, never re-sent')
  const row = await refundRow(oldId)
  assert.equal(row.dpay_status, 'pending')
  assert.equal(row.runner_notified_at, null)
})

test('O-41 resolve_organizer_refund(accepted) on an unknown refund → the job sends exactly one runner e-mail; rejected → reservation released, no e-mail', async () => {
  const event = await paidEvent()
  const { data: settings } = await db().from('registration_settings').select('name, club_id').eq('event_id', event.eventId).single()
  const { data: club } = await db().from('clubs').select('name').eq('id', settings.club_id).single()
  const part = await paidEntry(event)
  const whole = await paidEntry(event)
  const refused = await paidEntry(event)
  const partId = await unknownRefund(part, 2000)
  const wholeId = await unknownRefund(whole, ORG_PRICE)
  const refusedId = await unknownRefund(refused, 2000)

  await jobsOk()
  for (const e of [part, whole, refused]) assert.deepEqual(await refundMails(e.email), [], 'unknown: the runner is told nothing')

  await rpcOk('resolve_organizer_refund', { p_refund_id: partId, p_outcome: 'accepted', p_note: 'panel dpay: zwrot widoczny' })
  await rpcOk('resolve_organizer_refund', { p_refund_id: wholeId, p_outcome: 'accepted', p_note: 'panel dpay: zwrot widoczny' })
  await rpcOk('resolve_organizer_refund', { p_refund_id: refusedId, p_outcome: 'rejected', p_note: 'panel dpay: brak zwrotu' })
  assert.equal((await rows('registrations', { id: whole.registrationId }))[0].status, 'cancelled')

  // Concurrent runs: the claim on runner_notified_at lets one of them send.
  const runs = await Promise.all([jobsOk(), jobsOk()])
  await jobsOk()
  assert.ok(runs.reduce((n, d) => n + d.refundEmails, 0) >= 2)
  const [partMail] = await waitForMail(part.email)
  await sleep(300)
  assert.equal((await refundMails(part.email)).length, 1)
  assert.equal(partMail.subject, `Zwrot 20,00 zł — ${settings.name}`)
  assert.equal(partMail.fromName, `${club.name} przez LESZY.RUN`)
  assert.ok(!partMail.text.includes('anulowane'))
  await waitForMail(whole.email)
  const wholeMails = await refundMails(whole.email)
  assert.equal(wholeMails.length, 1)
  assert.equal(wholeMails[0].subject, `Zwrot 60,00 zł — ${settings.name}`)
  assert.match(wholeMails[0].text, /Zgłoszenie zostało anulowane\./)
  assert.ok((await refundRow(partId)).runner_notified_at)
  assert.ok((await refundRow(wholeId)).runner_notified_at)

  assert.deepEqual(await refundMails(refused.email), [])
  const r = await refundRow(refusedId)
  assert.equal(r.dpay_status, 'rejected')
  assert.equal(r.runner_notified_at, null)
  assert.equal((await rows('order_lines', { id: refused.lineId }))[0].refunded, 0, 'the reservation is given back')
  assert.equal((await rows('registrations', { id: refused.registrationId }))[0].refunded, 0)
  assert.equal((await rows('registrations', { id: refused.registrationId }))[0].status, 'confirmed')
  assert.equal((await dpayRefunds()).length, 0, 'the job never calls dpay for an organizer refund')
})

test('O-41 a catch-up e-mail the sender refuses → one refund_email_failed alert, the claim kept, never resent by the job', async () => {
  const event = await paidEvent()
  const e = await paidEntry(event, runnerEmail('bounce'))
  const id = await unknownRefund(e, 1500)
  await rpcOk('resolve_organizer_refund', { p_refund_id: id, p_outcome: 'accepted', p_note: 'panel dpay' })
  await jobsOk()
  await jobsOk()
  const alerts = await rows('operator_alerts', { order_id: e.orderId, kind: 'refund_email_failed' })
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].payload.refundId, id)
  assert.ok(!JSON.stringify(alerts[0].payload).includes(e.email), 'no address in an alert')
  assert.ok((await refundRow(id)).runner_notified_at, 'kept: the operator decides')
})

test('O-41 an accepted organizer refund the function is still notifying for is left alone; an automatic refund is never the job\'s', async () => {
  const event = await paidEvent()
  const e = await paidEntry(event)
  const id = await unknownRefund(e, 1000)
  await rpcOk('resolve_organizer_refund', { p_refund_id: id, p_outcome: 'accepted', p_note: 'panel dpay' })
  // The function claimed it (the mail went, or its fate is unknown): the job sends nothing.
  const stamp = ago(MIN)
  assert.ifError((await db().from('refunds').update({ runner_notified_at: stamp }).eq('id', id)).error)
  await jobsOk()
  assert.deepEqual(await refundMails(e.email), [])
  assert.equal(Date.parse((await refundRow(id)).runner_notified_at), Date.parse(stamp))

  const auto = await recordedDoubleRefund('autoaccepted')
  assert.ifError((await db().from('refunds').update({ dpay_status: 'accepted', requested_at: ago(MIN), responded_at: ago(MIN) })
    .eq('id', auto.refund.id)).error)
  await jobsOk()
  assert.equal((await refundRow(auto.refund.id)).runner_notified_at, null)
  assert.deepEqual(await refundMails(auto.email), [])
})

test('Ledger: a paid order whose entry was cancelled before the lost-confirmation job gets no confirmation; a live one still does', async () => {
  const event = await paidEvent()
  const gone = await paidEntry(event)
  const live = await paidEntry(event)
  await rpcOk('cancel_registration', { p_registration_id: gone.registrationId, p_reason: 'organizer', p_actor: await profileFor(OWNER) })
  for (const e of [gone, live]) await setOrder(e.orderId, { paid_at: ago(11 * MIN) })
  await jobsOk()
  await jobsOk()
  await waitForMail(live.email)
  await sleep(300)
  assert.deepEqual(subjects(await messagesTo(live.email)), ['Opłacone'])
  assert.deepEqual(await messagesTo(gone.email), [], 'nothing to confirm')
  assert.ok((await orderOf(gone.orderId)).confirmation_sent_at, 'settled, so it is not looked at again')
})

test('P-24c a group order with a cancelled entry: the confirmation re-send and order-status list the live entries first, in their order, then the cancelled one (user decision 2026-11-02)', async () => {
  const event = await paidEvent()
  const cat = event.categoryIds[0]
  const buyer = runnerEmail('grupa')
  const tag = crypto.randomBytes(2).toString('hex')
  const people = ['Adam', 'Basia', 'Cezary'].map((n, i) =>
    adult(cat, i === 0 ? 'self' : 'adult', i === 0 ? buyer : runnerEmail(`grupa${i}`), { firstName: `${n}${tag}` }))
  const out = await orderGroupOk(event, people, { buyerEmail: buyer })
  const { txn } = await attemptFor(out.orderId, out.total)
  assert.equal((await confirmOk(out.orderId, txn, out.total)).outcome, 'confirmed')
  // The order's own line order (order_lines by id, as loadOrderView reads them): cancel the first.
  const lines = (await rows('order_lines', { order_id: out.orderId })).filter((l) => l.kind === 'entry')
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  const regs = await registrationsOf(out.orderId)
  const nameOf = (l) => regs.find((r) => r.id === l.registration_id).first_name
  const [first, ...rest] = lines
  await rpcOk('cancel_registration', { p_registration_id: first.registration_id, p_reason: 'organizer', p_actor: await profileFor(OWNER) })
  const expected = [...rest.map(nameOf), nameOf(first)]

  await setOrder(out.orderId, { paid_at: ago(11 * MIN), confirmation_sent_at: null })
  await jobsOk()
  const [mail] = await waitForMail(buyer)
  assert.ok(mail, 'the confirmation went out')
  // Without the PS, which names those who still await (two of them when the random first line is Adam's).
  const listed = mail.text.split('\nPS ')[0].split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).split(' ')[0])
  assert.deepEqual(listed, expected, 'live entries first, the cancelled one last')

  const status = await callStatus(await sessionFor(buyer), out.orderId)
  assert.equal(status.status, 200, JSON.stringify(status.body))
  assert.deepEqual(status.body.data.lines.map((l) => l.firstName), expected)
  assert.deepEqual(status.body.data.lines.map((l) => l.cancelled), [false, false, true])
})

// ---------------------------------------------------------------- O-42 the operator's script

/** The script run against THIS local stack only: no --env-file, the URL and key set here. */
function resolveScript(args) {
  const { url, serviceKey } = localEnv()
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: serviceKey }
  return spawnSync(process.execPath, ['scripts/resolve-registration-refund.js', ...args],
    { cwd: `${REPO}backend`, env, encoding: 'utf8', timeout: 30_000 })
}

test('O-42 resolve-registration-refund.js without --apply prints the refund, its line and order and writes nothing; --apply resolves it', async () => {
  const event = await paidEvent()
  const e = await paidEntry(event)
  const id = await unknownRefund(e, 2500)
  const before = await refundRow(id)

  const dry = resolveScript(['--refund', id, '--outcome', 'accepted', '--note', 'panel dpay: zwrot widoczny'])
  assert.equal(dry.status, 0, dry.stderr)
  for (const s of [id, e.lineId, e.orderId, e.txn, 'unknown', '25,00 zł', 'DRY RUN']) assert.ok(dry.stdout.includes(s), `${s} in:\n${dry.stdout}`)
  assert.ok(!dry.stdout.includes(e.email), 'no address printed')
  assert.deepEqual(await refundRow(id), before, 'a dry run writes nothing')
  assert.equal((await rows('order_lines', { id: e.lineId }))[0].refunded, 2500)

  for (const bad of [
    ['--refund', id, '--outcome', 'maybe', '--note', 'x'],
    ['--refund', id, '--outcome', 'accepted'],
    ['--refund', 'nope', '--outcome', 'accepted', '--note', 'x'],
  ]) {
    const r = resolveScript([...bad, '--apply'])
    assert.notEqual(r.status, 0, bad.join(' '))
  }
  assert.deepEqual(await refundRow(id), before)
  // M2: a flag where a value belongs counts as missing, so `--note --apply` never applies with "--apply" as the note.
  for (const bad of [
    ['--refund', id, '--outcome', 'rejected', '--note', '--apply'],
    ['--refund', id, '--outcome', '--apply', '--note', 'x'],
    ['--refund', '--apply', '--outcome', 'rejected', '--note', 'x'],
  ]) {
    const r = resolveScript(bad)
    assert.equal(r.status, 2, `${bad.join(' ')}\n${r.stdout}${r.stderr}`)
  }
  assert.deepEqual(await refundRow(id), before)

  const applied = resolveScript(['--refund', id, '--outcome', 'accepted', '--note', 'panel dpay: zwrot widoczny', '--apply'])
  assert.equal(applied.status, 0, applied.stderr)
  const after = await refundRow(id)
  assert.equal(after.dpay_status, 'accepted')
  assert.equal(after.resolved_by, 'panel dpay: zwrot widoczny')

  const again = resolveScript(['--refund', id, '--outcome', 'rejected', '--note', 'x', '--apply'])
  assert.notEqual(again.status, 0, 'a settled refund is refused')
  assert.equal((await refundRow(id)).dpay_status, 'accepted')
})

// ---------------------------------------------------------------- O-47 refunds made in the dpay panel

/** A paid order through the real flow (create-order, pay at the mock, the IPN) → { orderId, txn, total }. */
async function paidAtMock(tag) {
  const { orderId, txn } = await pendingOrder({ tag })
  await payMock(txn, 'paid')
  for (let i = 0; i < 50 && (await orderOf(orderId)).status !== 'paid'; i++) await sleep(100)
  const order = await orderOf(orderId)
  assert.equal(order.status, 'paid')
  return { orderId, txn, total: order.total }
}

const externalAlerts = (orderId) => rows('operator_alerts', { order_id: orderId, kind: 'refund_external' })
const checkedAt = async (orderId) => (await orderOf(orderId)).external_refund_checked_at

test('O-47 a refund made in the dpay panel → one refund_external alert naming the order and the difference, once a day; recorded, it stays quiet', async () => {
  const quiet = await paidAtMock('extquiet')
  const panel = await paidAtMock('extpanel')
  // The organizer refunds 20 zł in the dpay panel: dpay sends us nothing.
  assert.equal((await refundTransaction(nodeCfg(), { transactionId: panel.txn, grosze: 2000, messageId: 'panel' })).outcome, 'accepted')

  const run = await jobsOk()
  assert.ok(run.externalRefundsChecked >= 2, JSON.stringify(run))
  assert.ok(await checkedAt(quiet.orderId), 'every paid order is looked at')
  assert.deepEqual(await externalAlerts(quiet.orderId), [], 'dpay shows nothing refunded: no alert')
  const [alert, ...more] = await externalAlerts(panel.orderId)
  assert.ok(alert, 'one alert')
  assert.deepEqual(more, [])
  assert.equal(alert.payload.txn, panel.txn)
  assert.equal(alert.payload.dpayRefunded, 2000)
  assert.equal(alert.payload.recorded, 0)
  assert.equal(alert.payload.difference, 2000)
  const digest = (await messagesTo(OPERATOR)).find((m) => m.text.includes(panel.orderId))
  assert.ok(digest, 'the operator digest names the order')
  assert.match(digest.text, /refund_external: .*record-external-refund\.js/)

  // Throttled: the next run does not ask dpay again about the same order.
  const stamp = await checkedAt(panel.orderId)
  await jobsOk()
  assert.equal(await checkedAt(panel.orderId), stamp)
  assert.equal((await externalAlerts(panel.orderId)).length, 1)

  // A day later, still unrecorded: deduplicated on the same amount.
  await setOrder(panel.orderId, { external_refund_checked_at: ago(25 * HOUR) })
  await jobsOk()
  assert.notEqual(await checkedAt(panel.orderId), stamp)
  assert.equal((await externalAlerts(panel.orderId)).length, 1, 'the same difference is one alert')

  // The operator records it: the next check finds dpay and the ledger agree.
  const [line] = await rows('order_lines', { order_id: panel.orderId })
  const { error } = await rpc('record_external_refund', { p_line_id: line.id, p_grosze: 2000, p_note: 'LG test: panel dpay 20,00 zł' })
  assert.ifError(error)
  await setOrder(panel.orderId, { external_refund_checked_at: ago(25 * HOUR) })
  await jobsOk()
  assert.equal((await externalAlerts(panel.orderId)).length, 1, 'recorded: no new alert')

  // A second panel refund later is a new difference: one more alert.
  assert.equal((await refundTransaction(nodeCfg(), { transactionId: panel.txn, grosze: 1000, messageId: 'panel2' })).outcome, 'accepted')
  await setOrder(panel.orderId, { external_refund_checked_at: ago(25 * HOUR) })
  await jobsOk()
  const after = await externalAlerts(panel.orderId)
  assert.equal(after.length, 2)
  assert.ok(after.some((a) => a.payload.dpayRefunded === 3000 && a.payload.recorded === 2000 && a.payload.difference === 1000))
})

test('O-47 an organizer refund still in flight at dpay is not an external refund; a past event is not checked', async () => {
  const flight = await paidAtMock('extflight')
  const [line] = await rows('order_lines', { order_id: flight.orderId })
  // Reserved and sent; dpay carried it out but our answer is not stored yet (pending).
  await rpcOk('reserve_organizer_refund', {
    p_line_id: line.id, p_grosze: 1500, p_actor: await profileFor(OWNER), p_request_key: crypto.randomUUID(),
  })
  assert.equal((await refundTransaction(nodeCfg(), { transactionId: flight.txn, grosze: 1500, messageId: 'flight' })).outcome, 'accepted')
  await jobsOk()
  assert.ok(await checkedAt(flight.orderId))
  assert.deepEqual(await externalAlerts(flight.orderId), [])

  const old = await paidAtMock('extold')
  const { data: o } = await db().from('orders').select('event_id').eq('id', old.orderId).single()
  assert.ifError((await db().from('registration_settings').update({ event_date: '2025-01-01' }).eq('event_id', o.event_id)).error)
  await jobsOk()
  assert.equal(await checkedAt(old.orderId), null, 'outside the window: never asked about')
})

// ---------------------------------------------------------------- Task 5 review M3–M5

async function whileRefusing(table, when, condition, fn) {
  const name = `test_refuse_${crypto.randomBytes(4).toString('hex')}`
  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  try {
    await sql.unsafe(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN IF ${condition} THEN RAISE EXCEPTION 'test_refused'; END IF; RETURN NEW; END $f$`)
    await sql.unsafe(`CREATE TRIGGER ${name} BEFORE ${when} ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.${name}()`)
    return await fn()
  } finally {
    await sql.unsafe(`DROP TRIGGER IF EXISTS ${name} ON public.${table}`)
    await sql.unsafe(`DROP FUNCTION IF EXISTS public.${name}()`)
    await sql.end()
  }
}

test('O-41 M5 a runner_notified_at claim that keeps failing in the job → one refund_email_failed alert over several runs, and the e-mail once it works', async () => {
  const event = await paidEvent()
  const e = await paidEntry(event)
  const id = await unknownRefund(e, 1000)
  await rpcOk('resolve_organizer_refund', { p_refund_id: id, p_outcome: 'accepted', p_note: 'panel dpay' })
  await whileRefusing('refunds', 'UPDATE',
    `OLD.runner_notified_at IS NULL AND NEW.runner_notified_at IS NOT NULL AND NEW.id = '${id}'`,
    async () => { await jobsOk(); await jobsOk(); await jobsOk() })
  const alerts = await rows('operator_alerts', { order_id: e.orderId, kind: 'refund_email_failed' })
  assert.equal(alerts.length, 1, 'deduplicated per refund')
  assert.equal(alerts[0].payload.step, 'claim')
  assert.equal((await refundRow(id)).runner_notified_at, null)
  await jobsOk()
  assert.equal((await waitForMail(e.email)).filter((m) => m.subject.startsWith('Zwrot ')).length, 1)
})

test('O-41 M4 a row whose e-mail arguments cannot be read → one refund_email_args alert, deduplicated; the next row still gets its e-mail', async () => {
  const event = await paidEvent()
  const bad = await paidEntry(event)
  const good = await paidEntry(event)
  const badId = await unknownRefund(bad, 1000)
  const goodId = await unknownRefund(good, 1000)
  await rpcOk('resolve_organizer_refund', { p_refund_id: badId, p_outcome: 'accepted', p_note: 'panel dpay' })
  await rpcOk('resolve_organizer_refund', { p_refund_id: goodId, p_outcome: 'accepted', p_note: 'panel dpay' })
  // The older row first in the step's order; its line read fails every time (a refusing SELECT is not
  // possible through a trigger, so the line id is replaced by one PostgREST rejects as a uuid).
  assert.ifError((await db().from('refunds').update({ responded_at: ago(HOUR) }).eq('id', badId)).error)
  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  try {
    await sql`alter table public.refunds disable trigger user`
    await sql`update public.refunds set order_line_id = null where id = ${badId}`
  } finally {
    await sql`alter table public.refunds enable trigger user`
    await waitForRest(['refunds', 'participants'])
    await sql.end({ timeout: 1 })
  }
  await jobsOk()
  await jobsOk()
  const alerts = await rows('operator_alerts', { order_id: bad.orderId, kind: 'refund_email_args_failed' })
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].payload.refundId, badId)
  assert.equal((await waitForMail(good.email)).filter((m) => m.subject.startsWith('Zwrot ')).length, 1)
  assert.ok((await refundRow(goodId)).runner_notified_at)
  assert.equal((await refundRow(badId)).runner_notified_at, null)
})

test('O-41 M3 a run with too little budget left for a send defers refund_emails and claims nothing', async () => {
  const env = { PIPELINE_ALERT_EMAIL: OPERATOR, EMAIL_CAPTURE_URL: `http://127.0.0.1:${CAPTURE_PORT}/send`, PUBLIC_SITE_URL: 'http://localhost:5173' }
  const hadDeno = 'Deno' in globalThis
  const prev = globalThis.Deno
  globalThis.Deno = { env: { get: (k) => env[k] } }
  try {
    const event = await paidEvent()
    const e = await paidEntry(event)
    const id = await unknownRefund(e, 1000)
    await rpcOk('resolve_organizer_refund', { p_refund_id: id, p_outcome: 'accepted', p_note: 'panel dpay' })
    const data = await runJobsAndBeat(db(), jobsSettings(env), { budgetMs: 5_000 })
    assert.ok(data.deferred.includes('refund_emails'), JSON.stringify(data))
    assert.equal(data.refundEmails, 0)
    assert.equal((await refundRow(id)).runner_notified_at, null, 'unclaimed: the next run sends it')
  } finally {
    if (hadDeno) globalThis.Deno = prev
    else delete globalThis.Deno
  }
  await jobsOk()
})
