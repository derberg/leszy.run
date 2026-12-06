import { anonymizedName } from '../lib/anonymizedName.js'

const STATUS = {
  dns: { label: 'DNS', note: 'Nie wystartował(a).', tone: 'text-apex-muted' },
  dnf: { label: 'DNF', note: 'Nie ukończył(a) biegu.', tone: 'text-apex-red' },
  dsq: { label: 'DSQ', note: 'Zdyskwalifikowany(a).', tone: 'text-apex-red' },
}

const TEAM_STATUS = {
  dns: { ...STATUS.dns, note: 'Drużyna nie wystartowała.' },
  dnf: { ...STATUS.dnf, note: 'Drużyna nie ukończyła biegu.' },
  dsq: { ...STATUS.dsq, note: 'Drużyna zdyskwalifikowana.' },
}

const ACTION = 'h-10 px-3.5 whitespace-nowrap border border-apex-text-bright text-apex-text-bright text-xs font-bold tracking-widest uppercase hover:bg-apex-text-bright hover:text-apex-bg transition-colors'

/**
 * The one runner a results-page search found: place and time once they have
 * finished, the last checkpoint passed while they are on course.
 *
 * @param {object} participant - { bibNumber, firstName, lastName, deleted_at }
 * @param {string} categoryName
 * @param {object|null} summary - from runnerSummary(); null when the runner has no result yet
 * @param {Function} formatDuration - (ms) => display string
 * @param {Function} [onShare]
 * @param {string} [shareLabel] - button text, e.g. "Skopiowano link" after a copy
 * @param {Function} [onImage] - shows the „Obrazek” button next to the share one
 * @param {string} [imageLabel]
 * @param {boolean} [raceOver] - the run has ended: nothing more will arrive for this runner
 * @param {object|null} [team] - from runnerTeam(): a relay member is shown with the team's result,
 *   since their own row says nothing (DNS for every member of a relay in any order)
 */
export function RunnerResultCard({ participant, categoryName, summary, formatDuration, onShare, shareLabel = 'Udostępnij', onImage, imageLabel = 'Obrazek', raceOver = false, team = null }) {
  const { displayName, isAnonymized } = anonymizedName(participant)
  const type = summary?.positionType
  const status = team ? TEAM_STATUS[team.status] : STATUS[type]
  // A relay team that gave up keeps its place and laps, like on the results page.
  const finished = team ? team.position != null && (team.status === 'finished' || raceOver || !!status) : type === 'final'
  const onCourse = team ? !raceOver && team.status === 'racing' && !finished : !raceOver && (type === 'checkpoint' || type === 'started')
  const noResult = !finished && !status && !onCourse
  const position = team ? team.position : summary?.position

  const frame = finished
    ? 'border-apex-yellow bg-apex-yellow/10'
    : onCourse ? 'border-apex-cyan bg-apex-cyan/10' : 'border-apex-border-bright bg-apex-surface'

  return (
    <div className={`border-2 ${frame} p-3.5 flex flex-col gap-2.5`}>
      <div className="flex items-center gap-3.5">
        {(finished || (team && onCourse)) && position != null && (
          <span className={`font-display font-extrabold text-5xl leading-none ${finished ? 'text-apex-yellow' : 'text-apex-cyan'}`}>{position}.</span>
        )}
        <div className="flex-1 min-w-0 flex flex-col">
          <span className={`text-xl font-bold truncate ${isAnonymized ? 'italic text-apex-muted' : 'text-apex-text-bright'}`}>{displayName}</span>
          <span className="font-mono text-xs text-apex-muted">#{participant.bibNumber} · {categoryName}</span>
        </div>
        {onCourse && (
          <span className="flex items-center gap-1.5 font-mono text-xs font-bold tracking-widest uppercase text-apex-cyan whitespace-nowrap">
            <span className="inline-block w-2 h-2 rounded-full bg-apex-cyan animate-pulse" />
            Na trasie
          </span>
        )}
        {status && (
          <span className={`font-mono text-xs font-bold tracking-widest uppercase ${status.tone}`}>{status.label}</span>
        )}
      </div>

      {team && (
        <div className="text-[15px] text-apex-text-bright">Drużyna <span className="font-semibold">„{team.name}”</span></div>
      )}
      {team && team.completed > 0 && (
        <div className="flex items-baseline gap-3 flex-wrap">
          {team.totalMs != null && (
            <span className={`font-mono text-3xl font-bold ${finished ? 'text-apex-yellow' : 'text-apex-text-bright'}`}>{formatDuration(team.totalMs)}</span>
          )}
          <span className="font-mono text-sm text-apex-text">{team.completed} {team.legs ? 'zm.' : 'okr.'}</span>
        </div>
      )}
      {team && !team.legs && team.ownLaps > 0 && (
        <div className="text-sm text-apex-text">Własne okrążenia: <span className="font-mono font-bold text-apex-text-bright">{team.ownLaps}</span></div>
      )}
      {team && team.legs && team.ownMs != null && (
        <div className="text-sm text-apex-text">Własna zmiana: <span className="font-mono font-bold text-apex-text-bright">{formatDuration(team.ownMs)}</span></div>
      )}

      {!team && finished && (
        <div className="flex items-baseline gap-3 flex-wrap">
          <span className="font-mono text-3xl font-bold text-apex-yellow">{formatDuration(summary.gunDurationMs ?? summary.durationMs)}</span>
          {summary.gunDurationMs != null && summary.durationMs != null && summary.durationMs !== summary.gunDurationMs && (
            <span className="font-mono text-sm text-apex-text">netto {formatDuration(summary.durationMs)}</span>
          )}
        </div>
      )}

      {!team && onCourse && summary.lastCheckpoint?.splitMs != null && (
        <div className="text-[15px] text-apex-text-bright">
          <span className="text-apex-cyan font-semibold">{summary.lastCheckpoint.name}</span>{' '}
          <span className="font-mono">{formatDuration(summary.lastCheckpoint.splitMs)}</span>
        </div>
      )}
      {!team && onCourse && <div className="text-sm text-apex-text">Czas pojawi się tu sam po przekroczeniu mety.</div>}

      {status && <div className="text-sm text-apex-text">{status.note}</div>}
      {noResult && (
        <div className="text-sm text-apex-text">
          {raceOver ? 'Brak wyniku.' : 'Jeszcze nie wystartował(a). Czas pojawi się tu sam.'}
        </div>
      )}

      {(onShare || onImage) && (
        <div className="flex gap-2">
          {onShare && (
            <button type="button" onClick={onShare} className={ACTION}>{shareLabel}</button>
          )}
          {onImage && (
            <button type="button" onClick={onImage} className={ACTION}>{imageLabel}</button>
          )}
        </div>
      )}
    </div>
  )
}
