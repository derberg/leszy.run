// Clubs with their founder and members for the admin "Statystyki" page, from
// raw Supabase rows. Pure, so it is tested without a database.

const ROLE_ORDER = { owner: 0, admin: 1, member: 2 }
const FOUNDING_WINDOW_MS = 60_000

// Somebody who never finished onboarding has no name and no username; the
// e-mail is then the only thing that says who it is. Otherwise it is not sent.
function person(profile) {
  if (!profile || profile.deleted_at) return { name: 'Usunięte konto', username: null }
  return { name: profile.display_name || profile.username || profile.email || 'Bez nazwy', username: profile.username ?? null }
}

// The founder is not always the owner: a club can be handed over. create-club
// logs the founder as the first `joined` with role `owner`. A club older than
// the log has no such row, so there it is whoever joined as the club was
// created. Neither found (the founder deleted the account): null.
function findFounder(club, members, log) {
  const first = log
    .filter((l) => l.event === 'joined' && l.role === 'owner')
    .sort((a, b) => new Date(a.occurred_at) - new Date(b.occurred_at))[0]
  if (first) return person(first.profile)
  const created = new Date(club.created_at).getTime()
  const original = members.find(
    (m) => m.joined_at && Math.abs(new Date(m.joined_at).getTime() - created) < FOUNDING_WINDOW_MS,
  )
  return original ? person(original.profile) : null
}

/**
 * @param {{ clubs: object[], members: object[], log: object[] }} raw rows of
 *   clubs, club_members and club_membership_log; the last two carry `profile`
 * @returns {object[]} newest club first; `memberCount` counts active members only
 */
export function buildClubDetails({ clubs, members, log }) {
  return [...clubs]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map((club) => {
      const all = members.filter((m) => m.club_id === club.id)
      const current = all
        .filter((m) => m.status === 'active' || m.status === 'pending')
        .sort((a, b) =>
          (a.status === 'pending') - (b.status === 'pending')
          || ROLE_ORDER[a.role] - ROLE_ORDER[b.role]
          || new Date(a.joined_at ?? 0) - new Date(b.joined_at ?? 0))
      return {
        id: club.id,
        name: club.name,
        createdAt: club.created_at,
        founder: findFounder(club, all, log.filter((l) => l.club_id === club.id)),
        memberCount: current.filter((m) => m.status === 'active').length,
        members: current.map((m) => ({
          id: m.user_id, ...person(m.profile), role: m.role, status: m.status, joinedAt: m.joined_at,
        })),
      }
    })
}
