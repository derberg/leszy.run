import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useOutletContext } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api.js'
import { ReportsTab, FeedbackTab, useReportsQuery, useFeedbackQuery } from './Moderation.jsx'
import { isReadyToAccept, isIncomplete } from '@leszyrun/ui/eventCompleteness'
import { API_URL } from '../lib/apiOrigin.js'
import { undoRequest, UNDO_MS } from '../lib/reviewUndo.js'
import { fieldText, fieldUpdate, hasValue } from '../lib/fieldEdit.js'
import { fieldVerdicts } from '../lib/fieldVerdicts.js'
import { useIsDesktop } from '../lib/useIsDesktop.js'
import { useDoubleTapGuard } from '../lib/useDoubleTapGuard.js'
import { useOnce } from '../lib/useOnce.js'
import EventCard from '../components/EventCard.jsx'
import { useFieldSheet } from '../components/FieldSheet.jsx'
import DuplicateSheet from '../components/DuplicateSheet.jsx'
import LoadError from '../components/LoadError.jsx'
import MobileTabs from '../components/MobileTabs.jsx'
import { mobileButton } from '../components/buttons.js'

const inputClass = 'w-full bg-apex-surface border border-apex-border text-apex-text-bright font-sans text-sm py-1.5 px-2 outline-none focus:border-apex-yellow-dim'

function InlineEdit({ event, field, onSave }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')

  const current = event[field]
  const filled = hasValue(current)
  const isLocked = (event.locked_fields || []).includes(field)

  const startEdit = () => {
    setValue(fieldText(event, field))
    setEditing(true)
  }

  const save = () => {
    const updates = fieldUpdate(event, field, value)
    if (updates) onSave(event.id, updates)
    setEditing(false)
  }

  const markEmpty = (e) => {
    e.stopPropagation()
    onSave(event.id, { [field]: null })
  }

  if (editing) {
    return (
      <input
        className={inputClass}
        value={value}
        onChange={e => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={e => e.key === 'Enter' && save()}
        autoFocus
      />
    )
  }

  if (filled) {
    return (
      <span
        className="cursor-pointer hover:text-apex-yellow-dim"
        onClick={startEdit}
        title="Kliknij aby edytować"
      >
        {String(current)}
      </span>
    )
  }

  if (isLocked) {
    return (
      <span
        className="cursor-pointer hover:text-apex-yellow-dim text-apex-muted italic"
        onClick={startEdit}
        title="Oznaczone jako brak (zatwierdzone)"
      >
        brak
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-2">
      <span
        className="cursor-pointer hover:text-apex-yellow-dim text-apex-red italic"
        onClick={startEdit}
        title="Kliknij aby edytować"
      >
        —
      </span>
      <button
        onClick={markEmpty}
        className="font-mono text-[9px] tracking-wide uppercase text-apex-muted hover:text-apex-text-bright underline decoration-dotted underline-offset-2"
        title="Zatwierdź jako brak (event nie ma tej wartości)"
      >
        brak
      </button>
    </span>
  )
}

function InlineArrayEdit({ event, field, onSave }) {
  const [editing, setEditing] = useState(false)
  const arr = event[field] || []
  const [value, setValue] = useState('')

  const startEdit = () => { setValue(fieldText(event, field)); setEditing(true) }

  const save = () => {
    const updates = fieldUpdate(event, field, value)
    if (updates) onSave(event.id, updates)
    setEditing(false)
  }

  if (editing) {
    return (
      <input
        className={inputClass}
        value={value}
        onChange={e => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={e => e.key === 'Enter' && save()}
        placeholder="trail, nocny, ..."
        autoFocus
      />
    )
  }

  return (
    <span
      className={`cursor-pointer hover:text-apex-yellow-dim ${arr.length === 0 ? 'text-apex-red italic' : ''}`}
      onClick={startEdit}
      title="Kliknij aby edytować"
    >
      {arr.length > 0 ? arr.join(', ') : '—'}
    </span>
  )
}

function DuplicateUrlField({ event, field, onSave }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const current = event[field]
  const isLocked = (event.locked_fields || []).includes(field)

  const startEdit = () => { setValue(current || ''); setEditing(true) }

  const save = () => {
    const updates = fieldUpdate(event, field, value)
    if (updates) onSave(event.id, updates)
    setEditing(false)
  }

  const markEmpty = (e) => {
    e.stopPropagation()
    onSave(event.id, { [field]: null })
  }

  if (editing) {
    return (
      <input
        className={inputClass}
        value={value}
        onChange={e => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={e => e.key === 'Enter' && save()}
        autoFocus
      />
    )
  }

  if (current) {
    return (
      <span className="flex items-center gap-1.5 min-w-0 max-w-full">
        <a
          href={current}
          target="_blank"
          rel="noopener"
          className="min-w-0 text-apex-yellow-dim hover:text-apex-yellow underline decoration-apex-border-mid hover:decoration-apex-yellow truncate"
          onClick={e => e.stopPropagation()}
        >
          {current}
        </a>
        <button
          onClick={startEdit}
          className="text-apex-muted hover:text-apex-text-bright shrink-0 text-[10px]"
          title="Edytuj"
        >
          ✎
        </button>
      </span>
    )
  }

  if (isLocked) {
    return (
      <span
        className="cursor-pointer hover:text-apex-yellow-dim text-apex-muted italic"
        onClick={startEdit}
        title="Oznaczone jako brak (zatwierdzone)"
      >
        brak
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-2">
      <span
        className="cursor-pointer hover:text-apex-yellow-dim text-apex-red italic"
        onClick={startEdit}
        title="Kliknij aby edytować"
      >
        —
      </span>
      <button
        onClick={markEmpty}
        className="font-mono text-[9px] tracking-wide uppercase text-apex-muted hover:text-apex-text-bright underline decoration-dotted underline-offset-2"
        title="Zatwierdź jako brak"
      >
        brak
      </button>
    </span>
  )
}


// Compact URL cell for the table — shows a ✓ link chip when present (full URL on hover),
// "—" when missing. Keeps the column narrow so the table never scrolls horizontally.
function UrlCell({ event, field, onSave }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const current = event[field]
  const isLocked = (event.locked_fields || []).includes(field)

  const startEdit = () => { setValue(current || ''); setEditing(true) }
  const save = () => {
    const updates = fieldUpdate(event, field, value)
    if (updates) onSave(event.id, updates)
    setEditing(false)
  }
  const markEmpty = (e) => { e.stopPropagation(); onSave(event.id, { [field]: null }) }

  if (editing) {
    return (
      <input
        className={inputClass}
        value={value}
        onChange={e => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={e => e.key === 'Enter' && save()}
        autoFocus
      />
    )
  }

  if (current) {
    return (
      <span className="inline-flex items-center gap-1">
        <a
          href={current}
          target="_blank"
          rel="noopener"
          title={current}
          className="font-mono text-[10px] tracking-wide text-green-400 hover:text-green-300"
          onClick={e => e.stopPropagation()}
        >
          ✓ link
        </a>
        <button
          onClick={startEdit}
          className="text-apex-muted hover:text-apex-text-bright text-[10px]"
          title={`Edytuj — ${current}`}
        >
          ✎
        </button>
      </span>
    )
  }

  if (isLocked) {
    return (
      <span className="cursor-pointer hover:text-apex-yellow-dim text-apex-muted italic text-[10px]" onClick={startEdit} title="Oznaczone jako brak">
        brak
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="cursor-pointer hover:text-apex-yellow-dim text-apex-red" onClick={startEdit} title="Kliknij aby edytować">—</span>
      <button
        onClick={markEmpty}
        className="font-mono text-[9px] tracking-wide uppercase text-apex-muted hover:text-apex-text-bright underline decoration-dotted underline-offset-2"
        title="Zatwierdź jako brak"
      >
        brak
      </button>
    </span>
  )
}

// What the pre-publish review found out about the blank columns on this row.
//
// An agent fetches the organizer's page, proves that no distances were ever
// published, and that used to go into a JSON file under backend/logs. The
// operator reviewing this queue saw an empty cell and no reason for it, so the
// same question was asked again the next night. The answer belongs here, on the
// row, next to the column it explains.
function FieldVerdicts({ event }) {
  const entries = fieldVerdicts(event)
  if (entries.length === 0) return null

  return (
    <div className="flex gap-1 flex-wrap mt-0.5">
      {entries.map(([field, v]) => (
        <span
          key={field}
          className={`font-mono text-[9px] tracking-wide px-1 py-0.5 border ${
            v.verdict === 'absent-at-source'
              ? 'border-apex-border text-apex-muted'
              : 'border-yellow-900 text-yellow-600'
          }`}
          title={`${v.summary || ''}${v.decided_at ? `\n\nsprawdzone ${String(v.decided_at).slice(0, 10)}` : ''}`}
        >
          {field}: {v.verdict === 'absent-at-source' ? 'organizator nie podał' : 'wymaga sprawdzenia'}
        </span>
      ))}
    </div>
  )
}

// Distances run-publish copied from the race's previous edition
// (backend/src/lib/previousEditionDistances.js). An edit makes them real.
function CopiedDistancesTag({ event }) {
  if (!event.distances_copied_from) return null
  return (
    <div className="font-mono text-[9px] tracking-wide text-apex-muted whitespace-nowrap">z poprzedniej edycji</div>
  )
}

function EventRow({ event, onSave, onDelete, showReviewActions, snoozedView, onApprove, onReject, onSnooze, onUnsnooze }) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const guard = useDoubleTapGuard()
  const confirmRef = useRef(null)
  const ready = isReadyToAccept(event)

  useEffect(() => {
    if (confirmDelete && confirmRef.current) confirmRef.current.focus()
  }, [confirmDelete])

  return (
    <tr className="border-b border-apex-border hover:bg-apex-surface-2">
      <td className={`py-2 px-2 text-xs whitespace-nowrap border-l-2 ${ready ? 'border-green-500' : 'border-transparent'}`}>
        <InlineEdit event={event} field="date" onSave={onSave} />
      </td>
      <td className="py-2 px-2 text-apex-text-bright font-semibold max-w-[280px]">
        <div className="flex items-center gap-2 min-w-0">
          {ready && (
            <span className="font-mono text-[9px] tracking-wide uppercase px-1 py-0.5 border border-green-700 text-green-400 bg-green-950/30 shrink-0" title="Wszystkie wymagane pola uzupełnione — gotowe do zatwierdzenia">
              pełne
            </span>
          )}
          <span className="truncate min-w-0"><InlineEdit event={event} field="name" onSave={onSave} /></span>
        </div>
        <FieldVerdicts event={event} />
      </td>
      <td className="py-2 px-2 text-xs max-w-[120px]"><div className="truncate"><InlineEdit event={event} field="location" onSave={onSave} /></div></td>
      <td className="py-2 px-2 text-xs max-w-[110px]"><div className="truncate"><InlineEdit event={event} field="voivodeship" onSave={onSave} /></div></td>
      <td className="py-2 px-2 text-xs max-w-[110px]"><div className="truncate"><InlineArrayEdit event={event} field="event_type" onSave={onSave} /></div></td>
      <td className="py-2 px-2 text-xs max-w-[110px]"><div className="truncate"><InlineArrayEdit event={event} field="distances" onSave={onSave} /></div><CopiedDistancesTag event={event} /></td>
      <td className="py-2 px-2 text-xs text-center"><UrlCell event={event} field="registration_url" onSave={onSave} /></td>
      <td className="py-2 px-2 text-xs text-center"><UrlCell event={event} field="regulamin_url" onSave={onSave} /></td>
      <td className="py-2 px-2 text-xs text-center"><UrlCell event={event} field="website" onSave={onSave} /></td>
      <td className="py-2 px-2 text-xs whitespace-nowrap"><InlineEdit event={event} field="registration_deadline" onSave={onSave} /></td>
      <td className="py-2 px-2 text-xs whitespace-nowrap">
        <InlineEdit event={event} field="price_from" onSave={onSave} />
        <span className="text-apex-muted mx-1">–</span>
        <InlineEdit event={event} field="price_to" onSave={onSave} />
      </td>
      <td className="py-2 px-2 text-xs text-apex-muted max-w-[70px]">
        <div className="truncate">{event.source}</div>
        {event.profiles && (
          <a
            href={`https://www.leszy.run/u/${event.profiles.username}`}
            target="_blank"
            rel="noopener"
            className="text-[10px] text-apex-cyan hover:underline"
            title={event.profiles.email}
          >
            @{event.profiles.username}
          </a>
        )}
      </td>
      <td className="py-2 px-2 text-xs sticky right-0 bg-apex-bg">
        <div className="flex items-center gap-1">
          {showReviewActions && (
            <>
              <button
                onClick={() => onApprove(event.id)}
                className="font-mono text-[9px] font-semibold tracking-wide uppercase px-2 py-0.5 border border-green-700 text-green-400 hover:bg-green-700 hover:text-white transition-all"
                title="Zatwierdź"
              >
                OK
              </button>
              <button
                onClick={() => onReject(event.id)}
                className="font-mono text-[9px] font-semibold tracking-wide uppercase px-2 py-0.5 border border-apex-border text-apex-muted hover:border-red-600 hover:text-red-400 transition-all"
                title="Odrzuć (ukryj na stałe)"
              >
                NIE
              </button>
              {snoozedView ? (
                <button
                  onClick={() => onUnsnooze(event.id)}
                  className="font-mono text-[9px] font-semibold tracking-wide uppercase whitespace-nowrap px-2 py-0.5 border border-apex-border text-apex-muted hover:border-apex-yellow-dim hover:text-apex-yellow transition-all"
                  title="Wróć do przeglądu"
                >
                  WRÓĆ
                </button>
              ) : (
                <button
                  onClick={() => onSnooze(event.id)}
                  className="font-mono text-[9px] font-semibold tracking-wide uppercase whitespace-nowrap px-2 py-0.5 border border-apex-border text-apex-muted hover:border-apex-yellow-dim hover:text-apex-yellow transition-all"
                  title="Później — wróci, gdy dojdą brakujące dane"
                >
                  PÓŹNIEJ
                </button>
              )}
            </>
          )}
          {showReviewActions ? null : confirmDelete ? (
            <div
              ref={confirmRef}
              tabIndex={0}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === 'y' || e.key === 'Y') {
                  e.preventDefault()
                  onDelete(event.id)
                  setConfirmDelete(false)
                } else if (e.key === 'Escape') {
                  setConfirmDelete(false)
                }
              }}
              onBlur={() => setConfirmDelete(false)}
              className="flex items-center gap-1"
            >
              <button
                onMouseDown={e => { e.preventDefault(); if (guard.tooSoon()) return; onDelete(event.id); setConfirmDelete(false) }}
                className="font-mono text-[9px] font-bold tracking-wide uppercase px-1.5 py-0.5 border border-red-600 text-red-400 hover:bg-red-600 hover:text-white transition-all"
              >
                Enter / Y
              </button>
              <button
                onMouseDown={e => { e.preventDefault(); setConfirmDelete(false) }}
                className="font-mono text-[9px] tracking-wide uppercase px-1.5 py-0.5 border border-apex-border text-apex-muted hover:text-apex-text-bright transition-all"
              >
                Esc
              </button>
            </div>
          ) : (
            <button
              onClick={() => { guard.asked(); setConfirmDelete(true) }}
              className="font-mono text-[9px] font-semibold tracking-wide uppercase px-2 py-0.5 border border-apex-border text-apex-muted hover:border-red-600 hover:text-red-400 transition-all"
              title="Usuń"
            >
              X
            </button>
          )}
        </div>
      </td>
    </tr>
  )
}

function DuplicateEventCard({ event, onSave, onDelete }) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const guard = useDoubleTapGuard()
  const confirmRef = useRef(null)

  useEffect(() => {
    if (confirmDelete && confirmRef.current) confirmRef.current.focus()
  }, [confirmDelete])

  return (
    <div className="border-b border-apex-border last:border-b-0 px-3 py-3">
      {/* Header: name + source + delete */}
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex-1 min-w-0 text-sm text-apex-text-bright font-semibold">
          <InlineEdit event={event} field="name" onSave={onSave} />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono text-[10px] text-apex-muted px-1.5 py-0.5 border border-apex-border">
            {event.source}
          </span>
          {confirmDelete ? (
            <div
              ref={confirmRef}
              tabIndex={0}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === 'y' || e.key === 'Y') {
                  e.preventDefault()
                  onDelete(event.id)
                  setConfirmDelete(false)
                } else if (e.key === 'Escape') {
                  setConfirmDelete(false)
                }
              }}
              onBlur={() => setConfirmDelete(false)}
              className="flex items-center gap-1"
            >
              <span className="text-xs text-apex-red font-semibold">Usunąć?</span>
              <button
                onClick={() => { if (guard.tooSoon()) return; onDelete(event.id); setConfirmDelete(false) }}
                className="font-mono text-[10px] font-bold tracking-wide uppercase px-2.5 py-1 border border-red-600 text-red-400 hover:bg-red-600 hover:text-white transition-all"
              >
                Enter / Y
              </button>
              <button
                onClick={() => setConfirmDelete(false)}
                className="font-mono text-[10px] tracking-wide uppercase px-2 py-1 border border-apex-border text-apex-muted hover:text-apex-text-bright transition-all"
              >
                Esc
              </button>
            </div>
          ) : (
            <button
              onClick={() => { guard.asked(); setConfirmDelete(true) }}
              className="font-mono text-[10px] font-semibold tracking-wide uppercase px-3 py-1 border border-apex-border text-apex-muted hover:border-red-600 hover:text-red-400 transition-all"
            >
              Usuń
            </button>
          )}
        </div>
      </div>

      {/* Property grid — 2-column for short fields, full-width for URLs */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs">
        <div className="flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Data</span>
          <span className="flex-1 min-w-0"><InlineEdit event={event} field="date" onSave={onSave} /></span>
        </div>
        <div className="flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Miejscowość</span>
          <span className="flex-1 min-w-0"><InlineEdit event={event} field="location" onSave={onSave} /></span>
        </div>
        <div className="flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Województwo</span>
          <span className="flex-1 min-w-0"><InlineEdit event={event} field="voivodeship" onSave={onSave} /></span>
        </div>
        <div className="flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Typ</span>
          <span className="flex-1 min-w-0"><InlineArrayEdit event={event} field="event_type" onSave={onSave} /></span>
        </div>
        <div className="flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Dystanse</span>
          <span className="flex-1 min-w-0"><InlineArrayEdit event={event} field="distances" onSave={onSave} /><CopiedDistancesTag event={event} /></span>
        </div>
        <div className="flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Deadline</span>
          <span className="flex-1 min-w-0"><InlineEdit event={event} field="registration_deadline" onSave={onSave} /></span>
        </div>
        <div className="flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Cena od</span>
          <span className="flex-1 min-w-0"><InlineEdit event={event} field="price_from" onSave={onSave} /></span>
        </div>
        <div className="flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Cena do</span>
          <span className="flex-1 min-w-0"><InlineEdit event={event} field="price_to" onSave={onSave} /></span>
        </div>
        <div className="col-span-2 flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">URL zapisy</span>
          <span className="flex-1 min-w-0"><DuplicateUrlField event={event} field="registration_url" onSave={onSave} /></span>
        </div>
        <div className="col-span-2 flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Regulamin</span>
          <span className="flex-1 min-w-0"><DuplicateUrlField event={event} field="regulamin_url" onSave={onSave} /></span>
        </div>
        <div className="col-span-2 flex gap-2 items-baseline">
          <span className="text-apex-muted w-24 shrink-0">Strona</span>
          <span className="flex-1 min-w-0"><DuplicateUrlField event={event} field="website" onSave={onSave} /></span>
        </div>
      </div>

      {/* Footer: geo status + locked fields */}
      <div className="flex gap-1.5 mt-2.5 flex-wrap">
        {event.lat != null ? (
          <span className="font-mono text-[9px] tracking-wide uppercase px-1.5 py-0.5 border border-green-800 text-green-500 bg-green-950/30">geo</span>
        ) : (
          <span className="font-mono text-[9px] tracking-wide uppercase px-1.5 py-0.5 border border-red-900 text-red-500">brak geo</span>
        )}
        {(event.locked_fields || []).length > 0 && (
          <span className="font-mono text-[9px] tracking-wide uppercase px-1.5 py-0.5 border border-apex-border text-apex-muted">
            locked: {(event.locked_fields || []).join(', ')}
          </span>
        )}
      </div>
    </div>
  )
}

function DuplicateGroup({ group, onDelete, onDismiss, onSave }) {
  return (
    <div className="border border-apex-border mb-4 bg-apex-surface">
      <div className="flex items-center justify-between font-mono text-[10px] tracking-widest uppercase text-apex-yellow-dim px-3 py-2 border-b border-apex-border bg-apex-bg">
        <span>{group[0].date} &middot; {group.length} wpisy</span>
        <button
          onClick={() => onDismiss(group.map(e => e.id))}
          className="font-mono text-[10px] font-semibold tracking-wide uppercase px-2.5 py-0.5 border border-apex-border text-apex-muted hover:border-apex-cyan hover:text-apex-cyan transition-all"
        >
          Nie duplikat
        </button>
      </div>
      {group.map(ev => (
        <DuplicateEventCard key={ev.id} event={ev} onSave={onSave} onDelete={onDelete} />
      ))}
    </div>
  )
}

// The same group on a phone or tablet: the entries as cards, side by side from 640 px.
function DuplicateGroupMobile({ group, onDelete, onDismiss, onEdit, isBusy }) {
  return (
    <section className="mb-6">
      <div className="flex items-center justify-between gap-3 mb-2">
        <span className="font-mono text-xs uppercase text-apex-text-bright">{group[0].date} &middot; {group.length} wpisy</span>
        <button type="button" disabled={group.some(e => isBusy(e.id))} onClick={() => onDismiss(group.map(e => e.id))} className={mobileButton.plain}>Nie duplikat</button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {group.map(ev => (
          <EventCard key={ev.id} event={ev} busy={isBusy(ev.id)} onEdit={onEdit} onDelete={() => onDelete(ev.id)} showGeo />
        ))}
      </div>
    </section>
  )
}

function DuplicatesView({ failures }) {
  const queryClient = useQueryClient()
  const isDesktop = useIsDesktop()

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['calendar-events-duplicates'],
    queryFn: async () => {
      const res = await fetch(`${API_URL}/api/calendar-events/duplicates`)
      const json = await res.json()
      return json.data
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id) => api.del(`/calendar-events/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['calendar-events-admin'] })
      return queryClient.invalidateQueries({ queryKey: ['calendar-events-duplicates'] })
    },
  })

  const dismissMutation = useMutation({
    mutationFn: (eventIds) => api.post('/calendar-events/dismiss-duplicates', { eventIds }),
    onSuccess: () => {
      return queryClient.invalidateQueries({ queryKey: ['calendar-events-duplicates'] })
    },
  })

  const saveMutation = useMutation({
    mutationFn: ({ id, updates }) => api.patch(`/calendar-events/${id}`, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['calendar-events-duplicates'] })
    },
  })

  const handleSave = (id, updates) => saveMutation.mutate({ id, updates })
  // The sheet closes on fresh data, so the card never shows the old value.
  const { openField, sheet } = useFieldSheet(async (id, updates) => {
    await saveMutation.mutateAsync({ id, updates })
    await queryClient.invalidateQueries({ queryKey: ['calendar-events-duplicates'] })
  })
  const { once, busy } = useOnce()
  const send = (key, name, request) => {
    failures.clear(key)
    once(key, request).catch(e => failures.report(key, name, e.message))
  }
  const nameOf = (id) => groups.flat().find(e => e.id === id)?.name
  const handleDelete = (id) => send(id, nameOf(id), () => deleteMutation.mutateAsync(id))
  const handleDismiss = (ids) => send(ids.join(), nameOf(ids[0]), () => dismissMutation.mutateAsync(ids))

  const groups = data || []
  const totalDupes = groups.reduce((sum, g) => sum + g.length - 1, 0)

  if (!isDesktop && error && !data) return <LoadError onRetry={refetch} />

  return (
    <div>
      {sheet}
      {isLoading && <div className="text-apex-muted py-8">Szukanie duplikatów...</div>}

      {!isLoading && groups.length === 0 && (
        <div className="text-apex-muted text-center py-12">Brak duplikatów!</div>
      )}

      {!isLoading && groups.length > 0 && (
        <div className="mb-4 text-sm text-apex-muted">
          {groups.length} grup &middot; ~{totalDupes} nadmiarowych wpisów
        </div>
      )}

      {!isDesktop && groups.map(group => (
        <DuplicateGroupMobile
          key={group.map(e => e.id).join()}
          group={group}
          isBusy={id => busy.has(id) || busy.has(group.map(e => e.id).join())}
          onDelete={handleDelete}
          onDismiss={handleDismiss}
          onEdit={openField}
        />
      ))}
      {isDesktop && groups.map(group => (
        <DuplicateGroup
          key={group.map(e => e.id).join()}
          group={group}
          onDelete={handleDelete}
          onDismiss={handleDismiss}
          onSave={handleSave}
        />
      ))}
    </div>
  )
}

const PAGE_SIZE = 50

export default function CalendarEventsList() {
  const { failures, toastSlot } = useOutletContext() // failures are shown on mobile only
  const queryClient = useQueryClient()
  const isDesktop = useIsDesktop()
  const [filter, setFilter] = useState('review')
  // sub-filter applied inside the "Wszystkie" view: 'all' | 'incomplete'
  const [allSubFilter, setAllSubFilter] = useState('all')
  const [page, setPage] = useState(1)

  // Reset to first page when switching tabs or sub-filters
  useEffect(() => { setPage(1) }, [filter, allSubFilter])

  const { data: pendingEvents, isLoading: pendingLoading, error: pendingError } = useQuery({
    queryKey: ['calendar-events-admin', 'pending'],
    queryFn: () => api.get('/calendar-events?limit=2000&status=pending'),
  })

  const { data: snoozedEvents, isLoading: snoozedLoading, error: snoozedError } = useQuery({
    queryKey: ['calendar-events-admin', 'snoozed'],
    queryFn: () => api.get('/calendar-events?limit=2000&status=pending&snoozed=1'),
  })

  const { data: activeEvents, isLoading: activeLoading, error: activeError } = useQuery({
    queryKey: ['calendar-events-admin', 'active'],
    queryFn: () => api.get('/calendar-events?limit=2000&status=active'),
  })

  const { data: dupData } = useQuery({
    queryKey: ['calendar-events-duplicates'],
    queryFn: async () => {
      const res = await fetch(`${API_URL}/api/calendar-events/duplicates`)
      const json = await res.json()
      return json.data
    },
  })

  // Pull moderation counts so the tab badges stay in sync with the moderation tabs
  const { data: reportsData } = useReportsQuery()
  const { data: feedbackData } = useFeedbackQuery()
  const reportsCount = reportsData?.length || 0
  const feedbackCount = feedbackData?.length || 0

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['calendar-events-admin'] })
    queryClient.invalidateQueries({ queryKey: ['calendar-events-duplicates'] })
  }

  const updateMutation = useMutation({
    mutationFn: ({ id, updates }) => api.patch(`/calendar-events/${id}`, updates),
    onSuccess: invalidateAll,
  })

  const deleteMutation = useMutation({
    mutationFn: (id) => api.del(`/calendar-events/${id}`),
    onSuccess: invalidateAll,
  })

  const approveMutation = useMutation({
    mutationFn: ({ id, force }) => api.patch(`/calendar-events/${id}/approve`, force ? { force: true } : undefined),
    onSuccess: invalidateAll,
  })

  const rejectMutation = useMutation({
    mutationFn: (id) => api.patch(`/calendar-events/${id}/reject`),
    onSuccess: invalidateAll,
  })

  const snoozeMutation = useMutation({
    mutationFn: (id) => api.patch(`/calendar-events/${id}/snooze`),
    onSuccess: invalidateAll,
  })

  const unsnoozeMutation = useMutation({
    mutationFn: (id) => api.patch(`/calendar-events/${id}/unsnooze`),
    onSuccess: invalidateAll,
  })

  // „Cofnij”: the last approve / reject / snooze stays undoable for UNDO_MS.
  const [lastChange, setLastChange] = useState(null)
  const undoTimer = useRef(null)
  useEffect(() => () => clearTimeout(undoTimer.current), [])
  const remember = (change) => {
    clearTimeout(undoTimer.current)
    setLastChange(change)
    undoTimer.current = setTimeout(() => setLastChange(null), UNDO_MS)
  }
  // An event acted on stays blocked until its row leaves the list, so a double
  // tap sends one request. The ref answers a second tap that beats the render.
  const acted = useRef(new Map()) // event id -> the list it was acted on in
  const [actedIds, setActedIds] = useState(new Set())
  const setActed = (change) => { change(acted.current); setActedIds(new Set(acted.current.keys())) }
  useEffect(() => {
    const lists = { review: pendingEvents, snoozed: snoozedEvents, all: activeEvents }
    const gone = [...acted.current].filter(([id, view]) => lists[view] && !lists[view].some(e => e.id === id))
    if (gone.length > 0) setActed(m => gone.forEach(([id]) => m.delete(id)))
  }, [pendingEvents, snoozedEvents, activeEvents])

  // Approvals the API refused because the race is live already, asked about one
  // at a time in the order of the answers: [{ event, duplicates }].
  const [refused, setRefused] = useState([])
  const duplicateOf = refused[0]
  const nextRefused = () => setRefused(list => list.slice(1))

  const act = async (mutation, kind, event, arg = event.id) => {
    if (acted.current.has(event.id)) return
    failures.clear(event.id)
    setActed(m => m.set(event.id, filter))
    // The promise, not callbacks of mutate(): those run only for the latest
    // call, so an approval under another one would never be settled.
    try {
      await mutation.mutateAsync(arg)
      remember({ id: event.id, name: event.name, kind, prevStatus: event.status })
    } catch (e) {
      setActed(m => m.delete(event.id))
      if (e.code === 'duplicate') return setRefused(list => [...list, { event, duplicates: e.duplicates }])
      failures.report(event.id, event.name, e.message)
    }
  }
  const approve = (event, force = false) => act(approveMutation, 'approve', event, { id: event.id, force })

  const undoMutation = useMutation({
    mutationFn: (change) => {
      const req = undoRequest(change)
      return api.patch(req.path, req.body)
    },
    onSuccess: invalidateAll,
    onError: (e, change) => {
      if (!isDesktop) return failures.report(change.id, change.name, e.message)
      clearTimeout(undoTimer.current)
      setLastChange({ kind: 'error', name: e.message })
      undoTimer.current = setTimeout(() => setLastChange(null), UNDO_MS)
    },
  })
  const undo = () => {
    if (!lastChange) return
    clearTimeout(undoTimer.current)
    const { id } = lastChange
    undoMutation.mutateAsync(lastChange).then(() => setActed(m => m.delete(id)), () => {})
    setLastChange(null)
  }

  const handleDelete = (id) => deleteMutation.mutate(id)

  const handleSave = (id, updates) => {
    if (updates.distances) {
      const arr = Array.isArray(updates.distances) ? updates.distances : updates.distances.split(',').map(s => s.trim())
      updates.distances = arr
    }
    updateMutation.mutate({ id, updates })
  }

  // The mobile edit sheet waits for the answer and puts the saved row in the
  // lists at once: the refetch of three long lists is slow on a phone.
  const { openField, sheet } = useFieldSheet(async (id, updates) => {
    const row = await updateMutation.mutateAsync({ id, updates })
    queryClient.setQueriesData({ queryKey: ['calendar-events-admin'] },
      list => list?.map(e => (e.id === id ? { ...e, ...row } : e)))
  })

  const pending = pendingEvents || []
  const active = activeEvents || []
  const snoozed = snoozedEvents || []
  const dupGroups = dupData || []
  const isLoading = filter === 'review' ? pendingLoading : filter === 'snoozed' ? snoozedLoading : filter === 'all' ? activeLoading : false

  const incomplete = active.filter(isIncomplete)
  const complete = active.filter(e => !isIncomplete(e))

  // In "Wszystkie" view, further narrow by sub-filter ('all' | 'incomplete')
  const allView = allSubFilter === 'incomplete' ? incomplete : active

  const fullList = filter === 'review' ? pending
    : filter === 'snoozed' ? snoozed
    : filter === 'all' ? allView
    : []

  const totalPages = Math.max(1, Math.ceil(fullList.length / PAGE_SIZE))
  const clampedPage = Math.min(page, totalPages)
  const displayed = fullList.slice((clampedPage - 1) * PAGE_SIZE, clampedPage * PAGE_SIZE)

  const loadError = !isDesktop && (
    (filter === 'review' && pendingError && !pendingEvents) ||
    (filter === 'snoozed' && snoozedError && !snoozedEvents) ||
    (filter === 'all' && activeError && !activeEvents))

  const goToPage = (n) => { setPage(n); window.scrollTo(0, 0) }
  const goToTab = (key) => { setFilter(key); window.scrollTo(0, 0) }
  const count = (n) => (n > 0 ? n : undefined)
  const tabs = [
    { key: 'review', label: 'Do przeglądu', count: count(pending.length) },
    ...(snoozed.length > 0 || filter === 'snoozed' ? [{ key: 'snoozed', label: 'Odłożone', count: snoozed.length }] : []),
    { key: 'all', label: 'Wszystkie', count: active.length },
    { key: 'duplicates', label: 'Duplikaty', count: count(dupGroups.length) },
    { key: 'reports', label: 'Zgłoszenia', count: count(reportsCount) },
    { key: 'feedback', label: 'Sugestie', count: count(feedbackCount) },
  ]

  const btnClass = (active) =>
    `font-sans text-xs font-semibold tracking-wide uppercase px-4 py-2 border transition-all ${active ? 'bg-apex-yellow text-apex-bg border-apex-yellow' : 'bg-apex-surface border-apex-border text-apex-muted hover:text-apex-text-bright'}`

  const chipClass = (active) =>
    `font-mono text-[11px] tracking-wider uppercase px-3 py-1 border transition-all ${active ? 'bg-apex-yellow text-apex-bg border-apex-yellow' : 'bg-apex-surface border-apex-border text-apex-muted hover:text-apex-text-bright'}`

  return (
    <div className={isDesktop ? 'p-6' : ''}>
      {sheet}
      {!isDesktop && (
        <div className="sticky top-0 z-20 -mt-4 mb-4 -mx-3 px-3 py-2 bg-apex-bg border-b border-apex-border">
          <h1 className="sr-only">Wydarzenia w kalendarzu</h1>
          <MobileTabs label="Widok" tabs={tabs} active={filter} onChange={goToTab} />
        </div>
      )}
      {isDesktop && <div className="flex items-center justify-between mb-6 gap-4">
        <div>
          <h1 className="font-display text-3xl font-extrabold tracking-wider uppercase text-apex-text-bright mb-1">
            Wydarzenia w kalendarzu
          </h1>
          <p className="text-apex-muted text-sm">
            {filter === 'review' && `${pending.length} do przeglądu`}
            {filter === 'snoozed' && `${snoozed.length} odłożonych`}
            {filter === 'all' && `${incomplete.length} wymaga uzupełnienia · ${complete.length} kompletnych · ${active.length} łącznie`}
            {filter === 'duplicates' && `${dupGroups.length} grup duplikatów`}
            {filter === 'reports' && `${reportsCount} zgłoszeń od społeczności`}
            {filter === 'feedback' && `${feedbackCount} sugestii i uwag`}
          </p>
          <p className="font-mono text-[10px] tracking-widest uppercase text-apex-muted mt-1">
            Źródło danych: Supabase · tabela{' '}
            {filter === 'reports' && <span className="text-apex-text-bright">calendar_event_reports</span>}
            {filter === 'feedback' && <span className="text-apex-text-bright">website_feedback</span>}
            {(filter === 'review' || filter === 'snoozed' || filter === 'all' || filter === 'duplicates') && <span className="text-apex-text-bright">calendar_events</span>}
            {filter === 'review' && <> · status=<span className="text-apex-text-bright">pending</span></>}
            {filter === 'snoozed' && <> · status=<span className="text-apex-text-bright">pending</span> · snoozed_at=<span className="text-apex-text-bright">set</span></>}
            {filter === 'all' && <> · status=<span className="text-apex-text-bright">active</span></>}
            {(filter === 'reports' || filter === 'feedback') && <> · status=<span className="text-apex-text-bright">pending</span></>}
          </p>
        </div>
        <div className="flex gap-2 flex-wrap justify-end">
          <button onClick={() => setFilter('review')} className={btnClass(filter === 'review')}>
            Do przeglądu{pending.length > 0 ? ` (${pending.length})` : ''}
          </button>
          {(snoozed.length > 0 || filter === 'snoozed') && (
            <button onClick={() => setFilter('snoozed')} className={btnClass(filter === 'snoozed')}>
              Odłożone ({snoozed.length})
            </button>
          )}
          <button onClick={() => setFilter('all')} className={btnClass(filter === 'all')}>
            Wszystkie ({active.length})
          </button>
          <button onClick={() => setFilter('duplicates')} className={btnClass(filter === 'duplicates')}>
            Duplikaty{dupGroups.length > 0 ? ` (${dupGroups.length})` : ''}
          </button>
          <button onClick={() => setFilter('reports')} className={btnClass(filter === 'reports')}>
            Zgłoszenia{reportsCount > 0 ? ` (${reportsCount})` : ''}
          </button>
          <button onClick={() => setFilter('feedback')} className={btnClass(filter === 'feedback')}>
            Sugestie{feedbackCount > 0 ? ` (${feedbackCount})` : ''}
          </button>
        </div>
      </div>}

      {!isDesktop && filter === 'all' && (
        <div className="mb-4">
          <MobileTabs
            label="Filtruj"
            tabs={[{ key: 'all', label: 'Wszystkie', count: active.length }, { key: 'incomplete', label: 'Niekompletne', count: incomplete.length }]}
            active={allSubFilter}
            onChange={setAllSubFilter}
          />
        </div>
      )}
      {isDesktop && filter === 'all' && (
        <div className="flex gap-2 mb-4 items-center">
          <span className="font-mono text-[10px] tracking-widest uppercase text-apex-muted">Filtruj:</span>
          <button onClick={() => setAllSubFilter('all')} className={chipClass(allSubFilter === 'all')}>
            Wszystkie ({active.length})
          </button>
          <button onClick={() => setAllSubFilter('incomplete')} className={chipClass(allSubFilter === 'incomplete')}>
            Niekompletne ({incomplete.length})
          </button>
        </div>
      )}

      {filter === 'duplicates' ? (
        <DuplicatesView failures={failures} />
      ) : filter === 'reports' ? (
        <ReportsTab />
      ) : filter === 'feedback' ? (
        <FeedbackTab failures={failures} />
      ) : (
        <>
          {isLoading && <div className="text-apex-muted">Ładowanie...</div>}
          {loadError && <LoadError onRetry={() => queryClient.refetchQueries({ queryKey: ['calendar-events-admin'] })} />}

          {!isDesktop && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {displayed.map(event => (
                <EventCard
                  key={event.id}
                  event={event}
                  verdicts={fieldVerdicts(event)}
                  busy={actedIds.has(event.id)}
                  onEdit={openField}
                  onDelete={filter === 'all' ? () => act(deleteMutation, 'reject', event) : undefined}
                  review={filter === 'all' ? undefined : {
                    onApprove: () => approve(event),
                    onReject: () => act(rejectMutation, 'reject', event),
                    onLater: () => (filter === 'snoozed' ? act(unsnoozeMutation, 'unsnooze', event) : act(snoozeMutation, 'snooze', event)),
                    laterLabel: filter === 'snoozed' ? 'Wróć' : 'Odłóż',
                  }}
                />
              ))}
            </div>
          )}

          {isDesktop && <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-apex-border text-left">
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[78px]">Data</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2">Nazwa</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[110px]">Miasto</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[100px]">Województwo</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[100px]">Typ</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[100px]">Dystanse</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[64px] text-center">Zapisy</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[64px] text-center">Regul.</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[64px] text-center" title="opcjonalne">WWW</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[96px]">Deadline</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[104px]">Cena</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 w-[70px]">Źródło</th>
                  <th className="font-mono text-[10px] tracking-widest uppercase text-apex-muted py-3 px-2 sticky right-0 bg-apex-bg">Akcje</th>
                </tr>
              </thead>
              <tbody>
                {displayed.map(event => (
                  <EventRow
                    key={event.id}
                    event={event}
                    onSave={handleSave}
                    onDelete={() => act(deleteMutation, 'reject', event)}
                    showReviewActions={filter === 'review' || filter === 'snoozed'}
                    snoozedView={filter === 'snoozed'}
                    onApprove={() => approve(event)}
                    onReject={() => act(rejectMutation, 'reject', event)}
                    onSnooze={() => act(snoozeMutation, 'snooze', event)}
                    onUnsnooze={() => act(unsnoozeMutation, 'unsnooze', event)}
                  />
                ))}
              </tbody>
            </table>
          </div>}

          {!isLoading && !loadError && fullList.length === 0 && (
            <div className="text-apex-muted text-center py-12">
              {filter === 'review' ? 'Brak wydarzeń do przeglądu!'
                : filter === 'snoozed' ? 'Brak odłożonych wydarzeń.'
                : filter === 'all' && allSubFilter === 'incomplete' ? 'Wszystkie wydarzenia są kompletne!'
                : 'Brak wydarzeń.'}
            </div>
          )}

          {!isDesktop && fullList.length > PAGE_SIZE && (
            <div className="flex items-center justify-center gap-4 mt-4">
              <button type="button" aria-label="Poprzednia strona" onClick={() => goToPage(clampedPage - 1)} disabled={clampedPage === 1} className={mobileButton.icon}>‹</button>
              <span className="font-mono text-sm text-apex-text-bright">{clampedPage}/{totalPages}</span>
              <button type="button" aria-label="Następna strona" onClick={() => goToPage(clampedPage + 1)} disabled={clampedPage === totalPages} className={mobileButton.icon}>›</button>
            </div>
          )}
          {isDesktop && !isLoading && fullList.length > PAGE_SIZE && (
            <div className="flex items-center justify-between mt-4 py-3 border-t border-apex-border">
              <div className="font-mono text-[11px] tracking-wider uppercase text-apex-muted">
                Strona {clampedPage} z {totalPages} · wyświetlono {((clampedPage - 1) * PAGE_SIZE) + 1}–{Math.min(clampedPage * PAGE_SIZE, fullList.length)} z {fullList.length}
              </div>
              <div className="flex gap-2">
                <button onClick={() => setPage(1)} disabled={clampedPage === 1} className={chipClass(false) + ' disabled:opacity-30 disabled:cursor-not-allowed'}>« Pierwsza</button>
                <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={clampedPage === 1} className={chipClass(false) + ' disabled:opacity-30 disabled:cursor-not-allowed'}>‹ Poprzednia</button>
                <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={clampedPage === totalPages} className={chipClass(false) + ' disabled:opacity-30 disabled:cursor-not-allowed'}>Następna ›</button>
                <button onClick={() => setPage(totalPages)} disabled={clampedPage === totalPages} className={chipClass(false) + ' disabled:opacity-30 disabled:cursor-not-allowed'}>Ostatnia »</button>
              </div>
            </div>
          )}
        </>
      )}

      {duplicateOf && (
        <DuplicateSheet
          key={duplicateOf.event.id}
          {...duplicateOf}
          onClose={nextRefused}
          onReject={() => { nextRefused(); act(rejectMutation, 'reject', duplicateOf.event) }}
          onApprove={() => { nextRefused(); approve(duplicateOf.event, true) }}
        />
      )}
      {!isDesktop && lastChange && toastSlot && createPortal(
        <div role="status" className="flex items-center gap-3 min-h-14 bg-apex-surface-2 border border-apex-border-bright px-3 py-1.5">
          <span className="flex-1 min-w-0">
            <span className="block font-mono text-[11px] uppercase text-apex-text">{CHANGE_LABEL[lastChange.kind]}</span>
            <span className="block text-apex-text-bright truncate">{lastChange.name}</span>
          </span>
          {lastChange.id && <button type="button" onClick={undo} className={mobileButton.accent}>Cofnij</button>}
        </div>, toastSlot)}
      {lastChange && isDesktop && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-4 bg-apex-surface border border-apex-border-bright px-4 py-2 max-w-[calc(100vw-2rem)]">
          <span className="font-mono text-[11px] tracking-wider uppercase text-apex-muted whitespace-nowrap">{CHANGE_LABEL[lastChange.kind]}</span>
          <span className="text-apex-text-bright truncate max-w-[40ch]">{lastChange.name}</span>
          {lastChange.id && <button
            onClick={undo}
            className="rounded-none border border-apex-yellow text-apex-yellow hover:bg-apex-yellow hover:text-apex-bg px-3 py-1 font-mono text-[11px] tracking-wider uppercase whitespace-nowrap"
          >
            Cofnij
          </button>}
        </div>
      )}
    </div>
  )
}

const CHANGE_LABEL = { approve: 'Zatwierdzono', reject: 'Odrzucono', snooze: 'Odłożono', unsnooze: 'Przywrócono', error: 'Nie cofnięto' }
