import { useParams, Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { api } from '../lib/api.js'
import { formatDuration, formatDateTime, statusLabel, statusColor, cn } from '../lib/utils.js'
import { Badge } from '../components/ui/badge.jsx'
import { Button } from '../components/ui/button.jsx'
import { Input } from '../components/ui/input.jsx'
import { Card, CardHeader, CardTitle, CardContent } from '../components/ui/card.jsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from '../components/ui/dialog.jsx'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../components/ui/select.jsx'
import { Camera, Download, ExternalLink, Info, Pencil, Upload, UserCheck } from 'lucide-react'
import { useWsEvent } from '../lib/ws.js'
import { volunteerFinishAt, volunteerFinishCheck } from '../lib/volunteerFinish.js'
import { chipTies, chipTieCount, chipTieSpreadMs, finishToLeadGroup, sessionAt } from '../lib/chipTie.js'
import TieFramesDialog from '../components/TieFramesDialog.jsx'
import TeamLapsPanel from '../components/TeamLaps/TeamLapsPanel.jsx'
import OverviewCards from '../components/Results/OverviewCards.jsx'
import { ErrorBar } from '../components/ui/error-bar.jsx'
import { useIsDesktop } from '../lib/useIsDesktop.js'
import { searchPeople } from '../lib/participantSearch.js'
import { clockParts, finishFromClock, clockText } from '../lib/timeInput.js'
import { sortOverviewRows, overviewGroup } from '../lib/overviewOrder.js'
import { useRowSaves } from '../lib/useRowSaves.js'
import { useHeldOrder, FINISH_IDLE_MS } from '../lib/useHeldOrder.js'
import { fullName } from '../components/TeamLaps/lapLabels.js'

const GENDER_VIEWS = [
  { key: null, label: 'Open' },
  { key: 'M', label: 'Mężczyźni' },
  { key: 'K', label: 'Kobiety' },
]

function GenderTabs({ value, onChange }) {
  return (
    <div className="flex gap-1 mb-4">
      {GENDER_VIEWS.map(v => (
        <button
          key={v.key ?? 'open'}
          onClick={() => onChange(v.key)}
          className={cn(
            'px-3 py-1.5 text-xs font-bold tracking-widest uppercase transition-colors border',
            value === v.key
              ? 'bg-apex-yellow text-apex-bg border-apex-yellow'
              : 'text-apex-muted border-apex-border hover:text-apex-text'
          )}
        >
          {v.label}
        </button>
      ))}
    </div>
  )
}

function CategoryBlock({ cat, eventId }) {
  const [gender, setGender] = useState(null)
  const run = cat.raceRuns?.[0]

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h2 className="font-display text-2xl uppercase tracking-wider text-apex-text">{cat.name}</h2>
        <div className="flex items-center gap-2">
          {run && (
            <>
              <a href={api.results.exportCsv(run.id, gender)} target="_blank" rel="noreferrer">
                <Button variant="outline" size="sm"><Download size={12} /> CSV</Button>
              </a>
              <a href={api.results.exportPdf(run.id, gender)} target="_blank" rel="noreferrer">
                <Button variant="outline" size="sm"><Download size={12} /> PDF</Button>
              </a>
            </>
          )}
        </div>
      </div>

      <GenderTabs value={gender} onChange={setGender} />

      {!run ? (
        <div className="text-sm text-apex-muted py-4">Brak biegu.</div>
      ) : (
        <ResultsTable raceRunId={run.id} results={run.results || []} categoryId={cat.id} gender={gender} />
      )}
    </div>
  )
}

function ManualFinishPanel({ categories }) {
  const qc = useQueryClient()
  const [bibSearch, setBibSearch] = useState('')
  const [expanded, setExpanded] = useState(false)

  const manualFinish = useMutation({
    mutationFn: (resultId) => api.results.update(resultId, { finishTime: new Date().toISOString() }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['event-results'] }),
  })

  // Gather all on-course results across all categories
  const onCourse = categories.flatMap(cat => {
    const run = cat.raceRuns?.[0]
    if (!run || (run.status !== 'active' && run.status !== 'finished')) return []
    return (run.results || [])
      .filter(r => r.status === 'started' && !r.finishTime)
      .map(r => ({ ...r, categoryName: cat.name }))
  })

  if (onCourse.length === 0) return null

  const filtered = bibSearch.trim()
    ? onCourse.filter(r => {
        const q = bibSearch.trim().toLowerCase()
        return String(r.participant?.bibNumber).includes(q)
          || r.participant?.lastName?.toLowerCase().includes(q)
          || r.participant?.firstName?.toLowerCase().includes(q)
      })
    : onCourse

  return (
    <Card className="mb-6 border-apex-yellow/30">
      <CardHeader className="py-2.5 flex flex-row items-center justify-between cursor-pointer" onClick={() => setExpanded(!expanded)}>
        <CardTitle className="text-base flex items-center gap-2">
          <UserCheck size={16} className="text-apex-yellow" />
          Ręczna meta — {onCourse.length} na trasie
        </CardTitle>
        <span className="text-apex-muted text-xs">{expanded ? '▲' : '▼'}</span>
      </CardHeader>
      {expanded && (
        <CardContent>
          <input
            type="text"
            placeholder="Numer startowy lub nazwisko..."
            value={bibSearch}
            onChange={e => setBibSearch(e.target.value)}
            autoFocus
            className="w-full bg-apex-surface border border-apex-border text-apex-text px-3 py-2 text-sm font-mono focus:outline-none focus:border-apex-yellow mb-3"
          />
          <div className="border border-apex-border max-h-64 overflow-y-auto">
            {filtered.length === 0 && (
              <div className="py-4 text-center text-xs text-apex-muted">
                {bibSearch.trim() ? 'Brak wyników' : 'Brak zawodników na trasie'}
              </div>
            )}
            {filtered.map(r => (
              <div key={r.id} className="flex items-center gap-2 px-3 py-2 border-b border-apex-border last:border-0">
                <span className="font-mono text-apex-muted w-10 shrink-0">#{r.participant?.bibNumber}</span>
                <span className="flex-1 text-sm text-apex-text truncate">
                  {r.participant?.firstName} {r.participant?.lastName}
                </span>
                <span className="text-xs text-apex-muted shrink-0">{r.categoryName}</span>
                <button
                  className="border border-apex-yellow text-apex-yellow px-3 py-1 text-xs font-bold uppercase tracking-wider hover:bg-apex-yellow hover:text-black transition-colors disabled:opacity-50 shrink-0"
                  onClick={() => manualFinish.mutate(r.id)}
                  disabled={manualFinish.isPending}
                >
                  META
                </button>
              </div>
            ))}
          </div>
        </CardContent>
      )}
    </Card>
  )
}

function RaceOverview({ eventId, categories }) {
  const isDesktop = useIsDesktop()
  const [search, setSearch] = useState('')
  const [editingFinish, setEditingFinish] = useState(null) // resultId being edited
  const [finishInput, setFinishInput] = useState('')
  const [statusOf, setStatusOf] = useState(null) // resultId whose status dialog is open
  const [tieOpen, setTieOpen] = useState(null) // resultId whose tie popover is open
  const [tieFrames, setTieFrames] = useState(null) // { session, group } shown in the frame viewer
  const qc = useQueryClient()

  const { data: checkpoints = [] } = useQuery({
    queryKey: ['checkpoints', eventId],
    queryFn: () => api.checkpoints.list(eventId),
  })

  // Camera sessions live only on the host that ran the camera. Elsewhere the
  // list is empty and the tie popover offers no photos.
  const { data: visionSessions = [] } = useQuery({
    queryKey: ['vision-sessions', eventId],
    queryFn: () => api.vision.sessions(eventId),
  })

  // ALL checkpoints including private (admin view). The manual finish goes last,
  // next to the chip finish it is compared with.
  const cpOrder = (cp) => (cp.isFinish ? Infinity : cp.kmMarker || 0)
  const sortedCps = [...checkpoints].sort((a, b) => cpOrder(a) - cpOrder(b))

  // Get all active/finished race runs + their results
  const raceRuns = categories.flatMap(c =>
    (c.raceRuns || []).filter(r => r.status === 'active' || r.status === 'finished').map(r => ({ ...r, categoryName: c.name }))
  )
  const shownRuns = categories.flatMap(c => {
    const run = (c.raceRuns || []).find(r => r.status === 'active' || r.status === 'finished')
    return run ? [{ ...run, categoryName: c.name }] : []
  })
  const allResults = shownRuns.flatMap(run => (run.results || []).map(r => ({ ...r, categoryName: run.categoryName })))
  const runs = shownRuns.map(run => run.id)

  // Fetch observations for all active races
  const { data: allObservations = [] } = useQuery({
    queryKey: ['all-observations', ...raceRuns.map(r => r.id)],
    queryFn: () => Promise.all(raceRuns.map(r => api.checkpoints.observationsForRace(r.id))).then(arrs => arrs.flat()),
    enabled: raceRuns.length > 0,
    refetchInterval: 5000,
  })

  useWsEvent('checkpoint:observation', () => {
    qc.invalidateQueries({ queryKey: ['all-observations'] })
    qc.invalidateQueries({ queryKey: ['event-results', eventId] })
  })

  const finishes = useRowSaves({
    queryKey: ['event-results', eventId],
    onSettled: () => qc.invalidateQueries({ queryKey: ['event-results', eventId] }),
  })
  const finishNow = (r) => {
    const finishTime = new Date().toISOString()
    finishes.run(r.id, fullName(r.participant), () => api.results.update(r.id, { finishTime }))
  }

  // The editor of a finish and the status dialog: another runner's may be open when a save ends, so
  // each closes only its own, and a failure left behind is named in the bar.
  const saving = { queryKey: ['event-results', eventId], onSettled: () => qc.invalidateQueries({ queryKey: ['event-results', eventId] }) }
  const edits = useRowSaves(saving)
  const statuses = useRowSaves(saving)
  const updateFinish = async (r, finishTime) => {
    if (await edits.run(r.id, fullName(r.participant), () => api.results.update(r.id, { finishTime }))) setEditingFinish(id => (id === r.id ? null : id))
  }
  const saveStatus = async (r, body) => {
    if (await statuses.run(r.id, fullName(r.participant), () => api.results.update(r.id, body))) setStatusOf(id => (id === r.id ? null : id))
  }

  // Build observation lookup: `${participantId}:${checkpointId}` → observedAt
  const obsLookup = {}
  for (const obs of allObservations) {
    const key = obs.participantId ? `${obs.participantId}:${obs.checkpointId}` : null
    const bibKey = obs.bibNumber != null ? `bib${obs.bibNumber}:${obs.checkpointId}` : null
    if (key) obsLookup[key] = obs.observedAt
    if (bibKey) obsLookup[bibKey] = obs.observedAt
  }

  const rows = allResults
  const ties = chipTies(allResults)

  const filtered = !isDesktop ? searchPeople(rows, search, r => r.participant) : search.trim()
    ? rows.filter(r => {
        const q = search.trim().toLowerCase()
        return String(r.participant?.bibNumber).includes(q)
          || r.participant?.lastName?.toLowerCase().includes(q)
          || r.participant?.firstName?.toLowerCase().includes(q)
      })
    : rows

  const sorted = sortOverviewRows(filtered, sortedCps, obsLookup)
  // The table: a finisher moves up only a moment after META, see OverviewCards for the cards.
  const table = useHeldOrder(sorted.map(r => r.id), { busy: finishes.anyBusy, runs, scope: search, idle: FINISH_IDLE_MS })
  const tableRows = table.held ? table.held.map(id => rows.find(r => r.id === id)).filter(Boolean) : sorted
  // The columns stay too: the first finish time widens its column and pushes every META aside.
  const tableRef = useRef(null)
  const [colWidths, setColWidths] = useState([])
  const holdTable = () => {
    if (!table.held) setColWidths([...tableRef.current.tHead.rows[0].cells].map(c => c.getBoundingClientRect().width))
    table.hold()
  }

  const groupCount = (g) => rows.filter(r => overviewGroup(r) === g).length
  const onCourse = groupCount(1)
  const finished = groupCount(0)
  const notStarted = groupCount(2)
  const closed = { dnf: groupCount(3), dsq: groupCount(4), dns: groupCount(5) }
  const tieCount = chipTieCount(ties)

  const fmtTimeMs = (iso) => `${fmtTime(iso)}.${String(new Date(iso).getMilliseconds()).padStart(3, '0')}`

  const fmtTime = (iso) => {
    if (!iso) return null
    return new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }

  const editFinish = (r, iso) => {
    setTieOpen(null)
    edits.forget(r.id)
    setEditingFinish(r.id)
    setFinishInput(clockText(iso))
  }
  const saveFinish = (r) => updateFinish(r, finishFromClock(finishInput, r))
  const obsAt = (r, cpId) => obsLookup[`${r.participantId}:${cpId}`]
    || (r.participant?.bibNumber != null ? obsLookup[`bib${r.participant.bibNumber}:${cpId}`] : undefined)
  // The volunteer flag wins the cell: its fix is a different time, not an order.
  const flagsOf = (r) => {
    const volunteer = volunteerFinishCheck(r.finishTime, volunteerFinishAt(sortedCps, cpId => obsAt(r, cpId)))
    return { volunteer, tie: !volunteer ? ties.get(r.id) : undefined }
  }

  // An open dialog shows its own.
  const failures = [
    ...finishes.failures('Nie zapisano mety'),
    ...edits.failures('Nie zapisano poprawki mety', isDesktop ? null : editingFinish),
    ...statuses.failures('Nie zapisano statusu', statusOf),
  ]
  const statusRow = statusOf && rows.find(r => r.id === statusOf)
  const dialogs = (
    <>
      {tieFrames && (
        <TieFramesDialog session={tieFrames.session} group={tieFrames.group} onClose={() => setTieFrames(null)} />
      )}
      {statusRow && (
        <StatusDialog
          result={statusRow}
          key={statusRow.id}
          saving={statuses.busy(statusRow.id)}
          error={statuses.errorOf(statusRow.id)}
          onSave={body => saveStatus(statusRow, body)}
          onClose={() => { statuses.forget(statusRow.id); setStatusOf(null) }}
        />
      )}
    </>
  )

  if (!isDesktop) {
    const tieRow = tieOpen && rows.find(r => r.id === tieOpen)
    const openTie = tieRow && ties.get(tieRow.id) ? { r: tieRow, tie: ties.get(tieRow.id) } : null
    const sessionOf = (tie) => sessionAt(visionSessions, Date.parse(tie[0].finishTime))
    return (
      <div>
        <OverviewCards
          rows={sorted.map(r => ({
            r, ...flagsOf(r),
            times: [['Start', r.startTime], ...sortedCps.map(cp => [cp.name, obsAt(r, cp.id)])],
          }))}
          counts={{ all: rows.length, 0: finished, 1: onCourse, 2: notStarted, 3: closed.dnf, 4: closed.dsq, 5: closed.dns, tie: tieCount }}
          search={search}
          onSearch={setSearch}
          onMeta={finishNow}
          metaBusy={r => finishes.busy(r.id)}
          anyMetaBusy={finishes.anyBusy}
          statusOpen={!!statusRow}
          onStatus={r => setStatusOf(r.id)}
          runs={runs}
          onEditFinish={editFinish}
          editing={editingFinish && rows.find(r => r.id === editingFinish)}
          finishInput={finishInput}
          onFinishInput={setFinishInput}
          onSaveFinish={saveFinish}
          onCancelEdit={() => { edits.forget(editingFinish); setEditingFinish(null) }}
          finishFailure={{ error: edits.errorOf(editingFinish) }}
          saving={r => edits.busy(r.id)}
          anySaving={edits.anyBusy}
          openTie={openTie}
          onOpenTie={r => setTieOpen(r.id)}
          onCloseTie={() => setTieOpen(null)}
          onLeadTie={(t, finishTime) => { setTieOpen(null); updateFinish(t, finishTime) }}
          hasFrames={tie => !!sessionOf(tie)}
          onTieFrames={tie => { setTieOpen(null); setTieFrames({ session: sessionOf(tie), group: tie }) }}
        />
        <ErrorBar failures={failures} />
        {dialogs}
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center justify-between mb-2 shrink-0">
        <div className="flex items-center gap-4">
          <h2 className="font-display text-2xl uppercase tracking-wider text-apex-text-bright">Przegląd trasy</h2>
          <span className="text-xs text-apex-muted">
            Na trasie: {onCourse} · Na mecie: {finished} · Przed startem: {notStarted}
            {Object.entries(closed).filter(([, n]) => n).map(([s, n]) => ` · ${statusLabel(s)}: ${n}`).join('')}
            {tieCount > 0 && <> · <span className="font-bold text-cyan-400">Remisy chipowe: {tieCount}</span></>}
            {' '}· Razem: {rows.length}
          </span>
        </div>
        <input
          type="text"
          placeholder="Szukaj..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="bg-apex-surface border border-apex-border text-apex-text px-3 py-1.5 text-sm font-mono focus:outline-none focus:border-apex-yellow w-48"
        />
      </div>
      <div className="border border-apex-border bg-apex-surface overflow-auto flex-1 min-h-0">
        <table ref={tableRef} className={cn('w-full text-sm', table.held && 'table-fixed')}>
          {table.held && <colgroup>{colWidths.map((width, i) => <col key={i} style={{ width }} />)}</colgroup>}
          <thead className="sticky top-0 z-10">
            <tr className="border-b border-apex-border bg-apex-surface-2">
              <th className="text-left px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-apex-muted w-10">Nr</th>
              <th className="text-left px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-apex-muted">Zawodnik</th>
              <th className="text-left px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-apex-muted">Kat.</th>
              <th className="text-left px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-apex-muted">Start</th>
              {sortedCps.map(cp => (
                <th key={cp.id} className="text-center px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-apex-muted">
                  {cp.name}
                  {cp.kmMarker && <div className="text-apex-dim font-normal">{cp.kmMarker} km</div>}
                  {cp.private && <div className="text-amber-500 font-normal text-[10px]">PRYW.</div>}
                </th>
              ))}
              <th className="text-left px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-apex-muted">Meta</th>
              <th className="text-left px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-apex-muted">Czas</th>
              <th className="text-left px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-apex-muted">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-apex-border">
            {tableRows.map(r => {
              const p = r.participant
              const isFinished = !!r.finishTime
              const isClosed = overviewGroup(r) >= 3
              const { volunteer, tie } = flagsOf(r)
              const volunteerTitle = volunteer
                ? `Wolontariusz: ${fmtTime(volunteer.volunteerAt)}${volunteer.diffMs != null ? ` (chip ${volunteer.diffMs > 0 ? '+' : '−'}${formatDuration(Math.abs(volunteer.diffMs))})` : ''}`
                : undefined
              return (
                <tr key={r.id} className={cn('transition-colors', isClosed ? 'opacity-50' : isFinished ? 'bg-green-950/10' : '')}>
                  <td className="px-2 py-1.5 font-mono text-xs">{p?.bibNumber}</td>
                  <td className="px-2 py-1.5 text-xs">{p?.firstName} {p?.lastName}</td>
                  <td className="px-2 py-1.5 text-xs text-apex-muted">{r.categoryName}</td>
                  <td className="px-2 py-1.5 font-mono text-xs text-apex-muted">{fmtTime(r.startTime)}</td>
                  {sortedCps.map(cp => {
                    const t = obsAt(r, cp.id)
                    return (
                      <td key={cp.id} className={cn('text-center px-2 py-1.5 font-mono text-xs', t ? 'text-cyan-400' : 'text-apex-border')}>
                        {t ? fmtTime(t) : '—'}
                      </td>
                    )
                  })}
                  <td className={cn('relative px-2 py-1.5 font-mono text-xs', editingFinish !== r.id && (volunteer ? 'bg-amber-500/15 outline outline-1 outline-amber-500/60' : tie && 'bg-cyan-400/10 outline outline-1 outline-cyan-400/60'))} title={volunteerTitle}>
                    {editingFinish === r.id ? (
                      <div className="flex items-center gap-1">
                        <input
                          type="time"
                          step="1"
                          value={finishInput}
                          onChange={e => setFinishInput(e.target.value)}
                          autoFocus
                          className="bg-apex-surface border border-apex-yellow text-apex-text px-1 py-0.5 text-xs font-mono w-24 focus:outline-none"
                        />
                        <button
                          className="text-green-400 text-xs font-bold px-1 hover:text-green-300"
                          disabled={edits.busy(r.id)}
                          onClick={() => { if (clockParts(finishInput)) saveFinish(r) }}
                        >OK</button>
                        <button className="text-apex-muted text-xs hover:text-apex-text" onClick={() => setEditingFinish(null)}>x</button>
                      </div>
                    ) : tie ? (
                      <>
                        <span className="cursor-pointer whitespace-nowrap hover:underline text-cyan-400" onClick={() => setTieOpen(tieOpen === r.id ? null : r.id)}>
                          {fmtTime(r.finishTime)}<span className="ml-1 text-cyan-400/80">⇅ {chipTieSpreadMs(tie)} ms</span>
                        </span>
                        {tieOpen === r.id && (
                          <div className="absolute right-0 top-full z-20 mt-1 w-72 border border-cyan-400 bg-apex-surface-2 p-2.5">
                            {tie.map(t => (
                              <div key={t.id} className="flex justify-between py-0.5">
                                <span>#{t.participant?.bibNumber} {t.participant?.lastName}</span>
                                <span>{fmtTimeMs(t.finishTime)}</span>
                              </div>
                            ))}
                            <div className="mt-2 flex gap-1.5">
                              {tie.map((t, i) => (
                                <button
                                  key={t.id}
                                  disabled={tie.some(x => edits.busy(x.id))}
                                  onClick={() => { setTieOpen(null); updateFinish(t, finishToLeadGroup(tie, t)) }}
                                  className={cn('flex-1 border border-cyan-400 px-1.5 py-1 font-sans text-xs font-bold uppercase tracking-wider transition-colors disabled:opacity-50', i === 0 ? 'bg-cyan-400 text-black' : 'text-cyan-400 hover:bg-cyan-400 hover:text-black')}
                                >
                                  #{t.participant?.bibNumber} {t.participant?.gender === 'K' ? 'pierwsza' : 'pierwszy'}
                                </button>
                              ))}
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-3 font-sans">
                              <button className="text-xs text-apex-muted hover:text-apex-text" onClick={() => editFinish(r, r.finishTime)}>Edytuj czas</button>
                              {sessionAt(visionSessions, Date.parse(tie[0].finishTime)) && (
                                <button
                                  className="flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300"
                                  onClick={() => { setTieOpen(null); setTieFrames({ session: sessionAt(visionSessions, Date.parse(tie[0].finishTime)), group: tie }) }}
                                >
                                  <Camera size={12} /> Zdjęcia
                                </button>
                              )}
                              <span className="flex-1" />
                              <button className="text-xs text-apex-muted hover:text-apex-text" onClick={() => setTieOpen(null)}>x</button>
                            </div>
                          </div>
                        )}
                      </>
                    ) : isFinished ? (
                      <span
                        className={cn('cursor-pointer hover:underline', volunteer ? 'text-amber-400' : 'text-green-400')}
                        onClick={() => editFinish(r, volunteer ? volunteer.volunteerAt : r.finishTime)}
                      >{fmtTime(r.finishTime)}{volunteer && <span className="ml-1 text-amber-400/80">W {fmtTime(volunteer.volunteerAt)}</span>}</span>
                    ) : volunteer ? (
                      <button
                        onClick={() => editFinish(r, volunteer.volunteerAt)}
                        className="border border-amber-500 text-amber-400 px-2 py-0.5 text-xs font-bold tracking-wider hover:bg-amber-500 hover:text-black transition-colors"
                      >
                        W {fmtTime(volunteer.volunteerAt)}
                      </button>
                    ) : r.startTime && !isClosed ? (
                      <button
                        onClick={() => { holdTable(); finishNow(r) }}
                        disabled={finishes.busy(r.id)}
                        className="border border-apex-yellow text-apex-yellow px-2 py-0.5 text-xs font-bold uppercase tracking-wider hover:bg-apex-yellow hover:text-black transition-colors disabled:opacity-50"
                      >
                        META
                      </button>
                    ) : <span className="text-apex-muted">—</span>}
                  </td>
                  <td className="px-2 py-1.5 font-mono text-xs font-semibold">
                    {r.durationMs ? formatDuration(r.durationMs) : r.gunDurationMs ? <span className="text-amber-400">{formatDuration(r.gunDurationMs)}</span> : '—'}
                  </td>
                  <td className="px-2 py-1.5">
                    <button onClick={() => setStatusOf(r.id)} title={r.statusNote || undefined}>
                      <Badge className={cn('cursor-pointer', statusColor(r.status))}>{statusLabel(r.status)}</Badge>
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {sorted.length === 0 && (
          <div className="py-8 text-center text-xs text-apex-muted">Brak zawodników</div>
        )}
      </div>
      <ErrorBar failures={failures} />
      {dialogs}
    </div>
  )
}

// The status a result returns to when DNS/DNF/DSQ is withdrawn: what its times say.
function timedStatus(r) {
  if (r.finishTime) return 'finished'
  if (r.startTime) return 'started'
  return 'registered'
}

function StatusDialog({ result, saving, error, onSave, onClose }) {
  const p = result.participant || {}
  const [pickDsq, setPickDsq] = useState(result.status === 'dsq')
  const [note, setNote] = useState(result.statusNote || '')
  const set = (status, statusNote = null) => onSave({ status, statusNote })
  const isClosed = ['dns', 'dnf', 'dsq'].includes(result.status)

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>#{p.bibNumber} {p.firstName} {p.lastName}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <div className="flex gap-2">
            {['dns', 'dnf'].map(s => (
              <Button key={s} variant="outline" className={cn('flex-1', result.status === s && statusColor(s))} disabled={saving} onClick={() => set(s)}>
                {statusLabel(s)}
              </Button>
            ))}
            <Button variant="outline" className={cn('flex-1', pickDsq && statusColor('dsq'))} disabled={saving} onClick={() => setPickDsq(true)}>
              DSQ
            </Button>
          </div>
          {pickDsq && (
            <div className="flex gap-2">
              <Input value={note} onChange={e => setNote(e.target.value)} placeholder="Powód dyskwalifikacji" autoFocus className="flex-1" />
              <Button disabled={!note.trim() || saving} onClick={() => set('dsq', note.trim())}>Zapisz</Button>
            </div>
          )}
          {error && <p className="text-xs text-apex-red">{error.message}</p>}
        </DialogBody>
        <DialogFooter>
          {isClosed && (
            <Button variant="outline" disabled={saving} onClick={() => set(timedStatus(result))}>
              Cofnij {statusLabel(result.status)}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>Anuluj</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default function Results() {
  const isDesktop = useIsDesktop()
  const { id } = useParams()
  const qc = useQueryClient()

  const { data: categories = [] } = useQuery({
    queryKey: ['event-results', id],
    queryFn: () => api.results.listForEvent(id),
    refetchInterval: 5000,
  })

  useWsEvent('result:update', () => qc.invalidateQueries({ queryKey: ['event-results', id] }))
  useWsEvent('race:update', () => qc.invalidateQueries({ queryKey: ['event-results', id] }))
  const individual = categories.filter(c => c.teamMode !== 'relay_free')
  const relay = categories.filter(c => c.teamMode === 'relay_free')
  const [relayStatuses, setRelayStatuses] = useState(false)

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center justify-between mb-3 shrink-0">
        <h1 className={cn('font-display text-4xl uppercase tracking-widest text-apex-text-bright', !isDesktop && 'text-2xl')}>Wyniki</h1>
        <Link to={`/events/${id}/podium`} target="_blank">
          <Button variant="outline" size="sm"><ExternalLink size={12} /> Widok publiczny</Button>
        </Link>
      </div>

      {categories.filter(c => c.teamMode === 'relay_free').map(c => {
        const run = (c.raceRuns || []).find(r => r.status === 'active' || r.status === 'finished')
        return run ? <TeamLapsPanel key={run.id} category={c} run={run} /> : null
      })}

      {/* A relay-in-any-order runner never gets a start or a finish of their own, so the overview
          would list every one as DNS; the laps panel above is that category's view. Its Status
          column is still the only place to mark a relay runner DSQ or DNF, which decides the
          team's status (computeTeamResults), so it stays one click away. */}
      {relay.length > 0 && (
        <div className="mb-4 shrink-0">
          <Button variant="outline" size="sm" className="whitespace-nowrap" aria-expanded={relayStatuses}
            onClick={() => setRelayStatuses(v => !v)}>
            {relayStatuses ? 'Ukryj statusy zawodników sztafety' : 'Statusy zawodników sztafety (DSQ, DNF)'}
          </Button>
          {relayStatuses && (
            <div className="mt-2">
              <RaceOverview eventId={id} categories={relay} />
            </div>
          )}
        </div>
      )}
      {individual.length > 0 && (
        <div className="flex-1 min-h-0">
          <RaceOverview eventId={id} categories={individual} />
        </div>
      )}
    </div>
  )
}

function ResultsTable({ raceRunId, results, categoryId, gender }) {
  const qc = useQueryClient()
  const [editRow, setEditRow] = useState(null)

  const { data: rows = results } = useQuery({
    queryKey: ['results', raceRunId, gender],
    queryFn: () => api.results.list(raceRunId, gender),
    initialData: gender ? undefined : results,
    refetchInterval: 10_000,
  })

  const update = useMutation({
    mutationFn: ({ id, ...body }) => api.results.update(id, body),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['results', raceRunId] }); setEditRow(null) },
  })

  if (!rows.length) return <div className="text-sm text-apex-muted py-2">Brak wyników.</div>

  return (
    <>
      <div className="border border-apex-border bg-apex-surface overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-apex-border bg-apex-surface-2">
              <th className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted w-10">Poz.</th>
              <th className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted w-12">Nr</th>
              <th className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted">Imię i nazwisko</th>
              <th className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted">Klub</th>
              <th className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted">Start</th>
              <th className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted">Meta</th>
              <th className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted">
                <span className="flex items-center gap-1" title="Czas netto (chip): od momentu przekroczenia linii startu do mety przez zawodnika">
                  Netto
                  <Info size={11} className="text-apex-dim cursor-help" />
                </span>
              </th>
              <th className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted">
                <span className="flex items-center gap-1" title="Czas brutto (gun): od strzału startera (startu biegu) do momentu przekroczenia mety">
                  Brutto
                  <Info size={11} className="text-apex-dim cursor-help" />
                </span>
              </th>
              <th className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted">Status</th>
              <th className="px-3 py-2 w-8"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-apex-border">
            {rows.map(r => (
              <tr key={r.id} className="hover:bg-apex-surface-2 transition-colors">
                <td className="px-3 py-2 font-display text-xl text-apex-yellow">{r.position || '—'}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.participant?.bibNumber}</td>
                <td className="px-3 py-2 font-medium">
                  {r.participant?.firstName} {r.participant?.lastName}
                  {r.manualOverride && <span className="ml-1 text-xs text-apex-muted" title="Korekta ręczna">✎</span>}
                </td>
                <td className="px-3 py-2 text-apex-muted text-xs">{r.participant?.club || '—'}</td>
                <td className="px-3 py-2 font-mono text-xs text-apex-muted">{formatDateTime(r.startTime)}</td>
                <td className="px-3 py-2 font-mono text-xs text-apex-muted">{formatDateTime(r.finishTime)}</td>
                <td className="px-3 py-2 font-mono font-semibold">{formatDuration(r.durationMs)}</td>
                <td className="px-3 py-2 font-mono font-semibold text-apex-yellow">{formatDuration(r.gunDurationMs)}</td>
                <td className="px-3 py-2">
                  <Badge className={statusColor(r.status)}>{statusLabel(r.status)}</Badge>
                </td>
                <td className="px-3 py-2 flex items-center gap-1">
                  {r.status === 'started' && !r.finishTime && (
                    <button
                      onClick={() => update.mutate({ id: r.id, finishTime: new Date().toISOString() })}
                      disabled={update.isPending}
                      className="border border-apex-yellow text-apex-yellow px-2 py-0.5 text-xs font-bold uppercase tracking-wider hover:bg-apex-yellow hover:text-black transition-colors disabled:opacity-50"
                    >
                      META
                    </button>
                  )}
                  <button onClick={() => setEditRow(r)} className="text-apex-muted hover:text-apex-text">
                    <Pencil size={13} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editRow && (
        <EditResultDialog
          result={editRow}
          onSave={(vals) => update.mutate({ id: editRow.id, ...vals })}
          onClose={() => setEditRow(null)}
          saving={update.isPending}
        />
      )}
    </>
  )
}

function toLocalDatetimeString(value) {
  const d = new Date(value)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function EditResultDialog({ result, onSave, onClose, saving }) {
  const p = result.participant || {}
  const [form, setForm] = useState({
    status: result.status,
    statusNote: result.statusNote || '',
    startTime: result.startTime ? toLocalDatetimeString(result.startTime) : '',
    finishTime: result.finishTime ? toLocalDatetimeString(result.finishTime) : '',
  })

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edytuj wynik — #{p.bibNumber} {p.firstName} {p.lastName}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <div>
            <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Status</span>
            <Select value={form.status} onValueChange={v => set('status', v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {['registered','checked_in','started','finished','dnf','dns','dsq'].map(s => (
                  <SelectItem key={s} value={s}>{statusLabel(s)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {form.status === 'dsq' && (
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Uwaga DSQ *</span>
              <Input value={form.statusNote} onChange={e => set('statusNote', e.target.value)} placeholder="Powód dyskwalifikacji" />
            </label>
          )}
          <div>
            <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Czas startu (korekta ręczna)</span>
            <div className="flex items-center gap-2">
              <Input type="datetime-local" step="1" value={form.startTime} onChange={e => set('startTime', e.target.value)} className="flex-1" />
              {!form.startTime && (
                <Button variant="outline" size="sm" type="button" onClick={() => set('startTime', toLocalDatetimeString(new Date()))}>
                  Teraz
                </Button>
              )}
            </div>
          </div>
          <div>
            <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Czas mety (korekta ręczna)</span>
            <div className="flex items-center gap-2">
              <Input type="datetime-local" step="1" value={form.finishTime} onChange={e => set('finishTime', e.target.value)} className="flex-1" />
              {!form.finishTime && (
                <Button variant="outline" size="sm" type="button" onClick={() => set('finishTime', toLocalDatetimeString(new Date()))}>
                  Teraz
                </Button>
              )}
            </div>
          </div>
          <p className="text-xs text-apex-muted">Ręczne ustawienie czasu oznaczy wynik jako korektę ręczną.</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Anuluj</Button>
          <Button onClick={() => onSave({
            status: form.status,
            statusNote: form.statusNote || null,
            startTime: form.startTime ? new Date(form.startTime).toISOString() : undefined,
            finishTime: form.finishTime ? new Date(form.finishTime).toISOString() : undefined,
          })} disabled={saving}>
            {saving ? 'Zapisywanie...' : 'Zapisz'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
