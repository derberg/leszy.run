import { randomUUID } from 'node:crypto'
import { eq, and, isNull, isNotNull, sql, inArray } from 'drizzle-orm'
import { checkins, gateCrossings, gateEvents, results, teamLaps } from '../db/schema.js'
import { recalcPositions } from '../lib/positions.js'
import {
  ATTRIBUTION_BEFORE_MS, ATTRIBUTION_AFTER_MS, BATON_GONE_MIN_MS, BATON_PASS_MAX_MS, DEPARTURE_WINDOW_MS,
  STRONG_READ_CDBM, STRONG_SEGMENT_GAP_MS, DEPARTURE_BEFORE_MS, DEPARTURE_AFTER_MS, LAP_QUIET_AFTER_MS, LAP_QUIET_BEFORE_MS,
  MEETING_WINDOW_MS, MEETING_CLOSE_CDBM, MISSED_LAP_WINDOW_MS,
  BURST_GAP_MS, ATTRIBUTION_TIE_MS, noteRead, rememberBurst, attributeLap,
  FRESH_WITHIN_MS, noteStrongRead, lastStrongMs, arrivedFresh, lapRunner, narrowTie, isMissedLap, departingCarrier, batonTeamMap,
} from './batonRelay.js'

/**
 * RFID Crossing Detection — Exit-Triggered Algorithm
 *
 * START crossings are exit-triggered: confirmed when a tag's signal disappears for
 * goneWindowMs (3 s). The confirmed timestamp is the PEAK RSSI reading — the moment
 * the runner was physically closest to the antenna. Exit-triggering is required for
 * starts because runners stand in the corral inside the read zone before the gun.
 *
 * FINISH crossings are timed at the PEAK of the pass. The first read of a
 * started runner opens a pass. Every stronger read becomes the new peak. The pass
 * closes once FINISH_QUIET_MS (2 s) go by with no stronger read, and never later
 * than FINISH_MAX_PASS_MS (6 s) after its first read, so a finisher who stops
 * under the antenna cannot keep moving their own time. Reads after the pass
 * closes never re-time the finish.
 *
 * The pass used to be a fixed 3 s window from the first read. At the 2026-10-15
 * rehearsal bib 4 was first heard 4.5 s before its peak, the window closed while
 * the runner was still walking in, and the finish came out 1.58 s early at -6450
 * instead of the -3300 read at the line. Two more runners peaked within 0.12 s of
 * that window closing.
 *
 * Finish used to be first-read: the first read above rssi_threshold WAS the
 * finish. That made rssi_threshold decide the finish time, and no value worked.
 * At the 2026-08-07 night race the floor was -6500 and every one of the 36 finish
 * peaks sat between -6000 and -6500, the histogram rising right up to the floor:
 * the floor was cutting the passes off. Three runners got no finish at all, and
 * five got one from a read minutes later, when they walked back past the gate.
 * Lowering a first-read floor only moves the finish earlier, to wherever the tag
 * is first heard. Taking the peak of the pass makes the floor harmless.
 *
 * Guard: finish reads within minFinishSeconds (per event, default 300 s) of the gun
 * are ignored — ghost reads near the start line right after the gun.
 *
 * Flow:
 *  START (participant not started yet):
 *  1. First reading → create inRange entry, arm goneTimer (3 s)
 *  2. Each subsequent reading → update peak if improved, RESET goneTimer
 *  3. goneTimer fires (3 s silence) → person left the gate → confirm crossing at peak
 *  FINISH (participant already started / finish topic, past minFinishSeconds):
 *  4. First reading → open a pass, arm a FINISH_QUIET_MS timer
 *  5. A stronger read moves the peak and re-arms the timer, capped at
 *     FINISH_MAX_PASS_MS after the first read; a weaker read changes nothing
 *  6. Timer fires → confirm at peak
 *
 * Gate determination (single-reader mode):
 *  - No startTime in DB yet → gate = 'start'
 *  - startTime already recorded → gate = 'finish'
 *  Separate-reader mode: gate determined by MQTT topic.
 *
 * Gun-time backfill (single-reader mode):
 *  After gunBackfillSeconds (default 60s, configurable per event) from race start,
 *  CHECKED-IN participants with an RFID tag who haven't been detected get gun time
 *  as their startTime (startTimeSource='gun', startTimeTrigger='auto_backfill').
 *  A runner who never checked in gets nothing: they have not accepted the
 *  regulamin and may not start, so stopping the race must leave them DNS. Gun
 *  time would make them 'started' and the stop would turn them into DNF.
 *  This ensures their next crossing is treated as finish, not a second start.
 *  Disabled per event via gunBackfillEnabled=false: neither the timer nor the
 *  finish-crossing fallback then assigns gun time — start-less runners are left
 *  for manual backfill (POST /races/:id/assign-gun-start).
 *
 * Two-tier strength gating (rssi_threshold + confirm_rssi_cdbm):
 *  - rssi_threshold is a TRACKING floor: may this read be followed at all.
 *    Default -9000, which is below anything the R700 reports, so every read is
 *    followed. With peak-of-pass timing a weak read can no longer set a time.
 *  - confirm_rssi_cdbm is a CROSSING bar: did the tag actually reach the gate.
 *    The PEAK of a start or finish pass must clear it. NULL (the default)
 *    disables it. Set it per event to stop a tag heard from far away (a runner
 *    on a stretch of course near the gate, a bib in a bag by the tent) from
 *    becoming a crossing. Measured on 2026-10-15, a runner 5 m before the
 *    antennas read -7000…-7700, so a bar near -7000 drops real passes.
 *  A start rejected by the bar falls through to gun-time backfill; a rejected
 *  finish pass leaves the runner on course, so their real pass still counts.
 *
 *  Do not raise confirm_rssi_cdbm above -6500 without a measured separation at
 *  the actual gate. Measured on 2026-08-07, runners passing right beside the
 *  antenna peaked at -6200…-6450, while others on the same pass peaked at -3200.
 *  A ~30 dB spread between identical passes is a tag-orientation/placement (or
 *  antenna-coverage) problem, not something a threshold can fix.
 *  gate_crossings.peak_rssi_cdbm records every confirmed crossing's peak, so
 *  weak crossings can be reviewed AFTER a race instead of dropped during it.
 *
 * Peak RSSI: values closer to 0 are stronger. -2000 cdbm > -6000 cdbm.
 *
 * ```mermaid
 * flowchart TD
 *     A[RFID event received] --> T{rssi >= threshold?}
 *     T -->|No| X[Ignore]
 *     T -->|Yes| B{Participant already started?}
 *     B -->|Yes / finish topic| Y{Past minFinishSeconds since gun?}
 *     Y -->|No| X
 *     Y -->|Yes| P[Open finish pass on first read · stronger read = new peak, re-arm 2s]
 *     P -->|2s with no new peak, or 6s after first read| Q{peak >= confirm bar?}
 *     Q -->|No| X
 *     Q -->|Yes| M[gate=finish · finishTime=peakTime]
 *     M --> O[broadcast · persist · add to finishedParticipants · ignore further reads]
 *     B -->|No| C{Tag in inRange map?}
 *     C -->|No| D[Create entry · arm goneTimer 3s]
 *     C -->|Yes| E{rssi > peakRssi?}
 *     E -->|Yes| F[Update peak]
 *     E -->|No| G[Keep tracking]
 *     F --> H[Reset goneTimer]
 *     G --> H
 *     D --> H
 *     H -->|next reading| A
 *     H -->|3s silence| I[goneTimer fires · confirmCrossing at peakTime]
 *     I --> L[gate=start · startTime=peakTime]
 *     L --> N[broadcast · persist · add to startedParticipants]
 * ```
 */

const DEDUP_WINDOW_MS = 200   // within this window per EPC, only keep best RSSI
// After a finish is confirmed, keep writing that tag's reads to gate_events for this
// long so the whole finish pass is auditable (how many reads, how strong) instead of
// just the single read that happened to confirm it. Bounded so a finisher loitering
// near the gate doesn't fill the table.
//
// Sized off the approach, not the crossing: the first read fires from roughly 8 m out
// (measured 2026-08-07 — real crossings at -60..-65 dBm vs -71..-78 for a tag 15-20 m
// away), so the window has to cover the walk-in from there. A runner at 3 m/s needs
// ~2.7 s, but a Nordic walker at ~1.4 m/s needs ~5.7 s — and that slow, weak-signal
// group is exactly who this audit exists for, so a 5 s window would clip the very
// passes worth inspecting. 10 s covers the slowest finisher with margin.
const FINISH_AUDIT_WINDOW_MS = 10_000

const DEFAULT_RSSI_THRESHOLD = -9000
const DEFAULT_CONFIRM_RSSI = null
const DEFAULT_MIN_FINISH_SECONDS = 300
// A finish pass closes this long after its last new peak...
const FINISH_QUIET_MS = 2000
// ...and never later than this after its first read.
const FINISH_MAX_PASS_MS = 6000
// Relay in any order: a baton pass closes a team lap, and a runner's burst counts as coming in
// from the course, only when the tag had been silent this long before it. A baton or a teammate
// waiting at the gate is read continuously and so never does. Per event: `lap_arrival_silence_seconds`; this is the
// fallback for a config without it. It was a fixed 60 s, which a 400 m loop beats.
const LAP_ARRIVAL_SILENCE_MS = 15_000
// After Stop, a race's reads keep landing in gate_events this long, counted nowhere: on 2026-12-06
// a baton arrived about 1 s after Stop and nothing showed whether it had.
const POST_STOP_AUDIT_MS = 120_000
// A lap whose quiet stretch (#lapRunner) is shorter than this is attributed by the bursts.
const SHORT_LAP_QUIET_MS = 10_000


export class CrossingDetector {
  constructor({ db, broadcast, finishQuietMs = FINISH_QUIET_MS, finishMaxPassMs = FINISH_MAX_PASS_MS, lapArrivalSilenceMs = LAP_ARRIVAL_SILENCE_MS, batonWindows = {}, postStopAuditMs = POST_STOP_AUDIT_MS }) {
    this.db = db
    this.broadcast = broadcast
    this.finishQuietMs = finishQuietMs
    this.finishMaxPassMs = finishMaxPassMs
    this.lapArrivalSilenceMs = lapArrivalSilenceMs
    // Baton relay windows (batonRelay.js). Overridable only so tests can run in real time.
    this.batonWindows = {
      attributionBeforeMs: ATTRIBUTION_BEFORE_MS,
      attributionAfterMs: ATTRIBUTION_AFTER_MS,
      batonGoneMinMs: BATON_GONE_MIN_MS,
      batonPassMaxMs: BATON_PASS_MAX_MS,
      departureWindowMs: DEPARTURE_WINDOW_MS,
      departureBeforeMs: DEPARTURE_BEFORE_MS,
      departureAfterMs: DEPARTURE_AFTER_MS,
      lapQuietAfterMs: LAP_QUIET_AFTER_MS,
      lapQuietBeforeMs: LAP_QUIET_BEFORE_MS,
      shortLapQuietMs: SHORT_LAP_QUIET_MS,
      meetingWindowMs: MEETING_WINDOW_MS,
      strongSegmentGapMs: STRONG_SEGMENT_GAP_MS,
      burstGapMs: BURST_GAP_MS,
      attributionTieMs: ATTRIBUTION_TIE_MS,
      freshWithinMs: FRESH_WITHIN_MS,
      missedLapWindowMs: MISSED_LAP_WINDOW_MS,
      ...batonWindows,
    }
    // How long after the operator presses Stop the race's reads are still written to gate_events
    // (nothing is counted from them). Overridable only so tests can run in real time.
    this.postStopAuditMs = postStopAuditMs

    // Map<raceRunId, { config, epcToParticipant, startedParticipants, finishedParticipants }>
    this.activeRaces = new Map()

    // Open passes. Start: `${epc}:${raceRunId}`, finish: `${epc}:${raceRunId}:finish`.
    // Value: { epc, raceRunId, firstAt, peakRssi, peakTime, antennaPort, topic, goneTimer }
    // A finish pass also carries peakAt: the wall-clock time of its last new peak.
    this.inRange = new Map()

    // Dedup window: Map<epc, { rssi, time }>
    this.recentWindow = new Map()

    // Map<raceRunId, timerId> — gun-time backfill timers, cleared on stopRace
    this.backfillTimers = new Map()

    // Map<raceRunId, { until, epcs, rssiThreshold }>: races stopped less than postStopAuditMs ago,
    // whose tags' reads are still written to gate_events.
    this.stoppedRaces = new Map()
  }

  async startRace(raceRun, eventConfig, participantList) {
    clearTimeout(this.stoppedRaces.get(raceRun.id)?.timer)
    this.stoppedRaces.delete(raceRun.id)
    const epcMap = new Map()
    for (const p of participantList) {
      if (p.rfidEpc) epcMap.set(p.rfidEpc, p.id)
    }

    // Pre-populate from DB so first-read finish detection works after a backend restart
    const existingResults = await this.db
      .select({ participantId: results.participantId, startTime: results.startTime, finishTime: results.finishTime })
      .from(results)
      .where(eq(results.raceRunId, raceRun.id))

    const startedParticipants = new Set()
    const finishedParticipants = new Set()
    for (const r of existingResults) {
      if (r.startTime)  startedParticipants.add(r.participantId)
      if (r.finishTime) finishedParticipants.add(r.participantId)
    }

    const gunStartTime = raceRun.startedAt ? new Date(raceRun.startedAt) : new Date()

    // Relay (sztafeta): leg k>1 starts at leg k-1's finish, never on its own reads. Until that
    // handover its reads are audited and otherwise ignored: a runner waiting in the handover
    // zone, or wandering past the gate an hour early, must not get a start or a finish.
    const relay = eventConfig.teamMode === 'relay' ? buildRelayChains(participantList) : null
    const awaitingHandover = new Set()
    const legStart = new Map()
    if (relay) {
      const startOf = new Map(existingResults.map(r => [r.participantId, r.startTime]))
      for (const pid of relay.prevLeg.keys()) {
        const start = startOf.get(pid)
        if (start) legStart.set(pid, new Date(start))
        else awaitingHandover.add(pid)
      }
      for (const w of relay.warnings) console.warn(`[Detector] Relay ${raceRun.id}: ${w}`)
    }

    this.activeRaces.set(raceRun.id, {
      config: eventConfig,
      // The event row's id: reloadBatons finds the event's races by it.
      eventId: eventConfig.id ?? null,
      gunStartTime,
      epcToParticipant: epcMap,
      startedParticipants,
      finishedParticipants,
      // participantId -> epoch ms until which post-finish reads are still persisted
      // to gate_events (see FINISH_AUDIT_WINDOW_MS). Empty after a restart, which is
      // fine: it only costs audit rows for runners who finished before the restart.
      finishAuditUntil: new Map(),
      relay,
      awaitingHandover,
      // participantId -> the handover time of a relay leg k>1; the min-finish guard counts
      // from it instead of from the gun.
      legStart,
    })
    if (relay) console.log(`[Detector] Relay race ${raceRun.id}: ${relay.prevLeg.size} leg(s) wait for a handover`)

    // Relay in any order: laps per team, restored from team_laps after a restart.
    if (eventConfig.teamMode === 'relay_free') {
      const laps = await this.db.select().from(teamLaps).where(eq(teamLaps.raceRunId, raceRun.id))
      const freeRelay = buildFreeRelay(participantList, laps, {
        gunStartTime,
        lapCount: eventConfig.teamLapCount ?? null,
        timeLimitMs: eventConfig.teamTimeLimitSeconds ? eventConfig.teamTimeLimitSeconds * 1000 : null,
        minLapMs: (eventConfig.minFinishSeconds ?? DEFAULT_MIN_FINISH_SECONDS) * 1000,
        arrivalSilenceMs: eventConfig.lapArrivalSilenceSeconds != null
          ? eventConfig.lapArrivalSilenceSeconds * 1000
          : this.lapArrivalSilenceMs,
      })
      this.activeRaces.get(raceRun.id).freeRelay = freeRelay
      console.log(`[Detector] Relay (any order) race ${raceRun.id}: ${freeRelay.teams.size} team(s), ${laps.length} lap(s) already recorded`)
      // Laps come from each team's baton tag only; runner tags attribute laps and raise candidates.
      freeRelay.batonTeamOf = batonTeamMap(eventConfig.batons, freeRelay.teams)
      // Every baton is at the start line at the gun: count the gun as its last sighting, so a baton
      // read there opens no lap until it has been away for the arrival silence. After a restart
      // the gun is long past and this changes nothing.
      for (const epc of freeRelay.batonTeamOf.keys()) freeRelay.lastSeen.set(epc, gunStartTime.getTime())
      freeRelay.membersOf = new Map()
      for (const [pid, teamId] of freeRelay.teamOf) {
        if (!freeRelay.membersOf.has(teamId)) freeRelay.membersOf.set(teamId, [])
        freeRelay.membersOf.get(teamId).push(pid)
      }
      // participantId -> strong-read segments (noteStrongRead): who was AT the line, and when.
      freeRelay.strong = new Map()
      // participantId -> { lastSeen }: the member's last read of any strength the lap logic sees.
      freeRelay.lastHeard = new Map()
      // participantId -> current burst, and recent bursts (noteRead, rememberBurst): the fallback
      // attribution of a lap too short for the strong-read rule (#lapRunner).
      freeRelay.bursts = new Map()
      freeRelay.burstHistory = new Map()
      // participantId -> [[atMs, rssi], ...] of the strong reads within the meeting window.
      freeRelay.recentStrong = new Map()
      // teamId -> the handover the team's current lap started from: the first read of the baton
      // pass that counted the last lap (the gun at first) and when the baton then left the
      // antenna (null until it has). At the gun the whole field stands at the line and many chips
      // go unread, so who was heard there is no condition.
      freeRelay.handover = new Map()
      for (const teamId of freeRelay.teams.keys()) freeRelay.handover.set(teamId, { firstReadMs: gunStartTime.getTime(), departMs: null, atMs: gunStartTime.getTime(), atGun: true })
      // teamId -> the runner of the team's last counted lap (null: not known).
      freeRelay.lastRunner = new Map()
      // teamId -> { id, tied } of the team's last baton lap when it closed tied: it gets its runner
      // once the next handover shows who of the tied members left with the baton.
      freeRelay.tiedLap = new Map()
      // teamId -> callbacks waiting for the team's open baton pass to close.
      freeRelay.deferred = new Map()
      // teamId -> { atMs, rssi, timer }: two members met at the line, decided once the window
      // after it has passed (possibly a missed lap); and when the team's last episode or candidate was.
      freeRelay.meeting = new Map()
      freeRelay.lastMeetingMs = new Map()
      freeRelay.lastCandidateMs = new Map()
      // epc -> { lastMs, timer }: a baton heard at the antenna; the timer fires once it has left.
      freeRelay.presence = new Map()
      // teamId -> the member who left with the team's baton (null: not known), and the runner
      // credited with the team's last baton lap, who is left out of the next departure.
      freeRelay.expectedCarrier = new Map()
      freeRelay.lastCredited = new Map()
      // After a restart, attribution starts from the last recorded lap.
      followLaps(freeRelay, laps)
      const withBaton = new Set(freeRelay.batonTeamOf.values())
      const without = [...freeRelay.teams.keys()].filter(id => !withBaton.has(id))
      console.log(`[Detector] Baton relay race ${raceRun.id}: ${withBaton.size} team(s) with a baton${without.length ? `, without: ${without.join(', ')} (candidates only)` : ''}`)
    }
    console.log(`[Detector] Started race ${raceRun.id} with ${epcMap.size} tagged participants (${startedParticipants.size} already started, ${finishedParticipants.size} already finished)`)

    // After gunBackfillSeconds, backfill gun time for checked-in participants whose chip start was not detected.
    // In single-reader mode this ensures their next crossing is treated as finish, not start.
    // Skipped entirely when auto-backfill is disabled for the event (gunBackfillEnabled === false):
    // start-less runners then never get an automatic gun start time and are left for manual backfill.
    if (eventConfig.gunBackfillEnabled === false) {
      console.log(`[Detector] Gun-time backfill disabled for race ${raceRun.id}`)
    } else {
      const gunBackfillMs = (eventConfig.gunBackfillSeconds ?? 60) * 1000
      this.#scheduleGunTimeBackfill(raceRun.id, gunStartTime, epcMap, startedParticipants, gunBackfillMs)
    }
  }

  async stopRace(raceRunId) {
    // Force-confirm any pending inRange entries before clearing them
    const pendingConfirms = []
    const race = this.activeRaces.get(raceRunId)
    for (const [key, tag] of this.inRange) {
      // A relay-in-any-order lap pass closes as a lap: the runner crossed before the stop.
      if (tag.raceRunId === raceRunId && tag.closeLap) {
        pendingConfirms.push(Promise.resolve(tag.closeLap()))
        continue
      }
      if (tag.raceRunId === raceRunId) {
        clearTimeout(tag.goneTimer)
        const epc = tag.epc
        const participantId = race?.epcToParticipant.get(epc)
        // Same crossing bar as the goneTimer path — otherwise stopping the race
        // would flush exactly the far-field presences the bar just rejected.
        const confirmRssi = confirmRssiOf(race?.config)
        const tooWeak = confirmRssi !== null && tag.peakRssi < confirmRssi
        if (tooWeak) {
          console.log(`[Detector] Dropping pending far-field presence for ${epc} on stop — peak ${tag.peakRssi} < confirm bar ${confirmRssi}`)
        }
        if (participantId && race && !tooWeak && !race.finishedParticipants.has(participantId)) {
          pendingConfirms.push(
            this.#confirmCrossing({
              raceRunId,
              participantId,
              peakRssi: tag.peakRssi,
              peakTime: tag.peakTime,
              antennaPort: tag.antennaPort,
              topic: tag.topic,
              rfidMode: race.config.rfidMode,
              rfidTopicFinish: race.config.rfidTopicFinish,
              race,
            }).catch(err => console.error(`[Detector] Failed to flush pending crossing for ${epc}:`, err))
          )
        }
        this.inRange.delete(key)
      }
    }
    // Baton relay: meetings at the line not decided yet are decided now, after the open baton
    // passes above closed. A stopped race gets no more baton laps, so the window after a meeting
    // holds nothing that is not already known.
    const meetings = race?.freeRelay?.meeting
    if (meetings) {
      for (const [teamId, m] of [...meetings]) {
        clearTimeout(m.timer)
        const write = this.#decideMeeting({ raceRunId, race, teamId })
        if (write) pendingConfirms.push(write)
      }
    }
    for (const p of race?.freeRelay?.presence?.values() ?? []) clearTimeout(p.timer)
    if (pendingConfirms.length) {
      await Promise.all(pendingConfirms)
      console.log(`[Detector] Flushed ${pendingConfirms.length} pending crossing(s) on race stop`)
    }
    this.activeRaces.delete(raceRunId)
    // Reads that come in just after Stop (a baton a second late) are still written to gate_events
    // for postStopAuditMs, so they can be checked afterwards. Nothing counts them.
    if (race && this.postStopAuditMs > 0) {
      const epcs = new Set([...race.epcToParticipant.keys(), ...(race.freeRelay?.batonTeamOf?.keys() ?? [])])
      const timer = setTimeout(() => this.stoppedRaces.delete(raceRunId), this.postStopAuditMs)
      timer.unref?.()
      this.stoppedRaces.set(raceRunId, { until: Date.now() + this.postStopAuditMs, epcs, rssiThreshold: race.config.rssiThreshold ?? DEFAULT_RSSI_THRESHOLD, timer })
    }
    const backfillTimer = this.backfillTimers.get(raceRunId)
    if (backfillTimer) {
      clearTimeout(backfillTimer)
      this.backfillTimers.delete(raceRunId)
    }
    console.log(`[Detector] Stopped race ${raceRunId}`)
  }

  #scheduleGunTimeBackfill(raceRunId, gunStartTime, epcMap, startedParticipants, gunBackfillMs) {
    const timerId = setTimeout(async () => {
      this.backfillTimers.delete(raceRunId)
      const race = this.activeRaces.get(raceRunId)
      if (!race) return // race was stopped before timer fired

      // Find participants with an EPC who haven't started yet AND are not currently
      // in the detection zone (inRange). Tags in range will get a proper chip start
      // once they move away and the goneTimer fires — backfilling them now would
      // corrupt gate detection (their first crossing would be treated as finish).
      const missing = []
      for (const [epc, participantId] of epcMap) {
        if (race.startedParticipants.has(participantId)) continue
        // A relay leg k>1 starts at the handover, never at the gun.
        if (race.awaitingHandover.has(participantId)) continue
        // A relay in any order is timed in laps from the gun: no start per runner.
        if (race.freeRelay?.teamOf.has(participantId)) continue
        const key = `${epc}:${raceRunId}`
        if (this.inRange.has(key)) continue
        missing.push(participantId)
      }
      if (!missing.length) return

      // Read check-ins now, not at startRace: last-minute check-ins reach the
      // local DB through checkinSync up to 30 s later, often after the gun.
      const checkedIn = await this.#checkedInIds(missing)
      const notCheckedIn = missing.length - checkedIn.size

      let backfilled = 0
      for (const participantId of missing) {
        if (!checkedIn.has(participantId)) continue
        // Check DB to avoid overwriting a chip start that arrived between in-memory check and now
        const existing = await this.db.query.results.findFirst({
          where: and(eq(results.raceRunId, raceRunId), eq(results.participantId, participantId)),
        })
        if (existing?.startTime) {
          race.startedParticipants.add(participantId)
          continue
        }
        // An operator who marked the runner DNS has seen them not start.
        if (existing?.status === 'dns') continue

        await this.db.insert(results).values({
          raceRunId,
          participantId,
          startTime: gunStartTime,
          status: 'started',
          startTimeSource: 'gun',
          startTimeTrigger: 'auto_backfill',
        }).onConflictDoUpdate({
          target: [results.raceRunId, results.participantId],
          set: { startTime: gunStartTime, status: 'started', startTimeSource: 'gun', startTimeTrigger: 'auto_backfill' },
        })
        race.startedParticipants.add(participantId)
        backfilled++
      }

      console.log(`[Detector] Gun-time backfill for race ${raceRunId}: ${backfilled} participant(s) got gun start time (after ${gunBackfillMs / 1000}s), ${notCheckedIn} skipped as not checked in`)
    }, gunBackfillMs)

    this.backfillTimers.set(raceRunId, timerId)
  }

  processEvent(event) {
    const now = Date.now()

    // Dedup: within DEDUP_WINDOW_MS, skip if not improving on the best RSSI seen
    const win = this.recentWindow.get(event.epc)
    if (win && (now - win.time) < DEDUP_WINDOW_MS) {
      if (event.rssiCdbm <= win.rssi) return
    }
    this.recentWindow.set(event.epc, { rssi: event.rssiCdbm, time: now })

    // Broadcast raw event for live feed
    this.broadcast('rfid:raw', {
      epc: event.epc,
      rssi: event.rssiCdbm,
      antennaPort: event.antennaPort,
      topic: event.topic,
      receivedAt: event.receivedAt,
    })

    for (const [raceRunId, stopped] of this.stoppedRaces) {
      if (now >= stopped.until) { this.stoppedRaces.delete(raceRunId); continue }
      if (stopped.epcs.has(event.epc) && event.rssiCdbm >= stopped.rssiThreshold) this.#persistGateEvent(raceRunId, event)
    }

    for (const [raceRunId, race] of this.activeRaces) {
      const participantId = race.epcToParticipant.get(event.epc)
      if (!participantId) {
        // A baton relay's baton tag: never a participant, audited like any read, closes laps.
        const batonTeamId = race.freeRelay?.batonTeamOf?.get(event.epc)
        if (!batonTeamId) continue
        if (event.rssiCdbm < (race.config.rssiThreshold ?? DEFAULT_RSSI_THRESHOLD)) continue
        this.#persistGateEvent(raceRunId, event)
        if (belowLapBar(race, event)) continue
        this.#trackBatonLap({ event, now, raceRunId, teamId: batonTeamId, race, confirmRssi: confirmRssiOf(race.config) })
        continue
      }

      // Readings weaker than the event's rssi_threshold are far-field noise
      // (high-sensitivity tags read from 20+ m) — not a gate crossing. Skip
      // detection AND the audit insert; sub-threshold reads also must not
      // reset goneTimer, so a runner leaving the gate zone confirms promptly.
      const rssiThreshold = race.config.rssiThreshold ?? DEFAULT_RSSI_THRESHOLD
      if (event.rssiCdbm < rssiThreshold) continue

      // TWO-TIER STRENGTH GATING.
      //
      // rssiThreshold above is a TRACKING floor: it decides whether a read is
      // worth following at all, and must stay permissive or a weak-but-real tag
      // is never seen (at -5000 only 8 of 20 runners were detected at a real
      // start line; at -6500, 19 of 20 were).
      //
      // confirmRssiCdbm is a CROSSING bar: it decides whether a tag actually came
      // close enough to the antenna to have crossed the gate. A permissive floor
      // alone means a tag idling 15 m away — above the floor, never near the gate
      // — accumulates readings, goes quiet, and is recorded as a crossing at a
      // time when the runner was nowhere near the line.
      //
      // One number cannot do both jobs: tag performance spans ~30 dB, so any
      // single value trades missed runners against phantom crossings. Real gate
      // passes peak at -3200…-5000; far-field loiterers top out around -6200.
      //
      // NULL disables the bar entirely.
      const confirmRssi = confirmRssiOf(race.config)

      // Persist raw ping for audit — fire-and-forget, must not block sync detection loop.
      //
      // The finishedParticipants short-circuit used to sit ABOVE this insert, which
      // meant a finish pass recorded exactly ONE gate event: the first read confirms
      // the finish, every later read of the same pass was dropped un-persisted. After
      // the 2026-08-07 race there was therefore no way to tell whether a finish was a
      // solid 20-read crossing or one lucky ping at the noise floor — the single most
      // useful thing to know when tuning a gate. Now post-finish reads keep landing in
      // gate_events for FINISH_AUDIT_WINDOW_MS, long enough to capture the rest of the
      // pass but not the runner standing around chatting for the next half hour (which
      // on a sensitive tag would be thousands of rows per finisher).
      const finished = race.finishedParticipants.has(participantId)
      const auditUntil = race.finishAuditUntil.get(participantId)
      if (!finished || (auditUntil !== undefined && now < auditUntil)) {
        this.#persistGateEvent(raceRunId, event)
      }

      // Finish already confirmed for this runner. Audited above where still in
      // window, but later reads never re-time an existing finish.
      if (finished) continue

      // A relay leg still waiting for its handover: audited above, nothing more.
      if (race.awaitingHandover.has(participantId)) continue

      // Relay in any order: a member's reads never close a lap; they attribute the baton's laps
      // and raise candidates.
      const freeTeamId = race.freeRelay?.teamOf.get(participantId)
      if (freeTeamId) {
        if (belowLapBar(race, event)) continue
        this.#trackRunnerInBatonRace({ event, raceRunId, participantId, teamId: freeTeamId, race })
        continue
      }

      const key = `${event.epc}:${raceRunId}`

      const rfidMode        = race.config.rfidMode
      const rfidTopicFinish = race.config.rfidTopicFinish
      const goneWindowMs    = (race.config.goneWindowSeconds ?? 3) * 1000
      const minFinishMs     = (race.config.minFinishSeconds ?? DEFAULT_MIN_FINISH_SECONDS) * 1000

      const isFinishRead = rfidMode === 'separate'
        ? event.topic === rfidTopicFinish
        : race.startedParticipants.has(participantId)

      if (isFinishRead) {
        // Ghost-read guard: ignore finish reads too soon after the gun
        // (runners near the start line right after the start).
        const anchor = race.legStart.get(participantId) ?? race.gunStartTime
        if (anchor && (new Date(event.receivedAt) - anchor) < minFinishMs) continue
        this.#trackFinishPass({ event, now, raceRunId, participantId, race, confirmRssi, rfidMode, rfidTopicFinish })
        continue
      }

      // START is exit-triggered: track presence, confirm at peak after silence
      const tag = this.inRange.get(key)

      const doConfirm = (t) => {
        clearTimeout(t.goneTimer)
        this.inRange.delete(key)
        // The tag went quiet, but if its PEAK never cleared the crossing bar it
        // was never at the gate — drop it instead of recording a start at a time
        // the runner wasn't there. A start-less runner is then picked up by
        // gun-time backfill (or manual assignment), which is a far better outcome
        // than a confidently wrong chip time corrupting their net result.
        if (confirmRssi !== null && t.peakRssi < confirmRssi) {
          console.log(`[Detector] Discarding far-field presence for ${event.epc} in race ${raceRunId} — peak ${t.peakRssi} never reached confirm bar ${confirmRssi}`)
          return
        }
        this.#confirmCrossing({
          raceRunId,
          participantId,
          peakRssi: t.peakRssi,
          peakTime: t.peakTime,
          antennaPort: t.antennaPort,
          topic: t.topic,
          rfidMode,
          rfidTopicFinish,
          race,
        })
      }

      const armGoneTimer = (t) => {
        clearTimeout(t.goneTimer)
        t.goneTimer = setTimeout(() => {
          const current = this.inRange.get(key)
          if (!current) return
          doConfirm(current)
        }, goneWindowMs)
      }

      if (!tag) {
        // First reading: create entry, arm gone timer
        const newTag = {
          epc:         event.epc,
          raceRunId,
          firstAt:     now,
          peakRssi:    event.rssiCdbm,
          peakTime:    new Date(event.receivedAt),
          antennaPort: event.antennaPort,
          topic:       event.topic,
          goneTimer:   null,
        }
        armGoneTimer(newTag)
        this.inRange.set(key, newTag)

      } else {
        // Tag still in range: update peak if improved, reset gone timer
        if (event.rssiCdbm > tag.peakRssi) {
          tag.peakRssi    = event.rssiCdbm
          tag.peakTime    = new Date(event.receivedAt)
          tag.antennaPort = event.antennaPort
          tag.topic       = event.topic
        }
        armGoneTimer(tag)
      }
    }
  }

  // One finish pass of one tag, timed at its peak. It closes finishQuietMs after
  // its last new peak, or finishMaxPassMs after its first read, whichever comes
  // first. Nothing is marked finished until the pass closes, so a pass rejected
  // by the crossing bar leaves the runner free to finish later.
  #trackFinishPass({ event, now, raceRunId, participantId, race, confirmRssi, rfidMode, rfidTopicFinish }) {
    const key = `${event.epc}:${raceRunId}:finish`

    const close = () => {
      const pass = this.inRange.get(key)
      if (!pass) return
      clearTimeout(pass.goneTimer)
      this.inRange.delete(key)
      if (race.finishedParticipants.has(participantId)) return
      if (confirmRssi !== null && pass.peakRssi < confirmRssi) {
        console.log(`[Detector] Discarding finish pass for ${event.epc} in race ${raceRunId}: peak ${pass.peakRssi} never reached confirm bar ${confirmRssi}`)
        return
      }
      // Mark finished synchronously BEFORE the async confirm, so reads arriving
      // during the DB round trip cannot open a second pass.
      race.finishedParticipants.add(participantId)
      // Keep auditing this tag for a short window so the tail of the pass lands
      // in gate_events too.
      race.finishAuditUntil.set(participantId, Date.now() + FINISH_AUDIT_WINDOW_MS)
      this.#confirmCrossing({
        raceRunId,
        participantId,
        peakRssi: pass.peakRssi,
        peakTime: pass.peakTime,
        antennaPort: pass.antennaPort,
        topic: pass.topic,
        rfidMode,
        rfidTopicFinish,
        race,
      })
    }

    let pass = this.inRange.get(key)
    if (pass && (now - pass.firstAt >= this.finishMaxPassMs || now - pass.peakAt >= this.finishQuietMs)) {
      // The timer is due but has not run yet: this read is after the pass.
      close()
      return
    }
    if (!pass) {
      pass = { epc: event.epc, raceRunId, firstAt: now, peakAt: now, peakRssi: -Infinity, peakTime: null, antennaPort: null, topic: null, goneTimer: null }
      this.inRange.set(key, pass)
    }
    if (event.rssiCdbm > pass.peakRssi) {
      pass.peakRssi    = event.rssiCdbm
      pass.peakTime    = new Date(event.receivedAt)
      pass.antennaPort = event.antennaPort
      pass.topic       = event.topic
      pass.peakAt      = now
      clearTimeout(pass.goneTimer)
      const untilCap = this.finishMaxPassMs - (now - pass.firstAt)
      pass.goneTimer = setTimeout(close, Math.min(this.finishQuietMs, untilCap))
    }
  }

  async #confirmCrossing({ raceRunId, participantId, peakRssi, peakTime, antennaPort, topic, rfidMode, rfidTopicFinish, race }) {
    try {
      const db = this.db

      // A DNS runner did not start, so a read of their tag (a handed-back bib in a
      // box near the gate) is neither a start nor a finish. Undo the optimistic
      // finish mark so the tag counts again if the operator changes the DNS.
      const current = await db.query.results.findFirst({
        where: and(eq(results.raceRunId, raceRunId), eq(results.participantId, participantId)),
      })
      if (current?.status === 'dns') {
        race?.finishedParticipants.delete(participantId)
        race?.finishAuditUntil.delete(participantId)
        console.log(`[Detector] Ignoring crossing for ${participantId} in race ${raceRunId}: marked DNS`)
        return
      }

      // Determine gate
      let gate
      if (rfidMode === 'separate') {
        gate = topic === rfidTopicFinish ? 'finish' : 'start'
      } else {
        // Single-reader: check in-memory startedParticipants first (fast path),
        // fall back to DB for races restored after a restart
        if (race && race.startedParticipants.has(participantId)) {
          gate = 'finish'
        } else {
          gate = current?.startTime ? 'finish' : 'start'
        }
      }

      // Guard: ignore finish crossings too soon after race start (ghost reads from
      // tags still near the antenna right after the gun). Per-event configurable.
      const anchor = race?.legStart.get(participantId) ?? race?.gunStartTime
      if (gate === 'finish' && anchor) {
        const minFinishMs = (race.config?.minFinishSeconds ?? DEFAULT_MIN_FINISH_SECONDS) * 1000
        const elapsed = peakTime - anchor
        if (elapsed < minFinishMs) {
          // Roll back the optimistic finished mark so the real crossing still counts
          race.finishedParticipants.delete(participantId)
          race.finishAuditUntil.delete(participantId)
          console.log(`[Detector] Ignoring finish crossing for ${participantId} — only ${Math.round(elapsed / 1000)}s since race start (min ${minFinishMs / 1000}s)`)
          return
        }
      }

      // Count existing crossings
      const [{ count }] = await db
        .select({ count: sql`count(*)` })
        .from(gateCrossings)
        .where(and(eq(gateCrossings.raceRunId, raceRunId), eq(gateCrossings.participantId, participantId)))

      const crossingNumber = Number(count) + 1

      const [crossing] = await db.insert(gateCrossings).values({
        raceRunId,
        participantId,
        gate,
        crossingNumber,
        confirmedAt: peakTime,
        peakRssiCdbm: peakRssi,
        antennaPort,
      }).returning()

      if (gate === 'start') {
        await db.insert(results).values({
          raceRunId,
          participantId,
          startTime: peakTime,
          status: 'started',
          startCrossingId: crossing.id,
          startTimeSource: 'chip',
        }).onConflictDoUpdate({
          target: [results.raceRunId, results.participantId],
          set: { startTime: peakTime, status: 'started', startCrossingId: crossing.id, startTimeSource: 'chip' },
        })
        if (race) race.startedParticipants.add(participantId)

      } else {
        const existing = await db.query.results.findFirst({
          where: and(eq(results.raceRunId, raceRunId), eq(results.participantId, participantId)),
        })
        const durationMs = existing?.startTime ? peakTime - new Date(existing.startTime) : null
        const gunDurationMs = race?.gunStartTime ? peakTime - race.gunStartTime : null
        const noChipStart = !existing?.startTime
        // When auto-backfill is disabled we never credit a start-less runner with gun time,
        // not even here at the finish read: record the raw finish but leave start + both
        // durations empty so an operator resolves it via manual backfill. Runners with a
        // real chip start are unaffected — they keep their netto (durationMs) and brutto
        // (gunDurationMs) times exactly as before.
        // The same holds for a runner who never checked in: they may not start, so
        // they are never credited with gun time either.
        const backfillGun = noChipStart && race?.config?.gunBackfillEnabled !== false
          && (await this.#checkedInIds([participantId])).has(participantId)

        // Build the set fields (never include raceRunId/participantId — those are the conflict target)
        const setFields = {
          finishTime: peakTime,
          durationMs: noChipStart ? (backfillGun ? gunDurationMs : null) : durationMs,
          gunDurationMs: noChipStart && !backfillGun ? null : gunDurationMs,
          // A disqualification is a decision, so a chip read never undoes it.
          status: existing?.status === 'dsq' ? 'dsq' : 'finished',
          finishCrossingId: crossing.id,
          ...(backfillGun && {
            startTime: race.gunStartTime,
            startTimeSource: 'gun',
            startTimeTrigger: 'finish_crossing',
          }),
        }

        await db.insert(results).values({
          raceRunId,
          participantId,
          ...setFields,
        }).onConflictDoUpdate({
          target: [results.raceRunId, results.participantId],
          set: setFields,
        })

        await this.#recalcPositions(raceRunId)

        if (noChipStart && race) {
          race.startedParticipants.add(participantId)
        }
        if (race) race.finishedParticipants.add(participantId)
        if (race?.relay) await this.#handover(race, raceRunId, participantId, peakTime)
      }

      this.broadcast('rfid:crossing', {
        raceRunId,
        participantId,
        gate,
        crossingNumber,
        confirmedAt: peakTime,
        peakRssiCdbm: peakRssi,
      })

      const updatedResult = await db.query.results.findFirst({
        where: and(eq(results.raceRunId, raceRunId), eq(results.participantId, participantId)),
      })
      if (updatedResult) this.broadcast('result:update', updatedResult)

      console.log(`[Detector] Crossing confirmed: participant=${participantId} gate=${gate} peakRssi=${peakRssi} at=${peakTime.toISOString()}`)
    } catch (err) {
      console.error('[Detector] Error confirming crossing:', err)
    }
  }

  // Raw read for audit: fire-and-forget, must not block the detection loop.
  #persistGateEvent(raceRunId, event) {
    this.db.insert(gateEvents).values({
      raceRunId,
      epc:         event.epc,
      antennaPort: event.antennaPort,
      rssiCdbm:    event.rssiCdbm,
      frequency:   event.frequency ?? null,
      topic:       event.topic,
      receivedAt:  new Date(event.receivedAt),
      raw:         event.raw,
    }).catch(err => console.error('[Detector] Failed to persist gate event:', err))
  }

  // Relay in any order: a team lap is a pass of the team's baton tag. A pass opens only when the
  // baton comes in after the event's arrival silence (from the course, not lying at the gate). It
  // closes when the baton has been silent for the event's gone window (it has left the antenna's
  // range, like a start pass; at least batonGoneMinMs), never later than batonPassMaxMs after its
  // first read, and never before attributionAfterMs after its first read (the arrival window
  // must be complete). The lap is timed at the pass's strongest read; min lap, time limit and lap
  // count are decided on that time. Its runner is the member strongly heard when the baton left
  // the previous handover and at this one, and not during the lap (lapRunner), preferring the
  // member who left with the baton; a tie gets its runner once the next handover shows who left.
  // Meetings at the line whose decision came due while the pass was open are decided when it
  // closes, against the lap it made.
  //
  // It used to close like a finish pass, 2 s after its last new peak: on 2026-11-22 a baton
  // carried in slowly was first heard at -7700 and its pass closed 10 s before its -4700 peak.
  #trackBatonLap({ event, now, raceRunId, teamId, race, confirmRssi }) {
    const fr = race.freeRelay
    const team = fr.teams.get(teamId)
    const key = `${event.epc}:${raceRunId}:baton`
    const at = new Date(event.receivedAt)
    const prevSeen = fr.lastSeen.get(event.epc)
    fr.lastSeen.set(event.epc, at.getTime())
    if (team.done) return
    const { attributionBeforeMs, attributionAfterMs, batonGoneMinMs, batonPassMaxMs, departureWindowMs } = this.batonWindows
    const goneWindowMs = Math.max((race.config.goneWindowSeconds ?? 3) * 1000, batonGoneMinMs)

    // Who leaves with the baton: once it has been unheard for the gone window (and its open pass,
    // if any, has closed), the member whose last strong read came with the baton's last read.
    // That member is expected to bring it back (lapRunner's `expected`), and a lap that closed
    // tied gets the other tied member as its runner (narrowTie). At the gun this is the runner who
    // starts. Only a presence that began at the gun or counted a lap decides it: a baton heard for
    // a moment out on the course, or back too soon to count, leaves with nobody new.
    const presence = fr.presence.get(event.epc)
      ?? { lastMs: 0, timer: null, decides: prevSeen === fr.gunStartTime.getTime() && at.getTime() - prevSeen < goneWindowMs }
    presence.lastMs = at.getTime()
    clearTimeout(presence.timer)
    const left = () => {
      if (this.activeRaces.get(raceRunId) !== race) return
      const open = this.inRange.get(key)
      if (open && Date.now() < open.dueAt) {
        presence.timer = setTimeout(left, open.dueAt - Date.now())
        return
      }
      if (open) open.closeLap()
      fr.presence.delete(event.epc)
      if (!presence.decides) return
      const handover = fr.handover.get(teamId)
      if (handover && handover.departMs === null) handover.departMs = presence.lastMs
      const members = fr.membersOf.get(teamId) ?? []
      const lastStrong = new Map(members.map(id => [id, { lastSeen: lastStrongMs(fr.strong, id) ?? -Infinity }]))
      const opts = { arrivedId: fr.lastCredited.get(teamId) ?? null, windowMs: departureWindowMs }
      // A runner leaving with the baton fades out of the strong reads first; on a short loop
      // (2026-11-27) nobody's last strong read came with the baton's, and their last read did.
      const carrier = departingCarrier(lastStrong, members, presence.lastMs, opts)
        ?? departingCarrier(fr.lastHeard, members, presence.lastMs, opts)
      fr.lastCredited.delete(teamId)
      fr.expectedCarrier.set(teamId, carrier)
      this.#resolveTie(raceRunId, race, teamId, carrier)
    }
    presence.timer = setTimeout(left, goneWindowMs)
    fr.presence.set(event.epc, presence)

    const close = () => {
      const pass = this.inRange.get(key)
      if (!pass) return
      clearTimeout(pass.goneTimer)
      this.inRange.delete(key)
      const lap = closeLap(pass)
      const deferred = this.#hasOpenBatonPass(raceRunId, teamId) ? [] : (fr.deferred.get(teamId) ?? [])
      if (!deferred.length) return lap
      fr.deferred.delete(teamId)
      return Promise.all([lap, ...deferred.map(fn => fn())])
    }

    const closeLap = (pass) => {
      if (confirmRssi !== null && pass.peakRssi < confirmRssi) return
      if (team.done || pass.peakTime - team.lastBoundary < fr.minLapMs) return
      // A lap closed after the time limit does not count (the race is over for this team).
      if (fr.timeLimitMs !== null && pass.peakTime - fr.gunStartTime > fr.timeLimitMs) {
        team.done = true
        console.log(`[Detector] Team ${teamId} in race ${raceRunId}: lap after the time limit not counted`)
        return
      }
      const lapMs = pass.peakTime - team.lastBoundary
      team.laps += 1
      team.lastBoundary = pass.peakTime
      if (team.laps >= team.target) team.done = true
      team.lapTimes.push(pass.peakTime.getTime())
      const { runner, tied } = this.#lapRunner(fr, teamId, {
        fromMs: pass.firstReadMs - attributionBeforeMs, toMs: Math.max(Date.now(), pass.firstReadMs + attributionAfterMs),
      }, pass.firstReadMs)
      // The tied previous lap: its runner is not the one who ran this lap.
      this.#resolveTie(raceRunId, race, teamId, runner)
      const id = randomUUID()
      fr.lastCredited.set(teamId, runner)
      fr.lastRunner.set(teamId, runner)
      fr.handover.set(teamId, { firstReadMs: pass.firstReadMs, departMs: null, atMs: pass.peakTime.getTime() })
      const counted = fr.presence.get(pass.epc)
      if (counted) counted.decides = true
      const written = this.#recordLap({ id, raceRunId, teamId, lapNumber: team.laps, participantId: runner, closedAt: pass.peakTime, lapMs, peakRssi: pass.peakRssi, source: 'baton' })
      // The tie fix waits for this INSERT: on a pooled driver its UPDATE could otherwise run
      // first, on another connection, and match no row.
      if (runner === null && tied.length > 1) fr.tiedLap.set(teamId, { id, tied, written })
      else fr.tiedLap.delete(teamId)
      return written
    }

    let pass = this.inRange.get(key)
    // The timer is due but has not run yet: the pass is over. This read may open the next one.
    if (pass && now >= pass.dueAt) {
      close()
      pass = null
    }
    if (!pass) {
      const arrived = prevSeen === undefined || at.getTime() - prevSeen >= fr.arrivalSilenceMs
      if (!arrived) return
      pass = {
        epc: event.epc, raceRunId, batonTeamId: teamId, firstAt: now, firstReadMs: at.getTime(), dueAt: now,
        peakRssi: -Infinity, peakTime: null, antennaPort: null, topic: null, goneTimer: null, closeLap: close,
      }
      this.inRange.set(key, pass)
    }
    if (event.rssiCdbm > pass.peakRssi) {
      pass.peakRssi = event.rssiCdbm
      pass.peakTime = at
      pass.antennaPort = event.antennaPort
      pass.topic = event.topic
    }
    pass.dueAt = Math.min(pass.firstAt + batonPassMaxMs, Math.max(now + goneWindowMs, pass.firstAt + attributionAfterMs))
    clearTimeout(pass.goneTimer)
    pass.goneTimer = setTimeout(close, Math.max(0, pass.dueAt - now))
  }

  // The runner of the team's lap that arrived at `arrivalMs` (lapRunner): strongly heard at the
  // handover the lap started from, strongly heard in `arrival`, not strongly heard in between.
  #lapRunner(fr, teamId, arrival, arrivalMs) {
    const { departureBeforeMs, departureAfterMs, lapQuietAfterMs, lapQuietBeforeMs, attributionBeforeMs, attributionAfterMs, attributionTieMs } = this.batonWindows
    const handover = fr.handover.get(teamId)
    const departMs = handover.departMs ?? handover.firstReadMs
    const members = fr.membersOf.get(teamId) ?? []
    const quiet = { fromMs: departMs + lapQuietAfterMs, toMs: arrivalMs - lapQuietBeforeMs }
    const expected = fr.expectedCarrier.get(teamId) ?? null
    const found = lapRunner(fr.strong, members, {
      departure: handover.departMs === null || handover.atGun ? null : { fromMs: handover.firstReadMs - departureBeforeMs, toMs: handover.departMs + departureAfterMs },
      arrival,
      quiet,
      previous: fr.lastRunner.get(teamId) ?? null,
      expected,
    })
    // A lap too short to hold a quiet stretch (a loop of under half a minute: 2026-11-27) cannot
    // tell the runner from a teammate who waited at the line. There the member whose burst from
    // the course began closest to the baton's first read is the runner (attributeLap).
    if (found.runner !== null || quiet.toMs - quiet.fromMs >= this.batonWindows.shortLapQuietMs) return found
    const runner = attributeLap(fr.burstHistory, found.tied.length ? found.tied : members, arrivalMs, {
      beforeMs: attributionBeforeMs, afterMs: attributionAfterMs, tieMs: attributionTieMs, expected,
    })
    return { runner, tied: found.tied }
  }

  // The team's last baton lap closed tied: `nextRunner` left with the baton after it (or ran the
  // next lap), so the lap is the other tied member's when exactly one is left. The row is updated
  // only while nobody has assigned or reviewed it; it syncs like any edit.
  #resolveTie(raceRunId, race, teamId, nextRunner) {
    const fr = race.freeRelay
    const tie = fr.tiedLap.get(teamId)
    if (!tie) return
    const runner = narrowTie(tie.tied, nextRunner)
    if (runner === null) return
    fr.tiedLap.delete(teamId)
    const handover = fr.handover.get(teamId)
    Promise.resolve(tie.written)
      .then(() => this.db.update(teamLaps).set({ participantId: runner })
        .where(and(eq(teamLaps.id, tie.id), isNull(teamLaps.participantId), isNull(teamLaps.reviewedAt), isNull(teamLaps.deletedAt)))
        .returning({ id: teamLaps.id }))
      .then((changed) => {
        // An operator assigned or reviewed it meanwhile, or the INSERT failed: nothing changed.
        if (!changed?.length) return
        // Still the team's last lap (no lap, candidate or correction since): its runner is known now.
        if (handover && fr.handover.get(teamId) === handover && fr.lastRunner.get(teamId) === null) fr.lastRunner.set(teamId, runner)
        this.broadcast('team:lap', { id: tie.id, raceRunId, teamId, participantId: runner, corrected: true })
        console.log(`[Detector] Lap ${tie.id} of team ${teamId} in race ${raceRunId}: runner ${runner} (after the next handover)`)
      })
      .catch(err => console.error('[Detector] Failed to set the runner of a tied lap:', err))
  }

  // Baton relay: a runner's read never closes a lap. A strong read (STRONG_READ_CDBM) puts the
  // runner at the line, which is what attribution reads. Two members strongly heard within the
  // meeting window, one of them right under the antenna (MEETING_CLOSE_CDBM) and one of them just
  // back from the course (arrivedFresh), met at the line: a handover, or a lap that came in
  // without the baton. That meeting is decided once the missed-lap window after it has passed
  // (#decideMeeting); while one is open, later meetings join it.
  #trackRunnerInBatonRace({ event, raceRunId, participantId, teamId, race }) {
    const fr = race.freeRelay
    const atMs = new Date(event.receivedAt).getTime()
    fr.lastHeard.set(participantId, { lastSeen: Math.max(atMs, fr.lastHeard.get(participantId)?.lastSeen ?? -Infinity) })
    const burst = noteRead(fr.bursts, participantId, atMs, event.rssiCdbm, fr.arrivalSilenceMs, this.batonWindows.burstGapMs)
    rememberBurst(fr.burstHistory, participantId, burst, atMs)
    if (event.rssiCdbm < STRONG_READ_CDBM) return
    noteStrongRead(fr.strong, participantId, atMs, { gapMs: this.batonWindows.strongSegmentGapMs })
    const { meetingWindowMs, missedLapWindowMs, freshWithinMs } = this.batonWindows
    const recent = (fr.recentStrong.get(participantId) ?? []).filter(([t]) => t >= atMs - meetingWindowMs)
    recent.push([atMs, event.rssiCdbm])
    fr.recentStrong.set(participantId, recent)
    if (fr.meeting.has(teamId)) return
    // One meeting per window: two members standing at the line keep meeting.
    if (atMs - (fr.lastMeetingMs.get(teamId) ?? -Infinity) <= missedLapWindowMs) return
    const best = id => Math.max(-Infinity, ...(fr.recentStrong.get(id) ?? []).filter(([t]) => t >= atMs - meetingWindowMs).map(([, r]) => r))
    const fresh = id => arrivedFresh(fr.strong, id, atMs, fr.arrivalSilenceMs, freshWithinMs)
    const mine = best(participantId)
    const met = (fr.membersOf.get(teamId) ?? []).some(id => {
      if (id === participantId) return false
      const theirs = best(id)
      return theirs > -Infinity && Math.max(mine, theirs) >= MEETING_CLOSE_CDBM && (fresh(participantId) || fresh(id))
    })
    if (!met) return
    fr.lastMeetingMs.set(teamId, atMs)
    const timer = setTimeout(() => {
      if (this.activeRaces.get(raceRunId) !== race) return
      this.#decideMeeting({ raceRunId, race, teamId })
    }, missedLapWindowMs + 1000)
    fr.meeting.set(teamId, { atMs, rssi: event.rssiCdbm, timer })
  }

  // Whether a baton pass of the team is open in this race.
  #hasOpenBatonPass(raceRunId, teamId) {
    for (const p of this.inRange.values()) {
      if (p.raceRunId === raceRunId && p.batonTeamId === teamId) return true
    }
    return false
  }

  // Decides the team's open meeting at the line: a candidate lap when no counted lap of the team
  // is near it and the team has been out long enough (isMissedLap). While a baton pass of the team
  // is open, the lap it will make is not known yet, so the decision waits for that pass to close.
  // Returns the write's promise, or undefined when nothing is written.
  #decideMeeting({ raceRunId, race, teamId }) {
    const fr = race.freeRelay
    const m = fr.meeting.get(teamId)
    if (!m) return
    const team = fr.teams.get(teamId)
    if (this.#hasOpenBatonPass(raceRunId, teamId)) {
      if (!fr.deferred.has(teamId)) fr.deferred.set(teamId, [])
      fr.deferred.get(teamId).push(() => this.#decideMeeting({ raceRunId, race, teamId }))
      return
    }
    fr.meeting.delete(teamId)
    clearTimeout(m.timer)
    if (!team || team.done) return
    const lastCandidate = fr.lastCandidateMs.get(teamId)
    const missed = isMissedLap({
      atMs: m.atMs,
      gunMs: fr.gunStartTime.getTime(),
      lapTimesMs: team.lapTimes,
      lastCandidateMs: lastCandidate ?? null,
      minLapMs: fr.minLapMs,
      windowMs: this.batonWindows.missedLapWindowMs,
    })
    if (!missed) return
    fr.lastCandidateMs.set(teamId, m.atMs)
    const { runner } = this.#lapRunner(fr, teamId, {
      fromMs: m.atMs - this.batonWindows.attributionBeforeMs, toMs: m.atMs + this.batonWindows.attributionAfterMs,
    }, m.atMs)
    // The next lap most likely starts from this meeting, not from the baton's last pass: attribute
    // it from here, with no known departure (a rejected candidate costs little: its runner is
    // only left out of the next lap when somebody else qualifies).
    const handover = fr.handover.get(teamId)
    fr.handover.set(teamId, { firstReadMs: m.atMs, departMs: null, atMs: handover.atMs })
    fr.lastRunner.set(teamId, runner)
    fr.expectedCarrier.delete(teamId)
    fr.tiedLap.delete(teamId)
    const closedAt = new Date(m.atMs)
    return this.#recordLap({
      raceRunId, teamId, lapNumber: null, participantId: runner, closedAt,
      lapMs: closedAt - team.lastBoundary, peakRssi: m.rssi, source: 'chip', status: 'candidate',
    })
  }

  async #recordLap({ id = randomUUID(), raceRunId, teamId, lapNumber, participantId, closedAt, lapMs, peakRssi, source, status = 'counted' }) {
    try {
      const row = { id, raceRunId, teamId, participantId, closedAt, peakRssiCdbm: peakRssi, source, status }
      await this.db.insert(teamLaps).values(row)
      this.broadcast('team:lap', { ...row, lapNumber, lapMs })
      const what = status === 'candidate' ? 'Candidate lap' : `Lap ${lapNumber}`
      console.log(`[Detector] ${what} of team ${teamId} in race ${raceRunId}: ${participantId ?? 'no runner'} (${source}), ${Math.round(lapMs / 1000)} s`)
    } catch (err) {
      console.error('[Detector] Failed to record a team lap:', err)
    }
  }

  /**
   * A baton was assigned, changed or removed: replace the baton map of every active relay-in-any-
   * order race of the event. `batons` is the event's full list ([{ teamId, epc }], epc null = no baton).
   */
  reloadBatons(eventId, batons) {
    for (const [raceRunId, race] of this.activeRaces) {
      const fr = race.freeRelay
      if (!fr || race.eventId !== eventId) continue
      const next = batonTeamMap(batons, fr.teams)
      // A tag assigned mid-race is usually scanned at the gate antenna to assign it. Treat it as
      // seen now, so it must be silent for the arrival silence (out on the course) before its
      // reads can close a lap. A tag that was already this race's baton keeps its state.
      const now = Date.now()
      for (const epc of next.keys()) {
        if (!fr.batonTeamOf.has(epc)) fr.lastSeen.set(epc, now)
      }
      fr.batonTeamOf = next
      console.log(`[Detector] Baton relay race ${raceRunId}: ${fr.batonTeamOf.size} baton(s) after a change`)
    }
  }

  /**
   * An operator corrected a relay-in-any-order lap: re-read the run's laps so the next lap is
   * numbered and timed from the corrected state. A no-op for a run that is not active here.
   */
  async reloadTeamLaps(raceRunId) {
    const race = this.activeRaces.get(raceRunId)
    if (!race?.freeRelay) return
    const laps = await this.db.select().from(teamLaps).where(eq(teamLaps.raceRunId, raceRunId))
    applyLaps(race.freeRelay.teams, laps, race.freeRelay.gunStartTime)
    if (race.freeRelay.handover) followLaps(race.freeRelay, laps)
  }

  // Relay: the finish of one leg is the start of the next. The next leg's start is the
  // previous leg's peak, so its netto (duration_ms) is exactly its leg time.
  async #handover(race, raceRunId, participantId, at) {
    const next = race.relay.nextLeg.get(participantId)
    if (!next || !race.awaitingHandover.has(next)) return
    race.awaitingHandover.delete(next)
    const existing = await this.db.query.results.findFirst({
      where: and(eq(results.raceRunId, raceRunId), eq(results.participantId, next)),
    })
    // An operator's DNS on the next leg stands: the team is out, nobody runs that leg.
    if (existing?.status === 'dns') return
    if (existing?.startTime) {
      race.startedParticipants.add(next)
      race.legStart.set(next, new Date(existing.startTime))
      return
    }
    const set = {
      startTime: at,
      status: existing?.status === 'dsq' ? 'dsq' : 'started',
      startTimeSource: 'handover',
      startTimeTrigger: 'relay',
    }
    await this.db.insert(results).values({ raceRunId, participantId: next, ...set })
      .onConflictDoUpdate({ target: [results.raceRunId, results.participantId], set })
    race.startedParticipants.add(next)
    race.legStart.set(next, at)
    const updated = await this.db.query.results.findFirst({
      where: and(eq(results.raceRunId, raceRunId), eq(results.participantId, next)),
    })
    if (updated) this.broadcast('result:update', updated)
    console.log(`[Detector] Relay handover in race ${raceRunId}: ${participantId} → ${next} at ${at.toISOString()}`)
  }

  /** @returns {Promise<Set<string>>} the ids among `participantIds` with a check-in */
  async #checkedInIds(participantIds) {
    if (!participantIds.length) return new Set()
    const rows = await this.db
      .select({ participantId: checkins.participantId })
      .from(checkins)
      .where(and(inArray(checkins.participantId, participantIds), isNotNull(checkins.checkedInAt)))
    return new Set(rows.map(r => r.participantId))
  }

  async #recalcPositions(raceRunId) {
    await recalcPositions(this.db, raceRunId)
  }

}

// A missing value means the default, which is no bar.
// Relay in any order: a read weaker than the event's lap threshold (`lap_rssi_cdbm`, NULL = off)
// is stored in gate_events and broadcast like any read, and otherwise ignored by the lap logic: it
// neither breaks a baton's or a runner's arrival silence nor joins a pass or a burst. A runner
// leaving with the baton is read for a few metres at -75 to -81 dBm, and on 2026-11-27 those reads
// broke the baton's arrival silence, so 7 of 37 laps were never counted
// (test/crossingDetectorBatonReplay1127.test.js).
function belowLapBar(race, event) {
  const bar = race.config.lapRssiCdbm
  return bar != null && event.rssiCdbm < bar
}

function confirmRssiOf(config) {
  if (!config || config.confirmRssiCdbm === undefined) return DEFAULT_CONFIRM_RSSI
  return config.confirmRssiCdbm
}

/**
 * Leg chains of a relay start list: participants sharing `teamId`, ordered by `teamLeg`.
 * A team whose legs are missing or repeated gets no chain (its members are timed as
 * individuals) and a warning, because guessing the order would hand one runner's start to
 * another.
 * @returns {{ nextLeg: Map<string,string>, prevLeg: Map<string,string>, warnings: string[] }}
 */
export function buildRelayChains(participantList) {
  const teams = new Map()
  for (const p of participantList) {
    if (!p.teamId) continue
    if (!teams.has(p.teamId)) teams.set(p.teamId, [])
    teams.get(p.teamId).push(p)
  }
  const nextLeg = new Map()
  const prevLeg = new Map()
  const warnings = []
  for (const [teamId, members] of teams) {
    const legs = members.map(m => m.teamLeg)
    if (legs.some(l => l == null) || new Set(legs).size !== legs.length) {
      warnings.push(`team ${teamId} has missing or repeated legs (${legs.join(', ')}); timed as individuals`)
      continue
    }
    const ordered = [...members].sort((a, b) => a.teamLeg - b.teamLeg)
    for (let i = 1; i < ordered.length; i++) {
      nextLeg.set(ordered[i - 1].id, ordered[i].id)
      prevLeg.set(ordered[i].id, ordered[i - 1].id)
    }
  }
  return { nextLeg, prevLeg, warnings }
}

/**
 * Team state of a relay in any order: which team each member is in, how far it got (from
 * recorded `laps`), and when it stops: after `lapCount` laps, or at `timeLimitMs` after the gun,
 * or never (both null: as many laps as it can until the operator stops the race).
 */
export function buildFreeRelay(participantList, laps, { gunStartTime, lapCount, minLapMs, timeLimitMs = null, arrivalSilenceMs = LAP_ARRIVAL_SILENCE_MS }) {
  const teamOf = new Map()
  const size = new Map()
  for (const p of participantList) {
    if (!p.teamId) continue
    teamOf.set(p.id, p.teamId)
    size.set(p.teamId, (size.get(p.teamId) ?? 0) + 1)
  }
  const teams = new Map()
  for (const [teamId, n] of size) {
    teams.set(teamId, { target: lapCount ?? Infinity, laps: 0, lastBoundary: gunStartTime, done: false })
  }
  applyLaps(teams, laps, gunStartTime)
  return { teamOf, teams, lastSeen: new Map(), minLapMs, timeLimitMs, gunStartTime, arrivalSilenceMs }
}

// Baton relay: the operator's laps as attribution sees them. A counted lap later than the handover
// the detector knows (added by hand, an approved candidate, or restored after a restart) becomes
// the handover the next lap starts from, with its runner as the previous runner and no known
// departure. A runner the operator set on the lap the detector knows replaces its own.
function followLaps(fr, laps) {
  const latest = new Map()
  for (const lap of laps) {
    if (lap.deletedAt || lap.status === 'candidate') continue
    const prev = latest.get(lap.teamId)
    if (!prev || new Date(lap.closedAt) > new Date(prev.closedAt)) latest.set(lap.teamId, lap)
  }
  for (const [teamId, lap] of latest) {
    const handover = fr.handover.get(teamId)
    if (!handover) continue
    const atMs = new Date(lap.closedAt).getTime()
    if (atMs > handover.atMs) {
      fr.handover.set(teamId, { firstReadMs: atMs, departMs: null, atMs })
      fr.lastRunner.set(teamId, lap.participantId ?? null)
      fr.tiedLap.delete(teamId)
      fr.expectedCarrier.delete(teamId)
    } else if (atMs === handover.atMs && lap.participantId) {
      fr.lastRunner.set(teamId, lap.participantId)
      if (fr.tiedLap.get(teamId)?.id === lap.id) fr.tiedLap.delete(teamId)
    }
  }
}

// Each team's lap count, last lap and lap times from its counted laps (not deleted, not a
// candidate waiting for the operator).
function applyLaps(teams, laps, gunStartTime) {
  for (const t of teams.values()) { t.laps = 0; t.lastBoundary = gunStartTime; t.lapTimes = [] }
  for (const lap of laps) {
    if (lap.deletedAt || lap.status === 'candidate') continue
    const t = teams.get(lap.teamId)
    if (!t) continue
    t.laps += 1
    const at = new Date(lap.closedAt)
    if (at > t.lastBoundary) t.lastBoundary = at
    // Baton relay: a meeting at the line near any counted lap (baton, added by hand, an approved
    // candidate) is no candidate (isMissedLap).
    t.lapTimes.push(at.getTime())
  }
  for (const t of teams.values()) t.done = t.laps >= t.target
}
