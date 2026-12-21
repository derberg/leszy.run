// Gift voucher, task 4: free places are capacity − taken − held, the one rule every check uses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capacityBelowMessage, fitsPlaces, freePlaces } from '../../../supabase/functions/_shared/registration/capacity.js'

test('freePlaces: capacity − taken − held, never negative; a row without held counts none', () => {
  assert.equal(freePlaces({ capacity: 10, taken: 7, held: 2 }), 1)
  assert.equal(freePlaces({ capacity: 10, taken: 11 }), 0)
  assert.equal(freePlaces({ capacity: 10, taken: 7 }), 3)
  assert.equal(freePlaces({ capacity: 3, taken: 2, held: 1 }), 0)
  assert.equal(freePlaces({ capacity: 3, taken: 2, held: null }), 1)
})

test('fitsPlaces: taken + held + n ≤ capacity', () => {
  assert.equal(fitsPlaces({ capacity: 10, taken: 8, held: 1 }, 2), false)
  assert.equal(fitsPlaces({ capacity: 10, taken: 8, held: 1 }, 1), true)
  assert.equal(fitsPlaces({ capacity: 10, taken: 8 }, 2), true)
  assert.equal(fitsPlaces({ capacity: 2, taken: 1, held: 1 }, 1), false)
})

test('capacityBelowMessage names the gift vouchers only when a place is held', () => {
  assert.equal(capacityBelowMessage({ taken: 2, held: 1 }),
    'Limit nie może być mniejszy niż liczba zapisanych (2) i niewykorzystanych voucherów prezentowych (1).')
  assert.equal(capacityBelowMessage({ taken: 2, held: 0 }), 'Limit nie może być mniejszy niż liczba zapisanych.')
  assert.equal(capacityBelowMessage(null), 'Limit nie może być mniejszy niż liczba zapisanych.')
  assert.equal(capacityBelowMessage({ name: 'Bieg 9 km', taken: 31 }, { publish: true }),
    'Nie można opublikować: limit „Bieg 9 km” jest mniejszy niż liczba zapisanych (31).')
  assert.equal(capacityBelowMessage({ name: 'Bieg 9 km', taken: 2, held: 1 }, { publish: true }),
    'Nie można opublikować: limit „Bieg 9 km” jest mniejszy niż liczba zapisanych (2) i niewykorzystanych voucherów prezentowych (1).')
})
