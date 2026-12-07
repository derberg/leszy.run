#!/usr/bin/env node
// Laps the baton may have missed, over the whole race (or one team). Read-only.
import { parseArgs, uuid, num, connection, loadRace, readsByEpc, strongTimes, who, table } from './lib/host.js'
import { clock, clusters, median, missedLapSuspects } from './lib/relay.js'

const usage = `Usage: node missed-laps.js --race-run <id> [--team <baton number>] [--ssh <host>]
                             [--strong -7000] [--baton-floor -7800] [--long-factor 1.6]

Three lists:
  SUSPECTS    2+ members strongly (>= --strong) at the line together, no counted lap within 25 s,
              baton below the event's lap threshold or silent, and the time fits the team's
              median (>= 0.6 x median after the previous lap and before the next one), and the
              lap that holds it is long: previous to next lap > 1.6 x median; with no next lap
              yet, during the race only once now − previous lap > 1.6 x median (overdue), after
              the race always. This is the rule for adding a lap without asking.
  BATON ONLY  baton passes peaking above --baton-floor with no counted lap within 25 s
              (a pass the lap threshold dropped, or a baton lying near the line).
  LONG LAPS   counted laps longer than --long-factor x the team median.

--baton-only  count only the baton's own laps, as the race had them before any lap was added
              or approved by hand (use it to check the rule against a finished race).`

const args = parseArgs(process.argv.slice(2), { usage, flags: ['baton-only'] })
const conn = connection(args)
const rr = uuid(args['race-run'], 'race-run')
const strong = num(args.strong, 'strong', -7000)
const floor = num(args['baton-floor'], 'baton-floor', -7800)
const longFactor = num(args['long-factor'], 'long-factor', 1.6)
const only = args.team ? num(args.team, 'team') : null

const race = await loadRace(conn, rr, { reads: 'strong', strong })
const byEpc = readsByEpc(race.reads)
const sus = [], batonOnly = [], long = []
for (const t of race.teams) {
  if (only != null && t.number !== only) continue
  const lapTimes = t.counted.filter(l => !args['baton-only'] || l.source === 'baton').map(l => l.at)
  const bc = t.baton ? clusters((byEpc.get(t.baton) || []).filter(r => r.at > race.run.gun + 40000)) : []
  for (const s of missedLapSuspects({ lapTimes, strong: strongTimes(t, byEpc, strong), batonClusters: bc, lapThreshold: race.run.lap_rssi_cdbm ?? -9000, gun: race.run.gun,
    // While the race runs, a handover after the last counted lap counts only once that lap is overdue.
    now: race.run.status === 'active' ? Date.now() : null })) {
    sus.push({ team: t.label, at: clock(s.at), at_line: s.members.map(id => who(race, id)).join(' + '), baton: s.batonPeak == null ? 'silent' : `${s.batonPeak} @ ${clock(s.batonPeakAt)}`,
      after_prev_s: Math.round(s.sincePrev / 1000), before_next_s: s.untilNext == null ? '—' : Math.round(s.untilNext / 1000), median_s: Math.round(s.median / 1000) })
  }
  for (const c of bc) {
    if (c.peak <= floor || lapTimes.some(l => Math.abs(l - c.start) < 25000)) continue
    batonOnly.push({ team: t.label, from: clock(c.start), to: clock(c.end), peak: c.peak, reads: c.n })
  }
  const gaps = lapTimes.map((l, i) => l - (i ? lapTimes[i - 1] : race.run.gun))
  const med = median(gaps)
  gaps.forEach((g, i) => { if (gaps.length >= 3 && g > longFactor * med) long.push({ team: t.label, ending: clock(lapTimes[i]), lap_s: Math.round(g / 1000), median_s: Math.round(med / 1000) }) })
}
console.log(`lap_rssi_cdbm = ${race.run.lap_rssi_cdbm ?? 'off'}, strong = ${strong}`)
console.log('\n== SUSPECTS (possible missed laps)'); table(sus)
console.log('\n== BATON ONLY (baton pass with no counted lap)'); table(batonOnly)
console.log('\n== LONG LAPS'); table(long)
