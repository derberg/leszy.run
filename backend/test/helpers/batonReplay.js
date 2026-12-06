import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { CrossingDetector } from '../../src/mqtt/crossingDetector.js'
import { createFakeDb, createFakeBroadcast } from './fakeDb.js'

// Replays a recorded baton relay through the detector with the production windows. The clock is
// node:test's mock timers (setTimeout and Date), so the detector runs unchanged: each read is
// delivered at its own time, and every timer due before it fires first, as it did on the host.
// A fixture holds the gun time, the stop time, the event's settings, the tags (alias -> team and
// bib, bib null for a baton) and every read as [ms after the gun, alias, rssi, antenna port].
// replayBatonRelay also returns `score(truth)` for a fixture whose ground truth is per team
// [[ms after the gun, bib, source], ...] (the operator's corrected laps).

export function loadFixture(name) {
  const raw = readFileSync(new URL(`../fixtures/${name}`, import.meta.url))
  // A whole race is gzipped (relay-baton-2026-12-06.json.gz: 136,000 reads, 3.4 MB as JSON).
  return JSON.parse((name.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'))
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
  const bibOf2 = id => bibOf.get(id) ?? null
  return { laps, table, gunMs, bibOf: bibOf2, gateEvents: db._inserts().gate_events ?? [], score: truth => score(laps, truth, gunMs, bibOf2) }
}

// Counted laps against the operator's laps (matched within 8 s): right runner, no runner, wrong
// runner, and counted laps the operator does not have. Candidates against the laps the operator
// added by hand (source other than 'baton', within 30 s).
function score(laps, truth, gunMs, bibOf) {
  const out = { counted: 0, right: 0, noRunner: 0, wrong: [], extra: [], candidates: [], candidatesOnMissed: 0 }
  const at = l => l.closedAt.getTime() - gunMs
  for (const [team, rows] of Object.entries(truth)) {
    for (const l of laps.filter(l => l.teamId === team && l.status === 'counted')) {
      out.counted++
      const match = rows.find(([ms]) => Math.abs(ms - at(l)) < 8000)
      const bib = bibOf(l.participantId)
      if (!match) out.extra.push([team, at(l)])
      else if (bib === null) out.noRunner++
      else if (bib === match[1]) out.right++
      else out.wrong.push([team, at(l), bib, match[1]])
    }
    for (const l of laps.filter(l => l.teamId === team && l.status === 'candidate')) {
      const missed = rows.find(([ms, , source]) => source !== 'baton' && Math.abs(ms - at(l)) < 30_000)
      if (missed) out.candidatesOnMissed++
      out.candidates.push([team, at(l), bibOf(l.participantId), missed ? missed[1] : undefined])
    }
  }
  return out
}
