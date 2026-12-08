import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  STRONG_READ_CDBM, MISSED_LAP_WINDOW_MS, MISSED_LAP_FRACTION, MEETING_WINDOW_MS, MEETING_CLOSE_CDBM, FRESH_WITHIN_MS,
  noteStrongRead, heardStrongly, lastStrongMs, arrivedFresh, lapRunner, narrowTie, isMissedLap, medianLapMs,
} from '../src/mqtt/batonRelay.js'

// Strong reads (at or above STRONG_READ_CDBM) drive attribution and missed-lap candidates since
// the 2026-12-06 race (test/crossingDetectorBatonReplay1206.test.js).

const strongOf = (spec) => {
  const strong = new Map()
  for (const [id, times] of Object.entries(spec)) for (const t of times) noteStrongRead(strong, id, t)
  return strong
}

test('the strong-read values are the ones measured on 2026-12-06', () => {
  assert.equal(STRONG_READ_CDBM, -7000)
  assert.equal(MISSED_LAP_WINDOW_MS, 30_000)
  assert.equal(MISSED_LAP_FRACTION, 0.6)
  assert.equal(MEETING_WINDOW_MS, 3000)
  assert.equal(MEETING_CLOSE_CDBM, -6500)
  assert.equal(FRESH_WITHIN_MS, 10_000)
})

test('noteStrongRead/heardStrongly: reads within 2 s join a segment; a query hits any overlap', () => {
  const strong = strongOf({ p1: [1000, 2000, 3500, 10_000] })
  assert.deepEqual(strong.get('p1'), [[1000, 3500], [10_000, 10_000]])
  assert.equal(heardStrongly(strong, 'p1', 4000, 9000), false)
  assert.equal(heardStrongly(strong, 'p1', 3500, 3600), true, 'edges inclusive')
  assert.equal(heardStrongly(strong, 'p1', 9000, 20_000), true)
  assert.equal(heardStrongly(strong, 'p2', 0, 1e9), false)
  assert.equal(heardStrongly(strong, 'p1', 5000, 4000), false, 'an empty window holds nothing')
  assert.equal(lastStrongMs(strong, 'p1'), 10_000)
  assert.equal(lastStrongMs(strong, 'p2'), null)
})

test('arrivedFresh: back at the line within 10 s after the arrival silence without a strong read', () => {
  const strong = strongOf({ runner: [0, 1000, 50_000, 51_000] })
  assert.equal(arrivedFresh(strong, 'runner', 51_000, 30_000), true, 'in from the course at 50 s')
  assert.equal(arrivedFresh(strong, 'runner', 1000, 30_000), true, 'the first strong read')
  assert.equal(arrivedFresh(strong, 'runner', 61_000, 30_000), false, 'at the line for 11 s')
  // A teammate loitering a few metres off: strong now and then, never 30 s apart.
  const loiter = []; for (let t = 0; t < 100_000; t += 5000) loiter.push(t)
  assert.equal(arrivedFresh(strongOf({ l: loiter }), 'l', 95_000, 30_000), false)
  assert.equal(arrivedFresh(strong, 'nobody', 1000, 30_000), false)
})

test('noteStrongRead: segments unheard for longer than the history are dropped', () => {
  const strong = new Map()
  noteStrongRead(strong, 'p1', 0, { keepMs: 1000 })
  noteStrongRead(strong, 'p1', 5000, { keepMs: 1000 })
  assert.deepEqual(strong.get('p1'), [[5000, 5000]])
})

// A lap from departure D = 100 s to arrival A = 200 s.
const W = { departure: { fromMs: 90_000, toMs: 104_000 }, arrival: { fromMs: 193_000, toMs: 205_000 }, quiet: { fromMs: 112_000, toMs: 191_000 } }

test('lapRunner: heard at the departure and at the arrival, not during the lap', () => {
  const strong = strongOf({ p1: [101_000, 199_000], p2: [95_000, 150_000, 199_000], p3: [199_000] })
  assert.deepEqual(lapRunner(strong, ['p1', 'p2', 'p3'], W), { runner: 'p1', tied: ['p1'] })
})

test('lapRunner 2026-12-06, team 16: the speaker standing at the gate all race is never the runner', () => {
  const at = []; for (let t = 80_000; t <= 210_000; t += 1000) at.push(t)
  const strong = strongOf({ s16: at, r18: [100_000, 201_000] })
  assert.equal(lapRunner(strong, ['s16', 'r18'], W).runner, 'r18')
})

test('lapRunner: the previous runner is left out when somebody else qualifies, kept when alone', () => {
  const strong = strongOf({ p1: [101_000, 199_000], p2: [101_000, 199_000] })
  assert.equal(lapRunner(strong, ['p1', 'p2'], { ...W, previous: 'p2' }).runner, 'p1')
  const alone = strongOf({ p2: [101_000, 199_000] })
  assert.equal(lapRunner(alone, ['p1', 'p2'], { ...W, previous: 'p2' }).runner, 'p2')
})

test('lapRunner: the departing carrier wins a tie; without one a tie has no runner', () => {
  const strong = strongOf({ p1: [101_000, 199_000], p3: [101_000, 199_000] })
  assert.deepEqual(lapRunner(strong, ['p1', 'p3'], W), { runner: null, tied: ['p1', 'p3'] })
  assert.equal(lapRunner(strong, ['p1', 'p3'], { ...W, expected: 'p3' }).runner, 'p3')
})

test('lapRunner: an unknown departure is no condition', () => {
  const strong = strongOf({ p1: [199_000] })
  assert.equal(lapRunner(strong, ['p1'], { ...W, departure: null }).runner, 'p1')
  assert.equal(lapRunner(strong, ['p1'], W).runner, null)
})

test('narrowTie: the one tied member left once somebody else is known to have run the next lap', () => {
  assert.equal(narrowTie(['p1', 'p2'], 'p2'), 'p1')
  assert.equal(narrowTie(['p1', 'p2', 'p3'], 'p2'), null)
  assert.equal(narrowTie(['p1', 'p2'], null), null)
  assert.equal(narrowTie(['p1', 'p2'], 'p4'), null)
})

test('medianLapMs: of the counted laps, the gun counting as the first boundary', () => {
  assert.equal(medianLapMs(0, []), null)
  assert.equal(medianLapMs(0, [100]), 100)
  assert.equal(medianLapMs(0, [100, 250, 300]), 100)
  assert.equal(medianLapMs(0, [120, 220, 330, 430]), 105)
})

test('isMissedLap: two members met at the line, no counted lap within 30 s, past 0.6 of the median lap', () => {
  const base = { gunMs: 0, lapTimesMs: [100_000, 200_000, 300_000], minLapMs: 35_000 }
  assert.equal(isMissedLap({ ...base, atMs: 400_000 }), true)
  assert.equal(isMissedLap({ ...base, atMs: 330_000 }), false, 'a counted lap within 30 s: a handover')
  assert.equal(isMissedLap({ ...base, atMs: 359_000 }), false, 'under 0.6 of the median after the last lap')
  assert.equal(isMissedLap({ ...base, atMs: 360_000 }), true)
  assert.equal(isMissedLap({ ...base, atMs: 400_000, lapTimesMs: [100_000, 200_000, 300_000, 410_000] }), false, 'the baton came 10 s later')
  assert.equal(isMissedLap({ ...base, atMs: 400_000, lastCandidateMs: 380_000 }), false, 'a candidate 20 s before')
})

test('isMissedLap: before the first counted lap, min lap stands in for the median', () => {
  assert.equal(isMissedLap({ gunMs: 0, lapTimesMs: [], minLapMs: 35_000, atMs: 30_000 }), false)
  assert.equal(isMissedLap({ gunMs: 0, lapTimesMs: [], minLapMs: 35_000, atMs: 40_000 }), true)
})
