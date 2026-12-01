// E-mail delivery issues, task 4: the sendgrid-events webhook against the local stack (spec §2).
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { admin, localEnv, sessionFor } from './helpers/stack.js'
import { acceptAgreement, createPublishedFreeEvent } from './helpers/registrationFixtures.js'
import { sendgridSign } from './fixtures/sendgridWebhookKey.js'

const db = () => admin()
const nowTs = () => String(Math.floor(Date.now() / 1000))

let owner
before(async () => {
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})

async function freeRunner() {
  const event = await createPublishedFreeEvent(owner)
  const { data: consents } = await db().from('event_consents').select('id').eq('event_id', event.eventId)
  const email = `webhook-${crypto.randomBytes(4).toString('hex')}@test.local`
  const { data, error } = await db().rpc('register_free', {
    p_category_id: event.categoryIds[0],
    p_people: [{ firstName: 'Ola', lastName: 'Leśna', birthDate: '1990-05-01', gender: 'K', email, phone: '600100200', club: 'Klub' }],
    p_profile_id: null,
    p_meta: { consentIds: consents.map((c) => c.id), ip: '203.0.113.9', userAgent: 'UA' },
  })
  assert.ifError(error)
  return { eventId: event.eventId, regId: data.registrations[0].id, email }
}

function sgEvent({ eventId, regId, email }, over = {}) {
  return {
    email,
    timestamp: Math.floor(Date.now() / 1000) - 5,
    event: 'bounce',
    type: 'bounce',
    reason: `550 5.1.1 <${email}>: user unknown`,
    sg_event_id: `sg-${crypto.randomUUID()}`,
    sg_message_id: `msg-${crypto.randomUUID()}`,
    app: 'leszyrun',
    kind: 'free_confirmation',
    to_role: 'runner',
    event_id: eventId,
    registration_ids: regId,
    ...over,
  }
}

async function post(raw, { ts = nowTs(), sign = true, signature } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (sign) {
    headers['X-Twilio-Email-Event-Webhook-Timestamp'] = ts
    headers['X-Twilio-Email-Event-Webhook-Signature'] = signature ?? sendgridSign(ts, raw)
  }
  const res = await fetch(`${localEnv().functionsUrl}/sendgrid-events`, { method: 'POST', headers, body: raw })
  return { status: res.status, body: await res.json().catch(() => null) }
}

async function rowsFor(regId) {
  const { data, error } = await db().from('email_delivery_events').select('*').eq('registration_id', regId)
  assert.ifError(error)
  return data
}

test('a signed event for a real registration stores one masked row; the same post again stores none', async () => {
  const runner = await freeRunner()
  const ev = sgEvent(runner)
  const raw = JSON.stringify([ev, { ...ev, app: undefined, sg_event_id: 'zatyrani-1' }, { ...ev, event: 'open', sg_event_id: 'open-1' }])
  const first = await post(raw)
  assert.equal(first.status, 200)
  assert.deepEqual(first.body, { stored: 1 })
  const rows = await rowsFor(runner.regId)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].outcome, 'bounced')
  assert.equal(rows[0].event_id, runner.eventId)
  assert.equal(rows[0].address_sha256, crypto.createHash('sha256').update(runner.email.toLowerCase(), 'utf8').digest('hex'))
  assert.ok(!rows[0].reason.includes('@'), 'the address in the reason is masked')

  const again = await post(raw)
  assert.equal(again.status, 200)
  assert.deepEqual(again.body, { stored: 0 })
  assert.equal((await rowsFor(runner.regId)).length, 1)
})

test('a registration id that does not exist is skipped, the rest of the batch is stored', async () => {
  const runner = await freeRunner()
  const ghost = crypto.randomUUID()
  const raw = JSON.stringify([sgEvent(runner, { registration_ids: `${runner.regId},${ghost}` }), sgEvent({ ...runner, regId: ghost })])
  const res = await post(raw)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { stored: 1 })
  assert.equal((await rowsFor(runner.regId)).length, 1)
  assert.equal((await rowsFor(ghost)).length, 0)
})

test('a malformed or unparsable signed body is answered 200 and stores nothing', async () => {
  const runner = await freeRunner()
  assert.deepEqual(await post('not json'), { status: 200, body: { stored: 0 } })
  const raw = JSON.stringify([sgEvent(runner, { kind: 'nope' }), sgEvent(runner, { event_id: 'x' })])
  assert.deepEqual(await post(raw), { status: 200, body: { stored: 0 } })
  assert.equal((await rowsFor(runner.regId)).length, 0)
})

test('a wrong signature, an 11-minute-old timestamp or no signature is 403 and stores nothing', async () => {
  const runner = await freeRunner()
  const raw = JSON.stringify([sgEvent(runner)])
  const ts = nowTs()
  const wrong = await post(raw, { ts, signature: sendgridSign(ts, raw.replace('bounce', 'deliv')) })
  assert.equal(wrong.status, 403)
  const old = String(Number(nowTs()) - 11 * 60)
  assert.equal((await post(raw, { ts: old })).status, 403)
  assert.equal((await post(raw, { sign: false })).status, 403)
  assert.equal((await rowsFor(runner.regId)).length, 0)
})
