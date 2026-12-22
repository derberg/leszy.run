// PA-8 (docs/registration/scenario-matrix.md): the operator digest sends one e-mail per group of alerts;
// a group the sender refuses stays unmarked, the others go out and are marked. No database, no network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { digest } from '../../../supabase/functions/_shared/registration/jobsRun.js'

function fakeAdmin(alerts) {
  const marked = []
  const query = (result, onIn) => {
    const q = { select: () => q, is: () => q, order: () => q, limit: () => q, in: (_c, ids) => { onIn?.(ids); return q }, then: (ok) => ok(result) }
    return q
  }
  return {
    marked,
    from: (table) => (table === 'refunds'
      ? query({ data: [{ id: 'r-1', profiles: { username: 'jan' } }], error: null })
      : { select: () => query({ data: alerts, error: null }), update: () => query({ error: null }, (ids) => marked.push(...ids)) }),
  }
}
const at = '2027-04-02T09:45:00Z'
const ALERTS = [
  { id: 'a-pay', kind: 'payout_changed', payload: { scope: 'club', club: 'K', new: 'PL27 … 0001', panel: true }, created_at: at },
  { id: 'a-ref', kind: 'refund_made', order_id: 'o-1', payload: { refundId: 'r-1', grosze: 100 }, created_at: at },
  { id: 'a-old', kind: 'late_refund', order_id: 'o-2', payload: null, created_at: at },
]

test('PA-8 every group sent: three e-mails, all marked, the refund names who ordered it', async () => {
  const admin = fakeAdmin(ALERTS)
  const sent = []
  assert.equal(await digest(admin, 'op@test.local', { send: async (m) => { sent.push(m) } }), 3)
  assert.equal(sent.length, 3)
  assert.ok(sent.some((m) => m.text.includes('zlecił(a): jan')))
  assert.deepEqual(admin.marked.sort(), ['a-old', 'a-pay', 'a-ref'])
})

test('PA-8 one group refused: the run reports it, the others are sent and marked, the refused one stays for the next run', async () => {
  const admin = fakeAdmin(ALERTS)
  const send = async (m) => (m.subject.startsWith('Zwroty') ? { ok: false, status: 500 } : { ok: true })
  await assert.rejects(digest(admin, 'op@test.local', { send }), /500/)
  assert.deepEqual(admin.marked.sort(), ['a-old', 'a-pay'])
})
