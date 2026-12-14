import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyApprovals } from '../src/lib/autoApprove.js'

// A stub of the few supabase-js calls applyApprovals makes. `updated` decides
// which ids the guarded UPDATE returns; `auditError` fails the audit insert.
function stubClient({ updated = () => true, updateError = null, auditError = null } = {}) {
  const calls = { updates: [], audits: [] }
  const client = {
    from(table) {
      if (table === 'admin_actions') {
        return {
          insert(row) {
            calls.audits.push(row)
            return Promise.resolve({ error: auditError })
          },
        }
      }
      const q = { table, values: null, filters: [] }
      const chain = {
        update(values) { q.values = values; return chain },
        eq(col, val) { q.filters.push(['eq', col, val]); return chain },
        is(col, val) { q.filters.push(['is', col, val]); return chain },
        select() {
          calls.updates.push(q)
          const id = q.filters.find((f) => f[1] === 'id')[2]
          if (updateError) return Promise.resolve({ data: null, error: { message: updateError } })
          return Promise.resolve({ data: updated(id) ? [{ id }] : [], error: null })
        },
      }
      return chain
    },
  }
  return { client, calls }
}

const rows = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]

test('approves with the guarded update and one audit row each', async () => {
  const { client, calls } = stubClient()
  const res = await applyApprovals(client, rows, '2026-12-14T10:00:00.000Z')
  assert.deepEqual(res.approved, ['a', 'b'])
  assert.deepEqual(res.failures, [])
  const u = calls.updates[0]
  assert.equal(u.table, 'calendar_events')
  assert.deepEqual(u.values, { status: 'active', updated_at: '2026-12-14T10:00:00.000Z' })
  assert.deepEqual(u.filters, [['eq', 'id', 'a'], ['eq', 'status', 'pending'], ['is', 'snoozed_at', null]])
  assert.equal(calls.audits.length, 2)
  assert.equal(calls.audits[0].action, 'approve_calendar_event')
  assert.equal(calls.audits[0].target_id, 'a')
  assert.deepEqual(calls.audits[0].payload, { auto: true, via: 'run-auto-approve' })
})

test('a row no longer pending or snoozed meanwhile is skipped, not audited', async () => {
  const { client, calls } = stubClient({ updated: (id) => id !== 'b' })
  const res = await applyApprovals(client, rows, '2026-12-14T10:00:00.000Z')
  assert.deepEqual(res.approved, ['a'])
  assert.deepEqual(res.skipped, ['b'])
  assert.equal(calls.audits.length, 1)
})

test('a failed update is a failure', async () => {
  const { client } = stubClient({ updateError: 'boom' })
  const res = await applyApprovals(client, rows, '2026-12-14T10:00:00.000Z')
  assert.equal(res.failures.length, 2)
  assert.equal(res.failures[0].stage, 'update')
})

test('a failed audit insert is reported as a failure, the approval stays', async () => {
  const { client } = stubClient({ auditError: { message: 'audit down' } })
  const res = await applyApprovals(client, rows, '2026-12-14T10:00:00.000Z')
  assert.deepEqual(res.approved, ['a', 'b'])
  assert.equal(res.failures.length, 2)
  assert.equal(res.failures[0].stage, 'audit')
  assert.equal(res.failures[0].error, 'audit down')
})
