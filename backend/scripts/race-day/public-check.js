#!/usr/bin/env node
// Does the public results page show what the host holds? Compares the host's counted laps (and
// who ran each) with the /api/results snapshot. Read-only. The snapshot is cached up to 60 s
// after the race and the host pushes every 3 s, so run it again a minute after a correction.
import { parseArgs, uuid, connection, loadRace, who, table } from './lib/host.js'
import { clock } from './lib/relay.js'

const usage = `Usage: node public-check.js --race-run <id> [--ssh <host>] [--site https://www.leszy.run]

Prints every lap that differs (missing on either side, or another runner) and per-team lap
counts that differ. "0 differences" is the answer you want before results go out.`

const args = parseArgs(process.argv.slice(2), { usage })
const conn = connection(args)
const rr = uuid(args['race-run'], 'race-run')
const site = (args.site || 'https://www.leszy.run').replace(/\/$/, '')

const race = await loadRace(conn, rr)
const res = await fetch(`${site}/api/results?event=${race.run.event_id}`)
if (!res.ok) throw new Error(`${site}/api/results: ${res.status}`)
const snap = await res.json()
const pub = new Map((snap.teams?.laps || []).filter(l => l.raceRunId === rr).map(l => [l.id, l]))

const diffs = [], counts = []
for (const t of race.teams) {
  const host = t.counted
  const pubLaps = [...pub.values()].filter(l => l.teamId === t.id)
  if (host.length !== pubLaps.length) counts.push({ team: t.label, host: host.length, public: pubLaps.length })
  for (const l of host) {
    const p = pub.get(l.id)
    if (!p) diffs.push({ team: t.label, at: clock(l.at), host: who(race, l.participant_id), public: 'missing' })
    else if ((p.participantId || null) !== (l.participant_id || null)) diffs.push({ team: t.label, at: clock(l.at), host: who(race, l.participant_id), public: who(race, p.participantId) })
  }
  const hostIds = new Set(host.map(l => l.id))
  for (const p of pubLaps) if (!hostIds.has(p.id)) diffs.push({ team: t.label, at: clock(Date.parse(p.closedAt)), host: 'not counted', public: who(race, p.participantId) })
}
console.log(`Snapshot generated ${snap.generatedAt}, live=${snap.live}. Host: ${race.teams.reduce((n, t) => n + t.counted.length, 0)} counted laps; public: ${pub.size}.`)
console.log('\n== Lap counts that differ'); table(counts)
console.log(`\n== Laps that differ (${diffs.length})`); table(diffs)
