import { useState, useRef } from 'react'
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import { computeTeamResults, formatTeamMs } from '@leszyrun/ui/teamResults'
import { api } from '../../lib/api.js'
import { useWsEvent } from '../../lib/ws.js'
import { cn } from '../../lib/utils.js'
import { Button } from '../ui/button.jsx'
import { Input } from '../ui/input.jsx'
import { Card, CardHeader, CardTitle, CardContent } from '../ui/card.jsx'
import { Tip } from './Tip.jsx'
import { LapCard, ManualPassCard, TeamCards } from './LapCards.jsx'
import { ChipRow } from '../ui/chips.jsx'
import { ErrorBar } from '../ui/error-bar.jsx'
import { TimeField } from '../ui/time-field.jsx'
import { useRowSaves } from '../../lib/useRowSaves.js'
import { useHeldOrder } from '../../lib/useHeldOrder.js'
import { clockParts } from '../../lib/timeInput.js'
import { useIsDesktop } from '../../lib/useIsDesktop.js'
import { VIEWS, TIPS, REASONS, SOURCE_TIPS, STATE_TIPS, SOURCE, stateOf, STATE_CLASS, FLAG_TIPS, clock, clockTenths, fullName } from './lapLabels.js'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from '../ui/dialog.jsx'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../ui/select.jsx'
import { ChevronDown, ChevronRight, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { pairLapsWithPasses, passesByRunner, keepLastOnline } from '../../lib/manualPasses.js'
import { sameLapNeighbours, needsDecision, decisionReason, possiblyMissedLaps, shownLaps, lapStream, SAME_LAP_FALLBACK_MS } from '../../lib/teamLapReview.js'

// Relay in any order: the teams' laps live, and the operator's corrections (add a lap the
// chip missed, move one to the teammate who ran it, fix its time, remove a false one).
// Standings come from @leszyrun/ui computeTeamResults, the same rule as the public page.

const pad = (n) => String(n).padStart(2, '0')
const toLocal = (v) => {
  const d = new Date(v)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
export default function TeamLapsPanel({ category, run }) {
  const isDesktop = useIsDesktop()
  const qc = useQueryClient()
  const key = ['team-laps', run.id]
  const { data: laps = [] } = useQuery({ queryKey: key, queryFn: () => api.teamLaps.list(run.id), refetchInterval: 5000 })
  // Volunteer passes of an every-pass checkpoint; [] (and nothing shown) when the event has none.
  const { data: passBody } = useQuery({
    queryKey: ['checkpoint-passes', run.id],
    queryFn: () => api.checkpointPasses.list(run.id),
    refetchInterval: 5000,
    placeholderData: keepPreviousData,
  })
  // An offline answer carries no passes: keep the last online answer's and say so.
  const lastPasses = useRef({ passes: [] })
  const { passes, offline: passesOffline } = (lastPasses.current = keepLastOnline(lastPasses.current, passBody))
  // The „Wolontariusz” column applies when an every-pass checkpoint covers this category.
  const lastEnabled = useRef(false)
  if (passBody && typeof passBody.enabled === 'boolean') lastEnabled.current = passBody.enabled
  const volunteerOn = lastEnabled.current
  const passesOf = passesByRunner(passes)
  // The same names as the participants table: a host team's from host_teams, a registration
  // team's read from Supabase (never stored on the host); none → the squad's surnames.
  const { data: teamNames = {} } = useQuery({
    queryKey: ['team-names', category.eventId],
    queryFn: () => api.participants.teamNames(category.eventId),
    enabled: !!category.eventId,
    staleTime: 60_000,
  })
  const { data: event } = useQuery({
    queryKey: ['events', category.eventId],
    queryFn: () => api.events.get(category.eventId),
    enabled: !!category.eventId,
    staleTime: 60_000,
  })
  // Two laps of one team closer than the min lap time are one lap.
  const sameLapMs = event?.minFinishSeconds > 0 ? event.minFinishSeconds * 1000 : SAME_LAP_FALLBACK_MS
  useWsEvent('team:lap', (p) => { if (p?.raceRunId === run.id) qc.invalidateQueries({ queryKey: key }) })

  const [open, setOpen] = useState(() => new Set())
  const [dialog, setDialog] = useState(null) // { teamId, lap?, key }: `key` of its save, new for every added lap
  const added = useRef(0)
  const openDialog = (d) => {
    const key = d.lap?.lapId ?? `new ${++added.current}`
    saves.forget(key)
    setDialog({ ...d, key })
  }
  const [error, setError] = useState('')
  // teams: laps under each team, runners: the same grouped by runner, stream: every team's laps
  // in one list, the newest first.
  const [view, setView] = useState('teams')
  const [showRemoved, setShowRemoved] = useState(false)
  const [confirm, setConfirm] = useState(null) // { title, lines, actions: [{ label, run }] }

  const done = () => { setError(''); qc.invalidateQueries({ queryKey: key }) }
  const update = useMutation({ mutationFn: ({ id, ...body }) => api.teamLaps.update(id, body), onSuccess: done, onError: (e) => setError(e.message) })

  // The dialog of a lap saves here on both layouts. Phone and tablet: each lap saves by itself, and
  // the cards keep their places (and what they asked) until the operator's hand rests; `drawn` are
  // the laps of now in the state they had at the first tap. The panel is mounted anew for every race run.
  const saves = useRowSaves({ queryKey: key, onSettled: () => qc.invalidateQueries({ queryKey: key }) })
  const list = useHeldOrder(laps.map(({ id, status, deletedAt, reviewedAt }) => ({ id, status, deletedAt, reviewedAt })), { busy: saves.anyBusy, runs: [run.id] })
  const now = (l) => laps.find(x => x.id === l.id)
  const drawn = !list.held ? laps : list.held.filter(now).map(l => ({ ...now(l), ...l }))
  // What a tap has made of a held lap: its new state, in the place of its buttons.
  const doneOf = (l) => {
    const cur = list.held && now(l)
    return cur && stateOf(cur) !== stateOf(l) ? stateOf(cur) : null
  }
  // `others`: laps rejected together with this one.
  const save = async (lap, body, others = []) => {
    const steps = [{ id: lap.id, ...body }, ...others.map(o => ({ id: o.id, deleted: true }))]
    if (!isDesktop) {
      list.hold()
      saves.run(lap.id, lapLine(lap), async () => { for (const { id, ...b } of steps) await api.teamLaps.update(id, b) })
    } else if (steps.length === 1) update.mutate(steps[0])
    else {
      try { for (const s of steps) await update.mutateAsync(s) } catch { /* the error is shown by the mutation */ }
    }
  }

  // By the time a lap is saved its dialog may be closed and another one open.
  const saveDialog = async ({ participantId, closedAt }) => {
    const own = dialog
    const line = own.lap ? lapLine(own.lap) : `${clock(closedAt)} · ${fullName(results.find(r => r.participantId === participantId)?.participant)}`
    if (await saves.run(own.key, line, () => (own.lap
      ? api.teamLaps.update(own.lap.lapId, { closedAt })
      : api.teamLaps.create(run.id, { participantId, closedAt })))) setDialog(cur => (cur === own ? null : cur))
  }

  const results = (run.results || []).filter(r => r.participant?.teamId && !r.participant.removedAt)
  const teams = computeTeamResults({
    mode: 'relay_free', results, laps, gunStartedAt: run.startedAt,
    lapCount: category.teamLapCount ?? undefined,
    raceFinished: run.status === 'finished',
  })
  const membersOf = (teamId) => results.filter(r => r.participant.teamId === teamId).map(r => r.participant)
  const legOf = new Map()
  for (const t of teams) for (const m of t.members) legOf.set(m.lapId, m)
  const listed = shownLaps(drawn, showRemoved)
  const removedCount = laps.length - laps.filter(l => !l.deletedAt).length
  // With nothing removed the button is gone, so the toggle must not stay on unseen.
  if (showRemoved && removedCount === 0) setShowRemoved(false)
  const withLeg = (l) => ({ ...l, leg: legOf.get(l.id)?.leg, legMs: legOf.get(l.id)?.legMs })
  const rowsOf = (teamId) => listed
    .filter(l => l.teamId === teamId)
    .map(withLeg)
    .sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt))
  const act = {
    busy: (lap) => saves.busy(lap.id),
    doneOf,
    setRunner: (lap, participantId) => save(lap, { participantId }),
    editTime: (lap) => openDialog({ teamId: lap.teamId, lap: { ...lap, lapId: lap.id } }),
    review: (lap) => save(lap, { reviewed: !lap.reviewedAt }),
    // A counted lap is a lap of the standings: removing it asks first.
    reject: (lap) => lap.status === 'counted'
      ? setConfirm({
        title: 'Odrzucić okrążenie?',
        lines: [lapLine(lap)],
        actions: [{ label: 'Odrzuć', run: () => save(lap, { deleted: true }) }],
      })
      : save(lap, { deleted: true }),
    restore: (lap) => save(lap, { deleted: false }),
    // Approving a candidate: other candidates of the team within the min lap time are the same
    // lap; they are rejected only once the operator confirms the list.
    count: (lap) => {
      const others = sameLapNeighbours(lap, laps, sameLapMs).filter(l => l.status === 'candidate')
      if (!others.length) return save(lap, { status: 'counted' })
      setConfirm({
        title: `Zaliczyć ${clock(lap.closedAt)} i odrzucić?`,
        lines: others.map(lapLine),
        actions: [
          { label: 'Tylko zalicz', outline: true, run: () => save(lap, { status: 'counted' }) },
          { label: 'Zalicz i odrzuć', run: () => save(lap, { status: 'counted' }, others) },
        ],
      })
    },
  }
  const runnerOf = (lap) => results.find(r => r.participantId === lap.participantId)?.participant
  const lapLine = (lap) => `${clock(lap.closedAt)} · ${lap.participantId ? fullName(runnerOf(lap)) : 'bez biegacza'}`
  const sameLap = (lap) => lap.status === 'candidate' && !lap.deletedAt && sameLapNeighbours(lap, laps, sameLapMs).length > 0
  // A counted lap far longer than the team's usual one may hide a lap whose baton read was
  // missed. It waits in „Do decyzji” until approved or split with „+ Okrążenie”.
  const missedOf = (of) => possiblyMissedLaps(of.map(l => ({ ...l, legMs: legOf.get(l.id)?.legMs })))
  const missed = missedOf(laps)
  const maybeMissed = (lap) => missed.has(lap.id) && !lap.reviewedAt
  const missedAsked = list.held ? missedOf(drawn) : missed
  const pending = drawn.filter(l => needsDecision(l, missedAsked))
    .sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt))
  const teamLabel = (teamId) => teamNames[teamId] || membersOf(teamId).map(p => p.lastName).join(' · ')
  const passParticipant = (pass) => results.find(r => r.participantId === pass.participantId)?.participant
  const passTeam = (pass) => { const t = passParticipant(pass)?.teamId; return t ? teamLabel(t) : null }
  const passRunner = (pass) => {
    const p = passParticipant(pass)
    return p ? fullName(p) : `#${pass.bibNumber}`
  }
  const teamOf = (participantId) => results.find(r => r.participantId === participantId)?.participant?.teamId ?? null
  const toggle = (id) => setOpen(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })

  return (
    <Card className="mb-4" onPointerDown={list.touch}>
      <CardHeader className="py-2.5">
        <CardTitle className="text-sm flex flex-wrap items-center justify-between gap-2">
          <span className="truncate">{category.name} · okrążenia drużyn</span>
          {passesOffline && <span className="text-[10px] font-normal text-apex-muted whitespace-nowrap">wolontariusz: brak połączenia</span>}
          {isDesktop && <span className="flex flex-wrap items-center gap-1.5">
            {removedCount > 0 && (
              <Tip text={TIPS.removedButton}><span><Button variant="outline" size="sm" className={cn('whitespace-nowrap', showRemoved && 'border-apex-yellow text-apex-yellow')}
                aria-pressed={showRemoved} onClick={() => setShowRemoved(v => !v)}>
                Odrzucone ({removedCount})
              </Button></span></Tip>
            )}
            {VIEWS.map(([id, label, tip]) => (
              <Tip key={id} text={tip}><span><Button variant="outline" size="sm" aria-pressed={view === id}
                className={cn('whitespace-nowrap', view === id && 'border-apex-yellow text-apex-yellow')}
                onClick={() => setView(id)}>
                {label}
              </Button></span></Tip>
            ))}
          </span>}
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0" data-keep={isDesktop ? undefined : `${view} ${showRemoved}`}>
        {!isDesktop && (
          <div className="flex flex-wrap gap-2 border-b border-apex-border p-3">
            <ChipRow options={VIEWS} value={view} onChange={setView} label="Widok okrążeń" />
            {removedCount > 0 && (
              <Button variant="outline" size="sm" className={cn(showRemoved && 'border-apex-yellow text-apex-yellow')} aria-pressed={showRemoved} onClick={() => setShowRemoved(v => !v)}>
                Odrzucone ({removedCount})
              </Button>
            )}
          </div>
        )}
        <ErrorBar failures={saves.failures('Nie zapisano okrążenia', dialog?.key)} />
        {isDesktop && error && <div className="px-3 py-2 text-xs text-apex-red border-b border-apex-border">{error}</div>}
        {pending.length > 0 && (
          <div className="border-b border-apex-border">
            <div className="px-3 py-2 text-xs font-bold uppercase tracking-widest text-apex-yellow">Do decyzji ({pending.filter(l => !doneOf(l)).length})</div>
            <div className={isDesktop ? 'px-2 pb-2 text-xs' : 'grid gap-2 px-3 pb-3 sm:grid-cols-2'}>
              {pending.map(l => (
                <LapRow key={l.id} lap={withLeg(l)} team={teamLabel(l.teamId)} reason={decisionReason(l, missedAsked)}
                  members={membersOf(l.teamId)} act={act} sameLap={sameLap(l)}
                  maybeMissed={decisionReason(l, missedAsked) !== 'long' && maybeMissed(l)} decide />
              ))}
            </div>
          </div>
        )}
        {!isDesktop ? view !== 'stream' && (
          <TeamCards
            teams={teams}
            nameOf={id => teamNames[id]}
            membersOf={membersOf}
            isOpen={id => view === 'runners' || open.has(id)}
            onToggle={view === 'teams' ? toggle : null}
            onAdd={teamId => openDialog({ teamId })}
            laps={teamId => (
              <LapList rows={rowsOf(teamId)} members={membersOf(teamId)} passesOf={passesOf} byRunner={view === 'runners'} act={act} sameLap={sameLap} maybeMissed={maybeMissed} />
            )}
          />
        ) : <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-apex-border bg-apex-surface-2 text-apex-muted uppercase tracking-wider">
              <th className="text-left px-2 py-2 w-8"></th>
              <th className="text-left px-2 py-2 w-10">Poz.</th>
              <th className="text-left px-2 py-2">Drużyna</th>
              <th className="text-right px-2 py-2 w-16"><Tip text={TIPS.laps}><span className="cursor-help">Okr.</span></Tip></th>
              <th className="text-right px-2 py-2 w-24"><Tip text={TIPS.last}><span className="cursor-help">Ostatnie</span></Tip></th>
              <th className="text-right px-2 py-2 w-24"><Tip text={TIPS.gap}><span className="cursor-help">Strata</span></Tip></th>
              <th className="px-2 py-2 w-28"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-apex-border">
            {teams.map(t => {
              // „Biegacze” is the laps by runner, so every team is open there.
              const isOpen = view === 'runners' || (view === 'teams' && open.has(t.teamId))
              return [
                <tr key={t.teamId} className="hover:bg-apex-surface-2">
                  <td className="px-2 py-1.5">
                    {view === 'teams' && (
                      <button type="button" onClick={() => toggle(t.teamId)} className="text-apex-muted hover:text-apex-text" aria-expanded={isOpen}>
                        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </button>
                    )}
                  </td>
                  <td className="px-2 py-1.5 font-display text-lg text-apex-yellow">{t.position ?? '—'}</td>
                  <td className="px-2 py-1.5">
                    {(() => {
                      const surnames = membersOf(t.teamId).map(p => p.lastName).join(' · ')
                      const name = teamNames[t.teamId]
                      return <span className={cn('block truncate', name ? 'text-apex-text-bright' : 'text-apex-text')} title={surnames}>{name || surnames}</span>
                    })()}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono font-bold text-apex-yellow-bright">{t.completed}</td>
                  <td className="px-2 py-1.5 text-right font-mono">{t.totalMs != null ? formatTeamMs(t.totalMs) : '—'}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-apex-muted">
                    {t.gapLaps > 0 ? `−${t.gapLaps} okr.` : t.gapMs > 0 ? `+${formatTeamMs(t.gapMs)}` : ''}
                  </td>
                  <td className="px-2 py-1.5 text-right">
                    <Button variant="outline" size="sm" className="whitespace-nowrap" onClick={() => openDialog({ teamId: t.teamId })}>
                      <Plus size={12} /> Okrążenie
                    </Button>
                  </td>
                </tr>,
                isOpen && (
                  <tr key={`${t.teamId}-laps`} className="bg-apex-surface-2">
                    <td></td>
                    <td colSpan={6} className="px-2 py-2">
                      <LapList rows={rowsOf(t.teamId)} members={membersOf(t.teamId)} passesOf={passesOf} byRunner={view === 'runners'} act={act} sameLap={sameLap} maybeMissed={maybeMissed} />
                    </td>
                  </tr>
                ),
              ]
            })}
          </tbody>
        </table>}
        {view === 'stream' && (
          <div className={isDesktop ? 'border-t border-apex-border px-2 py-1 text-xs divide-y divide-apex-border' : 'grid gap-2 p-3 sm:grid-cols-2'}>
            {isDesktop && volunteerOn && (
              <div className="py-1 flex items-center gap-x-2 text-[10px] font-bold uppercase tracking-wider text-apex-muted whitespace-nowrap">
                <span className="w-36 shrink-0">Drużyna</span>
                <span className="w-12 shrink-0">Okr.</span>
                <span className="w-20 shrink-0">Antena</span>
                <span className="w-24 shrink-0">Wolontariusz</span>
                <span className="min-w-[6rem] shrink-0 text-right">Czas</span>
                <span>Zawodnik</span>
              </div>
            )}
            {listed.length === 0 && passes.length === 0 && <div className="py-2 text-xs text-apex-muted">—</div>}
            {volunteerOn
              ? pairLapsWithPasses(listed, passes, { teamOf }).map(r => r.lap
                ? <LapRow key={r.key} lap={withLeg(r.lap)} team={teamLabel(r.lap.teamId)} members={membersOf(r.lap.teamId)} act={act}
                  sameLap={sameLap(r.lap)} maybeMissed={maybeMissed(r.lap)}
                  volunteer={{ pass: r.pass, flag: r.flag, runner: r.pass ? passRunner(r.pass) : null }} />
                : <ManualPassRow key={r.key} flag={r.flag} pass={r.pass} team={r.teamId ? teamLabel(r.teamId) : null} runner={passRunner(r.pass)} />)
              : lapStream(listed).map(l => <LapRow key={l.id} lap={withLeg(l)} team={teamLabel(l.teamId)} members={membersOf(l.teamId)} act={act} sameLap={sameLap(l)} maybeMissed={maybeMissed(l)} />)}
          </div>
        )}
      </CardContent>

      {dialog && (
        <LapDialog
          members={membersOf(dialog.teamId)}
          lap={dialog.lap}
          key={dialog.key}
          saving={saves.busy(dialog.key)}
          error={saves.errorOf(dialog.key)?.message}
          onClose={() => { saves.forget(dialog.key); setDialog(null) }}
          onSave={saveDialog}
        />
      )}
      {confirm && <ConfirmDialog {...confirm} saving={update.isPending} onClose={() => setConfirm(cur => (cur === confirm ? null : cur))} />}
    </Card>
  )
}

function LapList({ rows, members, passesOf, byRunner, act, sameLap, maybeMissed }) {
  const isDesktop = useIsDesktop()
  const list = isDesktop ? 'divide-y divide-apex-border' : 'grid gap-2 sm:grid-cols-2'
  if (!byRunner && !rows.length) return <div className="text-apex-muted">—</div>
  if (!byRunner) return <div className={list}>{rows.map(l => <LapRow key={l.id} lap={l} members={members} act={act} sameLap={sameLap(l)} maybeMissed={maybeMissed(l)} />)}</div>
  const groups = [...members.map(p => [p.id, fullName(p)]), [null, 'bez biegacza']].filter(([id]) =>
    rows.some(l => (l.participantId ?? null) === id) || (id !== null && (passesOf.get(id) ?? []).length > 0))
  if (!groups.length) return <div className="text-apex-muted">—</div>
  return (
    <div className="space-y-2">
      {groups.map(([id, label]) => {
        const mine = rows.filter(l => (l.participantId ?? null) === id)
        const manual = id === null ? [] : (passesOf.get(id) ?? [])
        return (
          <div key={id ?? 'none'}>
            <div className={cn('text-[11px] font-bold uppercase tracking-wider text-apex-muted', !isDesktop && 'py-1 text-sm text-apex-text')}>
              {label} · {mine.filter(l => !l.deletedAt && l.status === 'counted').length} okr.{manual.length > 0 && ` · ${manual.length} wolontariusz`}
            </div>
            {manual.length > 0 && (
              <div className="font-mono text-[11px] text-apex-muted flex flex-wrap gap-x-2">
                {manual.map(p => <span key={p.id} className="whitespace-nowrap">{clockTenths(p.observedAt)}</span>)}
              </div>
            )}
            <div className={list}>{mine.map(l => <LapRow key={l.id} lap={l} members={members} act={act} sameLap={sameLap(l)} maybeMissed={maybeMissed(l)} />)}</div>
          </div>
        )
      })}
    </div>
  )
}

const AMBER = 'bg-amber-500/15 outline outline-1 outline-amber-500/60'

function ManualPassRow(props) {
  const isDesktop = useIsDesktop()
  const { pass, team, runner, flag } = props
  if (!isDesktop) return <ManualPassCard {...props} />
  return (
    <div className={cn('py-1.5 flex flex-wrap items-center gap-x-2 gap-y-1', flag && AMBER)} title={flag ? FLAG_TIPS[flag] : undefined}>
      <span className="w-36 truncate text-apex-text-bright shrink-0" title={team ?? ''}>{team ?? ''}</span>
      <span className="w-12 shrink-0 text-apex-muted">—</span>
      <span className="w-20 shrink-0 font-mono text-apex-muted">—</span>
      <span className="w-24 shrink-0 font-mono text-amber-400 whitespace-nowrap">{clockTenths(pass.observedAt)}</span>
      <span className="min-w-[6rem] shrink-0 text-right font-mono">—</span>
      <span className="truncate">{runner}</span>
    </div>
  )
}

function LapRow(props) {
  const isDesktop = useIsDesktop()
  const { lap, team, reason, members, act, decide, sameLap, maybeMissed, volunteer } = props
  if (!isDesktop) return <LapCard {...props} />
  const state = stateOf(lap)
  const counted = lap.status === 'counted' && !lap.deletedAt
  const iconBtn = 'text-apex-muted hover:text-apex-text'
  const flag = volunteer?.flag
  const flagTitle = flag === 'runner_mismatch' ? `Wolontariusz: ${volunteer.runner}` : flag ? FLAG_TIPS[flag] : undefined
  return (
    <div className={cn('py-1.5 flex flex-wrap items-center gap-x-2 gap-y-1', lap.deletedAt && 'opacity-60', flag && AMBER)} title={flagTitle}>
      {team != null && <span className="w-36 truncate text-apex-text-bright shrink-0" title={team}>{team}</span>}
      {reason && <Tip text={REASONS[reason][1]}><span className="w-32 shrink-0 font-bold uppercase tracking-wider text-[10px] text-apex-yellow whitespace-nowrap cursor-help">{REASONS[reason][0]}</span></Tip>}
      <span className="w-12 font-bold text-apex-muted uppercase shrink-0">{counted && lap.leg != null ? `Okr. ${lap.leg}` : ''}</span>
      <span className={cn('font-mono text-apex-muted', volunteer && 'w-20 shrink-0', lap.deletedAt && 'line-through')}>{clock(lap.closedAt)}</span>
      {volunteer && <span className={cn('w-24 shrink-0 font-mono whitespace-nowrap', volunteer.pass ? 'text-amber-400' : 'text-apex-muted')}>{volunteer.pass ? clockTenths(volunteer.pass.observedAt) : '—'}</span>}
      <span className="font-mono min-w-[6rem] shrink-0 whitespace-nowrap text-right">{counted && lap.legMs != null ? formatTeamMs(lap.legMs) : '—'}</span>
      <div className="min-w-[9rem] flex-1 basis-40">
        <Select value={lap.participantId ?? ''} onValueChange={v => act.setRunner(lap, v)}>
          <SelectTrigger className="h-7 text-xs" title="Zmień biegacza"><SelectValue placeholder="bez biegacza" /></SelectTrigger>
          <SelectContent>
            {members.map(p => <SelectItem key={p.id} value={p.id}>{fullName(p)}</SelectItem>)}
          </SelectContent>
        </Select>
        {flag === 'runner_mismatch' && <div className="text-apex-muted text-[10px] whitespace-nowrap">wol.: #{volunteer.pass.bibNumber}</div>}
      </div>
      <Tip text={SOURCE_TIPS[lap.source] ?? ''}><span className="text-apex-muted whitespace-nowrap cursor-help">{SOURCE[lap.source] ?? lap.source}</span></Tip>
      {lap.peakRssiCdbm != null && <Tip text={TIPS.peak}><span className="font-mono text-apex-muted whitespace-nowrap cursor-help">{`${(lap.peakRssiCdbm / 100).toFixed(1)} dBm`}</span></Tip>}
      <Tip text={STATE_TIPS[state]}><span className={cn('border px-1.5 py-0.5 uppercase tracking-wider text-[10px] whitespace-nowrap cursor-help', STATE_CLASS[state])}>{state}</span></Tip>
      {sameLap && <Tip text={TIPS.sameLap}><span className="text-apex-yellow whitespace-nowrap cursor-help">to samo okrążenie?</span></Tip>}
      {maybeMissed && <Tip text={TIPS.missed}><span className="text-apex-yellow whitespace-nowrap cursor-help">możliwe pominięte okrążenie</span></Tip>}
      <span className="ml-auto flex items-center gap-1.5 whitespace-nowrap">
        {lap.status === 'candidate' && !lap.deletedAt && (
          <Button variant="outline" size="sm" className="whitespace-nowrap" onClick={() => act.count(lap)}>Zalicz</Button>
        )}
        {!decide && (
          <button type="button" title="Zmień czas" className={iconBtn} onClick={() => act.editTime(lap)}><Pencil size={13} /></button>
        )}
        {counted && (!decide || !lap.reviewedAt) && (
          <Button variant="outline" size="sm" className="whitespace-nowrap" onClick={() => act.review(lap)}>
            {lap.reviewedAt ? 'Cofnij zatw.' : 'Zatwierdź'}
          </Button>
        )}
        {lap.deletedAt
          ? <Button variant="outline" size="sm" className="whitespace-nowrap" onClick={() => act.restore(lap)}><RotateCcw size={12} /> Przywróć</Button>
          : <Button variant="outline" size="sm" className="whitespace-nowrap" onClick={() => act.reject(lap)}><Trash2 size={12} /> Odrzuć</Button>}
      </span>
    </div>
  )
}

function LapDialog({ members, lap, saving, error, onClose, onSave }) {
  const [participantId, setParticipantId] = useState(lap?.participantId ?? members[0]?.id ?? '')
  const isDesktop = useIsDesktop()
  const [at, setAt] = useState(toLocal(lap?.closedAt ?? new Date()))
  const [day, time] = at.split('T')
  // A time still being typed on the phone's keypad.
  const parts = clockParts(time)
  const closedAt = new Date(`${day}T00:00`)
  if (parts) closedAt.setHours(...parts, 0)
  const whole = !!parts && !Number.isNaN(closedAt.getTime())
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{!lap ? 'Dodaj okrążenie' : lap.leg != null ? `Okrążenie ${lap.leg} · czas` : 'Zmień czas'}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {!lap && (
            <div>
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Zawodnik</span>
              <Select value={participantId} onValueChange={setParticipantId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {members.map(p => <SelectItem key={p.id} value={p.id}>{fullName(p)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div>
            <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Przebiegnięcie bramki</span>
            {!isDesktop && (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <TimeField value={time ?? ''} onChange={v => setAt(`${day}T${v}`)} aria-label="Godzina" className="min-w-0 flex-1" />
                  <Button variant="outline" type="button" className="h-14" onClick={() => setAt(toLocal(new Date()))}>Teraz</Button>
                </div>
                <Input type="date" value={day} onChange={e => setAt(`${e.target.value}T${time ?? ''}`)} aria-label="Data" />
              </div>
            )}
            {isDesktop && <div className="flex items-center gap-2">
              <Input type="datetime-local" step="1" value={at} onChange={e => setAt(e.target.value)} className="flex-1" />
              <Button variant="outline" size="sm" type="button" onClick={() => setAt(toLocal(new Date()))}>Teraz</Button>
            </div>}
          </div>
          {error && <p className={cn('text-xs text-apex-red')}>{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Anuluj</Button>
          <Button disabled={saving || !whole || (!lap && !participantId)}
            onClick={() => onSave({ participantId, closedAt: closedAt.toISOString() })}>
            {saving ? 'Zapisywanie...' : 'Zapisz'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ConfirmDialog({ title, lines, actions, saving, onClose }) {
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <ul className="space-y-1 font-mono text-xs">
            {lines.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        </DialogBody>
        <DialogFooter className="flex-wrap">
          <Button variant="outline" className="whitespace-nowrap" onClick={onClose}>Anuluj</Button>
          {actions.map(a => (
            <Button key={a.label} variant={a.outline ? 'outline' : 'default'} className="whitespace-nowrap" disabled={saving}
              onClick={async () => { await a.run(); onClose() }}>
              {a.label}
            </Button>
          ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
