import { readFileSync } from 'node:fs'
import { CrossingDetector } from '../../src/mqtt/crossingDetector.js'
import { createFakeDb, createFakeBroadcast } from './fakeDb.js'

// Replays a recorded baton relay through the detector with the production windows. The clock is
// node:test's mock timers (setTimeout and Date), so the detector runs unchanged: each read is
// delivered at its own time, and every timer due before it fires first, as it did on the host.
// A fixture holds the gun time, the stop time, the event's settings, the tags (alias -> team and
// bib, bib null for a baton) and every read as [ms after the gun, alias, rssi, antenna port].

export function loadFixture(name) {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'))
}

const EPC = alias => `EPC-${alias}`

export async function replayBatonRelay(t, fixture, eventOverrides = {}) {
  const gunMs = new Date(fixture.gunAt).getTime()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: gunMs })
  let clock = gunMs
  const advanceTo = async (ms) => {
    if (ms > clock) { t.mock.timers.tick(ms - clock); clock = ms }
    // Let the lap writes the timers started settle before the next read.
    for (let i = 0; i < 5; i++) await Promise.resolve()
  }

  const participants = []
  const bibOf = new Map()
  const batons = []
  for (const [alias, { team, bib }] of Object.entries(fixture.tags)) {
    if (bib === null) { batons.push({ teamId: team, epc: EPC(alias) }); continue }
    const id = `p-${alias}`
    participants.push({ id, rfidEpc: EPC(alias), teamId: team })
    bibOf.set(id, bib)
  }

  const db = createFakeDb()
  const detector = new CrossingDetector({ db, broadcast: createFakeBroadcast() })
  const raceRun = { id: 'rr-replay', startedAt: new Date(gunMs) }
  await detector.startRace(raceRun, {
    id: 'e-replay', rfidMode: 'single', rfidTopicMain: 'leszyrun', rfidTopicFinish: 'leszyrun/finish',
    confirmRssiCdbm: null, gunBackfillEnabled: true, gunBackfillSeconds: 60,
    teamMode: 'relay_free', teamLapCount: null, teamTimeLimitSeconds: null,
    ...fixture.event, ...eventOverrides, batons,
  }, participants)

  for (const [offsetMs, alias, rssiCdbm, antennaPort] of fixture.reads) {
    await advanceTo(gunMs + offsetMs)
    detector.processEvent({
      epc: EPC(alias), rssiCdbm, antennaPort, topic: 'leszyrun',
      receivedAt: new Date(gunMs + offsetMs).toISOString(), raw: {},
    })
  }
  await advanceTo(gunMs + fixture.stoppedAtMs)
  await detector.stopRace(raceRun.id)
  await advanceTo(clock + 60_000)

  const laps = db._inserts().team_laps ?? []
  const table = team => laps
    .filter(l => l.teamId === team && l.status === 'counted')
    .sort((a, b) => a.closedAt - b.closedAt)
    .map(l => ({ bib: bibOf.get(l.participantId) ?? null, atMs: l.closedAt.getTime() - gunMs, peak: l.peakRssiCdbm }))
  return { laps, table, gunMs, gateEvents: db._inserts().gate_events ?? [] }
}
