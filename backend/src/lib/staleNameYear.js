// A name that carries an earlier year than the event's date.
//
// On 2026-12-14 b4sport's listing card for the 2027-07-03 edition still read
// "Turbacz Summer Trail 2026": the organizer copied last year's card and changed
// the date only. Either the name or the date is wrong, and only a person can
// tell which, so run-data-audit.js reports it.
//
// Only the three years before the event's count. An older year in a name is
// history (Bieg Pamięci Powstania 1944) or a figure (2015 m), not an edition.
// A season span (2026/2027, 2026/27, 2026-2027) names the year the event falls
// in as well, so a year that opens one is not stale.
const YEAR = /(?<![\d/–-]\s*)(20\d{2})(?!\d|\s*[/–-]\s*\d)/g

/**
 * @param {string} name
 * @param {string} date  YYYY-MM-DD
 * @returns {number|null} the stale year, or null
 */
export function staleNameYear(name, date) {
  const eventYear = parseInt(String(date || '').slice(0, 4), 10)
  if (!name || !eventYear) return null
  for (const m of String(name).matchAll(YEAR)) {
    const y = parseInt(m[1], 10)
    if (y < eventYear && y >= eventYear - 3) return y
  }
  return null
}
