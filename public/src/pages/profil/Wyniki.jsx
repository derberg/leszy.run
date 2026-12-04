import { useEffect, useState } from 'react'
import useSeo from '../../hooks/useSeo.js'
import { callFunction } from '../../lib/auth.js'
import { resultLine } from '../../lib/myResults.js'
import { formatDuration } from '../../lib/formatDuration.js'
import { formatTeamMs } from '../../ui/index.js'
import { sectionTitle } from './fields.jsx'
import { dayLabel } from './Zapisy.jsx'

// „Moje wyniki”: the events the session has results in, from my-results. Places are worked out in
// the browser from the public /api/results snapshot (resultLine), so they equal the public page.

const RUNNING = new Set(['checkpoint', 'started', 'racing'])

function outcome(line) {
  if (line.position != null) return `${line.position}. miejsce`
  if (line.status === 'dnf') return 'DNF'
  if (line.status === 'dsq') return 'DSQ'
  if (RUNNING.has(line.status)) return 'na trasie'
  return null
}

function prefix(entry) {
  if (entry.label === 'child') return `${entry.firstName} (dziecko) · `
  if (entry.label === 'imported') return `${entry.firstName} ${entry.lastName} · `
  return ''
}

function lineText(entry, line) {
  const parts = []
  if (line.kind === 'team') {
    parts.push(`Drużyna „${line.teamName}”`)
    const o = outcome(line)
    if (o) parts.push(o)
    if (line.mode === 'relay_free') parts.push(`${line.completed} okr.`)
    else if (line.mode === 'relay' && line.totalMs != null) parts.push(formatTeamMs(line.totalMs))
  } else {
    if (line.categoryName) parts.push(line.categoryName)
    const o = outcome(line)
    if (o) parts.push(o)
    if (line.durationMs != null) parts.push(formatDuration(line.durationMs))
  }
  return prefix(entry) + parts.join(' · ')
}

function Skeleton() {
  return (
    <div className="space-y-3" aria-busy="true" data-testid="wyniki-loading">
      {[0, 1].map((i) => (
        <div key={i} className="border border-apex-border p-3 space-y-2">
          <div className="h-4 w-2/3 bg-apex-surface" />
          <div className="h-3 w-1/2 bg-apex-surface" />
        </div>
      ))}
    </div>
  )
}

function EventCard({ ev }) {
  return (
    <article data-testid="wyniki-event" className="border border-apex-border border-l-2 hover:border-l-apex-yellow p-3 transition-colors">
      <div className="flex items-center gap-3 min-w-0">
        <span className="font-mono text-[11px] font-semibold flex-shrink-0 text-apex-muted">{dayLabel(ev.eventDate)}</span>
        <a href={`/events/${ev.slug}/results`} className="flex-1 min-w-0 truncate font-display font-bold text-sm uppercase text-apex-text-bright no-underline hover:text-apex-yellow">
          {ev.eventName}
        </a>
      </div>
      <ul className="mt-2 space-y-1">
        {ev.lines.map(({ entry, line }) => (
          <li key={entry.participantId} className="text-xs text-apex-text min-w-0 break-words" data-testid="wyniki-line">
            {lineText(entry, line)}
          </li>
        ))}
      </ul>
    </article>
  )
}

async function loadSnapshot(eventId) {
  try {
    const res = await fetch(`/api/results?event=${encodeURIComponent(eventId)}`)
    if (!res.ok) return null
    return await res.json()
  } catch { return null }
}

export default function Wyniki() {
  useSeo({ title: 'Moje wyniki — Leszy.run', path: '/profil/wyniki', noindex: true })
  const [state, setState] = useState({ status: 'loading', events: [] })

  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        const r = await callFunction('my-results', {})
        const events = r.data ?? []
        const snaps = await Promise.all(events.map((ev) => loadSnapshot(ev.eventId)))
        const shown = []
        events.forEach((ev, i) => {
          if (!snaps[i]) return
          const lines = ev.entries
            .map((entry) => ({ entry, line: resultLine(snaps[i], entry) }))
            .filter((x) => x.line)
          if (lines.length > 0) shown.push({ ...ev, lines })
        })
        if (active) setState({ status: 'ok', events: shown })
      } catch {
        if (active) setState({ status: 'error', events: [] })
      }
    })()
    return () => { active = false }
  }, [])

  return (
    <section>
      <div className={sectionTitle}>Moje wyniki</div>
      {state.status === 'loading' && <Skeleton />}
      {state.status === 'error' && (
        <p className="font-sans text-sm text-apex-red py-4">Nie udało się wczytać wyników. Odśwież stronę.</p>
      )}
      {state.status === 'ok' && state.events.length === 0 && (
        <p className="font-sans text-sm text-apex-muted py-4" data-testid="wyniki-empty">
          Nie masz jeszcze wyników.{' '}
          <a href="/kalendarz" className="whitespace-nowrap text-apex-yellow underline">Kalendarz biegów</a>
        </p>
      )}
      {state.status === 'ok' && state.events.length > 0 && (
        <div className="space-y-3" data-testid="wyniki-list">
          {state.events.map((ev) => <EventCard key={ev.eventId} ev={ev} />)}
        </div>
      )}
    </section>
  )
}
