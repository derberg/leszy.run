// Helpers for the RFID assign dialog: who holds a tag, which runner comes next, and whether the
// chip at the antenna is the one the runner already has.

const norm = (epc) => epc.trim().toUpperCase()

/**
 * Upper-cased tag → who holds it („#12 Jan Kowalski”, „pałka drużyny”).
 * @returns {Map<string, string>}
 */
export function tagHolders(participants = [], batons = []) {
  const holders = new Map()
  for (const p of participants) {
    if (!p.rfidEpc) continue
    const bib = p.bibNumber != null ? `#${p.bibNumber} ` : ''
    holders.set(norm(p.rfidEpc), `${bib}${[p.firstName, p.lastName].filter(Boolean).join(' ')}`)
  }
  for (const b of batons) if (b.epc) holders.set(norm(b.epc), 'pałka drużyny')
  return holders
}

/** The runner with the next higher bib, or null. Skipped: removed, „Nie startuje” (withdrawn) and no bib. */
export function nextByBib(participants = [], current) {
  if (current?.bibNumber == null) return null
  return participants
    .filter(p => p.bibNumber != null && !p.removedAt && !p.withdrawnAt && p.bibNumber > current.bibNumber)
    .sort((a, b) => a.bibNumber - b.bibNumber)[0] ?? null
}

/** 'same' | 'different' | 'new' (the runner has no chip yet), or null when nothing is detected. */
export function tagMatch(currentEpc, detectedEpc) {
  if (!detectedEpc) return null
  if (!currentEpc) return 'new'
  return norm(currentEpc) === norm(detectedEpc) ? 'same' : 'different'
}
