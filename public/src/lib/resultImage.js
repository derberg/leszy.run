// The „Obrazek” button of the results page: the story picture of a runner's
// result, from api/result-og.js.

const SHOWN = new Set(['final', 'dnf', 'dsq', 'dns'])

/**
 * What a relay member's team result shows, by the rule of RunnerResultCard:
 * 'final' once the team has a place and is done (or the run is over), the
 * status of a team that gave up or never started, null while it is racing.
 * @param {{ status: string, position: number|null }|null} team - from runnerTeam()
 * @param {boolean} raceOver - the run has ended
 * @returns {'final'|'dnf'|'dsq'|'dns'|null}
 */
export function teamShownStatus(team, raceOver) {
  if (!team) return null
  if (team.status === 'dns' || team.status === 'dnf' || team.status === 'dsq') return team.status
  return team.position != null && (team.status === 'finished' || raceOver) ? 'final' : null
}

/**
 * Whether there is a result to draw: a place and time, or a status. A runner
 * still on course gets none. A relay member's own row is DNS whatever the team
 * did, so with `team` (from runnerTeam()) the team decides, as the card does.
 */
export function hasResultImage(summary, bibNumber, { team = null, raceOver = false } = {}) {
  if (bibNumber == null) return false
  if (team) return teamShownStatus(team, raceOver) != null
  return SHOWN.has(summary?.positionType)
}

/** „Udostępnij” and „Obrazek” appear once the race is over, and only for a runner with a bib (the link needs it). */
export function canShareResult(bibNumber, raceOver) {
  return bibNumber != null && raceOver === true
}

export function resultImageUrl(slug, bibNumber) {
  return `/api/result-og?slug=${encodeURIComponent(slug)}&nr=${encodeURIComponent(bibNumber)}&v=story`
}

/** True when a response is the runner's PNG and not the site's fallback image. */
export function isResultImage(res) {
  return res.ok
    && (res.headers.get('content-type') || '').startsWith('image/png')
    && !(res.url || '').endsWith('/og-image.png')
}
