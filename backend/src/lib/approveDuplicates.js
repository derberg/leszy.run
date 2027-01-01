import { findTwins } from './duplicateGroups.js'

/**
 * The live events a pending one would duplicate if it were approved. A failed
 * read is returned as `error`, never as "no duplicates".
 * @returns {Promise<{ duplicates?: object[], error?: string, notFound?: boolean }>}
 */
export async function liveTwinsOf(client, id) {
  const { data: row, error: rowError } = await client.from('calendar_events')
    .select('id, name, date, location, registration_url').eq('id', id).maybeSingle()
  if (rowError) return { error: rowError.message }
  if (!row) return { notFound: true }

  const { data: live, error: liveError } = await client.from('calendar_events')
    .select('id, name, date, location, registration_url, source').eq('status', 'active').eq('date', row.date).limit(1000)
  if (liveError) return { error: liveError.message }
  const twins = findTwins(row, live)
  if (twins.length === 0) return { duplicates: [] }

  const ids = twins.map((t) => t.id)
  const dismissed = new Set()
  for (const [own, other] of [['event_id_1', 'event_id_2'], ['event_id_2', 'event_id_1']]) {
    const { data, error } = await client.from('dismissed_duplicates').select(other).eq(own, id).in(other, ids)
    if (error) return { error: error.message }
    for (const d of data) dismissed.add(`${id}:${d[other]}`)
  }
  return { duplicates: findTwins(row, twins, dismissed) }
}
