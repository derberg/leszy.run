import { Check, ChevronDown, ChevronRight, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { formatTeamMs } from '@leszyrun/ui/teamResults'
import { cn } from '../../lib/utils.js'
import { Button } from '../ui/button.jsx'
import { MoreMenu } from '../ui/more-menu.jsx'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../ui/select.jsx'
import { Tip } from './Tip.jsx'
import { TIPS, REASONS, SOURCE_TIPS, STATE_TIPS, SOURCE, stateOf, STATE_CLASS, FLAG_TIPS, clock, clockTenths, fullName } from './lapLabels.js'

// The relay laps on a phone and a tablet: the props are those of the desktop rows in
// TeamLapsPanel.jsx, which holds the state and every action (`act`).

export function TeamCards({ teams, nameOf, membersOf, isOpen, onToggle, onAdd, laps }) {
  return (
    <ul className="divide-y divide-apex-border">
      {teams.map(t => {
        const name = nameOf(t.teamId)
        const surnames = membersOf(t.teamId).map(p => p.lastName).join(' · ')
        const opened = isOpen(t.teamId)
        const summary = (
          <>
            <span className="w-7 shrink-0 font-display text-2xl leading-7 text-apex-yellow">{t.position ?? '—'}</span>
            <span className="min-w-0 flex-1">
              <span className="block break-words text-base font-semibold leading-6 text-apex-text-bright">{name || surnames}</span>
              {name && <span className="block truncate text-sm text-apex-text">{surnames}</span>}
              <span className="flex flex-wrap gap-x-3 font-mono text-sm text-apex-text">
                <span className="font-bold text-apex-yellow-bright">{t.completed} okr.</span>
                {t.totalMs != null && <span>{formatTeamMs(t.totalMs)}</span>}
                {(t.gapLaps > 0 || t.gapMs > 0) && <span>strata {t.gapLaps > 0 ? `${t.gapLaps} okr.` : formatTeamMs(t.gapMs)}</span>}
              </span>
            </span>
          </>
        )
        return (
          <li key={t.teamId} className="p-3">
            <div className="flex items-start gap-2">
              {onToggle ? (
                <button type="button" aria-expanded={opened} onClick={() => onToggle(t.teamId)} className="flex min-h-11 min-w-0 flex-1 items-start gap-2 text-left">
                  {summary}
                  <span className="shrink-0 pt-1 text-apex-text">{opened ? <ChevronDown size={18} /> : <ChevronRight size={18} />}</span>
                </button>
              ) : <div className="flex min-w-0 flex-1 items-start gap-2">{summary}</div>}
              <Button variant="outline" size="icon" aria-label={`Dodaj okrążenie: ${name || surnames}`} onClick={() => onAdd(t.teamId)}><Plus size={18} /></Button>
            </div>
            {opened && <div className="mt-3">{laps(t.teamId)}</div>}
          </li>
        )
      })}
    </ul>
  )
}

const tapText = 'min-h-8 cursor-help text-left'

export function LapCard({ lap, team, reason, members, act, decide, sameLap, maybeMissed, volunteer }) {
  const busy = act.busy(lap)
  const done = act.doneOf(lap)
  const state = done ?? stateOf(lap)
  const counted = lap.status === 'counted' && !lap.deletedAt
  const candidate = lap.status === 'candidate' && !lap.deletedAt
  const flag = volunteer?.flag
  // The answers a lap waits for are buttons; correcting any other lap is behind „⋯”.
  const answers = decide || candidate
  return (
    <div className={cn('flex min-w-0 flex-col gap-2 border bg-apex-surface-2 p-3 text-sm', flag ? 'border-amber-500/60' : 'border-apex-border', lap.deletedAt && 'opacity-60')}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {team != null && <div className="line-clamp-2 break-words font-semibold text-apex-text-bright">{team}</div>}
          <div className="flex flex-wrap items-center gap-x-3 text-apex-text">
            {counted && lap.leg != null && <span className="font-bold uppercase">Okr. {lap.leg}</span>}
            <span className={cn('font-mono', lap.deletedAt && 'line-through')}>{clock(lap.closedAt)}</span>
            <Tip text={SOURCE_TIPS[lap.source] ?? ''}><button type="button" className={tapText}>{SOURCE[lap.source] ?? lap.source}</button></Tip>
            {lap.peakRssiCdbm != null && <Tip text={TIPS.peak}><button type="button" className={cn(tapText, 'font-mono')}>{(lap.peakRssiCdbm / 100).toFixed(1)} dBm</button></Tip>}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="font-mono font-semibold text-apex-text-bright">{counted && lap.legMs != null ? formatTeamMs(lap.legMs) : '—'}</span>
          <Tip text={STATE_TIPS[state]}>
            <button type="button" className="flex min-h-8 items-start"><span className={cn('whitespace-nowrap border px-1.5 py-0.5 text-xs uppercase tracking-wider', STATE_CLASS[state])}>{state}</span></button>
          </Tip>
        </div>
      </div>

      {(reason || sameLap || maybeMissed) && (
        <div className="flex flex-wrap gap-x-4 font-semibold text-apex-yellow">
          {reason && <Tip text={REASONS[reason][1]}><button type="button" className={tapText}>{REASONS[reason][0]}</button></Tip>}
          {sameLap && <Tip text={TIPS.sameLap}><button type="button" className={tapText}>to samo okrążenie?</button></Tip>}
          {maybeMissed && <Tip text={TIPS.missed}><button type="button" className={tapText}>możliwe pominięte okrążenie</button></Tip>}
        </div>
      )}
      {volunteer?.pass && <div className="text-amber-400">Wolontariusz {clockTenths(volunteer.pass.observedAt)}{flag === 'runner_mismatch' && ` · ${volunteer.runner}`}</div>}
      {flag && flag !== 'runner_mismatch' && <div className="text-amber-400">{FLAG_TIPS[flag]}</div>}

      <div className="mt-auto flex gap-1">
        <div className="min-w-0 flex-1">
          <Select value={lap.participantId ?? ''} disabled={busy} onValueChange={v => act.setRunner(lap, v)}>
            <SelectTrigger aria-label="Zmień biegacza"><SelectValue placeholder="bez biegacza" /></SelectTrigger>
            <SelectContent>
              {members.map(p => <SelectItem key={p.id} value={p.id}>{fullName(p)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {!decide && (
          <MoreMenu
            label={`Popraw okrążenie ${clock(lap.closedAt)}`}
            items={[
              { label: 'Zmień czas', icon: Pencil, disabled: busy, onSelect: () => act.editTime(lap) },
              counted && { label: lap.reviewedAt ? 'Cofnij zatwierdzenie' : 'Zatwierdź', icon: Check, disabled: busy, onSelect: () => act.review(lap) },
              lap.deletedAt && { label: 'Przywróć', icon: RotateCcw, disabled: busy, onSelect: () => act.restore(lap) },
              !lap.deletedAt && !candidate && { label: 'Odrzuć', icon: Trash2, danger: true, disabled: busy, onSelect: () => act.reject(lap) },
            ]}
          />
        )}
      </div>
      {answers && done && <div className={cn('flex h-11 items-center justify-center font-semibold uppercase tracking-wider', STATE_CLASS[done])}>{done}</div>}
      {answers && !done && (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="flex-1" disabled={busy} onClick={() => act.reject(lap)}><Trash2 size={15} /> Odrzuć</Button>
          {candidate
            ? <Button key="count" size="sm" className="flex-1" disabled={busy} onClick={() => act.count(lap)}><Check size={15} /> Zalicz</Button>
            : !lap.reviewedAt && <Button key="review" size="sm" className="flex-1" disabled={busy} onClick={() => act.review(lap)}><Check size={15} /> Zatwierdź</Button>}
        </div>
      )}
    </div>
  )
}

export function ManualPassCard({ pass, team, runner, flag }) {
  return (
    <div className={cn('min-w-0 border bg-apex-surface-2 p-3 text-sm', flag ? 'border-amber-500/60' : 'border-apex-border')}>
      {team && <div className="line-clamp-2 break-words font-semibold text-apex-text-bright">{team}</div>}
      <div className="break-words text-apex-text">{runner}</div>
      <div className="text-amber-400">Wolontariusz {clockTenths(pass.observedAt)}</div>
      {flag && <div className="text-amber-400">{FLAG_TIPS[flag]}</div>}
    </div>
  )
}
