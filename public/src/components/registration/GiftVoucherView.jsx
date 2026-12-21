import { useState } from 'react'
import { Link } from 'react-router-dom'
import { callFunction } from '../../lib/auth.js'
import { GIFT_LINK_LABEL, giftTextBody, giftVoucherViewModel } from '../../lib/giftVoucherPage.js'
import { validateGift } from '@registration/giftVouchers.js'
import { formatPln } from '@registration/money.js'
import GiftTextFields from './GiftTextFields.jsx'
import PageTop from './PageTop.jsx'
import { editBtn, labelCls, primaryBtn, secondaryBtn } from './ui.js'

// The order page (/zamowienie/:orderId) of a paid gift voucher order (order-status kind 'voucher'):
// the status word, the code, „Ważny do”, the competition and the gift texts. While the voucher is
// „aktywny” its buyer may change the occasion, dedication and „Od kogo” (update-voucher-gift). Only
// the buyer's session reads order-status, so nobody else ever sees the code here.

const STATUS_CLS = {
  aktywny: 'bg-apex-yellow text-apex-ink',
  wykorzystany: 'border border-apex-cyan text-apex-cyan-text',
  'wygasły': 'border border-apex-border-bright text-apex-muted',
  'zwrócony': 'border border-apex-border-bright text-apex-muted',
}

function Row({ label, children, testId }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className={labelCls}>{label}</span>
      <span className="text-base text-apex-text-bright break-words" data-testid={testId}>{children}</span>
    </div>
  )
}

function EditGift({ orderId, initial, onSaved, onCancel, onRefused }) {
  const [value, setValue] = useState(initial)
  const [errors, setErrors] = useState({})
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)

  async function save(e) {
    e.preventDefault()
    setMessage(null)
    const checked = validateGift(value)
    if (checked.fields) {
      setErrors(checked.fields)
      return
    }
    setErrors({})
    setBusy(true)
    try {
      const r = await callFunction('update-voucher-gift', giftTextBody(orderId, value))
      onSaved(r.data)
    } catch (err) {
      setBusy(false)
      setErrors(err.fields ?? {})
      setMessage(err.status == null ? 'Nie udało się połączyć. Spróbuj ponownie.' : err.message)
      if (err.status === 409) onRefused()
    }
  }

  return (
    <form onSubmit={save} className="border border-apex-border-mid p-[18px] flex flex-col gap-4" data-testid="gve-form" noValidate>
      <GiftTextFields prefix="gve" value={value} errors={errors} onChange={(p) => setValue((v) => ({ ...v, ...p }))} />
      <div className="flex flex-col sm:flex-row gap-3">
        <button type="submit" disabled={busy} className={primaryBtn} data-testid="gve-save">{busy ? 'Chwileczkę…' : 'Zapisz'}</button>
        <button type="button" disabled={busy} onClick={onCancel} className={secondaryBtn}>Anuluj</button>
      </div>
      {message && <p className="text-apex-red-text text-base" role="alert" data-testid="gve-message">{message}</p>}
    </form>
  )
}

// „Pobierz PDF”: the voucher to print or send, built in the browser (giftVoucherPdf.js, loaded on
// the first click). Only while the voucher is „aktywny”: a spent or expired one is no gift.
function PdfButton({ voucher }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function download() {
    setBusy(true)
    setFailed(false)
    try {
      const { downloadGiftVoucherPdf } = await import('../../lib/giftVoucherPdf.js')
      await downloadGiftVoucherPdf(voucher)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <button type="button" onClick={download} disabled={busy} className={primaryBtn} data-testid="gv-pdf">
        {busy ? 'Chwileczkę…' : 'Pobierz PDF'}
      </button>
      {failed && <p className="text-apex-red-text text-base" role="alert" data-testid="gv-pdf-error">Nie udało się przygotować pliku PDF. Spróbuj ponownie.</p>}
    </div>
  )
}

/** @param {{ orderId: string, order: object, eventHref: string|null, onAgain: () => void }} props */
export default function GiftVoucherView({ orderId, order, eventHref, onAgain }) {
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState(null)
  // The texts just saved show at once, before the next order-status read brings them.
  const m = giftVoucherViewModel(saved && order.voucher ? { ...order, voucher: { ...order.voucher, ...saved } } : order)
  if (!m) return null
  const refunded = order.amounts?.refunded ?? 0

  return (
    <div className="flex flex-col gap-4" data-testid="order-voucher">
      <PageTop back={eventHref ? { to: eventHref, label: 'Zawody' } : null} right={m.eventName} />
      <div className={`p-[18px] flex flex-col gap-1 ${STATUS_CLS[m.status] ?? STATUS_CLS['wygasły']}`}>
        <span className="font-mono text-xs uppercase" data-testid="gv-status">Voucher w prezencie · {m.statusLabel}</span>
        <span className="font-mono font-bold text-[28px] sm:text-4xl leading-tight tracking-wider break-all" data-testid="gv-code">{m.code}</span>
        <span className="text-base font-semibold" data-testid="gv-valid-until">Ważny do {m.validUntilLabel}</span>
      </div>
      {m.inUse && (
        <p className="text-base text-apex-text-bright" data-testid="gv-in-use">Kod jest właśnie używany do zapisu.</p>
      )}
      {m.refundPending && (
        <p className="text-base text-apex-text-bright" data-testid="gv-refund-pending">Organizator zwraca płatność za ten voucher. Do czasu rozliczenia zwrotu kodu nie można użyć.</p>
      )}
      {m.howTo && (
        <p className="text-base" data-testid="gv-how-to">{m.howTo}</p>
      )}
      <div className="grid sm:grid-cols-2 gap-4">
        {m.competition && <Row label="Konkurencja" testId="gv-competition">{m.competition}</Row>}
        <Row label="Zapłacono" testId="gv-total">{formatPln(order.total ?? order.amounts?.total ?? 0)}</Row>
      </div>
      {refunded > 0 && (
        <p className="text-base" data-testid="order-refunded">Zwrócono {formatPln(refunded)} z {formatPln(order.total ?? order.amounts?.total ?? 0)}.</p>
      )}
      {editing
        ? (
          <EditGift orderId={orderId}
            initial={{ occasion: m.occasion, dedication: m.dedication ?? '', from: m.from ?? '' }}
            onCancel={() => setEditing(false)}
            onRefused={onAgain}
            onSaved={(data) => { setSaved(data); setEditing(false); onAgain() }} />
          )
        : (
          <div className="border border-apex-border p-[18px] flex flex-col gap-3" data-testid="gv-gift">
            <Row label="Okazja" testId="gv-occasion">{m.occasionLabel}</Row>
            {m.dedication && <Row label="Dedykacja" testId="gv-dedication">{m.dedication}</Row>}
            {m.from && <Row label="Od kogo" testId="gv-from">{m.from}</Row>}
            {m.editable && (
              <button type="button" onClick={() => setEditing(true)} className={`${editBtn} self-start`} data-testid="gv-edit">
                Zmień dedykację
              </button>
            )}
          </div>
          )}
      {m.status === 'aktywny' && <PdfButton voucher={saved ? { ...order.voucher, ...saved } : order.voucher} />}
      {(m.signUpHref || eventHref) && (
        <div className="flex flex-col sm:flex-row gap-3">
          {m.signUpHref && <Link to={m.signUpHref} className={`${secondaryBtn} sm:flex-[2]`} data-testid="gv-sign-up">{GIFT_LINK_LABEL}</Link>}
          {eventHref && <Link to={eventHref} className={`${secondaryBtn} sm:flex-1`} data-testid="order-event-link">Strona zawodów</Link>}
        </div>
      )}
    </div>
  )
}

// An unpaid voucher order that ended: no voucher was issued. A payment that arrived too late is
// refunded in full (confirm_order's late_refund), and the refund e-mail says the same.
const ENDED_TEXT = {
  buyer_cancelled: 'Anulowano zamówienie vouchera na Twoją prośbę. Voucher nie został wystawiony.',
  full: 'Zanim Twoja wpłata dotarła, zabrakło wolnych miejsc. Voucher nie został wystawiony, zwracamy całą wpłatę.',
  unavailable: 'Ta konkurencja nie jest już dostępna. Voucher nie został wystawiony, zwracamy całą wpłatę.',
  closed: 'Wpłata dotarła po zamknięciu sprzedaży voucherów. Voucher nie został wystawiony, zwracamy całą wpłatę.',
  close_moved: 'Organizator przesunął zamknięcie zapisów przed datę ważności vouchera, zaakceptowaną przy zamówieniu. Voucher nie został wystawiony, zwracamy całą wpłatę.',
  gift_expired: 'Wpłata dotarła po upływie daty ważności vouchera. Voucher nie został wystawiony, zwracamy całą wpłatę.',
}

/**
 * An expired or cancelled voucher order. „Kup voucher ponownie” only while the event still sells
 * vouchers (`buyAgainHref`), else no action.
 * @param {{ order: object, buyAgainHref: string|null }} props
 */
export function GiftVoucherEnded({ order, buyAgainHref }) {
  const expired = order.status === 'expired'
  return (
    <div className="flex flex-col gap-4" data-testid="order-voucher-ended">
      <PageTop right={order.event?.name} />
      <div className="border border-apex-border-bright p-[18px] flex flex-col gap-1">
        <span className={labelCls}>{expired ? 'Brak wpłaty w terminie' : 'Zamówienie anulowane'}</span>
        <span className="font-display font-extrabold text-[32px] leading-none uppercase text-apex-text-bright">
          {expired ? 'Zamówienie wygasło' : 'Zamówienie anulowane'}
        </span>
      </div>
      <p className="text-lg">
        {expired
          ? (order.lateRefund === true
              ? 'Wpłata za voucher dotarła, gdy nie mógł już zostać wystawiony. Zwracamy całą wpłatę; powód podaliśmy w e-mailu o zwrocie.'
              : 'Nie dostaliśmy wpłaty za voucher w terminie. Voucher nie został wystawiony.')
          : ENDED_TEXT[order.cancelledReason] ?? 'To zamówienie nie jest już ważne. Voucher nie został wystawiony.'}
      </p>
      {buyAgainHref && (
        <Link to={buyAgainHref} className={`${primaryBtn} flex items-center justify-center`} data-testid="order-voucher-again">Kup voucher ponownie</Link>
      )}
    </div>
  )
}
