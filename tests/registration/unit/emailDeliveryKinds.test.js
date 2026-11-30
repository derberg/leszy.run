// The email_delivery_events CHECK lists (migration 20261201100000) must equal the tag vocabularies
// in _shared/emailTags.js: a kind the mail code tags but the table refuses would lose its webhook rows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { KINDS, ROLES } from '../../../supabase/functions/_shared/emailTags.js'

const raw = readFileSync(new URL('../../../supabase/migrations/20261201100000_email_delivery_events.sql', import.meta.url), 'utf8')
const sql = raw.split('\n').map((l) => l.replace(/--.*$/, '')).join(' ').replace(/\s+/g, ' ')

function checkList(column) {
  const m = sql.match(new RegExp(`\\b${column} text NOT NULL CHECK \\(${column} IN \\(([^)]*)\\)\\)`))
  assert.ok(m, `CHECK list for ${column}`)
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
}

test('the kind CHECK equals emailTags KINDS', () => {
  assert.deepEqual([...checkList('kind')].sort(), [...KINDS].sort())
})

test('the to_role CHECK equals emailTags ROLES', () => {
  assert.deepEqual([...checkList('to_role')].sort(), [...ROLES].sort())
})
