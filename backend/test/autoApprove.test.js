import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideAutoApprove, splitForAutoApprove } from '../src/lib/autoApprove.js'

const TODAY = '2026-12-14'

function complete(overrides = {}) {
  return {
    id: 'a',
    status: 'pending',
    snoozed_at: null,
    date: '2027-01-10',
    location: 'Zabrze',
    voivodeship: 'Śląskie',
    event_type: ['uliczny'],
    distances: '10 km',
    registration_url: 'https://example.pl/zapisy',
    regulamin_url: 'https://example.pl/regulamin.pdf',
    registration_deadline: '2027-01-05',
    price_from: 50,
    website: null,
    locked_fields: [],
    ...overrides,
  }
}

test('a complete future pending row is approved', () => {
  assert.deepEqual(decideAutoApprove(complete(), TODAY), { approve: true, missing: [] })
})

test('a row missing a required field stays for review and says which', () => {
  const d = decideAutoApprove(complete({ price_from: null }), TODAY)
  assert.equal(d.approve, false)
  assert.deepEqual(d.missing, ['price_from'])
})

test('a field locked empty ("brak") counts as decided', () => {
  const d = decideAutoApprove(complete({ regulamin_url: null, locked_fields: ['regulamin_url'] }), TODAY)
  assert.equal(d.approve, true)
})

test('website is not required', () => {
  assert.equal(decideAutoApprove(complete({ website: null }), TODAY).approve, true)
})

test('a snoozed row stays, even when complete', () => {
  const d = decideAutoApprove(complete({ snoozed_at: '2026-12-10T10:00:00Z' }), TODAY)
  assert.equal(d.approve, false)
  assert.equal(d.reason, 'snoozed')
})

test('a past row stays; a row on today is approved', () => {
  assert.equal(decideAutoApprove(complete({ date: '2026-12-13' }), TODAY).approve, false)
  assert.equal(decideAutoApprove(complete({ date: '2026-12-13' }), TODAY).reason, 'past')
  assert.equal(decideAutoApprove(complete({ date: TODAY }), TODAY).approve, true)
})

test('a row with no date stays', () => {
  assert.equal(decideAutoApprove(complete({ date: null }), TODAY).approve, false)
})

test('a row that is not pending is ignored', () => {
  for (const status of ['active', 'rejected', 'cancelled']) {
    const d = decideAutoApprove(complete({ status }), TODAY)
    assert.equal(d.approve, false)
    assert.equal(d.reason, 'not_pending')
  }
})

test('splitForAutoApprove separates approvals from rows left for review', () => {
  const rows = [
    complete({ id: '1' }),
    complete({ id: '2', distances: null }),
    complete({ id: '3', status: 'active' }),
    complete({ id: '4', snoozed_at: '2026-12-01T00:00:00Z' }),
  ]
  const { approve, review } = splitForAutoApprove(rows, TODAY)
  assert.deepEqual(approve.map((r) => r.id), ['1'])
  assert.deepEqual(review.map((r) => r.row.id), ['2'])
  assert.deepEqual(review[0].missing, ['distances'])
})

test('a community submission is never auto-approved', () => {
  const bySource = decideAutoApprove(complete({ source: 'community' }), TODAY)
  assert.equal(bySource.approve, false)
  assert.equal(bySource.reason, 'community')
  const bySubmitter = decideAutoApprove(complete({ source: 'manual', submitted_by: 'u1' }), TODAY)
  assert.equal(bySubmitter.approve, false)
  assert.equal(bySubmitter.reason, 'community')
})

test('a row a content filter would have dropped is not approved, with the filter as reason', () => {
  const cases = [
    ['51. Bieg Piastów – Festiwal Narciarstwa Biegowego', {}, 'non_running_sport'],
    ['Triathlon Sprint Mogilno', {}, 'multisport'],
    ['Rajd pieszy po Puszczy', {}, 'walking_rally'],
    ['Wirtualny bieg niepodległości', {}, 'virtual'],
    ['Przykładowy bieg', {}, 'placeholder'],
    ['Bieg Návsí', { location: 'Návsí' }, 'non_polish'],
  ]
  for (const [name, extra, reason] of cases) {
    const d = decideAutoApprove(complete({ name, ...extra }), TODAY)
    assert.equal(d.approve, false, name)
    assert.equal(d.reason, reason, name)
  }
})

// TODO(#588): looksNonRunningSport does not yet match the adjective swimming
// forms ("PŁYWACKIE"). Unskip once #588 is merged.
test('the Mogilno children\'s swimming contest is not approved', { skip: 'needs #588' }, () => {
  const d = decideAutoApprove(complete({ name: 'II AMATORSKIE ZAWODY PŁYWACKIE DLA DZIECI I MŁODZIEŻY' }), TODAY)
  assert.equal(d.approve, false)
  assert.equal(d.reason, 'non_running_sport')
})
