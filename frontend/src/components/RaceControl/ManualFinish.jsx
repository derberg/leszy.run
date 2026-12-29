import { useState } from 'react'
import { cn, statusLabel } from '../../lib/utils.js'
import { clockText } from '../../lib/timeInput.js'
import { searchPeople } from '../../lib/participantSearch.js'
import { useIsDesktop } from '../../lib/useIsDesktop.js'
import { DialogBody } from '../ui/dialog.jsx'

/**
 * The runners of „Ręczna meta”. RaceCard mounts it anew for every opening and every race run.
 *
 * Two runners cross together, so nobody moves while it is open: `order` holds the ids shown since
 * the opening or the last change of the search, and every row is read from `results`, those of the
 * current run. A runner who has finished, here or by chip, stays in place without a button.
 *
 * @param {{ results: object[], isActive: boolean, busy: (id: string) => boolean, onFinish: (r: object) => void }} props
 */
export default function ManualFinish({ results, isActive, busy, onFinish }) {
  const isDesktop = useIsDesktop()
  const [search, setSearch] = useState('')
  const [order, setOrder] = useState([])

  const onCourse = results.filter(r => r.status === 'started' && !r.finishTime)
  const q = search.trim().toLowerCase()
  const matching = !isDesktop
    ? searchPeople(onCourse, search, r => r.participant)
    : q
    ? onCourse.filter(r => String(r.participant?.bibNumber).includes(q)
        || r.participant?.lastName?.toLowerCase().includes(q)
        || r.participant?.firstName?.toLowerCase().includes(q))
    : onCourse
  const added = matching.map(r => r.id).filter(id => !order.includes(id))
  if (added.length) setOrder([...order, ...added])
  const rows = order.map(id => results.find(r => r.id === id)).filter(Boolean)

  return (
    <DialogBody>
      <input
        type="text"
        placeholder="Numer startowy lub nazwisko..."
        value={search}
        onChange={e => { setSearch(e.target.value); setOrder([]) }}
        autoFocus
        className="w-full bg-apex-surface border border-apex-border text-apex-text px-3 py-2 text-sm font-mono focus:outline-none focus:border-apex-yellow mb-3"
      />
      <div className={cn('border border-apex-border max-h-64 overflow-y-auto', !isDesktop && 'h-[50dvh] max-h-none')}
        // Phone: the list has its height from the start, for the sheet stands on its bottom edge; and
        // META leaves the keyboard as it is, or the sheet would drop between two taps.
        onMouseDown={isDesktop ? undefined : e => e.preventDefault()}>
        {rows.length === 0 && (
          <div className="py-4 text-center text-xs text-apex-muted">
            {search.trim() ? 'Brak wyników' : 'Brak zawodników na trasie'}
          </div>
        )}
        {rows.map(r => (
          <div key={r.id} className="flex items-center gap-2 px-3 py-2 border-b border-apex-border last:border-0">
            <span className="font-mono text-apex-muted w-10 shrink-0">#{r.participant?.bibNumber}</span>
            <span className="flex-1 text-sm text-apex-text truncate">
              {r.participant?.firstName} {r.participant?.lastName}
            </span>
            {r.finishTime || r.status !== 'started' || !isActive ? (
              <span className={cn('border border-transparent py-1 font-mono text-xs text-green-400', !isDesktop && 'flex h-11 items-center text-sm')}>
                {r.finishTime ? `✓ ${clockText(r.finishTime)}` : statusLabel(r.status)}
              </span>
            ) : (
              <button
                className={cn('border border-apex-yellow text-apex-yellow px-3 py-1 text-xs font-bold uppercase tracking-wider hover:bg-apex-yellow hover:text-black transition-colors disabled:opacity-50', !isDesktop && 'h-11 px-5 text-sm')}
                onClick={() => onFinish(r)}
                disabled={busy(r.id)}
              >
                META
              </button>
            )}
          </div>
        ))}
      </div>
    </DialogBody>
  )
}
