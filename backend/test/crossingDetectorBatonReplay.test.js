import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadFixture, replayBatonRelay } from './helpers/batonReplay.js'

// Replay of a real desk test of the baton relay (checkpoint1, 2026-11-22): every read of the two
// baton teams' tags, in the order the reader sent them, through the detector with the production
// windows (helpers/batonReplay.js).
//
// The operator's record of who carried each team's baton, in order, is the ground truth.
const fixture = loadFixture('relay-baton-2026-11-22.json')

const RENIFERY = [15, 17, 8, 20, 17, 15]
const ELFY = [12, 13, 14, 19, 19, 12, 12]
// The strongest read of each baton pass (ms after the gun, rssi), read off the fixture by hand:
// the reads of one baton with no gap over 5 s between them are one pass. Elfy lap 1 is the
// -4700 read at 16:43:38.119 Warsaw, 10 s after the baton was first heard at -7700.
const RENIFERY_PEAKS = [[46815, -3500], [95194, -5000], [135230, -4950], [184614, -4750], [217276, -4450], [242190, -4450]]
const ELFY_PEAKS = [[47098, -4700], [95890, -5100], [136479, -4250], [186053, -5400], [217525, -5150], [243459, -4800], [268735, -4350]]

const replay = t => replayBatonRelay(t, fixture)

test('replay 2026-11-22: every baton lap is credited to the runner who carried the baton', async (t) => {
  const { laps, table } = await replay(t)
  assert.deepEqual(table('renifery').map(l => l.bib), RENIFERY)
  assert.deepEqual(table('elfy').map(l => l.bib), ELFY)
  assert.deepEqual(laps.filter(l => l.status === 'candidate'), [], 'no candidates')
  assert.ok(laps.every(l => l.closedAt.getTime() - new Date(fixture.gunAt).getTime() >= fixture.event.minFinishSeconds * 1000),
    'the batons at the start line made no lap')
})

test('replay 2026-11-22: every baton lap is timed at the baton pass\'s strongest read', async (t) => {
  const { table } = await replay(t)
  assert.deepEqual(table('renifery').map(l => [l.atMs, l.peak]), RENIFERY_PEAKS)
  assert.deepEqual(table('elfy').map(l => [l.atMs, l.peak]), ELFY_PEAKS)
})

test('replay 2026-11-22: a lap threshold of -7200 changes no lap and no runner', async (t) => {
  const { table, laps } = await replayBatonRelay(t, fixture, { lapRssiCdbm: -7200 })
  assert.deepEqual(table('renifery').map(l => l.bib), RENIFERY)
  assert.deepEqual(table('elfy').map(l => l.bib), ELFY)
  assert.deepEqual(laps.filter(l => l.status === 'candidate'), [], 'no candidates')
})
