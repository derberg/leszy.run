import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { resultShareLine } from '../../src/lib/resultShare.js'

const GUN = '2026-10-17T09:00:00Z'

function snap({ results, participants, teams = null, runStatus = 'finished', categoryId = 'c10', categories }) {
  return {
    categories: categories ?? [{ id: categoryId, name: categoryId === 'c10' ? '10 km' : 'Sztafeta' }],
    checkpoints: [], checkpointCategories: [],
    raceRuns: [{ id: 'run', category_id: categoryId, status: runStatus, started_at: GUN, created_at: GUN }],
    participants, results, observations: [], teams,
  }
}
const part = (id, bib, extra = {}) => ({ id, category_id: 'c10', bib_number: bib, first_name: id, last_name: 'X', ...extra })
const res = (id, pid, extra) => ({ id, race_run_id: 'run', participant_id: pid, status: 'finished', ...extra })

const s = snap({
  participants: [part('p1', 1, { first_name: 'Ala', last_name: 'Nowak' }), part('p2', 2), part('p3', 3), part('p4', 4), part('p5', 5, { deleted_at: '2026-11-01' })],
  results: [
    res('r1', 'p1', { finish_time: 'f1', start_time: GUN, duration_ms: 1000000, gun_duration_ms: 1001000 }),
    res('r2', 'p2', { finish_time: 'f2', start_time: GUN, duration_ms: 1100000, gun_duration_ms: 1101000 }),
    res('r3', 'p3', { status: 'dnf', start_time: GUN }),
    res('r4', 'p4', { status: 'dns' }),
    res('r5', 'p5', { finish_time: 'f5', start_time: GUN, duration_ms: 1200000, gun_duration_ms: 1201000 }),
  ],
})

describe('resultShareLine individual', () => {
  it('finished', () => {
    assert.deepEqual(resultShareLine(s, '1'), {
      name: 'Ala Nowak', bib: 1, categoryName: '10 km', kind: 'individual', status: 'final', position: 1, time: '0:16:41',
    })
  })
  it('second place', () => assert.equal(resultShareLine(s, '2').position, 2))
  it('dnf', () => {
    const l = resultShareLine(s, '3')
    assert.equal(l.status, 'dnf'); assert.equal(l.position, null); assert.equal(l.time, null)
  })
  it('dns', () => {
    const l = resultShareLine(s, '4')
    assert.equal(l.status, 'dns'); assert.equal(l.position, null); assert.equal(l.time, null)
  })
  it('anonymised name', () => assert.equal(resultShareLine(s, '5').name, 'Uczestnik anonimowy'))
  it('on course is null', () => {
    const a = snap({ participants: [part('p1', 1)], results: [res('r1', 'p1', { status: 'started', start_time: GUN })], runStatus: 'active' })
    assert.equal(resultShareLine(a, '1'), null)
  })
  it('no run is null', () => assert.equal(resultShareLine({ ...s, raceRuns: [] }, '1'), null))
  it('unknown bib is null', () => assert.equal(resultShareLine(s, '99'), null))
  it('garbage bib is null', () => assert.equal(resultShareLine(s, 'abc'), null))
  it('bib in two shown categories is null', () => {
    const two = snap({
      categories: [{ id: 'c10', name: '10 km' }, { id: 'c5', name: '5 km' }],
      participants: [part('p1', 1), part('q1', 1, { category_id: 'c5' })],
      results: [res('r1', 'p1', { finish_time: 'f', start_time: GUN, duration_ms: 1 })],
    })
    assert.equal(resultShareLine(two, '1'), null)
  })
  it('participant of a category not shown is ignored', () => {
    const one = snap({
      participants: [part('p1', 1), part('q1', 1, { category_id: 'hidden' })],
      results: [res('r1', 'p1', { finish_time: 'f', start_time: GUN, duration_ms: 1000 })],
    })
    assert.equal(resultShareLine(one, '1').position, 1)
  })
})

describe('resultShareLine team', () => {
  const mk = tid => ({ teamId: tid, teamLeg: null })
  const t = snap({
    categoryId: 'cr',
    participants: ['a1', 'a2', 'b1'].map((id, i) => part(id, i + 1, { category_id: 'cr' })),
    results: [
      res('r0', 'a1', { status: 'dns' }), // own row DNS, team still ran
      res('r1', 'a2', { status: 'finished', start_time: GUN }),
      res('r2', 'b1', { status: 'finished', start_time: GUN }),
    ],
    runStatus: 'finished',
    teams: {
      categories: { cr: { mode: 'relay_free', lapCount: null } },
      members: { a1: mk('A'), a2: mk('A'), b1: mk('B') },
      names: { A: 'Alfa', B: 'Beta' },
      laps: [
        { id: 'l1', raceRunId: 'run', teamId: 'A', participantId: 'a2', closedAt: '2026-10-17T09:05:00Z' },
        { id: 'l2', raceRunId: 'run', teamId: 'A', participantId: 'a2', closedAt: '2026-10-17T09:10:00Z' },
        { id: 'l3', raceRunId: 'run', teamId: 'B', participantId: 'b1', closedAt: '2026-10-17T09:06:00Z' },
      ],
    },
  })
  it('a member with own DNS row gets the team result', () => {
    const l = resultShareLine(t, '1')
    assert.equal(l.kind, 'team')
    assert.equal(l.teamName, 'Alfa')
    assert.equal(l.position, 1)
    assert.equal(l.laps, 2)
    assert.equal(l.status, 'final')
    assert.equal(l.categoryName, 'Sztafeta')
    assert.equal(l.time, null) // any order: laps rank, the team time does not count
    assert.equal(l.legs, false)
    assert.equal(l.ownLaps, 0) // member a1 ran none; a2 ran both
    assert.equal(resultShareLine(t, '2').ownLaps, 2)
    assert.equal(resultShareLine(t, '1').bestLap, null) // no laps
    assert.match(resultShareLine(t, '2').bestLap, /^\d/) // from teamRunners(...).bestLapMs
  })
  it('other team second', () => assert.equal(resultShareLine(t, '3').position, 2))
})

describe('resultShareLine team, as the card shows it', () => {
  const mk = tid => ({ teamId: tid, teamLeg: null })
  const lap = (id, tid, pid, at) => ({ id, raceRunId: 'run', teamId: tid, participantId: pid, closedAt: `2026-10-17T${at}Z` })
  function relay({ runStatus, lapCount = null, laps = [], rows }) {
    return snap({
      categoryId: 'cr', runStatus,
      participants: ['a1', 'a2'].map((id, i) => part(id, i + 1, { category_id: 'cr' })),
      results: rows ?? [res('r1', 'a1', { status: 'started', start_time: GUN }), res('r2', 'a2', { status: 'started', start_time: GUN })],
      teams: {
        categories: { cr: { mode: 'relay_free', lapCount } },
        members: { a1: mk('A'), a2: mk('A') },
        names: { A: 'Alfa' },
        laps,
      },
    })
  }
  it('racing: no line', () => {
    const s = relay({ runStatus: 'active', laps: [lap('l1', 'A', 'a1', '09:05:00')] })
    assert.equal(resultShareLine(s, '1'), null)
  })
  it('reaching lapCount mid-run is final', () => {
    const s = relay({ runStatus: 'active', lapCount: 2, laps: [lap('l1', 'A', 'a1', '09:05:00'), lap('l2', 'A', 'a2', '09:10:00')] })
    const l = resultShareLine(s, '2')
    assert.equal(l.status, 'final')
    assert.equal(l.position, 1)
    assert.equal(l.laps, 2)
  })
  it('a DNF team keeps its place and laps', () => {
    const s = relay({
      runStatus: 'active',
      rows: [res('r1', 'a1', { status: 'dnf', start_time: GUN }), res('r2', 'a2', { status: 'dnf', start_time: GUN })],
      laps: [lap('l1', 'A', 'a1', '09:05:00')],
    })
    const l = resultShareLine(s, '1')
    assert.equal(l.status, 'dnf')
    assert.equal(l.position, 1)
    assert.equal(l.laps, 1)
    assert.equal(l.time, null)
  })
  it('a DNS team is DNS with no place or time', () => {
    const s = relay({
      runStatus: 'finished',
      rows: [res('r1', 'a1', { status: 'dns' }), res('r2', 'a2', { status: 'dns' })],
    })
    const l = resultShareLine(s, '1')
    assert.equal(l.status, 'dns')
    assert.equal(l.position, null)
    assert.equal(l.time, null)
  })
  it('a runner with no team in a team category is an individual, as on the card', () => {
    const s = relay({
      runStatus: 'finished',
      rows: [res('r1', 'a1', { status: 'finished', start_time: GUN, finish_time: 'f', duration_ms: 1000, gun_duration_ms: 1000 }), res('r2', 'a2', { status: 'dns' })],
    })
    s.teams.members = {} // nobody is on a team
    const l = resultShareLine(s, '1')
    assert.equal(l?.kind, 'individual')
  })
})
