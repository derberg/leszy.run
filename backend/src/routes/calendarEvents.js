import { supabase } from '../lib/supabaseClient.js'
import { groupDuplicates } from '../lib/duplicateGroups.js'
import { liveTwinsOf, approvalRefusal } from '../lib/approveDuplicates.js'
import { logAdminAction } from '../lib/adminAudit.js'
import { withCopyMarkerCleared } from '../lib/previousEditionDistances.js'
import { revertTransition } from '../lib/calendarRevert.js'

function capitalizeVoivodeship(s) {
  if (!s) return s
  return s.replace(/(^|-)(\S)/g, (_, sep, ch) => sep + ch.toUpperCase())
}

export async function calendarEventsRoutes(fastify) {
  // Duplicate detection endpoint
  fastify.get('/calendar-events/duplicates', async (request, reply) => {
    // Fetch all active future events
    let allEvents = []
    let from = 0
    const PAGE = 1000
    while (true) {
      const { data, error } = await supabase
        .from('calendar_events')
        .select('id, name, date, location, voivodeship, source, source_id, registration_url, regulamin_url, website, registration_deadline, source_url, event_type, distances, distances_copied_from, price_from, price_to, lat, lng, locked_fields')
        .eq('status', 'active')
        .gte('date', new Date().toISOString().split('T')[0])
        .order('date')
        .range(from, from + PAGE - 1)
      if (error) return reply.status(500).send({ error: error.message })
      allEvents = allEvents.concat(data)
      if (data.length < PAGE) break
      from += PAGE
    }

    const { data: dismissed } = await supabase
      .from('dismissed_duplicates')
      .select('event_id_1, event_id_2')
    const dismissedSet = new Set(
      (dismissed || []).flatMap(d => [
        `${d.event_id_1}:${d.event_id_2}`,
        `${d.event_id_2}:${d.event_id_1}`,
      ])
    )

    const groups = groupDuplicates(allEvents, dismissedSet)

    return { data: groups }
  })

  // Dismiss a group as not-duplicates (stores all pairs)
  fastify.post('/calendar-events/dismiss-duplicates', async (request, reply) => {
    const { eventIds } = request.body
    if (!eventIds || eventIds.length < 2) {
      return reply.status(400).send({ error: 'Need at least 2 event IDs' })
    }

    const pairs = []
    for (let i = 0; i < eventIds.length; i++) {
      for (let j = i + 1; j < eventIds.length; j++) {
        const [a, b] = eventIds[i] < eventIds[j] ? [eventIds[i], eventIds[j]] : [eventIds[j], eventIds[i]]
        pairs.push({ event_id_1: a, event_id_2: b })
      }
    }

    const { error } = await supabase
      .from('dismissed_duplicates')
      .upsert(pairs, { onConflict: 'event_id_1,event_id_2' })

    if (error) return reply.status(500).send({ error: error.message })
    return { dismissed: pairs.length }
  })

  fastify.get('/calendar-events', async (request, reply) => {
    const { page = 1, limit = 200, source, filter, status = 'active', snoozed } = request.query
    const from = (page - 1) * limit

    let query = supabase
      .from('calendar_events')
      .select('*, profiles!calendar_events_submitted_by_fkey(id, username, display_name, email)', { count: 'exact' })
      .eq('status', status)
      // Name first, then date, then id: a total order, so an approve/edit
      // (which moves the row in the heap) never reshuffles the list on refetch.
      .order('name', { ascending: true })
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + limit - 1)

    query = query.gte('date', new Date().toISOString().split('T')[0])
    // „Do przeglądu” leaves out what the operator put off (PÓŹNIEJ) until publish brings it new data.
    // „Odłożone” (snoozed=1) lists exactly those.
    if (status === 'pending') {
      query = snoozed === '1' ? query.not('snoozed_at', 'is', null) : query.is('snoozed_at', null)
    }

    if (source) query = query.eq('source', source)

    const { data, count, error } = await query
    if (error) return reply.status(500).send({ error: error.message })

    // Why a column on this row is blank, when the pre-publish review has already
    // worked it out. Before this, an agent would prove that an organizer had
    // published no distances, write it to a log file, and the operator would see
    // an unexplained empty cell and ask the same question again the next day.
    const keyed = (data || []).filter((e) => e.source && e.source_id)
    if (keyed.length > 0) {
      const { data: verdicts } = await supabase
        .from('prepublish_verdicts')
        .select('source, source_id, field, verdict, summary, decided_at')
        .in('source', [...new Set(keyed.map((e) => e.source))])
        .in('source_id', [...new Set(keyed.map((e) => String(e.source_id)))])
      const byRow = new Map()
      for (const v of verdicts || []) {
        const key = `${v.source}|${v.source_id}`
        if (!byRow.has(key)) byRow.set(key, {})
        byRow.get(key)[v.field] = { verdict: v.verdict, summary: v.summary, decided_at: v.decided_at }
      }
      for (const e of data) e.field_verdicts = byRow.get(`${e.source}|${e.source_id}`) || null
    }

    return { data, total: count }
  })

  // Answers 409 { code: 'duplicate', duplicates } when the race is live already,
  // until the operator repeats it with { force: true }.
  fastify.patch('/calendar-events/:id/approve', async (request, reply) => {
    const { id } = request.params
    if (request.body?.force !== true) {
      const refusal = approvalRefusal(await liveTwinsOf(supabase, id))
      if (refusal) return reply.status(refusal.status).send(refusal.body)
    }
    await logAdminAction({ action: 'approve_calendar_event', targetTable: 'calendar_events', targetId: id, req: request.raw })
    const { data, error } = await supabase
      .from('calendar_events')
      .update({ status: 'active', updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single()

    if (error) return reply.status(400).send({ error: error.message })
    return { data }
  })

  // PÓŹNIEJ: out of the review queue without rejecting it. run-publish clears
  // snoozed_at when it fills an empty field (src/lib/calendarSnooze.js).
  fastify.patch('/calendar-events/:id/snooze', async (request, reply) => {
    const { id } = request.params
    await logAdminAction({ action: 'snooze_calendar_event', targetTable: 'calendar_events', targetId: id, req: request.raw })
    const { data, error } = await supabase
      .from('calendar_events')
      .update({ snoozed_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', 'pending')
      .select()
      .single()

    if (error) return reply.status(400).send({ error: error.message })
    return { data }
  })

  // WRÓĆ in „Odłożone”: back in the review queue now.
  fastify.patch('/calendar-events/:id/unsnooze', async (request, reply) => {
    const { id } = request.params
    await logAdminAction({ action: 'unsnooze_calendar_event', targetTable: 'calendar_events', targetId: id, req: request.raw })
    const { data, error } = await supabase
      .from('calendar_events')
      .update({ snoozed_at: null })
      .eq('id', id)
      .select()
      .single()

    if (error) return reply.status(400).send({ error: error.message })
    return { data }
  })

  // „Cofnij”: undo the last approval or rejection (lib/calendarRevert.js).
  // Applied only while the row still holds `from`; 409 when it moved on.
  fastify.patch('/calendar-events/:id/revert', async (request, reply) => {
    const { id } = request.params
    const step = revertTransition(request.body)
    if (!step) return reply.status(400).send({ error: 'Nie można cofnąć tej zmiany.' })
    await logAdminAction({ action: 'revert_calendar_event', targetTable: 'calendar_events', targetId: id, payload: step, req: request.raw })
    const { data, error } = await supabase
      .from('calendar_events')
      .update({ status: step.to, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', step.from)
      .select()

    if (error) return reply.status(400).send({ error: error.message })
    if (!data?.length) return reply.status(409).send({ error: 'Wydarzenie zmieniło się w międzyczasie.' })
    return { data: data[0] }
  })

  fastify.patch('/calendar-events/:id/reject', async (request, reply) => {
    const { id } = request.params
    await logAdminAction({ action: 'reject_calendar_event', targetTable: 'calendar_events', targetId: id, req: request.raw })
    const { data, error } = await supabase
      .from('calendar_events')
      .update({ status: 'rejected', updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single()

    if (error) return reply.status(400).send({ error: error.message })
    return { data }
  })

  fastify.post('/calendar-events', async (request, reply) => {
    const event = { ...request.body, source: 'manual', status: 'active' }
    if (event.voivodeship) event.voivodeship = capitalizeVoivodeship(event.voivodeship)
    await logAdminAction({ action: 'create_calendar_event', targetTable: 'calendar_events', payload: { name: event.name, date: event.date }, req: request.raw })
    const { data, error } = await supabase
      .from('calendar_events')
      .insert(event)
      .select()
      .single()

    if (error) return reply.status(400).send({ error: error.message })
    return { data }
  })

  fastify.patch('/calendar-events/:id', async (request, reply) => {
    const { id } = request.params
    // A status set here is an approval too; only /approve takes { force: true }.
    if (request.body?.status === 'active') {
      const check = await liveTwinsOf(supabase, id)
      const refusal = check.status === 'active' ? null : approvalRefusal(check)
      if (refusal) return reply.status(refusal.status).send(refusal.body)
    }
    await logAdminAction({ action: 'update_calendar_event', targetTable: 'calendar_events', targetId: id, payload: request.body, req: request.raw })
    const updates = { ...request.body, updated_at: new Date().toISOString() }
    if (updates.voivodeship) updates.voivodeship = capitalizeVoivodeship(updates.voivodeship)

    // Fields that are metadata / control and must NOT auto-lock when edited.
    const NON_LOCKING_FIELDS = new Set([
      'status', 'updated_at', 'locked_fields',
      'last_verified_at', 'scraped_at',
      'source', 'source_id', 'source_url', 'source_links',
      'enriched_at', 'distances_copied_from',
    ])

    // Data fields the admin is changing in this request — all of these become sticky.
    const editedDataFields = Object.keys(request.body || {})
      .filter(k => !NON_LOCKING_FIELDS.has(k))

    if (editedDataFields.length > 0 && !('locked_fields' in request.body)) {
      // Read current locked_fields, merge, dedupe
      const { data: current, error: readErr } = await supabase
        .from('calendar_events')
        .select('locked_fields')
        .eq('id', id)
        .single()
      if (readErr) return reply.status(400).send({ error: readErr.message })
      const existing = Array.isArray(current?.locked_fields) ? current.locked_fields : []
      const merged = Array.from(new Set([...existing, ...editedDataFields]))
      updates.locked_fields = merged
    }

    const { data, error } = await supabase
      .from('calendar_events')
      .update(withCopyMarkerCleared(updates))
      .eq('id', id)
      .select()
      .single()

    if (error) return reply.status(400).send({ error: error.message })
    return { data }
  })

  fastify.delete('/calendar-events/:id', async (request, reply) => {
    const { id } = request.params
    await logAdminAction({ action: 'delete_calendar_event', targetTable: 'calendar_events', targetId: id, req: request.raw })
    // Soft-delete: set status to 'rejected' instead of removing the row.
    // Hard delete loses the source+source_id pair, so run-publish.js
    // re-creates the event on next run. Rejected rows are kept to prevent that.
    const { error } = await supabase
      .from('calendar_events')
      .update({ status: 'rejected' })
      .eq('id', id)

    if (error) return reply.status(400).send({ error: error.message })
    return { success: true }
  })
}
