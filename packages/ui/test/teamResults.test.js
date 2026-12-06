import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeTeamResults, teamRunners, formatTeamMs, lapRunnerCells, runnerTeam, relayTotalLaps } from '../src/lib/teamResults.js'

const MIN = 60_000
let n = 0
const row = (teamId, leg, { gun = null, status, lastName = `R${++n}` } = {}) => ({
  id: `r${++n}`,
  participantId: `p${n}`,
  finishTime: gun != null ? new Date(gun).toISOString() : null,
  gunDurationMs: gun,
  status: status ?? (gun != null ? 'finished' : 'started'),
  participant: { teamId, teamLeg: leg, bibNumber: n, lastName },
})

test('relay: leg times are differences of brutto times, team time is the last leg', () => {
  const [t] = computeTeamResults({
    mode: 'relay',
    results: [row('A', 2, { gun: 21 * MIN }), row('A', 1, { gun: 10 * MIN }), row('A', 3, { gun: 33 * MIN })],
  })
  assert.equal(t.status, 'finished')
  assert.equal(t.totalMs, 33 * MIN)
  assert.deepEqual(t.members.map(m => [m.leg, m.legMs]), [[1, 10 * MIN], [2, 11 * MIN], [3, 12 * MIN]])
})

test('relay: ranking, gaps and per-leg ranks', () => {
  const teams = computeTeamResults({
    mode: 'relay',
    teamNames: { A: 'Alfa', B: 'Beta' },
    results: [
      row('A', 1, { gun: 10 * MIN }), row('A', 2, { gun: 22 * MIN }),
      row('B', 1, { gun: 11 * MIN }), row('B', 2, { gun: 21 * MIN }),
    ],
  })
  assert.deepEqual(teams.map(t => [t.name, t.position, t.gapMs]), [['Beta', 1, 0], ['Alfa', 2, MIN]])
  const beta = teams[0]
  assert.deepEqual(beta.members.map(m => m.legRank), [2, 1])
})

test('relay: a team on course ranks by legs done, then by its last handover', () => {
  const teams = computeTeamResults({
    mode: 'relay',
    results: [
      row('A', 1, { gun: 10 * MIN }), row('A', 2),
      row('B', 1, { gun: 9 * MIN }), row('B', 2),
      row('C', 1, { gun: 12 * MIN }), row('C', 2, { gun: 20 * MIN }),
    ],
  })
  assert.deepEqual(teams.map(t => [t.teamId, t.status, t.currentLeg]), [['C', 'finished', null], ['B', 'racing', 2], ['A', 'racing', 2]])
})

test('relay: a DNF on any leg sinks the team; DNS on leg 1 is a DNS team', () => {
  const teams = computeTeamResults({
    mode: 'relay',
    results: [
      row('A', 1, { gun: 10 * MIN }), row('A', 2, { status: 'dnf' }),
      row('B', 1, { status: 'dns' }), row('B', 2, { status: 'registered' }),
    ],
  })
  assert.deepEqual(teams.map(t => [t.teamId, t.status, t.position]), [['A', 'dnf', null], ['B', 'dns', null]])
})

test('relay: a missing handover leaves later legs without a leg time', () => {
  const [t] = computeTeamResults({
    mode: 'relay',
    results: [row('A', 1), row('A', 2, { gun: 22 * MIN })],
  })
  assert.equal(t.members[1].legMs, null, 'leg 2 has a brutto time but no known handover')
  assert.equal(t.status, 'racing')
})

test('rows without a team are ignored; default name comes from surnames', () => {
  const teams = computeTeamResults({
    mode: 'relay',
    results: [row(null, null, { gun: MIN }), row('A', 1, { lastName: 'Nowak' }), row('A', 2, { lastName: 'Kowalska' })],
  })
  assert.equal(teams.length, 1)
  assert.equal(teams[0].name, 'Nowak / Kowalska')
})

test('formatTeamMs shows tenths, cut like every race time (never rounded up)', () => {
  assert.equal(formatTeamMs(null), '—')
  assert.equal(formatTeamMs(65_000), '1:05.0')
  assert.equal(formatTeamMs(3_725_000), '1:02:05.0')
  // A relay lap of about 17 s: whole seconds turned 15.98 into 15 and 16.6 into 16.
  assert.equal(formatTeamMs(15_983), '0:15.9')
  assert.equal(formatTeamMs(16_640), '0:16.6')
  assert.equal(formatTeamMs(59_999), '0:59.9')
  assert.equal(formatTeamMs(0), '0:00.0')
})

const GUN = '2026-12-06T10:00:00.000Z'
// Laps of one team in running order: [[participantId, minutes], ...] → team_laps rows.
const lapsOf = (teamId, list) => {
  let t = new Date(GUN).getTime()
  return list.map(([participantId, min], i) => {
    t += min * MIN
    return { id: `${teamId}${i + 1}`, teamId, participantId, closedAt: new Date(t).toISOString() }
  })
}

test('relay_free with a fixed lap count: laps in any order, one runner may run several', () => {
  const a = row('A', null, { lastName: 'Nowak' }), b = row('A', null, { lastName: 'Lis' })
  const laps = lapsOf('A', [[a.participantId, 10], [a.participantId, 11], [b.participantId, 12]]).reverse() // order in the array does not matter
  const [t] = computeTeamResults({ mode: 'relay_free', lapCount: 3, results: [a, b], laps, gunStartedAt: GUN })
  assert.equal(t.status, 'finished')
  assert.equal(t.totalMs, 33 * MIN)
  assert.deepEqual(t.members.map(m => [m.leg, m.participant.lastName, m.legMs / MIN, m.cumulativeMs / MIN]),
    [[1, 'Nowak', 10, 10], [2, 'Nowak', 11, 21], [3, 'Lis', 12, 33]])
  assert.deepEqual(t.runners.map(r => [r.participant.lastName, r.laps, r.bestLapMs / MIN]), [['Nowak', 2, 10], ['Lis', 1, 12]])
})

test('relay_free: a deleted lap is skipped and the next one is timed from the lap before it', () => {
  const a = row('A', null)
  const laps = lapsOf('A', [[a.participantId, 10], [a.participantId, 1], [a.participantId, 10]])
  laps[1].deletedAt = '2026-12-06T11:00:00Z' // a false read, removed by the operator
  const [t] = computeTeamResults({ mode: 'relay_free', results: [{ ...a, status: 'started' }], laps, gunStartedAt: GUN })
  assert.deepEqual(t.members.map(m => [m.leg, m.legMs / MIN]), [[1, 10], [2, 11]])
})

test('relay_free, open-ended: most laps wins, then the earlier last lap; gaps in laps or time', () => {
  const a = row('A', null), b = row('B', null), c = row('C', null)
  const live = (r) => ({ ...r, status: 'started' })
  const teams = computeTeamResults({
    mode: 'relay_free', results: [live(a), live(b), live(c)], gunStartedAt: GUN,
    laps: [
      ...lapsOf('A', [[a.participantId, 10], [a.participantId, 10]]),
      ...lapsOf('B', [[b.participantId, 9], [b.participantId, 10], [b.participantId, 10]]),
      ...lapsOf('C', [[c.participantId, 10], [c.participantId, 11]]),
    ],
  })
  assert.deepEqual(teams.map(t => [t.teamId, t.position, t.completed, t.gapLaps, t.gapMs]),
    [['B', 1, 3, 0, 0], ['A', 2, 2, 1, null], ['C', 3, 2, 1, null]])
  assert.ok(teams.every(t => t.status === 'racing' && t.size === null))
  assert.deepEqual(teams.flatMap(t => t.members).map(m => m.legRank).sort((x, y) => x - y), [1, 2, 3, 4, 5, 6, 7])
})

test('relay_free: when the race is over every team with laps is finished; a team that gave up keeps its laps', () => {
  const a = row('A', null), b = row('B', null, { status: 'dnf' })
  const teams = computeTeamResults({
    mode: 'relay_free', raceFinished: true, gunStartedAt: GUN, results: [{ ...a, status: 'started' }, b],
    laps: [...lapsOf('A', [[a.participantId, 10]]), ...lapsOf('B', [[b.participantId, 9], [b.participantId, 9]])],
  })
  assert.deepEqual(teams.map(t => [t.teamId, t.status, t.position]), [['B', 'dnf', 1], ['A', 'finished', 2]])
})

test('teamRunners: best lap and most laps, across teams', () => {
  const a = row('A', null, { lastName: 'Nowak' }), b = row('A', null, { lastName: 'Lis' }), c = row('B', null, { lastName: 'Wrona' })
  const teams = computeTeamResults({
    mode: 'relay_free', results: [a, b, c], gunStartedAt: GUN,
    laps: [...lapsOf('A', [[a.participantId, 11], [a.participantId, 12], [b.participantId, 10]]), ...lapsOf('B', [[c.participantId, 9]])],
  })
  assert.deepEqual(teamRunners(teams, 'best').map(r => r.participant.lastName), ['Wrona', 'Lis', 'Nowak'])
  assert.deepEqual(teamRunners(teams, 'laps').map(r => [r.participant.lastName, r.laps]), [['Nowak', 2], ['Wrona', 1], ['Lis', 1]])
})

test('teamRunners by gender: only that gender, ranked among themselves', () => {
  const a = row('A', null, { lastName: 'Nowak' }), b = row('A', null, { lastName: 'Lis' }), c = row('B', null, { lastName: 'Wrona' })
  a.participant.gender = 'M'; b.participant.gender = 'K'; c.participant.gender = 'K'
  const teams = computeTeamResults({
    mode: 'relay_free', results: [a, b, c], gunStartedAt: GUN,
    laps: [...lapsOf('A', [[a.participantId, 8], [b.participantId, 10]]), ...lapsOf('B', [[c.participantId, 9]])],
  })
  assert.deepEqual(teamRunners(teams, 'best', 'K').map(r => [r.participant.lastName, r.rank]), [['Wrona', 1], ['Lis', 2]])
  assert.deepEqual(teamRunners(teams, 'best', 'M').map(r => [r.participant.lastName, r.rank]), [['Nowak', 1]])
  assert.equal(teamRunners(teams, 'best').length, 3)
  assert.deepEqual(teamRunners(teams, 'laps', 'K').map(r => [r.participant.lastName, r.rank]), [['Wrona', 1], ['Lis', 2]])
})

test('teamRunners by gender in a fixed-order relay; a runner with no gender only in the whole list', () => {
  const a = row('A', 1, { gun: 10 * MIN, lastName: 'Nowak' }), b = row('A', 2, { gun: 19 * MIN, lastName: 'Lis' }), c = row('A', 3, { gun: 30 * MIN, lastName: 'Wrona' })
  a.participant.gender = 'M'; b.participant.gender = 'K'
  const teams = computeTeamResults({ mode: 'relay', results: [a, b, c] })
  assert.deepEqual(teamRunners(teams, 'best', 'M').map(r => [r.participant.lastName, r.rank]), [['Nowak', 1]])
  assert.deepEqual(teamRunners(teams, 'best', 'K').map(r => [r.participant.lastName, r.rank]), [['Lis', 1]])
  assert.equal(teamRunners(teams, 'best').length, 3)
})

test('teamRunners in a fixed-order relay: every timed leg, fastest first', () => {
  const teams = computeTeamResults({
    mode: 'relay',
    results: [row('A', 1, { gun: 10 * MIN, lastName: 'Nowak' }), row('A', 2, { gun: 19 * MIN, lastName: 'Lis' }), row('A', 3, { lastName: 'Wrona' })],
  })
  assert.deepEqual(teamRunners(teams).map(r => [r.participant.lastName, r.bestLapMs / MIN, r.rank]), [['Lis', 9, 1], ['Nowak', 10, 2]])
})

test('relay_free: a candidate lap is not counted, a counted lap with no runner is, and neither is a runner lap', () => {
  const a = row('A', null), b = row('A', null)
  const laps = lapsOf('A', [[a.participantId, 10], [b.participantId, 1], [null, 10]])
  laps[1].status = 'candidate'
  laps[0].status = 'counted'
  const [t] = computeTeamResults({ mode: 'relay_free', results: [{ ...a, status: 'started' }, { ...b, status: 'started' }], laps, gunStartedAt: GUN })
  assert.equal(t.completed, 2)
  assert.equal(t.runners.length, 2)
  assert.deepEqual(t.runners.map(r => [r.participantId, r.laps]).sort(), [[a.participantId, 1], [b.participantId, 0]].sort())
  assert.equal(t.runners.some(r => r.participantId == null), false)
  assert.equal(t.members[1].participantId, null)
  assert.deepEqual(t.members[1].participant, {})
})

test('relay_free: laps with no status count as before', () => {
  const a = row('A', null)
  const [t] = computeTeamResults({ mode: 'relay_free', results: [{ ...a, status: 'started' }], laps: lapsOf('A', [[a.participantId, 10], [a.participantId, 10]]), gunStartedAt: GUN })
  assert.equal(t.completed, 2)
})

test('relay_free: the lap after a candidate is timed from the last counted lap', () => {
  const a = row('A', null)
  const laps = lapsOf('A', [[a.participantId, 10], [a.participantId, 3], [a.participantId, 8]])
  laps[1].status = 'candidate'
  const [t] = computeTeamResults({ mode: 'relay_free', results: [{ ...a, status: 'started' }], laps, gunStartedAt: GUN })
  assert.deepEqual(t.members.map(m => m.legMs / MIN), [10, 11])
})

test('relay_free: a lap with no runner is shown as „bez biegacza”, never as „#” and a blank name', () => {
  const a = row('A', null, { lastName: 'Nowak' })
  const [t] = computeTeamResults({ mode: 'relay_free', results: [{ ...a, status: 'started' }], laps: lapsOf('A', [[a.participantId, 10], [null, 10]]), gunStartedAt: GUN })
  assert.deepEqual(lapRunnerCells(t.members[1], () => 'X'), { bib: '', name: 'bez biegacza', emoji: '', missing: true })
  assert.deepEqual(lapRunnerCells(t.members[0], (m) => m.participant.lastName), { bib: `#${a.participant.bibNumber}`, name: 'Nowak', emoji: '', missing: false })
})

test('a lap row carries its runner\'s emoji, as the podium of an individual race does', () => {
  const a = row('A', null, { lastName: 'Nowak' })
  a.participant.emoji = '🦊'
  const [t] = computeTeamResults({ mode: 'relay_free', results: [{ ...a, status: 'started' }], laps: lapsOf('A', [[a.participantId, 10]]), gunStartedAt: GUN })
  assert.equal(lapRunnerCells(t.members[0], (m) => m.participant.lastName).emoji, '🦊')
})

test('runnerTeam: a relay_free member gets the team result, not their own DNS row', () => {
  // A finished relay in any order: every member's own row is DNS (laps come from the baton).
  const a = row('A', null, { status: 'dns' }), b = row('A', null, { status: 'dns' })
  const c = row('B', null, { status: 'dns' })
  const laps = [...lapsOf('A', [[a.participantId, 10], [b.participantId, 11], [a.participantId, 12]]),
    ...lapsOf('B', [[c.participantId, 15]])]
  const teams = computeTeamResults({
    mode: 'relay_free', results: [a, b, c], laps, gunStartedAt: GUN, raceFinished: true, teamNames: { A: 'Alfa' },
  })
  const t = runnerTeam(teams, a.participantId)
  assert.deepEqual(t, { teamId: 'A', name: 'Alfa', status: 'finished', position: 1, completed: 3, totalMs: 33 * MIN, legs: false, ownLaps: 2, ownMs: null, ownBestMs: 10 * MIN })
  assert.equal(runnerTeam(teams, c.participantId).position, 2)
  assert.equal(runnerTeam(teams, b.participantId).ownBestMs, 11 * MIN)
  assert.equal(runnerTeam(teams, 'nobody'), null)
})

test('runnerTeam: a fixed-order relay member gets their leg and its time', () => {
  const teams = computeTeamResults({
    mode: 'relay', results: [row('A', 1, { gun: 10 * MIN }), row('A', 2, { gun: 21 * MIN })],
  })
  const pid = teams[0].members[1].participantId
  assert.deepEqual(runnerTeam(teams, pid), { teamId: 'A', name: teams[0].name, status: 'finished', position: 1, completed: 2, totalMs: 21 * MIN, legs: true, ownLaps: 1, ownMs: 11 * MIN, ownBestMs: null })
})

test('runnerTeam: a relay_free team that gave up keeps its place and laps; a live team has a place too', () => {
  const a = row('A', null, { status: 'dnf' }), b = row('B', null, { status: 'started' })
  const laps = [...lapsOf('A', [[a.participantId, 10]]), ...lapsOf('B', [[b.participantId, 9], [b.participantId, 9]])]
  const teams = computeTeamResults({ mode: 'relay_free', results: [a, b], laps, gunStartedAt: GUN })
  const gaveUp = runnerTeam(teams, a.participantId)
  assert.deepEqual([gaveUp.status, gaveUp.position, gaveUp.completed], ['dnf', 2, 1])
  const live = runnerTeam(teams, b.participantId)
  assert.deepEqual([live.status, live.position, live.completed], ['racing', 1, 2])
})

test('runnerTeam: a relay_free member with no laps has ownLaps 0 and no best lap', () => {
  const a = row('A', null, { status: 'dns' }), b = row('A', null, { status: 'dns' })
  const teams = computeTeamResults({
    mode: 'relay_free', results: [a, b], laps: lapsOf('A', [[a.participantId, 10]]), gunStartedAt: GUN, raceFinished: true,
  })
  const t = runnerTeam(teams, b.participantId)
  assert.equal(t.ownLaps, 0)
  assert.equal(t.ownBestMs, null)
})

test('relayTotalLaps: every counted lap of every team, removed and candidate laps left out', () => {
  const a = row('A', null), b = row('B', null)
  const laps = [...lapsOf('A', [[a.participantId, 10], [a.participantId, 10]]), ...lapsOf('B', [[b.participantId, 9]])]
  laps.push({ id: 'x', teamId: 'B', participantId: b.participantId, closedAt: '2026-12-06T12:00:00Z', status: 'candidate' })
  laps[0].deletedAt = '2026-12-06T11:00:00Z'
  const teams = computeTeamResults({ mode: 'relay_free', results: [a, b], laps, gunStartedAt: GUN })
  assert.equal(relayTotalLaps(teams), 2)
  assert.equal(relayTotalLaps([]), 0)
})
