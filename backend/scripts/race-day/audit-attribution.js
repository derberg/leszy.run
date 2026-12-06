#!/usr/bin/env node
// After the race: check every counted lap's runner against the strict attribution rule and show
// each affected team's running order before and after. Read-only; --plan writes a JSON file of
// proposed changes that fix-laps.js applies after the operator says yes.
import { writeFileSync } from 'node:fs'
import { parseArgs, uuid, num, connection, loadRace, readsByEpc, strongTimes, who, table } from './lib/host.js'
import { clock, clusters, handovers, auditTeam } from './lib/relay.js'

const usage = `Usage: node audit-attribution.js --race-run <id> [--ssh <host>] [--strong -7000] [--team <n>]
                                   [--plan plan.json] [--details]

Rule: lap k was run by the member strongly heard (>= --strong) at the handover that started it,
NOT strongly heard during the lap, and strongly heard at the handover that ended it.

Verdicts: agree (rule = credited), differs (rule names exactly one other member),
ambiguous (several qualify, none is the credited one), none (nobody qualifies: leave it).
Only "differs" goes into --plan. A team with a fixed running order must also read sensibly in
the "after" order; check it before proposing.`

const args = parseArgs(process.argv.slice(2), { usage, flags: ['details'] })
const conn = connection(args)
const rr = uuid(args['race-run'], 'race-run')
const strong = num(args.strong, 'strong', -7000)
const only = args.team ? num(args.team, 'team') : null

const race = await loadRace(conn, rr, { reads: 'strong', strong })
const byEpc = readsByEpc(race.reads)
const stats = {}
const changes = []
for (const t of race.teams) {
  if (only != null && t.number !== only) continue
  const lapTimes = t.counted.map(l => l.at)
  const bc = t.baton ? clusters(byEpc.get(t.baton) || []) : []
  const strongMap = strongTimes(t, byEpc, strong)
  const res = auditTeam({ gun: race.run.gun, laps: t.counted.map(l => ({ id: l.id, at: l.at, runner: l.participant_id })), hand: handovers(lapTimes, bc), strong: strongMap })
  for (const r of res) stats[r.verdict] = (stats[r.verdict] || 0) + 1
  const diff = res.filter(r => r.verdict === 'differs')
  if (!diff.length && !(only != null)) continue
  const fix = new Map(diff.map(r => [r.lapId, r.rule[0]]))
  const bib = (id) => race.people.get(id)?.bib_number ?? '?'
  console.log(`\n== ${t.label}`)
  console.log(`   now:   ${t.counted.map(l => bib(l.participant_id)).join(' ')}`)
  console.log(`   after: ${t.counted.map(l => (fix.has(l.id) ? `[${bib(fix.get(l.id))}]` : bib(l.participant_id))).join(' ')}`)
  table(diff.map(r => ({ at: clock(r.at), now: who(race, r.now), should_be: who(race, r.rule[0]), lap: r.lapId })))
  for (const r of diff) {
    changes.push({ team: t.label, at: clock(r.at), lapId: r.lapId, participantId: r.rule[0], from: who(race, r.now), to: who(race, r.rule[0]),
      why: 'strongly at the line at both handovers of the lap and not heard during it' })
    if (args.details) {
      const k = t.counted.findIndex(l => l.id === r.lapId)
      const c0 = k ? t.counted[k - 1].at : race.run.gun, c1 = r.at
      for (const id of new Set([r.now, ...r.rule].filter(Boolean))) {
        const ts = strongMap.get(id) || []
        const span = (a, b) => { const s = ts.filter(x => x >= a && x <= b); return s.length ? `${clock(s[0])}-${clock(s[s.length - 1])} (${s.length})` : '-' }
        console.log(`     ${who(race, id)}: at start ${span(c0 - 10000, c0 + 10000)} | during ${span(c0 + 12000, c1 - 10000)} | at return ${span(c1 - 10000, c1 + 10000)}`)
      }
    }
  }
}
console.log('\nVerdicts:', JSON.stringify(stats))

// No-show candidates: members credited with no lap. "strong reads" 0 means the reader never heard
// them at the line during the race (did not come, or a dead chip: ask the operator which).
const noLap = []
for (const t of race.teams) {
  if (only != null && t.number !== only) continue
  const ran = new Set(t.counted.map(l => l.participant_id))
  for (const m of t.members) if (!ran.has(m.id)) noLap.push({ team: t.label, runner: who(race, m.id), withdrawn: m.withdrawn_at ? 'yes' : '', strong_reads: (byEpc.get(m.rfid_epc) || []).filter(r => r.rssi >= strong).length })
}
console.log('\n== Members with no lap (no-show or dead chip: ask the operator)')
table(noLap)
if (args.plan) {
  writeFileSync(args.plan, JSON.stringify({ raceRunId: rr, kind: 'reattribute', changes }, null, 2))
  console.log(`Plan with ${changes.length} change(s) written to ${args.plan}. Show it as a table and wait for a yes before fix-laps.js --apply.`)
}
