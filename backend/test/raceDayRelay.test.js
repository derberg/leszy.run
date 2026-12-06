import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clock, lapTime, pace, km, lapsWord, clusters, teamNumbers, handovers, auditTeam, missedLapSuspects, widestGap, warsawTime,
} from '../scripts/race-day/lib/relay.js'
import { relayStandings, renderResultsMail, maskEmail } from '../scripts/race-day/lib/resultsMail.js'

const T0 = Date.parse('2026-12-06T09:00:00Z')   // 10:00:00 in Warsaw
const s = (sec) => T0 + sec * 1000

test('times and formats', () => {
  assert.equal(clock(T0), '10:00:00')
  assert.equal(lapTime(71_290), '1:11.2')    // tenths truncated, as the results page
  assert.equal(lapTime(59_999), '0:59.9')
  assert.equal(pace(98_000, 400), '4:05 min/km')
  assert.equal(km(12_400), '12,4 km')
  assert.deepEqual([1, 2, 5, 12, 22, 25].map(lapsWord), ['okrążenie', 'okrążenia', 'okrążeń', 'okrążeń', 'okrążenia', 'okrążeń'])
})

test('warsawTime reads a Warsaw wall time on the race day, winter and summer', () => {
  assert.equal(warsawTime('10:07:42', T0), Date.parse('2026-12-06T09:07:42Z'))
  assert.equal(warsawTime('10:07:42.250', T0), Date.parse('2026-12-06T09:07:42.250Z'))
  assert.equal(warsawTime('10:00:00', Date.parse('2026-07-01T08:00:00Z')), Date.parse('2026-07-01T08:00:00Z'))
  assert.equal(warsawTime('2026-12-06T09:00:00Z', 0), T0)
  assert.equal(warsawTime('ten', T0), null)
})

test('clusters split on a gap and keep the peak', () => {
  const c = clusters([{ at: s(0), rssi: -70 }, { at: s(2), rssi: -50 }, { at: s(20), rssi: -60 }])
  assert.equal(c.length, 2)
  assert.deepEqual([c[0].peak, c[0].peakAt, c[0].n], [-50, s(2), 2])
})

test('team numbers follow the Zespoły tab: category name, then earliest member', () => {
  const cats = [{ id: 'b', name: 'Sztafeta B' }, { id: 'a', name: 'Sztafeta A' }]
  const n = teamNumbers(cats, [
    { teamId: 't3', categoryId: 'b', createdAt: 1 },
    { teamId: 't2', categoryId: 'a', createdAt: 5 },
    { teamId: 't1', categoryId: 'a', createdAt: 9 },
    { teamId: 't1', categoryId: 'a', createdAt: 2 },
  ])
  assert.deepEqual([n.get('t1'), n.get('t2'), n.get('t3')], [1, 2, 3])
})

test('audit: the runner is who was at both handovers and away in between', () => {
  // gun at 0; laps close at 100 s and 200 s; A ran lap 1, B ran lap 2; C (the speaker) is always at the line.
  const laps = [{ id: 'l1', at: s(100), runner: 'C' }, { id: 'l2', at: s(200), runner: 'B' }]
  const strong = new Map([
    ['A', [s(0), s(1), s(99), s(101)]],
    ['B', [s(95), s(101), s(199)]],
    ['C', [s(0), s(50), s(100), s(150), s(200)]],
  ])
  const hand = handovers([s(100), s(200)], [{ start: s(97), end: s(104) }, { start: s(197), end: s(203) }])
  const res = auditTeam({ gun: T0, laps, hand, strong })
  assert.deepEqual(res.map(r => [r.verdict, r.rule]), [['differs', ['A']], ['agree', ['B']]])
})

test('missed lap: two members at the line, baton weak, a lap twice the median', () => {
  const lapTimes = [s(100), s(200), s(300), s(500), s(600)]   // 300→500 holds a missed lap at ~400
  const strong = new Map([['A', [s(398), s(399)]], ['B', [s(401)]], ['C', [s(300)]]])
  const batonClusters = [{ start: s(399), end: s(402), peak: -7400 }]
  const out = missedLapSuspects({ lapTimes, strong, batonClusters, lapThreshold: -7200, gun: T0 })
  assert.equal(out.length, 1)
  assert.equal(out[0].at, s(398))
  assert.deepEqual(out[0].members.sort(), ['A', 'B'])
  // A strong baton there means the lap was counted elsewhere or is a different story: no suspect.
  assert.equal(missedLapSuspects({ lapTimes, strong, batonClusters: [{ start: s(399), end: s(402), peak: -5000 }], lapThreshold: -7200, gun: T0 }).length, 0)
  // One member alone is not a handover.
  assert.equal(missedLapSuspects({ lapTimes, strong: new Map([['A', [s(398)]]]), batonClusters, lapThreshold: -7200, gun: T0 }).length, 0)
})

test('missed lap, live race: the waiting changeover after the last lap is not a suspect', () => {
  // Laps every 100 s, the last at 500 s; two members at the line at 565/567 s, baton out on course.
  const lapTimes = [s(100), s(200), s(300), s(400), s(500)]
  const strong = new Map([['A', [s(565)]], ['B', [s(567)]]])
  const live = { lapTimes, strong, batonClusters: [], lapThreshold: -7200, gun: T0 }
  assert.equal(missedLapSuspects({ ...live, now: s(570) }).length, 0)
  // The same moment once the current lap is overdue (now − previous lap > 1.6 × median): a suspect.
  const overdue = missedLapSuspects({ ...live, strong: new Map([['A', [s(600)]], ['B', [s(602)]]]), now: s(680) })
  assert.equal(overdue.length, 1)
  assert.equal(overdue[0].at, s(600))
  assert.equal(overdue[0].untilNext, null)
  // Not yet overdue at 650 s (150 s since the previous lap, 1.6 × 100 = 160 s).
  assert.equal(missedLapSuspects({ ...live, strong: new Map([['A', [s(600)]], ['B', [s(602)]]]), now: s(650) }).length, 0)
})

test('missed lap, post-race (no now): a handover after the last counted lap is still flagged', () => {
  const lapTimes = [s(100), s(200), s(300), s(400), s(500)]
  const strong = new Map([['A', [s(565)]], ['B', [s(567)]]])
  assert.equal(missedLapSuspects({ lapTimes, strong, batonClusters: [], lapThreshold: -7200, gun: T0 }).length, 1)
})

test('widest gap between peaks', () => {
  assert.deepEqual(widestGap([-5000, -5500, -7900, -6000]), { gap: 1900, below: -7900, above: -6000, mid: -6950 })
})

test('standings and the results e-mail', () => {
  const laps = [
    { team_id: 'x', participant_id: 'p1', closed_at: new Date(s(80)).toISOString() },
    { team_id: 'x', participant_id: 'p2', closed_at: new Date(s(150)).toISOString() },
    { team_id: 'y', participant_id: 'p3', closed_at: new Date(s(90)).toISOString() },
    { team_id: 'y', participant_id: null, closed_at: new Date(s(140)).toISOString() },
  ]
  const st = relayStandings(laps, T0)
  assert.deepEqual([st.place.get('y'), st.place.get('x')], [1, 2])   // same laps, y closed its last lap first
  assert.deepEqual(st.runner.get('p2'), { laps: 1, bestMs: 70_000 })

  const cfg = { subject: 'Wyniki', eventName: 'Sztafeta', where: 'w Szubinie', organizer: { name: 'Klub', url: 'https://example.org' }, replyTo: 'x@example.org' }
  const ctx = { lapMeters: 400, resultsUrl: 'https://www.leszy.run/events/s/results' }
  const her = renderResultsMail({ firstName: 'Ala', gender: 'K', emoji: '🦊', bib: 7, team: 'Elfy <3', place: 1, teams: 2, teamLaps: 2, laps: 1, bestMs: 70_000 }, cfg, ctx)
  assert.match(her.html, /Byłaś z nami w Szubinie i pobiegłaś/)
  assert.match(her.html, /Elfy &lt;3/)
  assert.match(her.html, /na 2 drużyny</)
  assert.match(her.html, /1:10\.0/)
  assert.match(her.html, /results\?nr=7/)
  assert.match(her.html, /0,8 km/)
  assert.match(her.text, /Zobacz swój wynik i udostępnij: https:\/\/www\.leszy\.run\/events\/s\/results\?nr=7/)
  const him = renderResultsMail({ firstName: 'Jan', gender: 'M', bib: 8, team: 'Elfy', place: 1, teams: 2, teamLaps: 2, laps: 0, bestMs: null }, cfg, ctx)
  assert.match(him.html, /Byłeś z nami/)
  assert.match(him.html, /Jeśli biegłeś/)
  for (const [teams, word] of [[1, 'drużynę'], [5, 'drużyn'], [12, 'drużyn'], [22, 'drużyny'], [25, 'drużyn']]) {
    assert.match(renderResultsMail({ firstName: 'Jan', gender: 'M', bib: 8, team: 'Elfy', place: 1, teams, teamLaps: 2, laps: 0, bestMs: null }, cfg, ctx).html, new RegExp(`na ${teams} ${word}<`))
  }
  assert.equal(maskEmail('jan@example.org'), 'j***@example.org')
})
