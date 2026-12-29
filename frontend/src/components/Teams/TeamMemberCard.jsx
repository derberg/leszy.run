import { Ban, Pencil, Undo2, UserCheck } from 'lucide-react'
import { cn } from '../../lib/utils.js'
import { isConfirmed } from '../../lib/teamCheckin.js'
import { Button } from '../ui/button.jsx'
import { MoreMenu } from '../ui/more-menu.jsx'

/** A relay runner on a phone and a tablet. The fields are edited in the participants' sheet. */
export default function TeamMemberCard({ p, captain, consentRole, minor, busy, blocked, onEdit, onCheckin, onUncheckin }) {
  const confirmed = isConfirmed(p)
  return (
    <li className={cn('flex min-w-0 flex-col gap-2 border border-apex-border bg-apex-surface p-3', p.withdrawnAt && 'opacity-60')}>
      <div className="flex min-w-0 items-start gap-2">
        <button type="button" onClick={onEdit} aria-label={`Edytuj: ${p.firstName} ${p.lastName}`} className="flex min-h-11 min-w-0 flex-1 items-start gap-3 text-left">
          <span className="min-w-8 shrink-0 font-display text-2xl font-bold leading-7 text-apex-yellow">{p.bibNumber ?? '—'}</span>
          <span className="min-w-0 flex-1 text-sm text-apex-text">
            <span className="block break-words text-base font-semibold leading-6 text-apex-text-bright">{p.firstName} {p.lastName}</span>
            {p.phone && <span className="block">{p.phone}</span>}
            <span className="flex flex-wrap gap-x-3">
              {captain && <span className="text-apex-yellow">kapitan</span>}
              {consentRole && <span className="text-apex-red">{consentRole === 'minor' ? 'brak zgody rodzica lub opiekuna' : 'brak zgody zawodnika'}</span>}
              {minor && <span>niepełnoletni</span>}
              {p.tshirtSize && <span>koszulka {p.tshirtSize}</span>}
            </span>
          </span>
        </button>
        <MoreMenu
          label={`Więcej: ${p.firstName} ${p.lastName}`}
          className="-mr-1"
          items={[
            { label: 'Edytuj dane', icon: Pencil, onSelect: onEdit },
            confirmed && { label: 'Cofnij zameldowanie', icon: Undo2, disabled: blocked, onSelect: onUncheckin },
          ]}
        />
      </div>
      {p.withdrawnAt ? (
        <span className="flex h-11 items-center justify-center gap-2 text-sm text-apex-text"><Ban size={15} /> Nie startuje</span>
      ) : confirmed ? (
        <span className="flex h-11 items-center justify-center gap-2 bg-apex-yellow/10 text-sm font-bold text-apex-yellow">
          <UserCheck size={17} /> Zameldowany {new Date(p.checkin.checkedInAt).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}
        </span>
      ) : (
        <Button size="sm" variant={p.checkin ? 'secondary' : 'default'} disabled={blocked} onClick={onCheckin}>
          <UserCheck size={17} /> {busy ? 'Zameldowywanie…' : p.checkin ? 'Potwierdź QR' : 'Zamelduj'}
        </Button>
      )}
    </li>
  )
}
