// Run: node --test frontend/src/lib/rfidAssign.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tagHolders, nextByBib, tagMatch } from './rfidAssign.js'

const p = (id, bibNumber, rfidEpc = null, extra = {}) => ({ id, bibNumber, rfidEpc, firstName: 'Jan', lastName: id, ...extra })

test('tagHolders names the runner or the baton holding each tag, upper-cased', () => {
  const h = tagHolders([p('Abram', 12, 'e280aa '), p('Bez', 3)], [{ teamId: 't1', epc: 'E280BB' }, { teamId: 't2', epc: null }])
  assert.equal(h.get('E280AA'), '#12 Jan Abram')
  assert.equal(h.get('E280BB'), 'pałka drużyny')
  assert.equal(h.size, 2)
})

test('nextByBib takes the next higher bib, skipping removed, withdrawn and bib-less runners', () => {
  const list = [p('a', 3), p('b', 1), p('c', null), p('d', 2, null, { removedAt: '2026-12-01' }), p('e', 5), p('f', 4, null, { withdrawnAt: '2026-12-01' })]
  assert.equal(nextByBib(list, list[1]).id, 'a')   // 1 → 3 (2 removed)
  assert.equal(nextByBib(list, list[0]).id, 'e')   // 3 → 5
  assert.equal(nextByBib(list, list[4]), null)     // last
  assert.equal(nextByBib(list, list[2]), null)     // no bib: no next
})

test('tagMatch compares the detected chip with the current one, case-insensitive', () => {
  assert.equal(tagMatch('E280AA', 'e280aa'), 'same')
  assert.equal(tagMatch('E280AA', 'E280BB'), 'different')
  assert.equal(tagMatch(null, 'E280BB'), 'new')
  assert.equal(tagMatch('E280AA', null), null)
})
