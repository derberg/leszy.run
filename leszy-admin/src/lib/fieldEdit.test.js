import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fieldText, fieldUpdate, isBadNumber } from './fieldEdit.js'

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
