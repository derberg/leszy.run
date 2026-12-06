import test from 'node:test'
import assert from 'node:assert/strict'
import { plural } from '../src/lib/plural.js'

const f = n => plural(n, 'okrążenie', 'okrążenia', 'okrążeń')

test('plural: Polish forms', () => {
  assert.equal(f(0), 'okrążeń')
  assert.equal(f(1), 'okrążenie')
  for (const n of [2, 3, 4, 22, 34]) assert.equal(f(n), 'okrążenia', String(n))
  for (const n of [5, 7, 11, 12, 13, 14, 15, 21, 100]) assert.equal(f(n), 'okrążeń', String(n))
})
