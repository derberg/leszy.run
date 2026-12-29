import { formatDuration } from '../../lib/utils.js'
import { Button } from '../ui/button.jsx'
import { TimeField } from '../ui/time-field.jsx'
import { clockParts } from '../../lib/timeInput.js'

// The audit lists of Sterowanie on a phone and a tablet; AuditPanel (pages/RaceControl.jsx)
// holds the state and the mutations.

const Who = ({ r }) => (
  <div className="min-w-0 break-words text-base font-semibold text-apex-text-bright">
    {r.bibNumber != null && <span className="mr-2 font-display text-xl text-apex-yellow">{r.bibNumber}</span>}
    {r.firstName} {r.lastName}
  </div>
)

export default function AuditCards({ gunStartFallback, missingStart, reasonOf, editingId, timeInput, onTime, onEdit, onCancel, onSave, onFinish, onGun, busy }) {
  const toFix = gunStartFallback.filter(r => r.startTimeSource === 'gun').length
  return (
    <div className="space-y-5">
      {gunStartFallback.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-bold uppercase tracking-wider text-amber-400">
            Brutto użyte zamiast netto{toFix > 0 && ` · ${toFix} do poprawy`}
          </h3>
          <ul className="space-y-2">
            {gunStartFallback.map(r => {
              const isResolved = r.startTimeSource === 'manual'
              const editing = editingId === r.resultId
              return (
                <li key={r.resultId} className="space-y-2 border border-apex-border bg-apex-surface p-3">
                  <Who r={r} />
                  <div className="text-sm text-apex-text">{reasonOf(r)}</div>
                  <div className="flex flex-wrap gap-x-4 font-mono text-sm">
                    <span className={isResolved ? 'text-green-400' : 'text-amber-400'}>
                      {r.durationMs ? formatDuration(r.durationMs) : '—'} {isResolved ? 'MANUAL' : 'GUN'}
                    </span>
                    <span className="text-apex-text">brutto {r.gunDurationMs ? formatDuration(r.gunDurationMs) : '—'}</span>
                  </div>
                  {editing ? (
                    <div className="space-y-2">
                      <TimeField value={timeInput} onChange={onTime} aria-label="Czas startu" autoFocus />
                      <div className="flex gap-2">
                        <Button variant="outline" className="flex-1" onClick={onCancel}>Anuluj</Button>
                        <Button className="flex-1" disabled={busy || !clockParts(timeInput)} onClick={() => onSave(r)}>Zapisz</Button>
                      </div>
                    </div>
                  ) : (!r.finishTime || !isResolved) && (
                    <div className="flex gap-2">
                      {!r.finishTime && <Button size="sm" className="flex-1" disabled={busy} onClick={() => onFinish(r)}>META</Button>}
                      {!isResolved && <Button size="sm" variant="outline" className="flex-1" onClick={() => onEdit(r)}>Podaj czas startu</Button>}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {missingStart.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-bold uppercase tracking-wider text-blue-400">Zameldowani bez startu RFID · {missingStart.length}</h3>
          <ul className="space-y-2">
            {missingStart.map(p => (
              <li key={p.participantId} className="space-y-2 border border-apex-border bg-apex-surface p-3">
                <Who r={p} />
                {p.rfidEpc && <div className="break-all font-mono text-xs text-apex-text">{p.rfidEpc}</div>}
                <Button size="sm" variant="outline" className="w-full" disabled={busy} onClick={() => onGun([p])}>Nadaj czas strzałki</Button>
              </li>
            ))}
          </ul>
          {missingStart.length > 1 && (
            <Button variant="outline" className="mt-3 w-full" disabled={busy} onClick={() => onGun(missingStart)}>
              Nadaj czas strzałki wszystkim ({missingStart.length})
            </Button>
          )}
        </section>
      )}
    </div>
  )
}
