import test from 'node:test'
import assert from 'node:assert/strict'
import { searchPeople, matchesPerson } from './participantSearch.js'

const people = [
  { bibNumber: 112, firstName: 'Łucja', lastName: 'Świerk-Żółć' },
  { bibNumber: 12, firstName: 'Jan', lastName: 'Modrzew' },
  { bibNumber: 1, firstName: 'Ola', lastName: 'Modrzew' },
  { bibNumber: null, firstName: 'Ewa', lastName: 'Bez Numeru' },
]
const bibs = (q) => searchPeople(people, q).map(p => p.bibNumber)

test('a bib is matched from its start, the exact one first', () => {
  assert.deepEqual(bibs('1'), [1, 112, 12])
  assert.deepEqual(bibs('#12'), [12])
  assert.deepEqual(bibs('2'), [])
})

test('a name is found without Polish letters, in either order', () => {
  assert.deepEqual(bibs('swierk'), [112])
  assert.deepEqual(bibs('zolc lucja'), [112])
  assert.deepEqual(bibs('MODRZEW'), [12, 1])
  assert.deepEqual(bibs('modrzew ola'), [1])
})

test('an empty query keeps everybody', () => {
  assert.equal(searchPeople(people, '  ').length, 4)
  assert.equal(matchesPerson(undefined, ''), true)
})
