import { useState } from 'react'
import { ArrowDownUp, Camera, Pencil } from 'lucide-react'
import { cn, formatDuration, statusColor, statusLabel } from '../../lib/utils.js'
import { overviewGroup } from '../../lib/overviewOrder.js'
import { chipTieSpreadMs, finishToLeadGroup } from '../../lib/chipTie.js'
import { clockParts, clockText } from '../../lib/timeInput.js'
import { useHeldOrder, FINISH_IDLE_MS } from '../../lib/useHeldOrder.js'
import { Button } from '../ui/button.jsx'
import { DialogError } from '../ui/error-bar.jsx'
import { ChipRow } from '../ui/chips.jsx'
import { TimeField } from '../ui/time-field.jsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from '../ui/dialog.jsx'
import { SearchField } from '../ParticipantsTable/ParticipantsCards.jsx'

// Przegląd trasy on a phone and a tablet: every runner a card with the finish and the status
// one tap away. RaceOverview (pages/Results.jsx) holds the state, the lookups and the
// mutations, so a time being typed survives turning a tablet.

const name = (p) => `${p?.firstName ?? ''} ${p?.lastName ?? ''}`.trim()

/**
 * @param {{ rows: Array<{ r: object, times: Array<[string, string|null]>, volunteer?: object, tie?: object[] }> }} props
 *   `runs`: ids of the race runs the rows belong to; `rows`: in the overview's order; `times`: label and ISO time of the start and each checkpoint
 */
export default function OverviewCards({
  runs, rows, counts, search, onSearch, onMeta, onStatus, onEditFinish,
  metaBusy, anyMetaBusy, statusOpen,
  editing, finishInput, onFinishInput, onSaveFinish, onCancelEdit, saving, anySaving, finishFailure,
  openTie, onOpenTie, onCloseTie, onLeadTie, onTieFrames, hasFrames,
}) {
  const [group, setGroup] = useState('all')
  const shown = group === 'all' ? rows
    : group === 'tie' ? rows.filter(x => x.tie)
    : rows.filter(x => overviewGroup(x.r) === group)
  // After META or a status the cards stay where they are, with their new data, until the hand rests.
  const list = useHeldOrder({ ids: shown.map(x => x.r.id), toFinish: shown.filter(x => !x.r.finishTime).map(x => x.r.id) }, {
    busy: anyMetaBusy || anySaving || statusOpen || !!editing || !!openTie,
    runs, scope: `${group} ${search}`, idle: FINISH_IDLE_MS,
  })
  const cards = !list.held ? shown : list.held.ids
    .map(id => rows.find(x => x.r.id === id)).filter(Boolean)
    .map(x => ({ ...x, finishedNow: list.held.toFinish.includes(x.r.id) && !!x.r.finishTime }))
  const chips = [
    ['all', `Razem ${counts.all}`],
    [1, `Na trasie ${counts[1]}`],
    [0, `Na mecie ${counts[0]}`],
    [2, `Przed startem ${counts[2]}`],
    ...[[3, 'dnf'], [4, 'dsq'], [5, 'dns']].filter(([g]) => counts[g] || group === g).map(([g, s]) => [g, `${statusLabel(s)} ${counts[g]}`]),
    ...(counts.tie || group === 'tie' ? [['tie', `Remisy chipowe ${counts.tie}`]] : []),
  ]
  return (
    <div>
      <div className="sticky top-[calc(3rem+env(safe-area-inset-top))] z-30 -mx-3 mb-3 space-y-2 border-b border-apex-border bg-apex-bg px-3 py-2 sm:-mx-5 sm:px-5">
        <SearchField value={search} onChange={onSearch} placeholder="Numer lub nazwisko" />
        <ChipRow options={chips} value={group} onChange={setGroup} label="Pokaż" />
      </div>

      <ul data-keep={`${group} ${search}`} className="grid gap-2 sm:grid-cols-2" onPointerDown={list.touch}>
        {cards.map(x => (
          <OverviewCard key={x.r.id} {...x} saving={metaBusy(x.r)}
            onMeta={() => { list.hold(); onMeta(x.r) }} onStatus={() => { list.hold(); onStatus(x.r) }}
            onEditFinish={(iso) => { list.hold(); onEditFinish(x.r, iso) }} onOpenTie={() => { list.hold(); onOpenTie(x.r) }} />
        ))}
      </ul>
      {cards.length === 0 && <div className="py-10 text-center text-sm text-apex-text">Brak zawodników</div>}

      {editing && (
        <Dialog open onOpenChange={o => { if (!o) onCancelEdit() }}>
          <DialogContent>
            <DialogHeader><DialogTitle>Meta · #{editing.participant?.bibNumber} {name(editing.participant)}</DialogTitle></DialogHeader>
            <DialogBody>
              <form id="finish-form" onSubmit={e => { e.preventDefault(); if (clockParts(finishInput) && !saving(editing)) onSaveFinish(editing) }}>
                <TimeField value={finishInput} onChange={onFinishInput} aria-label="Czas mety" autoFocus />
              </form>
            </DialogBody>
            <DialogError failures={[['Nie zapisano mety', finishFailure]]} />
            <DialogFooter>
              <Button variant="outline" onClick={onCancelEdit}>Anuluj</Button>
              <Button type="submit" form="finish-form" disabled={saving(editing) || !clockParts(finishInput)}>Zapisz</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {openTie && (
        <Dialog open onOpenChange={o => { if (!o) onCloseTie() }}>
          <DialogContent>
            <DialogHeader><DialogTitle>Remis chipowy · {chipTieSpreadMs(openTie.tie)} ms</DialogTitle></DialogHeader>
            <DialogBody className="space-y-2">
              {openTie.tie.map((t, i) => (
                <div key={t.id} className="border border-apex-border p-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 break-words text-apex-text-bright">#{t.participant?.bibNumber} {name(t.participant)}</span>
                    <span className="shrink-0 font-mono text-sm text-cyan-400">{clockText(t.finishTime)}.{String(new Date(t.finishTime).getMilliseconds()).padStart(3, '0')}</span>
                  </div>
                  <Button size="sm" variant={i === 0 ? 'secondary' : 'outline'} className="mt-2 w-full" disabled={openTie.tie.some(saving)}
                    onClick={() => onLeadTie(t, finishToLeadGroup(openTie.tie, t))}>
                    #{t.participant?.bibNumber} {t.participant?.gender === 'K' ? 'pierwsza' : 'pierwszy'}
                  </Button>
                </div>
              ))}
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" onClick={() => onEditFinish(openTie.r, openTie.r.finishTime)}><Pencil size={15} /> Edytuj czas</Button>
              {hasFrames(openTie.tie) && <Button variant="outline" onClick={() => onTieFrames(openTie.tie)}><Camera size={15} /> Zdjęcia</Button>}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

function OverviewCard({ r, times, volunteer, tie, finishedNow, saving, onMeta, onStatus, onEditFinish, onOpenTie }) {
  const p = r.participant
  const isClosed = overviewGroup(r) >= 3
  const passed = times.filter(([, t]) => t)
  return (
    <li className={cn(
      'flex min-w-0 flex-col gap-2 border border-l-4 bg-apex-surface p-3',
      volunteer ? 'border-amber-500/60 border-l-amber-500' : tie ? 'border-cyan-400/60 border-l-cyan-400'
        : isClosed ? 'border-apex-border border-l-apex-border-bright' : r.finishTime ? 'border-apex-border border-l-green-500' : 'border-apex-border border-l-apex-yellow',
    )}>
      <div className={cn('flex min-w-0 items-start gap-3', isClosed && 'opacity-60')}>
        <span className="min-w-9 shrink-0 font-display text-3xl font-bold leading-8 text-apex-yellow">{p?.bibNumber ?? '—'}</span>
        <div className="min-w-0 flex-1">
          <div className="break-words pt-0.5 text-lg font-semibold leading-6 text-apex-text-bright">{name(p)}</div>
          <div className="truncate text-sm text-apex-text">{r.categoryName}</div>
        </div>
        {/* Later for a finish just made: it could break the name and push the cards below. */}
        {!finishedNow && (r.durationMs || r.gunDurationMs) && (
          <span className={cn('shrink-0 pt-1 font-mono text-sm font-semibold', r.durationMs ? 'text-apex-text-bright' : 'text-amber-400')}>
            {formatDuration(r.durationMs || r.gunDurationMs)}
          </span>
        )}
      </div>

      {passed.length > 0 && (
        <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
          {passed.map(([label, t], i) => (
            <div key={`${label}-${i}`} className="flex min-w-0 max-w-full gap-1.5">
              <dt className="min-w-0 truncate text-apex-text">{label}</dt>
              <dd className={cn('shrink-0 font-mono', i === 0 && label === 'Start' ? 'text-apex-text-bright' : 'text-cyan-400')}>{clockText(t)}</dd>
            </div>
          ))}
        </dl>
      )}
      {volunteer && r.finishTime && (
        <div className="text-sm text-amber-400">
          Wolontariusz {clockText(volunteer.volunteerAt)}{volunteer.diffMs != null && ` · chip ${volunteer.diffMs > 0 ? '+' : '−'}${formatDuration(Math.abs(volunteer.diffMs))}`}
        </div>
      )}
      {r.statusNote && <div className="break-words text-sm text-apex-red">{r.statusNote}</div>}

      <div className="mt-auto flex gap-2">
        <Finish r={r} volunteer={volunteer} tie={tie} finishedNow={finishedNow} isClosed={isClosed} saving={saving} onMeta={onMeta} onEditFinish={onEditFinish} onOpenTie={onOpenTie} />
        <Button size="sm" variant="outline" className={cn('min-w-0 flex-[2] px-2 font-mono', statusColor(r.status))} aria-label={`Status: ${statusLabel(r.status)}`} onClick={onStatus}>
          {statusLabel(r.status)}
        </Button>
      </div>
    </li>
  )
}

function Finish({ r, volunteer, tie, finishedNow, isClosed, saving, onMeta, onEditFinish, onOpenTie }) {
  const cls = 'min-w-0 flex-[3] px-2 font-mono text-sm'
  // Not a button yet: an impatient second tap on META would open the editor over the next runner.
  if (finishedNow) return <span className={cn(cls, 'flex h-11 items-center justify-center text-green-400')}>✓ {clockText(r.finishTime)}</span>
  if (tie) return (
    <Button key="tie" size="sm" variant="outline" className={cn(cls, 'border-cyan-400 text-cyan-400')} onClick={onOpenTie} aria-label={`Remis: ${clockText(r.finishTime)}`}>
      {clockText(r.finishTime)} <ArrowDownUp size={14} /> {chipTieSpreadMs(tie)} ms
    </Button>
  )
  if (r.finishTime) return (
    <Button key="edit" size="sm" variant="outline" className={cn(cls, volunteer ? 'border-amber-500 text-amber-400' : 'text-green-400')}
      aria-label={`Meta ${clockText(r.finishTime)}, zmień`} onClick={() => onEditFinish(volunteer ? volunteer.volunteerAt : r.finishTime)}>
      {clockText(r.finishTime)} <Pencil size={14} />
    </Button>
  )
  if (volunteer) return (
    <Button key="volunteer" size="sm" variant="outline" className={cn(cls, 'border-amber-500 text-amber-400')} onClick={() => onEditFinish(volunteer.volunteerAt)}>
      W {clockText(volunteer.volunteerAt)}
    </Button>
  )
  if (r.startTime && !isClosed) return <Button key="meta" size="sm" className={cn(cls, 'font-bold')} disabled={saving} onClick={onMeta}>META</Button>
  return null
}
