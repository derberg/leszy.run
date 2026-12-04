// Run: node --test frontend/src/lib/batons.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { takenTags } from './batons.js'

test('takenTags collects runner and baton tags, upper-cased and trimmed', () => {
  const taken = takenTags(
    [{ rfidEpc: 'e280aa ' }, { rfidEpc: null }, {}],
    [{ epc: 'E280BB' }, { epc: null }],
  )
  assert.deepEqual([...taken].sort(), ['E280AA', 'E280BB'])
})

test('takenTags leaves out the tag of the person being assigned', () => {
  const taken = takenTags([{ rfidEpc: 'E280AA' }, { rfidEpc: 'E280CC' }], [], 'e280aa')
  assert.deepEqual([...taken], ['E280CC'])
})

test('takenTags works without batons', () => {
  assert.equal(takenTags([]).size, 0)
})
