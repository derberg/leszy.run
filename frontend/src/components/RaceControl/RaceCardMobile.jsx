import { useEffect, useState } from 'react'
import { Flag, RotateCcw, Square, UserCheck } from 'lucide-react'
import { cn, formatDateTime, formatDuration, statusColor, statusLabel } from '../../lib/utils.js'
import { elapsedText } from '../../lib/timeInput.js'
import { Badge } from '../ui/badge.jsx'
import { Button } from '../ui/button.jsx'

// One category's race on a phone and a tablet. The state, the mutations and the dialogs are in
// RaceCard (pages/RaceControl.jsx), which renders this in place of its desktop card.

function Elapsed({ since }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <div className="font-mono text-5xl font-bold tabular-nums leading-none text-apex-yellow">{elapsedText(since, now)}</div>
}

export default function RaceCardMobile({ category, race, total, checkedIn, results, onCourse, onStart, onStop, onManualFinish }) {
  const isActive = race?.status === 'active'
  const isPending = !race || race.status === 'pending'
  const finishers = results.filter(r => r.finishTime)
  const started = results.filter(r => r.status === 'started').length
  return (
    <section aria-label={category.name} className={cn('border bg-apex-surface', isActive ? 'border-apex-yellow/60' : 'border-apex-border')}>
      <div className="flex items-start justify-between gap-3 border-b border-apex-border px-4 py-3">
        <h3 className="min-w-0 break-words font-display text-xl uppercase leading-tight tracking-wider text-apex-text-bright">{category.name}</h3>
        <Badge className={cn('mt-0.5 shrink-0', statusColor(race?.status || 'pending'))}>{statusLabel(race?.status || 'pending')}</Badge>
      </div>
      <div className="space-y-3 p-4">
        {isActive && <Elapsed since={race.startedAt} />}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-apex-text">
          {isActive
            ? <span className="font-bold text-apex-cyan">{results.filter(r => r.status === 'finished').length} na mecie · {started} na trasie</span>
            : <span>{total} uczestników</span>}
          <span>{checkedIn} zameldowanych</span>
          {race?.startedAt && <span>Start {formatDateTime(race.startedAt)}</span>}
        </div>

        {isActive && finishers.length > 0 && (
          <div className="divide-y divide-apex-border border border-apex-border">
            {finishers.slice(0, 3).map(r => (
              <div key={r.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className="w-5 shrink-0 font-display text-lg text-apex-yellow">{r.position}</span>
                <span className="min-w-0 flex-1 truncate text-apex-text">#{r.participant?.bibNumber} {r.participant?.firstName} {r.participant?.lastName}</span>
                <span className="shrink-0 font-mono text-xs text-apex-text">{formatDuration(r.durationMs)}</span>
              </div>
            ))}
          </div>
        )}

        {isActive && onCourse > 0 && (
          <Button size="lg" className="w-full" onClick={onManualFinish}><UserCheck size={18} /> Ręczna meta ({onCourse})</Button>
        )}
        {isActive && (
          <Button variant="destructive" className="w-full" onClick={onStop}><Square size={15} /> Zatrzymaj wyścig</Button>
        )}
        {!isActive && (
          <Button size={isPending ? 'lg' : 'default'} variant={isPending ? 'default' : 'outline'} className="w-full" disabled={checkedIn === 0} onClick={onStart}>
            {isPending ? <><Flag size={18} /> Rozpocznij wyścig</> : <><RotateCcw size={16} /> Wznów</>}
          </Button>
        )}
        {!isActive && checkedIn === 0 && <p className="text-sm text-apex-text">Zamelduj uczestników, aby rozpocząć</p>}
      </div>
    </section>
  )
}
