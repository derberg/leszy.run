import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isStrayTap } from './tapGuard.js'

const A = { id: 'a' }
const B = { id: 'b' }
const last = { time: 1000, x: 100, y: 200, element: A }
const tap = (over) => ({ time: 1300, x: 100, y: 200, element: B, ...over })

test('a quick tap at the same place on something else is stray', () => {
  assert.equal(isStrayTap(last, tap()), true)
  assert.equal(isStrayTap(last, tap({ x: 120, y: 220 })), true)
  assert.equal(isStrayTap(last, tap({ element: null })), true, 'nothing to press, such as the backdrop of a sheet')
})

test('the same element, a later tap or a tap elsewhere is meant', () => {
  assert.equal(isStrayTap(last, tap({ element: A })), false)
  assert.equal(isStrayTap(last, tap({ time: 1500 })), false)
  assert.equal(isStrayTap(last, tap({ x: 141 })), false)
  assert.equal(isStrayTap(last, tap({ y: 100 })), false)
  assert.equal(isStrayTap(null, tap()), false)
})
