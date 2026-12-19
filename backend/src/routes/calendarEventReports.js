import { supabase } from '../lib/supabaseClient.js'
import { logAdminAction } from '../lib/adminAudit.js'
import { withCopyMarkerCleared } from '../lib/previousEditionDistances.js'
import { lockedFieldsAfterReport } from '../lib/reportLock.js'
import { reportEventUpdate, reportLockFields } from '../lib/reportUpdate.js'

export async function calendarEventReportsRoutes(fastify) {
  fastify.get('/calendar-event-reports', async (request, reply) => {
    const { status = 'pending' } = request.query

    const { data: reports, error } = await supabase
      .from('calendar_event_reports')
      .select('*, calendar_events(*), profiles!calendar_event_reports_user_id_fkey(id, username, display_name, email)')
      .eq('status', status)
      .order('created_at', { ascending: false })

    if (error) return reply.status(500).send({ error: error.message })
    return { data: reports }
  })

  fastify.patch('/calendar-event-reports/:id/accept', async (request, reply) => {
    const { id } = request.params
    const { suggested_value: override } = request.body || {}

    const { data: report, error: fetchErr } = await supabase
      .from('calendar_event_reports')
      .select('*')
      .eq('id', id)
      .single()

    if (fetchErr || !report) return reply.status(404).send({ error: 'Report not found' })

    const value = override !== undefined ? override : report.suggested_value

    // Only the fields the report form offers, and only valid values (lib/reportUpdate.js).
    const decided = reportEventUpdate(report.field, value)
    if (decided.error) return reply.status(400).send({ error: decided.error })

    await logAdminAction({ action: 'accept_calendar_event_report', targetTable: 'calendar_event_reports', targetId: id, payload: { field: report.field, suggested_value: value }, req: request.raw })

    if (!decided.skip) {
      const eventUpdate = { updated_at: new Date().toISOString(), ...decided.update }

      // The correction is a person's, so it locks the field (lib/reportLock.js).
      const { data: ce, error: ceErr } = await supabase
        .from('calendar_events')
        .select('locked_fields')
        .eq('id', report.calendar_event_id)
        .single()
      if (ceErr || !ce) return reply.status(404).send({ error: 'Event not found' })
      let locked = ce.locked_fields
      for (const f of reportLockFields(report.field)) locked = lockedFieldsAfterReport(locked, f) ?? locked
      if (locked !== ce.locked_fields) eventUpdate.locked_fields = locked

      const { error: updateErr } = await supabase
        .from('calendar_events')
        .update(withCopyMarkerCleared(eventUpdate))
        .eq('id', report.calendar_event_id)

      if (updateErr) return reply.status(500).send({ error: updateErr.message })
    }
    const { error: reportErr } = await supabase
      .from('calendar_event_reports')
      .update({ status: 'accepted', reviewed_at: new Date().toISOString() })
      .eq('id', id)

    if (reportErr) return reply.status(500).send({ error: reportErr.message })
    return { success: true }
  })

  fastify.patch('/calendar-event-reports/:id/reject', async (request, reply) => {
    const { id } = request.params
    await logAdminAction({ action: 'reject_calendar_event_report', targetTable: 'calendar_event_reports', targetId: id, req: request.raw })

    const { error } = await supabase
      .from('calendar_event_reports')
      .update({ status: 'rejected', reviewed_at: new Date().toISOString() })
      .eq('id', id)

    if (error) return reply.status(500).send({ error: error.message })
    return { success: true }
  })
}
