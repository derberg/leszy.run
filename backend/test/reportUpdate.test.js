import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reportEventUpdate, reportLockFields, REPORT_FIELDS } from '../src/lib/reportUpdate.js'
import { REPORT_FIELDS as SHARED_FIELDS } from '../../supabase/functions/_shared/contributionValidation.js'

test('the accept list equals the list submit-contribution accepts', () => {
  assert.deepEqual([...REPORT_FIELDS], [...SHARED_FIELDS])
})

test('a report on a field the form does not offer writes nothing (an old general one is just marked reviewed)', () => {
  for (const field of ['status', 'source', 'locked_fields', 'submitted_by', 'general', '']) {
    assert.deepEqual(reportEventUpdate(field, 'x'), { skip: true }, field)
    assert.deepEqual(reportLockFields(field), [], field)
  }
})

test('prices are numbers, dates are ISO days', () => {
  assert.deepEqual(reportEventUpdate('price_from', '50').update, { price_from: 50 })
  assert.deepEqual(reportEventUpdate('price_to', '49,50 zł').update, { price_to: 49.5 })
  assert.ok(reportEventUpdate('price_from', 'darmowy').error)
  assert.ok(reportEventUpdate('price_from', '-5').error)
  assert.ok(reportEventUpdate('date', '1 grudnia').error)
  assert.ok(reportEventUpdate('registration_deadline', '2026-13-45').error)
  assert.deepEqual(reportEventUpdate('registration_deadline', '2026-11-30').update, { registration_deadline: '2026-11-30' })
})

test('a map correction locks lat and lng', () => {
  assert.deepEqual(reportLockFields('location_map'), ['lat', 'lng'])
  assert.deepEqual(reportLockFields('website'), ['website'])
  assert.deepEqual(reportLockFields('cancelled'), [])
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
