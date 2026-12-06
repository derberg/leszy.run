#!/usr/bin/env node
// Live race watcher. Polls the timing host and EXITS when something needs attention, so an agent
// running it in the background is woken exactly then: a new lap issue, a possible missed lap, the
// race no longer active, no reads, a sync backlog, the host unreachable, or every --periodic
// minutes with a status line. Read-only. Run it again after handling the wake-up.
import { existsSync, readFileSync, appendFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { parseArgs, uuid, num, connection, query, loadRace, readsByEpc, strongTimes, who, SSH_OPTS } from './lib/host.js'
import { clock, clusters, median, missedLapSuspects } from './lib/relay.js'

const usage = `Usage: node watch.js --race-run <id> --seen <file> [--ssh <host>] [--interval 45] [--periodic 10]
                        [--fast 55] [--slow-factor 1.7] [--strong -7000] [--window 10] [--once]

--seen     file remembering issues already reported (one per line); use one per race, e.g.
           <scratchpad>/race-day/<race>/seen.txt
--fast     a counted lap shorter than this many seconds is reported
--slow-factor  a lap longer than this × the team's median (3+ laps) is reported
--strong   cdBm a member's read must reach to count as "at the line" for the missed-lap check
--window   minutes of reads the missed-lap check looks at
--once     print the current issues and status and exit

Exit output starts with one of: NEW ISSUES, MISSED LAP?, RACE STATUS, NO READS, SYNC BACKLOG,
UNREACHABLE, PERIODIC.`

const args = parseArgs(process.argv.slice(2), { usage, flags: ['once'] })
const conn = connection(args)
const rr = uuid(args['race-run'], 'race-run')
const seenFile = args.seen || (args.once ? null : (console.error('--seen <file> is required'), process.exit(2)))
const interval = num(args.interval, 'interval', 45) * 1000
const periodic = num(args.periodic, 'periodic', 10) * 60000
const fast = num(args.fast, 'fast', 55) * 1000
const slowFactor = num(args['slow-factor'], 'slow-factor', 1.7)
const strong = num(args.strong, 'strong', -7000)
const windowMs = num(args.window, 'window', 10) * 60000

const seen = new Set(seenFile && existsSync(seenFile) ? readFileSync(seenFile, 'utf8').split('\n').filter(Boolean) : [])
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

async function poll() {
  const now = Date.now()
  const race = await loadRace(conn, rr, { reads: 'strong', strong, from: now - windowMs })
  const issues = []
  for (const t of race.teams) {
    const gaps = t.counted.map((l, i) => ({ l, gap: l.at - (i ? t.counted[i - 1].at : race.run.gun) }))
    const med = median(gaps.map(g => g.gap))
    for (const l of t.laps) {
      if (l.deleted_at || l.reviewed_at) continue
      if (l.status === 'candidate') issues.push({ key: `${l.id}|candidate`, team: t.label, at: l.at, what: `candidate from ${who(race, l.participant_id)}` })
      else if (!l.participant_id) issues.push({ key: `${l.id}|no_runner`, team: t.label, at: l.at, what: 'lap without a runner' })
    }
    for (const { l, gap } of gaps) {
      if (l.reviewed_at) continue
      if (gap < fast) issues.push({ key: `${l.id}|fast`, team: t.label, at: l.at, what: `fast lap ${Math.round(gap / 1000)} s` })
      else if (gaps.length >= 3 && gap > slowFactor * med) issues.push({ key: `${l.id}|slow`, team: t.label, at: l.at, what: `long lap ${Math.round(gap / 1000)} s, median ${Math.round(med / 1000)} s (missed lap folded in?)` })
    }
    const byEpc = readsByEpc(race.reads)
    const susp = missedLapSuspects({
      lapTimes: t.counted.map(l => l.at),
      strong: strongTimes(t, byEpc, strong),
      // The baton lying at the line before the gun and carried off at it is no lap (as missed-laps.js).
      batonClusters: t.baton ? clusters((byEpc.get(t.baton) || []).filter(r => r.at > race.run.gun + 40000)) : [],
      lapThreshold: race.run.lap_rssi_cdbm ?? -9000,
      gun: race.run.gun,
      now,   // live: with no lap after it, a handover is a suspect only once the current lap is overdue
    })
    for (const s of susp) {
      // One key per gap between counted laps, so a suspect whose moment shifts between polls is
      // reported once: the team and the counted lap before it (or the gun).
      const prevAt = s.at - s.sincePrev
      const prevLap = t.counted.find(l => l.at === prevAt)
      issues.push({ key: `${t.id}|missed|${prevLap ? prevLap.id : 'gun'}`, team: t.label, at: s.at, missed: true,
        what: `MISSED LAP? ${s.members.map(id => who(race, id)).join(' + ')} strongly at the line, baton ${s.batonPeak == null ? 'silent' : `${s.batonPeak} at ${clock(s.batonPeakAt)}`}, ${Math.round(s.sincePrev / 1000)} s after the previous lap, median ${Math.round(s.median / 1000)} s` })
    }
  }
  const [stat] = query(conn, `SELECT
      (SELECT count(*) FROM team_laps WHERE race_run_id = '${rr}' AND deleted_at IS NULL AND status = 'counted') AS laps,
      (SELECT extract(epoch FROM now() - max(received_at))::int FROM gate_events WHERE race_run_id = '${rr}') AS silent_s,
      (SELECT count(*) FROM team_laps WHERE synced_at IS NULL) + (SELECT count(*) FROM results WHERE synced_at IS NULL) AS unsynced`)
  return { race, issues, stat }
}

function netFailures() {
  const cmd = `journalctl -u leszyrun-backend --since '-1 min' --no-pager 2>/dev/null | grep -c 'fetch failed'`
  const r = args.ssh
    ? spawnSync('ssh', [...SSH_OPTS, args.ssh, cmd], { encoding: 'utf8', timeout: 30_000 })
    : spawnSync('sh', ['-c', cmd], { encoding: 'utf8' })
  return (r.stdout || '').trim() || '?'
}

const statusLine = (p) => `STAT run=${p.race.run.status} counted_laps=${p.stat.laps} last_read=${p.stat.silent_s ?? '?'}s_ago unsynced=${p.stat.unsynced} net_fail_last_min=${netFailures()} at=${clock(Date.now())}`
const print = (list) => { for (const i of list.sort((a, b) => a.at - b.at)) console.log(`${clock(i.at)}  ${i.team}  ${i.what}`) }

const started = Date.now()
let fails = 0
for (;;) {
  let p
  try { p = await poll(); fails = 0 } catch (err) {
    if (++fails >= 4) { console.log(`UNREACHABLE for ~${Math.round(fails * interval / 60000)} min: ${err.message}`); process.exit(0) }
    await sleep(interval); continue
  }
  if (args.once) { print(p.issues); console.log(statusLine(p)); process.exit(0) }
  const fresh = p.issues.filter(i => !seen.has(i.key))
  if (fresh.length) {
    for (const i of fresh) appendFileSync(seenFile, i.key + '\n')
    console.log(fresh.some(i => i.missed) ? 'MISSED LAP?' : 'NEW ISSUES')
    print(fresh); console.log(statusLine(p)); process.exit(0)
  }
  if (p.race.run.status !== 'active') { console.log(`RACE STATUS ${p.race.run.status}`); console.log(statusLine(p)); process.exit(0) }
  if (p.stat.silent_s != null && p.stat.silent_s > 120) { console.log(`NO READS for ${p.stat.silent_s} s`); console.log(statusLine(p)); process.exit(0) }
  if (p.stat.unsynced > 60) { console.log(`SYNC BACKLOG ${p.stat.unsynced} rows`); console.log(statusLine(p)); process.exit(0) }
  if (Date.now() - started >= periodic) { console.log('PERIODIC'); console.log(statusLine(p)); process.exit(0) }
  await sleep(interval)
}
