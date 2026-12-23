import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rejectedOnlyKeys, isRejectedRow } from '../scripts/lib/rejectedEvents.js'

test('a row of a rejected event is skipped', () => {
  // 20 Sztafeta JYSK 2027 stages were rejected and step 8 still searched each (2026-12-23).
  const keys = rejectedOnlyKeys([
    { status: 'rejected', source: 'dostartu', source_id: '17782', source_links: [] },
    { status: 'active', source: 'dostartu', source_id: '17781', source_links: [] },
  ])
  assert.equal(isRejectedRow({ source: 'dostartu', source_id: '17782' }, keys), true)
  assert.equal(isRejectedRow({ source: 'dostartu', source_id: '17781' }, keys), false)
})

test('a record also linked to a live event is not skipped', () => {
  const keys = rejectedOnlyKeys([
    { status: 'rejected', source: 'a', source_id: '1', source_links: [{ source: 'b', source_id: '2' }] },
    { status: 'pending', source: 'c', source_id: '3', source_links: [{ source: 'b', source_id: '2' }] },
  ])
  assert.equal(isRejectedRow({ source: 'b', source_id: '2' }, keys), false)
  assert.equal(isRejectedRow({ source: 'a', source_id: '1' }, keys), true)
})

test('a scraper_all row matches through its own source_links', () => {
  const keys = rejectedOnlyKeys([{ status: 'rejected', source: 'a', source_id: '1' }])
  assert.equal(isRejectedRow({ source: 'z', source_id: '9', source_links: [{ source: 'a', source_id: '1' }] }, keys), true)
})

test('a row never published is not skipped', () => {
  assert.equal(isRejectedRow({ source: 'x', source_id: '5' }, rejectedOnlyKeys([])), false)
})
