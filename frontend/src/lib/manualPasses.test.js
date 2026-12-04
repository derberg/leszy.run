// Run: node --test frontend/src/lib/manualPasses.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pairLapsWithPasses, passesByRunner, keepLastOnline } from './manualPasses.js'

const lap = (id, closedAt) => ({ id, closedAt })
const pass = (id, observedAt, participantId = 'p1', bibNumber = 7) => ({ id, observedAt, participantId, bibNumber })

const T = (sec) => new Date(Date.UTC(2026, 11, 4, 10, 0, 0) + sec * 1000).toISOString()
const plap = (id, sec, teamId = 'T1', participantId = null) => ({ id, closedAt: T(sec), teamId, participantId })
const teamOf = (pid) => ({ p1: 'T1', p2: 'T1', q1: 'T2' }[pid] ?? null)
const pair = (laps, passes) => pairLapsWithPasses(laps, passes, { teamOf })
const brief = (rows) => rows.map(r => [r.lap?.id ?? null, r.pass?.id ?? null, r.flag])

test('pairs a lap with the nearest pass of its team within 30 s', () => {
  const rows = pair([plap('l', 0)], [pass('far', T(12), 'p1'), pass('near', T(-3), 'p1')])
  assert.ok(rows.some(r => r.lap?.id === 'l' && r.pass?.id === 'near' && r.flag === null))
  assert.ok(rows.some(r => !r.lap && r.pass?.id === 'far' && r.flag === 'no_lap'))
})

test('never pairs across teams or beyond the window', () => {
  const rows = pair([plap('l', 0)], [pass('o', T(1), 'q1'), pass('w', T(31), 'p1')])
  assert.deepEqual(rows.map(r => r.flag).sort(), ['no_lap', 'no_lap', 'no_pass'])
  assert.ok(rows.every(r => !(r.lap && r.pass)))
})

test('each pass pairs once', () => {
  const rows = pair([plap('a', 0), plap('b', 5)], [pass('x', T(2), 'p1')])
  assert.equal(rows.filter(r => r.lap && r.pass).length, 1)
  assert.equal(rows.filter(r => r.flag === 'no_pass').length, 1)
})

test('flags a runner mismatch', () => {
  const rows = pair([plap('l', 0, 'T1', 'p1')], [pass('x', T(1), 'p2')])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].flag, 'runner_mismatch')
  assert.equal(rows[0].teamId, 'T1')
})

test('unknown bib stays a no_lap row', () => {
  const rows = pair([plap('l', 0)], [pass('x', T(1), null, 999)])
  assert.deepEqual(rows.map(r => r.flag).sort(), ['no_lap', 'no_pass'])
})

test('removed laps never pair', () => {
  const rows = pair([{ ...plap('l', 0), deletedAt: T(1) }], [pass('x', T(1), 'p1')])
  assert.ok(rows.every(r => !(r.lap && r.pass)))
})

test('orders rows newest first, a lap before a pass on a tie', () => {
  const rows = pair([plap('a', 0), plap('b', 100, 'T2')], [pass('x', T(50), 'p1'), pass('y', T(100), 'q1')])
  assert.deepEqual(brief(rows), [['b', 'y', null], [null, 'x', 'no_lap'], ['a', null, 'no_pass']])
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
