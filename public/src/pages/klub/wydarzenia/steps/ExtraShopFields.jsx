import { useEffect, useId, useRef, useState } from 'react'
import { shopProducts } from '@registration/shop.js'
import { warsawToday } from '@registration/dates.js'
import { btnGhost } from '../../settingsUi.js'
import { Field, cardClass, cellInput, monoLabel } from '../wizardUi.jsx'

// The extras shop („Sklepik”) in Dodatki, shown only while it is live. The producer's data is on every
// extra, because every offer must show it; the switch only decides that it is required. It stays folded
// behind „Producent i bezpieczeństwo” until the switch is on or one of its fields has an error.

// What „Producentem jest klub” replaces, in the order on screen.
const CLUB_KEYS = ['producerName', 'producerEmail', 'producerAddress']
const PRODUCER_KEYS = ['producerName', 'producerAddress', 'producerEmail', 'euResponsible', 'safetyInfo']

export default function ExtraShopFields({ row, errors, readOnly, onChange, onSwitchOn, onClubProducer }) {
  const noteId = useId()
  const box = useRef(null)
  const [open, setOpen] = useState(row.shopEnabled)
  const [filling, setFilling] = useState(false)
  const [fillError, setFillError] = useState(null)
  const hasError = PRODUCER_KEYS.some((k) => errors[k])
  // Opened by an error it stays open once the error is fixed, so it never folds under the cursor.
  useEffect(() => { if (hasError) setOpen(true) }, [hasError])
  const set = (key) => (e) => onChange({ ...row, [key]: e.target.value })

  function onSwitch(e) {
    const on = e.target.checked
    onChange({ ...row, shopEnabled: on })
    if (on) {
      setOpen(true)
      onSwitchOn()
    }
  }

  async function fill() {
    setFilling(true)
    setFillError(null)
    try {
      const filled = await onClubProducer()
      // To the first field left blank, so a click that knows nothing still answers.
      const blank = filled && CLUB_KEYS.find((k) => !filled[k])
      if (blank) box.current?.querySelector(`[name="${blank}"]`)?.focus()
    } catch {
      setFillError('Nie udało się pobrać danych klubu. Spróbuj ponownie.')
    } finally {
      setFilling(false)
    }
  }

  const input = (key, props = {}) => (p) => (
    // Read-only while the club's details load, so nothing typed meanwhile is replaced.
    <input {...p} name={key} className={`${cellInput} w-full`} value={row[key]} onChange={set(key)}
      readOnly={filling && CLUB_KEYS.includes(key)} {...props} />
  )

  return (
    <div className="flex flex-col gap-3 border-t border-apex-border pt-3.5">
      <div>
        <label className="flex items-center gap-2.5 w-fit font-sans text-base text-apex-text-bright min-h-9">
          <input type="checkbox" role="switch" name="shopEnabled" className="w-[18px] h-[18px] shrink-0 accent-apex-yellow"
            checked={row.shopEnabled} aria-describedby={noteId} onChange={onSwitch} />
          Można kupić bez zapisu
        </label>
        <p id={noteId} className="font-sans text-sm text-apex-muted">Tylko odbiór na miejscu. LESZY.RUN nie obsługuje wysyłki.</p>
      </div>

      {/* A summary works in a disabled fieldset too: a member may read the data. */}
      <details ref={box} open={open || hasError} data-testid="extra-producer">
        <summary className={`${monoLabel} cursor-pointer w-fit py-1.5 hover:text-apex-text-bright`}
          onClick={(e) => { e.preventDefault(); setOpen(hasError || !open) }}>
          Producent i bezpieczeństwo
        </summary>
        <div className="mt-2 grid sm:grid-cols-2 gap-3 items-start">
          {!readOnly && (
            <div className="sm:col-span-2 flex flex-col items-start gap-1.5">
              <button type="button" className={btnGhost} disabled={filling} onClick={fill}>Producentem jest klub</button>
              {fillError && <p role="alert" className="text-apex-red font-sans text-sm">{fillError}</p>}
            </div>
          )}
          <Field label="Producent" error={errors.producerName}>{input('producerName')}</Field>
          <Field label="E-mail producenta" error={errors.producerEmail}>{input('producerEmail', { type: 'email', autoComplete: 'off' })}</Field>
          <Field label="Adres producenta" error={errors.producerAddress} className="sm:col-span-2">{input('producerAddress')}</Field>
          <Field label="Osoba odpowiedzialna w UE (gdy producent jest spoza UE)" error={errors.euResponsible} className="sm:col-span-2">
            {input('euResponsible')}
          </Field>
          <Field label="Ostrzeżenia" error={errors.safetyInfo} className="sm:col-span-2">
            {(p) => (
              <textarea {...p} name="safetyInfo" rows={2} className={`${cellInput} w-full h-auto py-2 resize-y`}
                value={row.safetyInfo} onChange={set('safetyInfo')} />
            )}
          </Field>
        </div>
      </details>
    </div>
  )
}

/** The shop's address, once a published product is on sale. `event`: the live event, not the staged one. */
export function ShopLink({ event }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  const { state, slug } = event.settings
  if (event.shopLive !== true || state !== 'published' || !shopProducts(event.extras, warsawToday()).length) return null
  const url = `${window.location.origin}/events/${slug}/sklep`

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section data-testid="shop-link" aria-label="Link do sklepiku" className={`${cardClass} !gap-1.5`}>
      <span className={monoLabel}>Link do sklepiku</span>
      <div className="flex flex-wrap items-center gap-3">
        <a href={url} target="_blank" rel="noreferrer" className="min-w-0 font-mono text-sm text-apex-yellow underline [overflow-wrap:anywhere]">{url}</a>
        <button type="button" className={btnGhost} onClick={copy}>{copied ? 'Skopiowano' : 'Kopiuj link'}</button>
      </div>
    </section>
  )
}
