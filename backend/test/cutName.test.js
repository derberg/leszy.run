import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fullNameForCut } from '../src/lib/cutName.js'

test('a cut name gets the full name it starts', () => {
  assert.equal(
    fullNameForCut('XX Integracyjny Biegu Świąteczno–S...', 'XX Integracyjny Biegu Świąteczno–Sylwestrowy'),
    'XX Integracyjny Biegu Świąteczno–Sylwestrowy',
  )
  assert.equal(
    fullNameForCut('Grand Prix Dziewiczej Góry w Biegach Gór…', 'Grand Prix Dziewiczej Góry w Biegach Górskich'),
    'Grand Prix Dziewiczej Góry w Biegach Górskich',
  )
})

test('anything else keeps its name', () => {
  // not cut
  assert.equal(fullNameForCut('Poznań Maraton', 'Poznań Maraton 2027'), null)
  // a different name, not the continuation of the cut one
  assert.equal(fullNameForCut('XX Integracyjny Biegu Świąteczno–S...', 'Bieg Świąteczny w Grajewie'), null)
  // the scraped name is still cut
  assert.equal(fullNameForCut('XX Integracyjny Biegu Świąteczno–S...', 'XX Integracyjny Biegu Świąteczno–S...'), null)
  // too short a prefix to trust
  assert.equal(fullNameForCut('Bieg...', 'Bieg Niepodległości'), null)
  assert.equal(fullNameForCut(null, 'x'), null)
})
