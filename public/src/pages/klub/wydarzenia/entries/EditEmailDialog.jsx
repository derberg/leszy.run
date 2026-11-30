import { useEffect, useId, useState } from 'react'
import { callFunction } from '../../../../lib/auth.js'
import EmailInput from '../../../../components/registration/EmailInput.jsx'
import { btnPrimary } from '../../settingsUi.js'
import EntryDialog, { dialogInput, dialogLabel } from './EntryDialog.jsx'

// „Popraw e-mail” (B3, spec §4–5): the address the failed mail went to, read only here
// (organizer-entry-action email_details: an added adult's own address or a named parent's), and
// the corrected one. organizer-entry-action edit_email saves it and sends the failed mail again to
// it; the server's refusal reads under the field.

export default function EditEmailDialog({ row, onClose, onDone, onFailed }) {
  const id = useId()
  const [current, setCurrent] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let alive = true
    callFunction('organizer-entry-action', { action: 'email_details', registrationId: row.id })
      .then((r) => { if (alive) setCurrent(r.data) })
      .catch((err) => { if (alive) setLoadError(err.status == null ? 'Brak połączenia.' : err.message) })
    return () => { alive = false }
  }, [row.id])

  async function save() {
    setBusy(true)
    setError(null)
    try {
      const r = await callFunction('organizer-entry-action', { action: 'edit_email', registrationId: row.id, email })
      const sent = (r.data?.resent ?? []).length > 0
      onDone({ text: sent ? `Adres poprawiony, e-mail wysłany ponownie — ${row.name}.` : `Adres poprawiony — ${row.name}.` })
    } catch (err) {
      setError(err.status == null ? 'Brak połączenia.' : (err.fields?.email ?? err.message))
      setBusy(false)
      onFailed()
    }
  }

  const label = current?.field === 'guardian_email' ? 'Adres opiekuna' : 'Adres'
  const same = current && email.trim().toLowerCase() === current.email.toLowerCase()
  return (
    <EntryDialog testId="edit-email-dialog" title="Popraw e-mail" subtitle={row.name} busy={busy} onClose={onClose}
      error={loadError}
      actions={(
        <button type="button" className={btnPrimary} disabled={busy || !current || !email.trim() || same} onClick={save}>
          Zapisz i wyślij
        </button>
      )}>
      {current && (
        <>
          <div className="min-w-0">
            <span className={dialogLabel}>{label}</span>
            <span className="block font-mono text-sm text-apex-text-bright break-all" data-testid="edit-email-current">{current.email}</span>
          </div>
          <div className="min-w-0">
            <label htmlFor={`${id}-email`} className={dialogLabel}>Nowy adres</label>
            <EmailInput id={`${id}-email`} value={email} onChange={setEmail} error={error} className={dialogInput} errorRole="alert"
              disabled={busy} autoComplete="off" data-testid="edit-email-input"
              onKeyDown={(e) => { if (e.key === 'Enter' && email.trim() && !same && !busy) save() }} />
          </div>
        </>
      )}
      {!current && !loadError && <div className="h-16 bg-apex-surface-2" aria-busy="true" />}
    </EntryDialog>
  )
}
