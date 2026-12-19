// Run: node --test leszy-admin/src/lib/reviewUndo.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { undoRequest, UNDO_MS } from './reviewUndo.js'

test('undoing an approval or a rejection reverts the status', () => {
  assert.deepEqual(undoRequest({ id: 'a', kind: 'approve', prevStatus: 'pending' }),
    { path: '/calendar-events/a/revert', body: { from: 'active', to: 'pending' } })
  assert.deepEqual(undoRequest({ id: 'a', kind: 'reject', prevStatus: 'pending' }),
    { path: '/calendar-events/a/revert', body: { from: 'rejected', to: 'pending' } })
  assert.deepEqual(undoRequest({ id: 'a', kind: 'reject', prevStatus: 'active' }),
    { path: '/calendar-events/a/revert', body: { from: 'rejected', to: 'active' } })
})

test('undoing a snooze unsnoozes, and an unsnooze snoozes again', () => {
  assert.deepEqual(undoRequest({ id: 'a', kind: 'snooze' }), { path: '/calendar-events/a/unsnooze', body: undefined })
  assert.deepEqual(undoRequest({ id: 'a', kind: 'unsnooze' }), { path: '/calendar-events/a/snooze', body: undefined })
})

test('an unknown change has no undo', () => {
  assert.equal(undoRequest({ id: 'a', kind: 'edit' }), null)
  assert.equal(undoRequest(null), null)
})

test('the undo stays a few seconds', () => {
  assert.ok(UNDO_MS >= 2000 && UNDO_MS <= 3000)
})
