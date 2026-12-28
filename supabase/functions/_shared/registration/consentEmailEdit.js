// „Popraw adres e-mail”: who may correct the address a consent request goes to, and the link that opens
// the field. Read by the confirmation e-mails, the pages' reads (order-status, my-event-registrations,
// team-squad) and edit-consent-email, so an edit is never offered that the server refuses for these
// reasons. registrant_edit_consent_email decides under its locks. Plain ESM: runs in Deno and Node.
import { registrationRole } from './group.js'
import { warsawDayStart } from './dates.js'

/** The registrations columns canEditConsentEmail reads. */
export const CONSENT_EDIT_COLUMNS = 'id, status, consent_state, email, profile_id, registered_by_profile_id, ' +
  'guardian_name, guardian_email, guardian_profile_id, guardian_removed_at, guardian_named'

/** The column the request's address is in, or null when it is behind an account or there is none. */
export function consentEmailField(row) {
  const role = registrationRole(row)
  if (role === 'adult') return row.profile_id == null && row.email ? 'email' : null
  if (role === 'minor') {
    return row.guardian_named === true && row.guardian_profile_id == null && row.guardian_removed_at == null && row.guardian_email
      ? 'guardian_email' : null
  }
  return null
}

/**
 * Whether `profileId` may correct the address: their own sign-up, confirmed and still awaiting, an
 * address with no account behind it, before 00:00 Warsaw on race day. An entry an organizer transfer
 * created is the caller's to leave out (transferredRegistrationIds).
 */
export function canEditConsentEmail(row, { profileId, eventDate, now = new Date() }) {
  if (!profileId || row.registered_by_profile_id !== profileId) return false
  if (row.status !== 'confirmed' || row.consent_state !== 'awaiting') return false
  if (!eventDate || now >= warsawDayStart(eventDate)) return false
  return consentEmailField(row) != null
}

/** The page address that opens the field at that person: `pageUrl` + ?popraw=<registration id>. */
export const editConsentEmailUrl = (pageUrl, registrationId) =>
  (pageUrl ? `${pageUrl}?popraw=${encodeURIComponent(registrationId)}` : null)
