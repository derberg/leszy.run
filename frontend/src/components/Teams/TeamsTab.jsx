import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api.js'
import { teamLabels, teamLabelText } from '../../lib/teamGroups.js'
import { Button } from '../ui/button.jsx'
import { cn } from '../../lib/utils.js'
import TeamMemberCard from './TeamMemberCard.jsx'
import ParticipantSheet from '../ParticipantsTable/ParticipantSheet.jsx'
import { MoreMenu } from '../ui/more-menu.jsx'
import { ErrorBar } from '../ui/error-bar.jsx'
import { useIsDesktop } from '../../lib/useIsDesktop.js'
import RfidAssignDialog from '../ParticipantsTable/RfidAssignDialog.jsx'
import { Wifi, Printer, X, ChevronRight, ChevronDown, UserCheck, UserX, Ban, IdCard } from 'lucide-react'
import { Input } from '../ui/input.jsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from '../ui/dialog.jsx'
import { teamCheckinPlan, checkinDocuments, isMinor, minorDocuments, isConfirmed } from '../../lib/teamCheckin.js'
import { batonTagClashes, takenTags } from '../../lib/batons.js'
import { teamRoster, personText, bibText } from '../../lib/teamRoster.js'
import { printTeamRoster, printTeamCards } from '../../lib/teamRosterPrint.js'
import { useConsentPending, useConsentGate } from '../Checkin/ConsentCheckinDialog.jsx'
import { pendingAmong, pendingCount } from '../../lib/consentPending.js'

const REFUSED = 'Nie zapisano zmiany' // the sheet shows it too, so closing the sheet drops it
const shortEpc = (epc) => epc.length > 8 ? `…${epc.slice(-6)}` : epc

export default function TeamsTab({ eventId, eventName, categories }) {
  const qc = useQueryClient()
  const isDesktop = useIsDesktop()
  const [sheet, setSheet] = useState(null) // { id, draft } of the runner edited in the sheet (phone and tablet)
  const [target, setTarget] = useState(null) // { teamId, label }
  const [error, setError] = useState(null) // { message, label? }: `label` names the action in the bar of the phone layout
  const [open, setOpen] = useState(() => new Set()) // expanded team ids
  const [confirm, setConfirm] = useState(null) // { label, people, needsConfirm } awaiting the desk's ticks
  const [ticks, setTicks] = useState({}) // { [participantId]: true }
  const [checkingIn, setCheckingIn] = useState(null) // team id or participant id in progress; one run at a time
  const [refused, setRefused] = useState(0) // bumped on a refused edit, so the inputs reload what the host holds

  const relayCats = (categories || []).filter(c => c.teamMode === 'relay_free')

  const { data: participants = [] } = useQuery({
    queryKey: ['participants', eventId],
    queryFn: () => api.participants.list(eventId),
  })
  const { data: teamNames = {}, isLoading: namesLoading } = useQuery({
    queryKey: ['team-names', eventId],
    queryFn: () => api.participants.teamNames(eventId),
    enabled: relayCats.length > 0,
    staleTime: 60_000,
  })
  const { data: captains = {}, isLoading: captainsLoading } = useQuery({
    queryKey: ['team-captains', eventId],
    queryFn: () => api.participants.teamCaptains(eventId),
    enabled: relayCats.length > 0,
    staleTime: 60_000,
  })
  const { data: batons = [] } = useQuery({
    queryKey: ['team-batons', eventId],
    queryFn: () => api.teamBatons.list(eventId).then(r => r.data ?? r),
    enabled: relayCats.length > 0,
  })

  const { data: documents = [], isLoading: documentsLoading } = useQuery({
    queryKey: ['documents', eventId],
    queryFn: () => api.documents.list(eventId),
    enabled: relayCats.length > 0,
  })
  const minorDocs = minorDocuments(documents)
  const consent = useConsentPending(eventId, relayCats.length > 0 && participants.some(p => p.registrationId))
  const { gate: consentGate, dialog: consentDialog } = useConsentGate(eventId, consent)

  const refresh = () => qc.invalidateQueries({ queryKey: ['team-batons', eventId] })
  const refreshParticipants = () => qc.invalidateQueries({ queryKey: ['participants', eventId] })

  const update = useMutation({
    mutationFn: ({ id, ...body }) => api.participants.update(id, body),
    onSuccess: () => { setError(null); refreshParticipants() },
    onError: (err) => { setError({ label: REFUSED, message: err.message }); setRefused(n => n + 1); refreshParticipants() },
  })
  const renameTeam = useMutation({
    mutationFn: ({ teamId, name }) => api.participants.setHostTeamName(eventId, teamId, name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['team-names', eventId] }),
  })
  const uncheckin = useMutation({
    mutationFn: (id) => api.participants.uncheckin(id),
    onSuccess: () => { setError(null); refreshParticipants() },
    onError: (err, id) => setError({ label: `Nie cofnięto zameldowania: ${personText(participants.find(p => p.id === id) ?? {})}`, message: err.message }),
  })

  // Checks the people in one after another (a team is at most ten), so one failure names who is
  // left; the others stay checked in.
  const runCheckin = async (key, people) => {
    setCheckingIn(key)
    setError(null)
    const failed = []
    for (const p of people) {
      try {
        await api.participants.checkin(p.id, checkinDocuments(p, documents))
      } catch (err) {
        failed.push(`${personText(p)}: ${err.message}`)
      }
    }
    setCheckingIn(null)
    refreshParticipants()
    if (failed.length) setError({ message: `Nie zameldowano: ${failed.join('; ')}` })
  }

  // One click: everybody goes straight through unless somebody has not accepted the consents
  // (asked first, one dialog for the whole team) or needs a T-shirt or a minor's documents
  // confirmed, and then the dialog lists just those.
  const checkinBlocked = checkingIn != null || documentsLoading
  const checkinPeople = (key, label, members) => {
    if (checkinBlocked) return
    const plan = teamCheckinPlan(members, documents)
    if (!plan.pending.length) return
    consentGate(plan.pending, () => {
      if (plan.needsConfirm.length) {
        setTicks({})
        setConfirm({ key, label, people: plan.pending, needsConfirm: plan.needsConfirm })
      } else {
        runCheckin(key, plan.pending)
      }
    })
  }

  const toggle = (teamId) => setOpen(prev => {
    const next = new Set(prev)
    if (next.has(teamId)) next.delete(teamId); else next.add(teamId)
    return next
  })

  const setBaton = useMutation({
    mutationFn: ({ teamId, epc }) => api.teamBatons.put(eventId, teamId, epc),
    onSuccess: () => { setError(null); refresh() },
    onError: (err) => setError({ label: 'Nie usunięto pałki', message: err.message }),
  })
  // The baton tag read from the reader dialog. A refusal rejects mutateAsync, which the dialog
  // shows inline; the page-level error stays for the other actions.
  const assignBaton = useMutation({
    mutationFn: ({ teamId, epc }) => api.teamBatons.put(eventId, teamId, epc),
    onSuccess: (_, { teamId }) => { setError(null); refresh(); setTarget(cur => (cur?.teamId === teamId ? null : cur)) },
  })

  const labels = teamLabels(participants, teamNames)
  const batonOf = Object.fromEntries(batons.filter(b => b.epc).map(b => [b.teamId, b.epc]))
  const clashes = batonTagClashes(batons, participants)
  const roster = teamRoster(relayCats, participants, labels, captains)
  const withoutConsent = pendingCount(roster.flatMap(r => r.teams.flatMap(t => t.members)), consent)

  if (relayCats.length === 0) {
    return <div className="py-12 text-center text-apex-muted text-sm">Brak kategorii sztafetowych.</div>
  }

  return (
    <div data-keep={isDesktop ? undefined : ''} className="space-y-6">
      {!isDesktop && <ErrorBar failures={[[error?.label, { error, reset: () => setError(null) }]]} />}
      {isDesktop && error && (
        <p className="text-xs text-terrain-burgundy border border-red-200 bg-red-50 px-3 py-2">{error.message}</p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {withoutConsent > 0 && (
          <span className="mr-auto whitespace-nowrap border border-apex-red/60 px-2 py-1 font-mono text-xs text-apex-red" title="Nie zaakceptowali regulaminu — ukryci w publicznych wynikach">
            Bez zgody: {withoutConsent}
          </span>
        )}
        <Button size="sm" variant="outline" className={cn('whitespace-nowrap', !isDesktop && 'flex-auto')} disabled={namesLoading || captainsLoading} onClick={() => setError(printTeamCards(eventName || '', roster) ? null : { message: 'Przeglądarka zablokowała nowe okno.' })}>
          <IdCard size={13} className="mr-1.5" />Kartki dla kapitanów
        </Button>
        <Button size="sm" variant="outline" className={cn('whitespace-nowrap', !isDesktop && 'flex-auto')} disabled={namesLoading || captainsLoading} onClick={() => setError(printTeamRoster(eventName || '', roster) ? null : { message: 'Przeglądarka zablokowała nowe okno.' })}>
          <Printer size={13} className="mr-1.5" />Lista drużyn
        </Button>
      </div>
      {roster.map(({ category: cat, teams }) => {
        return (
          <section key={cat.id} className="border border-apex-border bg-apex-surface">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-apex-border px-4 py-3">
              <h2 className="font-display text-xl uppercase tracking-wider text-apex-text-bright">{cat.name}</h2>
            </div>
            <ul className="divide-y divide-apex-border">
              {teams.map(t => {
                const epc = batonOf[t.teamId]
                const expanded = open.has(t.teamId)
                const plan = teamCheckinPlan(t.members, documents)
                const starting = t.members.length - plan.withdrawn
                const noConsent = pendingAmong(t.members, consent)
                return (
                  <li key={t.teamId}>
                  <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5', !isDesktop && 'gap-x-3 px-3 py-3')}>
                    <button type="button" className={cn('flex shrink-0 items-center gap-1 font-mono text-lg font-bold text-apex-yellow', !isDesktop && 'min-h-11')} onClick={() => toggle(t.teamId)} aria-expanded={expanded} title={expanded ? 'Zwiń skład' : 'Pokaż skład'}>
                      {expanded ? <ChevronDown size={14} className="text-apex-muted" /> : <ChevronRight size={14} className="text-apex-muted" />}
                      <span className="w-7 text-left">{t.number}</span>
                    </button>
                    <div className="min-w-0 flex-1 basis-40 cursor-pointer" onClick={() => toggle(t.teamId)}>
                      <div className={cn('truncate text-sm text-apex-text-bright', !isDesktop && 'whitespace-normal break-words text-base font-semibold')}>{t.text}</div>
                      <div className="truncate text-xs text-apex-text">
                        {t.captain ? <>kpt. {personText(t.captain)} <span className="font-mono">{bibText(t.captain)}</span></> : <span className="text-apex-muted">kapitan nieznany</span>}
                      </div>
                      <div className="font-mono text-xs text-apex-muted">{t.members.filter(p => p.bibNumber != null).map(p => p.bibNumber).sort((a, b) => a - b).map(b => `#${b}`).join(' ') || '—'}</div>
                      {clashes.has(t.teamId) && <div className="text-xs text-apex-red">Tag pałki jest też tagiem zawodnika</div>}
                      {noConsent.length > 0 && (
                        <div className="truncate text-xs text-apex-red">bez zgody: {noConsent.map(e => bibText(e.person) || personText(e.person)).join(' ')}</div>
                      )}
                    </div>
                    <div className="whitespace-nowrap text-xs font-mono">
                      {epc ? (
                        <span className="flex items-center gap-1 text-apex-yellow" title={epc}><Wifi size={11} />{shortEpc(epc)}</span>
                      ) : (
                        <span className="text-apex-red">brak pałki</span>
                      )}
                    </div>
                    <div className={cn('flex flex-wrap gap-2', !isDesktop && 'w-full flex-nowrap [&>:first-child]:flex-auto')}>
                      {plan.pending.length > 0 ? (
                        <Button size="sm" className="whitespace-nowrap" disabled={checkinBlocked} onClick={() => checkinPeople(t.teamId, t.text, t.members)}>
                          <UserCheck size={13} className="mr-1.5" />
                          {checkingIn === t.teamId ? 'Zameldowywanie…' : `Zamelduj drużynę ${plan.done}/${starting}`}
                        </Button>
                      ) : (
                        <span className="flex items-center gap-1 whitespace-nowrap px-2 text-xs text-apex-yellow"><UserCheck size={13} />zameldowani {plan.done}/{starting}</span>
                      )}
                      <Button size="sm" variant="outline" className="whitespace-nowrap" onClick={() => setTarget({ teamId: t.teamId, label: t.text })}>{isDesktop ? 'Przypisz' : 'Pałka'}</Button>
                      {!isDesktop && (
                        <MoreMenu label={`Więcej: ${t.text}`} items={[epc && { label: 'Usuń pałkę', icon: X, danger: true, disabled: setBaton.isPending, onSelect: () => setBaton.mutate({ teamId: t.teamId, epc: null }) }]} />
                      )}
                      {isDesktop && epc && (
                        <Button size="sm" variant="outline" className="whitespace-nowrap" disabled={setBaton.isPending} onClick={() => setBaton.mutate({ teamId: t.teamId, epc: null })}>Usuń</Button>
                      )}
                    </div>
                  </div>
                  {expanded && !isDesktop && (
                    <ul className="grid gap-2 border-t border-apex-border bg-apex-bg/40 p-3 sm:grid-cols-2">
                      {t.members.map(p => (
                        <TeamMemberCard
                          key={p.id}
                          p={p}
                          captain={p === t.captain}
                          consentRole={!p.withdrawnAt && consent.online ? consent.data[p.id]?.role : undefined}
                          minor={minorDocs.length > 0 && isMinor(p)}
                          busy={checkingIn === p.id || checkingIn === t.teamId}
                          blocked={checkinBlocked}
                          onEdit={() => setSheet({ id: p.id, draft: {} })}
                          onCheckin={() => checkinPeople(p.id, personText(p), [p])}
                          onUncheckin={() => uncheckin.mutate(p.id)}
                        />
                      ))}
                    </ul>
                  )}
                  {expanded && isDesktop && (
                    <ul className="border-t border-apex-border bg-apex-bg/40">
                      {t.members.map(p => (
                        <MemberRow
                          key={p.id}
                          p={p}
                          captain={p === t.captain}
                          consentRole={!p.withdrawnAt && consent.online ? consent.data[p.id]?.role : undefined}
                          minor={minorDocs.length > 0 && isMinor(p)}
                          busy={checkingIn === p.id || checkingIn === t.teamId}
                          blocked={checkinBlocked}
                          refused={refused}
                          onSave={(field, value) => update.mutate({ id: p.id, [field]: value })}
                          onCheckin={() => checkinPeople(p.id, personText(p), [p])}
                          onUncheckin={() => uncheckin.mutate(p.id)}
                        />
                      ))}
                    </ul>
                  )}
                  </li>
                )
              })}
              {teams.length === 0 && <li className="px-4 py-6 text-center text-sm text-apex-muted">Brak drużyn.</li>}
            </ul>
          </section>
        )
      })}

      <Dialog open={!!confirm} onOpenChange={o => { if (!o) setConfirm(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Zamelduj: {confirm?.label}</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-3">
            {confirm?.people.length > 1 && (
              <p className="text-sm text-apex-muted">Meldujesz {confirm.people.length} os. Potwierdź wydanie:</p>
            )}
            {confirm?.needsConfirm.map(p => {
              const docsNeeded = minorDocs.length > 0 && isMinor(p)
              return (
                <div key={p.id} className="space-y-1.5 border border-apex-border p-3">
                  <div className="text-sm text-apex-text-bright">{personText(p)} <span className="font-mono text-xs text-apex-muted">{bibText(p)}</span></div>
                  {p.tshirtSize && (
                    <Tick checked={!!ticks[`${p.id}:tshirt`]} onChange={v => setTicks(x => ({ ...x, [`${p.id}:tshirt`]: v }))}>
                      <span className="font-bold text-apex-yellow">Koszulka: rozmiar {p.tshirtSize}</span>
                    </Tick>
                  )}
                  {docsNeeded && minorDocs.map(d => (
                    <Tick key={d.id} checked={!!ticks[`${p.id}:${d.id}`]} onChange={v => setTicks(x => ({ ...x, [`${p.id}:${d.id}`]: v }))}>
                      {d.name}
                    </Tick>
                  ))}
                </div>
              )
            })}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>Anuluj</Button>
            <Button
              disabled={!confirm || confirm.needsConfirm.some(p =>
                (p.tshirtSize && !ticks[`${p.id}:tshirt`]) ||
                (minorDocs.length > 0 && isMinor(p) && minorDocs.some(d => !ticks[`${p.id}:${d.id}`])))}
              onClick={() => { const c = confirm; setConfirm(null); if (checkingIn == null) runCheckin(c.key, c.people) }}
            >
              Zamelduj{confirm?.people.length > 1 ? ` (${confirm.people.length})` : ''}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {consentDialog}

      {sheet && participants.some(p => p.id === sheet.id) && (
        <ParticipantSheet
          key={sheet.id}
          participant={participants.find(p => p.id === sheet.id)}
          draft={sheet.draft}
          onDraft={draft => setSheet({ id: sheet.id, draft })}
          participants={participants}
          categories={categories || []}
          labels={labels}
          teamCats={new Set((categories || []).filter(c => c.teamMode).map(c => c.id))}
          fixedLegCats={new Set((categories || []).filter(c => c.teamMode === 'relay').map(c => c.id))}
          onSave={update.mutateAsync}
          onRenameTeam={renameTeam.mutateAsync}
          onClose={() => { setError(cur => (cur?.label === REFUSED ? null : cur)); setSheet(null) }}
        />
      )}

      {target && (
        <RfidAssignDialog
          label={target.label}
          takenEpcs={takenTags(participants, batons, batonOf[target.teamId])}
          currentEpc={batonOf[target.teamId] ?? null}
          onAssign={(epc) => assignBaton.mutateAsync({ teamId: target.teamId, epc })}
          onClose={() => setTarget(null)}
        />
      )}
    </div>
  )
}

function Tick({ checked, onChange, children }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm max-lg:min-h-11">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="h-4 w-4 accent-apex-yellow" />
      <span className="text-apex-text">{children}</span>
    </label>
  )
}

// A field saved on blur (or Enter) when it changed; Escape restores it. Keyed by the stored value
// and the refusal counter, so a refetch after the save, or a refused save, shows what the host
// holds. `parse` returns undefined for a value the host would refuse; the box then goes back.
function Field({ value, onSave, className, type = 'text', placeholder, refused, parse = (v) => v }) {
  return (
    <Input
      key={`${value ?? ''}:${refused}`}
      type={type}
      defaultValue={value ?? ''}
      placeholder={placeholder}
      className={cn('h-7 rounded-none px-1.5 text-xs', className)}
      onBlur={e => {
        const v = e.target.value.trim()
        if (v === String(value ?? '')) return
        const parsed = parse(v)
        if (parsed === undefined) { e.target.value = value ?? ''; return }
        onSave(parsed)
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') { e.currentTarget.value = value ?? ''; e.currentTarget.blur() }
      }}
    />
  )
}

const parseBib = (v) => v === '' ? null : (/^\d+$/.test(v) && Number(v) > 0 ? Number(v) : undefined)
const parseName = (v) => v || undefined // a name is required: an empty one is never sent

function MemberRow({ p, captain, consentRole, minor, busy, blocked, refused, onSave, onCheckin, onUncheckin }) {
  const confirmed = isConfirmed(p)
  const selfCheckedIn = p.checkin && !confirmed
  return (
    <li className={cn('flex flex-wrap items-center gap-x-2 gap-y-1.5 py-2 pl-4 pr-4 sm:pl-12', p.withdrawnAt && 'opacity-50')}>
      <Field className="w-16 font-mono" type="number" value={p.bibNumber} placeholder="nr" refused={refused}
        parse={parseBib} onSave={v => onSave('bibNumber', v)} />
      <Field className="min-w-0 flex-1 basis-24 sm:w-36 sm:flex-none" value={p.firstName} placeholder="imię" refused={refused} parse={parseName} onSave={v => onSave('firstName', v)} />
      <Field className="min-w-0 flex-1 basis-28 sm:w-44 sm:flex-none" value={p.lastName} placeholder="nazwisko" refused={refused} parse={parseName} onSave={v => onSave('lastName', v)} />
      <Field className="w-36" type="tel" value={p.phone} placeholder="telefon" refused={refused} onSave={v => onSave('phone', v || null)} />
      <div className="flex min-w-0 items-center gap-2 text-xs">
        {captain && <span className="whitespace-nowrap border border-apex-yellow/50 px-1 text-apex-yellow">kpt.</span>}
        {consentRole && (
          <span className="whitespace-nowrap border border-apex-red/60 px-1 text-apex-red" title={consentRole === 'minor' ? 'Brak zgody rodzica lub opiekuna' : 'Brak zgody zawodnika'}>
            {consentRole === 'minor' ? 'bez zgody opiekuna' : 'bez zgody'}
          </span>
        )}
        {minor && <span className="whitespace-nowrap text-apex-muted">niepełnoletni</span>}
        {p.tshirtSize && <span className="whitespace-nowrap text-apex-muted">koszulka {p.tshirtSize}</span>}
      </div>
      <div className="ml-auto">
        {p.withdrawnAt ? (
          <span className="flex items-center gap-1 whitespace-nowrap text-xs text-apex-muted"><Ban size={13} />nie startuje</span>
        ) : confirmed ? (
          <button type="button" className="flex items-center gap-1 whitespace-nowrap text-xs text-apex-yellow hover:text-apex-muted" disabled={blocked}
            title={`Zameldowany ${new Date(p.checkin.checkedInAt).toLocaleString('pl-PL')} — kliknij, aby cofnąć`} onClick={onUncheckin}>
            <UserCheck size={14} />zameldowany
          </button>
        ) : (
          <button type="button" className={cn('flex items-center gap-1 whitespace-nowrap text-xs hover:text-apex-yellow', selfCheckedIn ? 'text-apex-cyan' : 'text-apex-muted')} disabled={blocked}
            title={selfCheckedIn ? 'Samozameldowanie online — potwierdź odbiór pakietu' : 'Zamelduj'} onClick={onCheckin}>
            <UserX size={14} />{busy ? 'zameldowywanie…' : selfCheckedIn ? 'potwierdź' : 'zamelduj'}
          </button>
        )}
      </div>
    </li>
  )
}
