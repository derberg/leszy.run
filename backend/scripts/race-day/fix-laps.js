#!/usr/bin/env node
// Lap corrections through the backend API (the same calls as the admin panel's lap panel), never
// SQL: the API checks the team and category, writes one row and reloads the detector, and the
// change syncs like any panel edit. Dry run by default; --apply writes.
//
// Every change needs the operator's yes first, EXCEPT adding a missed lap during the race when the
// missed-lap rule holds (see .claude/skills/race-day-relay/SKILL.md): then add it and report it.
import { readFileSync } from 'node:fs'
import { parseArgs, uuid, num, connection, loadRace, api, who, table, die } from './lib/host.js'
import { clock, warsawTime } from './lib/relay.js'

const usage = `Usage: node fix-laps.js --race-run <id> [--ssh <host> | --api <url>] [--apply] <one action>

Actions:
  --plan plan.json                         reassign the laps listed by audit-attribution.js --plan
  --lap <lap id> --runner-bib <n>          credit one lap to a member of the same team
  --lap <lap id> --no-runner               the lap keeps its team and has no runner
  --add --team <baton number> --at <HH:MM:SS[.mmm] Warsaw | ISO> --runner-bib <n>
                                           add a missed lap (POST /races/:id/team-laps)
  --remove <lap id>                        remove a lap (kept with deleted_at; --restore undoes)
  --restore <lap id>
  --approve <lap id>                       count a candidate („Zalicz”)

Without --apply it prints what it would send and sends nothing.`

const args = parseArgs(process.argv.slice(2), { usage, flags: ['apply', 'add', 'no-runner'] })
const conn = connection(args)
const rr = uuid(args['race-run'], 'race-run')
const race = await loadRace(conn, rr)

const byBib = (n, teamId) => {
  const p = [...race.people.values()].find(x => x.bib_number === num(n, 'runner-bib') && !x.removed_at)
  if (!p) die(`no participant with bib ${n}`)
  if (teamId && p.team_id !== teamId) die(`#${n} is not in that team`)
  return p
}
const lapById = (id) => {
  for (const t of race.teams) { const l = t.laps.find(x => x.id === id); if (l) return { t, l } }
  die(`lap ${id} not in race run ${rr}`)
}

const calls = []   // { method, path, body, team, at, change }
if (args.plan) {
  const plan = JSON.parse(readFileSync(args.plan, 'utf8'))
  if (plan.raceRunId !== rr) die(`plan is for race run ${plan.raceRunId}, not ${rr}`)
  for (const c of plan.changes) {
    const { t, l } = lapById(c.lapId)
    calls.push({ method: 'PATCH', path: `/team-laps/${l.id}`, body: { participantId: c.participantId }, team: t.label, at: clock(l.at), change: `${who(race, l.participant_id)} → ${who(race, c.participantId)}` })
  }
} else if (args.lap) {
  const { t, l } = lapById(uuid(args.lap, 'lap'))
  if (args['no-runner']) calls.push({ method: 'PATCH', path: `/team-laps/${l.id}`, body: { participantId: null }, team: t.label, at: clock(l.at), change: `${who(race, l.participant_id)} → no runner` })
  else {
    const p = byBib(args['runner-bib'], t.id)
    calls.push({ method: 'PATCH', path: `/team-laps/${l.id}`, body: { participantId: p.id }, team: t.label, at: clock(l.at), change: `${who(race, l.participant_id)} → ${who(race, p.id)}` })
  }
} else if (args.add) {
  const team = race.teams.find(t => t.number === num(args.team, 'team'))
  if (!team) die(`no team with baton number ${args.team}`)
  const at = warsawTime(args.at, race.run.gun)
  if (at == null) die('--at must be HH:MM:SS[.mmm] (Warsaw) or an ISO time with a zone')
  const p = byBib(args['runner-bib'], team.id)
  calls.push({ method: 'POST', path: `/races/${rr}/team-laps`, body: { participantId: p.id, closedAt: new Date(at).toISOString() }, team: team.label, at: clock(at), change: `add lap by ${who(race, p.id)}` })
} else if (args.remove || args.restore) {
  const { t, l } = lapById(uuid(args.remove || args.restore, args.remove ? 'remove' : 'restore'))
  calls.push({ method: 'PATCH', path: `/team-laps/${l.id}`, body: { deleted: !!args.remove }, team: t.label, at: clock(l.at), change: args.remove ? 'remove' : 'restore' })
} else if (args.approve) {
  const { t, l } = lapById(uuid(args.approve, 'approve'))
  calls.push({ method: 'PATCH', path: `/team-laps/${l.id}`, body: { status: 'counted' }, team: t.label, at: clock(l.at), change: `count candidate of ${who(race, l.participant_id)}` })
} else die(usage)

table(calls.map(c => ({ team: c.team, time: c.at, change: c.change, request: `${c.method} /api${c.path}` })))
if (!args.apply) { console.log('\nDry run: nothing sent. Add --apply after the operator said yes.'); process.exit(0) }

let failed = 0
for (const c of calls) {
  const r = await api(conn, c.method, c.path, c.body)
  const ok = r.status >= 200 && r.status < 300
  if (!ok) failed++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${r.status} ${c.team} ${c.at} ${c.change}${ok ? '' : ` — ${r.body?.error ?? JSON.stringify(r.body)}`}`)
}
process.exit(failed ? 1 : 0)
