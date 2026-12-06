#!/usr/bin/env node
// Before the gun: is the event on this host set up for a relay with batons? Read-only.
import { parseArgs, uuid, connection, query, api, table, die } from './lib/host.js'
import { teamNumbers } from './lib/relay.js'

const usage = `Usage: node preflight.js --event <event id> [--ssh <host>] [--db <url>] [--api <url>]

Prints the event's timing settings, then every relay team with its number (the Zespoły tab's,
the number on its baton), baton tag, members, check-ins and tags, and ends with PROBLEMS:
a team without a baton, a baton tag that is also a runner's tag or another team's, a member
with no tag or no check-in, settings left at a default that does not suit a relay.`

const args = parseArgs(process.argv.slice(2), { usage })
const conn = connection(args)
const ev = uuid(args.event, 'event')

const [e] = query(conn, `SELECT id, name, date, rssi_threshold, confirm_rssi_cdbm, gone_window_seconds,
  min_finish_seconds, lap_arrival_silence_seconds, lap_rssi_cdbm, gun_backfill_enabled FROM events WHERE id = '${ev}'`)
if (!e) die(`event ${ev} not found on this host`)
const cats = query(conn, `SELECT id, name, team_mode, team_lap_meters, team_lap_count, team_time_limit_seconds
  FROM categories WHERE event_id = '${ev}' ORDER BY name`)
const relay = cats.filter(c => c.team_mode === 'relay_free')
const people = query(conn, `SELECT p.id, p.bib_number, p.first_name, p.last_name, p.rfid_epc, p.team_id, p.category_id,
  p.created_at, p.withdrawn_at, c.checked_in_at
  FROM participants p LEFT JOIN checkins c ON c.participant_id = p.id
  WHERE p.event_id = '${ev}' AND p.removed_at IS NULL`)
const batons = query(conn, `SELECT team_id, epc FROM team_batons WHERE event_id = '${ev}' AND epc IS NOT NULL`)
const runs = query(conn, `SELECT rr.id, c.name AS category, rr.status, rr.started_at FROM race_runs rr
  JOIN categories c ON c.id = rr.category_id WHERE c.event_id = '${ev}' ORDER BY rr.created_at`)
const cps = query(conn, `SELECT name, record_every_pass, is_finish FROM checkpoints WHERE event_id = '${ev}' ORDER BY name`)

console.log(`== ${e.name} (${e.date})`)
table([e].map(x => ({
  rssi_threshold: x.rssi_threshold, confirm_rssi: x.confirm_rssi_cdbm ?? 'off', gone_s: x.gone_window_seconds,
  min_finish_s: x.min_finish_seconds, arrival_silence_s: x.lap_arrival_silence_seconds,
  lap_rssi: x.lap_rssi_cdbm ?? 'off', gun_backfill: x.gun_backfill_enabled,
})))
console.log('\n== Relay categories')
table(relay.map(c => ({ category: c.name, lap_m: c.team_lap_meters ?? '?', lap_count: c.team_lap_count ?? 'open', time_limit_s: c.team_time_limit_seconds ?? 'none' })))
console.log('\n== Race runs on this host')
table(runs.map(r => ({ id: r.id, category: r.category, status: r.status, started: r.started_at ?? '' })))
console.log('\n== Checkpoints')
table(cps.map(c => ({ name: c.name, every_pass: c.record_every_pass, manual_finish: c.is_finish })))

const numbers = teamNumbers(relay, people.map(p => ({ teamId: p.team_id, categoryId: p.category_id, createdAt: Date.parse(p.created_at) })))
const relayIds = new Set(relay.map(c => c.id))
const teams = new Map()
for (const p of people) {
  if (!p.team_id || !relayIds.has(p.category_id)) continue
  if (!teams.has(p.team_id)) teams.set(p.team_id, [])
  teams.get(p.team_id).push(p)
}
let names = {}
try { const r = await api(conn, 'GET', `/events/${ev}/team-names`); if (r.status === 200) names = r.body?.data || {} } catch { /* offline */ }

const problems = []
const runnerTags = new Map(people.filter(p => p.rfid_epc).map(p => [p.rfid_epc, p]))
const batonCount = new Map()
for (const b of batons) batonCount.set(b.epc, (batonCount.get(b.epc) || 0) + 1)
const tagCount = new Map()
for (const p of people) if (p.rfid_epc) tagCount.set(p.rfid_epc, (tagCount.get(p.rfid_epc) || 0) + 1)

const rows = []
for (const [tid, members] of [...teams].sort((a, b) => numbers.get(a[0]) - numbers.get(b[0]))) {
  const n = numbers.get(tid)
  const label = `${names[tid] || members.map(m => m.last_name).join('/')} (baton ${n})`
  const baton = batons.find(b => b.team_id === tid)?.epc
  if (!baton) problems.push(`${label}: no baton`)
  else {
    if (runnerTags.has(baton)) problems.push(`${label}: baton tag is also the tag of #${runnerTags.get(baton).bib_number}`)
    if (batonCount.get(baton) > 1) problems.push(`${label}: baton tag shared with another team`)
  }
  for (const m of members) {
    const who = `${label} #${m.bib_number ?? '?'} ${m.last_name}`
    if (m.withdrawn_at) continue
    if (!m.rfid_epc) problems.push(`${who}: no tag (their laps come out without a runner)`)
    else if (tagCount.get(m.rfid_epc) > 1) problems.push(`${who}: tag shared with another participant`)
    if (!m.checked_in_at) problems.push(`${who}: not checked in`)
  }
  rows.push({
    no: n, team: names[tid] || '(no name)', baton: baton ? baton.slice(-6) : 'NONE',
    members: members.map(m => `#${m.bib_number ?? '?'}${m.withdrawn_at ? '(NS)' : ''}${m.checked_in_at ? '' : '(not in)'}${m.rfid_epc ? '' : '(no tag)'}`).join(' '),
  })
}
console.log('\n== Teams (number = Zespoły tab = baton number)')
table(rows)

if (!relay.length) problems.push('no relay_free category in this event')
if (e.min_finish_seconds >= 120) problems.push(`min_finish_seconds is ${e.min_finish_seconds}: no lap shorter than that counts (set it below the fastest possible lap)`)
if (e.lap_rssi_cdbm == null) problems.push('lap_rssi_cdbm (Próg okrążenia) is off: choose it from the warm-up (lap-threshold.js)')
if (e.rssi_threshold > -9000) problems.push(`rssi_threshold is ${e.rssi_threshold}: reads below it are not even stored; -9000 is the default`)
for (const c of relay) if (!c.team_lap_meters) problems.push(`${c.name}: team_lap_meters not set (results e-mail and public distance need it)`)
if (!cps.some(c => c.record_every_pass)) problems.push('no checkpoint with record_every_pass: no volunteer pass log to cross-check laps (optional)')

console.log(`\n== PROBLEMS (${problems.length})`)
for (const p of problems) console.log(`- ${p}`)
console.log('\nNot checked here (Supabase only): consents awaiting acceptance (B3 Zgłoszenia), the checkpoint PIN (admin Punkty kontrolne).')
