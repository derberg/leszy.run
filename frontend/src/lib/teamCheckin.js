// Team check-in in the Zespoły tab: one click checks in every member of a team the desk has not
// confirmed yet. A member who needs something handed over first (a T-shirt, a minor's documents)
// is confirmed in a dialog, as in the participants table; the rest go straight through. A member
// marked „Nie startuje” is never checked in.

export function isMinor(p, today = new Date()) {
  if (!p?.birthDate) return false
  const birth = new Date(p.birthDate)
  let age = today.getFullYear() - birth.getFullYear()
  const m = today.getMonth() - birth.getMonth()
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--
  return age < 18
}

/** The `provide` documents a minor hands over at check-in. */
export const minorDocuments = (documents) =>
  (documents || []).filter(d => d.type === 'provide' && (d.requiredFor === 'all' || d.requiredFor === 'minors'))

export const isConfirmed = (p) => !!p?.checkin?.checkedInAt

/**
 * @returns {{ pending: object[], needsConfirm: object[], done: number, withdrawn: number }}
 *   pending: members to check in (not confirmed, not withdrawn); needsConfirm: those of them that
 *   need a T-shirt or a minor's documents confirmed first.
 */
export function teamCheckinPlan(members, documents, today = new Date()) {
  const docs = minorDocuments(documents)
  const pending = []
  const needsConfirm = []
  let done = 0
  let withdrawn = 0
  for (const p of members || []) {
    if (p.withdrawnAt) { withdrawn++; continue }
    if (isConfirmed(p)) { done++; continue }
    pending.push(p)
    if (p.tshirtSize || (docs.length > 0 && isMinor(p, today))) needsConfirm.push(p)
  }
  return { pending, needsConfirm, done, withdrawn }
}

/** The documents body for one member's check-in, or undefined when none apply. */
export function checkinDocuments(p, documents, today = new Date()) {
  const docs = minorDocuments(documents)
  if (!docs.length || !isMinor(p, today)) return undefined
  return docs.map(d => ({ documentId: d.id, completed: true }))
}
