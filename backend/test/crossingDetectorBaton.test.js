import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CrossingDetector } from '../src/mqtt/crossingDetector.js'
import { createFakeDb, createFakeBroadcast, wait, until } from './helpers/fakeDb.js'

// Relay in any order: the team's laps come only from its
// baton tag; runner tags only say who ran (attribution) or raise a candidate.
// All windows are scaled down so the tests run in real time. Reads of one EPC within 200 ms
// are dropped unless stronger (the detector's dedup window), so a tag "read continuously"
// is kept about every 200 ms; the burst gap (400 ms) is above that.
const QUIET = 40
const ARRIVAL = 500
const WINDOWS = {
  burstGapMs: 400, attributionBeforeMs: 450, attributionAfterMs: 450, batonPassMaxMs: 1000, batonGoneMinMs: 0,
  departureBeforeMs: 400, departureAfterMs: 250, lapQuietAfterMs: 400, lapQuietBeforeMs: 400, shortLapQuietMs: 300,
  meetingWindowMs: 250, missedLapWindowMs: 1000, freshWithinMs: 400, strongSegmentGapMs: 300,
}
// A baton pass closes once the baton has been silent for the gone window (40 ms here), and never
// before the attribution window after its first read has passed.
const CLOSE = WINDOWS.attributionAfterMs + 60
// Two members meeting at the line are decided once the missed-lap window after it has passed
// (plus the detector's 1 s margin).
const CANDIDATE_CHECK = WINDOWS.missedLapWindowMs + 1000 + 60

const config = (over = {}) => ({
  id: 'e1',
  rssiThreshold: -9000, goneWindowSeconds: 0.04, minFinishSeconds: 0, gunBackfillEnabled: false,
  rfidMode: 'single', rfidTopicMain: 'leszyrun', rfidTopicFinish: 'leszyrun/finish',
  teamMode: 'relay_free', teamLapCount: null,
  batons: [{ teamId: 'T', epc: 'B1' }],
  ...over,
})
const TEAM = [
  { id: 'p1', rfidEpc: 'E1', teamId: 'T' },
  { id: 'p2', rfidEpc: 'E2', teamId: 'T' },
]

async function makeRace(t, { cfg = config(), lapRows = [], gunAgoMs = 60_000, participants = TEAM, windows = {}, lapInsertDelayMs = 0 } = {}) {
  const db = createFakeDb({ lapRows, lapInsertDelayMs })
  const broadcast = createFakeBroadcast()
  const detector = new CrossingDetector({
    db, broadcast, finishQuietMs: QUIET, finishMaxPassMs: 4 * QUIET, lapArrivalSilenceMs: ARRIVAL, batonWindows: { ...WINDOWS, ...windows },
  })
  const raceRun = { id: 'rr1', startedAt: new Date(Date.now() - gunAgoMs) }
  await detector.startRace(raceRun, cfg, participants)
  t.after(() => detector.stopRace(raceRun.id).catch(() => {}))
  return { detector, db, broadcast }
}
const read = (epc, rssi = -4000) => ({ epc, rssiCdbm: rssi, antennaPort: 1, topic: 'leszyrun', receivedAt: new Date().toISOString(), raw: {} })
const rows = (db) => db._inserts().team_laps ?? []
const counted = (db) => rows(db).filter(l => l.status === 'counted')
const candidates = (db) => rows(db).filter(l => l.status === 'candidate')
const teamState = (detector) => detector.activeRaces.get('rr1').freeRelay.teams.get('T')

// Reads `epcs` every `every` ms for `ms` ms.
async function hold(detector, epcs, ms, { every = 100, rssi = -5000 } = {}) {
  for (let elapsed = 0; elapsed < ms; elapsed += every) {
    for (const e of epcs) detector.processEvent(read(e, rssi))
    await wait(every)
  }
}

test('(a) a baton pass closes a lap credited to the runner who came in with it', async (t) => {
  const { detector, db, broadcast } = await makeRace(t)
  detector.processEvent(read('E1', -5000))
  detector.processEvent(read('B1', -5000))
  await wait(5)
  detector.processEvent(read('B1', -3500))
  detector.processEvent(read('E1', -3600))
  await wait(CLOSE)
  assert.deepEqual(rows(db).map(l => [l.participantId, l.source, l.status, l.peakRssiCdbm]), [['p1', 'baton', 'counted', -3500]])
  const sent = broadcast.sent.filter(s => s.event === 'team:lap').map(s => s.payload)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].lapNumber, 1)
  assert.equal(teamState(detector).laps, 1)
  await wait(CANDIDATE_CHECK + 60)
  assert.equal(candidates(db).length, 0, 'the runner came with the baton: no candidate')
  assert.equal((db._inserts().gate_events ?? []).filter(g => g.epc === 'B1').length, 2, 'baton reads are audited')
})

test('(b) a teammate waiting at the antenna while the baton comes and goes is never credited, never a candidate', async (t) => {
  const { detector, db } = await makeRace(t, { cfg: config({ minFinishSeconds: 1 }), gunAgoMs: 0 })
  await hold(detector, ['E2'], 1500)                       // p2 waits at the line from the gun
  await hold(detector, ['E2', 'E1', 'B1'], 300)            // p1 arrives with the baton, hands over
  await hold(detector, ['E1'], 1500)                       // p2 runs off with it; p1 stays at the line
  await hold(detector, ['E1', 'E2', 'B1'], 300)            // p2 back with the baton
  await wait(CLOSE + CANDIDATE_CHECK + 100)
  assert.deepEqual(counted(db).map(l => [l.participantId, l.source]), [['p1', 'baton'], ['p2', 'baton']])
  assert.equal(candidates(db).length, 0)
})

test('(c) a baton left next to the antenna makes one lap, never more', async (t) => {
  const { detector, db } = await makeRace(t)
  await hold(detector, ['B1'], 1500)
  await wait(CLOSE)
  assert.equal(counted(db).length, 1)
  assert.equal(counted(db)[0].participantId, null, 'no runner came in: the lap has none')
  assert.equal(teamState(detector).laps, 1)
})

test('(d) two members meeting at the line without the baton raise one candidate, which does not count', async (t) => {
  const { detector, db, broadcast } = await makeRace(t)
  detector.processEvent(read('E1', -5000))
  await wait(5)
  const meeting = read('E2', -6000)                     // p2 heard with p1 at the line: they met
  detector.processEvent(meeting)
  await hold(detector, ['E1', 'E2'], 300, { rssi: -6000 })
  await wait(CANDIDATE_CHECK + 100)
  assert.deepEqual(candidates(db).map(l => [l.source, l.status]), [['chip', 'candidate']])
  assert.equal(candidates(db)[0].closedAt.getTime(), new Date(meeting.receivedAt).getTime(), 'timed when they met')
  assert.equal(counted(db).length, 0)
  assert.equal(teamState(detector).laps, 0)
  assert.equal(broadcast.sent.filter(s => s.event === 'team:lap')[0].payload.status, 'candidate')
  // The team's first counted lap is still lap 1.
  await wait(ARRIVAL)
  detector.processEvent(read('B1'))
  await wait(CLOSE)
  assert.equal(counted(db).length, 1)
  assert.equal(broadcast.sent.filter(s => s.event === 'team:lap').at(-1).payload.lapNumber, 1)
})

test('(e) runner tags alone never close a lap', async (t) => {
  const { detector, db } = await makeRace(t)
  for (let i = 0; i < 3; i++) {
    detector.processEvent(read(i % 2 ? 'E2' : 'E1', -3500))
    await wait(CLOSE)
    await wait(ARRIVAL + 20)
  }
  await wait(CANDIDATE_CHECK)
  assert.equal(counted(db).length, 0)
  assert.equal(teamState(detector).laps, 0)
  assert.equal(candidates(db).length, 0, 'one runner at a time at the line is no missed lap')
})

test('(f) a category with the old team_lap_source = \'runner\' stored is still baton-only', async (t) => {
  // The column is kept for sync only; nothing reads it. Runner passes never close a lap there.
  const { detector, db } = await makeRace(t, { cfg: config({ teamLapSource: 'runner', teamLapCount: 3 }) })
  assert.equal(detector.activeRaces.get('rr1').freeRelay.batonTeamOf.get('B1'), 'T')
  for (let i = 0; i < 3; i++) {
    detector.processEvent(read(i % 2 ? 'E2' : 'E1', -3500))
    await wait(CLOSE)
    await wait(ARRIVAL + 20)
  }
  await wait(CANDIDATE_CHECK)
  assert.equal(counted(db).length, 0, 'runner passes closed no lap')
  detector.processEvent(read('B1', -3500))
  await wait(CLOSE)
  assert.deepEqual(counted(db).map(l => l.source), ['baton'])
})

test('(g) slow approach: a weak first baton read, then stronger ones; the lap is timed at the peak', async (t) => {
  const { detector, db } = await makeRace(t)
  detector.processEvent(read('B1', -7300))
  await wait(10)
  detector.processEvent(read('B1', -6300))
  await wait(10)
  const peak = read('B1', -3450)
  detector.processEvent(peak)
  await wait(10)
  detector.processEvent(read('B1', -5000))
  await wait(CLOSE)
  assert.equal(counted(db).length, 1)
  assert.equal(counted(db)[0].peakRssiCdbm, -3450)
  assert.equal(counted(db)[0].closedAt.getTime(), new Date(peak.receivedAt).getTime())
})

test('min lap from the gun: batons standing at the start line make no lap', async (t) => {
  const { detector, db } = await makeRace(t, { cfg: config({ minFinishSeconds: 30 }), gunAgoMs: 100 })
  await hold(detector, ['B1', 'E1'], 500)
  await wait(CLOSE + CANDIDATE_CHECK + 60)
  assert.equal(rows(db).length, 0)
})

test('reloadBatons: a baton changed mid-race takes effect for the event\'s races', async (t) => {
  const { detector, db } = await makeRace(t)
  detector.reloadBatons('other-event', [{ teamId: 'T', epc: 'B7' }])
  assert.equal(detector.activeRaces.get('rr1').freeRelay.batonTeamOf.get('B1'), 'T', 'another event: untouched')
  detector.reloadBatons('e1', [{ teamId: 'T', epc: 'B2' }])
  detector.processEvent(read('B1'))
  await wait(CLOSE)
  assert.equal(counted(db).length, 0, 'the old tag is no baton any more')
  await wait(ARRIVAL + 20)
  detector.processEvent(read('B2'))
  await wait(CLOSE)
  assert.equal(counted(db).length, 1)
})

test('reloadBatons: a baton scanned at the gate to assign it mid-race makes no lap until it comes back from the course', async (t) => {
  const { detector, db } = await makeRace(t)
  detector.reloadBatons('e1', [{ teamId: 'T', epc: 'B1' }, { teamId: 'T', epc: 'B2' }])
  // The operator holds the new tag at the antenna right after assigning it.
  await hold(detector, ['B2'], 300)
  await wait(CLOSE)
  assert.equal(counted(db).length, 0, 'the assignment scan is no lap')
  // The already mapped baton is not reseeded: it still closes a lap on its first read.
  detector.processEvent(read('B1'))
  await wait(CLOSE)
  assert.equal(counted(db).length, 1, 'an already mapped tag keeps its state')
})

test('reloadBatons: a newly mapped baton closes a lap once it has been silent for the arrival silence', async (t) => {
  const { detector, db } = await makeRace(t)
  detector.reloadBatons('e1', [{ teamId: 'T', epc: 'B2' }])
  detector.processEvent(read('B2'))
  await wait(CLOSE)
  assert.equal(counted(db).length, 0)
  await wait(ARRIVAL + 20)
  detector.processEvent(read('B2'))
  await wait(CLOSE)
  assert.equal(counted(db).length, 1)
})

test('a team without a baton gets only candidates', async (t) => {
  const { detector, db } = await makeRace(t, { cfg: config({ batons: [] }) })
  await hold(detector, ['E1', 'E2'], 300, { rssi: -3500 })
  await wait(CLOSE + CANDIDATE_CHECK + 60)
  assert.equal(counted(db).length, 0)
  assert.equal(candidates(db).length, 1)
})

test('stopping the race closes an open baton pass as a lap', async (t) => {
  const { detector, db } = await makeRace(t)
  detector.processEvent(read('E1', -3600))
  detector.processEvent(read('B1', -3500))
  await wait(5)
  await detector.stopRace('rr1')
  assert.deepEqual(counted(db).map(l => [l.participantId, l.source]), [['p1', 'baton']])
  await wait(CANDIDATE_CHECK + 60)
  assert.equal(candidates(db).length, 0, 'the runner came with the baton: no candidate at the stop')
})

test('after a restart, recorded baton laps keep a returning runner from becoming a candidate', async (t) => {
  // A baton lap 0.1 s ago (restored), and the runner who brought it is read now.
  const lapRows = [{ teamId: 'T', closedAt: new Date(Date.now() - 100), source: 'baton', status: 'counted', participantId: 'p1' }]
  const { detector, db } = await makeRace(t, { lapRows })
  detector.processEvent(read('E1', -3500))
  await wait(CLOSE + CANDIDATE_CHECK + 60)
  assert.equal(candidates(db).length, 0)
  assert.equal(teamState(detector).laps, 1)
})

test('a teammate who walks up mid-lap, waits longer than the window, and leaves with the baton is no candidate', async (t) => {
  // min lap 1 s. Lap 1: p1 brings the baton, p2 takes it.
  const { detector, db } = await makeRace(t, { cfg: config({ minFinishSeconds: 1 }) })
  await hold(detector, ['E1', 'E2', 'B1'], 300)
  await wait(1000)                                      // p1 off the line, p2 on the course
  await hold(detector, ['E1'], 1200)                    // p1 walks up (min lap + δ) and waits
  await hold(detector, ['E1', 'E2', 'B1'], 300)         // p2 brings the baton, p1 takes it
  await hold(detector, ['E2'], 300)                     // p1 gone with the baton, p2 stays a moment
  await wait(CLOSE + CANDIDATE_CHECK + 100)
  // Lap 1 closed tied (both at the line, the gun no condition); p2 left with the baton, so it is p1's.
  assert.deepEqual(counted(db).map(l => [l.participantId, l.source]), [['p1', 'baton'], ['p2', 'baton']])
  assert.equal(candidates(db).length, 0)
})

test('a meeting at the line is decided only once the missed-lap window has passed', async (t) => {
  const { detector, db } = await makeRace(t)
  await hold(detector, ['E1', 'E2'], 300, { rssi: -5000 })
  assert.equal(candidates(db).length, 0, 'a baton may still come: undecided')
  await wait(CANDIDATE_CHECK + 100)
  assert.equal(candidates(db).length, 1)
  assert.equal(teamState(detector).laps, 0)
})

test('a waiter who arrived just before the baton and its runner leaves the lap without a runner', async (t) => {
  const { detector, db } = await makeRace(t)
  await hold(detector, ['E2'], 300)                     // p2 walks up 0.3 s before (window 0.6 s)
  await hold(detector, ['E2', 'E1', 'B1'], 300)         // p1 arrives with the baton
  await wait(CLOSE + CANDIDATE_CHECK + 100)
  assert.equal(counted(db).length, 1)
  assert.equal(counted(db)[0].participantId, null, 'two arrivals: the operator picks the runner')
  assert.equal(candidates(db).length, 0)
})

test('two teammates standing at the line raise one candidate, not one per window', async (t) => {
  const { detector, db } = await makeRace(t)
  await hold(detector, ['E1', 'E2'], 3000, { rssi: -5000 })
  await wait(CANDIDATE_CHECK + 100)
  assert.equal(candidates(db).length, 1)
})

test('a lone runner in from the course, or two members loitering off the line, raise no candidate', async (t) => {
  const { detector, db } = await makeRace(t)
  await hold(detector, ['E1'], 300, { rssi: -3500 })
  await wait(ARRIVAL + 100)
  await hold(detector, ['E1', 'E2'], 300, { rssi: -6800 })  // both strong, neither right under the antenna
  await wait(CANDIDATE_CHECK + 100)
  assert.equal(candidates(db).length, 0)
})

test('stopping the race decides a meeting in progress: no baton → one candidate', async (t) => {
  const { detector, db } = await makeRace(t)
  detector.processEvent(read('E1', -3500))
  detector.processEvent(read('E2', -3500))
  await wait(5)
  await detector.stopRace('rr1')
  assert.equal(candidates(db).length, 1)
  await wait(CANDIDATE_CHECK + 60)
  assert.equal(candidates(db).length, 1, 'decided once')
})

test('stopping the race decides a meeting in progress: a baton lap inside the window → no candidate', async (t) => {
  const { detector, db } = await makeRace(t)
  detector.processEvent(read('E1', -3600))
  detector.processEvent(read('B1', -3500))
  await wait(CLOSE)                                // the baton lap has closed
  assert.equal(counted(db).length, 1)
  await detector.stopRace('rr1')
  await wait(CANDIDATE_CHECK + 60)
  assert.equal(candidates(db).length, 0)
})

test('attribution counts from the baton\'s first read: a runner heard just after it is credited, however late the peak', async (t) => {
  // Gone window 0.6 s, well above the 200 ms read dedup, so the pass stays open while the baton is
  // heard even when a slow runner stretches the gaps (0.3 s failed under load on 2026-12-09); the
  // pass cap goes to 2 s so the late peak stays inside it.
  const { detector, db } = await makeRace(t, { cfg: config({ goneWindowSeconds: 0.6 }), windows: { batonPassMaxMs: 2000 } })
  await hold(detector, ['E2'], 1500)                    // p2 waits at the line
  detector.processEvent(read('B1', -7700))              // the baton's first, far read
  await wait(100)
  detector.processEvent(read('E1', -7000))              // p1, who carries it, heard 0.1 s later
  await hold(detector, ['B1', 'E1', 'E2'], 600, { rssi: -6500 })
  detector.processEvent(read('B1', -4000))              // the peak, 0.7 s after the first read (past the window)
  await wait(300 + CANDIDATE_CHECK)
  assert.deepEqual(counted(db).map(l => [l.participantId, l.peakRssiCdbm]), [['p1', -4000]])
  assert.equal(candidates(db).length, 0)
})

test('a baton heard once waits for the attribution window: a runner heard after it is still credited', async (t) => {
  const { detector, db } = await makeRace(t)
  detector.processEvent(read('B1', -5000))
  await wait(150)                                       // past the 40 ms gone window, well inside the 450 ms attribution window after the first read
  detector.processEvent(read('E1', -5000))
  await wait(CLOSE)
  assert.deepEqual(counted(db).map(l => l.participantId), ['p1'])
})

test('a baton heard at the gun makes no lap, even with no min lap', async (t) => {
  const { detector, db } = await makeRace(t, { cfg: config({ minFinishSeconds: 0 }), gunAgoMs: 0 })
  await hold(detector, ['B1'], 300)                     // at the start line; arrival silence 0.5 s
  await wait(CLOSE)
  assert.equal(counted(db).length, 0)
  await wait(ARRIVAL)
  detector.processEvent(read('B1'))                     // back from the course
  await wait(CLOSE)
  assert.equal(counted(db).length, 1)
})

test('a lap the operator added keeps the runner who brought it from becoming a candidate', async (t) => {
  // The baton was not read; the operator added the lap by hand („+ Okrążenie”) 0.1 s ago.
  const lapRows = []
  const { detector, db } = await makeRace(t, { lapRows })
  lapRows.push({ teamId: 'T', closedAt: new Date(Date.now() - 100), source: 'manual', status: 'counted', participantId: 'p1' })
  await detector.reloadTeamLaps('rr1')
  detector.processEvent(read('E1', -3500))
  await wait(CANDIDATE_CHECK + 100)
  assert.equal(candidates(db).length, 0)
  assert.equal(teamState(detector).laps, 1)
})

test('a baton dropped by the antenna after its carrier left: one counted lap, no candidate', async (t) => {
  // Gone window 0.3 s (above the 200 ms read dedup). p1 brings the baton, drops it by the antenna
  // and leaves after 0.15 s; the baton is read until the 1 s cap. p1's burst is decided 0.7 s after
  // its last read, while the baton pass is still open.
  const { detector, db } = await makeRace(t, { cfg: config({ goneWindowSeconds: 0.3 }) })
  await hold(detector, ['E1', 'B1'], 150)
  await hold(detector, ['B1'], 1200)
  await wait(CLOSE + CANDIDATE_CHECK)
  assert.deepEqual(rows(db).map(l => [l.status, l.participantId]), [['counted', 'p1']])
})

test('a carrier who steps out and is heard again before the pass closes is still credited', async (t) => {
  // p1 arrives with the baton, is unheard for 0.45 s (a new burst: over the 0.4 s burst gap, under
  // the 0.5 s arrival silence, so not from the course) and is heard again while the baton is still read.
  const { detector, db } = await makeRace(t, { cfg: config({ goneWindowSeconds: 0.3 }) })
  detector.processEvent(read('E1', -5000))
  detector.processEvent(read('B1', -5000))
  await hold(detector, ['B1'], 400)
  await wait(50)
  detector.processEvent(read('E1', -6000))
  const r = detector.activeRaces.get('rr1').freeRelay.bursts.get('p1')
  assert.equal(r.fromCourse, false, 'the setup: p1\'s latest burst is not from the course')
  await hold(detector, ['B1'], 300)
  await wait(CLOSE)
  assert.deepEqual(counted(db).map(l => l.participantId), ['p1'])
})

test('the pass cap: a baton read longer than the cap is timed at its strongest read within the cap, and makes one lap', async (t) => {
  const { detector, db } = await makeRace(t, { cfg: config({ goneWindowSeconds: 0.3 }) })
  await hold(detector, ['B1'], 300, { rssi: -6000 })
  const inCap = read('B1', -4500)
  detector.processEvent(inCap)
  await hold(detector, ['B1'], 900, { rssi: -6000 })     // past the 1 s cap
  detector.processEvent(read('B1', -3000))              // stronger, but after the cap
  await hold(detector, ['B1'], 600, { rssi: -6000 })     // still lying there
  await wait(CLOSE)
  assert.deepEqual(counted(db).map(l => [l.peakRssiCdbm, l.closedAt.getTime()]), [[-4500, new Date(inCap.receivedAt).getTime()]])
})

// Relay in any order: one runner may run several laps in a row. Since #553 a lap goes first to
// the member who left with the baton, and the runner who just brought it is left out of that
// unless they left alone; these check that a runner who keeps the baton is still credited.
test('one runner runs three laps in a row while a teammate waits at the line: all three are theirs', async (t) => {
  const { detector, db } = await makeRace(t, { cfg: config({ minFinishSeconds: 1 }), gunAgoMs: 0 })
  await hold(detector, ['E2', 'E1', 'B1'], 300)            // the gun: p1 leaves with the baton, p2 stays
  for (let lap = 0; lap < 3; lap++) {
    await hold(detector, ['E2'], 1500)                      // p1 on the course
    await hold(detector, ['E2', 'E1', 'B1'], 300)           // p1 runs through with the baton
  }
  await hold(detector, ['E2'], 1500)
  await wait(CLOSE + CANDIDATE_CHECK + 100)
  assert.deepEqual(counted(db).map(l => l.participantId), ['p1', 'p1', 'p1'])
  assert.equal(candidates(db).length, 0)
})

test('one runner runs two laps in a row, then hands the baton over', async (t) => {
  const { detector, db } = await makeRace(t, { cfg: config({ minFinishSeconds: 1 }), gunAgoMs: 0 })
  await hold(detector, ['E2', 'E1', 'B1'], 300)
  await hold(detector, ['E2'], 1500)
  await hold(detector, ['E2', 'E1', 'B1'], 300)            // lap 1: p1 runs on
  await hold(detector, ['E2'], 1500)
  await hold(detector, ['E2', 'E1', 'B1'], 300)            // lap 2: p1 hands over to p2
  await hold(detector, ['E1'], 1500)                        // p2 on the course, p1 at the line
  await hold(detector, ['E1', 'E2', 'B1'], 300)            // lap 3
  await hold(detector, ['E1'], 1500)
  await wait(CLOSE + CANDIDATE_CHECK + 100)
  assert.deepEqual(counted(db).map(l => l.participantId), ['p1', 'p1', 'p2'])
  assert.equal(candidates(db).length, 0)
})

test('one runner runs three laps in a row with nobody else at the line: all three are theirs', async (t) => {
  const { detector, db } = await makeRace(t, { cfg: config({ minFinishSeconds: 1 }), gunAgoMs: 0 })
  await hold(detector, ['E1', 'B1'], 300)
  for (let lap = 0; lap < 3; lap++) {
    await wait(1500)
    await hold(detector, ['E1', 'B1'], 300)
  }
  await wait(1500 + CLOSE + CANDIDATE_CHECK + 100)
  assert.deepEqual(counted(db).map(l => l.participantId), ['p1', 'p1', 'p1'])
  assert.equal(candidates(db).length, 0)
})

// 2026-12-06: the strong-read rule (lapRunner). A member strongly heard during the lap is never
// its runner; a tied lap gets its runner once the next handover shows who left with the baton.
const TEAM3 = [...TEAM, { id: 'p3', rfidEpc: 'E3', teamId: 'T' }]

test('a member standing at the gate all race (the speaker) is never credited with a teammate\'s lap', async (t) => {
  const { detector, db } = await makeRace(t, { cfg: config({ minFinishSeconds: 1 }), gunAgoMs: 0, participants: TEAM3 })
  await hold(detector, ['E3', 'E1', 'B1'], 300)            // the gun: p1 leaves with the baton; p3 stands there
  await hold(detector, ['E3'], 1500)
  await hold(detector, ['E3', 'E1', 'E2', 'B1'], 300)      // p1 brings it, p2 takes it
  await hold(detector, ['E3'], 1500)
  await hold(detector, ['E3', 'E2', 'B1'], 300)            // p2 brings it back
  await hold(detector, ['E3'], 300)
  await wait(CLOSE + 100)
  assert.deepEqual(counted(db).map(l => l.participantId), ['p1', 'p2'])
})

test('a lap that closed tied gets its runner when the next handover shows who left with the baton', async (t) => {
  // Gone window 0.6 s (0.3 s raced the reads under load), departure window 0.25 s (4 s on the host).
  const { detector, db, broadcast } = await makeRace(t, { cfg: config({ minFinishSeconds: 1, goneWindowSeconds: 0.6 }), windows: { departureWindowMs: 250 } })
  await hold(detector, ['E1', 'E2', 'B1'], 300)            // p1 (from the course) and p2 (just walked up)
  await hold(detector, ['E2', 'B1'], 700)                  // p1 steps away; p2 leaves with the baton
  // The lap closes with no runner and is corrected once the baton has left the antenna's range.
  // Only the outcome is awaited: on a slow runner the gaps between these reads pass the gone window
  // and the correction lands inside hold(), so a fixed-time look at the tied state raced it (CI,
  // 2026-12-09). The corrected broadcast is what shows the lap was tied before.
  assert.ok(await until(() => counted(db)[0]?.participantId === 'p1'), 'the tie was settled')
  assert.deepEqual(counted(db).map(l => l.participantId), ['p1'])
  const fix = broadcast.sent.filter(s => s.event === 'team:lap' && s.payload.corrected)
  assert.deepEqual(fix.map(s => [s.payload.id, s.payload.participantId]), [[counted(db)[0].id, 'p1']])
})

test('a tied lap whose INSERT commits after the next handover still gets its runner', async (t) => {
  // The pooled driver can run the tie fix's UPDATE before the lap's own INSERT commits; the fix
  // must wait for it, or it matches no row while the log and the broadcast say it was corrected.
  const { detector, db, broadcast } = await makeRace(t, {
    cfg: config({ minFinishSeconds: 1, goneWindowSeconds: 0.6 }), windows: { departureWindowMs: 250 }, lapInsertDelayMs: 1500,
  })
  // Sample throughout: a correction is never broadcast while the lap's row is still missing.
  let claimedEarly = false
  const watch = setInterval(() => {
    if (counted(db).length === 0 && broadcast.sent.some(s => s.payload.corrected)) claimedEarly = true
  }, 10)
  t.after(() => clearInterval(watch))
  await hold(detector, ['E1', 'E2', 'B1'], 300)
  await hold(detector, ['E2', 'B1'], 700)
  assert.ok(await until(() => counted(db)[0]?.participantId === 'p1' &&
    broadcast.sent.some(s => s.event === 'team:lap' && s.payload.corrected)), 'the fix landed after the INSERT')
  clearInterval(watch)
  assert.equal(claimedEarly, false, 'nothing claimed before the INSERT landed')
  assert.deepEqual(counted(db).map(l => l.participantId), ['p1'])
  const fix = broadcast.sent.filter(s => s.event === 'team:lap' && s.payload.corrected)
  assert.deepEqual(fix.map(s => [s.payload.id, s.payload.participantId]), [[counted(db)[0].id, 'p1']])
})

test('a tied lap the operator has already assigned is left alone', async (t) => {
  const { detector, db, broadcast } = await makeRace(t, { cfg: config({ minFinishSeconds: 1 }) })
  await hold(detector, ['E1', 'E2', 'B1'], 300)
  assert.ok(await until(() => counted(db).length === 1), 'the lap closed')
  counted(db)[0].participantId = 'p2'                      // the operator picked p2 meanwhile
  await wait(500)
  assert.deepEqual(counted(db).map(l => l.participantId), ['p2'])
  assert.equal(broadcast.sent.filter(s => s.payload.corrected).length, 0, 'no row changed: no correction broadcast')
})

test('after Stop the race\'s reads are still written to gate_events for the audit window, and count nowhere', async (t) => {
  const db = createFakeDb()
  const detector = new CrossingDetector({ db, broadcast: createFakeBroadcast(), lapArrivalSilenceMs: ARRIVAL, batonWindows: WINDOWS, postStopAuditMs: 300 })
  await detector.startRace({ id: 'rr1', startedAt: new Date(Date.now() - 60_000) }, config(), TEAM)
  await detector.stopRace('rr1')
  const events = () => (db._inserts().gate_events ?? []).map(g => g.epc)
  detector.processEvent(read('B1'))                        // the baton a moment after Stop
  detector.processEvent(read('E1'))
  detector.processEvent(read('X9'))                        // not this race's tag
  detector.processEvent(read('B1', -9500))                 // below the event's floor
  await wait(CLOSE)
  assert.deepEqual(events(), ['B1', 'E1'])
  assert.equal(rows(db).length, 0, 'no lap')
  await wait(300)
  detector.processEvent(read('E2'))
  assert.deepEqual(events(), ['B1', 'E1'], 'past the window: not written')
})
