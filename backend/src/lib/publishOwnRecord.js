// Prices and the atest on a published row follow the record it was published from.
//
// publish overwrote price_from, price_to and atest from every scraper_all record
// that matched a calendar row. Several records match one row (other sources,
// other editions), so each run wrote one record's value after another and the
// last one won. On 2026-12-17 Poznański Bieg Niepodległości was written 89/125,
// 89/200, 60/80 and 70/90 in one run and ended where it started; the run
// reported about 20 such "updates" every day and the row never settled on a
// value the operator could trust.
//
// Now only the row's own record (same source and source_id, as for the date
// move and regulamin_url) replaces a value; any other matched record only fills
// an empty one, and never takes an atest away. A row whose own record has left
// scraper_all (merged into another, 36 of 576 future rows on 2026-12-17) keeps
// its price until a person or that record changes it.
import { sameAtest } from './atestMatch.js'

export function isOwnRecord(ce, sa) {
  return Boolean(ce.source) && ce.source === sa.source && String(ce.source_id) === String(sa.source_id)
}

const lockedSet = (ce) => new Set(Array.isArray(ce.locked_fields) ? ce.locked_fields : [])
const empty = (v) => v === null || v === undefined || v === ''

/**
 * @returns {{ upd: object, skipped: object[] }}
 */
export function priceUpdate(ce, sa) {
  const locked = lockedSet(ce)
  const own = isOwnRecord(ce, sa)
  const upd = {}
  const skipped = []
  for (const field of ['price_from', 'price_to']) {
    const next = sa[field]
    if (next === null || next === undefined) continue
    const cur = ce[field]
    if (!empty(cur) && Number(cur) === Number(next)) continue
    if (locked.has(field)) { skipped.push({ field, reason: 'locked', ce_value: cur, sa_value: next }); continue }
    if (!own && !empty(cur)) { skipped.push({ field, reason: 'already_populated', ce_value: cur, sa_value: next }); continue }
    upd[field] = next
  }
  return { upd, skipped }
}

/**
 * run-atest.js recomputes the atest every run, so the own record's latest
 * decision wins, taking it away (null) included.
 * @returns {{ upd: object, skipped: object[] }}
 */
export function atestUpdate(ce, sa) {
  if (sameAtest(ce.atest, sa.atest)) return { upd: {}, skipped: [] }
  const next = sa.atest ?? null
  if (lockedSet(ce).has('atest')) return { upd: {}, skipped: [{ field: 'atest', reason: 'locked', ce_value: ce.atest, sa_value: next }] }
  const curEmpty = !Array.isArray(ce.atest) || ce.atest.length === 0
  if (isOwnRecord(ce, sa) || (curEmpty && next)) return { upd: { atest: next }, skipped: [] }
  return { upd: {}, skipped: next ? [{ field: 'atest', reason: 'already_populated', ce_value: ce.atest, sa_value: next }] : [] }
}
