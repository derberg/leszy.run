// The free registration's confirmation (register-free): one e-mail to the person who submitted,
// listing everybody they registered. Built here once for register-free's first send and for the
// organizer's re-send of a failed one (organizer-entry-action resend_email). Runs on the admin
// (service role) client; no address reaches a log.
import { sendEmail } from '../email.js'
import { mailTags } from '../emailTags.js'
import { eventPageUrl } from './slug.js'
import { freeConfirmationEmail } from './emails.js'
import { registrationRole } from './group.js'
import { CONSENT_EDIT_COLUMNS, canEditConsentEmail, editConsentEmailUrl } from './consentEmailEdit.js'
import { registeredByNames } from './registeredBy.js'

async function rows(query) {
  const { data, error } = await query
  if (error) throw error
  return data ?? []
}

// The registration_settings columns the e-mail reads.
export const FREE_CONFIRMATION_SETTINGS = 'event_id, name, slug, event_date, first_start_time, town_label, place_details, office_same_as_event, office_address, contact_email'

/**
 * The e-mail. `settings` carries FREE_CONFIRMATION_SETTINGS, `competitions` is a Map(category id →
 * { name, start_time }), `people` [{ registrationId, role, firstName, lastName, categoryId,
 * ageGroupLabel }] in the order the e-mail lists them. The office hours are read here; a failed read
 * lists none. So is each person's consent state as it is now, so a re-send names only who still waits.
 */
export async function freeConfirmationMail(admin, settings, { competitions, people, payerFirstName }) {
  const regs = new Map((await rows(admin.from('registrations').select(CONSENT_EDIT_COLUMNS)
    .in('id', people.map((p) => p.registrationId)))).map((r) => [r.id, r]))
  const page = `${eventPageUrl(settings.slug)}/zapisano`
  // The e-mail goes to whoever submitted, the registered_by of every entry of the request.
  const consentOf = (id) => {
    const r = regs.get(id)
    if (!r) return {}
    const mayEdit = canEditConsentEmail(r, { profileId: r.registered_by_profile_id, eventDate: settings.event_date })
    return { consentState: r.consent_state, editEmailUrl: mayEdit ? editConsentEmailUrl(page, id) : null }
  }
  const hours = await rows(admin.from('office_hours').select('starts_at, ends_at, note')
    .eq('event_id', settings.event_id).order('starts_at')).catch(() => [])
  const place = [settings.town_label, settings.place_details].filter(Boolean).join(', ')
  const startOf = (categoryId) => {
    const c = competitions.get(categoryId)
    return (c?.start_time ?? settings.first_start_time)?.slice(0, 5) ?? null
  }
  return freeConfirmationEmail({
    event: {
      name: settings.name, eventDate: settings.event_date, place,
      officePlace: settings.office_same_as_event ? place : settings.office_address, url: eventPageUrl(settings.slug),
      contactEmail: settings.contact_email ?? null,
    },
    people: people.map((p) => ({
      role: p.role, firstName: p.firstName, lastName: p.lastName,
      competition: competitions.get(p.categoryId)?.name, ageGroupLabel: p.ageGroupLabel,
      startTime: startOf(p.categoryId),
      ...consentOf(p.registrationId),
    })),
    payerFirstName,
    officeHours: hours,
  })
}

/**
 * Builds and sends the confirmation to `to`, tagged for the buyer (every entry of the submission).
 * → the sender's answer; throws when it could not be built or sent.
 */
export async function sendFreeConfirmation(admin, settings, { competitions, people, payerFirstName, to, registrationIds }) {
  const mail = await freeConfirmationMail(admin, settings, { competitions, people, payerFirstName })
  // To the person who submitted (no order on a free event), about every entry they made.
  const tags = mailTags({ kind: 'free_confirmation', toRole: 'buyer', eventId: settings.event_id, registrationIds })
  return sendEmail({ to, ...mail, tags })
}

const ROLE_RANK = { self: 0, adult: 1, minor: 2 }

/**
 * The organizer's re-send of a free registration's confirmation (resend_email), rebuilt from what
 * is stored. register-free mails the verified address of whoever submitted, which is the address of
 * the account it records as registered_by_profile_id on every entry of the request (register_free
 * reads the buyer address from that profile). The submission is every confirmed entry of the event
 * with that registered_by_profile_id and the same created_at (one transaction, one now()); the e-mail
 * lists them the runner first, then the other adults, then the children (the request's own order is
 * not stored). The greeting's name is the runner's own entry, else the name registeredByNames finds
 * for the registering account (the guardian name the children carry, the display name).
 * → { refused: 'not_resendable' } (no free entry, or not confirmed), { refused: 'no_address' } (the
 * registering account is gone), else { send }.
 */
export async function freeConfirmationResend(admin, registrationId) {
  const cols = 'id, event_id, category_id, order_id, status, created_at, first_name, last_name, age_group_label, ' +
    'profile_id, registered_by_profile_id, consent_state, guardian_name, guardian_profile_id, guardian_removed_at, guardian_named'
  const { data: reg, error } = await admin.from('registrations').select(cols).eq('id', registrationId).maybeSingle()
  if (error) throw error
  if (!reg || reg.order_id != null || reg.status !== 'confirmed') return { refused: 'not_resendable' }
  if (!reg.registered_by_profile_id) return { refused: 'no_address' }
  const { data: buyer, error: bErr } = await admin.from('profiles').select('email')
    .eq('id', reg.registered_by_profile_id).is('deleted_at', null).maybeSingle()
  if (bErr) throw bErr
  if (!buyer?.email) return { refused: 'no_address' }

  const group = (await rows(admin.from('registrations').select(cols)
    .eq('event_id', reg.event_id).eq('registered_by_profile_id', reg.registered_by_profile_id)
    .eq('created_at', reg.created_at).eq('status', 'confirmed').is('order_id', null)))
    .map((r) => ({ r, role: registrationRole(r) }))
    .sort((a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || a.r.id.localeCompare(b.r.id))
  const [settingsRow, comps, names] = await Promise.all([
    admin.from('registration_settings').select(FREE_CONFIRMATION_SETTINGS).eq('event_id', reg.event_id).single(),
    rows(admin.from('competitions').select('category_id, name, start_time').in('category_id', [...new Set(group.map((g) => g.r.category_id))])),
    registeredByNames(admin, [reg]),
  ])
  if (settingsRow.error) throw settingsRow.error
  const self = group.find((g) => g.role === 'self')
  const payerFirstName = self?.r.first_name ?? names(reg)?.split(/\s+/)[0] ?? null
  return {
    send: () => sendFreeConfirmation(admin, settingsRow.data, {
      competitions: new Map(comps.map((c) => [c.category_id, c])),
      people: group.map(({ r, role }) => ({
        registrationId: r.id, role, firstName: r.first_name, lastName: r.last_name, categoryId: r.category_id, ageGroupLabel: r.age_group_label,
      })),
      payerFirstName,
      to: buyer.email,
      registrationIds: group.map((g) => g.r.id),
    }),
  }
}
