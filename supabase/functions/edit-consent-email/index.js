// POST { registrationId, action: 'get' | 'save', email? } — „Popraw adres e-mail”: the person who
// registered somebody else corrects the address that person's consent request goes to (an added adult's
// own, or the named parent's of a team's child) while they have not accepted. The confirmation e-mail
// links straight to the field. The organizer's own edit stays in organizer-entry-action (edit_email).
//
//   get   → 200 { data: { field: 'email' | 'guardian_email', email } }: the address as it is now
//   save  → 200 { data: { field, sent } }: saved, the old link dead (registrant_edit_consent_email, one
//           transaction), and a new link e-mailed. `sent: false`: saved, but the e-mail was not accepted
//           (registration-jobs tries once more, and „Wyślij przypomnienie” works).
//   401 no session; 404 unknown, or not the session's own sign-up; 409 not_awaiting / not_editable (an
//   account is behind the address) / race_day / duplicate / email_retired; 422 invalid_email /
//   own_address / unchanged, each with `fields.email`; 429 throttled.
//
// Abuse: each save mails an address the caller typed, so 3 per entry and 10 per account per 24 h, both
// fail closed. The answers `duplicate` and `email_retired` tell something about somebody else's
// address (as does `not_editable` after a save that linked an account), so a refused save keeps the account's slot and gives back only the entry's. A suppression at
// SendGrid is never lifted here (the organizer's edit does that): a stranger's „unsubscribe” is not the
// registrant's to undo. No address reaches a log or the audit row.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { checkAndIncrement } from '../_shared/throttle.js'
import { isEmailRetired, RETIRED_EMAIL_MESSAGE } from '../_shared/deletedEmails.js'
import { isUuid } from '../_shared/registration/organizerEvent.js'
import { json, NOT_FOUND } from '../_shared/registration/registrationRequest.js'
import { EMAIL_INVALID_MESSAGE, isValidEmail } from '../_shared/registration/emailAddress.js'
import { canEditConsentEmail, CONSENT_EDIT_COLUMNS, consentEmailField } from '../_shared/registration/consentEmailEdit.js'
import { rotateAndSend } from '../_shared/registration/consentRequests.js'
import { releaseSlot } from '../_shared/registration/organizerMail.js'
import { transferredRegistrationIds } from '../_shared/registration/transfers.js'

const EDITS_PER_ENTRY = 3
const EDITS_PER_ACCOUNT = 10
const READS_PER_ACCOUNT = 120
const DAY = 24 * 3600

const REFUSALS = {
  not_awaiting: [409, 'To zgłoszenie nie czeka już na akceptację regulaminu.'],
  not_live: [409, 'To zgłoszenie nie jest już aktywne.'],
  not_editable: [409, 'Tego adresu nie można już zmienić. Napisz do organizatora zawodów.'],
  race_day: [409, 'Od dnia zawodów nie można już zmienić adresu e-mail.'],
  duplicate: [409, 'Ten adres e-mail ma już inne zgłoszenie na te zawody.'],
  email_retired: [409, RETIRED_EMAIL_MESSAGE],
  invalid_email: [422, EMAIL_INVALID_MESSAGE],
  own_address: [422, 'To Twój adres. Podaj adres osoby, która ma zaakceptować regulamin.'],
  unchanged: [422, 'Ten adres jest już zapisany.'],
}

Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }

  const refuse = (code) => {
    const [status, error] = REFUSALS[code]
    return json({ error, code, ...(status === 422 ? { fields: { email: error } } : {}) }, status, req)
  }
  const throttled = (t, error) => json({ error, code: 'throttled' }, 429, req, { 'retry-after': String(t.retryAfterSec ?? 60) })

  try {
    const session = await getSession(req, admin)
    if (!session) return json({ error: 'Authorization required' }, 401, req)
    const { registrationId, action } = body ?? {}
    if (!isUuid(registrationId)) return json(NOT_FOUND, 404, req)
    if (action !== 'get' && action !== 'save') return json({ error: 'Invalid action' }, 400, req)

    const { data: reg, error } = await admin.from('registrations').select(`${CONSENT_EDIT_COLUMNS}, event_id`).eq('id', registrationId).maybeSingle()
    if (error) throw error
    if (!reg || reg.registered_by_profile_id !== session.userId) return json(NOT_FOUND, 404, req)
    // An entry an organizer transfer created names its organizer here (M-4): never their sign-up.
    if ((await transferredRegistrationIds(admin, [reg.id])).get(reg.id) === 'organizer') return json(NOT_FOUND, 404, req)
    if (reg.status !== 'confirmed' || reg.consent_state !== 'awaiting') return refuse('not_awaiting')
    const field = consentEmailField(reg)
    if (!field) return refuse('not_editable')
    const { data: settings, error: sErr } = await admin.from('registration_settings').select('event_date').eq('event_id', reg.event_id).single()
    if (sErr) throw sErr
    // The address is neither shown nor changed from race day on (the RPC checks again under its locks).
    if (!canEditConsentEmail(reg, { profileId: session.userId, eventDate: settings.event_date })) return refuse('race_day')

    if (action === 'get') {
      const reads = await checkAndIncrement(admin, `consent-email-read:${session.userId}`, READS_PER_ACCOUNT, { windowSeconds: 3600 })
      if (!reads.allowed) return throttled(reads, 'Zbyt wiele prób. Spróbuj ponownie później.')
      return json({ data: { field, email: reg[field] } }, 200, req)
    }

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!isValidEmail(email)) return refuse('invalid_email')
    if (email === reg[field].trim().toLowerCase()) return refuse('unchanged')
    if (email === (session.email ?? '').trim().toLowerCase()) return refuse('own_address')

    const account = await checkAndIncrement(admin, `consent-email-edit-by:${session.userId}`, EDITS_PER_ACCOUNT,
      { windowSeconds: DAY, failOpen: false })
    if (!account.allowed) return throttled(account, 'Zbyt wiele zmian adresów w ciągu doby. Spróbuj ponownie jutro.')
    const entryKey = `consent-email-edit:${reg.id}`
    const entry = await checkAndIncrement(admin, entryKey, EDITS_PER_ENTRY, { windowSeconds: DAY, failOpen: false })
    if (!entry.allowed) return throttled(entry, 'Ten adres zmieniono już 3 razy w ciągu doby. Spróbuj ponownie jutro.')
    const giveBack = async () => {
      try { await releaseSlot(admin, entryKey)() } catch (err) { console.error('edit-consent-email: slot not given back:', err?.message) }
    }

    let saved
    try {
      if (await isEmailRetired(admin, email)) {
        await giveBack()
        return refuse('email_retired')
      }
      const { data, error: rpcErr } = await admin.rpc('registrant_edit_consent_email', {
        p_registration: reg.id, p_email: email, p_actor: session.userId,
      })
      if (rpcErr) {
        if (rpcErr.message !== 'not_found' && !REFUSALS[rpcErr.message]) throw rpcErr
        await giveBack()
        return rpcErr.message === 'not_found' ? json(NOT_FOUND, 404, req) : refuse(rpcErr.message)
      }
      saved = data
    } catch (err) {
      await giveBack()
      throw err
    }

    // The address is saved and the old link dead: a failed e-mail does not turn that into an error.
    let sent = false
    try {
      sent = await rotateAndSend(admin, reg.id, { reminder: false }) === 'sent'
    } catch (err) {
      console.error('edit-consent-email: new link not sent:', reg.id, err?.message)
    }
    return json({ data: { field: saved.field, sent } }, 200, req)
  } catch (err) {
    console.error('edit-consent-email error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
