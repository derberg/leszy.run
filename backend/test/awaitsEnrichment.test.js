import { test } from 'node:test'
import assert from 'node:assert/strict'
import { awaitsEnrichment } from '../src/lib/awaitsEnrichment.js'

test('a row the enricher never read waits', () => {
  // XL Bieg Stolemów na 5 km was merged at 09:54 and published at 09:55 on
  // 2026-12-23 with no voivodeship and no type.
  assert.equal(awaitsEnrichment({ enriched_at: null }), true)
  assert.equal(awaitsEnrichment({}), true)
})

test('an enriched row is published', () => {
  assert.equal(awaitsEnrichment({ enriched_at: '2026-12-23T07:38:36Z' }), false)
})

test('--include-unenriched publishes it anyway', () => {
  assert.equal(awaitsEnrichment({ enriched_at: null }, { includeUnenriched: true }), false)
})

test('a row the enricher keeps failing on is published after 36 hours', () => {
  const now = Date.parse('2026-12-25T08:00:00Z')
  assert.equal(awaitsEnrichment({ enriched_at: null, created_at: '2026-12-23T09:54:00Z' }, { now }), false)
  assert.equal(awaitsEnrichment({ enriched_at: null, created_at: '2026-12-24T09:54:00Z' }, { now }), true)
})
