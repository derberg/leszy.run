import { test } from 'node:test'
import assert from 'node:assert/strict'
import { staleNameYear } from '../src/lib/staleNameYear.js'

test('a name carrying an earlier year than the date is flagged (2026-12-14)', () => {
  // b4sport's card for the 2027-07-03 edition kept last year's title.
  assert.equal(staleNameYear('Turbacz Summer Trail 2026', '2027-07-03'), 2026)
  assert.equal(staleNameYear('Wolontariat - Turbacz Winter Trail 2025', '2026-02-01'), 2025)
})

test('the same or a later year, a season span or a historical year is not', () => {
  assert.equal(staleNameYear('Turbacz Summer Trail 2027', '2027-07-03'), null)
  assert.equal(staleNameYear('Sylwester 2027', '2026-12-31'), null)
  assert.equal(staleNameYear('Zimowe Grand Prix 2026/2027', '2027-01-10'), null)
  assert.equal(staleNameYear('Zimowe Grand Prix 2026/27', '2027-01-10'), null)
  assert.equal(staleNameYear('Liga 2026-2027', '2027-01-10'), null)
  assert.equal(staleNameYear('Liga 2026 – 2027', '2027-01-10'), null)
  assert.equal(staleNameYear('Bieg Sylwestrowy 2026 - edycja zimowa', '2027-01-10'), 2026)
  assert.equal(staleNameYear('Bieg Pamięci Powstania 1944', '2027-08-01'), null)
  assert.equal(staleNameYear('Bieg 2015 metrów', '2027-08-01'), null)
  assert.equal(staleNameYear('Bieg', '2027-08-01'), null)
  assert.equal(staleNameYear('Bieg 2026', null), null)
})
