// Extras shop, task 10: did a payment reach an order that ended, and is it going back (refundedTotals.js)?
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { latePaymentOf } from '../../../supabase/functions/_shared/registration/refundedTotals.js'

/** A client whose reads answer `tables[name]`: rows, or an Error for a failed read. */
const client = (tables) => ({
  from(name) {
    const answer = tables[name] ?? []
    const query = {
      select: () => query, eq: () => query, neq: () => query, limit: () => query,
      then: (ok, no) => Promise.resolve(answer instanceof Error ? { data: null, error: answer } : { data: answer, error: null }).then(ok, no),
    }
    return query
  },
})
const read = (tables) => latePaymentOf(client(tables), 'order')
const ATTEMPT = [{ id: 'a' }]
const refund = (dpay_status, payment_attempt_id = 'a') => ({ payment_attempt_id, dpay_status })

test('SH-110 a payment is told whatever became of its refund', async () => {
  assert.equal(await read({}), 'none')
  for (const s of ['accepted', 'pending']) {
    assert.equal(await read({ payment_attempts: ATTEMPT, refunds: [refund(s)] }), 'returning', s)
  }
  for (const s of ['rejected', 'unknown']) {
    assert.equal(await read({ payment_attempts: ATTEMPT, refunds: [refund(s)] }), 'unclear', s)
  }
  assert.equal(await read({ payment_attempts: ATTEMPT }), 'unclear', 'no refund of it at all')
  assert.equal(await read({ payment_attempts: [{ id: 'a' }, { id: 'b' }], refunds: [refund('accepted')] }), 'unclear', 'one of two payments')
  assert.equal(await read({ payment_attempts: [{ id: 'a' }, { id: 'b' }], refunds: [refund('accepted'), refund('rejected', 'b')] }), 'unclear')
  assert.equal(await read({ operator_alerts: [{ id: 'x' }] }), 'unclear', 'another amount than the order\'s arrived')
})

test('SH-110 a refund short of dpay balance is on its way only while the job still retries it', async () => {
  const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString()
  const short = (over) => read({ payment_attempts: ATTEMPT, refunds: [{ ...refund('insufficient_balance'), next_retry_at: null, requested_at: at(-70), responded_at: at(-69), ...over }] })
  assert.equal(await short({ next_retry_at: at(30) }), 'returning', 'a retry is scheduled')
  assert.equal(await short({ next_retry_at: at(-2) }), 'returning', 'a retry is due')
  assert.equal(await short({ requested_at: at(-1) }), 'returning', 'a retry is running: claimed, not answered yet')
  assert.equal(await short({}), 'unclear', 'the job gave up (refund_retry_exhausted)')
  assert.equal(await short({ requested_at: at(-20), responded_at: at(-80) }), 'unclear', 'claimed and never answered (refund_stalled)')
})

test('SH-110 a failed read never says that nothing was paid', async () => {
  const { error } = console
  console.error = () => {}
  try {
    for (const t of ['payment_attempts', 'refunds', 'operator_alerts']) assert.equal(await read({ [t]: new Error('down') }), 'unknown', t)
  } finally { console.error = error }
})
