import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isStrayTap } from './tapGuard.js'

const first = { time: 1000, x: 100, y: 200, target: 'row 1' }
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
