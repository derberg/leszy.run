import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stampChangedAt, shareImageView } from '../scripts/lib/manifestEntry.js'

const entry = (over = {}) => ({ id: 'a', name: 'Bieg', date: '2027-05-01', created_at: '2026-03-02T10:00:00Z', series: 'bieg', ...over })

test('changed_at: kept when nothing visible changed, created_at day for old entries', () => {
  const next = { x: entry() }
  assert.equal(stampChangedAt({ x: entry() }, next, '2026-12-20'), 0)
  assert.equal(next.x.changed_at, '2026-03-02')
  const later = { y: entry({ former_slugs: ['x'] }) }
  stampChangedAt(next, later, '2026-12-21')
  assert.equal(later.y.changed_at, '2026-03-02')
})

test('changed_at: today for a new race, a changed field or a new series', () => {
  const prev = { x: entry({ changed_at: '2026-05-05' }) }
  for (const over of [{ price_from: 50 }, { series: 'bieg-2' }]) {
    const next = { x: entry(over) }
    assert.equal(stampChangedAt(prev, next, '2026-12-20'), 1)
    assert.equal(next.x.changed_at, '2026-12-20')
  }
  const fresh = { z: entry({ id: 'z' }) }
  stampChangedAt(prev, fresh, '2026-12-20')
  assert.equal(fresh.z.changed_at, '2026-12-20')
})

test('changed_at is not on the share image', () => {
  assert.equal(shareImageView(entry({ changed_at: '2026-01-01' })).changed_at, undefined)
})
