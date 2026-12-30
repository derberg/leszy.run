// The organizer panel's filter over the rows of list-event-registrations (B3). Shared by the panel
// (public/src/lib/entriesModel.js re-exports it) and export-event-registrations, so the CSV holds
// exactly the rows the organizer sees. Plain ESM: runs in Deno, Node and the browser.

/** „Czeka na zgody” in the status filter: a state of the consent, not an entry status. */
export const AWAITING_CONSENT = 'awaiting_consent'

// Lower case, „ł” → „l”, diacritics dropped: what startList.js's foldPl does.
const fold = (text) => String(text ?? '')
  .toLowerCase()
  .replace(/ł/g, 'l')
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .trim()

export const awaitingConsent = (row) => row.status === 'confirmed' && row.consentState === 'awaiting'

function matches(row, needle) {
  return [row.name, row.email, row.team?.name, row.bib].some((value) => fold(value).includes(needle))
}

/** „Problemy z e-mailem”: the entry has an open delivery issue (list-event-registrations' deliveryIssues). */
export const hasDeliveryIssue = (row) => (row.deliveryIssues?.length ?? 0) > 0

/**
 * @param {object[]} rows
 * @param {{ categoryId?: string, statusKey?: string, q?: string, partnerId?: string, extraId?: string,
 *   emailIssues?: boolean }} [filters]
 *   `q` looks in the name, e-mail, team name and bib, ignoring case and diacritics; `emailIssues`
 *   keeps the rows with an open e-mail delivery issue
 */
export function filterEntries(rows, { categoryId, statusKey, q, partnerId, extraId, emailIssues } = {}) {
  const needle = fold(q)
  return rows.filter((row) => {
    if (emailIssues === true && !hasDeliveryIssue(row)) return false
    if (categoryId && row.categoryId !== categoryId) return false
    if (partnerId && row.partnerId !== partnerId) return false
    if (extraId && !(row.extras ?? []).some((e) => e.extraId === extraId)) return false
    if (statusKey === AWAITING_CONSENT) {
      if (!awaitingConsent(row)) return false
    } else if (statusKey && row.statusKey !== statusKey) return false
    return !needle || matches(row, needle)
  })
}

/**
 * The purchases without an entry (loadEntries' shopOrders) the same filter keeps, for the panel's list and
 * the hand-out list alike. A competition, a partner and e-mail problems belong to entries, so any of them
 * leaves none. `q` looks in the buyer's name only: the panel never gets their address.
 */
export function filterShopOrders(orders, { categoryId, statusKey, q, partnerId, extraId, emailIssues } = {}) {
  if (categoryId || partnerId || emailIssues === true) return []
  const needle = fold(q)
  return orders.filter((o) => (!statusKey || o.status === statusKey)
    && (!extraId || o.items.some((i) => i.extraId === extraId))
    && (!needle || fold(o.buyerName).includes(needle)))
}

const SUMMARY_KEYS = ['categoryId', 'statusKey', 'partnerId', 'extraId']
const STRING_KEYS = ['categoryId', 'statusKey', 'q', 'partnerId', 'extraId']

/**
 * The filter a CSV export request may carry: the panel's string keys, each cut to 200 characters,
 * and the `emailIssues` switch when it is exactly true. Anything else is dropped.
 */
export function exportFilter(filter) {
  if (!filter || typeof filter !== 'object') return {}
  const out = Object.fromEntries(STRING_KEYS
    .filter((k) => typeof filter[k] === 'string' && filter[k] !== '')
    .map((k) => [k, filter[k].slice(0, 200)]))
  if (filter.emailIssues === true) out.emailIssues = true
  return out
}

/**
 * What the CSV export's audit row keeps of the filter: which filter keys were used and whether
 * there was a search. Never the search text: it is usually a runner's name or address, and
 * organizer_actions outlives every retention rule (review I1).
 * @returns {{ keys: string[], search: boolean }}
 */
export function filterSummary(filter) {
  const f = filter && typeof filter === 'object' ? filter : {}
  return {
    keys: [...SUMMARY_KEYS.filter((k) => typeof f[k] === 'string' && f[k] !== ''), ...(f.emailIssues === true ? ['emailIssues'] : [])],
    search: fold(f.q) !== '',
  }
}
