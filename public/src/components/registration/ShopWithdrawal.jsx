import { useEffect, useRef, useState } from 'react'
import { SHOP_WITHDRAWAL_MONEY, SHOP_WITHDRAWAL_PAGE, WITHDRAWAL_NAME_MAX, WITHDRAW_BUTTON, WITHDRAW_CONFIRM, validateWithdrawal, withdrawalStatement } from '@registration/shop.js'
import { emailProblem } from '@registration/emailAddress.js'
import { warsawDateTime } from '@registration/dates.js'
import { callFunction } from '../../lib/auth.js'
import { withdrawalItems } from '../../lib/shopOrder.js'
import { nameWith } from '../../lib/shopPage.js'
import EmailInput from './EmailInput.jsx'
import { ShopContact } from './PickupBox.jsx'
import { inputCls, labelCls, primaryBtn, secondaryBtn, sectionCls } from './ui.js'

// „Odstąp od umowy tutaj” of a paid extras shop order (withdraw-shop-order; Article 11a of Directive
// 2011/83/EU): always in the page's body, at any time, also from race day on, for as long as a product is
// left to withdraw from. The form names the buyer, the order and the products, and asks for nothing else:
// no reason, no tick. The statement is filed when the server answers; its date is the server's.

const errorCls = 'text-apex-red-text text-base'

/** What became of one statement's receipt, as withdraw-shop-order answered. */
function Receipt({ email, receipt, contact }) {
  const to = <strong>{email}</strong>
  if (receipt === 'sent') return <p className="[overflow-wrap:anywhere]">Potwierdzenie wysłaliśmy na adres {to}.</p>
  return (
    <>
      <p className="[overflow-wrap:anywhere]">
        Potwierdzenie na adres {to} {receipt === 'retry'
          ? 'mogło jeszcze nie wyjść. Jeśli nie wyszło, spróbujemy ponownie.'
          : 'mogło nie wyjść i nie wyślemy go ponownie. Jeśli go nie masz, napisz do organizatora:'}
      </p>
      {receipt !== 'retry' && <ShopContact contact={contact} />}
      <p>Odstąpienie jest złożone niezależnie od tego.</p>
    </>
  )
}

function Filed({ filed, contact }) {
  const heading = useRef(null)
  useEffect(() => { heading.current?.focus(); heading.current?.scrollIntoView({ block: 'center' }) }, [filed])
  return (
    <div className="border-2 border-apex-yellow bg-apex-surface p-[18px] flex flex-col gap-3" data-testid="shop-withdraw-filed">
      <h2 ref={heading} tabIndex={-1} className={`${sectionCls} outline-none`}>Odstąpienie od umowy złożone</h2>
      {filed.withdrawals.map((w) => (
        <div key={w.withdrawnAt} className="flex flex-col gap-1 text-base text-apex-text-bright" data-testid="shop-withdraw-statement">
          <ul>
            {w.items.map((i) => (
              <li key={i.lineId} className="[overflow-wrap:anywhere]">{nameWith(i.name, i.variant)} <span className="whitespace-nowrap">× {i.qty}</span></li>
            ))}
          </ul>
          <p>Data i godzina: <strong>{warsawDateTime(w.withdrawnAt)}</strong> (czas polski)</p>
          {w.email && <Receipt email={w.email} receipt={w.receipt} contact={contact} />}
        </div>
      ))}
      <p className="text-base">Przekazujemy je organizatorowi. To on zwraca pieniądze.</p>
    </div>
  )
}

function Form({ orderId, order, items, onFiled, onStale, onClose }) {
  const [off, setOff] = useState(() => new Set()) // the products left out: all are chosen at the start
  const [name, setName] = useState(order.buyer?.name ?? '')
  const [email, setEmail] = useState(order.buyer?.email ?? '')
  const [emailChecked, setEmailChecked] = useState(false) // since the confirm button; typing takes it back
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState({}) // { name, email, lines, form }
  const form = useRef(null)
  const first = useRef(null)
  useEffect(() => { first.current?.focus() }, [])

  function show(next) {
    setErrors(next)
    const key = ['lines', 'name', 'email'].find((k) => next[k])
    if (key) requestAnimationFrame(() => form.current?.querySelector(`[data-field="${key}"]`)?.focus())
  }

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const lineIds = items.filter((i) => !off.has(i.lineId)).map((i) => i.lineId)
    if (!lineIds.length) { show({ lines: 'Wybierz co najmniej jeden produkt.' }); return }
    setEmailChecked(true)
    const { fields } = validateWithdrawal({ lineIds, name, email })
    if (fields) { show(fields.email ? { ...fields, email: emailProblem(email) ?? fields.email } : fields); return }
    setBusy(true)
    setErrors({})
    try {
      const { data } = await callFunction('withdraw-shop-order', { orderId, lineIds, name, email })
      onFiled(data)
    } catch (err) {
      setBusy(false)
      show(err.fields ?? { form: err.status == null ? 'Nie udało się połączyć. Spróbuj ponownie.' : err.message })
      if (err.status === 409) onStale()
    }
  }

  const toggle = (id) => setOff((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n })
  const label = (i) => <>{i.label} <span className="whitespace-nowrap">× {i.left}</span></>
  return (
    <form ref={form} onSubmit={submit} noValidate className="border border-apex-border-bright p-[18px] flex flex-col gap-4" data-testid="shop-withdraw-form">
      <p ref={first} tabIndex={-1} className="text-lg font-bold leading-snug text-apex-text-bright outline-none [overflow-wrap:anywhere]">
        {withdrawalStatement(order.event.name)}
      </p>
      {items.length > 1
        ? (
          <fieldset className="flex flex-col gap-1">
            <legend className={`${labelCls} mb-1`}>Produkty</legend>
            {items.map((i, n) => (
              <label key={i.lineId} className="flex gap-3 items-center min-h-11 text-base leading-snug text-apex-text-bright cursor-pointer">
                <input type="checkbox" checked={!off.has(i.lineId)} onChange={() => toggle(i.lineId)} data-field={n === 0 ? 'lines' : undefined}
                  aria-describedby={errors.lines ? 'withdraw-lines-error' : undefined} className="w-5 h-5 shrink-0 accent-apex-yellow rounded-none" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{label(i)}</span>
              </label>
            ))}
            {errors.lines && <p id="withdraw-lines-error" className={errorCls} role="alert">{errors.lines}</p>}
          </fieldset>
          )
        : (
          <div className="flex flex-col gap-1">
            <span className={labelCls}>Produkt</span>
            <span className="text-base text-apex-text-bright [overflow-wrap:anywhere]">{items[0] && label(items[0])}</span>
          </div>
          )}
      <div className="flex flex-col gap-1">
        <span className={labelCls}>Zamówienie</span>
        <span className="font-mono text-sm [overflow-wrap:anywhere]">{orderId}</span>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="withdraw-name" className={labelCls}>Imię i nazwisko</label>
        <input id="withdraw-name" type="text" autoComplete="name" maxLength={WITHDRAWAL_NAME_MAX} value={name} onChange={(e) => setName(e.target.value)}
          className={`${inputCls} ${errors.name ? 'border-apex-red' : ''}`} data-field="name"
          aria-invalid={errors.name ? 'true' : undefined} aria-describedby={errors.name ? 'withdraw-name-error' : undefined} />
        {errors.name && <p id="withdraw-name-error" className={errorCls}>{errors.name}</p>}
      </div>
      {/* Its messages come only with the confirm button, never on leaving the field: they would move the button from under the pointer. */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="withdraw-email" className={labelCls}>E-mail do potwierdzenia</label>
        <EmailInput id="withdraw-email" autoComplete="email" value={email} checked={emailChecked}
          onChange={(v) => { setEmail(v); setEmailChecked(false); setErrors((e) => ({ ...e, email: undefined })) }} error={errors.email} errorClassName={errorCls} data-field="email" />
      </div>
      <div className="flex flex-col gap-3">
        <button type="submit" disabled={busy} className={`${primaryBtn} max-sm:text-[17px] max-sm:tracking-normal`} data-testid="shop-withdraw-confirm">
          {busy ? 'Chwileczkę…' : WITHDRAW_CONFIRM}
        </button>
        <button type="button" onClick={onClose} disabled={busy} className={secondaryBtn}>Wróć</button>
      </div>
      {errors.form && <p className={errorCls} role="alert">{errors.form}</p>}
    </form>
  )
}

/** @param {{ orderId: string, order: object, onAgain: () => void }} props `onAgain` re-reads the order */
export default function ShopWithdrawal({ orderId, order, onAgain }) {
  const [open, setOpen] = useState(false)
  const [filed, setFiled] = useState(null) // withdraw-shop-order's answer
  const button = useRef(null)
  const items = withdrawalItems(order.shop.items)
  if (!items.length && !filed) return null

  const close = () => {
    setOpen(false)
    requestAnimationFrame(() => button.current?.focus())
  }
  return (
    <section className="flex flex-col gap-3" aria-label="Odstąpienie od umowy" data-testid="shop-order-withdraw">
      {filed && <Filed filed={filed} contact={order.shop.contact} />}
      {items.length > 0 && (
        <>
          <h2 className={sectionCls}>Odstąpienie od umowy</h2>
          <p className="text-base">{SHOP_WITHDRAWAL_PAGE}</p>
          {open
            ? (
              <Form orderId={orderId} order={order} items={items} onClose={close} onStale={onAgain}
                onFiled={(data) => { setOpen(false); setFiled(data); onAgain() }} />
              )
            : <button ref={button} type="button" onClick={() => { setFiled(null); setOpen(true) }} className={secondaryBtn} data-testid="shop-withdraw-open">{WITHDRAW_BUTTON}</button>}
          <p className="text-base">{SHOP_WITHDRAWAL_MONEY}</p>
        </>
      )}
    </section>
  )
}
