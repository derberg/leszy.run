// Pure helpers of the race-day scripts (no database, no network), so they are unit tested
// (backend/test/raceDayRelay.test.js). Times are epoch milliseconds throughout.

const WARSAW = 'Europe/Warsaw'

/** Wall-clock time in Warsaw, HH:MM:SS. The Pi runs in UTC, so never rely on the local zone. */
export function clock(ms) {
  if (ms == null || Number.isNaN(ms)) return '—'
  return new Date(ms).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: WARSAW })
}

/** A lap time as the results page shows it: m:ss.t, tenths truncated (never rounded up). */
export function lapTime(ms) {
  const tenths = Math.floor(ms / 100)
  const total = Math.floor(tenths / 10)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}.${tenths % 10}`
}

/** Pace of one lap in min/km, rounded to the second: "4:05 min/km". */
export function pace(ms, meters) {
  const perKm = Math.round(ms / 1000 / (meters / 1000))
  return `${Math.floor(perKm / 60)}:${String(perKm % 60).padStart(2, '0')} min/km`
}

/** Kilometres with a Polish decimal comma, one decimal: "12,4 km". */
export const km = (meters) => `${(meters / 1000).toFixed(1).replace('.', ',')} km`

export function median(values) {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Polish plural of "okrążenie" for n. */
export function lapsWord(n) {
  if (n === 1) return 'okrążenie'
  const d = n % 10, h = n % 100
  return d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? 'okrążenia' : 'okrążeń'
}

/**
 * Group reads of one tag into clusters: a new cluster after more than gapMs without a read.
 * @param {{ at: number, rssi: number }[]} reads sorted by time
 * @returns {{ start: number, end: number, peak: number, peakAt: number, n: number }[]}
 */
export function clusters(reads, gapMs = 5000) {
  const out = []
  for (const r of reads) {
    const c = out[out.length - 1]
    if (c && r.at - c.end <= gapMs) {
      c.end = r.at; c.n++
      if (r.rssi > c.peak) { c.peak = r.rssi; c.peakAt = r.at }
    } else {
      out.push({ start: r.at, end: r.at, peak: r.rssi, peakAt: r.at, n: 1 })
    }
  }
  return out
}

/** True when the sorted list holds a time in [a, b]. */
export function heardIn(sorted, a, b) {
  let lo = 0, hi = sorted.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < a) lo = mid + 1; else hi = mid }
  return lo < sorted.length && sorted[lo] <= b
}

/**
 * Team numbers as the Zespoły tab gives them (frontend/src/lib/teamRoster.js): 1..N across the
 * relay categories in name order, inside a category by the team's earliest member createdAt,
 * then team id. The baton handed to a team carries this number. Never name a team by its
 * lowest bib: "16" was read as baton 16 on 2026-12-06.
 * @param {{ id: string, name: string }[]} categories relay categories
 * @param {{ teamId: string|null, categoryId: string, createdAt: number }[]} participants
 * @returns {Map<string, number>}
 */
export function teamNumbers(categories, participants) {
  const byName = [...categories].sort((a, b) => a.name.localeCompare(b.name, 'pl', { sensitivity: 'base' }))
  const out = new Map()
  let n = 0
  for (const cat of byName) {
    const since = new Map()
    for (const p of participants) {
      if (!p.teamId || p.categoryId !== cat.id) continue
      since.set(p.teamId, Math.min(since.get(p.teamId) ?? Infinity, p.createdAt ?? Infinity))
    }
    const ids = [...since.keys()].sort((a, b) => (since.get(a) - since.get(b)) || a.localeCompare(b))
    for (const id of ids) out.set(id, ++n)
  }
  return out
}

/**
 * When the baton left the line for each lap: the first read of the baton cluster that holds
 * the lap's closing time (a pass starts with its first read), else the lap time itself.
 * @param {number[]} lapTimes counted laps' closed_at, sorted
 * @param {{ start: number, end: number }[]} batonClusters
 */
export function handovers(lapTimes, batonClusters) {
  return lapTimes.map(t => {
    const c = batonClusters.find(c => c.start - 1000 <= t && t <= c.end + 1000)
    return { start: c ? c.start : t, end: t }
  })
}

/**
 * The strict post-race attribution rule (checked against 1017 laps of 2026-12-06): lap k was
 * run by the member who was strongly heard at the handover that started it, was NOT strongly
 * heard while the lap was being run, and was strongly heard at the handover that ended it.
 * "Strongly" means at or above the strong threshold (-7000 cdBm by default), so a teammate a few
 * metres away waiting their turn does not qualify, and the speaker or a runner pacing about the
 * gate is ruled out by the "not during the lap" condition.
 * @param {object} p
 * @param {number} p.gun race start
 * @param {{ id: string, at: number, runner: string|null }[]} p.laps counted laps of one team, sorted
 * @param {{ start: number, end: number }[]} p.hand handovers(lapTimes, batonClusters)
 * @param {Map<string, number[]>} p.strong member id → sorted times of strong reads
 * @param {number} [p.edgeMs] how far around a handover a read still counts as "at it"
 * @param {number} [p.quietAfterMs] the "not heard during the lap" window starts this long after the handover that started it
 * @param {number} [p.quietBeforeMs] and ends this long before the handover that ended it
 * @returns {{ lapId: string, at: number, now: string|null, rule: string[], verdict: 'agree'|'differs'|'ambiguous'|'none' }[]}
 */
export function auditTeam({ gun, laps, hand, strong, edgeMs = 8000, quietAfterMs = 12000, quietBeforeMs = 9000 }) {
  return laps.map((lap, k) => {
    const h0 = k === 0 ? { start: gun, end: gun + 3000 } : hand[k - 1]
    const h1 = hand[k]
    const rule = [...strong.keys()].filter(id => {
      const t = strong.get(id)
      return heardIn(t, h0.start - edgeMs, h0.end + edgeMs)
        && heardIn(t, h1.start - edgeMs, h1.end + edgeMs)
        && !heardIn(t, h0.end + quietAfterMs, h1.start - quietBeforeMs)
    })
    let verdict
    if (rule.length === 0) verdict = 'none'
    else if (rule.length === 1) verdict = rule[0] === lap.runner ? 'agree' : 'differs'
    else verdict = rule.includes(lap.runner) ? 'agree' : 'ambiguous'
    return { lapId: lap.id, at: lap.at, now: lap.runner, rule, verdict }
  })
}

/**
 * Moments that look like a lap the baton missed (the operator rule of 2026-12-06): two or more
 * members strongly at the line within a few seconds of each other (a handover), no counted lap
 * of the team near it, the baton weak or silent there, and the time fits: at least minGapShare
 * of the team's median lap since the previous counted lap and before the next one, and the lap
 * that holds it is long: with a next lap, next − previous > longFactor × median; with no next lap
 * yet (live race, `now` given), only once the current lap is overdue, now − previous > longFactor
 * × median, because two members at the line with the baton out on course is the ordinary waiting
 * changeover. With no next lap and no `now` (after the race) the moment is flagged as before.
 * @param {object} p
 * @param {number[]} p.lapTimes counted laps of the team, sorted
 * @param {Map<string, number[]>} p.strong member id → sorted strong read times
 * @param {{ start: number, end: number, peak: number }[]} p.batonClusters
 * @param {number} p.lapThreshold the event's lap_rssi_cdbm (or a value to judge "weak" by)
 * @param {number} p.gun
 * @param {number} [p.togetherMs] how close two members' reads must be to count as together
 * @param {number} [p.nearLapMs] a counted lap this close means the handover was counted
 * @param {number} [p.minGapShare] share of the team median that must separate it from both laps
 * @param {number} [p.now] live race only: the current time (latest read or wall clock)
 * @param {number} [p.longFactor] how many team medians make the holding lap long (or overdue)
 */
export function missedLapSuspects({ lapTimes, strong, batonClusters, lapThreshold, gun, togetherMs = 6000, nearLapMs = 25000, minGapShare = 0.6, now = null, longFactor = 1.6 }) {
  const gaps = lapTimes.map((t, i) => t - (i ? lapTimes[i - 1] : gun))
  const med = median(gaps)
  if (!med) return []
  const events = []
  for (const [id, times] of strong) for (const at of times) events.push({ id, at })
  events.sort((a, b) => a.at - b.at)
  const out = []
  let i = 0
  while (i < events.length) {
    let j = i
    const who = new Set([events[i].id])
    while (j + 1 < events.length && events[j + 1].at - events[i].at <= togetherMs) who.add(events[++j].id)
    const at = events[i].at
    if (who.size >= 2 && !lapTimes.some(t => Math.abs(t - at) < nearLapMs)) {
      const prev = [gun, ...lapTimes].filter(t => t < at).pop()
      const next = lapTimes.find(t => t > at)
      const baton = batonClusters.filter(c => c.end >= at - 15000 && c.start <= at + 15000)
      const best = baton.reduce((b, c) => (!b || c.peak > b.peak ? c : b), null)
      const batonPeak = best ? best.peak : null
      const weak = batonPeak == null || batonPeak < lapThreshold
      const fits = at - prev >= minGapShare * med && (next == null || next - at >= minGapShare * med)
      const longLap = next != null
        ? next - prev > longFactor * med
        : now == null || now - prev > longFactor * med
      if (weak && fits && longLap && !out.some(o => Math.abs(o.at - at) < nearLapMs)) {
        out.push({ at, members: [...who], batonPeak, batonPeakAt: best ? best.peakAt ?? best.start : null, sincePrev: at - prev, untilNext: next == null ? null : next - at, median: med })
      }
    }
    i = j + 1
  }
  return out
}

/** The largest gap in a list of peaks, to suggest a threshold between two groups. */
export function widestGap(peaks) {
  const s = [...peaks].sort((a, b) => a - b)
  let best = null
  for (let i = 1; i < s.length; i++) {
    const g = s[i] - s[i - 1]
    if (!best || g > best.gap) best = { gap: g, below: s[i - 1], above: s[i], mid: Math.round((s[i] + s[i - 1]) / 2) }
  }
  return best
}

function warsawParts(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: WARSAW, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map(x => [x.type, x.value]))
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second }
}

/**
 * "HH:MM:SS[.mmm]" Warsaw wall time on the Warsaw day of refMs → epoch ms. An ISO string with a
 * zone is taken as it is. Returns null for anything else.
 */
export function warsawTime(text, refMs) {
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(text)) return Date.parse(text)
  const m = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(text || '')
  if (!m) return null
  const { y, mo, d } = warsawParts(refMs)
  const guess = Date.UTC(y, mo - 1, d, +m[1], +m[2], +m[3], m[4] ? +m[4].padEnd(3, '0') : 0)
  const w = warsawParts(guess)
  const offset = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(guess / 1000) * 1000
  return guess - offset
}
