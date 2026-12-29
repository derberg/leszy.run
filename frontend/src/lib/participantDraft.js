// The edit sheet of the phone and tablet layout keeps what was typed as a draft over the
// runner and sends only the fields that differ, so a change made elsewhere meanwhile (a sync
// pull, another tab) is not written back with its old value.

const NUMBERS = new Set(['bibNumber', 'teamLeg'])

const clean = (field, value) => {
  const v = typeof value === 'string' ? value.trim() : value
  if (v === '' || v == null) return null
  return NUMBERS.has(field) ? Number(v) : v
}

/** @returns {object} the PATCH body; empty when nothing changed */
export function participantChanges(participant, draft) {
  const body = {}
  for (const [field, value] of Object.entries(draft)) {
    const next = clean(field, value)
    if (next !== (participant[field] ?? null)) body[field] = next
  }
  return body
}

/** Why the draft cannot be saved, or null. */
export function draftProblem(participant, draft) {
  const now = { ...participant, ...draft }
  if (!String(now.firstName ?? '').trim() || !String(now.lastName ?? '').trim()) return 'Podaj imię i nazwisko'
  for (const [field, label] of [['bibNumber', 'Numer'], ['teamLeg', 'Zmiana']]) {
    const n = clean(field, now[field])
    if (n !== null && !(Number.isInteger(n) && n > 0)) return `${label}: podaj liczbę`
  }
  return null
}
