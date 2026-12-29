import { useParams, Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, useRef, useMemo } from 'react'
import { teamLabels, teamLabelText } from '../lib/teamGroups.js'
import { batonTagClashes } from '../lib/batons.js'
import { api } from '../lib/api.js'
import { useWsEvent } from '../lib/ws.js'
import { formatDateTime, formatDuration, statusLabel, statusColor, cn } from '../lib/utils.js'
import { Badge } from '../components/ui/badge.jsx'
import { Button } from '../components/ui/button.jsx'
import { Card, CardHeader, CardTitle, CardContent } from '../components/ui/card.jsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from '../components/ui/dialog.jsx'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../components/ui/tabs.jsx'
import { useIsDesktop } from '../lib/useIsDesktop.js'
import { useRowSaves } from '../lib/useRowSaves.js'
import { useHeldList } from '../lib/useHeldList.js'
import { clockParts, clockText } from '../lib/timeInput.js'
import { fullName } from '../components/TeamLaps/lapLabels.js'
import { searchPeople } from '../lib/participantSearch.js'
import { DialogError, ErrorBar } from '../components/ui/error-bar.jsx'
import { Tooltip } from '../components/ui/tooltip.jsx'
import RaceCardMobile from '../components/RaceControl/RaceCardMobile.jsx'
import AuditCards from '../components/RaceControl/AuditCards.jsx'
import { Radio, Flag, Square, RotateCcw, AlertTriangle, Trophy, UserCheck } from 'lucide-react'

const MAX_FEED = 50

const GATE_LABEL = { start: 'START', finish: 'META' }

// The seconds before the gun, in the three start dialogs.
function CountdownPicker({ value, onChange }) {
  const isDesktop = useIsDesktop()
  return (
    <div>
      <span className="text-xs font-semibold uppercase tracking-wider text-apex-muted mb-2 block">Czas odliczania</span>
      <div className="flex gap-2">
        {[3, 5, 10, 30].map(s => (
          <button
            key={s}
            onClick={() => onChange(s)}
            className={cn(
              `px-3 py-1.5 text-sm font-semibold border transition-colors ${value === s ? 'border-apex-yellow bg-apex-yellow text-black' : 'border-apex-border-mid text-apex-muted hover:border-apex-yellow hover:text-apex-yellow'}`,
              !isDesktop && 'h-11 flex-1',
            )}
          >
            {s}s
          </button>
        ))}
      </div>
    </div>
  )
}

// Waits for every category: a retry after a failure must know which ones did start.
async function startCategories(cats) {
  const failed = (await Promise.allSettled(cats.map(cat => api.races.start(cat.id)))).find(r => r.status === 'rejected')
  if (failed) throw failed.reason
}

// Drops the message of an attempt that is over; a request still under way keeps its own.
const forget = (mutation) => { if (mutation.error) mutation.reset() }

// A start button is off from the click until its dialog is opened again: a second click must not
// start a second run while the dialog closes.
const sentOff = (mutation) => mutation.isPending || mutation.isSuccess
const anew = (mutation) => { if (!mutation.isPending) mutation.reset() }
// The second click of a fast double click comes before the button is drawn as off.
const mutateOnce = (qc, mutation, mutationKey) => { if (!qc.isMutating({ mutationKey })) mutation.mutate() }

export default function RaceControl() {
  const isDesktop = useIsDesktop()
  const { id } = useParams()
  const qc = useQueryClient()
  const [feed, setFeed] = useState([])
  const [rawFeed, setRawFeed] = useState([])
  const feedRef = useRef(feed)

  const { data: event } = useQuery({
    queryKey: ['events', id],
    queryFn: () => api.events.get(id),
  })
  const rssiThreshold = event?.rssiThreshold ?? -9000

  const { data: categories = [] } = useQuery({
    queryKey: ['categories', id],
    queryFn: () => api.categories.list(id).then(rows => rows.map(r => r.category || r).filter(c => !c.untimed)),
  })
  const { data: races = [] } = useQuery({
    queryKey: ['races', id],
    queryFn: () => api.races.list(id),
  })
  const { data: participants = [] } = useQuery({
    queryKey: ['participants', id],
    queryFn: () => api.participants.list(id),
  })

  const batonCats = categories.filter(c => c.teamMode === 'relay_free')
  const { data: batons = [] } = useQuery({
    queryKey: ['team-batons', id],
    queryFn: () => api.teamBatons.list(id).then(r => r.data ?? r),
    enabled: batonCats.length > 0,
  })
  const { data: teamNames = {} } = useQuery({
    queryKey: ['team-names', id],
    queryFn: () => api.participants.teamNames(id),
    enabled: batonCats.length > 0,
    staleTime: 60_000,
  })
  const batonLabels = teamLabels(participants, teamNames)
  const missingBatons = (catId) => {
    const have = new Set(batons.filter(b => b.epc).map(b => b.teamId))
    const ids = new Set(participants.filter(p => p.teamId && p.categoryId === catId).map(p => p.teamId))
    return [...ids].filter(t => !have.has(t)).map(t => teamLabelText(batonLabels.get(t)))
  }
  const batonClashes = batonTagClashes(batons, participants)
  const clashingBatons = (catId) => {
    const ids = new Set(participants.filter(p => p.teamId && p.categoryId === catId).map(p => p.teamId))
    return [...ids].filter(t => batonClashes.has(t)).map(t => teamLabelText(batonLabels.get(t)))
  }

  const participantMap = Object.fromEntries(participants.map(p => [p.id, p]))
  const epcMap = Object.fromEntries(participants.filter(p => p.rfidEpc).map(p => [p.rfidEpc, p]))

  // Fetch audit data for ALL active/finished races
  const activeRaceIds = useMemo(() => {
    const relevant = races.filter(r => r.status === 'active' || r.status === 'finished')
    return relevant.map(r => r.id)
  }, [races])

  const { data: allAuditData = [] } = useQuery({
    queryKey: ['audit', ...activeRaceIds],
    queryFn: () => Promise.all(activeRaceIds.map(id => api.races.audit(id).then(d => ({ ...d, raceRunId: id })))),
    enabled: activeRaceIds.length > 0,
    refetchInterval: 30000,
  })

  const gunStartFallback = allAuditData.flatMap(d => d.gunStartFallback ?? [])
  const missingStart = allAuditData.flatMap(d => d.missingStart ?? [])
  const unresolvedCount = gunStartFallback.filter(r => r.startTimeSource === 'gun').length + missingStart.length

  useWsEvent('rfid:crossing', (payload) => {
    const p = participantMap[payload.participantId]
    setFeed(prev => [{
      ...payload,
      participant: p,
      ts: new Date(),
    }, ...prev].slice(0, MAX_FEED))
    qc.invalidateQueries({ queryKey: ['races', id] })
    qc.invalidateQueries({ queryKey: ['results'] })
    qc.invalidateQueries({ queryKey: ['audit'] })
  })

  useWsEvent('rfid:raw', (payload) => {
    if (!epcMap[payload.epc]) return
    setRawFeed(prev => [{ ...payload, ts: new Date() }, ...prev].slice(0, 20))
  })

  useWsEvent('result:update', () => {
    qc.invalidateQueries({ queryKey: ['audit'] })
  })

  useWsEvent('race:update', () => {
    qc.invalidateQueries({ queryKey: ['races', id] })
    qc.invalidateQueries({ queryKey: ['audit'] })
  })

  const raceByCategory = {}
  for (const race of races) {
    const existing = raceByCategory[race.categoryId]
    if (!existing || new Date(race.createdAt) > new Date(existing.createdAt)) {
      raceByCategory[race.categoryId] = race
    }
  }

  // "Start all" logic — starts all categories where at least 1 participant is checked in
  const [startAllDialog, setStartAllDialog] = useState(false)
  const [startAllCountdown, setStartAllCountdown] = useState(null)
  const [startAllDuration, setStartAllDuration] = useState(3)
  const startAllIntervalRef = useRef(null)

  const startableCategories = categories.filter(cat => {
    const race = raceByCategory[cat.id]
    const isPending = !race || race.status === 'pending'
    if (!isPending) return false
    return participants.filter(p => p.categoryId === cat.id).some(p => p.checkin?.checkedInAt)
  })

  const startAllMutation = useMutation({
    mutationKey: ['start-all', id],
    mutationFn: () => startCategories(startableCategories),
    onSuccess: () => {
      setStartAllDialog(false)
      qc.invalidateQueries({ queryKey: ['races', id] })
    },
    onError: () => { setStartAllCountdown(null); return qc.invalidateQueries({ queryKey: ['races', id] }) },
  })

  const openStartAll = () => { anew(startAllMutation); setStartAllDialog(true) }
  const beginStartAllCountdown = () => {
    setStartAllCountdown(startAllDuration)
    let current = startAllDuration
    startAllIntervalRef.current = setInterval(() => {
      current -= 1
      if (current <= 0) {
        clearInterval(startAllIntervalRef.current)
        setStartAllCountdown(0)
        startAllMutation.mutate()
      } else {
        setStartAllCountdown(current)
      }
    }, 1000)
  }

  const closeStartAllDialog = () => {
    clearInterval(startAllIntervalRef.current)
    setStartAllDialog(false)
    setStartAllCountdown(null)
    forget(startAllMutation)
  }

  // "Resume all" logic — restarts all finished/cancelled categories with checked-in participants
  const [resumeAllDialog, setResumeAllDialog] = useState(false)
  const [resumeAllCountdown, setResumeAllCountdown] = useState(null)
  const [resumeAllDuration, setResumeAllDuration] = useState(3)
  const resumeAllIntervalRef = useRef(null)

  const resumableCategories = categories.filter(cat => {
    const race = raceByCategory[cat.id]
    if (!race || (race.status !== 'finished' && race.status !== 'cancelled')) return false
    return participants.filter(p => p.categoryId === cat.id).some(p => p.checkin?.checkedInAt)
  })

  const resumeAllMutation = useMutation({
    mutationKey: ['resume-all', id],
    mutationFn: () => startCategories(resumableCategories),
    onSuccess: () => {
      setResumeAllDialog(false)
      qc.invalidateQueries({ queryKey: ['races', id] })
    },
    onError: () => { setResumeAllCountdown(null); return qc.invalidateQueries({ queryKey: ['races', id] }) },
  })

  const openResumeAll = () => { anew(resumeAllMutation); setResumeAllDialog(true) }
  const beginResumeAllCountdown = () => {
    setResumeAllCountdown(resumeAllDuration)
    let current = resumeAllDuration
    resumeAllIntervalRef.current = setInterval(() => {
      current -= 1
      if (current <= 0) {
        clearInterval(resumeAllIntervalRef.current)
        setResumeAllCountdown(0)
        resumeAllMutation.mutate()
      } else {
        setResumeAllCountdown(current)
      }
    }, 1000)
  }

  const closeResumeAllDialog = () => {
    clearInterval(resumeAllIntervalRef.current)
    setResumeAllDialog(false)
    setResumeAllCountdown(null)
    forget(resumeAllMutation)
  }

  return (
    <div>
      {!isDesktop && (startableCategories.length > 1 || resumableCategories.length > 1) && (
        <div className="mb-3 flex flex-col gap-2 sm:flex-row [&>button]:sm:flex-1">
          {startableCategories.length > 1 && (
            <Button size="lg" onClick={openStartAll}><Flag size={18} /> Startuj wszystkie ({startableCategories.length})</Button>
          )}
          {resumableCategories.length > 1 && (
            <Button variant="outline" onClick={openResumeAll}><RotateCcw size={16} /> Wznów wszystkie ({resumableCategories.length})</Button>
          )}
        </div>
      )}
      {!isDesktop && !startAllDialog && !resumeAllDialog && <ErrorBar failures={[['Nie wystartowano', startAllMutation], ['Nie wznowiono', resumeAllMutation]]} />}
      {isDesktop && <div className="flex items-center justify-between mb-6">
        <h1 className="font-display text-4xl uppercase tracking-widest text-apex-text-bright">Sterowanie wyścigiem</h1>
        <div className="flex items-center gap-3">
          {startableCategories.length > 1 && (
            <Button size="sm" onClick={openStartAll}>
              <Flag size={13} /> Startuj wszystkie ({startableCategories.length})
            </Button>
          )}
          {resumableCategories.length > 1 && (
            <Button size="sm" variant="outline" onClick={openResumeAll}>
              <RotateCcw size={13} /> Wznów wszystkie ({resumableCategories.length})
            </Button>
          )}
          <div className="flex items-center gap-2 text-xs text-apex-muted">
            <Radio size={12} className="animate-pulse text-apex-yellow" />
            Na żywo
          </div>
          <Link to={`/events/${id}/results`}>
            <Button variant="outline" size="sm"><Trophy size={13} /> Wyniki na żywo</Button>
          </Link>
        </div>
      </div>}

      {/* Start All Dialog */}
      <Dialog open={startAllDialog} onOpenChange={(o) => { if (!o) closeStartAllDialog() }}>
        <DialogContent {...keepCountdown(!isDesktop && startAllCountdown !== null)}>
          <DialogHeader>
            <DialogTitle>Start wszystkich kategorii</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className="text-sm text-apex-muted space-y-1 mb-4">
              <div>Kategorie do wystartowania:</div>
              <div className="border border-apex-border divide-y divide-apex-border mt-2">
                {startableCategories.map(cat => {
                  const catParticipants = participants.filter(p => p.categoryId === cat.id)
                  const catCheckedIn = catParticipants.filter(p => p.checkin?.checkedInAt).length
                  return (
                    <div key={cat.id} className="flex items-center justify-between px-3 py-1.5 text-xs">
                      <span className="text-apex-text font-semibold">{cat.name}</span>
                      <span>{catCheckedIn}/{catParticipants.length} zameldowanych</span>
                    </div>
                  )
                })}
              </div>
            </div>
            {startAllCountdown !== null ? (
              <div className="text-center py-4">
                <div className={`font-display text-8xl ${startAllCountdown === 0 ? 'text-apex-red' : 'text-apex-yellow'}`}>
                  {startAllCountdown === 0 ? 'START' : startAllCountdown}
                </div>
                <div className="text-sm text-apex-muted mt-2">{startAllCountdown === 0 ? 'Startowanie...' : 'Gotowość...'}</div>
              </div>
            ) : (
              <div className="space-y-3">
                <CountdownPicker value={startAllDuration} onChange={setStartAllDuration} />
                <Button className="w-full" onClick={beginStartAllCountdown}>Rozpocznij odliczanie</Button>
              </div>
            )}
          </DialogBody>
          <DialogError failures={[['Nie wystartowano', startAllMutation]]} />
          <DialogFooter>
            <Button variant="outline" onClick={closeStartAllDialog}>Anuluj</Button>
            {startAllCountdown === null && (
              <Button onClick={() => mutateOnce(qc, startAllMutation, ['start-all', id])} disabled={sentOff(startAllMutation)}>
                {startAllMutation.isPending ? 'Startowanie...' : 'Startuj teraz (bez odliczania)'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Resume All Dialog */}
      <Dialog open={resumeAllDialog} onOpenChange={(o) => { if (!o) closeResumeAllDialog() }}>
        <DialogContent {...keepCountdown(!isDesktop && resumeAllCountdown !== null)}>
          <DialogHeader>
            <DialogTitle>Wznów wszystkie kategorie</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className="text-sm text-apex-muted space-y-1 mb-4">
              <div>Kategorie do wznowienia:</div>
              <div className="border border-apex-border divide-y divide-apex-border mt-2">
                {resumableCategories.map(cat => {
                  const catParticipants = participants.filter(p => p.categoryId === cat.id)
                  const catCheckedIn = catParticipants.filter(p => p.checkin?.checkedInAt).length
                  return (
                    <div key={cat.id} className="flex items-center justify-between px-3 py-1.5 text-xs">
                      <span className="text-apex-text font-semibold">{cat.name}</span>
                      <span>{catCheckedIn}/{catParticipants.length} zameldowanych</span>
                    </div>
                  )
                })}
              </div>
            </div>
            {resumeAllCountdown !== null ? (
              <div className="text-center py-4">
                <div className={`font-display text-8xl ${resumeAllCountdown === 0 ? 'text-apex-red' : 'text-apex-yellow'}`}>
                  {resumeAllCountdown === 0 ? 'START' : resumeAllCountdown}
                </div>
                <div className="text-sm text-apex-muted mt-2">{resumeAllCountdown === 0 ? 'Startowanie...' : 'Gotowość...'}</div>
              </div>
            ) : (
              <div className="space-y-3">
                <CountdownPicker value={resumeAllDuration} onChange={setResumeAllDuration} />
                <Button className="w-full" onClick={beginResumeAllCountdown}>Rozpocznij odliczanie</Button>
              </div>
            )}
          </DialogBody>
          <DialogError failures={[['Nie wznowiono', resumeAllMutation]]} />
          <DialogFooter>
            <Button variant="outline" onClick={closeResumeAllDialog}>Anuluj</Button>
            {resumeAllCountdown === null && (
              <Button onClick={() => mutateOnce(qc, resumeAllMutation, ['resume-all', id])} disabled={sentOff(resumeAllMutation)}>
                {resumeAllMutation.isPending ? 'Startowanie...' : 'Wznów teraz (bez odliczania)'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className={cn('grid grid-cols-1 lg:grid-cols-2 gap-4', !isDesktop && 'grid-cols-[minmax(0,1fr)]')}>
        <div className={isDesktop ? 'space-y-3' : 'grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2'}>
          {categories.map(cat => (
            <div key={cat.id} className="space-y-1">
              {cat.teamMode === 'relay_free' && missingBatons(cat.id).length > 0 && (
                <p className="text-xs text-apex-red border border-apex-red/40 px-3 py-1.5">
                  Brak pałki: {missingBatons(cat.id).join(', ')}
                </p>
              )}
              {cat.teamMode === 'relay_free' && clashingBatons(cat.id).length > 0 && (
                <p className="text-xs text-apex-red border border-apex-red/40 px-3 py-1.5">
                  Tag pałki jest też tagiem zawodnika: {clashingBatons(cat.id).join(', ')}
                </p>
              )}
              <RaceCard
                category={cat}
                race={raceByCategory[cat.id]}
                participants={participants.filter(p => p.categoryId === cat.id)}
                onRefresh={() => qc.invalidateQueries({ queryKey: ['races', id] })}
              />
            </div>
          ))}
          {categories.length === 0 && (
            <div className="py-12 text-center text-apex-muted text-sm">Brak kategorii. Dodaj je w zakładce zawodów.</div>
          )}
        </div>

        <div>
          <Tabs defaultValue="feed">
            <TabsList className="w-full mb-3">
              <TabsTrigger value="feed" className="flex-1">Feed</TabsTrigger>
              <TabsTrigger value="audit" className="flex-1 relative">
                Audit
                {unresolvedCount > 0 && (
                  <span className="ml-1.5 bg-amber-500 text-black text-xs font-bold px-1.5 py-0.5 leading-none">
                    {unresolvedCount}
                  </span>
                )}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="feed" className="space-y-3">
              <Card>
                <CardHeader className="py-2.5"><CardTitle className="text-base">Przejścia na żywo</CardTitle></CardHeader>
                <CardContent className="p-0 max-h-80 overflow-y-auto">
                  {feed.length === 0 && (
                    <div className="py-6 text-center text-xs text-apex-muted">Oczekiwanie na przejścia...</div>
                  )}
                  {feed.map((ev, i) => (
                    <div key={i} className="flex items-center gap-2 px-3 py-2 border-b border-apex-border last:border-0">
                      <span className={cn('px-1.5 py-0.5 text-xs font-bold border uppercase', ev.gate === 'start' ? 'border-apex-cyan text-apex-cyan bg-transparent font-mono' : 'border-apex-yellow text-apex-yellow bg-transparent font-mono')}>
                        {GATE_LABEL[ev.gate] ?? ev.gate}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-semibold text-apex-text truncate">
                          {ev.participant ? `#${ev.participant.bibNumber} ${ev.participant.firstName} ${ev.participant.lastName}` : 'Nieznany'}
                        </div>
                        <div className="text-xs text-apex-muted">{formatDateTime(ev.confirmedAt)}</div>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="py-2.5 flex-row items-center justify-between">
                  <CardTitle className="text-base">Surowe odczyty RFID</CardTitle>
                  <span className="text-xs font-mono text-apex-muted">próg: {rssiThreshold}</span>
                </CardHeader>
                <CardContent className="p-0 max-h-48 overflow-y-auto font-mono text-xs">
                  {rawFeed.length === 0 && (
                    <div className="py-4 text-center text-apex-muted">Brak sygnałów</div>
                  )}
                  {rawFeed.map((ev, i) => {
                    const p = epcMap[ev.epc]
                    const belowThreshold = ev.rssi < rssiThreshold
                    return (
                      <div key={i} className={cn('flex items-center gap-2 px-3 py-1 border-b border-apex-border last:border-0', belowThreshold && 'opacity-40')}>
                        <span className="text-apex-muted shrink-0">{formatDateTime(ev.ts.toISOString())}</span>
                        <span className="truncate" title={ev.epc}>
                          {p
                            ? <span className="text-apex-text font-sans">#{p.bibNumber} {p.firstName} {p.lastName}</span>
                            : <span className="text-apex-muted font-mono">{ev.epc}</span>
                          }
                        </span>
                        {belowThreshold && !isDesktop && (
                          <Tooltip content="Odczyt słabszy niż próg eventu — ignorowany przez detekcję przejść">
                            <span className="shrink-0 px-1 py-1 uppercase text-apex-text">filtr</span>
                          </Tooltip>
                        )}
                        {belowThreshold && isDesktop && (
                          <span className="text-apex-muted shrink-0 uppercase tracking-widest text-[10px]" title="Odczyt słabszy niż próg eventu — ignorowany przez detekcję przejść">filtr</span>
                        )}
                        <span className={cn('ml-auto shrink-0', belowThreshold ? 'text-apex-muted' : 'text-apex-yellow')}>{ev.rssi}</span>
                      </div>
                    )
                  })}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="audit">
              <AuditPanel
                gunStartFallback={gunStartFallback}
                missingStart={missingStart}
                raceRunId={activeRaceIds[0]}
                raceRun={races.find(r => r.id === activeRaceIds[0])}
                onCorrect={() => qc.invalidateQueries({ queryKey: ['audit'] })}
              />
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  )
}

// Phone and tablet: a tap beside the dialog must not call off a running countdown unseen.
const keepCountdown = (running) => (running ? { onInteractOutside: (e) => e.preventDefault() } : {})

function RaceCard({ category, race, participants, onRefresh }) {
  const isDesktop = useIsDesktop()
  const qc = useQueryClient()
  const [startDialog, setStartDialog] = useState(false)
  const [stopDialog, setStopDialog] = useState(false)
  const [countdown, setCountdown] = useState(null)
  const [countdownDuration, setCountdownDuration] = useState(3)
  const [sliderVal, setSliderVal] = useState(0)
  const intervalRef = useRef(null)

  const { data: results = [] } = useQuery({
    queryKey: ['results', race?.id],
    queryFn: () => api.results.list(race.id),
    enabled: !!race?.id,
    refetchInterval: race?.status === 'active' ? 5000 : false,
  })

  useWsEvent('result:update', (payload) => {
    if (payload.raceRunId === race?.id) {
      qc.invalidateQueries({ queryKey: ['results', race.id] })
    }
  })

  const start = useMutation({
    mutationKey: ['start', category.id],
    mutationFn: () => api.races.start(category.id),
    onSuccess: () => { setStartDialog(false); onRefresh() },
    onError: () => setCountdown(null),
  })

  const stop = useMutation({
    mutationFn: ({ markDnf }) => api.races.update(race.id, { status: 'finished', markRemainingDnf: markDnf }),
    onSuccess: () => { setStopDialog(false); onRefresh() },
  })

  const [manualFinishOpen, setManualFinishOpen] = useState(false)
  const [bibSearch, setBibSearch] = useState('')

  const finishes = useRowSaves({
    queryKey: ['results', race?.id],
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['results', race?.id] })
      onRefresh()
    },
  })

  const checkedIn = participants.filter(p => p.checkin?.checkedInAt).length
  const finished = results.filter(r => r.status === 'finished').length
  const started = results.filter(r => r.status === 'started').length
  const isActive = race?.status === 'active'
  const isPending = !race || race.status === 'pending'

  const onCourseResults = results.filter(r => r.status === 'started' && !r.finishTime)
  const filteredOnCourse = !isDesktop
    ? searchPeople(onCourseResults, bibSearch, r => r.participant)
    : bibSearch.trim()
    ? onCourseResults.filter(r => {
        const q = bibSearch.trim().toLowerCase()
        return String(r.participant?.bibNumber).includes(q)
          || r.participant?.lastName?.toLowerCase().includes(q)
          || r.participant?.firstName?.toLowerCase().includes(q)
      })
    : onCourseResults

  // From the first META the runners keep their places until the dialog closes or another number is
  // searched for: two runners cross together, and the second must not move under the finger.
  const list = useHeldList(filteredOnCourse, { busy: finishes.anyBusy, scope: `${manualFinishOpen} ${bibSearch}`, idle: Infinity })
  const finishRows = !list.held ? filteredOnCourse : [
    ...list.list.map(r => results.find(x => x.id === r.id) ?? r),
    ...filteredOnCourse.filter(r => !list.list.some(x => x.id === r.id)),
  ]
  const finishNow = (r) => {
    const finishTime = new Date().toISOString()
    list.hold()
    finishes.run(r.id, fullName(r.participant), () => api.results.update(r.id, { finishTime }))
  }

  const beginCountdown = () => {
    setCountdown(countdownDuration)
    let current = countdownDuration
    intervalRef.current = setInterval(() => {
      current -= 1
      if (current <= 0) {
        clearInterval(intervalRef.current)
        setCountdown(0)
        start.mutate()
      } else {
        setCountdown(current)
      }
    }, 1000)
  }

  const closeStartDialog = () => {
    clearInterval(intervalRef.current)
    setStartDialog(false)
    setCountdown(null)
    forget(start)
  }

  const openStart = () => { anew(start); setStartDialog(true) }
  const openStop = () => { setSliderVal(0); forget(stop); setStopDialog(true) }
  const openManualFinish = () => { setManualFinishOpen(true); setBibSearch(''); finishes.forgetFailures() }

  return (
    <>
      {!isDesktop ? <>
        <RaceCardMobile
          category={category} race={race} total={participants.length} checkedIn={checkedIn} results={results} onCourse={onCourseResults.length}
          onStart={openStart}
          onStop={openStop}
          onManualFinish={openManualFinish}
        />
      </> : <Card className={isActive ? 'border-terrain-green' : ''}>
        <CardHeader className="py-2.5 flex flex-row items-center justify-between">
          <CardTitle className="text-lg">{category.name}</CardTitle>
          <Badge className={statusColor(race?.status || 'pending')}>{statusLabel(race?.status || 'pending')}</Badge>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-6 text-xs text-apex-muted mb-3">
            <span>{participants.length} uczestników</span>
            <span>{checkedIn} zameldowanych</span>
            {isActive && <span className="text-apex-cyan font-bold tracking-wider">{finished} na mecie · {started} na trasie</span>}
            {race?.startedAt && <span>Start {formatDateTime(race.startedAt)}</span>}
          </div>

          {isActive && results.filter(r => r.finishTime).length > 0 && (
            <div className="mb-3 border border-apex-border divide-y divide-apex-border">
              {results.filter(r => r.finishTime).slice(0, 3).map((r, i) => (
                <div key={r.id} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                  <span className="font-display text-lg text-apex-yellow w-5">{r.position}</span>
                  <span className="flex-1 font-medium text-apex-text">
                    #{r.participant?.bibNumber} {r.participant?.firstName} {r.participant?.lastName}
                  </span>
                  <span className="font-mono text-xs text-apex-muted">{formatDuration(r.durationMs)}</span>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            {isPending && (
              <Button size="sm" onClick={openStart} disabled={checkedIn === 0} title={checkedIn === 0 ? 'Brak zameldowanych uczestników' : undefined}>
                <Flag size={13} /> Rozpocznij wyścig
              </Button>
            )}
            {isActive && (
              <>
                <Button size="sm" variant="destructive" onClick={openStop}>
                  <Square size={13} /> Zatrzymaj wyścig
                </Button>
                {onCourseResults.length > 0 && (
                  <Button size="sm" variant="outline" onClick={openManualFinish}>
                    <UserCheck size={13} /> Ręczna meta ({onCourseResults.length})
                  </Button>
                )}
              </>
            )}
            {(race?.status === 'finished' || race?.status === 'cancelled') && (
              <Button size="sm" variant="outline" onClick={openStart} disabled={checkedIn === 0} title={checkedIn === 0 ? 'Brak zameldowanych uczestników' : undefined}>
                <RotateCcw size={13} /> Wznów
              </Button>
            )}
            {checkedIn === 0 && !isActive && (
              <span className="text-xs text-apex-muted">Zamelduj uczestników, aby rozpocząć</span>
            )}
          </div>
        </CardContent>
      </Card>}

      {!startDialog && !stopDialog && !manualFinishOpen && (
        <ErrorBar failures={[['Nie wystartowano', start], ['Nie zatrzymano', stop], ...finishes.failures('Nie zapisano mety')]} />
      )}

      {/* Dialog startu */}
      <Dialog open={startDialog} onOpenChange={(o) => { if (!o) closeStartDialog() }}>
        <DialogContent {...keepCountdown(!isDesktop && countdown !== null)}>
          <DialogHeader>
            <DialogTitle>Start — {category.name}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className="text-sm text-apex-muted space-y-1 mb-4">
              <div>Uczestnicy ogółem: <strong>{participants.length}</strong></div>
              <div>Zameldowani: <strong className={checkedIn < participants.length ? 'text-amber-400' : 'text-apex-yellow'}>{checkedIn}</strong></div>
              {checkedIn < participants.length && (
                <div className="mt-2 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-amber-400 text-xs">
                    <AlertTriangle size={13} /> {participants.length - checkedIn} uczestników niezameldowanych
                  </div>
                  <div className="border border-amber-400/30 bg-amber-400/5 max-h-32 overflow-y-auto">
                    {participants.filter(p => !p.checkin?.checkedInAt).map(p => (
                      <div key={p.id} className="flex items-center gap-2 px-2 py-1 text-xs border-b border-amber-400/20 last:border-0">
                        <span className="font-mono text-apex-muted w-8 shrink-0">#{p.bibNumber}</span>
                        <span className="text-apex-text">{p.firstName} {p.lastName}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            {countdown !== null ? (
              <div className="text-center py-4">
                <div className={`font-display text-8xl ${countdown === 0 ? 'text-apex-red' : 'text-apex-yellow'}`}>
                  {countdown === 0 ? 'START' : countdown}
                </div>
                <div className="text-sm text-apex-muted mt-2">{countdown === 0 ? 'Startowanie...' : 'Gotowość...'}</div>
              </div>
            ) : (
              <div className="space-y-3">
                <CountdownPicker value={countdownDuration} onChange={setCountdownDuration} />
                <Button className="w-full" onClick={beginCountdown} disabled={checkedIn === 0}>Rozpocznij odliczanie</Button>
              </div>
            )}
          </DialogBody>
          <DialogError failures={[['Nie wystartowano', start]]} />
          <DialogFooter>
            <Button variant="outline" onClick={closeStartDialog}>Anuluj</Button>
            {countdown === null && (
              <Button onClick={() => mutateOnce(qc, start, ['start', category.id])} disabled={sentOff(start) || checkedIn === 0}>
                {start.isPending ? 'Startowanie...' : 'Startuj teraz (bez odliczania)'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog zatrzymania */}
      <Dialog open={stopDialog} onOpenChange={o => { setStopDialog(o); forget(stop) }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Zatrzymaj — {category.name}</DialogTitle></DialogHeader>
          <DialogBody>
            <p className="text-sm text-apex-muted mb-4">
              Przesuń, aby potwierdzić zatrzymanie wyścigu. Tej operacji nie można cofnąć (możesz wznowić nowy bieg).
            </p>
            <div className="mb-4">
              <input
                type="range" min={0} max={100} value={sliderVal}
                onChange={e => setSliderVal(Number(e.target.value))}
                className="w-full accent-apex-yellow"
              />
              <p className="text-xs text-center text-apex-muted mt-1">
                {sliderVal < 100 ? `Przesuń, aby potwierdzić (${sliderVal}%)` : '✓ Gotowy do zatrzymania'}
              </p>
            </div>
            {sliderVal === 100 && (
              <Button className="w-full" variant="destructive" onClick={() => stop.mutate({ markDnf: true })} disabled={stop.isPending}>
                Zatrzymaj wyścig
              </Button>
            )}
          </DialogBody>
          <DialogError failures={[['Nie zatrzymano', stop]]} />
          <DialogFooter>
            <Button variant="outline" onClick={() => { setStopDialog(false); setSliderVal(0); forget(stop) }}>Anuluj</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog ręcznej mety */}
      <Dialog open={manualFinishOpen} onOpenChange={o => { setManualFinishOpen(o); finishes.forgetFailures() }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ręczna meta — {category.name}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <input
              type="text"
              placeholder="Numer startowy lub nazwisko..."
              value={bibSearch}
              onChange={e => setBibSearch(e.target.value)}
              autoFocus
              className="w-full bg-apex-surface border border-apex-border text-apex-text px-3 py-2 text-sm font-mono focus:outline-none focus:border-apex-yellow mb-3"
            />
            <div className={cn('border border-apex-border max-h-64 overflow-y-auto', !isDesktop && 'max-h-none')}>
              {finishRows.length === 0 && (
                <div className="py-4 text-center text-xs text-apex-muted">
                  {bibSearch.trim() ? 'Brak wyników' : 'Brak zawodników na trasie'}
                </div>
              )}
              {finishRows.map(r => (
                <div key={r.id} className="flex items-center gap-2 px-3 py-2 border-b border-apex-border last:border-0">
                  <span className="font-mono text-apex-muted w-10 shrink-0">#{r.participant?.bibNumber}</span>
                  <span className="flex-1 text-sm text-apex-text truncate">
                    {r.participant?.firstName} {r.participant?.lastName}
                  </span>
                  {r.finishTime || r.status !== 'started' ? (
                    <span className={cn('border border-transparent py-1 font-mono text-xs text-green-400', !isDesktop && 'flex h-11 items-center text-sm')}>
                      {r.finishTime ? `✓ ${clockText(r.finishTime)}` : statusLabel(r.status)}
                    </span>
                  ) : (
                    <button
                      className={cn('border border-apex-yellow text-apex-yellow px-3 py-1 text-xs font-bold uppercase tracking-wider hover:bg-apex-yellow hover:text-black transition-colors disabled:opacity-50', !isDesktop && 'h-11 px-5 text-sm')}
                      onClick={() => finishNow(r)}
                      disabled={finishes.busy(r.id)}
                    >
                      META
                    </button>
                  )}
                </div>
              ))}
            </div>
          </DialogBody>
          <DialogError over failures={finishes.failures('Nie zapisano mety')} />
          <DialogFooter>
            <Button variant="outline" onClick={() => { setManualFinishOpen(false); finishes.forgetFailures() }}>Zamknij</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

// Why a runner has the gun time instead of a start of their own.
function startReason(r) {
  if (r.startTimeSource === 'manual') return 'poprawiono ręcznie'
  if (r.startTimeTrigger === 'finish_crossing') return 'brak startu RFID (meta)'
  if (r.startTimeTrigger === 'auto_backfill') return 'brak startu RFID (auto)'
  if (!r.startTimeTrigger?.startsWith('checkpoint:')) return 'brak startu RFID'
  return r.checkpointName ? `brak startu RFID (pkt ${r.checkpointName})` : 'brak startu RFID (usunięty punkt)'
}

function AuditPanel({ gunStartFallback, missingStart, raceRunId, raceRun, onCorrect }) {
  const isDesktop = useIsDesktop()
  const [editingId, setEditingId] = useState(null)
  const [timeInput, setTimeInput] = useState('')

  const [badTime, setBadTime] = useState(false)

  const starts = useRowSaves({ queryKey: ['audit'], onSettled: onCorrect })
  const finishes = useRowSaves({ queryKey: ['audit'], onSettled: onCorrect })
  const guns = useRowSaves({ queryKey: ['audit'], onSettled: onCorrect }) // by participant, and ALL
  const ALL = 'all'
  const gunBusy = (p) => guns.busy(ALL) || guns.busy(p.participantId)

  // Phone and tablet: a saved runner moves to the other list or down this one.
  const lists = useHeldList({ gunStartFallback, missingStart }, { busy: starts.anyBusy || finishes.anyBusy || guns.anyBusy })

  const finishNow = (r) => {
    const finishTime = new Date().toISOString()
    if (!isDesktop) lists.hold()
    finishes.run(r.resultId, fullName(r), () => api.results.update(r.resultId, { finishTime }))
  }
  const assignGun = (people) => {
    if (!isDesktop) lists.hold()
    const one = people.length === 1
    guns.run(one ? people[0].participantId : ALL, one ? fullName(people[0]) : `(${people.length})`,
      () => api.races.assignGunStart(raceRunId, people.map(p => p.participantId)))
  }
  const openEditor = (r) => { setEditingId(r.resultId); setTimeInput(''); setBadTime(false) }
  const closeEditor = () => { setEditingId(null); setTimeInput(''); setBadTime(false) }

  // HH:MM:SS or HH:MM on the day of the race's start, the rule of the finish field.
  function parseTime(text, gunStartTime) {
    const parts = clockParts(text)
    if (!parts) return null
    const base = new Date(gunStartTime)
    base.setHours(...parts, 0)
    return base.toISOString()
  }

  const saveStart = (r) => {
    if (!raceRun?.startedAt) return
    const iso = parseTime(timeInput, raceRun.startedAt)
    if (!iso) { setBadTime(true); return }
    if (!isDesktop) lists.hold()
    starts.run(r.resultId, fullName(r), async () => {
      await api.results.update(r.resultId, { startTime: iso })
      // The card keeps the height of its editor until the list settles.
      if (isDesktop) closeEditor()
    })
  }

  const failures = [
    ...starts.failures('Nie zapisano startu'), ...finishes.failures('Nie zapisano mety'), ...guns.failures('Nie nadano czasu strzałki'),
  ]

  if (!lists.list.gunStartFallback.length && !lists.list.missingStart.length) {
    return (
      <div className="py-8 text-center text-xs text-apex-muted">
        Brak wpisów auditu.
      </div>
    )
  }

  if (!isDesktop) {
    return (
      <>
        <AuditCards
          gunStartFallback={lists.list.gunStartFallback.map(was => {
            const r = gunStartFallback.find(x => x.resultId === was.resultId) ?? was
            return {
              ...r,
              finishedNow: !was.finishTime && !!r.finishTime,
              correctedNow: was.startTimeSource !== 'manual' && r.startTimeSource === 'manual',
            }
          })}
          missingStart={lists.list.missingStart.map(p => ({ ...p, startedNow: !missingStart.some(x => x.participantId === p.participantId) }))}
          reasonOf={startReason}
          editingId={editingId}
          timeInput={timeInput}
          onTime={setTimeInput}
          onEdit={openEditor}
          onCancel={closeEditor}
          onSave={saveStart}
          onFinish={finishNow}
          onGun={assignGun}
          onTouch={lists.touch}
          startBusy={r => starts.busy(r.resultId)}
          finishBusy={r => finishes.busy(r.resultId)}
          gunBusy={gunBusy}
        />
        <ErrorBar failures={failures} />
      </>
    )
  }

  return (
    <div className="space-y-4">
      <ErrorBar failures={failures} />
      {/* Section: gun start fallback */}
      <div>
        <div className="flex items-center gap-2 mb-2">
          <span className="bg-amber-900 text-amber-400 text-xs font-bold px-2 py-0.5 uppercase tracking-widest">
            <AlertTriangle size={10} className="inline mr-1" />
            Brutto użyte zamiast netto
          </span>
          {gunStartFallback.filter(r => r.startTimeSource === 'gun').length > 0 && (
            <span className="text-xs text-apex-muted">
              {gunStartFallback.filter(r => r.startTimeSource === 'gun').length} do poprawy
            </span>
          )}
        </div>

        <div className="border border-apex-border">
          {/* Header row */}
          <div className="grid grid-cols-[2fr_1fr_1fr_1fr_1.5fr] gap-2 px-3 py-1.5 bg-apex-surface text-xs text-apex-muted uppercase tracking-widest border-b border-apex-border">
            <span>Zawodnik</span>
            <span>Netto*</span>
            <span>Brutto</span>
            <span>Powód</span>
            <span>Akcja</span>
          </div>

          {gunStartFallback.map(r => {
            const reason = startReason(r)

            const nettoLabel = r.durationMs ? formatDuration(r.durationMs) : '—'
            const bruttoLabel = r.gunDurationMs ? formatDuration(r.gunDurationMs) : '—'
            const isResolved = r.startTimeSource === 'manual'

            return (
              <div
                key={r.resultId}
                className={`grid grid-cols-[2fr_1fr_1fr_1fr_1.5fr] gap-2 px-3 py-2 border-b border-apex-border last:border-0 text-xs items-center ${isResolved ? 'opacity-50' : ''}`}
              >
                <span className="text-apex-text truncate">
                  {r.emoji && <span className="mr-1">{r.emoji}</span>}
                  {r.firstName} {r.lastName}
                  {r.bibNumber && <span className="ml-1 text-apex-muted">#{r.bibNumber}</span>}
                </span>

                <span className={isResolved ? 'text-green-400' : 'text-amber-400'}>
                  {nettoLabel}
                  <span className={`ml-1 text-xs font-bold px-1 ${isResolved ? 'bg-green-900 text-green-400' : 'bg-amber-900 text-amber-400'}`}>
                    {r.startTimeSource === 'manual' ? 'MANUAL' : 'GUN'}
                  </span>
                </span>

                <span className="text-apex-muted">{bruttoLabel}</span>

                <span className="text-apex-muted truncate" title={reason}>{reason}</span>

                <div className="flex items-center gap-1">
                  {!r.finishTime && (
                    <button
                      className="border border-apex-yellow text-apex-yellow px-2 py-0.5 text-xs font-bold uppercase tracking-wider hover:bg-apex-yellow hover:text-black transition-colors disabled:opacity-50"
                      onClick={() => finishNow(r)}
                      disabled={finishes.busy(r.resultId)}
                    >
                      META
                    </button>
                  )}
                  {isResolved ? (
                    <span className="text-apex-muted italic">poprawiono ✓</span>
                  ) : editingId === r.resultId ? (
                    <div className={cn('flex gap-1 items-center', badTime && 'flex-wrap')}>
                      <input
                        type="text"
                        placeholder="HH:MM:SS"
                        value={timeInput}
                        onChange={e => { setTimeInput(e.target.value); setBadTime(false) }}
                        className="bg-apex-surface border border-apex-border text-apex-text px-1.5 py-0.5 w-20 text-xs font-mono focus:outline-none focus:border-apex-yellow"
                      />
                      <button
                        className="border border-apex-border px-2 py-0.5 text-xs text-apex-text hover:border-apex-yellow hover:text-apex-yellow"
                        onClick={() => saveStart(r)}
                        disabled={starts.busy(r.resultId)}
                      >
                        OK
                      </button>
                      <button
                        className="text-apex-muted text-xs hover:text-apex-text"
                        onClick={closeEditor}
                      >✕</button>
                      {badTime && <span role="alert" className="w-full text-apex-red">HH:MM:SS lub HH:MM</span>}
                    </div>
                  ) : (
                    <button
                      className="border border-apex-border px-2 py-0.5 text-xs text-apex-text hover:border-apex-yellow hover:text-apex-yellow"
                      onClick={() => openEditor(r)}
                    >
                      Podaj czas startu
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        <p className="text-xs text-apex-muted mt-2">
          * GUN = użyto czasu brutto jako zastępstwo. MANUAL = ręcznie poprawiony przez operatora.
        </p>
      </div>

      {/* Checked-in participants with no start crossing */}
      {missingStart.length > 0 && (
        <div>
          <div className="flex items-center gap-2 mb-2">
            <span className="bg-blue-900 text-blue-400 text-xs font-bold px-2 py-0.5 uppercase tracking-widest">
              <AlertTriangle size={10} className="inline mr-1" />
              Zameldowani bez startu RFID
            </span>
            <span className="text-xs text-apex-muted">
              {missingStart.length} {missingStart.length === 1 ? 'osoba' : 'osób'}
            </span>
          </div>

          <div className="border border-apex-border">
            <div className="grid grid-cols-[2fr_1fr_1fr] gap-2 px-3 py-1.5 bg-apex-surface text-xs text-apex-muted uppercase tracking-widest border-b border-apex-border">
              <span>Zawodnik</span>
              <span>EPC</span>
              <span>Akcja</span>
            </div>

            {missingStart.map(p => (
              <div key={p.participantId} className="grid grid-cols-[2fr_1fr_1fr] gap-2 px-3 py-2 border-b border-apex-border last:border-0 text-xs items-center">
                <span className="text-apex-text truncate">
                  {p.emoji && <span className="mr-1">{p.emoji}</span>}
                  {p.firstName} {p.lastName}
                  {p.bibNumber && <span className="ml-1 text-apex-muted">#{p.bibNumber}</span>}
                </span>
                <span className="font-mono text-apex-muted truncate">{p.rfidEpc}</span>
                <button
                  className="border border-apex-border px-2 py-0.5 text-xs text-apex-text hover:border-apex-yellow hover:text-apex-yellow disabled:opacity-50"
                  onClick={() => assignGun([p])}
                  disabled={gunBusy(p)}
                >
                  Nadaj czas strzałki
                </button>
              </div>
            ))}
          </div>

          {missingStart.length > 1 && (
            <button
              className="mt-2 border border-apex-border px-3 py-1 text-xs text-apex-text hover:border-apex-yellow hover:text-apex-yellow disabled:opacity-50"
              onClick={() => assignGun(missingStart)}
              disabled={missingStart.some(gunBusy)}
            >
              Nadaj czas strzałki wszystkim ({missingStart.length})
            </button>
          )}
        </div>
      )}
    </div>
  )
}
