import { useState } from 'react'
import { giftRefundRow, giftVoucherView } from '../../../../lib/vouchersModel.js'
import ActionMenu from '../../../../components/ActionMenu.jsx'
import { monoLabel, tdClass, thClass } from '../wizardUi.jsx'
import RefundDialog from '../entries/RefundDialog.jsx'
import RemindGiftDialog from './RemindGiftDialog.jsx'

// „Sprzedane vouchery”, inside Płatności' „Vouchery na prezent” card, under the switch: the paid gift
// vouchers (giftVouchers of organizer-vouchers' `list`, loaded once by useOrganizerVouchers in
// Vouchers.jsx and shared with „Kody rabatowe”), read-only: paid goods, never edited, disabled or
// deleted here. Its actions, behind ⋯: „Zwróć wpłatę”, the entries panel's RefundDialog on the
// voucher's order line (organizer-refund), the money back to the buyer; „Wyślij przypomnienie” (an
// active voucher only, `remindable`), RemindGiftDialog's confirm, then organizer-vouchers `remind_gift`
// e-mails the buyer (one per voucher per 24 h, the server's 429 read in the dialog). One card per voucher under
// 640 px, a table above. Płatności renders it only while at least one voucher was sold, the switch on
// or off.

/**
 * @param {{ eventId: string, gifts: object[], charity?: boolean, reload: () => Promise<void>, divided?: boolean }} props
 *   `charity`: the refund dialog's fee note names no invoice; `reload`: the shared list's reload;
 *   `divided`: a rule above it, under the switch (off when the card holds the list only).
 */
export default function GiftVoucherList({ eventId, gifts, charity = false, reload, divided = true }) {
  const [refund, setRefund] = useState(null) // { gift, trigger }
  const [remind, setRemind] = useState(null) // { view, trigger }
  const [notice, setNotice] = useState(null) // { text, error }
  const rows = gifts.map((g) => ({ raw: g, ...giftVoucherView(g) }))

  // Closing the dialog gives the focus back to the ⋯ that opened it.
  function closeRefund() {
    const back = refund?.trigger
    setRefund(null)
    requestAnimationFrame(() => { if (back?.isConnected) back.focus() })
  }

  function closeRemind() {
    const back = remind?.trigger
    setRemind(null)
    requestAnimationFrame(() => { if (back?.isConnected) back.focus() })
  }

  async function reminded(result) {
    closeRemind()
    setNotice({ text: result.text })
    await reload()
  }

  async function refunded(result) {
    closeRefund()
    setNotice({ text: result.text, error: result.error })
    await reload()
  }

  const menu = (v) => {
    const items = [
      ...(v.remindable ? [{ key: 'remind', label: 'Wyślij przypomnienie', testId: 'gift-remind',
        onSelect: (trigger) => { setNotice(null); setRemind({ view: v, trigger }) } }] : []),
      ...(v.refundable ? [{ key: 'refund', label: 'Zwróć wpłatę', onSelect: (trigger) => { setNotice(null); setRefund({ gift: v.raw, trigger }) } }] : []),
    ]
    return items.length ? <ActionMenu label={`Akcje — ${v.code}`} testId="gift-voucher-menu" items={items} /> : null
  }
  const statusClass = (v) => `font-mono text-[11px] whitespace-nowrap ${v.active ? 'text-apex-yellow' : 'text-apex-muted'}`

  return (
    <div className={`flex flex-col gap-2.5 min-w-0 ${divided ? 'border-t border-apex-border pt-3.5' : ''}`} data-testid="gift-vouchers">
      <h3 className={monoLabel}>Sprzedane vouchery</h3>
      {notice && (
        <p role={notice.error ? 'alert' : 'status'} data-testid="gifts-notice"
          className={`font-sans text-sm ${notice.error ? 'text-apex-red' : 'text-apex-yellow'}`}>{notice.text}</p>
      )}
      <ul className="sm:hidden flex flex-col gap-2" data-testid="gift-voucher-cards">
        {rows.map((v) => (
          <li key={v.id} data-testid="gift-voucher-card" className="border border-apex-border bg-apex-surface-2 p-3 flex flex-col gap-1.5 min-w-0">
            <div className="flex items-start justify-between gap-3 min-w-0">
              <div className="flex flex-col gap-1 min-w-0">
                <span className="font-mono text-apex-text-bright [overflow-wrap:anywhere]">{v.code}</span>
                <span className={statusClass(v)}>{v.status}</span>
              </div>
              {menu(v)}
            </div>
            <span className="font-sans text-sm text-apex-text break-words">{v.competition} · {v.buyer}</span>
            <span className="font-mono text-xs text-apex-muted [overflow-wrap:anywhere]">{v.paid} · {v.paidAt} · do {v.validUntil}</span>
          </li>
        ))}
      </ul>
      <div className="hidden sm:block relative overflow-x-auto max-w-full border border-apex-border">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className={thClass}>Kod</th>
              <th className={thClass}>Konkurencja</th>
              <th className={thClass}>Kupujący</th>
              <th className={thClass}>Kwota</th>
              <th className={thClass}>Data zakupu</th>
              <th className={thClass}>Ważny do</th>
              <th className={thClass}>Status</th>
              <th className={thClass}><span className="sr-only">Akcje</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id} data-testid="gift-voucher-row" className={v.active ? '' : 'text-apex-muted'}>
                <td className={`${tdClass} font-mono text-apex-text-bright whitespace-nowrap`}>{v.code}</td>
                <td className={`${tdClass} min-w-[120px]`}>{v.competition}</td>
                <td className={`${tdClass} min-w-[120px]`}>{v.buyer}</td>
                <td className={`${tdClass} font-mono whitespace-nowrap`}>{v.paid}</td>
                <td className={`${tdClass} font-mono whitespace-nowrap`}>{v.paidAt}</td>
                <td className={`${tdClass} font-mono whitespace-nowrap`}>{v.validUntil}</td>
                <td className={tdClass}><span className={statusClass(v)}>{v.status}</span></td>
                <td className={`${tdClass} text-right py-1`}>{menu(v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {remind && (
        <RemindGiftDialog eventId={eventId} voucher={remind.view} onClose={closeRemind} onDone={reminded} onFailed={reload} />
      )}
      {refund && (
        <RefundDialog row={giftRefundRow(refund.gift)} team={null} charity={charity}
          onClose={closeRefund} onDone={refunded} onFailed={reload} />
      )}
    </div>
  )
}
