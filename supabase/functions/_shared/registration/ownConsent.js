// The acceptance without the e-mailed link: a signed-in person sees the entries that wait for them
// („Moje zapisy”, RA5, the event page) and accepts on /zgoda?zapis=<registration id>. The session is the
// proof the e-mail code otherwise gives: its address must be the one the request went to
// (sessionMatches). The acceptance itself is accept_consent_request, the link's own RPC, so the same
// consents are recorded the same way. No token ever leaves the server on this path.
import { json, NOT_FOUND } from './registrationRequest.js'
import { isUuid } from './organizerEvent.js'
import { GONE_ENTRY, GONE_LINK, sessionMatches } from './consentAccess.js'
import { newToken } from './tokens.js'

/** consent-own:<profile id> per hour, shared by consent-request and accept-consent. */
export const OWN_LIMIT = 120
export const ownKey = (session) => `consent-own:${session.userId}`

/** The registration ids waiting for this session's acceptance → Set. */
export async function awaitingMyConsent(admin, session) {
  const { data, error } = await admin.rpc('awaiting_consent_for', { p_profile_id: session.userId })
  if (error) throw error
  return new Set(data ?? [])
}

/**
 * The entry a session accepts without a link → { registration, tokenHash } or { response }: 404
 * unknown, malformed or not addressed to this session (one answer, so an id tells nothing); 410 used
 * | expired; 409 gone. tokenHash is null when no request was issued yet.
 */
export async function loadOwn(admin, req, session, registrationId) {
  const notFound = { response: json(NOT_FOUND, 404, req) }
  if (!isUuid(registrationId)) return notFound
  const { data: registration, error } = await admin.from('registrations').select('*').eq('id', registrationId).maybeSingle()
  if (error) throw error
  if (!registration || !sessionMatches(session, registration)) return notFound
  if (registration.status !== 'confirmed') return { response: json({ error: GONE_ENTRY, code: 'gone' }, 409, req) }
  const { data: request, error: rErr } = await admin.from('consent_requests')
    .select('token_hash, used_at, expires_at').eq('registration_id', registration.id).maybeSingle()
  if (rErr) throw rErr
  if (registration.consent_state !== 'awaiting' || request?.used_at) return { response: json({ error: GONE_LINK, code: 'used' }, 410, req) }
  if (request && Date.parse(request.expires_at) <= Date.now()) return { response: json({ error: GONE_LINK, code: 'expired' }, 410, req) }
  return { registration, tokenHash: request?.token_hash ?? null }
}

/**
 * The hash accept_consent_request spends for this entry: the live request's, whichever e-mail carries
 * it. With no request yet, one is issued with a token nobody holds; its e-mail never went out
 * (emailed_at NULL), so if the acceptance is refused the job still sends a link.
 */
export async function liveTokenHash(admin, registrationId) {
  const read = async () => {
    const { data, error } = await admin.from('consent_requests').select('token_hash').eq('registration_id', registrationId).maybeSingle()
    if (error) throw error
    return data?.token_hash ?? null
  }
  const held = await read()
  if (held) return held
  const { hash } = await newToken()
  const { error } = await admin.rpc('issue_consent_request', { p_registration_id: registrationId, p_token_hash: hash })
  if (error) throw error
  return read()
}
