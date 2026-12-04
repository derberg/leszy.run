import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { resultLine } from '../../src/lib/myResults.js'

const GUN = '2026-10-17T09:00:00Z'

function snap({ results, participants, teams = null, runStatus = 'finished', categoryId = 'c10' }) {
  return {
    categories: [{ id: categoryId, name: categoryId === 'c10' ? '10 km' : 'Sztafeta' }],
    checkpoints: [], checkpointCategories: [],
    raceRuns: [{ id: 'run', category_id: categoryId, status: runStatus, started_at: GUN, created_at: GUN }],
    participants, results, observations: [], teams,
  }
}
const part = (id, bib, extra = {}) => ({ id, category_id: 'c10', bib_number: bib, first_name: id, last_name: 'X', ...extra })
const res = (id, pid, extra) => ({ id, race_run_id: 'run', participant_id: pid, status: 'finished', ...extra })
const entry = (participantId, categoryId = 'c10') => ({ participantId, categoryId, label: 'self' })

const base = {
  participants: [part('p1', 1), part('p2', 2), part('p3', 3), part('p4', 4)],
  results: [
    res('r1', 'p1', { finish_time: 'f1', start_time: GUN, duration_ms: 1000000, gun_duration_ms: 1001000 }),
    res('r2', 'p2', { finish_time: 'f2', start_time: GUN, duration_ms: 1100000, gun_duration_ms: 1101000 }),
    res('r3', 'p3', { status: 'dnf', start_time: GUN }),
    res('r4', 'p4', { status: 'dns' }),
  ],
}

describe('resultLine individual', () => {
  const s = snap(base)
  it('first finisher', () => {
    assert.deepEqual(resultLine(s, entry('p1')),
      { kind: 'individual', categoryName: '10 km', status: 'final', position: 1, durationMs: 1001000 })
  })
  it('second finisher', () => {
    assert.equal(resultLine(s, entry('p2')).position, 2)
  })
  it('dnf has no position', () => {
    const l = resultLine(s, entry('p3'))
    assert.equal(l.status, 'dnf')
    assert.equal(l.position, null)
  })
  it('dns is null', () => assert.equal(resultLine(s, entry('p4')), null))
  it('missing participant is null', () => assert.equal(resultLine(s, entry('nope')), null))
  it('a runner still on course gets no place', () => {
    const l = resultLine(snap({ participants: [part('p1', 1)], results: [res('r1', 'p1', { status: 'started', start_time: GUN })], runStatus: 'active' }), entry('p1'))
    assert.equal(l.status, 'started')
    assert.equal(l.position, null)
  })
  it('shows the gun time when gun and net differ', () => {
    assert.equal(resultLine(s, entry('p2')).durationMs, 1101000)
  })
  it('falls back to net duration without a gun time', () => {
    const l = resultLine(snap({ participants: [part('p1', 1)], results: [res('r1', 'p1', { finish_time: 'f', duration_ms: 7 })] }), entry('p1'))
    assert.equal(l.durationMs, 7)
  })
  it('falls back to gun duration', () => {
    const l = resultLine(snap({ participants: [part('p1', 1)], results: [res('r1', 'p1', { finish_time: 'f', gun_duration_ms: 5 })] }), entry('p1'))
    assert.equal(l.durationMs, 5)
  })
  it('null when the category has no run', () => {
    assert.equal(resultLine({ ...s, raceRuns: [] }, entry('p1')), null)
  })
})

describe('resultLine team', () => {
  const mk = tid => ({ teamId: tid, teamLeg: null })
  const s = snap({
    categoryId: 'cr',
    participants: ['a1', 'a2', 'b1'].map((id, i) => part(id, i + 1, { category_id: 'cr' })),
    results: ['a1', 'a2', 'b1'].map((id, i) => res('r' + i, id, { status: 'started', start_time: GUN })),
    runStatus: 'active',
    teams: {
      categories: { cr: { mode: 'relay_free', lapCount: null } },
      members: { a1: mk('A'), a2: mk('A'), b1: mk('B') },
      names: { A: 'Alfa', B: 'Beta' },
      laps: [
        { id: 'l1', raceRunId: 'run', teamId: 'A', participantId: 'a1', closedAt: '2026-10-17T09:05:00Z' },
        { id: 'l2', raceRunId: 'run', teamId: 'A', participantId: 'a2', closedAt: '2026-10-17T09:10:00Z' },
        { id: 'l3', raceRunId: 'run', teamId: 'B', participantId: 'b1', closedAt: '2026-10-17T09:06:00Z' },
      ],
    },
  })
  it('the team with more laps is first', () => {
    const l = resultLine(s, entry('a2', 'cr'))
    assert.equal(l.kind, 'team')
    assert.equal(l.position, 1)
    assert.equal(l.completed, 2)
    assert.equal(l.teamName, 'Alfa')
    assert.equal(l.mode, 'relay_free')
    assert.equal(l.categoryName, 'Sztafeta')
  })
  it('the other team is second', () => {
    const l = resultLine(s, entry('b1', 'cr'))
    assert.equal(l.position, 2)
    assert.equal(l.completed, 1)
  })
})
