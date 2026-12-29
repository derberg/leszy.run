import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shiftToUndo } from './keepPlace.js'

const row = (y, moved, x = 200) => ({ x, y, moved })
const middle = { x: 200, y: 400 }

test('nothing known: nothing to undo', () => {
  assert.equal(shiftToUndo([], middle, false), 0)
})

test('what grew above is undone by as much as the list moved', () => {
  assert.equal(shiftToUndo([row(100, 68), row(300, 68), row(500, 68)], middle, false), 68)
})

test('a card that grew in the middle: the button nearest the finger stays', () => {
  const rows = [row(100, 0), row(300, 0), row(500, 40), row(700, 40)]
  assert.equal(shiftToUndo(rows, { x: 200, y: 310 }, false), 0)
  assert.equal(shiftToUndo(rows, { x: 200, y: 690 }, false), 40)
})

test('two columns: nearest counts both ways', () => {
  assert.equal(shiftToUndo([row(400, 0, 100), row(410, 30, 300)], { x: 300, y: 400 }, false), 30)
})

test('rows that changed places do not take the page along', () => {
  assert.equal(shiftToUndo([row(390, -500), row(100, 68), row(700, 68)], middle, true), 68)
})
