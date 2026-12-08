import { test } from 'node:test'
import assert from 'node:assert/strict'
import { looksPlaceholder } from '../src/lib/placeholderEvent.js'

test('drops a platform demo event', () => {
  assert.equal(looksPlaceholder({ name: 'Marathon Przykładowy', location: 'Przykładowo' }), true)
  assert.equal(looksPlaceholder({ name: 'Bieg', location: 'Przykladowo' }), true)
  assert.equal(looksPlaceholder({ name: 'Lorem ipsum dolor', location: 'Warszawa' }), true)
})

test('keeps real races', () => {
  assert.equal(looksPlaceholder({ name: 'Poznań Maraton', location: 'Poznań' }), false)
  assert.equal(looksPlaceholder({ name: 'Bieg Przyjaźni', location: 'Przykona' }), false)
  assert.equal(looksPlaceholder({}), false)
})
