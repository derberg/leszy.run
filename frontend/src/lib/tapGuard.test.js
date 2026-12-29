import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isStrayTap } from './tapGuard.js'

const first = { time: 1000, x: 100, y: 200, target: 'row 1', near: [] }
const tap = (over) => ({ time: 1150, x: 104, y: 198, target: 'row 2', ...over })

test('the second tap of a double tap on whatever slid under the finger is stray', () => {
  assert.equal(isStrayTap(first, tap()), true)
  assert.equal(isStrayTap(first, tap({ time: 1499 })), true)
  assert.equal(isStrayTap(first, tap({ target: null })), true)
})

test('a repeat on the same element, a later tap and a tap elsewhere are not', () => {
  assert.equal(isStrayTap(null, tap()), false)
  assert.equal(isStrayTap(first, tap({ target: 'row 1' })), false)
  assert.equal(isStrayTap(first, tap({ time: 1500 })), false)
  assert.equal(isStrayTap(first, tap({ y: 260 })), false)
})

// Row 2's button is 61 px below row 1's, both 44 px high; the first tap was low on row 1.
const row = (target, top, seen) => ({ target, rect: { left: 60, right: 140, top, bottom: top + 44 }, seen })
const low = { ...first, y: 240, near: [row('row 1', 200, [[100, 240]]), row('row 2', 261, [[100, 264], [100, 272], [100, 280]])] }

test('a tap on a neighbour that was there at the first tap was aimed at', () => {
  for (const y of [264, 270, 279]) assert.equal(isStrayTap(low, tap({ y, time: 1300 })), false)
})

test('the neighbour under the first spot has moved there since', () => {
  assert.equal(isStrayTap(low, tap({ y: 240 })), true)
  assert.equal(isStrayTap(low, tap({ y: 252 })), true)
})

test('a button whose box was there but behind a menu was not in sight', () => {
  const menu = { ...first, target: 'item', near: [row('item', 180, [[100, 200]]), row('row 2', 180, [[60, 200]])] }
  assert.equal(isStrayTap(menu, tap()), true)
})
