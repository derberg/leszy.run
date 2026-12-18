// regulamin_url on a published row follows its scraper_all record.
//
// publish used to fill regulamin_url only when the calendar row had none, as it
// does for registration_url and website. But the regulamin is checked after
// publish: step 8.1 and verify-regulamin-urls.js replace a document that is not
// this race's regulamin, or clear a dead link, and they write scraper_all only.
// So a correction never reached the public page. On 2026-12-17, 11 future rows
// showed a link scraper_all had already replaced: three dead dostartu
// statute_files addresses (Pyrzycka Szybka Dycha, OBIEG 2027, Siedlecka Nocna
// Dycha) and last year's regulamin on others (ZAMIEĆ 2027, Krakowski Bieg
// Walentynkowy). No row disagreed the other way.
//
// An admin's edit and an accepted user report lock the field
// (calendar_events.locked_fields; community_locked_fields counts too), so an
// unlocked value was written by the pipeline and the pipeline may correct it.
// Only the record the row was published from (its own source and source_id)
// decides: a row that several scraper_all records match would otherwise flip
// between their links on every run. A cleared value is written too: it is the
// verdict that the old link is not the regulamin. But only when a check ran on
// the record (enriched_regulamin_at is set; both clearing steps stamp it). A
// record that simply never had a regulamin is no verdict: Bieg Niepodległości
// (2026-11-08) lost its organizer PDF to a timekeeper record that had none.

import { isOwnRecord } from './publishOwnRecord.js'

/**
 * @param {{ source?: string, source_id?: string, regulamin_url?: string|null, locked_fields?: string[], community_locked_fields?: string[] }} ce
 * @param {{ source?: string, source_id?: string, regulamin_url?: string|null, enriched_regulamin_at?: string|null }} sa
 * @returns {{ upd: object, skipped: object[] }}
 */
export function regulaminUrlUpdate(ce, sa) {
  const cur = ce.regulamin_url || null
  const next = (typeof sa.regulamin_url === 'string' && sa.regulamin_url.trim()) ? sa.regulamin_url : null
  if (cur === next) return { upd: {}, skipped: [] }
  // A value that is not an http(s) address is not a link (XLI Bieg o Srebrne
  // Czółenko, 2026-12-17: scraper_all held it without its scheme). It neither
  // fills nor replaces nor clears.
  if (next && !/^https?:\/\//i.test(next.trim())) {
    return { upd: {}, skipped: [{ field: 'regulamin_url', reason: 'invalid_url', ce_value: cur, sa_value: next }] }
  }
  const locked = [ce.locked_fields, ce.community_locked_fields]
    .some((list) => Array.isArray(list) && list.includes('regulamin_url'))
  if (locked) {
    return { upd: {}, skipped: next ? [{ field: 'regulamin_url', reason: 'locked', ce_value: cur, sa_value: next }] : [] }
  }
  const ownRecord = isOwnRecord(ce, sa)
  if (!cur) return next ? { upd: { regulamin_url: next }, skipped: [] } : { upd: {}, skipped: [] }
  if (!ownRecord) {
    return { upd: {}, skipped: next ? [{ field: 'regulamin_url', reason: 'already_populated', ce_value: cur, sa_value: next }] : [] }
  }
  if (!next && !sa.enriched_regulamin_at) {
    return { upd: {}, skipped: [{ field: 'regulamin_url', reason: 'no_own_value', ce_value: cur, sa_value: null }] }
  }
  return { upd: { regulamin_url: next }, skipped: [] }
}
