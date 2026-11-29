// The numbered team list of the Zespoły tab and its printout. Teams are numbered 1..N across the
// event's relay categories (category order, then team label), so the operator can hand out
// batons numbered the same way. The captain is the participant whose registration_id is the
// team's captain_registration_id (GET /events/:id/team-captains); a team made on the host, or
// one whose captain is not on this host, has none.
import { teamLabelText } from './teamGroups.js'

const cmp = (a, b) => (a || '').localeCompare(b || '', 'pl', { sensitivity: 'base' })
const byBibThenName = (a, b) =>
  (a.bibNumber ?? Infinity) - (b.bibNumber ?? Infinity) || cmp(a.lastName, b.lastName) || cmp(a.firstName, b.firstName)

export function teamRoster(categories, participants, labels, captains = {}) {
  let n = 0
  return (categories || []).map(cat => {
    const ids = [...new Set((participants || []).filter(p => p.teamId && p.categoryId === cat.id).map(p => p.teamId))]
    const teams = ids
      .map(teamId => {
        const members = participants.filter(p => p.teamId === teamId).sort(byBibThenName)
        const captain = members.find(p => p.registrationId && p.registrationId === captains[teamId]) || null
        return {
          teamId,
          text: teamLabelText(labels.get(teamId)) || '—',
          captain,
          members: captain ? [captain, ...members.filter(p => p !== captain)] : members,
        }
      })
      .sort((a, b) => cmp(a.text, b.text) || cmp(a.teamId, b.teamId))
      .map(t => ({ ...t, number: ++n }))
    return { category: cat, teams }
  })
}

export const personText = (p) => [p.firstName, p.lastName].filter(Boolean).join(' ')
export const bibText = (p) => (p?.bibNumber != null ? `#${p.bibNumber}` : '')
