import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lockedFieldsAfterReport } from '../src/lib/reportLock.js'

test('an accepted report locks the field it corrected', () => {
  assert.deepEqual(lockedFieldsAfterReport([], 'regulamin_url'), ['regulamin_url'])
  assert.deepEqual(lockedFieldsAfterReport(null, 'distances'), ['distances'])
  assert.deepEqual(lockedFieldsAfterReport(['date'], 'website'), ['date', 'website'])
})

test('nothing changes for an already locked field or a cancellation', () => {
  assert.equal(lockedFieldsAfterReport(['regulamin_url'], 'regulamin_url'), null)
  assert.equal(lockedFieldsAfterReport([], 'cancelled'), null)
  assert.equal(lockedFieldsAfterReport([], ''), null)
})
