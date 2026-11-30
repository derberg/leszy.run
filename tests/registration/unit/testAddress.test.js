import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isUndeliverableTestAddress } from '../../../supabase/functions/_shared/testAddress.js'

test('the smoke suite addresses are never sent', () => {
  for (const a of ['test-x-1-abc@test.leszy.run', 'e2e-x@TEST.leszy.run', 'throttle-test-1@invalid.test',
    'a@foo.invalid', 'a@example', 'a@b.example', 'a@localhost']) {
    assert.equal(isUndeliverableTestAddress(a), true, a)
  }
})

test('real addresses are sent', () => {
  for (const a of ['jan@wp.pl', 'lukasz@leszy.run', 'a@test.pl', 'a@latest.com', 'a@test.leszy.run.pl',
    'a@example.com', 'a@mytest.leszy.run', '', null]) {
    assert.equal(isUndeliverableTestAddress(a), false, String(a))
  }
})

// Through the real sender: SendGrid is never called for a test address, and the
// caller gets SendGrid's own success answer.
import { afterEach } from 'node:test'
import { sendEmail, sendEmailToEach } from '../../../supabase/functions/_shared/email.js'

const realFetch = globalThis.fetch
const realDeno = globalThis.Deno
afterEach(() => { globalThis.fetch = realFetch; globalThis.Deno = realDeno })

function stubSendGrid() {
  const env = { SENDGRID_API_KEY: 'k', SENDGRID_FROM_EMAIL: 'from@example.com' }
  globalThis.Deno = { env: { get: (k) => env[k] } }
  const sent = []
  globalThis.fetch = async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response('', { status: 202 }) }
  return sent
}

test('a test address is answered 202 and never reaches SendGrid', async () => {
  const sent = stubSendGrid()
  assert.deepEqual(await sendEmail({ to: 'test-1@test.leszy.run', subject: 's', text: 't' }), { ok: true, status: 202 })
  assert.equal(sent.length, 0)
})

test('a mixed list sends to the real addresses only', async () => {
  const sent = stubSendGrid()
  await sendEmailToEach(['a@wp.pl', 'x@invalid.test', 'b@gmail.com'], { subject: 's', text: 't' })
  assert.deepEqual(sent[0].personalizations.map((p) => p.to[0].email), ['a@wp.pl', 'b@gmail.com'])
})

test('a real address is still sent', async () => {
  const sent = stubSendGrid()
  await sendEmail({ to: 'a@wp.pl', subject: 's', text: 't' })
  assert.equal(sent.length, 1)
})
