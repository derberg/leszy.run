// The consent warning at check-in (admin participants table and Zespoły). An added adult or a
// named parent's child whose consent is still 'awaiting' is hidden from the public results
// (participants_public), and only Supabase knows it: consent lives on `registrations`, never on a
// host. So the host reads it per request and stores nothing, like the team names and captains
// (lib/teamNames.js), and answers only participant ids with a role, no name or address.
//
// The office mark is the „Podpisany w biurze” of the organizer panel (mark-consent-office edge
// function) for the desk at the race: the same RPC, mark_consent_office, which alone writes the
// consent_acceptances, then one organizer_actions row. The host has no user session, so the
// actor is the club's owner and the row's payload says { via: 'timing_host' }; ip and user agent
// are null (the request comes from the timing host, not from the organizer's browser).
import { bounded, SUPABASE_TIMEOUT_MS } from './teamNames.js'
import { fetchAllRows } from './fetchAllRows.js'
import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import { participants } from '../db/schema.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// A write waits longer than a read: the RPC takes locks. Should it time out after committing,
// the desk's retry gets 409 not_awaiting, which the admin panel takes as done.
export const OFFICE_TIMEOUT_MS = 10_000

const offline = () => ({ data: {}, online: false })

/**
 * 'minor' for a child's entry, else 'adult': the guardian fields of registrationRole
 * (supabase/functions/_shared/registration/group.js). An entry awaiting consent that is not a
 * child's is an added adult's.
 */
export function consentRole(row) {
  return row?.guardian_named === true || row?.guardian_name != null || row?.guardian_profile_id != null || row?.guardian_removed_at != null
    ? 'minor'
    : 'adult'
}

/** The host's live participants of the event that came from the online registration: ids only. */
export function consentLinks(db, eventId) {
  return db.select({ id: participants.id, registrationId: participants.registrationId }).from(participants).where(and(
    eq(participants.eventId, eventId), isNotNull(participants.registrationId),
    isNull(participants.removedAt), isNull(participants.deletedAt),
  ))
}

/**
 * @param {object|null} supabase  service-role client, or null when sync is not configured
 * @param {string} eventId
 * @param {{ id: string, registrationId: string|null }[]} links  the host's live participants of the event
 * @returns {Promise<{ data: Record<string, { role: 'adult'|'minor' }>, online: boolean }>}
 *   online is false when Supabase could not be asked; the panel then warns about nobody.
 */
export async function fetchConsentPending(supabase, eventId, links, { timeoutMs = SUPABASE_TIMEOUT_MS } = {}) {
  if (!supabase || !UUID_RE.test(String(eventId || ''))) return offline()
  let rows
  try {
    rows = await fetchAllRows(() => ({
      range: (from, to) => bounded(
        supabase.from('registrations')
          // guardian_name is read only to tell a child's entry (consentRole) and never leaves here.
          .select('id, guardian_named, guardian_name, guardian_profile_id, guardian_removed_at')
          .eq('event_id', eventId).eq('status', 'confirmed').eq('consent_state', 'awaiting')
          .order('id').range(from, to),
        timeoutMs,
      ),
    }), { label: 'registrations' })
  } catch (err) {
    console.warn(`[consentPending] read failed: ${err.message}`)
    return offline()
  }
  const roleOf = new Map(rows.map(r => [r.id, consentRole(r)]))
  const data = {}
  for (const p of links || []) {
    if (p?.registrationId && roleOf.has(p.registrationId)) data[p.id] = { role: roleOf.get(p.registrationId) }
  }
  return { data, online: true }
}

const NOT_FOUND = { status: 404, body: { error: 'Ten zawodnik nie ma zgłoszenia online.' } }
const UNREACHABLE = { status: 503, body: { error: 'Brak połączenia z Supabase — spróbuj ponownie.' } }

async function readOne(builder, timeoutMs) {
  const { data, error } = await bounded(builder, timeoutMs)
  if (error) throw new Error(error.message)
  return data
}

/**
 * Marks the registration signed on paper at the office.
 * @param {object|null} supabase
 * @param {{ registrationId: string, eventId: string }} target  the participant's registration and event
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function markConsentOffice(supabase, { registrationId, eventId }, { timeoutMs = SUPABASE_TIMEOUT_MS, writeTimeoutMs = OFFICE_TIMEOUT_MS } = {}) {
  if (!UUID_RE.test(String(registrationId || '')) || !UUID_RE.test(String(eventId || ''))) return NOT_FOUND
  if (!supabase) return { status: 503, body: { error: 'Supabase nie jest skonfigurowany.' } }
  let reg, settings, club
  try {
    reg = await readOne(supabase.from('registrations').select('id, event_id').eq('id', registrationId).maybeSingle(), timeoutMs)
    if (!reg || reg.event_id !== eventId) return NOT_FOUND
    settings = await readOne(supabase.from('registration_settings').select('club_id').eq('event_id', eventId).maybeSingle(), timeoutMs)
    if (!settings?.club_id) return NOT_FOUND
    club = await readOne(supabase.from('clubs').select('owner_id').eq('id', settings.club_id).maybeSingle(), timeoutMs)
  } catch (err) {
    console.warn(`[consentOffice] read failed: ${err.message}`)
    return UNREACHABLE
  }
  const actorId = club?.owner_id ?? null

  let done
  try {
    const { data, error } = await bounded(
      supabase.rpc('mark_consent_office', { p_registration_id: registrationId, p_actor: actorId }), writeTimeoutMs)
    if (error) throw new Error(error.message)
    done = data
  } catch (err) {
    console.warn(`[consentOffice] mark_consent_office failed: ${err.message}`)
    return UNREACHABLE
  }
  if (done !== true) {
    return { status: 409, body: { error: 'To zgłoszenie nie czeka na akceptację regulaminu.', code: 'not_awaiting' } }
  }

  // As logOrganizerAction: a failed audit row is logged, never undoes the mark.
  try {
    const { error } = await bounded(supabase.from('organizer_actions').insert({
      actor_id: actorId, club_id: settings.club_id, event_id: eventId, action: 'consent_office', target: registrationId,
      payload: { via: 'timing_host' }, ip: null, user_agent: null,
    }), timeoutMs)
    if (error) console.error(`[consentOffice] organizer_actions insert failed: ${error.message}`)
  } catch (err) {
    console.error(`[consentOffice] organizer_actions insert failed: ${err.message}`)
  }
  return { status: 200, body: { data: { consentState: 'office' } } }
}
