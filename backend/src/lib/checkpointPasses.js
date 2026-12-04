// Manual checkpoint passes of a relay run, read from Supabase `checkpoint_passes` on request and
// never stored on the host (every-pass checkpoints keep each volunteer entry as its own row).
// Offline, on an error or on a timeout the read answers { online: false, rows: [] } and the panel
// keeps what it showed.
import { SUPABASE_TIMEOUT_MS, bounded } from './teamNames.js'

const PAGE = 1000 // PostgREST caps a response at 1000 rows

export async function fetchCheckpointPasses(supabase, { checkpointIds, since, timeoutMs = SUPABASE_TIMEOUT_MS }) {
  if (!supabase || !checkpointIds?.length) return { online: !!supabase, rows: [] }
  try {
    const rows = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await bounded(
        supabase.from('checkpoint_passes')
          .select('id, checkpoint_id, bib_number, observed_at')
          .in('checkpoint_id', checkpointIds)
          .gte('observed_at', since)
          .order('observed_at')
          .order('id')
          .range(from, from + PAGE - 1),
        timeoutMs,
      )
      if (error) {
        console.warn(`[checkpointPasses] read failed: ${error.message}`)
        return { online: false, rows: [] }
      }
      rows.push(...(data || []))
      if ((data || []).length < PAGE) break
    }
    return { online: true, rows }
  } catch (err) {
    console.warn(`[checkpointPasses] read failed: ${err.message}`)
    return { online: false, rows: [] }
  }
}

// participants: { id, bibNumber, categoryId } of the whole event, removed ones excluded. A bib of a
// runner in the run's category gets that participantId; a bib of a runner in another category is
// dropped (not this run's pass); a bib nobody in the event wears (a typo) is kept with participantId null.
export function attachRunners(rows, participants, categoryId) {
  const byBib = new Map()
  for (const p of participants) if (p.bibNumber != null) byBib.set(p.bibNumber, p)
  const out = []
  for (const r of rows) {
    const p = byBib.get(r.bib_number)
    if (p && p.categoryId !== categoryId) continue
    out.push({
      id: r.id,
      checkpointId: r.checkpoint_id,
      bibNumber: r.bib_number,
      participantId: p?.id ?? null,
      observedAt: r.observed_at,
    })
  }
  return out
}

// Ids of the every-pass checkpoints that apply to a category: no category links = all categories.
// checkpoints: rows with `recordEveryPass` and `checkpointCategories: [{ categoryId }]`.
export function everyPassCheckpointIds(checkpoints, categoryId) {
  return checkpoints
    .filter(c => c.recordEveryPass)
    .filter(c => !c.checkpointCategories?.length || c.checkpointCategories.some(l => l.categoryId === categoryId))
    .map(c => c.id)
}
