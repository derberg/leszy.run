import test from 'node:test'
import assert from 'node:assert/strict'
import { participantChanges, draftProblem } from './participantDraft.js'

const p = { firstName: 'Jan', lastName: 'Modrzew', bibNumber: 12, club: null, phone: '600100200' }

test('only the fields that differ are sent', () => {
  assert.deepEqual(participantChanges(p, {}), {})
  assert.deepEqual(participantChanges(p, { firstName: 'Jan ', bibNumber: '12', club: '' }), {})
  assert.deepEqual(participantChanges(p, { lastName: ' Świerk ', bibNumber: '7' }), { lastName: 'Świerk', bibNumber: 7 })
})

test('a cleared field is sent as null', () => {
  assert.deepEqual(participantChanges(p, { phone: '', bibNumber: '' }), { phone: null, bibNumber: null })
})

test('a name is required and numbers must be whole', () => {
  assert.equal(draftProblem(p, {}), null)
  assert.equal(draftProblem(p, { bibNumber: '' }), null)
  assert.ok(draftProblem(p, { lastName: ' ' }))
  assert.ok(draftProblem(p, { bibNumber: '1.5' }))
  assert.ok(draftProblem(p, { bibNumber: '0' }))
})
