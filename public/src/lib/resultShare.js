import { categoryView } from './resultsSnapshot.js'
import { resultLine } from './myResults.js'
import { formatDuration } from './formatDuration.js'
// Straight from the shared package's lib files: ../ui/index.js also exports JSX components, which node:test cannot load.
import { estimatePositions } from '../../../packages/ui/src/lib/positionEstimation.js'
import { anonymizedName } from '../../../packages/ui/src/lib/anonymizedName.js'
import { formatTeamMs } from '../../../packages/ui/src/lib/teamResults.js'

/**
 * What a shared link to /events/<slug>/results?nr=<bib> says about that runner: the same facts the
 * public results page shows, nothing more. Null while the runner is on course or unknown.
 * @param {object} snapshot - `/api/results` document
 * @param {string} bib - digits
 * @returns {null | { name, bib, categoryName, kind: 'individual'|'team', status: 'final'|'dnf'|'dsq'|'dns',
 *   position: number|null, time: string|null, teamName?: string, laps?: number }}
 */
export function resultShareLine(snapshot, bib) {
  if (!snapshot || !/^\d+$/.test(String(bib ?? ''))) return null
  const n = Number(bib)
  const shown = new Set(snapshot.categories.map(c => c.id))
  const matches = snapshot.participants.filter(p => shown.has(p.category_id) && Number(p.bib_number) === n
    && p.bib_number != null && p.bib_number !== '')
  if (matches.length !== 1) return null
  const p = matches[0]
  const view = categoryView(snapshot, p.category_id)
  if (!view.raceRun) return null
  const categoryName = view.category?.name ?? null
  const name = anonymizedName(p).displayName
  const base = { name, bib: n, categoryName }

  if (view.team) {
    const line = resultLine(snapshot, { participantId: p.id, categoryId: p.category_id })
    if (!line || line.kind !== 'team') return null
    const status = line.status === 'finished' ? 'final' : line.status === 'dnf' || line.status === 'dsq' ? line.status : null
    if (!status) return null
    return {
      ...base, kind: 'team', status, teamName: line.teamName, laps: line.completed,
      position: status === 'final' ? line.position : null,
      time: status === 'final' && line.totalMs != null ? formatTeamMs(line.totalMs) : null,
    }
  }

  const row = estimatePositions(view.results, view.checkpoints, view.observations)
    .find(r => r.participantId === p.id)
  if (!row) return null
  const type = row.positionType
  if (type === 'dns') return { ...base, kind: 'individual', status: 'dns', position: null, time: null }
  if (type === 'dnf' || type === 'dsq') return { ...base, kind: 'individual', status: type, position: null, time: null }
  if (type !== 'final') return null
  const ms = row.gunDurationMs ?? row.durationMs
  return {
    ...base, kind: 'individual', status: 'final', position: row.estimatedPosition,
    time: ms != null ? formatDuration(ms) : null,
  }
}
