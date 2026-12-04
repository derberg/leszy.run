// Relay baton helpers shared by the Zespoły tab and RaceControl.

/**
 * Team ids whose baton tag is also a runner's tag in the event (case-insensitive). The host
 * refuses that pairing, but tags reach a host through sync too.
 * @param {Array<{teamId: string, epc: string|null}>} batons
 * @param {Array<{rfidEpc?: string|null}>} participants
 * @returns {Set<string>}
 */
export function batonTagClashes(batons, participants) {
  const runnerTags = new Set(participants.filter(p => p.rfidEpc).map(p => p.rfidEpc.trim().toUpperCase()))
  return new Set(batons.filter(b => b.epc && runnerTags.has(b.epc.trim().toUpperCase())).map(b => b.teamId))
}

/**
 * Tags already held in the event, by a runner or a team's baton, upper-cased. The RFID assign
 * dialog hides them: at the gate the reader hears every chip around the desk, and the ones
 * already handed out only get in the way. `keep` (the tag of whoever is being assigned) stays.
 * @param {Array<{rfidEpc?: string|null}>} participants
 * @param {Array<{epc?: string|null}>} [batons]
 * @param {string|null} [keep]
 * @returns {Set<string>}
 */
export function takenTags(participants, batons = [], keep = null) {
  const norm = (epc) => epc.trim().toUpperCase()
  const taken = new Set([
    ...participants.filter(p => p.rfidEpc).map(p => norm(p.rfidEpc)),
    ...batons.filter(b => b.epc).map(b => norm(b.epc)),
  ])
  if (keep) taken.delete(norm(keep))
  return taken
}
