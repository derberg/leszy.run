// POST { registrationId } — a new consent link for an added adult (Plan 4, ruling 5), or for a team's
// child whose parent is not the captain, sent to that parent (consentRecipient).
// Allowed for the person who registered them (registered_by_profile_id, RA5) or an owner/admin
// of the event's club (loadOrganizerEvent on the registration's event: an outsider or a disabled
// club gets 404, and so does a plain member, P2-R20). The token is rotated, so the previous link
// stops working, and the e-mail goes out as „Przypomnienie: …”. consent-remind:<id> allows 3 per
// registration per 24 h, whoever asks; the automatic reminder does not count (D4-24). Every
// refusal that can be decided first (not authorized, not awaiting, the link used or expired) is
// answered before a slot is claimed, and a link that went meanwhile (409) gives its slot back
// (release_throttle_slot). A refused e-mail (502) keeps it: every retry rotates the token and
// calls the sender, so it stays under the 3 per 24 h.
//
// → 200 { data: { status: 'sent' } }
//   401 no session; 404 unknown, not yours, or a member; 409 not_awaiting (accepted, signed in
//   the office, cancelled, or the link expired); 429 „Przypomnienie zostało już wysłane. Spróbuj
//   jutro.”, or code too_soon „E-mail wysłaliśmy przed chwilą. …” within 15 minutes of the last e-mail
//   (emailed_at, and consent-remind-gap:<id> against two clicks at once); 502 the e-mail was not accepted (the old link is dead all the same).
// An organizer's reminder is logged (organizer_actions 'consent_reminded').
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { checkAndIncrement } from '../_shared/throttle.js'
import { logOrganizerAction } from '../_shared/organizer.js'
import { isUuid, loadOrganizerEvent } from '../_shared/registration/organizerEvent.js'
import { json, NOT_FOUND } from '../_shared/registration/registrationRequest.js'
import { rotateAndSend } from '../_shared/registration/consentRequests.js'
import { consentRecipient } from '../_shared/registration/group.js'
import { pluralPl } from '../_shared/registration/plural.js'

const REMIND_LIMIT = 3
// Every e-mail kills the link before it, so the next one waits: 15 minutes after the last e-mail.
const GAP = 15 * 60
const DAY = 24 * 3600
const NOT_AWAITING = { error: 'To zgłoszenie nie czeka na akceptację regulaminu.', code: 'not_awaiting' }

Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }

  try {
    const session = await getSession(req, admin)
    if (!session) return json({ error: 'Authorization required' }, 401, req)

    const registrationId = body?.registrationId
    if (!isUuid(registrationId)) return json(NOT_FOUND, 404, req)
    const { data: reg, error } = await admin.from('registrations')
      .select('id, event_id, registered_by_profile_id, status, consent_state, email, profile_id, guardian_name, guardian_email, guardian_profile_id, guardian_removed_at, guardian_named').eq('id', registrationId).maybeSingle()
    if (error) throw error
    if (!reg) return json(NOT_FOUND, 404, req)

    // organizer_transfer stores the acting organizer as registered_by_profile_id (M-4 in
    // my-event-registrations). That entry was never "registered by" them as a payer: they may
    // remind only while they still hold owner/admin, which the organizer path checks, so an admin
    // removed from the club since can no longer rotate the runner's consent link.
    let registrant = reg.registered_by_profile_id != null && reg.registered_by_profile_id === session.userId
    if (registrant) {
      const { data: moved, error: tErr } = await admin.from('transfers').select('id')
        .eq('new_registration_id', reg.id).eq('kind', 'organizer').limit(1)
      if (tErr) throw tErr
      if (moved?.length) registrant = false
    }
    let organizer = null
    if (!registrant) {
      const access = await loadOrganizerEvent(admin, reg.event_id, session, { req })
      if (access instanceof Response) return access
      if (!['owner', 'admin'].includes(access.role)) return json(NOT_FOUND, 404, req)
      organizer = access
    }

    if (reg.status !== 'confirmed' || reg.consent_state !== 'awaiting' || !consentRecipient(reg)) return json(NOT_AWAITING, 409, req)
    // A spent or expired link cannot be rotated (rotate_consent_request); no request at all is the
    // crash window, which rotateAndSend issues.
    const { data: request, error: qErr } = await admin.from('consent_requests')
      .select('used_at, expires_at, emailed_at').eq('registration_id', reg.id).maybeSingle()
    if (qErr) throw qErr
    if (request && (request.used_at || Date.parse(request.expires_at) <= Date.now())) return json(NOT_AWAITING, 409, req)

    // The last e-mail of any kind (the first request, an edited address, the automatic reminder) starts
    // the gap; the slot below is the check two clicks at once cannot both pass. Fail closed.
    const tooSoon = (seconds) => {
      const minutes = Math.max(1, Math.ceil(seconds / 60))
      return json({
        error: `E-mail wysłaliśmy przed chwilą. Następny możesz wysłać za ${minutes} ${pluralPl(minutes, 'minutę', 'minuty', 'minut')}.`,
        code: 'too_soon',
      }, 429, req, { 'retry-after': String(Math.ceil(seconds)) })
    }
    const since = request?.emailed_at ? (Date.now() - Date.parse(request.emailed_at)) / 1000 : Infinity
    if (since < GAP) return tooSoon(GAP - since)
    const gapSlot = `consent-remind-gap:${reg.id}`
    const gap = await checkAndIncrement(admin, gapSlot, 1, { windowSeconds: GAP })
    if (!gap.allowed) return tooSoon(gap.retryAfterSec)
    const released = ({ error: rErr }) => {
      if (rErr) console.error(`remind-consent ${reg.id}: slot not released:`, rErr.message)
    }
    // The whole row: a click refused meanwhile counted too, so giving back one would keep the gap.
    const endGap = async () => released(await admin.from('otp_throttle').delete().eq('key', gapSlot))

    // Fail closed: this sends e-mail to a third party.
    const slot = `consent-remind:${reg.id}`
    const throttle = await checkAndIncrement(admin, slot, REMIND_LIMIT, { windowSeconds: DAY })
    if (!throttle.allowed) {
      await endGap()
      return json({ error: 'Przypomnienie zostało już wysłane. Spróbuj jutro.', code: 'throttled' }, 429, req,
        { 'retry-after': String(throttle.retryAfterSec) })
    }

    const outcome = await rotateAndSend(admin, reg.id, { reminder: true })
    // No e-mail went out: the gap is given back (a refused e-mail still keeps its daily slot).
    if (outcome !== 'sent') await endGap()
    if (outcome === 'not_awaiting') released(await admin.rpc('release_throttle_slot', { p_key: slot }))
    if (outcome === 'not_awaiting') return json(NOT_AWAITING, 409, req)
    if (organizer) {
      await logOrganizerAction(admin, req, {
        actorId: session.userId, clubId: organizer.settings.club_id, eventId: reg.event_id,
        action: 'consent_reminded', target: reg.id, payload: { sent: outcome === 'sent' },
      })
    }
    if (outcome === 'failed') {
      return json({ error: 'Nie udało się wysłać przypomnienia. Spróbuj ponownie później.', code: 'email_failed' }, 502, req)
    }
    return json({ data: { status: 'sent' } }, 200, req)
  } catch (err) {
    console.error('remind-consent error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
