import { Fragment, useEffect, useId, useState } from 'react'
import { formatDpayValue, formatPln } from '@registration/money.js'
import { parsePriceGrosze } from '@registration/sections.js'
import { callFunction } from '../../../../lib/auth.js'
import { btnDanger, btnPrimary } from '../../settingsUi.js'
import EntryDialog, { FieldMessage, dialogInput } from './EntryDialog.jsx'
import { refundCancelsEntry, refundFeeNote } from '../../../../lib/entriesModel.js'

// „Zwróć wpłatę” (B3): one row per paid order line of the entry, each with its own amount. Every
// line is one organizer-refund call with a requestKey made when the dialog opened, so a call
// repeated after a lost answer is a replay, never a second refund (D6-18). The server answers 200
// with the refund's state once dpay took the request; `unknown` leaves the money reserved and the
// row reads „ZWROT NIEPOTWIERDZONY”. Refunding the whole remaining entry amount cancels the entry,
// for a captain the whole team. The runner always gets the amount typed; dpay's commission on the
// payment and on each refund call is LESZY.RUN's cost, invoiced to the organizer (agreement §8),
// so the dialog only shows it (refundFeeNote: a gift voucher's line goes to its buyer, not the runner),
// and leaves the invoice unsaid on a charity event.

// A competition change's surcharge is a line of its own order (paid separately), refunded against
// that payment like any other line.
// A purchase without an entry (shopRefundRow, `pickOne`) is refunded one product at a time: with several,
// one is picked first, and its amount starts at all that is left of it. Its lines carry their own `name`.
// A gift voucher's line (on the row of the entry it paid for) goes back to the voucher's buyer.
const LINE_NAME = {
  entry: 'Opłata startowa', surcharge: 'Dopłata za zmianę konkurencji', extra: 'Dodatek', donation: 'Darowizna',
  voucher: 'Voucher prezentowy (zwrot dla kupującego)',
}
// dpay's final refusals: the refund row under that key is settled for good, so a retry needs a new
// key (a replay would answer the same refusal forever). Any other failure keeps the key: the
// request may have gone through, and the same key replays it.
const SETTLED_REFUSALS = new Set(['rejected', 'insufficient_balance', 'refund_blocked'])

const remainingOf = (line) => line.amount - line.refunded
// An amount as the field takes it: '80' or '80,50'.
const amountText = (grosze) => formatDpayValue(grosze).replace('.00', '').replace('.', ',')
const newKey = () => crypto.randomUUID()

/** The amount typed for one line → grosze, 0 for an empty field, or an error message. */
function amountOf(text, max) {
  if (!text.trim()) return { grosze: 0 }
  const grosze = parsePriceGrosze(text)
  if (grosze == null || grosze <= 0) return { error: 'Podaj kwotę zwrotu.' }
  if (grosze > max) return { error: `Kwota przekracza możliwą do zwrotu: ${formatPln(max)}.` }
  return { grosze }
}


/**
 * @param {{ row: object, team: object|null, charity?: boolean, onClose: () => void, onDone: (notice: object) => void,
 *   onFailed: () => void }} props
 *   `team`: the team when the row is its captain (a full refund cancels the team).
 *   `charity`: the event is a charity event (the fee note names no invoice).
 */
export default function RefundDialog({ row, team, charity = false, onClose, onDone, onFailed }) {
  const ids = useId()
  const lines = row.lines ?? []
  const pickOne = row.pickOne === true
  const [picked, setPicked] = useState(() => (pickOne && lines.length === 1 ? lines[0].id : null))
  const [amounts, setAmounts] = useState(() => Object.fromEntries(lines.map((l) => [l.id, l.id === picked ? amountText(remainingOf(l)) : ''])))
  const [keys, setKeys] = useState(() => Object.fromEntries(lines.map((l) => [l.id, newKey()])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const parsed = Object.fromEntries(lines.map((l) => [l.id, amountOf(amounts[l.id] ?? '', remainingOf(l))]))
  const invalid = Object.values(parsed).some((p) => p.error)
  const total = Object.values(parsed).reduce((n, p) => n + (p.grosze ?? 0), 0)
  // All of the entry's money back cancels the entry (finish_organizer_refund): the rule lives in
  // refundCancelsEntry (entriesModel.js), a gift entry's voucher line included.
  const cancels = refundCancelsEntry(row, Object.fromEntries(lines.map((l) => [l.id, parsed[l.id].grosze ?? 0])))
  const label = `Zwróć ${formatPln(total)}${cancels ? (team ? ` i anuluj drużynę (${team.size} os.)` : ' i anuluj zgłoszenie') : ''}`

  function pick(line) {
    setPicked(line.id)
    setAmounts(Object.fromEntries(lines.map((l) => [l.id, l.id === line.id ? amountText(remainingOf(l)) : ''])))
  }

  // The list was read again after a refusal and one product is left: it is the one to refund.
  const only = pickOne && lines.length === 1 ? lines[0] : null
  useEffect(() => { if (only && only.id !== picked) pick(only) })

  async function refund() {
    setBusy(true)
    setError(null)
    let refunded = 0
    let unconfirmed = false
    const done = []
    let current = null
    try {
      for (const line of lines) {
        const grosze = parsed[line.id].grosze ?? 0
        if (!grosze) continue
        current = line.id
        const r = await callFunction('organizer-refund', { lineId: line.id, grosze, requestKey: keys[line.id], registrationId: row.id })
        done.push(line.id)
        if (r.data?.status === 'unknown') {
          unconfirmed = true
          break
        }
        refunded += grosze
      }
    } catch (err) {
      // What went through is done: those lines get a fresh key, the list is re-read and the
      // dialog stays open on the refusal.
      const fresh = SETTLED_REFUSALS.has(err.code) ? [...done, current] : done
      setKeys((k) => ({ ...k, ...Object.fromEntries(fresh.map((id) => [id, newKey()])) }))
      setAmounts((a) => ({ ...a, ...Object.fromEntries(done.map((id) => [id, ''])) }))
      setError(err.status == null ? 'Brak połączenia.' : err.message)
      setBusy(false)
      onFailed()
      return
    }
    // An unconfirmed line stops the rest; what went through before it is said too.
    onDone(unconfirmed
      ? { text: `${refunded > 0 ? `Zwrócono ${formatPln(refunded)}. ` : ''}Zwrot niepotwierdzony — ${row.name}.`, error: true }
      : { text: `Zwrócono ${formatPln(refunded)} — ${row.name}.` })
  }

  return (
    <EntryDialog testId="refund-dialog" title="Zwróć wpłatę" subtitle={team ? `${team.name} · ${team.size} os.` : row.name}
      busy={busy} onClose={onClose} error={error} wide
      actions={(
        <button type="button" className={cancels ? btnDanger : btnPrimary} disabled={busy || invalid || total === 0} onClick={refund}>
          {label}
        </button>
      )}>
      <ul className="flex flex-col">
        {lines.map((line, i) => {
          const max = remainingOf(line)
          const inputId = `${ids}-${i}`
          const err = parsed[line.id].error
          const name = line.name ? [line.name, formatPln(line.amount)]
            : [LINE_NAME[line.kind] ?? line.kind, row.competition, formatPln(line.amount)]
          if (line.refunded > 0) name.push(`zwrócono ${formatPln(line.refunded)}`)
          return (
            <li key={line.id} className="py-3 border-b border-apex-border flex flex-col gap-2 min-w-0" data-testid="refund-line">
              {pickOne && lines.length > 1 ? (
                <label className="flex items-start gap-2.5 min-h-9 font-sans text-base text-apex-text-bright cursor-pointer">
                  <input type="radio" name={`${ids}-line`} checked={picked === line.id} disabled={busy} onChange={() => pick(line)}
                    className="mt-1 h-4 w-4 shrink-0 accent-apex-yellow" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {name[0]}{name.slice(1).map((part) => <Fragment key={part}> · <span className="whitespace-nowrap">{part}</span></Fragment>)}
                  </span>
                </label>
              ) : <span className="font-sans text-base text-apex-text-bright break-words">{name.join(' · ')}</span>}
              {max > 0 && (!pickOne || picked === line.id) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <label htmlFor={inputId} className="sr-only">Kwota zwrotu — {name[0]}</label>
                  <span className="flex items-center gap-2">
                    <input id={inputId} inputMode="decimal" autoComplete="off" value={amounts[line.id]} disabled={busy}
                      aria-invalid={err ? 'true' : undefined} aria-describedby={`${inputId}-max${err ? ` ${inputId}-err` : ''}`}
                      onChange={(e) => setAmounts({ ...amounts, [line.id]: e.target.value })}
                      className={`${dialogInput} w-32 font-mono text-right`} />
                    <span className="font-mono text-apex-muted">zł</span>
                  </span>
                  <span id={`${inputId}-max`} className="font-mono text-sm text-apex-muted whitespace-nowrap">Maks. {formatPln(max)}</span>
                </div>
              )}
              <FieldMessage id={`${inputId}-err`} message={err} />
            </li>
          )
        })}
      </ul>
      {total > 0 && (
        <p className="font-sans text-sm text-apex-muted pt-3" data-testid="refund-fee">{refundFeeNote(row, Object.fromEntries(lines.map((l) => [l.id, parsed[l.id].grosze ?? 0])), charity)}</p>
      )}
    </EntryDialog>
  )
}
