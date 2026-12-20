// admin_actions.admin_user_id references auth.users(id), and this app creates no auth.users rows
// (a session's userId is a profiles id). A profile id there fails the insert with 23503, and
// logAdminAction only logs the error, so the admin review of a contribution wrote no audit row.
// The helper keeps admin_user_id NULL and puts the admin's profile id in the payload.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { logAdminAction } from '../../../supabase/functions/_shared/admin-audit.js'

const PROFILE_ID = '3f1c2a9e-1b2c-4d5e-8f90-123456789abc'

function fakeClient() {
  const rows = []
  return {
    rows,
    from(table) {
      return { insert: async (row) => { rows.push({ table, row }); return { error: null } } }
    },
  }
}

test('admin_user_id stays NULL and the profile id goes in the payload', async () => {
  const client = fakeClient()
  await logAdminAction(client, {
    profileId: PROFILE_ID,
    action: 'admin_review_contribution_accept',
    targetTable: 'event_report',
    targetId: 'r1',
    payload: { admin_note: 'ok' },
  })
  assert.equal(client.rows.length, 1)
  const { table, row } = client.rows[0]
  assert.equal(table, 'admin_actions')
  assert.equal(row.admin_user_id, null)
  assert.deepEqual(row.payload, { admin_note: 'ok', admin_profile_id: PROFILE_ID })
  assert.equal(row.action, 'admin_review_contribution_accept')
  assert.equal(row.target_table, 'event_report')
  assert.equal(row.target_id, 'r1')
})

test('a userId passed by an old caller never reaches admin_user_id', async () => {
  const client = fakeClient()
  await logAdminAction(client, { userId: PROFILE_ID, action: 'x' })
  assert.equal(client.rows[0].row.admin_user_id, null)
})

test('without a profile id the payload is unchanged', async () => {
  const client = fakeClient()
  await logAdminAction(client, { action: 'x', payload: { a: 1 } })
  assert.deepEqual(client.rows[0].row.payload, { a: 1 })
  await logAdminAction(client, { action: 'y' })
  assert.equal(client.rows[1].row.payload, null)
})

test('admin-review-contribution passes the session as profileId, not userId', () => {
  const src = readFileSync(new URL('../../../supabase/functions/admin-review-contribution/index.js', import.meta.url), 'utf8')
  const call = src.slice(src.indexOf('logAdminAction(supabaseAdmin'), src.indexOf('})', src.indexOf('logAdminAction(supabaseAdmin')))
  assert.match(call, /profileId: session\.userId/)
  assert.doesNotMatch(call, /\buserId:/)
})
