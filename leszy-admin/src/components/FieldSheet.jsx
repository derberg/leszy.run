import { useRef, useState } from 'react'
import Sheet from './Sheet.jsx'
import { mobileButton, mobileInput } from './buttons.js'
import { fieldText, fieldUpdate, isBadNumber, isNumericField } from '../lib/fieldEdit.js'
import { FIELD_LABELS, URL_FIELDS, VOIVODESHIPS } from '../lib/eventFields.js'

const DATE_FIELDS = ['date', 'registration_deadline']
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Editing one field of an event on a phone. Keep it above the desktop/mobile
 * switch: the open sheet with its text then survives a rotation.
 * @param {(id: string, updates: object) => Promise<unknown>} onSave
 * @returns {{ openField: (event: object, field: string) => void, sheet: React.ReactNode }}
 */
export function useFieldSheet(onSave) {
  const [target, setTarget] = useState(null)
  return {
    openField: (event, field) => setTarget({ event, field }),
    sheet: target && <FieldSheet {...target} onSave={onSave} onClose={() => setTarget(null)} />,
  }
}

function FieldSheet({ event, field, onSave, onClose }) {
  const initial = fieldText(event, field)
  const [text, setText] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const dateRef = useRef(null)

  const send = async (updates) => {
    if (saving) return
    if (!updates) return onClose()
    setSaving(true)
    setError(null)
    try {
      await onSave(event.id, updates)
      onClose()
    } catch (e) {
      setError(e.message)
      setSaving(false)
    }
  }
  const save = () => {
    if (isBadNumber(field, text)) return setError('To nie jest liczba')
    // a half-cleared date reads as '', which would be saved as „brak”
    if (dateRef.current?.validity.badInput) return setError('Niepełna data')
    // the sheet has its own „Brak”, so an empty field left empty changes nothing
    send(text === '' && initial === '' ? null : fieldUpdate(event, field, text))
  }

  const input = {
    value: text,
    onChange: e => setText(e.target.value),
    'aria-label': FIELD_LABELS[field],
    'data-autofocus': true,
    className: mobileInput,
  }
  const isUrl = URL_FIELDS.includes(field)
  const isText = !isUrl && !isNumericField(field)

  return (
    <Sheet
      title={field === 'name' ? FIELD_LABELS.name : `${FIELD_LABELS[field]}: ${event.name}`}
      onClose={onClose}
      dismissable={!saving && text === initial}
      footer={<>
        <button type="button" onClick={onClose} disabled={saving} className={mobileButton.plain}>Anuluj</button>
        <button type="button" onClick={() => send({ [field]: null })} disabled={saving} className={mobileButton.plain}>Brak</button>
        <button type="button" onClick={save} disabled={saving} className={`${mobileButton.primary} flex-1`}>{saving ? 'Zapisuję…' : 'Zapisz'}</button>
      </>}
    >
      {field === 'voivodeship' ? (
        <select {...input}>
          <option value="">—</option>
          {[...new Set([...VOIVODESHIPS, ...(initial ? [initial] : [])])].map(v => <option key={v} value={v}>{v}</option>)}
        </select>
      ) : DATE_FIELDS.includes(field) && (!initial || ISO_DATE.test(initial)) ? (
        <input type="date" ref={dateRef} {...input} />
      ) : isText || isUrl ? (
        <textarea
          rows={isUrl || field === 'name' ? 4 : 2}
          inputMode={isUrl ? 'url' : 'text'}
          autoCapitalize={isUrl ? 'none' : undefined}
          autoCorrect={isUrl ? 'off' : undefined}
          spellCheck={isUrl ? false : undefined}
          enterKeyHint="done"
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); save() } }}
          {...input}
          className={`${mobileInput} block resize-none ${isUrl ? 'break-all' : ''}`}
        />
      ) : (
        <input inputMode="decimal" enterKeyHint="done" onKeyDown={e => e.key === 'Enter' && save()} {...input} />
      )}
      {isUrl && initial && (
        <a href={initial} target="_blank" rel="noopener" className="inline-flex items-center min-h-11 text-apex-cyan underline underline-offset-4">Otwórz link</a>
      )}
      {error && <p role="alert" className="mt-2 mb-0 text-apex-red">{error}</p>}
    </Sheet>
  )
}
