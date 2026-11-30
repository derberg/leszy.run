// E-mail delivery issues, task 4: SendGrid's signed event webhook (spec §2).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { verifySendGridSignature, eventRows } from '../../../supabase/functions/_shared/sendgridEvents.js'
import { SENDGRID_TEST_PUBLIC_KEY, sendgridSign } from '../fixtures/sendgridWebhookKey.js'

const now = Date.UTC(2026, 10, 30, 12, 0, 0)
const ts = String(Math.floor(now / 1000))
const body = JSON.stringify([{ email: 'a@b.pl', event: 'delivered', sg_event_id: 'x' }])
const verify = (over = {}) => verifySendGridSignature({
  publicKeyB64: SENDGRID_TEST_PUBLIC_KEY, signatureB64: sendgridSign(ts, body), timestamp: ts, rawBody: body, now, ...over,
})

test('a body signed with the key verifies', async () => {
  assert.equal(await verify(), true)
})

test('one changed byte, another timestamp, a malformed or missing signature fail', async () => {
  assert.equal(await verify({ rawBody: body.replace('a@b.pl', 'a@c.pl') }), false)
  assert.equal(await verify({ timestamp: String(Number(ts) + 1) }), false)
  assert.equal(await verify({ signatureB64: 'not base64 at all!!' }), false)
  assert.equal(await verify({ signatureB64: '' }), false)
  assert.equal(await verify({ signatureB64: null }), false)
  assert.equal(await verify({ timestamp: null }), false)
  assert.equal(await verify({ publicKeyB64: 'garbage' }), false)
})

test('a timestamp more than 600 s from now fails, even signed', async () => {
  const old = String(Number(ts) - 601)
  assert.equal(await verify({ timestamp: old, signatureB64: sendgridSign(old, body) }), false)
  const edge = String(Number(ts) - 600)
  assert.equal(await verify({ timestamp: edge, signatureB64: sendgridSign(edge, body) }), true)
  const future = String(Number(ts) + 601)
  assert.equal(await verify({ timestamp: future, signatureB64: sendgridSign(future, body) }), false)
})

const reg1 = crypto.randomUUID()
const reg2 = crypto.randomUUID()
const eventId = crypto.randomUUID()
const orderId = crypto.randomUUID()
const base = (over = {}) => ({
  email: 'User@WP.pl',
  timestamp: 1764500000,
  event: 'delivered',
  sg_event_id: 'sg-1',
  sg_message_id: 'msg-1.filter',
  app: 'leszyrun',
  kind: 'order_confirmation',
  to_role: 'buyer',
  event_id: eventId,
  registration_ids: reg1,
  order_id: orderId,
  ...over,
})
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

test('eventRows maps a delivered event to one row', async () => {
  const rows = await eventRows([base({ ref_id: 'r-1' })])
  assert.deepEqual(rows, [{
    registration_id: reg1,
    event_id: eventId,
    order_id: orderId,
    kind: 'order_confirmation',
    ref_id: 'r-1',
    to_role: 'buyer',
    outcome: 'delivered',
    reason: null,
    address_sha256: sha('user@wp.pl'),
    sg_event_id: 'sg-1',
    sg_message_id: 'msg-1.filter',
    occurred_at: new Date(1764500000 * 1000).toISOString(),
  }])
})

test('eventRows drops a zatyrani event (no app), an open, deferred or processed event, and one with no registration', async () => {
  const noApp = base(); delete noApp.app
  const noRegs = base(); delete noRegs.registration_ids
  const rows = await eventRows([
    noApp, base({ app: 'zatyrani' }), base({ event: 'open' }), base({ event: 'deferred' }), base({ event: 'processed' }),
    noRegs, base({ registration_ids: '' }),
  ])
  assert.deepEqual(rows, [])
})

test('eventRows maps bounce/blocked to blocked, other bounces to bounced, dropped to dropped', async () => {
  const rows = await eventRows([
    base({ event: 'bounce', type: 'blocked', sg_event_id: 'a', reason: 'blocked' }),
    base({ event: 'bounce', type: 'bounce', sg_event_id: 'b', reason: 'no' }),
    base({ event: 'bounce', sg_event_id: 'c' }),
    base({ event: 'dropped', sg_event_id: 'd', reason: 'Bounced Address' }),
  ])
  assert.deepEqual(rows.map((r) => r.outcome), ['blocked', 'bounced', 'bounced', 'dropped'])
  assert.equal(rows[3].reason, 'Bounced Address')
})

test('eventRows masks the address in the reason and cuts it to 300 characters', async () => {
  const [row] = await eventRows([base({ event: 'bounce', reason: '550 5.1.1 <user@wp.pl>: Recipient address rejected' })])
  assert.equal(row.reason, '550 5.1.1 <[email]>: Recipient address rejected')
  assert.ok(!row.reason.includes('wp.pl'))
  const [long] = await eventRows([base({ event: 'bounce', reason: 'x'.repeat(500) })])
  assert.equal(long.reason.length, 300)
})

test('eventRows explodes registration_ids into one row per registration', async () => {
  const rows = await eventRows([base({ registration_ids: `${reg1},${reg2}` })])
  assert.deepEqual(rows.map((r) => r.registration_id), [reg1, reg2])
  assert.ok(rows.every((r) => r.sg_event_id === 'sg-1'))
  const dup = await eventRows([base({ registration_ids: `${reg1}, ${reg1}` })])
  assert.equal(dup.length, 1)
})

test('eventRows drops malformed events rather than storing them', async () => {
  const rows = await eventRows([
    base({ registration_ids: `${reg1},not-a-uuid` }),
    base({ event_id: 'nope' }),
    base({ kind: 'secret_kind' }),
    base({ to_role: 'boss' }),
    base({ sg_event_id: '' }),
    base({ email: '' }),
    base({ timestamp: 'yesterday' }),
    base({ order_id: 'not-a-uuid' }),
    null, 'string', 42,
  ])
  assert.deepEqual(rows, [])
})

test('eventRows ignores a non-array payload', async () => {
  assert.deepEqual(await eventRows({ event: 'delivered' }), [])
  assert.deepEqual(await eventRows(null), [])
})
