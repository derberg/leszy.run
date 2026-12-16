import { test } from 'node:test'
import assert from 'node:assert/strict'
import { revertTransition } from '../src/lib/calendarRevert.js'

test('an approval or a rejection goes back to the status it came from', () => {
  assert.deepEqual(revertTransition({ from: 'active', to: 'pending' }), { from: 'active', to: 'pending' })
  assert.deepEqual(revertTransition({ from: 'rejected', to: 'pending' }), { from: 'rejected', to: 'pending' })
  // X in „Wszystkie” rejects an active event.
  assert.deepEqual(revertTransition({ from: 'rejected', to: 'active' }), { from: 'rejected', to: 'active' })
})

test('anything else is refused', () => {
  assert.equal(revertTransition({ from: 'pending', to: 'active' }), null)
  assert.equal(revertTransition({ from: 'active', to: 'rejected' }), null)
  assert.equal(revertTransition({ from: 'active', to: 'active' }), null)
  assert.equal(revertTransition({ from: 'cancelled', to: 'pending' }), null)
  assert.equal(revertTransition({}), null)
  assert.equal(revertTransition(null), null)
})
