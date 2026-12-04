/**
 * Relay in any order (categories.team_mode = 'relay_free'), timed by each team's baton. Pure helpers, no DB.
 *
 * The team's laps come from its baton tag only (crossingDetector.js). The runners' own tags
 * feed two things: who ran the lap (attribution) and laps that came in without the baton
 * (candidates, which never count until the operator approves them).
 *
 * A runner's reads are grouped into bursts. A burst "came from the course" when the tag had
 * been silent for the event's arrival silence before it: the runner arriving with the baton
 * did, the teammate waiting at the line (read continuously) did not.
 *
 * The detector also remembers who left with each baton (departingCarrier): when the baton leaves
 * the antenna's range, the member whose reads stopped with it. At the baton's next pass that
 * member, if they came from the course, is its runner (attributeLap's `expected`).
 *
 * A baton pass closes once the baton has been silent for the event's gone window (it has left the
 * antenna's range), never later than BATON_PASS_MAX_MS after its first read, and is timed at its
 * strongest read. The windows were checked against the desk test of 2026-11-22
 * (test/crossingDetectorBatonReplay.test.js).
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
// A runner burst is a candidate only with no counted lap of the team from this long before it
// started to this long after its last read.
export const CANDIDATE_WINDOW_MS = 10_000

/**
 * @typedef {{ start: number, lastSeen: number, peakRssi: number, peakAt: number, fromCourse: boolean, candidateDone: boolean }} Burst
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
      candidateDone: false,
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
 * `batonLastMs`: of the members whose current burst's last read came within `windowMs` of it, the
 * closest one. `arrivedId`, the runner credited with the lap the baton just closed, is left out
 * when somebody else qualifies, because the runner who brought the baton can stop being heard
 * about when the next one leaves; alone, they ran again (relay in any order). Two members less
 * than `tieMs` apart in closeness, or nobody → null.
 * @param {Map<string, Burst>} bursts participantId -> current burst
 * @returns {string|null}
 */
export function departingCarrier(bursts, memberIds, batonLastMs, { arrivedId = null, windowMs = DEPARTURE_WINDOW_MS, tieMs = ATTRIBUTION_TIE_MS } = {}) {
  let found = []
  for (const id of memberIds) {
    const b = bursts.get(id)
    if (b && Math.abs(b.lastSeen - batonLastMs) <= windowMs) found.push({ id, offset: Math.abs(b.lastSeen - batonLastMs) })
  }
  if (found.length > 1 && arrivedId !== null) found = found.filter(f => f.id !== arrivedId)
  if (!found.length) return null
  found.sort((a, b) => a.offset - b.offset)
  if (found.length > 1 && found[1].offset - found[0].offset < tieMs) return null
  return found[0].id
}

/**
 * Whether a runner burst that has ENDED is a lap that came in without the baton. Decide it only
 * once no read has come for the burst gap and the window after the burst has passed, so a baton
 * lap that closes as the runner leaves is known. It is a candidate when it came from the course,
 * has not been decided yet, started at least `minLapMs` after the team's last counted lap (a
 * runner who handed over and walks back is not one), and no counted lap of the team (a baton lap,
 * a lap the operator added, an approved candidate) closed between `windowMs` before the burst
 * started and `windowMs` after its last read (`burst.lastSeen`): a runner who arrived with the
 * baton, or a teammate who waited at the line and left with it, is never a candidate, and neither
 * is a runner whose lap the operator already entered by hand.
 */
export function isCandidate(burst, { teamLastCountedMs, minLapMs, lapTimesMs, windowMs = CANDIDATE_WINDOW_MS }) {
  if (!burst.fromCourse || burst.candidateDone) return false
  if (burst.start - teamLastCountedMs < minLapMs) return false
  return !lapTimesMs.some(t => t >= burst.start - windowMs && t <= burst.lastSeen + windowMs)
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
