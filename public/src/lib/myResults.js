import { categoryView } from './resultsSnapshot.js'
// Straight from the shared package's lib files: ../ui/index.js also exports JSX components, which node:test cannot load.
import { estimatePositions } from '../../../packages/ui/src/lib/positionEstimation.js'
import { computeTeamResults } from '../../../packages/ui/src/lib/teamResults.js'

/**
 * The line the profile's Wyniki tab shows for one entry, from one public results snapshot.
 * Ranking logic stays in @leszyrun/ui; this only picks the entry's row out of it.
 * @param {object} snapshot - `/api/results` document
 * @param {{ participantId: string, categoryId: string }} entry
 * @returns {null | { kind: 'individual', categoryName, status, position, durationMs }
 *   | { kind: 'team', categoryName, teamName, status, position, completed, totalMs, mode }}
 */
export function resultLine(snapshot, entry) {
  const view = categoryView(snapshot, entry.categoryId)
  if (!view.raceRun) return null
  const { results, raceRun, team } = view
  const categoryName = view.category?.name ?? null

  if (team) {
    const mine = results.find(r => r.participantId === entry.participantId)
    const teamId = mine?.participant?.teamId
    if (!teamId) return null
    const teams = computeTeamResults({
      mode: team.mode, results, laps: team.laps, teamNames: team.names, lapCount: team.lapCount ?? undefined,
      gunStartedAt: raceRun.started_at, raceFinished: raceRun.status === 'finished',
    })
    const t = teams.find(x => x.teamId === teamId)
    if (!t || t.status === 'dns') return null
    return {
      kind: 'team', categoryName, teamName: t.name, status: t.status, position: t.position ?? null,
      completed: t.completed, totalMs: t.totalMs ?? null, mode: team.mode,
    }
  }

  const row = estimatePositions(results, view.checkpoints, view.observations)
    .find(r => r.participantId === entry.participantId)
  if (!row || row.positionType === 'dns' || row.positionType === 'not-started') return null
  return {
    kind: 'individual', categoryName, status: row.positionType,
    position: row.positionType === 'final' ? row.estimatedPosition : null,
    durationMs: row.durationMs ?? row.gunDurationMs ?? null,
  }
}
