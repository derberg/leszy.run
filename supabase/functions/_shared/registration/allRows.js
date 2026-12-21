// PostgREST caps one response at 1000 rows, so every list read pages through this. Plain ESM.
export const PAGE = 1000

/**
 * Every row of a query, PAGE at a time. `makeQuery` builds a fresh query each call, ordered on a
 * unique key, so the pages neither overlap nor skip a row.
 * @param {() => { range: (from: number, to: number) => PromiseLike<{ data: object[], error: object|null }> }} makeQuery
 */
export async function allRows(makeQuery) {
  const out = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await makeQuery().range(from, from + PAGE - 1)
    if (error) throw error
    out.push(...data)
    if (data.length < PAGE) return out
  }
}

// Ids per `.in()` request: a uuid list goes into the request URL, and a few hundred of them can pass
// the gateway's URL limit (gift voucher final review #6).
export const IN_CHUNK = 100

/**
 * Every row of an `.in()` read over `ids`, IN_CHUNK ids per request, each chunk paged by allRows.
 * `makeQuery(chunk)` builds a fresh query for one chunk, ordered on a unique key. Rows come chunk by
 * chunk, so an order across the whole list is the caller's to make.
 * @param {string[]} ids
 * @param {(chunk: string[]) => { range: (from: number, to: number) => PromiseLike<{ data: object[], error: object|null }> }} makeQuery
 */
export async function allRowsIn(ids, makeQuery) {
  const out = []
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK)
    out.push(...await allRows(() => makeQuery(chunk)))
  }
  return out
}
