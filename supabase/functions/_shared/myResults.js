// Shapes „Wyniki” in the profile: which participants are the session's, grouped by event.
// Pure: my-results/index.js reads the rows. Places and times are computed later in the browser
// from the public result snapshots.
const RUN_STATUSES = new Set(['active', 'finished'])

export function shapeMyResults({ participants, events, categories, runs, regs, userId }) {
  const regById = new Map(regs.map((r) => [r.id, r]))
  const timed = new Set(categories.filter((c) => !c.untimed).map((c) => c.id))
  const ran = new Set(runs.filter((r) => RUN_STATUSES.has(r.status)).map((r) => r.category_id))
  const eventById = new Map(events.map((e) => [e.id, e]))
  const byEvent = new Map()
  for (const p of participants) {
    if (p.removed_at || p.deleted_at) continue
    if (!timed.has(p.category_id) || !ran.has(p.category_id)) continue
    const event = eventById.get(p.event_id)
    if (!event) continue
    const reg = p.registration_id ? regById.get(p.registration_id) : null
    const label = !p.registration_id ? 'imported' : reg?.profile_id === userId || reg?.own === true ? 'self' : 'child'
    if (p.registration_id && !reg) continue
    if (!byEvent.has(event.id)) {
      byEvent.set(event.id, {
        eventId: event.id, slug: event.slug, eventName: event.name, eventDate: event.date ?? null, entries: [],
      })
    }
    byEvent.get(event.id).entries.push({
      participantId: p.id, categoryId: p.category_id, firstName: p.first_name, lastName: p.last_name, label,
    })
  }
  return [...byEvent.values()].sort((a, b) => {
    if (a.eventDate === b.eventDate) return 0
    if (a.eventDate == null) return 1
    if (b.eventDate == null) return -1
    return a.eventDate < b.eventDate ? 1 : -1
  })
}

// PostgREST's ilike treats `*` as a wildcard too, which the LIKE escaping does not cover, so the
// rows an ilike read returns are narrowed here: this exact comparison is the authority.
export function exactEmailRows(rows, email) {
  const want = String(email ?? '').trim().toLowerCase()
  if (!want) return []
  return rows.filter((r) => String(r.email ?? '').trim().toLowerCase() === want)
}
