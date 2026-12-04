import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { getCorsHeaders, guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { allRows } from '../_shared/registration/allRows.js'
import { exactEmailRows, shapeMyResults } from '../_shared/myResults.js'

function json(body, status, req) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' },
  })
}

const CHUNK = 100
const chunks = (ids) => {
  const out = []
  for (let i = 0; i < ids.length; i += CHUNK) out.push(ids.slice(i, i + CHUNK))
  return out
}
// An address as an ILIKE pattern that matches only itself (case-insensitive).
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

const PARTICIPANT_COLUMNS = 'id, event_id, category_id, first_name, last_name, registration_id, removed_at, deleted_at, email'

// POST {} → 200 { data: [{ eventId, slug, eventName, eventDate, entries: [{ participantId,
//   categoryId, firstName, lastName, label: 'self' | 'child' | 'imported' }] }] }
// „Wyniki” in the profile: the participants that are the session's, from a confirmed entry of its
// own, a confirmed entry of a child it is guardian of, or an imported participant whose address is
// the session's. Never an entry it only registered for somebody else. Only timed categories with a
// race run that started. Results themselves come from the public snapshots. 401 without a session.
Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })
  const session = await getSession(req, admin)
  if (!session) return json({ error: 'Authorization required' }, 401, req)

  try { await req.json() } catch { /* the body carries nothing */ }

  try {
    const me = session.userId
    // Two plain filters, never an .or() string built from ids or addresses.
    const mine = await allRows(() => admin.from('registrations')
      .select('id, profile_id, guardian_profile_id').in('status', ['confirmed']).eq('profile_id', me).order('id'))
    const guarded = await allRows(() => admin.from('registrations')
      .select('id, profile_id, guardian_profile_id').in('status', ['confirmed']).eq('guardian_profile_id', me).order('id'))
    // An adult entry at the session's own address (an office-signed or transferred entry with no
    // profile_id), the rule of actsOnEntry. A child's entry has no e-mail, so it never matches.
    let byEmail = []
    if (session.email) {
      byEmail = exactEmailRows(await allRows(() => admin.from('registrations')
        .select('id, profile_id, guardian_profile_id, email').in('status', ['confirmed'])
        .ilike('email', likeEscape(session.email)).order('id')), session.email)
        .map((r) => ({ ...r, own: true }))
    }
    const regs = [...new Map([...mine, ...guarded, ...byEmail].map((r) => [r.id, r])).values()]

    const participants = []
    for (const ids of chunks(regs.map((r) => r.id))) {
      participants.push(...await allRows(() => admin.from('participants').select(PARTICIPANT_COLUMNS)
        .in('registration_id', ids).order('id')))
    }
    if (session.email) {
      const byAddress = await allRows(() => admin.from('participants').select(PARTICIPANT_COLUMNS)
        .ilike('email', likeEscape(session.email)).is('registration_id', null).order('id'))
      participants.push(...exactEmailRows(byAddress, session.email))
    }
    const unique = [...new Map(participants.map((p) => [p.id, p])).values()]

    const eventIds = [...new Set(unique.map((p) => p.event_id).filter(Boolean))]
    const categoryIds = [...new Set(unique.map((p) => p.category_id).filter(Boolean))]
    const events = []
    for (const ids of chunks(eventIds)) {
      events.push(...await allRows(() => admin.from('events').select('id, name, date, slug').in('id', ids).order('id')))
    }
    const categories = []
    const runs = []
    for (const ids of chunks(categoryIds)) {
      categories.push(...await allRows(() => admin.from('categories').select('id, untimed').in('id', ids).order('id')))
      runs.push(...await allRows(() => admin.from('race_runs').select('id, category_id, status')
        .in('category_id', ids).in('status', ['active', 'finished']).order('id')))
    }

    return json({ data: shapeMyResults({ participants: unique, events, categories, runs, regs, userId: me }) }, 200, req)
  } catch (err) {
    console.error('my-results error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
