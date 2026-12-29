import { useState } from 'react'
import { isReadyToAccept } from '@leszyrun/ui/eventCompleteness'
import Sheet from './Sheet.jsx'
import { mobileButton } from './buttons.js'
import { fieldText, hasValue } from '../lib/fieldEdit.js'
import { FIELD_LABELS, TEXT_FIELDS, URL_FIELDS } from '../lib/eventFields.js'

const cellLabel = 'block font-mono text-[10px] tracking-wider uppercase text-apex-text'

/** „brak” when the operator decided the field stays empty, a red dash when nobody has yet. */
function Missing({ event, field }) {
  return (event.locked_fields || []).includes(field)
    ? <span className="text-apex-text italic">brak</span>
    : <span className="text-apex-red">—</span>
}

const cellBorder = (event, field) =>
  (hasValue(event[field]) || (event.locked_fields || []).includes(field) ? 'border-apex-border-mid' : 'border-apex-red/50')

function TextCell({ event, field, onEdit }) {
  return (
    <button
      type="button"
      onClick={() => onEdit(event, field)}
      className={`min-h-12 min-w-0 px-2 py-1 border text-left bg-apex-bg ${cellBorder(event, field)}`}
    >
      <span className={cellLabel}>{FIELD_LABELS[field]}</span>
      <span className="block text-[15px] leading-tight text-apex-text-bright break-words">
        {hasValue(event[field]) ? fieldText(event, field) : <Missing event={event} field={field} />}
      </span>
      {field === 'distances' && event.distances_copied_from && (
        <span className="block font-mono text-[10px] text-apex-text">z poprzedniej edycji</span>
      )}
    </button>
  )
}

function UrlCell({ event, field, onEdit }) {
  const url = event[field]
  if (!url) return <TextCell event={event} field={field} onEdit={onEdit} />
  return (
    <div className="flex min-h-12 min-w-0 border border-apex-border-mid bg-apex-bg">
      <a href={url} target="_blank" rel="noopener" className="flex-1 min-w-0 px-2 py-1">
        <span className={cellLabel}>{field === 'regulamin_url' ? 'Regul.' : FIELD_LABELS[field]}</span>
        <span className="block text-[15px] leading-tight text-green-400 whitespace-nowrap">✓ link</span>
      </a>
      <button
        type="button"
        onClick={() => onEdit(event, field)}
        aria-label={`Edytuj: ${FIELD_LABELS[field]}`}
        className="shrink-0 w-9 text-apex-text-bright border-l border-apex-border-mid"
      >
        ✎
      </button>
    </div>
  )
}

/**
 * What the pre-publish review found out about the empty fields (`verdicts` from
 * fieldVerdicts()). The summary, a hover title on the desktop, opens on tap.
 */
function Verdicts({ verdicts }) {
  const [open, setOpen] = useState(null)
  if (verdicts.length === 0) return null
  const shown = verdicts.find(([field]) => field === open)?.[1]
  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-1.5">
        {verdicts.map(([field, v]) => (
          <button
            key={field}
            type="button"
            aria-expanded={open === field}
            onClick={() => setOpen(open === field ? null : field)}
            className={`min-h-9 px-2 border font-mono text-[11px] text-left ${
              v.verdict === 'absent-at-source' ? 'border-apex-border-bright text-apex-text' : 'border-yellow-900 text-yellow-600'
            }`}
          >
            {FIELD_LABELS[field] || field}: {v.verdict === 'absent-at-source' ? 'organizator nie podał' : 'wymaga sprawdzenia'}
          </button>
        ))}
      </div>
      {shown && (
        <p className="mt-1.5 mb-0 text-sm text-apex-text break-words">
          {shown.summary}{shown.decided_at ? ` (sprawdzone ${String(shown.decided_at).slice(0, 10)})` : ''}
        </p>
      )}
    </div>
  )
}

/** „⋯” with the delete of an event behind it, confirmed as on the desktop. */
function DeleteMenu({ event, onDelete, disabled }) {
  const [step, setStep] = useState(null) // null | 'menu' | 'confirm'
  const close = () => setStep(null)
  return (
    <>
      <button type="button" aria-label="Więcej" disabled={disabled} onClick={() => setStep('menu')} className={mobileButton.icon}>⋯</button>
      {step && (
        <Sheet
          title={step === 'confirm' ? `Usunąć? ${event.name}` : event.name}
          onClose={close}
          footer={<>
            <button type="button" onClick={close} className={`${mobileButton.plain} flex-1`}>Anuluj</button>
            {step === 'confirm' && (
              <button type="button" onClick={() => { close(); onDelete() }} className={`${mobileButton.danger} flex-1`}>Usuń</button>
            )}
          </>}
        >
          {step === 'menu' && (
            <button type="button" onClick={() => setStep('confirm')} className={`${mobileButton.danger} w-full`}>Usuń…</button>
          )}
        </Sheet>
      )}
    </>
  )
}

/**
 * One calendar event on a phone or tablet: every column of the desktop table,
 * each one opening the edit sheet on tap.
 * @param {{
 *   event: object, verdicts?: Array<[string, object]>, busy?: boolean,
 *   onEdit: (event: object, field: string) => void,
 *   onDelete?: () => void, review?: { onApprove: Function, onReject: Function, onLater: Function, laterLabel: string },
 *   showGeo?: boolean,
 * }} props
 */
export default function EventCard({ event, verdicts = [], busy = false, onEdit, onDelete, review, showGeo = false }) {
  const ready = isReadyToAccept(event)
  const locked = event.locked_fields || []
  return (
    <article className={`flex flex-col min-w-0 border bg-apex-surface p-3 ${ready ? 'border-green-700' : 'border-apex-border-mid'} ${busy ? 'opacity-50' : ''}`}>
      <div className="flex items-start gap-2">
        <button type="button" onClick={() => onEdit(event, 'name')} className="flex-1 min-w-0 min-h-11 text-left text-lg leading-tight font-semibold text-apex-text-bright break-words">
          {hasValue(event.name) ? event.name : <Missing event={event} field="name" />}
        </button>
        {ready && (
          <span className="shrink-0 mt-0.5 font-mono text-[10px] tracking-wide uppercase px-1.5 py-0.5 border border-green-700 text-green-400 bg-green-950/30">pełne</span>
        )}
        {onDelete && <DeleteMenu event={event} onDelete={onDelete} disabled={busy} />}
      </div>

      <Verdicts verdicts={verdicts} />

      <div className="grid grid-cols-2 gap-1.5 mt-2">
        {TEXT_FIELDS.map(f => <TextCell key={f} event={event} field={f} onEdit={onEdit} />)}
      </div>
      <div className="grid grid-cols-3 gap-1.5 mt-1.5">
        {URL_FIELDS.map(f => <UrlCell key={f} event={event} field={f} onEdit={onEdit} />)}
      </div>

      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 font-mono text-[11px] text-apex-text">
        <span className="break-all">{event.source}</span>
        {event.profiles && (
          <a href={`https://www.leszy.run/u/${event.profiles.username}`} target="_blank" rel="noopener" className="text-apex-cyan break-all">
            @{event.profiles.username}
          </a>
        )}
        {event.profiles?.email && <span className="break-all">{event.profiles.email}</span>}
        {showGeo && (event.lat != null ? <span className="text-green-500">geo</span> : <span className="text-apex-red">brak geo</span>)}
        {showGeo && locked.length > 0 && <span className="break-words min-w-0">locked: {locked.map(f => FIELD_LABELS[f] || f).join(', ')}</span>}
      </div>

      {review && (
        <div className="flex gap-2 mt-auto pt-3">
          <button type="button" disabled={busy} onClick={review.onApprove} className={`${mobileButton.primary} flex-[1.4]`}>Zatwierdź</button>
          <button type="button" disabled={busy} onClick={review.onReject} className={`${mobileButton.danger} flex-1`}>Odrzuć</button>
          <button type="button" disabled={busy} onClick={review.onLater} className={`${mobileButton.plain} flex-1`}>{review.laterLabel}</button>
        </div>
      )}
    </article>
  )
}
