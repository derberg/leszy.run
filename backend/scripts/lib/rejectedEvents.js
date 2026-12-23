// Rows an admin rejected are hidden for good: run-publish never re-adds them.
// Steps 8 and 8.1 still spent a Claude call on each. On 2026-12-23 step 8
// searched 20 rejected Sztafeta JYSK 2027 stages for ~$3.50 and found nothing.
// A scraper_all row is skipped when it maps to a rejected calendar_events row
// and to no live one (a record merged into a row that is still published keeps
// its enrichment).

const LIVE = new Set(['active', 'pending', 'cancelled'])

function keysOf(row) {
  const keys = []
  if (row.source && row.source_id) keys.push(`${row.source}:${row.source_id}`)
  for (const l of row.source_links || []) {
    if (l?.source && l?.source_id) keys.push(`${l.source}:${l.source_id}`)
  }
  return keys
}

/**
 * @param {Array<{status: string, source?: string, source_id?: string, source_links?: Array}>} ceRows
 * @returns {Set<string>} "source:source_id" keys that only a rejected row holds
 */
export function rejectedOnlyKeys(ceRows) {
  const rejected = new Set()
  const live = new Set()
  for (const r of ceRows) {
    const target = r.status === 'rejected' ? rejected : LIVE.has(r.status) ? live : null
    if (target) for (const k of keysOf(r)) target.add(k)
  }
  for (const k of live) rejected.delete(k)
  return rejected
}

/** True when a scraper_all row belongs to a rejected event only. */
export function isRejectedRow(row, keys) {
  return keysOf(row).some(k => keys.has(k))
}

/** Reads every calendar_events row (paginated past the 1000-row cap). */
export async function fetchRejectedOnlyKeys(supabase) {
  const rows = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('calendar_events')
      .select('status, source, source_id, source_links')
      .range(from, from + 999)
    if (error) throw new Error(`calendar_events fetch failed: ${error.message}`)
    rows.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return rejectedOnlyKeys(rows)
}
