import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadFixture, replayBatonRelay } from './helpers/batonReplay.js'

// Replay of the relay test on checkpoint1, 2026-12-04 (two teams of four, a loop of about 1:44,
// the event's Szubin settings). Every runner ran one lap: Turbo Renifery 1-2-3-4, Szalone
// Bałwanki 5-6-7-8. Each next runner walked up to the gate for the first time in the race a few
// seconds before the baton came in, so their first burst looked like one from the course too. On
// Bałwanki's lap 1, #6 (waiting) came 0.83 s closer to the baton's first read than #5 (bringing
// it), and the host left the lap without a runner.
const fixture = loadFixture('relay-baton-2026-12-04.json')

test('replay 2026-12-04: every lap goes to the runner who left with the baton and brought it back', async (t) => {
  const { table } = await replayBatonRelay(t, fixture)
  assert.deepEqual(table('renifery').map(l => l.bib), fixture.carriers.renifery)
  assert.deepEqual(table('balwanki').map(l => l.bib), fixture.carriers.balwanki)
})

test('replay 2026-12-04: the laps are timed as on the host', async (t) => {
  const { table } = await replayBatonRelay(t, fixture)
  assert.deepEqual(table('renifery').map(l => [l.atMs, l.peak]), [[98968, -5750], [204307, -5300], [300513, -4150], [404166, -5650]])
  assert.deepEqual(table('balwanki').map(l => [l.atMs, l.peak]), [[99243, -5600], [202918, -5750], [300493, -4700], [404118, -6200]])
})

// The host raised one candidate: #1, heard weakly mid-lap near the gate, came "from the course".
// A candidate now needs two members meeting at the line with no baton near, and there was none.
test('replay 2026-12-04: no candidate (no lap came in without the baton)', async (t) => {
  const { laps } = await replayBatonRelay(t, fixture)
  assert.equal(laps.filter(l => l.status === 'candidate').length, 0)
})
