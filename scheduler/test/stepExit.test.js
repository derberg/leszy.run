import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isWarnExit } from '../src/stepExit.js'

test('a warnOnly step warns on any non-zero exit', () => {
  assert.equal(isWarnExit({ warnOnly: true }, 2), true)
  assert.equal(isWarnExit({ warnOnly: true }, 0), false)
})

test('the enricher warns on exit 3 (some events failed) and fails on exit 1 (run stopped)', () => {
  const enricher = { warnExitCodes: [3] }
  assert.equal(isWarnExit(enricher, 3), true)
  assert.equal(isWarnExit(enricher, 1), false)
})

test('a plain step fails on any non-zero exit', () => {
  assert.equal(isWarnExit({}, 3), false)
})
