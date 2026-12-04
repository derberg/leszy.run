import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkpointUpdates } from '../src/lib/checkpointUpdates.js'

test('checkpointUpdates maps recordEveryPass', () => {
  assert.deepEqual(checkpointUpdates({ recordEveryPass: true }), { recordEveryPass: true })
  assert.deepEqual(checkpointUpdates({ recordEveryPass: false, name: 'Meta' }), { recordEveryPass: false, name: 'Meta' })
})
