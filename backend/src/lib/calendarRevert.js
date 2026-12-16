// „Cofnij” in the admin review queue: undo the last approval or rejection.
// Only a step back to the status the row came from is allowed, and the route
// applies it only while the row still holds `from`, so an undo never overwrites
// a change somebody (or run-publish) made in between.
const ALLOWED = new Set(['active>pending', 'rejected>pending', 'rejected>active'])

/** @returns {{from: string, to: string} | null} */
export function revertTransition(body) {
  const from = body?.from
  const to = body?.to
  return ALLOWED.has(`${from}>${to}`) ? { from, to } : null
}
