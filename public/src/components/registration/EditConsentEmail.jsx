import { useEffect, useId, useRef, useState } from 'react'
import { callFunction } from '../../lib/auth.js'
import { editEmailError } from '../../lib/consentTag.js'
import EmailInput from './EmailInput.jsx'
import { editBtn, inputCls, labelCls, removeBtn } from './ui.js'

// „Popraw adres e-mail” under a person who has not accepted the regulamin yet (RA5, RB4): the address
// their link went to, in a field to correct (edit-consent-email: `get` when it opens, `save` stores it,
// kills the old link and mails a new one). The confirmation e-mail opens it straight away
// (?popraw=<registration id>); then the field takes the focus, which also scrolls to it.

export default function EditConsentEmail({ registrationId, name, onSaved, onStale, onClose }) {
  const id = useId()
  const box = useRef(null)
  const [current, setCurrent] = useState(null)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const inFlight = useRef(false)

  useEffect(() => {
    let alive = true
    callFunction('edit-consent-email', { registrationId, action: 'get' })
      .then((r) => { if (alive) { setCurrent(r.data); setEmail(r.data.email) } })
      .catch((err) => { if (alive) setError(editEmailError(err)) })
    return () => { alive = false }
  }, [registrationId])

  const loaded = current != null
  useEffect(() => {
    if (!loaded) return
    box.current?.scrollIntoView({ block: 'center', behavior: 'instant' })
    box.current?.querySelector('input')?.focus({ preventScroll: true })
  }, [loaded])

  const same = loaded && email.trim().toLowerCase() === current.email.trim().toLowerCase()

  async function save(e) {
    e.preventDefault()
    if (inFlight.current || !email.trim() || same) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const r = await callFunction('edit-consent-email', { registrationId, action: 'save', email: email.trim() })
      onSaved({ sent: r.data.sent === true })
    } catch (err) {
      setError(editEmailError(err))
      setBusy(false)
      // Accepted, or an account took the address meanwhile: the page reads the people again.
      if (err.status === 409 && (err.code === 'not_awaiting' || err.code === 'not_editable')) onStale?.()
    } finally {
      inFlight.current = false
    }
  }

  return (
    <form ref={box} onSubmit={save} noValidate className="flex flex-col gap-2" data-testid="edit-consent-email" aria-label={`Popraw adres e-mail: ${name}`}>
      {loaded && (
        <>
          <label htmlFor={`${id}-email`} className={labelCls}>
            {current.field === 'guardian_email' ? 'Adres e-mail opiekuna' : 'Adres e-mail'}
          </label>
          <EmailInput id={`${id}-email`} value={email} onChange={(v) => { setEmail(v); setError(null) }} error={error} errorRole="alert"
            className={inputCls} disabled={busy} autoComplete="off" data-testid="edit-consent-email-input" />
        </>
      )}
      {!loaded && !error && <div className="h-16 bg-apex-surface-2" aria-busy="true" />}
      {!loaded && error && <p className="text-sm text-apex-red" role="alert" data-testid="edit-consent-email-error">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {loaded && (
          <button type="submit" disabled={busy || !email.trim() || same} className={editBtn}>
            {busy ? 'Chwileczkę…' : 'Zapisz i wyślij link'}
          </button>
        )}
        <button type="button" onClick={onClose} disabled={busy} className={removeBtn}>Anuluj</button>
      </div>
    </form>
  )
}
