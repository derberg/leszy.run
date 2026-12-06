#!/usr/bin/env node
// Choose „Próg okrążenia” (events.lap_rssi_cdbm) from the batons' own reads at this gate.
// A handover pass must stay above it; a baton heard away from the line (a runner leaving, a
// baton lying a few metres off) should fall below it. Read-only: it prints a suggestion, the
// operator sets the value in the event settings BEFORE the gun.
import { readFileSync } from 'node:fs'
import { parseArgs, uuid, num, connection, query, loadRace, readsByEpc, table, die } from './lib/host.js'
import { clock, clusters, widestGap, teamNumbers } from './lib/relay.js'

const usage = `Usage:
  node lap-threshold.js --reads warmup.jsonl --event <event id> [--ssh <host>]
      Warm-up: reads saved by near-antenna.js --save. Lists every baton pass (reads 5 s apart
      at most) with its peak, and the widest gap between peaks. Watch the warm-up and note which
      passes were real handovers: the threshold goes between the weakest handover and the
      strongest read away from the line.
  node lap-threshold.js --race-run <id> [--ssh <host>] [--skip-seconds 40]
      After a race or test run: baton passes at a counted lap vs. baton reads nowhere near one.`

const args = parseArgs(process.argv.slice(2), { usage })
const conn = connection(args)

if (args.reads) {
  const ev = uuid(args.event, 'event')
  const people = query(conn, `SELECT team_id, category_id, created_at FROM participants WHERE event_id = '${ev}' AND removed_at IS NULL`)
  const cats = query(conn, `SELECT id, name FROM categories WHERE event_id = '${ev}' AND team_mode = 'relay_free'`)
  const numbers = teamNumbers(cats, people.map(p => ({ teamId: p.team_id, categoryId: p.category_id, createdAt: Date.parse(p.created_at) })))
  const baton = new Map(query(conn, `SELECT team_id, epc FROM team_batons WHERE event_id = '${ev}' AND epc IS NOT NULL`).map(b => [b.epc, numbers.get(b.team_id)]))
  const reads = readFileSync(args.reads, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => baton.has(r.epc))
  const rows = []
  for (const [epc, rs] of readsByEpc(reads)) {
    for (const c of clusters(rs.sort((a, b) => a.at - b.at))) rows.push({ baton: baton.get(epc), from: clock(c.start), to: clock(c.end), reads: c.n, peak: c.peak })
  }
  rows.sort((a, b) => a.from.localeCompare(b.from))
  table(rows)
  const g = widestGap(rows.map(r => r.peak))
  if (g) console.log(`\nWidest gap between pass peaks: ${g.below} … ${g.above} (midpoint ${g.mid}). Use it only if every pass above it was a handover and every one below was not.`)
  process.exit(0)
}

const rr = uuid(args['race-run'], 'race-run')
const skip = num(args['skip-seconds'], 'skip-seconds', 40) * 1000
const race = await loadRace(conn, rr, { reads: 'all' })
if (!race.run.gun) die('race run has not started')
const byEpc = readsByEpc(race.reads)
const near = [], away = []
for (const t of race.teams) {
  if (!t.baton) continue
  const lapTimes = t.counted.map(l => l.at)
  for (const c of clusters((byEpc.get(t.baton) || []).filter(r => r.at > race.run.gun + skip))) {
    const row = { team: t.label, at: clock(c.start), peak: c.peak, reads: c.n }
    ;(lapTimes.some(l => Math.abs(l - c.start) < 25000) ? near : away).push(row)
  }
}
near.sort((a, b) => a.peak - b.peak); away.sort((a, b) => b.peak - a.peak)
console.log(`Current lap_rssi_cdbm: ${race.run.lap_rssi_cdbm ?? 'off'}`)
console.log(`\n== Weakest baton passes AT a counted lap (${near.length} passes)`)
table(near.slice(0, 10))
console.log(`\n== Strongest baton reads NOT at a counted lap (${away.length} clusters)`)
table(away.slice(0, 15))
if (near.length) {
  const weakest = near[0].peak, strongestAway = away[0]?.peak
  if (strongestAway == null) console.log(`\nNo baton read away from the line: any threshold below ${weakest} keeps every pass.`)
  else if (strongestAway < weakest) console.log(`\nSeparation: away ≤ ${strongestAway}, passes ≥ ${weakest}. A threshold between them (e.g. ${Math.round((weakest + strongestAway) / 2)}) loses no pass.`)
  else console.log(`\nNo clean separation: some away reads (${strongestAway}) are stronger than the weakest pass (${weakest}). Check the "away" rows: a missed lap shows up there.`)
}
