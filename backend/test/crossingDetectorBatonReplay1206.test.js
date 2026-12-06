import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadFixture, replayBatonRelay } from './helpers/batonReplay.js'

// Replay of II Sztafeta Mikołajów, Szubin, 2026-12-06 (checkpoint1, race run 2626bcd0): 30 teams
// of 5 on a stadium loop of about 2 minutes, one hour, the event's settings (lap threshold -7200,
// arrival silence 30 s, min lap 35 s). Every read at or above -7800 after the detector's dedup.
// `truth` is the operator's corrected record: 1017 counted laps, of which 10 were added by hand
// (9 the baton missed, 1 a baton that came in a second after Stop).
//
// On the host (and in this replay with the code of the day): 1007 baton laps, 190 without a
// runner, 21 credited to the wrong member (the speaker #16 standing at the gate got #18's laps,
// #129 got #128's, whose chip was never read, the waiting changeover got others), and 258
// candidates, 249 of them noise: every changeover walking up to the line after half a minute away
// looked like a runner in from the course.
const fixture = loadFixture('relay-baton-2026-12-06.json.gz')

test('replay 2026-12-06: with the lap threshold of the day (-7200) the laps are the host\'s 1007', async (t) => {
  const { score } = await replayBatonRelay(t, fixture)
  const s = score(fixture.truth)
  assert.equal(s.counted, 1007)
  assert.deepEqual(s.extra, [])
})

// At this stadium no baton was ever heard away from a handover, while 7 handovers with a hand on
// the tag peaked at -7250 to -7600. A threshold measured on site (between the two) counts them.
test('replay 2026-12-06: a lap threshold of -7800 counts the 7 weak handovers and no false lap', async (t) => {
  const { score } = await replayBatonRelay(t, fixture, { lapRssiCdbm: -7800 })
  const s = score(fixture.truth)
  assert.equal(s.counted, 1014)
  assert.deepEqual(s.extra, [], 'every counted lap is one the operator has')
  // Still missing (3 of the operator's 1017): team 146's two laps whose baton was never heard, and
  // team 76's baton that came in a second after Stop.
})

test('replay 2026-12-06: attribution credits no lap to the wrong member (lap threshold of the day)', async (t) => {
  const s = (await replayBatonRelay(t, fixture)).score(fixture.truth)
  assert.deepEqual(s.wrong, [])
  assert.equal(s.right, 985)
  assert.equal(s.noRunner, 22)
})

test('replay 2026-12-06: attribution credits no lap to the wrong member (lap threshold -7800)', async (t) => {
  const s = (await replayBatonRelay(t, fixture, { lapRssiCdbm: -7800 })).score(fixture.truth)
  assert.deepEqual(s.wrong, [])
  assert.equal(s.right, 993)
  // 7 of them are #128's (below); the rest, a chip read only after the baton had gone and a
  // team whose substitute ran most laps, are the operator's to assign.
  assert.equal(s.noRunner, 21)
})

test('replay 2026-12-06: the speaker standing at the gate (#16) is credited only with his own laps', async (t) => {
  const { laps, bibOf, gunMs } = await replayBatonRelay(t, fixture)
  const his = laps.filter(l => l.teamId === 't16' && l.status === 'counted' && bibOf(l.participantId) === 16)
  assert.ok(his.length >= 5)
  for (const l of his) {
    const ms = l.closedAt.getTime() - gunMs
    const row = fixture.truth.t16.find(([at]) => Math.abs(at - ms) < 8000)
    assert.equal(row[1], 16, `the lap at ${ms} ms is #${row[1]}'s`)
  }
})

test('replay 2026-12-06: #128, whose chip was never read, leaves her laps without a runner instead of #129\'s', async (t) => {
  const { laps, bibOf, gunMs } = await replayBatonRelay(t, fixture)
  const hers = fixture.truth.t126.filter(([, bib]) => bib === 128)
  assert.equal(hers.length, 7)
  for (const [ms] of hers) {
    const lap = laps.find(l => l.teamId === 't126' && l.status === 'counted' && Math.abs(l.closedAt.getTime() - gunMs - ms) < 8000)
    assert.equal(bibOf(lap.participantId), null)
  }
})

test('replay 2026-12-06: the candidates are exactly the 9 laps the baton missed, each with its runner', async (t) => {
  const s = (await replayBatonRelay(t, fixture)).score(fixture.truth)
  assert.equal(s.candidates.length, 9)
  assert.equal(s.candidatesOnMissed, 9)
  for (const [team, ms, bib, truthBib] of s.candidates) assert.equal(bib, truthBib, `${team} at ${ms} ms`)
})

test('replay 2026-12-06: with the lap threshold at -7800 the candidates are the 2 laps whose baton was never heard', async (t) => {
  const s = (await replayBatonRelay(t, fixture, { lapRssiCdbm: -7800 })).score(fixture.truth)
  assert.deepEqual(s.candidates.map(([team, , bib, truthBib]) => [team, bib, truthBib]), [['t146', 148, 148], ['t146', 148, 148]])
})
