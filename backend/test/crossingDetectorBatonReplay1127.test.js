import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadFixture, replayBatonRelay } from './helpers/batonReplay.js'

// Replay of the relay test on checkpoint1, 2026-11-27 (two teams of four, a short loop, about
// 18 s a lap). The next runner was called to the gate a few seconds after the baton left and
// waited there for it. A runner leaving with the baton was still read for a few metres, at -75 to
// -81 dBm, and those reads broke the baton's 6 s arrival silence: the host counted 15 and 14
// laps of the 18 and 19 run. The operator's corrected laps are the ground truth (`carriers`).
const fixture = loadFixture('relay-baton-2026-11-27.json')

test('replay 2026-11-27: without a lap threshold the weak reads lose laps, as on the host', async (t) => {
  const { table } = await replayBatonRelay(t, fixture)
  assert.equal(table('mikolaje').length, 15)
  assert.equal(table('renifery').length, 14)
})

test('replay 2026-11-27: with a lap threshold of -7200 every lap counts', async (t) => {
  const { table } = await replayBatonRelay(t, fixture, { lapRssiCdbm: -7200 })
  assert.equal(table('mikolaje').length, fixture.carriers.mikolaje.length)
  assert.equal(table('renifery').length, fixture.carriers.renifery.length)
})

test('replay 2026-11-27: the lap threshold keeps every read in gate_events', async (t) => {
  const { gateEvents } = await replayBatonRelay(t, fixture, { lapRssiCdbm: -7200 })
  assert.equal(gateEvents.length, fixture.reads.length)
})

// Who the detector credits: every one of the 37 laps to the operator's runner (until 2026-12-06,
// 36 and one left to the operator). A lap of this loop is too short for a quiet stretch between
// two handovers, so the strong-read rule cannot tell the runner from a teammate waiting at the
// line; the member who left with the baton (departingCarrier) and the burst closest to the
// baton's first read decide (attributeLap).
test('replay 2026-11-27: every lap goes to the member who ran it', async (t) => {
  const { table } = await replayBatonRelay(t, fixture, { lapRssiCdbm: -7200 })
  assert.deepEqual(table('mikolaje').map(l => l.bib), fixture.carriers.mikolaje)
  assert.deepEqual(table('renifery').map(l => l.bib), fixture.carriers.renifery)
})
