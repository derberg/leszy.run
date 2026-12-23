// A scraper_all row the enricher has not read yet is not published as a new
// event. On 2026-12-23 a by-hand `run-scrapers --force datasport` and
// `run-merge` ran at 09:54, between the morning pipeline's enricher (09:26)
// and its publish (09:55). Fourteen rows merged a minute before publish went
// to „Do przeglądu" with no voivodeship and no type, because the geocoder, the
// flags step and the enricher had never seen them. Waiting for `enriched_at`
// keeps a row out until the next pipeline has filled it, however the runs
// interleave. Rows already published still update, and --include-unenriched
// lets a person publish one on purpose.
//
// Any enrichment stamp counts as read: step 8 clears enriched_at on the row it
// found a link for (ai-fillable.js), and that row has been through the enricher
// and is often the most complete of the day. A row the enricher keeps failing
// on (exit 3 leaves its enriched_at NULL) is not held for good: 20 hours after
// it reached scraper_all it is published as it is, at the next daily pipeline.

const MAX_WAIT_MS = 20 * 60 * 60 * 1000

/**
 * @param {{ enriched_at?: string|null, enriched_search_at?: string|null, enriched_regulamin_at?: string|null, created_at?: string|null }} raw a scraper_all row
 * @param {{ includeUnenriched?: boolean, now?: number }} [options]
 * @returns {boolean} true when the row must wait for the enricher before it is created
 */
export function awaitsEnrichment(raw, { includeUnenriched = false, now = Date.now() } = {}) {
  if (includeUnenriched) return false
  if (raw?.enriched_at || raw?.enriched_search_at || raw?.enriched_regulamin_at) return false
  const since = Date.parse(raw?.created_at || '')
  if (Number.isFinite(since) && now - since > MAX_WAIT_MS) return false
  return true
}
