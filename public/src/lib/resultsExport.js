// The public results page's CSV and PDF export, built in the browser from the same results
// snapshot the page renders (`/api/results`). Every table holds only what the page shows: the
// same places (estimatePositions / computeTeamResults from @leszyrun/ui), the same anonymised
// names, no times for a DNS. Nothing is fetched or counted anew here.
import { categoryView, latestRun } from './resultsSnapshot.js'
import { formatDuration } from './formatDuration.js'
// Straight from the shared package's lib files: ../ui/index.js also exports JSX components, which node:test cannot load.
import { estimatePositions } from '../../../packages/ui/src/lib/positionEstimation.js'
import { computeTeamResults, teamRunners, formatTeamMs } from '../../../packages/ui/src/lib/teamResults.js'
import { anonymizedName } from '../../../packages/ui/src/lib/anonymizedName.js'
import { formatDistance } from '../../../packages/ui/src/lib/distance.js'

const RUNNER_STATUS = {
  final: 'Na mecie',
  dnf: 'DNF',
  dns: 'DNS',
  dsq: 'DSQ',
  'not-started': 'Oczekuje',
}
const TEAM_STATUS = {
  finished: 'Na mecie',
  racing: 'Na trasie',
  'not-started': 'Przed startem',
  dnf: 'DNF',
  dsq: 'DSQ',
  dns: 'DNS',
}

const nameOf = (p) => anonymizedName(p).displayName
const bibOf = (p) => (p?.bibNumber != null ? String(p.bibNumber) : '')
const genderOf = (p) => (p?.gender === 'M' || p?.gender === 'K' ? p.gender : '')

/**
 * One table per section: { title, columns: [{ key, title, weight, right? }], rows: [{ [key]: string }] }.
 * `weight` is the column's share of the PDF page width.
 */
function individualSection(view) {
  const { category, results, checkpoints, observations } = view
  // Checkpoint observations still order the runners still on course, as on the page; the
  // export itself carries no split times, only the result.
  const ranked = estimatePositions(results, checkpoints, observations)
  const columns = [
    { key: 'pos', title: 'Poz.', weight: 5, right: true },
    { key: 'bib', title: 'Nr', weight: 6, right: true },
    { key: 'name', title: 'Zawodnik', weight: 30 },
    { key: 'gender', title: 'Płeć', weight: 5 },
    { key: 'gun', title: 'Brutto', weight: 10, right: true },
    { key: 'net', title: 'Netto', weight: 10, right: true },
    { key: 'status', title: 'Status', weight: 10 },
  ]
  const rows = ranked.map(r => {
    const p = r.participant
    // A DNS never left the start line: no chip or gun time, as on the page.
    const dns = r.positionType === 'dns'
    return {
      pos: r.estimatedPosition != null ? String(r.estimatedPosition) : '',
      bib: bibOf(p),
      name: nameOf(p),
      gender: genderOf(p),
      gun: !dns && r.gunDurationMs ? formatDuration(r.gunDurationMs) : '',
      net: !dns && r.durationMs ? formatDuration(r.durationMs) : '',
      status: RUNNER_STATUS[r.positionType] ?? 'Na trasie',
    }
  })
  return [{ title: category?.name ?? '', columns, rows }]
}

function teamSections(view) {
  const { category, raceRun, results, team } = view
  const free = team.mode === 'relay_free'
  const lapMeters = free ? team.lapMeters ?? null : null
  const teams = computeTeamResults({
    mode: team.mode, results, laps: team.laps, teamNames: team.names, lapCount: team.lapCount ?? undefined,
    gunStartedAt: raceRun?.started_at, raceFinished: raceRun?.status === 'finished',
  })
  const teamColumns = [
    { key: 'pos', title: 'Poz.', weight: 4, right: true },
    { key: 'team', title: 'Drużyna', weight: 18 },
    { key: 'squad', title: 'Skład', weight: 32 },
    ...(free ? [{ key: 'laps', title: 'Okrążenia', weight: 7, right: true }] : []),
    ...(lapMeters ? [{ key: 'distance', title: 'Dystans', weight: 8, right: true }] : []),
    { key: 'time', title: 'Czas', weight: 9, right: true },
    { key: 'gap', title: 'Strata', weight: 10, right: true },
    { key: 'status', title: 'Status', weight: 8 },
  ]
  const teamRows = teams.map(t => ({
    pos: t.position != null ? String(t.position) : '',
    team: t.name,
    squad: (t.runners ?? t.members)
      .filter(m => m.participant)
      .map(m => {
        const bib = bibOf(m.participant)
        return `${nameOf(m.participant)}${bib ? ` (#${bib})` : ''}`
      })
      .join(', '),
    laps: String(t.completed ?? 0),
    distance: lapMeters && t.completed > 0 ? formatDistance(t.completed * lapMeters) : '',
    time: t.totalMs != null ? formatTeamMs(t.totalMs) : '',
    gap: t.gapLaps > 0 ? `−${t.gapLaps} okr.` : t.gapMs > 0 ? `+${formatTeamMs(t.gapMs)}` : '',
    status: TEAM_STATUS[t.status] ?? '',
  }))

  const runners = teamRunners(teams, free ? 'laps' : 'best')
  const runnerColumns = [
    { key: 'pos', title: 'Poz.', weight: 4, right: true },
    { key: 'bib', title: 'Nr', weight: 5, right: true },
    { key: 'name', title: 'Zawodnik', weight: 22 },
    { key: 'gender', title: 'Płeć', weight: 4 },
    { key: 'team', title: 'Drużyna', weight: 20 },
    ...(free
      ? [
          { key: 'laps', title: 'Okrążenia', weight: 8, right: true },
          ...(lapMeters ? [{ key: 'distance', title: 'Dystans', weight: 8, right: true }] : []),
          { key: 'best', title: 'Najlepsze okr.', weight: 10, right: true },
        ]
      : [
          { key: 'leg', title: 'Zmiana', weight: 7, right: true },
          { key: 'best', title: 'Czas zmiany', weight: 10, right: true },
        ]),
  ]
  const runnerRows = runners.map(r => ({
    pos: String(r.rank),
    bib: bibOf(r.participant),
    name: nameOf(r.participant),
    gender: genderOf(r.participant),
    team: r.teamName,
    laps: String(r.laps),
    distance: lapMeters && r.laps > 0 ? formatDistance(r.laps * lapMeters) : '',
    leg: r.leg != null ? String(r.leg) : '',
    best: r.bestLapMs != null ? formatTeamMs(r.bestLapMs) : '',
  }))

  const name = category?.name ?? ''
  return [
    { title: `${name} — drużyny`, columns: teamColumns, rows: teamRows },
    { title: `${name} — zawodnicy`, columns: runnerColumns, rows: runnerRows },
  ]
}

/**
 * Whether the event is over, which is when the results may be exported: every category the
 * page lists has a run and that run is finished. Once the event's day has passed, any run
 * counts, so a run the operator forgot to stop does not hold the export back for ever.
 * @param {object|null} snapshot `/api/results` document
 * @param {string[]} categoryIds every category the results page lists for the event
 * @param {boolean} isPastEvent the event's date is before today
 */
export function eventCompleted(snapshot, categoryIds, isPastEvent) {
  if (!snapshot || !categoryIds.length) return false
  const runs = categoryIds.map(id => latestRun(snapshot.raceRuns ?? [], id))
  if (isPastEvent) return runs.some(Boolean)
  return runs.every(r => r?.status === 'finished')
}

/**
 * The tables of the given categories, in order. A category with no started run has nothing to
 * export and is left out.
 * @param {object} snapshot `/api/results` document
 * @param {string[]} categoryIds
 */
export function resultsSections(snapshot, categoryIds) {
  const out = []
  for (const id of categoryIds) {
    const view = categoryView(snapshot, id)
    if (!view.raceRun) continue
    out.push(...(view.team ? teamSections(view) : individualSection(view)))
  }
  return out
}

// A cell starting with = + - @ (after spaces) is read as a formula by a spreadsheet: a quote
// defuses it, the same rule as the organizer's CSV (entriesCsv.js). A relay's time gap
// („+0:12.3”) is defused too, so Excel shows it with the quote in front.
const FORMULA = /^\s*[=+\-@]|^[\t\r]/
const csvCell = (v) => {
  let s = v == null ? '' : String(v)
  if (FORMULA.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

/**
 * One CSV for Polish Excel: UTF-8 BOM, `;`, every cell quoted. Each table starts with its title
 * row and its header; tables are separated by an empty line.
 * @param {{ name?: string, date?: string|null }} event
 * @param {Array} sections resultsSections() output
 */
export function resultsCsv(event, sections) {
  const lines = []
  lines.push([event?.name ?? '', event?.date ?? ''].map(csvCell).join(';'))
  for (const s of sections) {
    lines.push('')
    lines.push(csvCell(s.title))
    lines.push(s.columns.map(c => csvCell(c.title)).join(';'))
    for (const row of s.rows) lines.push(s.columns.map(c => csvCell(row[c.key])).join(';'))
  }
  return `﻿${lines.join('\r\n')}\r\n`
}

/** `wyniki-<event slug>[-<category name>].<ext>`, ASCII only. */
export function resultsFilename(slug, categoryName, ext) {
  const ascii = (s) => String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l').replace(/Ł/g, 'L')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const parts = ['wyniki', ascii(slug), categoryName ? ascii(categoryName) : ''].filter(Boolean)
  return `${parts.join('-')}.${ext}`
}
