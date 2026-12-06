import { escapeAttr, polishDate, setAttr, SITE, truncate } from './eventShareMeta.js'
import { categoryView } from './resultsSnapshot.js'
import { teamShownStatus } from './resultImage.js'
import { formatDuration } from './formatDuration.js'
// Straight from the shared package's lib files: ../ui/index.js also exports JSX components, which node:test cannot load.
import { estimatePositions } from '../../../packages/ui/src/lib/positionEstimation.js'
import { anonymizedName } from '../../../packages/ui/src/lib/anonymizedName.js'
import { computeTeamResults, runnerTeam, teamRunners, formatTeamMs } from '../../../packages/ui/src/lib/teamResults.js'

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

  const cfg = view.team
  const raceOver = view.raceRun.status === 'finished'
  // The same inputs BibFinder's teamLine uses, so the image says what the card says.
  const teams = cfg ? computeTeamResults({
    mode: cfg.mode, results: view.results, laps: cfg.laps, teamNames: cfg.names, lapCount: cfg.lapCount ?? undefined,
    gunStartedAt: view.raceRun.started_at, raceFinished: raceOver,
  }) : null
  const t = teams ? runnerTeam(teams, p.id) : null
  // A runner with no team in a team category is shown as an individual, as the card does.
  if (t) {
    const status = teamShownStatus(t, raceOver)
    if (!status) return null
    const own = {
      legs: t.legs, ownLaps: t.legs ? 0 : t.ownLaps,
      ownTime: t.legs && t.ownMs != null ? formatTeamMs(t.ownMs) : null,
      // The results page's „Najszybsze okrążenie” row for this runner (any order only).
      bestLap: t.legs ? null : bestLapOf(teams, p.id),
    }
    if (status === 'dns') return { ...base, kind: 'team', status, teamName: t.name, position: null, time: null }
    return {
      ...base, kind: 'team', status, teamName: t.name, laps: t.completed, position: t.position ?? null, ...own,
      // The team's time ranks a fixed-order relay only; in any order the laps do.
      time: status === 'final' && t.legs && t.totalMs != null ? formatTeamMs(t.totalMs) : null,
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

function bestLapOf(teams, participantId) {
  const ms = teamRunners(teams, 'best').find(r => r.participantId === participantId)?.bestLapMs
  return ms != null ? formatTeamMs(ms) : null
}

const STATUS_LABEL = { dnf: 'DNF', dsq: 'DSQ', dns: 'DNS' }

/** What the runner did in a relay: their laps, or their leg's time; null when there is nothing to say. */
export function ownPart(line) {
  if (line.legs) return line.ownTime ? `zmiana ${line.ownTime}` : null
  return line.ownLaps > 0 ? `${line.ownLaps} okr.` : null
}

/** The own part as the title words it: laps, with the fastest lap when there is one. */
function ownTitlePart(line) {
  const own = ownPart(line)
  return line.bestLap && !line.legs ? [own, `najszybsze ${line.bestLap}`].filter(Boolean).join(', ') : own
}

/** The headline of a result link preview: "<who> — <outcome> | <event>". */
function resultTitle(line, eventName) {
  if (line.kind === 'team') {
    const own = ownTitlePart(line)
    let outcome = STATUS_LABEL[line.status]
    if (line.status === 'final') {
      outcome = [line.position != null ? `${line.position}. miejsce` : null,
        line.legs ? line.time : (line.laps != null ? `${line.laps} okr.` : null)].filter(Boolean).join(', ')
    } else if (line.position != null) {
      outcome = `${outcome}, ${line.position}. miejsce${line.laps != null ? `, ${line.laps} okr.` : ''}`
    }
    const team = `drużyna ${line.teamName}${outcome ? `: ${outcome}` : ''}`
    return `${line.name} — ${[own, team].filter(Boolean).join(' · ')} | ${eventName}`
  }
  let outcome = STATUS_LABEL[line.status]
  if (line.status === 'final') outcome = [line.position != null ? `${line.position}. miejsce` : null, line.time].filter(Boolean).join(', ')
  return `${[line.name, outcome].filter(Boolean).join(' — ')} | ${eventName}`
}

/**
 * The SPA shell with one runner's result in its link-preview tags, for
 * /events/<slug>/results?nr=<bib>. The canonical stays the plain results page
 * and the page is noindex: a personal result is for the link, not for search.
 * @param {string} shell
 * @param {NonNullable<ReturnType<typeof resultShareLine>>} line
 * @param {{ name: string, date: string, location?: string }} event - date ISO YYYY-MM-DD
 */
export function injectResultMeta(shell, line, event, slug) {
  const title = escapeAttr(resultTitle(line, event.name))
  const date = polishDate(event.date)
  const tail = ` Pomiar czasu i wyniki: LESZY.RUN`
  const where = [event.name, date, event.location].filter(Boolean).join(', ')
  const head = [line.categoryName, where].filter(Boolean).join(' · ')
  const description = escapeAttr(`${truncate(`${head}.`, 300 - tail.length)}${tail}`)
  const page = `${SITE}/events/${slug}/results`
  const image = `${SITE}/api/result-og?slug=${slug}&amp;nr=${line.bib}`

  let html = shell.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
  html = setAttr(html, /(<meta name="description" content=")[^"]*"/, description)
  html = setAttr(html, /(<meta name="robots" content=")[^"]*"/, 'noindex, follow')
  html = setAttr(html, /(<link rel="canonical" href=")[^"]*"/, page)
  html = setAttr(html, /(<meta property="og:title" content=")[^"]*"/, title)
  html = setAttr(html, /(<meta property="og:description" content=")[^"]*"/, description)
  html = setAttr(html, /(<meta property="og:url" content=")[^"]*"/, `${page}?nr=${line.bib}`)
  html = setAttr(html, /(<meta property="og:image" content=")[^"]*"/, image)
  html = setAttr(html, /(<meta property="og:image:alt" content=")[^"]*"/, title)
  html = setAttr(html, /(<meta name="twitter:title" content=")[^"]*"/, title)
  html = setAttr(html, /(<meta name="twitter:description" content=")[^"]*"/, description)
  html = setAttr(html, /(<meta name="twitter:image" content=")[^"]*"/, image)
  return html
}
