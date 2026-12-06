import { useState, useEffect, useMemo, useRef } from 'react'
import { useSearchParams, useParams } from 'react-router-dom'
import { useCategoryResults } from '../hooks/useCategoryResults.js'
import { useResultsSnapshot } from '../hooks/useResultsSnapshot.js'
import { formatDuration } from '../lib/formatDuration.js'
import { RunnerResultCard, estimatePositions, findRunners, runnerSummary, anonymizedName, computeTeamResults, runnerTeam, formatTeamMs } from '../ui/index.js'
import { canShareResult, hasResultImage, resultImageUrl, isResultImage } from '../lib/resultImage.js'

/**
 * "Znajdź swój wynik": type a bib (or a name) and see that runner's result,
 * whatever category they ran in. The bib is kept in the address as ?nr=, so
 * the link a runner shares opens on their own result.
 *
 * @param {string} eventId
 * @param {Array} categories - the categories shown on the page: [{ id, name }]
 * @param {Array} raceRuns - the event's runs, kept live by the page: [{ id, status, category_id }]
 * @param {boolean} isPastEvent
 */
export default function BibFinder({ eventId, categories, raceRuns, isPastEvent }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const [mode, setMode] = useState('bib')
  const [query, setQuery] = useState(() => searchParams.get('nr') || '')
  // Set by picking a runner from a list. Two categories can hand out the same
  // bib, and a runner can have no bib yet, so the bib alone cannot say who.
  const [selectedId, setSelectedId] = useState(null)
  // Resolving waits for typing to pause: "123" would otherwise open bib 1,
  // then 12, then 123, and load a category for each.
  const [settled, setSettled] = useState(query)
  const inputRef = useRef(null)

  const categoryIds = useMemo(() => categories.map(c => c.id), [categories])
  const categoryName = useMemo(() => Object.fromEntries(categories.map(c => [c.id, c.name])), [categories])

  // The roster comes with the results snapshot, null until it arrives.
  const snapshot = useResultsSnapshot(eventId)
  const participants = useMemo(() => {
    if (!snapshot) return null
    const shown = new Set(categoryIds)
    return snapshot.participants
      .filter(p => shown.has(p.category_id))
      .map(p => ({ ...p, bibNumber: p.bib_number, firstName: p.first_name, lastName: p.last_name }))
  }, [snapshot, categoryIds])

  useEffect(() => {
    const t = setTimeout(() => setSettled(query), 300)
    return () => clearTimeout(t)
  }, [query])

  // Keep ?nr= in step with a bib search, without adding history entries.
  // It follows the settled query, so the address changes once per pause and
  // not on every keystroke. searchParams is a dependency too: a redirect on
  // this page navigates without it.
  useEffect(() => {
    const nr = mode === 'bib' ? settled.trim().replace(/^#/, '') : ''
    if ((searchParams.get('nr') || '') === nr) return
    const next = new URLSearchParams(searchParams)
    if (nr) next.set('nr', nr)
    else next.delete('nr')
    setSearchParams(next, { replace: true })
  }, [mode, settled, searchParams]) // eslint-disable-line react-hooks/exhaustive-deps

  const matches = participants ? findRunners(participants, settled, mode) : []
  const trimmed = query.trim()
  const typing = query !== settled
  const found = (selectedId && participants?.find(p => p.id === selectedId))
    || (matches.length === 1 ? matches[0] : null)

  // The run a category is on, from the page's live list, so the card reloads
  // when a category starts and stops promising updates once it is over.
  const runFor = (categoryId) => {
    const runs = (raceRuns || []).filter(r => r.category_id === categoryId)
    return runs.find(r => r.status === 'active') || runs.find(r => r.status === 'finished') || null
  }

  const type = (value) => {
    setSelectedId(null)
    setQuery(value)
  }

  const switchMode = (next) => {
    setMode(next)
    type('')
    inputRef.current?.focus()
  }

  const pick = (p) => {
    setSelectedId(p.id)
    if (p.bibNumber != null) {
      setMode('bib')
      setQuery(String(p.bibNumber))
      setSettled(String(p.bibNumber))
    }
  }

  return (
    <div className="w-full md:max-w-xl md:mx-auto bg-apex-surface border border-apex-border px-4 py-3 mb-6 flex flex-col gap-2.5">
      <label htmlFor="bib-finder" className="font-mono text-[11px] font-semibold tracking-[0.15em] uppercase text-apex-yellow-dim">
        Znajdź swój wynik
      </label>
      <div className={`flex items-center gap-2.5 border-2 h-13 pl-3 pr-1 bg-apex-surface ${trimmed ? 'border-apex-yellow' : 'border-apex-text-bright'}`}>
        <span aria-hidden="true" className="font-mono text-xl font-bold text-apex-dim">{mode === 'bib' ? '#' : ''}</span>
        <input
          id="bib-finder"
          ref={inputRef}
          type="search"
          inputMode={mode === 'bib' ? 'numeric' : 'text'}
          pattern={mode === 'bib' ? '[0-9]*' : undefined}
          autoComplete="off"
          enterKeyHint="search"
          placeholder={mode === 'bib' ? 'Numer startowy' : 'Imię lub nazwisko'}
          value={query}
          onChange={e => type(mode === 'bib' ? e.target.value.replace(/[^0-9]/g, '') : e.target.value)}
          className={`flex-1 min-w-0 bg-transparent outline-none text-xl font-bold text-apex-text-bright placeholder:text-apex-dim placeholder:font-semibold [&::-webkit-search-cancel-button]:hidden ${mode === 'bib' ? 'font-mono' : ''}`}
        />
        {query && (
          <button type="button" aria-label="Wyczyść" onClick={() => { type(''); inputRef.current?.focus() }}
            className="w-11 h-11 flex items-center justify-center text-apex-muted hover:text-apex-text-bright">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        )}
      </div>
      <button type="button" onClick={() => switchMode(mode === 'bib' ? 'name' : 'bib')}
        className="self-start text-sm font-semibold text-apex-yellow underline underline-offset-4">
        {mode === 'bib' ? 'albo szukaj po nazwisku' : 'wróć do numeru startowego'}
      </button>

      <div aria-live="polite" className="flex flex-col gap-2.5">
      {trimmed && participants === null && (
        <div className="h-24 bg-apex-surface-2 animate-pulse" />
      )}

      {found && (() => {
        const run = runFor(found.category_id)
        // The run decides when there is one: a night race is still on after
        // midnight, when the event date is already in the past.
        const raceOver = run ? run.status === 'finished' : isPastEvent
        // Keyed by category and run: another bib in the same category reuses
        // the loaded data, and a category that starts gets a fresh load.
        return (
          <FoundRunner key={`${found.category_id}:${run?.id ?? 'none'}`} eventId={eventId}
            participant={found} categoryName={categoryName[found.category_id]} raceOver={raceOver} />
        )
      })()}

      {!found && matches.length > 1 && (
        <ul className="border border-apex-border divide-y divide-apex-border">
          {matches.slice(0, 20).map(p => (
            <li key={p.id}>
              <button type="button" onClick={() => pick(p)}
                className="w-full flex items-center gap-3 px-3 py-2.5 min-h-11 text-left hover:bg-apex-surface-2">
                <span className="font-mono text-sm font-bold text-apex-text-bright w-12">{p.bibNumber != null ? `#${p.bibNumber}` : ''}</span>
                <span className="flex-1 min-w-0 flex flex-col">
                  <span className="font-bold text-apex-text-bright truncate">{anonymizedName(p).displayName}</span>
                  <span className="text-xs text-apex-muted">{categoryName[p.category_id]}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {participants && trimmed && !typing && !found && matches.length === 0 && (mode === 'bib' || trimmed.length >= 2) && (
        <div className="border border-dashed border-apex-border-bright px-3.5 py-3">
          <div className="font-bold text-apex-text-bright">
            {mode === 'bib' ? `Nie ma numeru ${trimmed} w wynikach` : 'Nikogo takiego nie ma w wynikach'}
          </div>
          <div className="text-sm text-apex-text">Sprawdź numer na swoim numerze startowym.</div>
        </div>
      )}
      </div>
    </div>
  )
}

function FoundRunner({ eventId, participant, categoryName, raceOver }) {
  const { raceRun, results, checkpoints, observations, team, loaded } = useCategoryResults(eventId, participant.category_id)
  const { slug } = useParams()
  const [shareLabel, setShareLabel] = useState('Udostępnij')
  const [imageLabel, setImageLabel] = useState('Obrazek')
  const labelTimer = useRef(null)
  const imageTimer = useRef(null)
  const busy = useRef(false)
  const fileCache = useRef(null)
  const currentId = useRef(participant.id)
  // The component stays mounted while another runner of the same category is
  // picked, so a "copied" label must not carry over to them.
  useEffect(() => {
    setShareLabel('Udostępnij')
    setImageLabel('Obrazek')
    currentId.current = participant.id
    clearTimeout(imageTimer.current)
    return () => { clearTimeout(labelTimer.current); clearTimeout(imageTimer.current) }
  }, [participant.id])

  const summary = useMemo(() => {
    if (!raceRun) return null
    return runnerSummary(estimatePositions(results, checkpoints, observations), participant.id, checkpoints, observations, raceRun.started_at)
  }, [raceRun, results, checkpoints, observations, participant.id])

  // A relay member: the team's result, computed as the results page does.
  const teamLine = useMemo(() => {
    if (!team || !raceRun) return null
    const teams = computeTeamResults({
      mode: team.mode, results, laps: team.laps, teamNames: team.names, lapCount: team.lapCount ?? undefined,
      gunStartedAt: raceRun.started_at, raceFinished: raceRun.status === 'finished',
    })
    return runnerTeam(teams, participant.id)
  }, [team, raceRun, results, participant.id])

  if (!loaded) return <div className="h-24 bg-apex-surface-2 animate-pulse" />

  const share = async () => {
    const url = `${window.location.origin}/events/${slug}/results?nr=${participant.bibNumber}`
    try {
      if (navigator.share) {
        await navigator.share({ url, title: `Wynik #${participant.bibNumber}` })
        return
      }
      await navigator.clipboard.writeText(url)
      setShareLabel('Skopiowano link')
      clearTimeout(labelTimer.current)
      labelTimer.current = setTimeout(() => setShareLabel('Udostępnij'), 2000)
    } catch {
      // The viewer closed the share sheet, or the clipboard was refused: nothing to do.
    }
  }

  const shareImage = async () => {
    if (busy.current) return
    const id = participant.id
    const bib = participant.bibNumber
    const current = () => currentId.current === id
    const label = (text, ms) => {
      if (!current()) return
      setImageLabel(text)
      clearTimeout(imageTimer.current)
      if (ms) imageTimer.current = setTimeout(() => current() && setImageLabel('Obrazek'), ms)
    }
    const download = (file) => {
      const href = URL.createObjectURL(file)
      const a = document.createElement('a')
      a.href = href
      a.download = file.name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
    }
    busy.current = true
    try {
      let file = fileCache.current?.id === id ? fileCache.current.file : null
      if (!file) {
        label('Przygotowuję…')
        try {
          const res = await fetch(resultImageUrl(slug, bib))
          if (!isResultImage(res)) return label('Brak obrazka', 2000)
          const blob = await res.blob()
          file = new File([blob], `wynik-${bib}.png`, { type: 'image/png' })
          fileCache.current = { id, file }
        } catch {
          return label('Brak obrazka', 2000)
        }
      }
      label('Obrazek')
      if (!navigator.canShare?.({ files: [file] })) return download(file)
      try {
        await navigator.share({ files: [file] })
      } catch (err) {
        if (err?.name === 'AbortError') return
        // Safari refuses a share that follows a fetch (the tap's activation
        // is spent): the file is kept, so the next tap shares it at once.
        if (err?.name === 'NotAllowedError') return label('Udostępnij obrazek')
        download(file)
      }
    } finally {
      busy.current = false
    }
  }

  return (
    <RunnerResultCard
      participant={participant}
      categoryName={categoryName}
      summary={summary}
      raceOver={raceOver}
      team={teamLine}
      lapMeters={team?.lapMeters ?? null}
      // A relay's laps last seconds: its times carry tenths.
      formatDuration={teamLine ? formatTeamMs : formatDuration}
      // A link can only point at a runner through their bib.
      onShare={canShareResult(participant.bibNumber, raceOver) ? share : undefined}
      shareLabel={shareLabel}
      onImage={slug && canShareResult(participant.bibNumber, raceOver) && hasResultImage(summary, participant.bibNumber, { team: teamLine, raceOver }) ? shareImage : undefined}
      imageLabel={imageLabel}
    />
  )
}
