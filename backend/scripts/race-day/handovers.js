#!/usr/bin/env node
// One team, lap by lap: who was credited, and who was strongly at the line at that handover.
// Use it before claiming anything about a team's laps. Read-only.
import { parseArgs, uuid, num, connection, loadRace, readsByEpc, who, table, die } from './lib/host.js'
import { clock } from './lib/relay.js'

const usage = `Usage: node handovers.js --race-run <id> --team <baton number> [--ssh <host>] [--strong -7000]
                           [--before 10] [--after 12]

For every lap of the team (counted, candidate, removed): time, state, credited runner, and every
member read at or above --strong between --before s before and --after s after the lap, with
their strongest read.`

const args = parseArgs(process.argv.slice(2), { usage })
const conn = connection(args)
const rr = uuid(args['race-run'], 'race-run')
const number = num(args.team, 'team')
const strong = num(args.strong, 'strong', -7000)
const before = num(args.before, 'before', 10) * 1000
const after = num(args.after, 'after', 12) * 1000

const race = await loadRace(conn, rr, { reads: 'strong', strong })
const team = race.teams.find(t => t.number === number)
if (!team) die(`no team with baton number ${number} in this race run`)
const byEpc = readsByEpc(race.reads)
console.log(`== ${team.label}: ${team.members.map(m => `#${m.bib_number} ${m.last_name}`).join(', ')}`)
let prev = race.run.gun
table(team.laps.map(l => {
  const near = team.members.map(m => {
    const rs = (byEpc.get(m.rfid_epc) || []).filter(r => r.rssi >= strong && r.at >= l.at - before && r.at <= l.at + after)
    return rs.length ? `#${m.bib_number}(${Math.max(...rs.map(r => r.rssi))})` : null
  }).filter(Boolean)
  const counted = !l.deleted_at && l.status === 'counted'
  const row = {
    at: clock(l.at), lap_s: counted ? Math.round((l.at - prev) / 1000) : '', state: l.deleted_at ? 'removed' : l.status,
    source: l.source, peak: l.peak_rssi_cdbm ?? '', credited: who(race, l.participant_id), at_line: near.join(' '),
  }
  if (counted) prev = l.at
  return row
}))
