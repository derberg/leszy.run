// PA-1…PA-5, PA-7, PA-9 (docs/registration/scenario-matrix.md): the operator hears of a changed payout account and
// of every accepted organizer refund (migration 20261222180000_payout_refund_operator_alerts.sql).
// The alerts come from triggers, so a write past the panel is alerted too. LOCAL stack only.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { clearMessages, messagesTo, startCapture } from './helpers/emailCapture.js'
import { acceptAgreement, callFn, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { dpayMode, dpayReset, payMock, startDpayMock } from './helpers/dpayControl.js'
import { attemptFor, confirmOk, db, one, orderOk, rows, runnerEmail, setSettings } from './helpers/orders.js'
import { nodeDpay } from './helpers/organizerRefund.js'
import { registerTransaction } from '../../supabase/functions/_shared/dpay.js'

const OPERATOR = 'operator@leszy.test' // PIPELINE_ALERT_EMAIL in functions.env
const JOBS_SECRET = readFileSync(new URL('./functions.env', import.meta.url), 'utf8')
  .match(/^REGISTRATION_JOBS_SECRET=(.*)$/m)?.[1]?.trim()
const IBAN_A = 'PL61109010140000071219812874'
const IBAN_B = 'PL27114020040000300201355387'
const MASK_A = 'PL61 … 2874'
const MASK_B = 'PL27 … 5387'
const BIEG = [{ name: 'Bieg 9 km', discipline: 'run', distanceLabel: '9 km', startTime: '10:00', capacity: 200 }]

let owner, clubId, stopCapture, stopMock

async function clearPayout() {
  for (const t of ['club_payout_details', 'club_payout_history']) {
    const { error } = await db().from(t).delete().eq('club_id', clubId)
    assert.ifError(error)
  }
}
const clearAlerts = async () => {
  const { error } = await db().from('operator_alerts').update({ emailed_at: new Date().toISOString() }).is('emailed_at', null)
  assert.ifError(error)
}
let saved
before(async () => {
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  clubId = await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
  saved = (await rows('club_payout_details', { club_id: clubId }))[0] ?? null
})
after(async () => {
  await clearPayout()
  if (saved) await db().from('club_payout_details').insert(saved)
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})
beforeEach(async () => { await dpayReset(); await clearPayout(); await clearAlerts(); await clearMessages() })

const save = (over = {}) => callFn('update-club-payout', owner, {
  clubId, legalName: 'Zatyrani Test Sp. z o.o.', nip: '5260250274', krs: '', iban: IBAN_A, address: 'ul. Leśna 1, 00-001 Warszawa', ...over,
})
const fresh = async (kind) => (await rows('operator_alerts', { kind })).filter((a) => !a.emailed_at)
  .sort((a, b) => a.created_at.localeCompare(b.created_at))
const paidEvent = () => createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': 6000 }, competitions: BIEG })

async function paidEntry(event) {
  const email = runnerEmail('alert')
  const out = await orderOk(event, { emails: [email] })
  const { transactionId } = await registerTransaction(nodeDpay(), { orderId: out.orderId, grosze: out.total })
  await attemptFor(out.orderId, out.total, transactionId)
  await dpayMode({ dropIpn: true })
  await payMock(transactionId, 'paid')
  await dpayMode({ dropIpn: false })
  await confirmOk(out.orderId, transactionId, out.total)
  const [l] = await rows('order_lines', { order_id: out.orderId })
  return { orderId: out.orderId, lineId: l.id, email }
}
async function jobs() {
  const res = await fetch(`${localEnv().functionsUrl}/registration-jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-jobs-secret': JOBS_SECRET }, body: '{}',
  })
  const body = await res.json()
  assert.equal(res.status, 200, JSON.stringify(body))
  return body.data
}

test('PA-1 the owner changes the club account in the panel: one masked alert per real change, none when only the address changed', async () => {
  assert.equal((await save()).status, 200)
  assert.equal((await save({ address: 'ul. Nowa 2, 00-001 Warszawa' })).status, 200)
  assert.equal((await save({ iban: IBAN_B })).status, 200)
  const alerts = (await fresh('payout_changed')).map((a) => a.payload)
  assert.deepEqual(alerts.map((p) => [p.scope, p.old, p.new, p.panel]), [['club', null, MASK_A, true], ['club', MASK_A, MASK_B, true]])
  const text = JSON.stringify(alerts)
  for (const secret of [IBAN_A, IBAN_B, '5260250274']) assert.ok(!text.includes(secret), secret)
})

test('PA-2 a write straight to the table is alerted as made outside the panel, a deleted row too', async () => {
  await save()
  await clearAlerts()
  assert.ifError((await db().from('club_payout_details').update({ iban: IBAN_B }).eq('club_id', clubId)).error)
  assert.ifError((await db().from('club_payout_details').delete().eq('club_id', clubId)).error)
  const alerts = (await fresh('payout_changed')).map((a) => a.payload)
  assert.deepEqual(alerts.map((p) => [p.old, p.new, p.panel]), [[MASK_A, MASK_B, false], [MASK_B, null, false]])
})

test('PA-3 an event switches to another account and back; the first save of „konto klubu” is no change; a payout due now is named', async () => {
  await save()
  const event = await paidEvent()
  await clearAlerts()
  const put = (body) => callFn('update-event-payout', owner, { eventId: event.eventId, ...body })
  assert.equal((await put({ mode: 'club' })).status, 200)
  assert.deepEqual(await fresh('payout_changed'), [])

  await paidEntry(event)
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date())
  await setSettings(event.eventId, { event_date: today })
  const custom = await put({ mode: 'custom', recipient: 'Fundacja Testowa', taxId: '5260250274', iban: IBAN_B, title: 'Zbiórka' })
  assert.equal(custom.status, 200, JSON.stringify(custom.body))
  assert.equal((await put({ mode: 'club' })).status, 200)
  const [to, back] = (await fresh('payout_changed')).map((a) => a.payload)
  assert.deepEqual([to.scope, to.oldMode, to.newMode, to.new, to.panel], ['event', 'club', 'custom', MASK_B, true])
  assert.deepEqual(to.due.map((d) => d.date), [today])
  assert.deepEqual([back.oldMode, back.newMode, back.old, back.panel], ['custom', 'club', MASK_B, true])
  assert.ok(!JSON.stringify(to).includes('Fundacja'), 'the recipient is not named')
})

test('PA-4 an accepted organizer refund raises refund_made once; a rejected one raises none', async () => {
  const event = await paidEvent()
  const e = await paidEntry(event)
  const refund = (grosze) => callFn('organizer-refund', owner, { lineId: e.lineId, grosze, requestKey: crypto.randomUUID() })
  await dpayMode({ refundRejected: true })
  assert.equal((await refund(1000)).status, 409)
  assert.equal((await rows('operator_alerts', { order_id: e.orderId, kind: 'refund_made' })).length, 0)
  await dpayMode({ refundRejected: false })
  const ok = await refund(2000)
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  const made = await rows('operator_alerts', { order_id: e.orderId, kind: 'refund_made' })
  assert.equal(made.length, 1)
  assert.deepEqual([made[0].payload.refundId, made[0].payload.grosze, made[0].payload.source], [ok.body.data.refundId, 2000, 'organizer'])
  assert.ok(!JSON.stringify(made[0].payload).includes(e.email))
})

test('PA-5 registration-jobs e-mails the account change, the refunds and the other alerts separately, each once', async () => {
  const event = await paidEvent()
  const e = await paidEntry(event)
  await clearAlerts()
  await save()
  assert.equal((await callFn('organizer-refund', owner, { lineId: e.lineId, grosze: 2000, requestKey: crypto.randomUUID() })).status, 200)
  const marker = `probe-${crypto.randomUUID()}`
  assert.ifError((await db().from('operator_alerts').insert({ kind: 'probe', payload: { marker } })).error)
  await jobs()
  await jobs()
  const mails = await messagesTo(OPERATOR)
  const payout = mails.filter((m) => m.subject.startsWith('[ALERT] Zmiana konta do wypłat'))
  const refunds = mails.filter((m) => m.subject.startsWith('Zwroty: '))
  const rest = mails.filter((m) => m.text.includes(marker))
  assert.deepEqual([payout.length, refunds.length, rest.length], [1, 1, 1], mails.map((m) => m.subject).join(' | '))
  assert.ok(payout[0].text.includes(MASK_A) && !payout[0].text.includes(IBAN_A))
  assert.ok(refunds[0].text.includes(e.orderId) && /20,00/.test(refunds[0].text))
  const username = (await one('profiles', { email: 'owner@zatyrani-test.local' })).username
  assert.ok(refunds[0].text.includes(`zlecił(a): ${username}`), refunds[0].text)
  assert.ok(!rest[0].text.includes('refund_made') && !rest[0].text.includes('payout_changed'))
})

test('PA-7 an alert that cannot be stored blocks neither the payout save nor the refund', async () => {
  const event = await paidEvent()
  const e = await paidEntry(event)
  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  try {
    await sql`alter table public.operator_alerts add constraint pa7_refuse check (kind not in ('payout_changed', 'refund_made')) not valid`
    assert.equal((await save()).status, 200)
    assert.equal((await one('club_payout_details', { club_id: clubId })).iban, IBAN_A)
    const r = await callFn('organizer-refund', owner, { lineId: e.lineId, grosze: 2000, requestKey: crypto.randomUUID() })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal((await one('refunds', { id: r.body.data.refundId })).dpay_status, 'accepted')
    assert.deepEqual([...await fresh('payout_changed'), ...await fresh('refund_made')], [])
  } finally {
    await sql`alter table public.operator_alerts drop constraint if exists pa7_refuse`
    await sql.end()
  }
})

test('PA-9 a payout row moved to another event or club straight in the table: both sides are alerted', async () => {
  const [a, b] = [await paidEvent(), await paidEvent()]
  const custom = await callFn('update-event-payout', owner, { eventId: a.eventId, mode: 'custom', recipient: 'Fundacja Testowa', taxId: '5260250274', iban: IBAN_B, title: 'Zbiórka' })
  assert.equal(custom.status, 200, JSON.stringify(custom.body))
  await clearAlerts()
  assert.ifError((await db().from('event_payout_details').update({ event_id: b.eventId }).eq('event_id', a.eventId)).error)
  const moved = (await fresh('payout_changed')).map((x) => x.payload)
  const side = (id) => { const p = moved.find((x) => x.eventId === id); return [p?.oldMode, p?.newMode, p?.old, p?.new, p?.panel] }
  assert.equal(moved.length, 2)
  assert.deepEqual(side(a.eventId), ['custom', 'club', MASK_B, null, false])
  assert.deepEqual(side(b.eventId), ['club', 'custom', null, MASK_B, false])
  await clearAlerts()
  assert.ifError((await db().from('event_payout_details').delete().eq('event_id', b.eventId)).error)
  assert.equal((await fresh('payout_changed')).length, 1, 'a deleted custom row')

  await save()
  await clearAlerts()
  const other = (await one('clubs', { slug: 'inny-klub' })).id
  assert.ifError((await db().from('club_payout_details').update({ club_id: other }).eq('club_id', clubId)).error)
  const clubs = (await fresh('payout_changed')).map((x) => x.payload)
  assert.ifError((await db().from('club_payout_details').delete().eq('club_id', other)).error)
  assert.deepEqual(clubs.map((p) => [p.clubId, p.old, p.new]).sort(), [[clubId, MASK_A, null], [other, null, MASK_A]].sort())
})
