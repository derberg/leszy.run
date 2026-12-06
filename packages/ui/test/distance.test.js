import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDistance } from '../src/lib/distance.js'

test('formatDistance: metres under a kilometre, km with a Polish comma above', () => {
  assert.equal(formatDistance(800), '800 m')
  assert.equal(formatDistance(999), '999 m')
  assert.equal(formatDistance(1000), '1,0 km')
  assert.equal(formatDistance(13600), '13,6 km')
  assert.equal(formatDistance(13650), '13,7 km')
  assert.equal(formatDistance(2950), '3,0 km')
  assert.equal(formatDistance(12345), '12,3 km')
})
