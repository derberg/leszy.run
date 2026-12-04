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

// Who the detector credits, lap by lap (null: left to the operator). Against the operator's record
// that is 35 right, 1 left to the operator and 1 wrong. Each lap goes first to the member who left
// with the baton (departingCarrier), so Renifery lap 17 is #6's, though #8, who ran only lap 3 and
// then walked about the gate, came back closer to the baton's first read. Mikołaje lap 9 is the
// one wrong: when the baton left after lap 8, #1, #2 and #3 were all heard within 3 s of its last
// read, and #3's last read came closest to it, not #1's.
const MIKOLAJE = [1, 2, 3, 4, 1, 2, 3, 4, 3, 2, 3, 4, 1, 2, 3, 4, 1, 2]
const RENIFERY = [6, 7, 8, 5, 6, 7, 5, 6, 7, 5, 6, 7, 5, null, 7, 5, 6, 7, 5]

test('replay 2026-11-27: a lap goes to the member who left with the baton', async (t) => {
  const { table } = await replayBatonRelay(t, fixture, { lapRssiCdbm: -7200 })
  assert.deepEqual(table('mikolaje').map(l => l.bib), MIKOLAJE)
  assert.deepEqual(table('renifery').map(l => l.bib), RENIFERY)
  const wrong = (got, truth) => got.filter((bib, i) => bib !== null && bib !== truth[i]).length
  assert.equal(wrong(MIKOLAJE, fixture.carriers.mikolaje) + wrong(RENIFERY, fixture.carriers.renifery), 1)
})
