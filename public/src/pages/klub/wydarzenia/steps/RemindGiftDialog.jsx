import { useState } from 'react'
import { callFunction } from '../../../../lib/auth.js'
import { btnPrimary } from '../../settingsUi.js'
import EntryDialog from '../entries/EntryDialog.jsx'

// „Wyślij przypomnienie” (GiftVoucherList, ⋯ of an active gift voucher): asks first, then
// organizer-vouchers `remind_gift` e-mails the buyer. A refusal (429 within 24 h of the last one, 409
// once the voucher is no longer active) reads in the dialog and the list reloads.

/** @param {{ eventId: string, voucher: { id: string, code: string, lastReminder: string|null }, onClose: () => void,
 *   onDone: (r: { text: string }) => void, onFailed: () => void }} props */
export default function RemindGiftDialog({ eventId, voucher, onClose, onDone, onFailed }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function send() {
    setBusy(true)
    setError(null)
    try {
      await callFunction('organizer-vouchers', { eventId, action: 'remind_gift', id: voucher.id })
      onDone({ text: `Wysłano przypomnienie — Voucher ${voucher.code}.` })
    } catch (err) {
      setError(err.status == null ? 'Brak połączenia.' : err.message)
      setBusy(false)
      onFailed()
    }
  }

  return (
    <EntryDialog testId="remind-gift-dialog" title="Wyślij przypomnienie" subtitle={`Voucher ${voucher.code}`} busy={busy}
      onClose={onClose} error={error}
      actions={<button type="button" className={`${btnPrimary} whitespace-nowrap`} disabled={busy} onClick={send}>Wyślij</button>}>
      <p className="font-sans text-base text-apex-text-bright">Wyślij przypomnienie do kupującego?</p>
      {voucher.lastReminder && (
        <p className="font-mono text-sm text-apex-muted whitespace-nowrap" data-testid="remind-gift-last">OSTATNIO: {voucher.lastReminder}</p>
      )}
    </EntryDialog>
  )
}
