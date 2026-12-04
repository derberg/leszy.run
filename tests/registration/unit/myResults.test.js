import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exactEmailRows, shapeMyResults } from '../../../supabase/functions/_shared/myResults.js'

const ME = 'me'
const base = () => ({
  userId: ME,
  events: [{ id: 'e1', name: 'Bieg', date: '2026-10-01', slug: 'bieg' }],
  categories: [{ id: 'c1', untimed: false }],
  runs: [{ category_id: 'c1', status: 'finished' }],
  regs: [],
  participants: [],
})
const part = (over = {}) => ({
  id: 'p1', event_id: 'e1', category_id: 'c1', first_name: 'A', last_name: 'B',
  registration_id: null, removed_at: null, deleted_at: null, ...over,
})

test('own registration is self', () => {
  const r = shapeMyResults({ ...base(), regs: [{ id: 'r1', profile_id: ME, guardian_profile_id: null }], participants: [part({ registration_id: 'r1' })] })
  assert.equal(r.length, 1)
  assert.deepEqual(r[0].entries, [{ participantId: 'p1', categoryId: 'c1', firstName: 'A', lastName: 'B', label: 'self' }])
  assert.equal(r[0].eventName, 'Bieg')
})
test('guardian registration of another profile is child', () => {
  const r = shapeMyResults({ ...base(), regs: [{ id: 'r1', profile_id: 'kid', guardian_profile_id: ME }], participants: [part({ registration_id: 'r1' })] })
  assert.equal(r[0].entries[0].label, 'child')
})
test('no registration is imported', () => {
  assert.equal(shapeMyResults({ ...base(), participants: [part()] })[0].entries[0].label, 'imported')
})
test('removed and deleted participants are dropped', () => {
  assert.deepEqual(shapeMyResults({ ...base(), participants: [part({ removed_at: 'x' }), part({ id: 'p2', deleted_at: 'x' })] }), [])
})
test('untimed category is dropped', () => {
  assert.deepEqual(shapeMyResults({ ...base(), categories: [{ id: 'c1', untimed: true }], participants: [part()] }), [])
})
test('category with only cancelled or pending runs is dropped; active counts', () => {
  const runs = [{ category_id: 'c1', status: 'cancelled' }, { category_id: 'c1', status: 'pending' }]
  assert.deepEqual(shapeMyResults({ ...base(), runs, participants: [part()] }), [])
  assert.equal(shapeMyResults({ ...base(), runs: [{ category_id: 'c1', status: 'active' }], participants: [part()] }).length, 1)
})
test('events sorted newest first, null date last', () => {
  const b = base()
  const r = shapeMyResults({
    ...b,
    events: [
      { id: 'e1', name: 'Old', date: '2026-01-01', slug: 'old' },
      { id: 'e2', name: 'New', date: '2026-11-01', slug: 'new' },
      { id: 'e3', name: 'None', date: null, slug: 'none' },
    ],
    categories: [{ id: 'c1', untimed: false }, { id: 'c2', untimed: false }, { id: 'c3', untimed: false }],
    runs: [{ category_id: 'c1', status: 'finished' }, { category_id: 'c2', status: 'finished' }, { category_id: 'c3', status: 'finished' }],
    participants: [part(), part({ id: 'p2', event_id: 'e2', category_id: 'c2' }), part({ id: 'p3', event_id: 'e3', category_id: 'c3' })],
  })
  assert.deepEqual(r.map((e) => e.slug), ['new', 'old', 'none'])
})

test('exactEmailRows keeps only an exact address, so an ilike `*` wildcard matches nobody else', () => {
  const rows = [{ id: 1, email: ' A*C@X.pl ' }, { id: 2, email: 'abc@x.pl' }, { id: 3, email: 'a*c@x.pl' }, { id: 4, email: null }]
  assert.deepEqual(exactEmailRows(rows, 'a*c@x.pl').map((r) => r.id), [1, 3])
  assert.deepEqual(exactEmailRows(rows, ''), [])
})
