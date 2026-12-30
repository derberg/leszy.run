import { useState } from 'react'
import { formatPln } from '@registration/money.js'
import { statusLabel } from '@registration/entries.js'
import { extrasText } from '@registration/extrasList.js'
import { warsawDateTime, warsawToday } from '@registration/dates.js'
import { callFunction } from '../../../lib/auth.js'
import { shopRefundRow } from '../../../lib/entriesModel.js'
import ActionMenu from '../../../components/ActionMenu.jsx'
import { btnDanger } from '../settingsUi.js'
import { monoLabel, tdClass, thClass } from './wizardUi.jsx'
import EntryDialog from './entries/EntryDialog.jsx'
import RefundDialog from './entries/RefundDialog.jsx'

// „Zakupy bez zapisu” (B3, under the entries): the extras shop's orders, from list-event-registrations'
// shopOrders. Its actions, behind ⋯: „Zwróć wpłatę” (the entries' RefundDialog, one product at a time;
// not from race day, as for entries) and „Anuluj zamówienie” for an unpaid one, after a question
// (organizer-entry-action cancel_shop_order). One card per order under 640 px, a table above. Nothing is
// drawn without orders. A product the buyer withdrew from („Odstąp od umowy tutaj”) is marked under the
// products: red until its money is back.

const STATUS_COLOUR = { paid: 'text-apex-yellow', awaiting: 'text-apex-cyan', refund_unconfirmed: 'text-apex-red' }

const day = (iso) => {
  const [y, m, d] = warsawToday(new Date(iso)).split('-')
  return `${Number(d)}.${m}.${y}`
}

/** „Odstąpienie · 30.12.2026: Koszulka M ×2”, one line per statement. */
function Withdrawals({ items }) {
  const dates = [...new Set(items.map((i) => i.withdrawnAt).filter(Boolean))].sort()
  return dates.map((at) => {
    const own = items.filter((i) => i.withdrawnAt === at)
    const open = own.some((i) => i.refunded < i.amount)
    return (
      <span key={at} data-testid="shop-order-withdrawal" className={`block font-sans text-sm font-semibold [overflow-wrap:anywhere] ${open ? 'text-apex-red' : 'text-apex-muted'}`}>
        Odstąpienie · {warsawDateTime(at).slice(0, 10)}: {extrasText(own.map((i) => ({ ...i, refunded: 0 })))}
      </span>
    )
  })
}

/** „Anuluj zamówienie”: asks first; the pieces go back on sale, no money moves. */
function CancelShopDialog({ eventId, order, products, onClose, onDone, onFailed }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function cancel() {
    setBusy(true)
    setError(null)
    try {
      await callFunction('organizer-entry-action', { action: 'cancel_shop_order', eventId, orderId: order.orderId })
      onDone({ text: `Anulowano zamówienie — ${order.buyerName}.` })
    } catch (err) {
      setError(err.status == null ? 'Brak połączenia.' : err.message)
      setBusy(false)
      onFailed()
    }
  }

  return (
    <EntryDialog testId="cancel-shop-dialog" title="Anulować nieopłacone zamówienie?" subtitle={`${order.buyerName} · ${products}`} busy={busy}
      onClose={onClose} error={error} closeLabel="Nie"
      actions={<button type="button" className={btnDanger} disabled={busy} onClick={cancel}>Anuluj zamówienie</button>} />
  )
}

/**
 * @param {{ eventId: string, orders: object[], charity?: boolean, reload: () => Promise<void> }} props
 *   `charity`: the refund dialog's fee note names no invoice; `reload`: re-reads the entries panel.
 */
export default function ShopOrders({ eventId, orders, charity = false, reload }) {
  const [dialog, setDialog] = useState(null) // { kind: 'refund' | 'cancel', order, trigger }
  const [notice, setNotice] = useState(null) // { text, error }
  if (!orders.length && !dialog && !notice) return null

  // Closing the dialog gives the focus back to the ⋯ that opened it.
  function close() {
    const back = dialog?.trigger
    setDialog(null)
    requestAnimationFrame(() => { if (back?.isConnected) back.focus() })
  }

  async function done(result) {
    close()
    setNotice(result)
    await reload()
  }

  const rows = orders.map((o) => ({
    order: o,
    products: extrasText(o.items),
    status: statusLabel(o.status, { expiresAt: o.expiresAt, refunded: o.refunded, paidAmount: o.total }),
    colour: STATUS_COLOUR[o.status] ?? 'text-apex-muted',
  }))
  const menu = (o) => {
    const open = (kind) => (trigger) => { setNotice(null); setDialog({ kind, order: o, trigger }) }
    return (
      <ActionMenu label={`Akcje — zakup: ${o.buyerName}`} testId="shop-order-menu" items={[
        ...(o.refundable ? [{ key: 'refund', label: 'Zwróć wpłatę', onSelect: open('refund') }] : []),
        ...(o.cancellable ? [{ key: 'cancel', label: 'Anuluj zamówienie', onSelect: open('cancel') }] : []),
      ]} />
    )
  }
  // The order as the list holds it now: a refusal re-reads the list, and the dialog follows.
  const current = dialog && (orders.find((o) => o.orderId === dialog.order.orderId) ?? dialog.order)
  const common = { onClose: close, onDone: done, onFailed: reload }

  return (
    <section className="flex flex-col gap-2.5 min-w-0 mt-3" aria-label="Zakupy bez zapisu" data-testid="shop-orders">
      <h3 className={monoLabel}>Zakupy bez zapisu</h3>
      {notice && (
        <p role={notice.error ? 'alert' : 'status'} data-testid="shop-notice"
          className={`font-sans text-sm ${notice.error ? 'text-apex-red' : 'text-apex-yellow'}`}>{notice.text}</p>
      )}
      <ul className="sm:hidden flex flex-col gap-2">
        {rows.map(({ order: o, products, status, colour }) => (
          <li key={o.orderId} data-testid="shop-order-card" className="border border-apex-border bg-apex-surface p-3 flex flex-col gap-1.5 min-w-0">
            <div className="flex items-start justify-between gap-3">
              <span className="min-w-0 text-apex-text-bright font-semibold [overflow-wrap:anywhere]">{o.buyerName}</span>
              {menu(o)}
            </div>
            <span className="font-sans text-sm text-apex-text [overflow-wrap:anywhere]">{products}</span>
            <Withdrawals items={o.items} />
            <span className={`font-mono text-sm ${colour}`} data-testid="shop-order-status">{status}</span>
            <span className="font-mono text-xs text-apex-muted">{formatPln(o.total)} · {day(o.createdAt)}</span>
          </li>
        ))}
      </ul>
      {rows.length > 0 && (
        <div className="hidden sm:block relative overflow-x-auto max-w-full border border-apex-border">
          <table className="w-full text-sm">
            <thead className="bg-apex-surface-2">
              <tr>
                <th className={thClass}>Kupujący</th>
                <th className={thClass}>Produkty</th>
                <th className={thClass}>Kwota</th>
                <th className={thClass}>Data</th>
                <th className={thClass}>Status</th>
                <th className={thClass}><span className="sr-only">Akcje</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ order: o, products, status, colour }) => (
                <tr key={o.orderId} data-testid="shop-order-row">
                  <td className={`${tdClass} min-w-[140px] text-apex-text-bright font-semibold [overflow-wrap:anywhere]`}>{o.buyerName}</td>
                  <td className={`${tdClass} min-w-[160px] [overflow-wrap:anywhere]`}>{products}<Withdrawals items={o.items} /></td>
                  <td className={`${tdClass} font-mono whitespace-nowrap`}>{formatPln(o.total)}</td>
                  <td className={`${tdClass} font-mono whitespace-nowrap`}>{day(o.createdAt)}</td>
                  <td className={tdClass}><span className={`font-mono text-xs whitespace-nowrap ${colour}`} data-testid="shop-order-status">{status}</span></td>
                  <td className={`${tdClass} text-right py-1`}>{menu(o)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {dialog?.kind === 'refund' && <RefundDialog row={shopRefundRow(current)} team={null} charity={charity} {...common} />}
      {dialog?.kind === 'cancel' && (
        <CancelShopDialog eventId={eventId} order={current} products={extrasText(current.items)} {...common} />
      )}
    </section>
  )
}
