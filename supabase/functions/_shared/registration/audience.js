// Who an organizer message reaches. Plain ESM: runs in Deno and Node.
import { registrationRole } from './group.js'

const STATUSES = {
  confirmed: ['confirmed'],
  awaiting: ['pending_payment'],
  all: ['confirmed', 'pending_payment'],
}
const TEAM_SCOPES = new Set(['members', 'captains'])

const normalize = (email) => (email ?? '').trim().toLowerCase()

/**
 * One recipient per address. A minor is written to through the guardian alone, so a minor whose
 * guardian address is gone (account deleted, 30-day purge) reaches nobody.
 * @param {object[]} rows  `registrations` rows (id, status, category_id, email, the guardian
 *   columns, team_id, and `expires_at`, the order's deadline, on a pending row), each with `is_captain` from teams.captain_registration_id
 * @param {object} filter
 * @param {string[]} [filter.categoryIds] empty or absent means every competition
 * @param {'confirmed'|'awaiting'|'all'} filter.status
 * @param {'members'|'captains'} filter.teams  'captains' drops the other members of a team and
 *   leaves individual entries in: narrow to team competitions with categoryIds
 * @param {Date} [now] a pending order past `expires_at` is skipped: entryStatusKey already calls it expired
 * @returns {{ email: string, registrationIds: string[], toRole: 'runner'|'guardian' }[]} in order of
 *   first appearance. toRole is the SendGrid tag role (emailTags.js): 'guardian' when every entry
 *   the address stands for is a child's, else 'runner' (a parent with their own entry reads as runner).
 */
export function resolveAudience(rows, { categoryIds = [], status, teams }, now = new Date()) {
  // A filter nobody recognises must not fall through to everybody.
  const statuses = STATUSES[status]
  if (!statuses) throw new Error('invalid_status')
  if (!TEAM_SCOPES.has(teams)) throw new Error('invalid_teams')

  const recipients = new Map()
  for (const row of rows) {
    if (!statuses.includes(row.status)) continue
    if (row.status === 'pending_payment' && row.expires_at && new Date(row.expires_at) <= now) continue
    if (categoryIds.length > 0 && !categoryIds.includes(row.category_id)) continue
    if (teams === 'captains' && row.team_id && !row.is_captain) continue
    const minor = registrationRole(row) === 'minor'
    const email = normalize(minor ? row.guardian_email : row.email)
    if (!email) continue
    if (!recipients.has(email)) recipients.set(email, { email, registrationIds: [], toRole: 'guardian' })
    const r = recipients.get(email)
    r.registrationIds.push(row.id)
    if (!minor) r.toRole = 'runner'
  }
  return [...recipients.values()]
}
