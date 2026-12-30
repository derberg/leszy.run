// F-28: isEmailRetired answers only what it read. A read error is an error, never „not retired”: each caller
// then stops (tests/registration/*.test.js › F-28 …).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hashEmail, isEmailRetired } from '../../../supabase/functions/_shared/deletedEmails.js'

const client = (answer) => {
  const query = { select: () => query, eq: () => query, maybeSingle: async () => answer }
  return { from: () => query }
}

test('F-28 isEmailRetired: retired, not retired, and a read error is thrown', async () => {
  assert.equal(await isEmailRetired(client({ data: { email_hash: await hashEmail('a@b.example') }, error: null }), 'a@b.example'), true)
  assert.equal(await isEmailRetired(client({ data: null, error: null }), 'a@b.example'), false)
  const error = { code: '57014', message: 'canceling statement due to statement timeout' }
  await assert.rejects(isEmailRetired(client({ data: null, error }), 'a@b.example'), (e) => e === error || e.cause === error)
})
