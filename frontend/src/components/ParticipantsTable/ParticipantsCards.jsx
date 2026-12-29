import { cn } from '../../lib/utils.js'
import { checkinCounts } from '../../lib/checkinCounts.js'
import { teamLabelText } from '../../lib/teamGroups.js'
import { useTapGuard } from '../../lib/useTapGuard.js'
import { Button } from '../ui/button.jsx'
import { ChipRow } from '../ui/chips.jsx'
import { MoreMenu } from '../ui/more-menu.jsx'
import { Ban, MessageSquare, Pencil, Plus, RotateCcw, Search, Send, Trash2, Undo2, Upload, UserCheck, Wifi, X } from 'lucide-react'

// The participants list on a phone and a tablet. State, mutations and dialogs live in
// ParticipantsTable.jsx, which renders this in place of its table; `act` holds its handlers.

const clock = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
const shortEpc = (epc) => (epc.length > 8 ? `…${epc.slice(-6)}` : epc)

export default function ParticipantsCards({
  participants, rows, search, onSearch, sort, onSort, hasTeams, teamCount, labels, catMap, checkinBusy, errors, act,
}) {
  const counts = checkinCounts(participants)
  return (
    <div>
      <div className="sticky top-[calc(3rem+env(safe-area-inset-top))] z-30 -mx-3 mb-3 flex gap-2 border-b border-apex-border bg-apex-bg px-3 py-2 sm:-mx-5 sm:px-5">
        <SearchField value={search} onChange={onSearch} placeholder="Numer lub nazwisko" />
        <Button size="icon" onClick={act.add} aria-label="Dodaj uczestnika"><Plus size={20} /></Button>
        <MoreMenu
          label="Więcej działań na liście"
          className="border-apex-border-bright"
          items={[
            { label: 'Wyślij SMS do wszystkich', icon: MessageSquare, onSelect: act.smsAll },
            { label: 'Importuj uczestników z CSV', icon: Upload, onSelect: act.import },
          ]}
        />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 whitespace-nowrap text-sm text-apex-text">
        <span>{counts.total} uczestników</span>
        <span className="text-apex-yellow">{counts.confirmed} potwierdzonych</span>
        <span className="text-apex-cyan">{counts.selfCheckins} QR</span>
        {counts.withdrawn > 0 && <span>{counts.withdrawn} nie startuje</span>}
      </div>
      {errors.map(e => <p key={e} className="mb-3 border border-apex-red/60 px-3 py-2 text-sm text-apex-red">{e}</p>)}

      <ChipRow
        className="mb-3"
        label="Kolejność"
        value={sort}
        onChange={onSort}
        options={[['name', 'Nazwisko'], ['asc', 'Nr ↑'], ['desc', 'Nr ↓'], ...(hasTeams ? [['teams', `Drużyny (${teamCount})`]] : [])]}
      />

      <ul className="grid gap-2 sm:grid-cols-2">
        {rows.map((p, i) => {
          const team = p.teamId ? teamLabelText(labels.get(p.teamId)) : null
          const newTeam = sort === 'teams' && !search.trim() && rows[i - 1]?.teamId !== p.teamId
          return [
            newTeam && <li key={`team-${p.teamId}`} className="col-span-full mt-2 truncate text-sm font-bold uppercase tracking-wider text-apex-text-bright">{team}</li>,
            <ParticipantCard key={p.id} p={p} category={catMap[p.categoryId]} team={team} busy={checkinBusy} act={act} />,
          ]
        })}
      </ul>
      {rows.length === 0 && (
        <div className="py-10 text-center text-sm text-apex-text">
          {participants.length === 0 ? 'Brak uczestników.' : 'Nikogo nie znaleziono.'}
        </div>
      )}
    </div>
  )
}

export function SearchField({ value, onChange, placeholder }) {
  return (
    <div className="relative min-w-0 flex-1">
      <Search size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-apex-muted" />
      <input
        type="text"
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
        className="h-11 w-full border border-apex-border-bright bg-apex-surface-2 pl-10 pr-11 text-apex-text-bright placeholder:text-apex-muted focus:border-apex-yellow focus:outline-none"
      />
      {value && (
        <button type="button" aria-label="Wyczyść" onClick={() => onChange('')} className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center text-apex-text">
          <X size={18} />
        </button>
      )}
    </div>
  )
}

function ParticipantCard({ p, category, team, busy, act }) {
  const guard = useTapGuard()
  const confirmedAt = p.checkin?.checkedInAt
  const selfCheckedIn = p.checkin && !confirmedAt
  const details = [category, team, p.club].filter(Boolean)
  return (
    <li className={cn(
      'flex min-w-0 flex-col gap-2 border border-l-4 bg-apex-surface py-2 pl-3 pr-2 [contain-intrinsic-size:auto_8rem] [content-visibility:auto]',
      confirmedAt ? 'border-apex-border border-l-apex-yellow' : selfCheckedIn ? 'border-apex-border border-l-apex-cyan' : 'border-apex-border border-l-apex-border-bright',
    )}>
      <div className="flex min-w-0 items-start gap-1">
        <button type="button" onClick={() => act.edit(p)} aria-label={`Edytuj: ${p.firstName} ${p.lastName}`} className="flex min-h-11 min-w-0 flex-1 items-start gap-3 text-left">
          <span className="min-w-9 shrink-0 font-display text-3xl font-bold leading-9 text-apex-yellow">{p.bibNumber ?? '—'}</span>
          <span className="min-w-0 flex-1 pt-1">
            <span className={cn('block break-words text-lg font-semibold leading-6 text-apex-text-bright', p.withdrawnAt && 'line-through opacity-50')}>
              {p.firstName} {p.lastName}
            </span>
            {details.length > 0 && <span className="line-clamp-2 break-words text-sm leading-5 text-apex-text">{details.join(' · ')}</span>}
          </span>
        </button>
        {p.withdrawnAt && <span className="mt-2 shrink-0 border border-apex-yellow px-1 font-mono text-xs font-bold text-apex-yellow">DNS</span>}
        <MoreMenu
          label={`Więcej: ${p.firstName} ${p.lastName}`}
          className="-mr-1"
          items={[
            { label: 'Edytuj dane', icon: Pencil, onSelect: () => act.edit(p) },
            confirmedAt && { label: 'Cofnij zameldowanie', icon: Undo2, onSelect: () => act.uncheckin(p) },
            p.phone && !(p.smsSentAt && p.checkin) && {
              label: p.smsSentAt ? 'Wyślij SMS ponownie' : 'Wyślij SMS', icon: Send, onSelect: () => act.sms(p),
            },
            p.rfidEpc && { label: 'Odpisz chip', icon: X, onSelect: () => act.unassignChip(p) },
            { label: 'Zmień emoji', icon: RotateCcw, onSelect: () => act.emoji(p) },
            p.withdrawnAt
              ? { label: 'Cofnij „nie startuje”', icon: Ban, onSelect: () => act.unwithdraw(p) }
              : { label: 'Nie startuje', icon: Ban, onSelect: () => act.withdraw(p) },
            { label: 'Usuń uczestnika', icon: Trash2, danger: true, onSelect: () => act.remove(p) },
          ]}
        />
      </div>
      <div className="mt-auto flex gap-2 pr-1">
        {confirmedAt ? (
          <span className="flex h-11 min-w-0 flex-[3] items-center justify-center gap-2 whitespace-nowrap bg-apex-yellow/10 text-sm font-bold text-apex-yellow">
            <UserCheck size={17} /> Zameldowany {clock(confirmedAt)}
          </span>
        ) : (
          <Button
            size="sm"
            variant={selfCheckedIn ? 'secondary' : 'default'}
            className="min-w-0 flex-[3]"
            disabled={busy}
            onClick={() => guard(() => act.checkin(p))}
          >
            <UserCheck size={17} /> {selfCheckedIn ? 'Potwierdź QR' : 'Zamelduj'}
          </Button>
        )}
        <Button size="sm" variant="outline" className={cn('min-w-0 flex-[2] px-2', p.rfidEpc && 'font-mono normal-case')} onClick={() => act.chip(p)}>
          <Wifi size={15} className={p.rfidEpc ? 'text-apex-yellow' : undefined} /> {p.rfidEpc ? shortEpc(p.rfidEpc) : 'Chip'}
        </Button>
      </div>
    </li>
  )
}
