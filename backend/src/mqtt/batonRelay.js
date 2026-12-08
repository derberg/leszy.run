/**
 * Relay in any order (categories.team_mode = 'relay_free'), timed by each team's baton. Pure helpers, no DB.
 *
 * The team's laps come from its baton tag only (crossingDetector.js). The runners' own tags
 * feed two things: who ran the lap (attribution) and laps that came in without the baton
 * (candidates, which never count until the operator approves them).
 *
 * Attribution reads strong reads (STRONG_READ_CDBM: the runner is AT the line). The runner of a
 * lap was strongly heard when the baton left the previous handover and at this one, and not in
 * between (lapRunner): a teammate who waited at the line, or somebody standing at the gate, was.
 * The member who left with the baton (departingCarrier) wins a tie, and a lap that stays tied
 * gets its runner once the next handover shows who of the tied members left (narrowTie). A lap
 * too short for a quiet stretch falls back to bursts: a runner's reads grouped into bursts, a
 * burst "came from the course" when the tag had been silent for the event's arrival silence
 * before it, and the burst that began closest to the baton's first read is the runner's
 * (attributeLap).
 *
 * A candidate is a possibly missed lap: two members met at the line (isMissedLap), not a runner's
 * arrival, which every changeover walking up also is.
 *
 * A baton pass closes once the baton has been silent for the event's gone window (it has left the
 * antenna's range), never later than BATON_PASS_MAX_MS after its first read, and is timed at its
 * strongest read. The windows were checked against the desk test of 2026-11-22
 * (test/crossingDetectorBatonReplay.test.js) and the race of 2026-12-06 (…Replay1206.test.js).
 */

// A read this long after the previous one of the same tag starts a new burst.
export const BURST_GAP_MS = 5000
// A baton pass is credited to the member whose from-the-course burst STARTED in
// [first read - ATTRIBUTION_BEFORE_MS, first read + ATTRIBUTION_AFTER_MS], the first read being the
// baton pass's: the runner who brings the baton enters the antenna's range together with it, while
// a teammate waiting at the line was heard long before. Which of the two tags is heard first
// depends on where each is carried. On 2026-11-22 the carrier's burst began 4.83 s before to 2.60 s
// after the baton's first read, and the nearest waiting teammate's 9.61 s before it.
export const ATTRIBUTION_BEFORE_MS = 7000
export const ATTRIBUTION_AFTER_MS = 5000
// Two members in that window: the closer one to the baton's first read is the carrier, unless the
// other's burst started less than this much further from it (the antenna's timing of two tags can
// differ by half a second), when the operator decides.
export const ATTRIBUTION_TIE_MS = 1000
// The runner who left with the baton is the member whose last read came within this long of the
// baton's last read before it left the antenna's range. On 2026-11-22, 11-27 and 12-04 the leaving
// runner's last read came 1.8 s before to 3.8 s after the baton's; the runner who had brought the
// baton usually stopped being heard earlier. 3.5 s lost Renifery's lap 4 on 11-27 (#5 at +3.8 s).
export const DEPARTURE_WINDOW_MS = 4000
// A baton pass closes once the baton has been unheard for the event's gone window, but never less
// than this: on 2026-11-22 a baton inside one pass went up to 2.4 s unheard, and a runner's burst
// splits at the same 5 s (BURST_GAP_MS).
export const BATON_GONE_MIN_MS = 5000
// A baton pass closes this long after its first read even if the baton is still heard (a baton
// left lying at the antenna). The longest pass on 2026-11-22 lasted 12.3 s (a runner walking in
// slowly, then handing over). Later reads of the same presence never open a new lap: a pass opens
// only after the arrival silence.
export const BATON_PASS_MAX_MS = 30_000
// Runner bursts are kept this long after their last read, so a pass can be attributed to the burst
// that began around its first read even when the runner was heard again since.
export const BURST_HISTORY_MS = 120_000

/**
 * @typedef {{ start: number, lastSeen: number, peakRssi: number, peakAt: number, fromCourse: boolean }} Burst
 */

/**
 * Adds one read of a runner to their current burst, or starts a new one.
 * @param {Map<string, Burst>} bursts participantId -> current burst
 * @returns {Burst} the burst this read belongs to
 */
export function noteRead(bursts, participantId, atMs, rssi, arrivalSilenceMs, gapMs = BURST_GAP_MS) {
  const prev = bursts.get(participantId)
  if (!prev || atMs - prev.lastSeen > gapMs) {
    const burst = {
      start: atMs,
      lastSeen: atMs,
      peakRssi: rssi,
      peakAt: atMs,
      fromCourse: !prev || atMs - prev.lastSeen >= arrivalSilenceMs,
    }
    bursts.set(participantId, burst)
    return burst
  }
  prev.lastSeen = Math.max(prev.lastSeen, atMs)
  if (rssi > prev.peakRssi) {
    prev.peakRssi = rssi
    prev.peakAt = atMs
  }
  return prev
}

/**
 * Keeps `burst` in the runner's recent bursts (`history`: participantId -> Burst[]) and drops the
 * ones unheard for longer than `keepMs`.
 */
export function rememberBurst(history, participantId, burst, atMs, keepMs = BURST_HISTORY_MS) {
  const list = (history.get(participantId) ?? []).filter(b => b !== burst && atMs - b.lastSeen <= keepMs)
  list.push(burst)
  history.set(participantId, list)
}

/**
 * The runner of a baton pass whose first read was at `batonFirstReadMs`: of the team members with a
 * burst that came from the course and started in [batonFirstReadMs - beforeMs, batonFirstReadMs +
 * afterMs] (inclusive), the one whose burst started closest to that first read. Every recent burst
 * of a member is judged, not only the latest, so a carrier heard again since still counts. None,
 * or two members whose bursts started less than `tieMs` apart in closeness → null (the lap counts
 * for the team, the operator picks the runner).
 *
 * Several members qualify when a teammate who is not running walks away from the gate and back:
 * on 2026-11-27 one came back 0.3 s before the baton while its carrier came 0.5 s after it. The
 * carrier enters the antenna's range together with the baton, so the closer one is the carrier.
 *
 * `expected` is the member who left with the baton (departingCarrier). When they are among the
 * members who qualify, the lap is theirs, however close the others came.
 * @param {Map<string, Burst|Burst[]>} bursts participantId -> recent bursts (or the current one)
 * @returns {string|null}
 */
export function attributeLap(bursts, memberIds, batonFirstReadMs, { beforeMs = ATTRIBUTION_BEFORE_MS, afterMs = ATTRIBUTION_AFTER_MS, tieMs = ATTRIBUTION_TIE_MS, expected = null } = {}) {
  const found = []
  for (const id of memberIds) {
    const list = [].concat(bursts.get(id) ?? [])
    const offsets = list
      .filter(b => b.fromCourse && b.start >= batonFirstReadMs - beforeMs && b.start <= batonFirstReadMs + afterMs)
      .map(b => Math.abs(b.start - batonFirstReadMs))
    if (offsets.length) found.push({ id, offset: Math.min(...offsets) })
  }
  if (!found.length) return null
  if (expected !== null && found.some(f => f.id === expected)) return expected
  found.sort((a, b) => a.offset - b.offset)
  if (found.length > 1 && found[1].offset - found[0].offset < tieMs) return null
  return found[0].id
}

/**
 * The member who left with a baton whose last read before it left the antenna's range was at
 * `batonLastMs`: the one member whose current burst's last read came within `windowMs` of it.
 * `arrivedId`, the runner credited with the lap the baton just closed, is left out when somebody
 * else qualifies, because the runner who brought the baton can stop being heard about when the
 * next one leaves; alone, they ran again (relay in any order). Two or more members, or nobody →
 * null: teammates who walk away together stop being heard together, and the closest of them is
 * no better than a guess. Picking the closest gave Mikołaje lap 9 of 2026-11-27 to #3, who had
 * walked out with #1, though the closest-burst rule had it right.
 * @param {Map<string, Burst>} bursts participantId -> current burst
 * @returns {string|null}
 */
export function departingCarrier(bursts, memberIds, batonLastMs, { arrivedId = null, windowMs = DEPARTURE_WINDOW_MS } = {}) {
  let found = memberIds.filter(id => {
    const b = bursts.get(id)
    return b && Math.abs(b.lastSeen - batonLastMs) <= windowMs
  })
  if (found.length > 1 && arrivedId !== null) found = found.filter(id => id !== arrivedId)
  return found.length === 1 ? found[0] : null
}

/**
 * epc -> teamId of the batons that have a tag and belong to a team of this race.
 * @param {{ teamId: string, epc: string|null }[]|undefined} batons
 * @param {Map<string, unknown>} teams the race's teams by id
 */
export function batonTeamMap(batons, teams) {
  const map = new Map()
  for (const b of batons ?? []) {
    if (b.epc && teams.has(b.teamId)) map.set(b.epc, b.teamId)
  }
  return map
}

// ---------------------------------------------------------------------------------------------
// Strong reads (II Sztafeta Mikołajów, Szubin, 2026-12-06; test/crossingDetectorBatonReplay1206.test.js).
//
// A read at or above STRONG_READ_CDBM puts a runner AT the line. Weaker reads come from a few
// metres off (a runner walking about the changeover zone, leaving with the baton), and judging
// attribution on them left 190 of 1017 laps without a runner and credited at least 26 to the
// teammate waiting at the line or to the speaker who stood at the gate all race.

export const STRONG_READ_CDBM = -7000
// Strong reads closer than this join one segment.
export const STRONG_SEGMENT_GAP_MS = 2000
// Strong segments unheard for longer than this are forgotten (a lap is 1 to 5 minutes).
export const STRONG_HISTORY_MS = 30 * 60_000
// The runner of lap k is strongly heard at the handover the lap starts from: from this long before
// that handover's first baton read until DEPARTURE_AFTER_MS after the baton left the antenna.
export const DEPARTURE_BEFORE_MS = 8000
export const DEPARTURE_AFTER_MS = 4000
// ... and is NOT strongly heard during the lap: from LAP_QUIET_AFTER_MS after the baton left until
// LAP_QUIET_BEFORE_MS before the baton's next first read. A teammate who waited at the line, or a
// speaker standing at the gate, was.
export const LAP_QUIET_AFTER_MS = 12_000
export const LAP_QUIET_BEFORE_MS = 9000
// A possibly missed lap: two members strongly heard at the line within MEETING_WINDOW_MS of each
// other, no counted lap of the team within MISSED_LAP_WINDOW_MS of that moment, and at least
// MISSED_LAP_FRACTION of the team's median lap since its last counted lap.
export const MEETING_WINDOW_MS = 3000
// ... at least one of the two read at or above MEETING_CLOSE_CDBM in that window (right under the
// antenna), and at least one of them back at the line after the arrival silence without a strong
// read (in from the course). Teammates loitering a few metres off the line read about -6600 to
// -7000 on and off all race; on 2026-12-06 they would have raised 7 false candidates.
export const MEETING_CLOSE_CDBM = -6500
// "Back at the line" means the presence began at most this long before the meeting.
export const FRESH_WITHIN_MS = 10_000
export const MISSED_LAP_WINDOW_MS = 30_000
export const MISSED_LAP_FRACTION = 0.6

/**
 * Adds a strong read to the member's segments (`strong`: participantId -> [[startMs, endMs], ...]).
 */
export function noteStrongRead(strong, participantId, atMs, { gapMs = STRONG_SEGMENT_GAP_MS, keepMs = STRONG_HISTORY_MS } = {}) {
  let list = strong.get(participantId)
  if (!list) { list = []; strong.set(participantId, list) }
  const last = list[list.length - 1]
  if (last && atMs - last[1] <= gapMs) last[1] = Math.max(last[1], atMs)
  else list.push([atMs, atMs])
  while (list.length && atMs - list[0][1] > keepMs) list.shift()
}

/**
 * Whether the member came to the line at most `withinMs` before `atMs` after `silenceMs` with no
 * strong read (in from the course, or from far off): the strong segments up to `atMs`, joined
 * where less than `silenceMs` apart, end in a presence that began in [atMs - withinMs, atMs].
 */
export function arrivedFresh(strong, participantId, atMs, silenceMs, withinMs = FRESH_WITHIN_MS) {
  const list = strong.get(participantId) ?? []
  let i = list.length - 1
  while (i >= 0 && list[i][0] > atMs) i--
  if (i < 0) return false
  while (i > 0 && list[i][0] - list[i - 1][1] < silenceMs) i--
  return list[i][0] >= atMs - withinMs
}

/** The member's last strong read, or null. */
export function lastStrongMs(strong, participantId) {
  const list = strong.get(participantId)
  return list?.length ? list[list.length - 1][1] : null
}

/** Whether the member was strongly heard in [fromMs, toMs] (inclusive; an empty window holds nothing). */
export function heardStrongly(strong, participantId, fromMs, toMs) {
  if (toMs < fromMs) return false
  for (const [s, e] of strong.get(participantId) ?? []) {
    if (s <= toMs && e >= fromMs) return true
  }
  return false
}

/**
 * The runner of a baton lap: the members strongly heard at the handover the lap started from
 * (`departure`, null when it is not known: no condition), strongly heard at the lap's own handover
 * (`arrival`), and not strongly heard during the lap (`quiet`). The runner of the previous lap is
 * left out when somebody else qualifies (they brought the baton to that handover; alone, they ran
 * again). The member who left with the baton (`expected`) wins when among them; otherwise one
 * member is the runner, and two or more are a tie (`runner` null, `tied` lists them).
 * @returns {{ runner: string|null, tied: string[] }}
 */
export function lapRunner(strong, memberIds, { departure, arrival, quiet, previous = null, expected = null }) {
  // Not heard at the departure is no runner, even when only one member came back: on 2026-12-06
  // dropping that condition when nobody met it credited 9 laps of a runner whose chip was never
  // read to the teammate who waited for the baton.
  let tied = memberIds.filter(id =>
    (!departure || heardStrongly(strong, id, departure.fromMs, departure.toMs))
    && heardStrongly(strong, id, arrival.fromMs, arrival.toMs)
    && !heardStrongly(strong, id, quiet.fromMs, quiet.toMs))
  if (previous !== null && tied.length > 1) tied = tied.filter(id => id !== previous)
  if (expected !== null && tied.includes(expected)) return { runner: expected, tied }
  return { runner: tied.length === 1 ? tied[0] : null, tied }
}

/**
 * A tied lap, once the next handover shows that `nextRunner` left with the baton (ran the next
 * lap): the one tied member left, or null.
 */
export function narrowTie(tied, nextRunner) {
  if (nextRunner === null || !tied.includes(nextRunner)) return null
  const rest = tied.filter(id => id !== nextRunner)
  return rest.length === 1 ? rest[0] : null
}

/** The median of the team's counted lap times (from the gun), or null before its first lap. */
export function medianLapMs(gunMs, lapTimesMs) {
  const sorted = [...lapTimesMs].sort((a, b) => a - b)
  const laps = sorted.map((t, i) => t - (i ? sorted[i - 1] : gunMs)).sort((a, b) => a - b)
  if (!laps.length) return null
  const mid = laps.length >> 1
  return laps.length % 2 ? laps[mid] : (laps[mid - 1] + laps[mid]) / 2
}

/**
 * Whether two members strongly met at the line at `atMs` is a lap that came in without the baton:
 * no counted lap of the team (baton, by hand, an approved candidate) within `windowMs` of it, and
 * at least `fraction` of the team's median lap (before its first lap: the min lap) since its last
 * counted lap before it, or its last candidate (`lastCandidateMs`), whichever came later.
 */
export function isMissedLap({ atMs, gunMs, lapTimesMs, lastCandidateMs = null, minLapMs, windowMs = MISSED_LAP_WINDOW_MS, fraction = MISSED_LAP_FRACTION }) {
  if (lapTimesMs.some(t => Math.abs(t - atMs) <= windowMs)) return false
  const before = lapTimesMs.filter(t => t < atMs)
  const last = Math.max(before.length ? Math.max(...before) : gunMs, lastCandidateMs ?? -Infinity)
  const median = medianLapMs(gunMs, before)
  const need = median === null ? minLapMs : Math.max(minLapMs, fraction * median)
  return atMs - last >= need
}
