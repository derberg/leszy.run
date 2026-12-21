// The email_delivery_events CHECK lists must equal the tag vocabularies in _shared/emailTags.js: a kind
// the mail code tags but the table refuses would lose its webhook rows. Each list is read from the
// newest migration that sets it: the table's own (20261201100000) or a later one that drops and
// re-adds the constraint (ADD CONSTRAINT email_delivery_events_<column>_check CHECK (<column> IN (…))).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { KINDS, ROLES } from '../../../supabase/functions/_shared/emailTags.js'

const DIR = new URL('../../../supabase/migrations/', import.meta.url)
const MIGRATIONS = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
  .filter((f) => f >= '20261201100000')
  .map((f) => ({
    file: f,
    sql: readFileSync(new URL(f, DIR), 'utf8').split('\n').map((l) => l.replace(/--.*$/, '')).join(' ').replace(/\s+/g, ' '),
  }))

function checkList(column) {
  const forms = [
    new RegExp(`CREATE TABLE public\\.email_delivery_events \\(.*?\\b${column} text NOT NULL CHECK \\(${column} IN \\(([^)]*)\\)\\)`),
    new RegExp(`ALTER TABLE public\\.email_delivery_events ADD CONSTRAINT email_delivery_events_${column}_check CHECK \\(${column} IN \\(([^)]*)\\)\\)`),
  ]
  let found = null
  for (const { file, sql } of MIGRATIONS) {
    for (const re of forms) {
      const m = sql.match(re)
      if (m) found = { file, list: [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) }
    }
  }
  assert.ok(found, `CHECK list for ${column}`)
  return found.list
}

test('the kind CHECK equals emailTags KINDS', () => {
  assert.deepEqual([...checkList('kind')].sort(), [...KINDS].sort())
})

test('the to_role CHECK equals emailTags ROLES', () => {
  assert.deepEqual([...checkList('to_role')].sort(), [...ROLES].sort())
})
