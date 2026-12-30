import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { callFunction } from '../../lib/auth.js'
import { payLinkOpen } from '../../lib/checkout.js'
import { primaryBtn, secondaryBtn } from './ui.js'

// What every kind of unpaid order has on its page (/zamowienie/:orderId): its deadline, „Zapłać” and
// „Anuluj” with the confirm step. Used by Zamowienie.jsx and ShopOrder.jsx.

const warsaw = new Intl.DateTimeFormat('pl-PL', {
  timeZone: 'Europe/Warsaw', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit',
})

export function PayDeadline({ expiresAt }) {
  if (!expiresAt) return null
  return <span className="text-base font-semibold text-apex-text-bright" data-testid="order-deadline">Opłać do {warsaw.format(new Date(expiresAt))}</span>
}

/**
 * „Anuluj zgłoszenie” with its confirm step in the page (never window.confirm). No payment of
 * the order is recorded, so nothing is refunded now; one still on its way is refunded in full by the server.
 */
// A `text` never says that nothing was paid: a payment notice may be late.
const CANCEL_COPY = {
  label: 'Anuluj zgłoszenie',
  question: 'Na pewno anulować zgłoszenie?',
  text: 'Zgłoszenie zniknie z listy, a Ty możesz od razu zapisać się ponownie. Jeśli wpłata jest w drodze, zwrócimy ją w całości.',
}

export function CancelOrder({ orderId, prominent, onDone, copy = CANCEL_COPY }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function cancel() {
    setBusy(true)
    setError(null)
    try {
      await callFunction('cancel-my-order', { orderId })
      onDone()
    } catch (err) {
      setBusy(false)
      setError(err.status == null ? 'Nie udało się połączyć. Spróbuj ponownie.' : err.message)
      if (err.status === 409) onDone()
    }
  }

  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)} className={prominent ? primaryBtn : secondaryBtn}
        data-testid="order-cancel" data-variant={prominent ? 'primary' : 'secondary'}>
        {copy.label}
      </button>
    )
  }
  return (
    <div className="border border-apex-red p-[18px] flex flex-col gap-3" data-testid="order-cancel-confirm" role="group" aria-labelledby="order-cancel-q">
      <span id="order-cancel-q" className="font-display font-extrabold text-2xl leading-none uppercase text-apex-text-bright">{copy.question}</span>
      <p className="text-base">{copy.text}</p>
      <div className="flex flex-col sm:flex-row gap-3">
        <button type="button" onClick={cancel} disabled={busy} className={primaryBtn}>{busy ? 'Chwileczkę…' : 'Tak, anuluj'}</button>
        <button type="button" onClick={() => { setAsking(false); setError(null) }} disabled={busy} className={secondaryBtn}>Nie, zostaw</button>
      </div>
      {error && <p className="text-apex-red text-base" role="alert">{error}</p>}
    </div>
  )
}

/**
 * „Zapłać” of a pending order: pay-order starts a new dpay transaction at the frozen total; a page left
 * open across closes_at drops the button then. A shop order does not follow the registration window: it is
 * payable until its own expiresAt. `tick` goes along to pay-order: a shop buyer's tick for a changed pickup.
 * `code` is the refusal's, for a page that tells it in its own words.
 */
export function usePayOrder({ orderId, order, raw, onAgain, tick: pickupTick = null }) {
  const [busy, setBusy] = useState(false)
  // The signup page lands here when dpay refused the first payment (create-order / register-team 502).
  const [message, setMessage] = useState(useLocation().state?.payError ?? null)
  const [code, setCode] = useState(null)
  const [, tick] = useState(0)
  const closesAt = order.kind === 'shop' ? order.expiresAt : (order.closesAt ?? raw?.closesAt ?? null)
  const closed = !payLinkOpen(closesAt)

  // A page left open across closes_at drops „Zapłać” at that moment.
  useEffect(() => {
    const until = Date.parse(closesAt ?? '') - Date.now()
    if (!(until > 0) || until > 2 ** 31 - 1) return undefined
    const t = setTimeout(() => tick((n) => n + 1), until + 50)
    return () => clearTimeout(t)
  }, [closesAt])

  // Back from dpay into a page kept in the back/forward cache: not stuck at „Chwileczkę…”,
  // and the status read again.
  useEffect(() => {
    const onShow = (e) => {
      if (!e.persisted) return
      setBusy(false)
      onAgain()
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [onAgain])

  async function pay() {
    setBusy(true)
    setMessage(null)
    setCode(null)
    try {
      const r = await callFunction('pay-order', { orderId, ...pickupTick })
      window.location.assign(r.data.redirectUrl)
    } catch (err) {
      setBusy(false)
      setMessage(err.status == null ? 'Nie udało się połączyć. Spróbuj ponownie.' : err.message)
      setCode(err.code ?? null)
      if (err.status === 409) onAgain()
    }
  }

  return { busy, message, code, closed, pay }
}
