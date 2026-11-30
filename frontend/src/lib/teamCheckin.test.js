// Run: node --test frontend/src/lib/teamCheckin.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { teamCheckinPlan, checkinDocuments, isMinor } from './teamCheckin.js'

const today = new Date('2026-12-06T10:00:00Z')
const docs = [{ id: 'd1', type: 'provide', requiredFor: 'minors' }, { id: 'd2', type: 'acknowledge', requiredFor: 'all' }]

test('checks in everyone not confirmed and not withdrawn, flags T-shirts and minors', () => {
  const members = [
    { id: 'a', birthDate: '1990-01-01' },
    { id: 'b', birthDate: '1990-01-01', checkin: { checkedInAt: '2026-12-06T09:00:00Z' } },
    { id: 'c', birthDate: '1990-01-01', checkin: { checkedInAt: null } },
    { id: 'd', birthDate: '2012-05-05' },
    { id: 'e', birthDate: '1990-01-01', tshirtSize: 'M' },
    { id: 'f', birthDate: '1990-01-01', withdrawnAt: '2026-12-06T08:00:00Z' },
  ]
  const plan = teamCheckinPlan(members, docs, today)
  assert.deepEqual(plan.pending.map(p => p.id), ['a', 'c', 'd', 'e'])
  assert.deepEqual(plan.needsConfirm.map(p => p.id), ['d', 'e'])
  assert.equal(plan.done, 1)
  assert.equal(plan.withdrawn, 1)
})

test('a minor needs no confirmation when the event asks for no documents', () => {
  const plan = teamCheckinPlan([{ id: 'd', birthDate: '2012-05-05' }], [], today)
  assert.deepEqual(plan.needsConfirm, [])
})

test('documents are sent for a minor only', () => {
  assert.deepEqual(checkinDocuments({ birthDate: '2012-05-05' }, docs, today), [{ documentId: 'd1', completed: true }])
  assert.equal(checkinDocuments({ birthDate: '1990-01-01' }, docs, today), undefined)
  assert.equal(isMinor({ birthDate: '2008-12-07' }, today), true)
  assert.equal(isMinor({ birthDate: '2008-12-06' }, today), false)
})
