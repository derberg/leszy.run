// Run: node --test frontend/src/lib/manualPasses.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { streamWithPasses, passesByRunner, keepLastOnline } from './manualPasses.js'

const lap = (id, closedAt) => ({ id, closedAt })
const pass = (id, observedAt, participantId = 'p1', bibNumber = 7) => ({ id, observedAt, participantId, bibNumber })

test('stream interleaves passes and laps newest first', () => {
  const out = streamWithPasses(
    [lap('l1', '2026-12-04T10:00:00.000Z'), lap('l2', '2026-12-04T10:10:00.000Z')],
    [pass('a', '2026-12-04T10:05:00.000Z')],
  )
  assert.deepEqual(out.map(r => r.lap?.id ?? r.pass.id), ['l2', 'a', 'l1'])
  assert.deepEqual(out.map(r => r.kind), ['lap', 'pass', 'lap'])
})

test('stream puts a lap before a pass at the same ms', () => {
  const t = '2026-12-04T10:00:00.000Z'
  const out = streamWithPasses([lap('l', t)], [pass('a', t)])
  assert.deepEqual(out.map(r => r.kind), ['lap', 'pass'])
})

test('stream keeps an unknown bib', () => {
  const out = streamWithPasses([], [pass('x', '2026-12-04T10:00:00.000Z', null, 999)])
  assert.equal(out.length, 1)
  assert.equal(out[0].pass.participantId, null)
})

test('passesByRunner groups and orders oldest first', () => {
  const m = passesByRunner([
    pass('b', '2026-12-04T10:02:00.000Z', 'p1'),
    pass('a', '2026-12-04T10:01:00.000Z', 'p1'),
    pass('c', '2026-12-04T10:03:00.000Z', null),
  ])
  assert.deepEqual(m.get('p1').map(p => p.id), ['a', 'b'])
  assert.deepEqual(m.get(null).map(p => p.id), ['c'])
})

test('keepLastOnline keeps the last online passes through an offline answer', () => {
  const a = pass('a', '2026-12-04T10:00:00.000Z')
  const on = keepLastOnline(undefined, { data: [a], online: true })
  assert.deepEqual(on, { passes: [a], offline: false })
  const off = keepLastOnline(on, { data: [], online: false })
  assert.deepEqual(off, { passes: [a], offline: true })
  assert.deepEqual(keepLastOnline(off, { data: [a, pass('b', '2026-12-04T10:01:00.000Z')], online: true }).offline, false)
})

test('keepLastOnline: offline with nothing to show is not labelled; online empty clears', () => {
  assert.deepEqual(keepLastOnline(undefined, { data: [], online: false }), { passes: [], offline: false })
  const a = pass('a', '2026-12-04T10:00:00.000Z')
  assert.deepEqual(keepLastOnline({ passes: [a] }, { data: [], online: true }), { passes: [], offline: false })
})
