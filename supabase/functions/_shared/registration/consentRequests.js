// Consent requests (Plan 4): an adult registered by somebody else gets one e-mail with a
// single-use link to accept the regulamin (ruling 10: it is also the Art. 14 notice). A child in a
// team whose parent is not the captain is asked the same way, at the parent's address
// (consentRecipient: guardian_email), with the e-mail worded for a parent. Only a
// CONFIRMED registration awaiting consent gets one, so a paid group's adults are asked when the
// payment lands (settleConfirmOutcome), never while the order waits, and never for an expired
// or refunded one. issue_consent_request claims the row (insert … on conflict do nothing), so a
// replay (an IPN dpay sends again, a second caller) sends nothing.
//
// Reminders (remind-consent, and registration-jobs' automatic one 72 h before closes_at) and the
// job's re-send of a first e-mail that never went out all go through rotateAndSend: a new token,
// rotate_consent_request (the old link dies), then the e-mail. consent_requests.emailed_at is
// stamped after every e-mail the sender accepted, so the job knows which links nobody has.
//
// The token exists only in this process and in the e-mail: the database keeps its SHA-256
// (tokens.js), and nothing here logs it or the address. Runs on the admin (service role) client.
import { sendEmail } from '../email.js'
import { mailTags } from '../emailTags.js'
import { newToken } from './tokens.js'
import { consentRequestEmail } from './emails.js'
import { registeredByNames } from './registeredBy.js'
import { owedDetails } from './memberDetails.js'
import { consentRecipient, consentRecipientRole, registrationRole } from './group.js'

async function rows(query) {
  const { data, error } = await query
  if (error) throw error
  return data ?? []
}

const DEFAULT_SITE = 'https://www.leszy.run'

/**
 * The site the e-mail links point at: `site` when given, else PUBLIC_SITE_URL, else
 * https://www.leszy.run (as jobsRun.js does, m-3). A relative link in an e-mail goes nowhere, and
 * the request it carries is claimed already, so it would never be sent again.
 */
export function publicSite(site = null) {
  const raw = (site ?? globalThis.Deno?.env.get('PUBLIC_SITE_URL') ?? '').trim().replace(/\/+$/, '')
  return raw || DEFAULT_SITE
}

/** The consent page: the token travels in the fragment, never in the path or the query. */
export const consentLink = (site, token) => `${site}/zgoda#${token}`

/** „Moje zapisy”: a signed-in person accepts there without the link (ownConsent.js). */
export const myEntriesUrl = (site) => `${site}/profil/zapisy`

/** The runner data information of the event, which the consent e-mail links (Art. 14). */
export const dataInfoUrl = (site, slug) => `${site}/events/${encodeURIComponent(slug)}/informacja-o-danych`

// The contact columns and the role's are memberDetails.js's: whether the person still owes details.
// guardian_email: a child's request goes to the parent (consentRecipient).
const REG_COLUMNS = 'id, event_id, category_id, order_id, team_id, first_name, email, status, consent_state, registered_by_profile_id, ' +
  'profile_id, guardian_name, guardian_email, guardian_profile_id, guardian_removed_at, guardian_named, phone, city, club, ice_name, ice_phone, nationality'

/** Everything the e-mails of `regs` need besides the token: → (registration) → mail builder. */
async function mailContext(admin, regs, { registeredBy = null, site = null } = {}) {
  const events = [...new Set(regs.map((r) => r.event_id))]
  const cats = [...new Set(regs.map((r) => r.category_id))]
  const teamIds = [...new Set(regs.map((r) => r.team_id).filter(Boolean))]
  const [settingsRows, comps, names, teams] = await Promise.all([
    rows(admin.from('registration_settings')
      .select('event_id, name, slug, event_date, first_start_time, town_label, place_details, form_fields, closes_at').in('event_id', events)),
    rows(admin.from('competitions').select('category_id, name, start_time').in('category_id', cats)),
    registeredBy ? Promise.resolve(() => null) : registeredByNames(admin, regs),
    teamIds.length ? rows(admin.from('teams').select('id, name').in('id', teamIds)) : [],
  ])
  const settingsBy = new Map(settingsRows.map((s) => [s.event_id, s]))
  const compBy = new Map(comps.map((c) => [c.category_id, c]))
  const teamBy = new Map(teams.map((t) => [t.id, t]))
  const base = publicSite(site)
  return (r, token, { reminder = false } = {}) => {
    const settings = settingsBy.get(r.event_id)
    if (!settings) return null
    const comp = compBy.get(r.category_id) ?? {}
    return consentRequestEmail({
      event: {
        name: settings.name,
        eventDate: settings.event_date,
        place: [settings.town_label, settings.place_details].filter(Boolean).join(', ') || null,
      },
      person: { firstName: r.first_name },
      registeredBy: registeredBy ?? names(r),
      competition: { name: comp.name ?? null, startTime: (comp.start_time ?? settings.first_start_time)?.slice(0, 5) ?? null },
      link: consentLink(base, token),
      entriesUrl: myEntriesUrl(base),
      dataInfoUrl: dataInfoUrl(base, settings.slug),
      reminder,
      team: teamBy.get(r.team_id) ?? null,
      // Reminders too: a member who has not filled in their details is asked again, while /zgoda
      // still takes edits (consent-request and accept-consent stop at closes_at too).
      detailsOwed: Date.now() < Date.parse(settings.closes_at) && owedDetails(r, settings.form_fields ?? {}).length > 0,
      guardian: registrationRole(r) === 'minor' ? { name: r.guardian_name } : null,
    })
  }
}

// Sends; throws when the sender refused. Then stamps emailed_at on the request that still holds
// this token (a rotation meanwhile means another e-mail carries the live link).
async function deliver(admin, r, hash, mail) {
  // ref_id is the request (one per registration); a failed read only leaves it out.
  const { data: request } = await admin.from('consent_requests').select('id').eq('registration_id', r.id).maybeSingle()
  const tags = mailTags({ kind: 'consent_request', toRole: consentRecipientRole(r), eventId: r.event_id, registrationIds: [r.id], refId: request?.id ?? null })
  const res = await sendEmail({ to: consentRecipient(r), ...mail, noTracking: true, tags })
  if (res && res.ok === false) throw new Error(`e-mail not accepted (${res.status})`)
  const { error } = await admin.from('consent_requests').update({ emailed_at: new Date().toISOString() })
    .eq('registration_id', r.id).eq('token_hash', hash)
  if (error) console.error(`consent request ${r.id}: emailed_at not stamped:`, error.message)
}

/**
 * For each registration of `registrationIds` that is confirmed, awaiting consent and has an
 * address to ask (consentRecipient: the person's, or a child's guardian's): a fresh token, issue_consent_request, and the e-mail only when that call returned
 * true (this caller claimed the request). → the number of e-mails handed to the sender.
 * `registeredBy` (optional) names who registered, when the caller knows it; `site` overrides
 * PUBLIC_SITE_URL (the jobs pass theirs). Never throws: the registrations stand whatever
 * happens here; a failure is logged without address or token.
 */
export async function issueConsentRequests(admin, registrationIds, opts = {}) {
  return (await issueConsentRequestsReport(admin, registrationIds, opts)).sent
}

/**
 * issueConsentRequests, reporting → { sent, failed: [registrationId] }. `failed` lists the ids
 * whose request could not be issued (a database error before or in issue_consent_request), so
 * they are still without one; the registration-jobs sweep counts those (consent_issue_failed).
 * A request issued whose e-mail then failed is not in it: the job's re-send covers that one.
 */
export async function issueConsentRequestsReport(admin, registrationIds, { registeredBy = null, site = null } = {}) {
  const ids = [...new Set((registrationIds ?? []).filter(Boolean))]
  const failed = []
  if (!ids.length) return { sent: 0, failed }
  let sent = 0
  try {
    const regs = (await rows(admin.from('registrations').select(REG_COLUMNS)
      .in('id', ids).eq('status', 'confirmed').eq('consent_state', 'awaiting')))
      .filter((r) => consentRecipient(r))
    if (!regs.length) return { sent: 0, failed }
    const build = await mailContext(admin, regs, { registeredBy, site })

    for (const r of regs) {
      let issued = false
      try {
        const { token, hash } = await newToken()
        const { data, error } = await admin.rpc('issue_consent_request', { p_registration_id: r.id, p_token_hash: hash })
        if (error) throw error
        issued = true
        if (data !== true) continue // already issued (a replay), or no longer confirmed + awaiting
        const mail = build(r, token)
        if (!mail) continue
        await deliver(admin, r, hash, mail)
        sent++
      } catch (err) {
        // At most once here: emailed_at stays NULL, and registration-jobs re-sends the link
        // once (claim_consent_resends) after 10 minutes.
        if (!issued) failed.push(r.id)
        console.error(`consent request ${r.id} not sent:`, err?.message)
      }
    }
  } catch (err) {
    console.error('consent requests failed:', err?.message)
    // Nothing was issued past this point that we know of: count every id not reported yet.
    for (const id of ids) if (!failed.includes(id)) failed.push(id)
  }
  return { sent, failed }
}

/** issueConsentRequests for every registration of an order (a paid group, on confirmation). */
export async function issueOrderConsentRequests(admin, orderId, opts = {}) {
  try {
    const regs = await rows(admin.from('registrations').select('id').eq('order_id', orderId))
    return await issueConsentRequests(admin, regs.map((r) => r.id), opts)
  } catch (err) {
    console.error('consent requests for order failed:', err?.message)
    return 0
  }
}

/**
 * A new link for one registration: a fresh token, rotate_consent_request (the old link dies),
 * then the e-mail — „Przypomnienie: …” unless `reminder` is false (the job's re-send of a first
 * e-mail that never went out). A registration that is confirmed and awaiting but has no request
 * at all (the crash window) is issued one instead, sent as a first e-mail.
 * → 'sent' | 'not_awaiting' (accepted, office, cancelled, spent or expired) | 'failed' (the
 * e-mail was not accepted; the token is rotated all the same). Throws on a database error.
 */
export async function rotateAndSend(admin, registrationId, { reminder = true, site = null } = {}) {
  const { data: r, error } = await admin.from('registrations').select(REG_COLUMNS).eq('id', registrationId).maybeSingle()
  if (error) throw error
  if (!r || r.status !== 'confirmed' || r.consent_state !== 'awaiting' || !consentRecipient(r)) return 'not_awaiting'

  const { token, hash } = await newToken()
  const { data: rotated, error: rErr } = await admin.rpc('rotate_consent_request', { p_registration_id: r.id, p_token_hash: hash })
  if (rErr) throw rErr
  let first = !reminder
  if (rotated !== true) {
    const { data: existing, error: eErr } = await admin.from('consent_requests').select('id').eq('registration_id', r.id).maybeSingle()
    if (eErr) throw eErr
    if (existing) return 'not_awaiting'
    const { data: issued, error: iErr } = await admin.rpc('issue_consent_request', { p_registration_id: r.id, p_token_hash: hash })
    if (iErr) throw iErr
    if (issued !== true) return 'not_awaiting'
    first = true
  }

  try {
    // Read again after the rotation: an address corrected since the first read (it kills the link it
    // finds, edit-consent-email) must be the one this link goes to, never the old one.
    const { data: now, error: nErr } = await admin.from('registrations').select(REG_COLUMNS).eq('id', r.id).single()
    if (nErr) throw nErr
    if (!consentRecipient(now)) return 'not_awaiting'
    const build = await mailContext(admin, [now], { site })
    const mail = build(now, token, { reminder: !first })
    if (!mail) throw new Error('no event settings')
    await deliver(admin, now, hash, mail)
    return 'sent'
  } catch (err) {
    console.error(`consent link ${r.id} not sent:`, err?.message)
    return 'failed'
  }
}
