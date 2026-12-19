import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reportEventUpdate, REPORT_FIELDS } from '../src/lib/reportUpdate.js'
import { REPORT_FIELDS as SHARED_FIELDS } from '../../supabase/functions/_shared/contributionValidation.js'

test('the accept list equals the list submit-contribution accepts', () => {
  assert.deepEqual([...REPORT_FIELDS], [...SHARED_FIELDS])
})

test('a report can only correct a field the form offers', () => {
  for (const field of ['status', 'source', 'locked_fields', 'submitted_by', 'general', '']) {
    assert.ok(reportEventUpdate(field, 'x').error, field)
  }
})

test('a link must be http(s)', () => {
  for (const field of ['registration_url', 'website', 'regulamin_url']) {
    assert.ok(reportEventUpdate(field, 'javascript:alert(1)').error)
    assert.ok(reportEventUpdate(field, 'data:text/html,x').error)
    assert.deepEqual(reportEventUpdate(field, ' https://x.pl/a ').update, { [field]: 'https://x.pl/a' })
  }
})

test('lists, coordinates and a cancellation', () => {
  assert.deepEqual(reportEventUpdate('distances', '5 km, 10 km,').update, { distances: ['5 km', '10 km'] })
  assert.deepEqual(reportEventUpdate('event_type', 'trail').update, { event_type: ['trail'] })
  assert.deepEqual(reportEventUpdate('location_map', '54.35,18.65').update, { lat: 54.35, lng: 18.65 })
  assert.ok(reportEventUpdate('location_map', '91,0').error)
  assert.deepEqual(reportEventUpdate('cancelled', null).update, { status: 'cancelled' })
  assert.deepEqual(reportEventUpdate('date', '2026-12-01').update, { date: '2026-12-01' })
})

test('an empty value is refused instead of crashing', () => {
  for (const field of ['distances', 'event_type', 'name', 'date']) {
    assert.ok(reportEventUpdate(field, null).error)
    assert.ok(reportEventUpdate(field, '  ').error)
  }
})
