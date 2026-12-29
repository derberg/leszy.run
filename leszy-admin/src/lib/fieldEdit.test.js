import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fieldText, fieldUpdate, isBadNumber, splitList } from './fieldEdit.js'

const event = { name: 'Bieg', price_from: 50, location: null, distances: ['5 km', '10 km'], event_type: [] }

test('an unchanged field saves nothing', () => {
  assert.equal(fieldUpdate(event, 'name', ' Bieg '), null)
  assert.equal(fieldUpdate(event, 'price_from', '50'), null)
  assert.equal(fieldUpdate(event, 'location', ''), null)
})

test('a changed field saves the trimmed value, an emptied one null', () => {
  assert.deepEqual(fieldUpdate(event, 'name', ' Bieg Nocny '), { name: 'Bieg Nocny' })
  assert.deepEqual(fieldUpdate(event, 'name', '  '), { name: null })
})

test('a price is a number, with a comma or a dot', () => {
  assert.deepEqual(fieldUpdate(event, 'price_from', '59,50'), { price_from: 59.5 })
  assert.deepEqual(fieldUpdate(event, 'price_from', '59.5'), { price_from: 59.5 })
  assert.deepEqual(fieldUpdate(event, 'price_from', 'abc'), { price_from: null })
  assert.equal(isBadNumber('price_from', 'abc'), true)
  assert.equal(isBadNumber('price_from', '59,50'), false)
  assert.equal(isBadNumber('price_from', ''), false)
  assert.equal(isBadNumber('name', 'abc'), false)
})

test('a list is split on commas', () => {
  assert.equal(fieldText(event, 'distances'), '5 km, 10 km')
  assert.deepEqual(fieldUpdate(event, 'distances', '5 km, , 21,'), { distances: ['5 km', '21'] })
  assert.deepEqual(fieldUpdate(event, 'event_type', ''), { event_type: null })
})

test('a comma between two digits is a decimal one', () => {
  const half = { distances: ['21,0975 km', '10 km'] }
  assert.equal(fieldUpdate(half, 'distances', fieldText(half, 'distances')), null)
  assert.deepEqual(fieldUpdate(half, 'distances', '21,0975 km,10 km, 5'), { distances: ['21,0975 km', '10 km', '5'] })
})

test('an unchanged list saves nothing, an empty one is still „brak” for the desktop cell', () => {
  assert.equal(fieldUpdate(event, 'distances', ' 5 km,10 km '), null)
  assert.deepEqual(fieldUpdate(event, 'event_type', ''), { event_type: null })
})

test('one comma between digits is a decimal, a run of them separates', () => {
  assert.deepEqual(splitList('5,10,21 km'), ['5', '10', '21 km'])
  assert.deepEqual(splitList('5,5 km'), ['5,5 km'])
  assert.deepEqual(splitList('21,0975 km, 10 km, 5 km'), ['21,0975 km', '10 km', '5 km'])
  assert.deepEqual(splitList('5,5 km,10,5 km'), ['5,5 km', '10,5 km'])
  assert.deepEqual(splitList('5,10,21, 42,195 km'), ['5', '10', '21', '42,195 km'])
  // a decimal inside a run cannot be told apart: the whole run separates
  assert.deepEqual(splitList('5,10,21,0975 km'), ['5', '10', '21', '0975 km'])
  // a decimal point leaves the comma to separate
  assert.deepEqual(splitList('5.5,10 km'), ['5.5', '10 km'])
})

test('an unchanged list copied from the previous edition is sent, which confirms it', () => {
  const copied = { ...event, distances_copied_from: 'x', event_type: ['trail'] }
  assert.deepEqual(fieldUpdate(copied, 'distances', '5 km, 10 km'), { distances: ['5 km', '10 km'] })
  assert.equal(fieldUpdate(copied, 'event_type', 'trail'), null)
})

test('the text of a stored list is unchanged even if it would split differently', () => {
  assert.equal(fieldUpdate({ distances: ['5,10,21 km'] }, 'distances', '5,10,21 km'), null)
})
