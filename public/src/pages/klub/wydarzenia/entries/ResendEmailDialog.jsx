import { useState } from 'react'
import { callFunction } from '../../../../lib/auth.js'
import EntryDialog from './EntryDialog.jsx'

// „Wyślij ponownie” (B3, spec §6) for an entry with more than one e-mail that can be sent again:
// the organizer picks which. With one, the page sends it straight away (Zgloszenia's resendEmail).

const pickBtn = 'w-full min-h-11 px-3 py-2 border border-apex-border-bright text-left font-sans text-sm text-apex-text-bright '
  + 'hover:border-apex-yellow-dim disabled:opacity-40 disabled:cursor-not-allowed [overflow-wrap:anywhere]'

export default function ResendEmailDialog({ row, onClose, onDone, onFailed }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const issues = (row.deliveryIssues ?? []).filter((i) => i.canResend)

  async function send(issue) {
    setBusy(true)
    setError(null)
    try {
      await callFunction('organizer-entry-action', { action: 'resend_email', registrationId: row.id, kind: issue.kind, toRole: issue.toRole })
      onDone({ text: `E-mail wysłany ponownie — ${row.name}.` })
    } catch (err) {
      setError(err.status == null ? 'Brak połączenia.' : err.message)
      setBusy(false)
      onFailed()
    }
  }

  return (
    <EntryDialog testId="resend-email-dialog" title="Wyślij ponownie" subtitle={row.name} busy={busy} onClose={onClose} error={error}
      actions={null}>
      <ul className="flex flex-col gap-2">
        {issues.map((issue) => (
          <li key={`${issue.kind}:${issue.toRole}`}>
            <button type="button" className={pickBtn} disabled={busy} onClick={() => send(issue)}>{issue.label}</button>
          </li>
        ))}
      </ul>
    </EntryDialog>
  )
}
