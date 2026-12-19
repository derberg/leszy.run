import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { checkAndAwardBadges } from '../_shared/badge-check.js'
import { getCorsHeaders, guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { checkAndIncrement } from '../_shared/throttle.js'
import { validateContribution } from '../_shared/contributionValidation.js'
import { contributionAccess } from '../_shared/contributionAccess.js'
import { clientIp } from '../_shared/clientIp.js'

function json(body, status = 200, req) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' },
  })
}

const VALID_TYPES = ['event_report', 'event_submission', 'general_feedback']
// Every contribution lands in an admin's review queue (and a submission in
// calendar_events). Unthrottled, one sender could fill the queue: the counters
// each sender spends are decided in contributionAccess().

function tooMany(retryAfterSec, req) {
  return new Response(JSON.stringify({ error: 'Zbyt wiele zgłoszeń. Spróbuj ponownie później.' }), {
    status: 429,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json', 'retry-after': String(retryAfterSec) },
  })
}

/**
 * The id of a pending anonymous contribution with the same content, or null.
 * One `.eq()` per value: never a user value interpolated into a filter string.
 */
async function findAnonymousDuplicate(supabaseAdmin, type, referenceId, payload) {
  let query
  if (type === 'event_report') {
    query = supabaseAdmin.from('calendar_event_reports').select('id')
      .is('user_id', null).eq('status', 'pending')
      .eq('calendar_event_id', referenceId)
      .eq('field', payload.field ?? 'general')
    // Every text the sender gave must match, so a second report with a different
    // note or source is stored, not swallowed.
    for (const col of ['suggested_value', 'source_url', 'note']) {
      query = payload[col] == null ? query.is(col, null) : query.eq(col, payload[col])
    }
  } else if (type === 'event_submission') {
    query = supabaseAdmin.from('calendar_events').select('id')
      .is('submitted_by', null).eq('source', 'community').eq('status', 'pending')
      .eq('name', payload.name).eq('date', payload.date)
  } else {
    return null
  }
  const { data, error } = await query.limit(1)
  if (error) throw error
  return data?.[0]?.id ?? null
}

Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  try {
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL'),
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { autoRefreshToken: false, persistSession: false } }
    )

    // Event reports and event submissions are open to anonymous senders;
    // general feedback still needs a session (contributionAccess).
    const session = await getSession(req, supabaseAdmin)
    const userId = session?.userId ?? null

    let body
    try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid JSON' }, 400, req)
    const { type, reference_id, payload = {} } = body
    if (!VALID_TYPES.includes(type)) {
      return json({ error: `Invalid type. Must be one of: ${VALID_TYPES.join(', ')}` }, 400, req)
    }
    const access = contributionAccess({ type, userId, ip: userId ? null : await clientIp(req) })
    if (!access.allowed) return json({ error: 'Authorization required' }, 401, req)
    const invalid = validateContribution({ type, reference_id, payload })
    if (invalid) return json({ error: `Invalid contribution: ${invalid}` }, 400, req)

    for (const t of access.throttles) {
      const throttle = await checkAndIncrement(supabaseAdmin, t.key, t.limit, { windowSeconds: t.windowSeconds })
      if (!throttle.allowed) return tooMany(throttle.retryAfterSec, req)
    }

    if (type === 'event_report') {
      // A report on an event that does not exist would fail the foreign key as a 500.
      const { data: target, error: targetError } = await supabaseAdmin
        .from('calendar_events').select('id').eq('id', reference_id).maybeSingle()
      if (targetError) throw targetError
      if (!target) return json({ error: 'Event not found' }, 404, req)
    }

    // An anonymous sender cannot see what they already sent, so the same form sent
    // twice (a double click, a retry) would sit in the queue twice. Answer the
    // pending duplicate as if it were new and store nothing.
    if (!userId && await findAnonymousDuplicate(supabaseAdmin, type, reference_id, payload)) {
      return json({ data: null }, 200, req)
    }

    let result

    if (type === 'event_report') {
      // calendar_event_reports schema:
      //   id (uuid, default gen_random_uuid())
      //   calendar_event_id (uuid, NOT NULL)
      //   field (text, NOT NULL) — which field is being reported
      //   old_value (text, nullable)
      //   suggested_value (text, nullable)
      //   source_url (text, nullable)
      //   note (text, nullable)
      //   status (text, NOT NULL, default 'pending')
      //   created_at (timestamptz, NOT NULL, default now())
      //   reviewed_at (timestamptz, nullable)
      //   user_id (uuid, nullable)
      const row = {
        calendar_event_id: reference_id,
        user_id: userId,
        field: payload.field ?? 'general',
      }
      if (payload.old_value !== undefined)       row.old_value = payload.old_value
      if (payload.suggested_value !== undefined) row.suggested_value = payload.suggested_value
      if (payload.source_url !== undefined)      row.source_url = payload.source_url
      if (payload.note !== undefined)            row.note = payload.note

      const { data, error } = await supabaseAdmin
        .from('calendar_event_reports')
        .insert(row)
        .select()
        .single()
      if (error) throw error
      result = data

    } else if (type === 'event_submission') {
      // calendar_events schema (safe subset for community submissions):
      //   name (text, NOT NULL)
      //   date (date, NOT NULL)
      //   source (text, NOT NULL) — use 'community'
      //   status (text, nullable, default 'pending')
      //   submitted_by (uuid, nullable)
      //   location (text, nullable)
      //   voivodeship (text, nullable)
      //   registration_url (text, nullable)
      //   website (text, nullable)
      const row = {
        source: 'community',
        status: 'pending',
        submitted_by: userId,
        name: payload.name,
        date: payload.date,
      }
      if (payload.location !== undefined)              row.location = payload.location
      if (payload.voivodeship !== undefined)            row.voivodeship = payload.voivodeship
      if (payload.registration_url !== undefined)       row.registration_url = payload.registration_url
      if (payload.website !== undefined)                row.website = payload.website
      if (payload.regulamin_url !== undefined)          row.regulamin_url = payload.regulamin_url
      if (payload.distances !== undefined)              row.distances = payload.distances
      if (payload.event_type !== undefined)             row.event_type = payload.event_type
      if (payload.price_from !== undefined)             row.price_from = payload.price_from
      if (payload.price_to !== undefined)               row.price_to = payload.price_to
      if (payload.registration_deadline !== undefined)  row.registration_deadline = payload.registration_deadline
      if (payload.lat !== undefined)                    row.lat = payload.lat
      if (payload.lng !== undefined)                    row.lng = payload.lng

      const { data, error } = await supabaseAdmin
        .from('calendar_events')
        .insert(row)
        .select()
        .single()
      if (error) throw error
      result = data

    } else {
      // general_feedback schema:
      //   id (uuid, default gen_random_uuid())
      //   category (text, NOT NULL)
      //   message (text, NOT NULL)
      //   email (text, nullable)
      //   status (text, NOT NULL, default 'pending')
      //   admin_note (text, nullable)
      //   created_at (timestamptz, NOT NULL, default now())
      //   reviewed_at (timestamptz, nullable)
      //   user_id (uuid, nullable)
      const row = {
        user_id: userId,
        category: payload.category ?? 'general',
        message: payload.message,
      }

      const { data, error } = await supabaseAdmin
        .from('website_feedback')
        .insert(row)
        .select()
        .single()
      if (error) throw error
      result = data
    }

    if (userId) await checkAndAwardBadges(supabaseAdmin, userId)

    // An anonymous sender gets nothing back: the row is the admin's to read, and
    // a duplicate must answer exactly as a new row does.
    return json({ data: userId ? result : null }, 200, req)
  } catch (err) {
    // The database's own text stays in the log, never in an answer anybody can read.
    console.error('submit-contribution:', err?.message)
    return json({ error: 'Nie udało się zapisać zgłoszenia.' }, 500, req)
  }
})
