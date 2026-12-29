import { useState, useCallback, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import { api } from '../../lib/api.js'
import { useWsEvent } from '../../lib/ws.js'
import ReviewPanel from './ReviewPanel.jsx'
import { SightingCards, SightingResult } from './VisionCards.jsx'
import { useIsDesktop } from '../../lib/useIsDesktop.js'
import { cn } from '../../lib/utils.js'
import { ChipRow } from '../ui/chips.jsx'
import { MoreMenu } from '../ui/more-menu.jsx'
import { Card, CardHeader, CardTitle, CardContent } from '../ui/card.jsx'
import { Button } from '../ui/button.jsx'
import { Input } from '../ui/input.jsx'
import { Badge } from '../ui/badge.jsx'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody,
} from '../ui/dialog.jsx'
import {
  Camera, CameraOff, AlertTriangle, CheckCircle2, HelpCircle, Play, Square,
  Trash2, Image as ImageIcon, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight,
  Pause, Circle,
} from 'lucide-react'

const DEFAULT_QUEUE_DIR = '/mnt/ssd/frames'

const VERDICT_STYLE = {
  ok:      { cls: 'border-green-700 text-green-400',   Icon: CheckCircle2 },
  warn:    { cls: 'border-apex-yellow text-apex-yellow', Icon: AlertTriangle },
  error:   { cls: 'border-apex-red text-apex-red',       Icon: CameraOff },
  unknown: { cls: 'border-apex-border-mid text-apex-muted', Icon: HelpCircle },
}

const PAGE_SIZE = 100

const FILTERS = [
  ['all', 'Wszystkie'],
  ['matched', 'Rozpoznane w rosterze'],
  ['unmatched', 'Spoza rosteru'],
  ['unreadable', 'Nieodczytane'],
  ['suspect', 'Podejrzane'],
]

function pct(value) {
  return `${(value * 100).toFixed(1)}%`
}

function clockTime(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString('pl-PL', { hour12: false })
}

export default function VisionAudit({ eventId }) {
  const qc = useQueryClient()
  const [sessionId, setSessionId] = useState(null)

  const { data: sessions = [] } = useQuery({
    queryKey: ['vision-sessions', eventId],
    queryFn: () => api.vision.sessions(eventId),
    refetchInterval: 15000,
  })

  // Pick the newest running session by default, so opening the tab on race
  // morning already shows the camera rather than an empty chooser.
  const active = useMemo(
    () => sessions.find(s => s.id === sessionId)
      ?? sessions.find(s => !s.stoppedAt)
      ?? sessions[0]
      ?? null,
    [sessions, sessionId],
  )

  const refresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['vision-sessions', eventId] })
    if (active) {
      qc.invalidateQueries({ queryKey: ['vision-session', active.id] })
      qc.invalidateQueries({ queryKey: ['vision-sightings', active.id] })
    }
  }, [qc, eventId, active])

  return (
    <div className="space-y-4">
      <SessionBar
        eventId={eventId}
        sessions={sessions}
        active={active}
        onPick={setSessionId}
        onChanged={refresh}
      />
      {active
        ? <SessionView session={active} />
        : <NoSession />}
    </div>
  )
}

function NoSession() {
  return (
    <Card>
      <CardContent className="py-10 text-center space-y-2">
        <Camera size={28} className="mx-auto text-apex-muted" />
        <p className="text-sm text-apex-muted">Brak sesji kamery dla tego wydarzenia.</p>
        <p className="text-xs text-apex-muted">
          Uruchom na Pi <span className="font-mono text-apex-text">capture.py</span> i{' '}
          <span className="font-mono text-apex-text">read_queue.py</span>, potem dodaj katalog kolejki powyżej.
        </p>
      </CardContent>
    </Card>
  )
}

// ─── session chooser + start/stop ───────────────────────────────────────────

function SessionBar({ eventId, sessions, active, onPick, onChanged }) {
  const isDesktop = useIsDesktop()
  // Until the operator types, offer the folder of the latest session.
  const [typedDir, setQueueDir] = useState(null)
  const queueDir = typedDir ?? sessions[0]?.queueDir ?? DEFAULT_QUEUE_DIR
  const [label, setLabel] = useState('')
  const [error, setError] = useState(null)

  const create = useMutation({
    mutationFn: () => api.vision.createSession(eventId, { queueDir, label: label || null }),
    onSuccess: (row) => { setError(null); setLabel(''); onPick(row.id); onChanged() },
    onError: (err) => setError(err.message),
  })
  const stop = useMutation({
    mutationFn: (id) => api.vision.stop(id), onSuccess: onChanged,
  })
  const resume = useMutation({
    mutationFn: (id) => api.vision.resume(id), onSuccess: onChanged,
  })
  const remove = useMutation({
    mutationFn: (id) => api.vision.deleteSession(id),
    onSuccess: () => { onPick(null); onChanged() },
  })

  return (
    <Card>
      <CardHeader className="flex items-center justify-between gap-3">
        <CardTitle>Sesja kamery</CardTitle>
        {active && (
          <div className="flex items-center gap-2">
            {active.stoppedAt
              ? (
                <Button size="sm" onClick={() => resume.mutate(active.id)} disabled={resume.isPending}>
                  <Play size={13} className="mr-1.5" />Wznów
                </Button>
              )
              : (
                <Button size="sm" variant="outline" onClick={() => stop.mutate(active.id)} disabled={stop.isPending}>
                  <Square size={13} className="mr-1.5" />Zatrzymaj
                </Button>
              )}
            {!isDesktop && <MoreMenu items={[{
              label: 'Usuń sesję z listy', icon: Trash2, danger: true, onSelect: () => remove.mutate(active.id),
              confirm: { title: 'Usunąć sesję z listy?', text: 'Klatki i wycinki na dysku zostają nietknięte.', action: 'Usuń' },
            }]} />}
            {isDesktop && <Button
              size="sm"
              variant="outline"
              className="border-apex-red/50 text-apex-red hover:border-apex-red"
              onClick={() => {
                if (confirm('Usunąć sesję z listy? Klatki i wycinki na dysku zostają nietknięte.')) {
                  remove.mutate(active.id)
                }
              }}
            >
              <Trash2 size={13} />
            </Button>}
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {sessions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {sessions.map(s => (
              <button
                key={s.id}
                onClick={() => onPick(s.id)}
                className={cn('border px-3 py-1.5 text-xs font-mono transition-colors',
                  active?.id === s.id
                    ? 'border-apex-yellow text-apex-yellow'
                    : 'border-apex-border text-apex-muted hover:border-apex-border-mid',
                  !isDesktop && 'min-h-11')}
              >
                {s.label || s.queueDir.split('/').pop()}
                <span className="ml-2 opacity-60">{clockTime(s.startedAt)}</span>
                {!s.stoppedAt && <span className="ml-2 text-green-400">●</span>}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-end gap-2">
          <div className="flex-1 min-w-[16rem]">
            <label className="block text-[10px] font-bold uppercase tracking-widest text-apex-muted mb-1">
              Katalog kolejki na Pi
            </label>
            <Input
              value={queueDir}
              onChange={e => setQueueDir(e.target.value)}
              placeholder={DEFAULT_QUEUE_DIR}
              className="font-mono text-xs"
            />
          </div>
          <div className={isDesktop ? 'w-40' : 'w-full sm:w-40'}>
            <label className="block text-[10px] font-bold uppercase tracking-widest text-apex-muted mb-1">
              Nazwa (opcjonalnie)
            </label>
            <Input value={label} onChange={e => setLabel(e.target.value)} placeholder="meta" className="text-xs" />
          </div>
          <Button className={isDesktop ? undefined : 'w-full sm:w-auto'} onClick={() => create.mutate()} disabled={create.isPending || !queueDir}>
            <Play size={13} className="mr-1.5" />Obserwuj
          </Button>
        </div>
        {error && <p className="text-xs text-apex-red">{error}</p>}
      </CardContent>
    </Card>
  )
}

// ─── one session: health, stats, reads ──────────────────────────────────────

function SessionView({ session }) {
  const isDesktop = useIsDesktop()
  const qc = useQueryClient()
  const [filter, setFilter] = useState('all')
  const [bib, setBib] = useState('')
  const [page, setPage] = useState(0)
  const [frameOf, setFrameOf] = useState(null)
  const [view, setView] = useState('reads')

  const { data: detail } = useQuery({
    queryKey: ['vision-session', session.id],
    queryFn: () => api.vision.session(session.id),
    refetchInterval: 5000,
  })

  const { data: sightingPage } = useQuery({
    queryKey: ['vision-sightings', session.id, filter, bib, page],
    queryFn: () => api.vision.sightings(session.id, {
      filter, bib: bib || undefined, limit: PAGE_SIZE, offset: page * PAGE_SIZE,
    }),
    refetchInterval: 5000,
    placeholderData: keepPreviousData,
  })
  const sightings = sightingPage?.data ?? []
  const total = sightingPage?.total ?? 0

  // A new read arriving pushes the list rather than waiting for the poll, so
  // walking a volunteer past the camera gives immediate feedback.
  useWsEvent('vision:sighting', useCallback((row) => {
    if (row?.sessionId !== session.id) return
    qc.invalidateQueries({ queryKey: ['vision-sightings', session.id] })
    qc.invalidateQueries({ queryKey: ['vision-session', session.id] })
  }, [qc, session.id]))

  useWsEvent('vision:health', useCallback((payload) => {
    if (payload?.sessionId !== session.id) return
    qc.setQueryData(['vision-session', session.id], (prev) =>
      prev ? { ...prev, health: payload.health, verdict: payload.verdict } : prev)
  }, [qc, session.id]))

  const health = detail?.health ?? null
  const verdict = detail?.verdict ?? session.verdict
  const stats = detail?.stats

  return (
    <div className="space-y-4">
      <RecordingSwitch sessionId={session.id} />
      <HealthStrip verdict={verdict} health={health} session={detail ?? session} />
      {stats && <Stats stats={stats} />}

      {!isDesktop && <ChipRow label="Widok" options={[['reads', 'Odczyty'], ['review', 'Weryfikacja']]} value={view} onChange={setView} />}
      {isDesktop && <div className="flex gap-2">
        {[['reads', 'Odczyty'], ['review', 'Weryfikacja']].map(([key, text]) => (
          <button
            key={key}
            onClick={() => setView(key)}
            className={`border px-3 py-1.5 text-xs font-bold uppercase tracking-widest transition-colors ${
              view === key
                ? 'border-apex-yellow text-apex-yellow'
                : 'border-apex-border text-apex-muted hover:border-apex-border-mid'
            }`}
          >
            {text}
          </button>
        ))}
      </div>}

      {view === 'review' && <ReviewPanel sessionId={session.id} />}

      {view === 'reads' && <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>Odczyty</CardTitle>
          {!isDesktop && (
            <div className="flex w-full min-w-0 items-center gap-2">
              <Input value={bib} onChange={e => { setBib(e.target.value); setPage(0) }} placeholder="nr" inputMode="numeric" aria-label="Numer" className="w-20 shrink-0 font-mono" />
              <ChipRow label="Pokaż" className="min-w-0 flex-1" options={FILTERS} value={filter} onChange={key => { setFilter(key); setPage(0) }} />
            </div>
          )}
          {isDesktop && <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map(([key, text]) => (
              <button
                key={key}
                onClick={() => { setFilter(key); setPage(0) }}
                className={`border px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest transition-colors ${
                  filter === key
                    ? 'border-apex-yellow text-apex-yellow'
                    : 'border-apex-border text-apex-muted hover:border-apex-border-mid'
                }`}
              >
                {text}
              </button>
            ))}
            <Input
              value={bib}
              onChange={e => { setBib(e.target.value); setPage(0) }}
              placeholder="nr"
              className="w-20 text-xs font-mono"
            />
          </div>}
        </CardHeader>
        <CardContent className="p-0" data-keep={isDesktop ? undefined : `${filter} ${bib} ${page}`}>
          <SightingTable
            sightings={sightings}
            sessionId={session.id}
            onOpenFrame={setFrameOf}
          />
          <Pager page={page} total={total} onPage={setPage} />
        </CardContent>
      </Card>}

      <FrameDialog
        sighting={frameOf}
        sessionId={session.id}
        onClose={() => setFrameOf(null)}
      />
    </div>
  )
}

// ─── recording switch ───────────────────────────────────────────────────────
// capture.py reads the switch about once a second. The state shown is the file
// on disk, so a pause the operator forgot stays on screen until it is lifted.

function RecordingSwitch({ sessionId }) {
  const qc = useQueryClient()
  const [error, setError] = useState(null)

  const { data: state } = useQuery({
    queryKey: ['vision-recording', sessionId],
    queryFn: () => api.vision.recording(sessionId),
    refetchInterval: 5000,
  })

  const toggle = useMutation({
    mutationFn: (recording) => api.vision.setRecording(sessionId, recording),
    onSuccess: (next) => {
      setError(null)
      qc.setQueryData(['vision-recording', sessionId], next)
      qc.invalidateQueries({ queryKey: ['vision-session', sessionId] })
    },
    onError: (err) => setError(err.message),
  })

  if (!state) {
    return <div className="h-14 border-2 border-apex-border bg-apex-surface animate-pulse" />
  }

  const paused = !state.recording
  const since = state.changedAt ? clockTime(state.changedAt) : null

  return (
    <div className={`border-2 ${paused ? 'border-apex-red bg-apex-red/10' : 'border-green-700 bg-apex-surface'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-3">
          {paused
            ? <Pause size={22} className="shrink-0 text-apex-red" />
            : <Circle size={18} className="shrink-0 fill-apex-red text-apex-red animate-pulse" />}
          <div>
            <p className={`text-sm font-bold uppercase tracking-widest ${paused ? 'text-apex-red' : 'text-green-400'}`}>
              Nagrywanie: {paused ? 'wstrzymane' : 'włączone'}
            </p>
            {since && <p className="text-[10px] font-mono text-apex-muted">od {since}</p>}
          </div>
        </div>
        {paused
          ? (
            <Button onClick={() => toggle.mutate(true)} disabled={toggle.isPending}>
              <Play size={13} className="mr-1.5" />Wznów nagrywanie
            </Button>
          )
          : (
            <Button
              variant="outline"
              onClick={() => {
                if (confirm('Wstrzymać nagrywanie? Kamera nie zapisze żadnej klatki do wznowienia.')) {
                  toggle.mutate(false)
                }
              }}
              disabled={toggle.isPending}
            >
              <Pause size={13} className="mr-1.5" />Wstrzymaj nagrywanie
            </Button>
          )}
      </div>
      {error && <p className="border-t border-apex-border px-4 py-2 text-xs text-apex-red">{error}</p>}
    </div>
  )
}

// ─── health ─────────────────────────────────────────────────────────────────

function HealthStrip({ verdict, health, session }) {
  const style = VERDICT_STYLE[verdict?.level ?? 'unknown']
  const { Icon } = style

  return (
    <div className={`border-2 ${style.cls} bg-apex-surface`}>
      <div className="flex items-start gap-3 px-4 py-3">
        <Icon size={22} className="shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="text-sm font-bold uppercase tracking-widest">{verdict?.headline ?? '—'}</p>
          {verdict?.detail && <p className="text-xs text-apex-muted mt-1">{verdict.detail}</p>}
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 border-t border-apex-border divide-x divide-apex-border">
        <Metric label="Ostatnia klatka" value={health ? `${health.last_frame_age_s}s` : '—'} />
        <Metric label="Opóźnienie" value={health?.lag_s != null ? `${health.lag_s}s` : '—'} />
        <Metric label="Zaległość" value={health ? health.pending : '—'} />
        <Metric label="Klatek / s (kamera)" value={health ? health.capture_fps : '—'} />
        <Metric label="Klatek / s (odczyt)" value={health ? health.reader_fps : '—'} />
        <Metric
          label="Jasność"
          value={health ? health.mean_luminance : '—'}
          tone={health?.exposure === 'ok' ? null : 'warn'}
        />
        <Metric
          label="Uszkodzone"
          value={health ? health.torn_frames : '—'}
          tone={health?.torn_frames > 0 ? 'warn' : null}
        />
      </div>
      <div className="border-t border-apex-border px-4 py-2 flex flex-wrap gap-x-6 gap-y-1 text-[10px] font-mono text-apex-muted">
        <span>{session.queueDir}</span>
        <span>zegar: {health?.clock_synced === false ? 'NIE ZSYNCHRONIZOWANY' : health?.clock_synced === true ? 'ok' : '—'}</span>
        <span>przetworzone: {health?.processed ?? '—'}</span>
        <span>pominięte: {health?.skipped ?? '—'}</span>
        {health?.camera_gain != null && (
          <span className={health.exposure_at_limit ? 'text-apex-yellow' : ''}>
            wzmocnienie {health.camera_gain.toFixed(1)} · migawka {(health.exposure_us / 1000).toFixed(1)} ms
          </span>
        )}
        <span>{health?.ms_per_frame != null ? `${health.ms_per_frame} ms/klatkę` : ''}</span>
      </div>
    </div>
  )
}

function Metric({ label, value, tone }) {
  return (
    <div className="px-3 py-2">
      <p className="text-[9px] font-bold uppercase tracking-widest text-apex-muted">{label}</p>
      <p className={`font-mono text-lg ${tone === 'warn' ? 'text-apex-yellow' : 'text-apex-text-bright'}`}>
        {value}
      </p>
    </div>
  )
}

// ─── stats ──────────────────────────────────────────────────────────────────

function Stats({ stats }) {
  const buckets = Object.entries(stats.framesPerTrack)
  const maxBucket = Math.max(1, ...buckets.map(([, n]) => n))

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Card>
        <CardHeader><CardTitle>Jakość odczytu</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <Stat
            label="Skuteczność rozpoznania"
            value={pct(stats.recognitionRate)}
            hint={`${stats.recognised} z ${stats.total} przejść dało numer`}
          />
          <Stat
            label="Trafienia w roster"
            value={pct(stats.rosterMatchRate)}
            hint={`${stats.rosterMatched} z ${stats.recognised} rozpoznanych numerów istnieje w tym biegu`}
            tone={stats.recognised > 0 && stats.rosterMatchRate < 0.9 ? 'warn' : null}
          />
          <Stat
            label="Średnia pewność"
            value={stats.meanConfidence.toFixed(2)}
            hint="tylko rozpoznane przejścia"
          />
          <Stat
            label="Nieodczytane"
            value={stats.unreadable}
            hint="ktoś przebiegł, numeru nie dało się odczytać"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Klatek na zawodnika</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {buckets.map(([label, n]) => (
            <div key={label} className="flex items-center gap-3">
              <span className="w-12 font-mono text-xs text-apex-muted">{label}</span>
              <div className="flex-1 h-4 bg-apex-surface-2 border border-apex-border">
                <div
                  className={`h-full ${label === '1-4' && n > 0 ? 'bg-apex-red/60' : 'bg-apex-yellow/60'}`}
                  style={{ width: `${(n / maxBucket) * 100}%` }}
                />
              </div>
              <span className="w-8 text-right font-mono text-xs text-apex-text">{n}</span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  )
}

function Stat({ label, value, hint, tone }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[10px] font-bold uppercase tracking-widest text-apex-muted">{label}</span>
        <span className={`font-mono text-xl ${tone === 'warn' ? 'text-apex-yellow' : 'text-apex-text-bright'}`}>
          {value}
        </span>
      </div>
      {hint && <p className="text-[10px] text-apex-muted">{hint}</p>}
    </div>
  )
}

// ─── the read list ──────────────────────────────────────────────────────────

function Pager({ page, total, onPage }) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  if (pages <= 1) return null
  const from = page * PAGE_SIZE + 1
  const to = Math.min(total, (page + 1) * PAGE_SIZE)
  return (
    <div className="flex items-center justify-between gap-3 border-t border-apex-border px-3 py-2 max-lg:flex-wrap">
      <span className="font-mono text-xs text-apex-muted">{from}–{to} z {total}</span>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => onPage(0)} disabled={page === 0}>
          <ChevronsLeft size={14} />
        </Button>
        <Button size="sm" variant="outline" onClick={() => onPage(page - 1)} disabled={page === 0}>
          <ChevronLeft size={14} />
        </Button>
        <span className="font-mono text-xs text-apex-text">{page + 1} / {pages}</span>
        <Button size="sm" variant="outline" onClick={() => onPage(page + 1)} disabled={page >= pages - 1}>
          <ChevronRight size={14} />
        </Button>
        <Button size="sm" variant="outline" onClick={() => onPage(pages - 1)} disabled={page >= pages - 1}>
          <ChevronsRight size={14} />
        </Button>
      </div>
    </div>
  )
}

function SightingTable({ sightings, sessionId, onOpenFrame }) {
  const isDesktop = useIsDesktop()
  if (!sightings.length) {
    return <p className="px-4 py-8 text-center text-sm text-apex-muted">Brak odczytów.</p>
  }
  if (!isDesktop) return <SightingCards sightings={sightings} sessionId={sessionId} clockTime={clockTime} onOpenFrame={onOpenFrame} />

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-apex-border text-[10px] uppercase tracking-widest text-apex-muted">
            <th className="px-3 py-2 text-left font-bold">Czas</th>
            <th className="px-3 py-2 text-left font-bold">Wycinek</th>
            <th className="px-3 py-2 text-left font-bold">Numer</th>
            <th className="px-3 py-2 text-left font-bold">Zawodnik</th>
            <th className="px-3 py-2 text-right font-bold">Pewność</th>
            <th className="px-3 py-2 text-right font-bold">Klatek</th>
            <th className="px-3 py-2 text-left font-bold">Wynik</th>
            <th className="px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {sightings.map(s => (
            <SightingRow key={s.id} s={s} sessionId={sessionId} onOpenFrame={onOpenFrame} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function SightingRow({ s, sessionId, onOpenFrame }) {
  return (
    <tr className="border-b border-apex-border/50 hover:bg-apex-surface-2">
      <td className="px-3 py-2 font-mono text-xs text-apex-muted whitespace-nowrap">
        {clockTime(s.sightedAt)}
      </td>
      <td className="px-3 py-2">
        {s.cropName
          ? (
            <img
              src={api.vision.cropUrl(sessionId, s.cropName)}
              alt=""
              className="h-8 border border-apex-border bg-apex-bg"
              loading="lazy"
            />
          )
          : <span className="text-apex-muted text-xs">—</span>}
      </td>
      <td className="px-3 py-2 font-mono text-base text-apex-text-bright">
        {s.bibNumber ?? <span className="text-apex-muted text-sm">—</span>}
      </td>
      <td className="px-3 py-2 text-xs text-apex-text">
        {s.lastName ? `${s.firstName ?? ''} ${s.lastName}`.trim() : <span className="text-apex-muted">—</span>}
      </td>
      <td className="px-3 py-2 text-right font-mono text-xs text-apex-text">
        {s.bibNumber != null ? Number(s.confidence).toFixed(2) : '—'}
      </td>
      <td className="px-3 py-2 text-right font-mono text-xs text-apex-muted">{s.frameCount}</td>
      <td className="px-3 py-2">
        <SightingResult s={s} />
      </td>
      <td className="px-3 py-2 text-right">
        {s.bestFrameTs != null && (
          <button
            onClick={() => onOpenFrame(s)}
            title="Pokaż pełną klatkę"
            className="text-apex-muted hover:text-apex-yellow transition-colors"
          >
            <ImageIcon size={14} />
          </button>
        )}
      </td>
    </tr>
  )
}

// ─── full frame ─────────────────────────────────────────────────────────────
// Behind an explicit click, never in the list. Unlike the crop, a full frame
// shows a whole person and a face.

function FrameDialog({ sighting, sessionId, onClose }) {
  if (!sighting) return null
  return <PassFrames key={sighting.id} sighting={sighting} sessionId={sessionId} onClose={onClose} />
}

function PassFrames({ sighting, sessionId, onClose }) {
  // Rows written before the reader listed a pass's frames have only the best.
  const frames = sighting.frameTs?.length ? sighting.frameTs : [sighting.bestFrameTs]
  const [index, setIndex] = useState(() => Math.max(0, frames.indexOf(sighting.bestFrameTs)))
  const step = (delta) => setIndex(i => Math.min(frames.length - 1, Math.max(0, i + delta)))
  const ts = frames[index]

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        className="max-w-4xl"
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') step(-1)
          if (e.key === 'ArrowRight') step(1)
        }}
      >
        <DialogHeader>
          <DialogTitle>
            Pełna klatka — {sighting.bibNumber ?? 'nieodczytany'} · {clockTime(sighting.sightedAt)}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-2">
          <img
            src={api.vision.frameUrl(sessionId, ts)}
            alt=""
            className="w-full border border-apex-border bg-apex-bg"
          />
          {frames.length > 1 && (
            <div className="flex items-center justify-between gap-3">
              <Button size="sm" variant="outline" onClick={() => step(-1)} disabled={index === 0}>
                <ChevronLeft size={14} />
              </Button>
              <span className="font-mono text-xs text-apex-muted">
                {index + 1} / {frames.length}
                {ts === sighting.bestFrameTs && <span className="ml-2 text-apex-yellow">najlepsza</span>}
              </span>
              <Button size="sm" variant="outline" onClick={() => step(1)} disabled={index === frames.length - 1}>
                <ChevronRight size={14} />
              </Button>
            </div>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
