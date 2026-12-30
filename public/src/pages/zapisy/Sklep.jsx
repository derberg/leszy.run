import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import useAuth, { clearAuthCache } from '../../hooks/useAuth.js'
import { clearFavoritesCache } from '../../hooks/useFavorites.js'
import { clearNotificationsCache } from '../../hooks/useNotifications.js'
import useOpensAtTop, { showOnScreen } from '../../hooks/useOpensAtTop.js'
import { reloadPublicRegistrationEvent } from '../../hooks/usePublicRegistrationEvent.js'
import useSeo from '../../hooks/useSeo.js'
import { callFunction, requestCode } from '../../lib/auth.js'
import {
  eventShareDescription, eventShareFields, eventShareTitle, shopShareDescription, shopShareImage, shopShareTitle,
} from '../../lib/eventShareMeta.js'
import {
  SHOP_EMPTY, addRow, changeRow, pickupView, shopFailure, shopOpen, shopOrderBody, shopPageModel, shopPath,
} from '../../lib/shopPage.js'
import { NO_SHIPPING, PICKUP_TITLE, SHOP_ORDER_REFUSALS, validateShopCart } from '@registration/shop.js'
import { validateVoucherBuyer } from '@registration/giftVouchers.js'
import { formatPln } from '@registration/money.js'
import CodeStep from '../../components/registration/CodeStep.jsx'
import EmailInput from '../../components/registration/EmailInput.jsx'
import { Field } from '../../components/registration/GiftTextFields.jsx'
import PageTop from '../../components/registration/PageTop.jsx'
import ProducerInfo from '../../components/registration/ProducerInfo.jsx'
import { inputCls, labelCls, linkCls, primaryBtn, secondaryBtn } from '../../components/registration/ui.js'
import RegistrationShell from './RegistrationShell.jsx'
import { orderPath } from './Podsumowanie.jsx'
import { eventPath } from './RegistrationEventPage.jsx'

// „Sklepik” (/events/<slug>/sklep): a race's extras bought without an entry, for pickup on site only.
// The owner's first requirement is that nobody expects a parcel: the pickup box stands above the first
// product, the same place, days and hours stand beside the total, and the required tick names them. The
// buyer gives a name and e-mail and pays through create-shop-order → dpay; an address the session does
// not hold gets the e-mail code first (CodeStep), which logs the buyer in. A changed price or pickup
// (409) shows the new value, clears the pickup tick and keeps the cart. Read from /api/event only.

// Refusals create-shop-order gives only after the code verified (and logged the buyer in).
const AFTER_CODE = new Set([...Object.keys(SHOP_ORDER_REFUSALS), 'dpay_unavailable'].filter((c) => c !== 'session_required'))
const RELOAD_WAIT_MS = 4000

/** The place, days and hours of the pickup, worded once for the box and for the total. */
function PickupDetails({ view }) {
  return (
    <div className="text-base leading-snug text-apex-text-bright [overflow-wrap:anywhere]" data-testid="pickup-details">
      <p>Odbiór: <strong>{view.place}</strong></p>
      <ul>{view.hours.map((h) => <li key={h}>{h}</li>)}</ul>
    </div>
  )
}

function PickupBox({ view }) {
  return (
    <section aria-labelledby="shop-pickup" className="border-2 border-apex-yellow bg-apex-surface px-4 py-3 flex flex-col gap-1.5" data-testid="pickup-box">
      <h2 id="shop-pickup" className="font-display font-extrabold text-[28px] leading-none uppercase text-apex-text-bright">{PICKUP_TITLE}</h2>
      <p className="text-lg leading-snug font-bold text-apex-text-bright">{NO_SHIPPING}</p>
      <PickupDetails view={view} />
    </section>
  )
}

const stepBtn = 'w-11 h-full shrink-0 flex items-center justify-center font-mono text-xl text-apex-text-bright hover:bg-apex-surface-2 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed'

/** „Sztuk [– 1 +]”. aria-disabled, not disabled: a button that goes off under the keyboard keeps the focus. */
function Stepper({ id, name, qty, max, invalid, describedBy, onQty }) {
  const step = (n, off) => () => { if (!off) onQty(qty + n) }
  return (
    <div role="group" aria-labelledby={`${id}-label`} className={`flex w-fit h-11 border bg-apex-surface ${invalid ? 'border-apex-red' : 'border-apex-border-mid'}`}>
      <button type="button" className={stepBtn} aria-label={`Mniej sztuk: ${name}`} aria-disabled={qty <= 0} aria-describedby={describedBy}
        data-invalid={invalid ? '' : undefined} onClick={step(-1, qty <= 0)}>–</button>
      <output className="w-10 h-full flex items-center justify-center font-mono text-lg text-apex-text-bright" data-testid="shop-qty">{qty}</output>
      <button type="button" className={stepBtn} aria-label={`Więcej sztuk: ${name}`} aria-disabled={qty >= max}
        onClick={step(1, qty >= max)}>+</button>
    </div>
  )
}

function Product({ p, onRows }) {
  const [broken, setBroken] = useState(false)
  const id = `shop-${p.id}`
  return (
    <li className="border border-apex-border bg-apex-surface p-3 sm:p-4 flex flex-col gap-3" data-testid="shop-product">
      <div className="flex gap-3 sm:gap-4">
        {p.imageUrl && !broken && (
          // The whole picture, never cropped; a click opens it full size.
          <a href={p.imageUrl} target="_blank" rel="noopener noreferrer" aria-label={`${p.name}: zdjęcie w pełnym rozmiarze (nowa karta)`}
            className="shrink-0 w-28 h-28 sm:w-40 sm:h-40 border border-apex-border bg-apex-surface-2 hover:border-apex-yellow-dim">
            <img src={p.imageUrl} alt="" className="w-full h-full object-contain" onError={() => setBroken(true)} />
          </a>
        )}
        <div className="min-w-0 flex-1 flex flex-col gap-1.5">
          <div className="flex flex-wrap justify-between items-baseline gap-x-3">
            <h2 className="min-w-0 text-lg leading-tight font-bold text-apex-text-bright [overflow-wrap:anywhere]">
              {p.name}{p.singleLabel && <span className="font-medium text-apex-text"> · {p.singleLabel}</span>}
            </h2>
            <span className="font-mono text-lg text-apex-yellow whitespace-nowrap" data-testid="shop-price">{p.priceLabel}</span>
          </div>
          {p.description && <p className="text-[15px] leading-snug text-apex-text whitespace-pre-line [overflow-wrap:anywhere]">{p.description}</p>}
        </div>
      </div>
      <ProducerInfo producer={p.producer} />
      {p.soldOut && <p className="font-mono text-base uppercase text-apex-text-bright" data-testid="shop-sold-out">Wyprzedane</p>}
      {p.rows.map((r, i) => {
        const rowId = `${id}-${i}`
        const label = p.single ? p.name : `${p.name}, ${r.label}`
        const hint = r.problem ?? (r.qty > 0 && r.qty >= r.max ? (r.max < 10 ? `Zostało tylko ${r.max} szt.` : 'Najwyżej 10 sztuk.') : null)
        return (
          <div key={i} className="flex flex-col gap-1" data-testid="shop-row">
            <div className="flex gap-3 items-end">
              {!p.single && (
                <div className="flex-1 min-w-0 max-w-64 flex flex-col gap-1.5">
                  <label htmlFor={`${rowId}-variant`} className={labelCls}>Wariant</label>
                  <select id={`${rowId}-variant`} className={inputCls} value={r.variantId} onChange={(e) => onRows(changeRow(p, i, { variantId: e.target.value }))}>
                    {r.variants.map((v) => <option key={v.id} value={v.id} disabled={v.soldOut || v.taken}>{v.soldOut ? `${v.label} · wyprzedane` : v.label}</option>)}
                  </select>
                </div>
              )}
              <div className="flex flex-col gap-1.5">
                <span id={`${rowId}-label`} className={labelCls}>Sztuk</span>
                <Stepper id={rowId} name={label} qty={r.qty} max={r.max} invalid={Boolean(r.problem)} describedBy={hint ? `${rowId}-hint` : undefined}
                  onQty={(qty) => onRows(changeRow(p, i, { qty }))} />
              </div>
            </div>
            <p id={`${rowId}-hint`} aria-live="polite" className={`text-sm empty:hidden ${r.problem ? 'text-apex-red-text' : 'text-apex-text'}`} data-testid="shop-row-hint">{hint}</p>
          </div>
        )
      })}
      {p.canAdd && (
        <button type="button" className={`self-start min-h-11 text-base whitespace-nowrap ${linkCls}`} onClick={() => onRows(addRow(p))}>+ Dodaj inny wariant</button>
      )}
    </li>
  )
}

function Tick({ id, checked, onChange, error, children }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="flex gap-3 items-start font-sans text-base leading-snug text-apex-text-bright cursor-pointer">
        <input id={id} type="checkbox" required checked={checked} onChange={(e) => onChange(e.target.checked)}
          aria-invalid={error ? 'true' : undefined} aria-describedby={error ? `${id}-error` : undefined}
          className="mt-0.5 w-5 h-5 shrink-0 accent-apex-yellow rounded-none" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      </label>
      {error && <p id={`${id}-error`} className="pl-8 text-apex-red-text text-base" role="alert" data-testid={`${id}-error`}>{error}</p>}
    </div>
  )
}

/** A message that ends with the way to the orders already made. */
const withOrders = (message, myOrders) => (myOrders
  ? <>{message} <Link to="/profil/zapisy" className="underline whitespace-nowrap">Moje zapisy</Link></>
  : message)

function EmptyShop({ slug }) {
  useOpensAtTop()
  return (
    <div className="flex flex-col gap-4" data-testid="shop-empty">
      <p className="text-lg text-apex-text-bright" role="status">{SHOP_EMPTY}</p>
      <Link to={eventPath(slug)} className={secondaryBtn}>Strona zawodów</Link>
    </div>
  )
}

function Heading({ raw }) {
  return (
    <>
      <PageTop back={{ to: eventPath(raw.slug), label: 'Zawody' }} />
      <h1 className="flex flex-col gap-1">
        <span className="font-display font-extrabold text-[38px] leading-none uppercase text-apex-text-bright">Sklepik</span>
        <span className="text-lg leading-tight font-semibold text-apex-text-bright [overflow-wrap:anywhere]">{raw.name}</span>
      </h1>
    </>
  )
}

function Shop({ raw: opened }) {
  const navigate = useNavigate()
  const { user } = useAuth()
  // The products as read again after a refusal, and the pickup the server answered with.
  const [raw, setRaw] = useState(opened)
  const [newPickup, setNewPickup] = useState(null)
  const [picks, setPicks] = useState({})
  // The server's total for one cart, after a 409 price_changed (the CDN's prices can be a minute old).
  const [newTotal, setNewTotal] = useState(null)
  const [buyer, setBuyer] = useState({ firstName: '', lastName: '', email: '' })
  const [emailTouched, setEmailTouched] = useState(false)
  const [pickupAccepted, setPickupAccepted] = useState(false)
  const [serviceAccepted, setServiceAccepted] = useState(false)
  const [honeypot, setHoneypot] = useState('')
  const [fields, setFields] = useState({})
  const [message, setMessage] = useState(null)
  const [myOrders, setMyOrders] = useState(false)
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState('form')
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState(null)
  const [sentTo, setSentTo] = useState(null)
  const [resent, setResent] = useState(false)
  // The address a code already verified here: the session it opened may not be in the auth cache yet.
  const [verifiedEmail, setVerifiedEmail] = useState(null)
  // Counts the refused attempts, each of which shows its first wrong field.
  const [refused, setRefused] = useState(0)
  const formRef = useRef(null)

  const pickup = newPickup ?? raw.shopPickup
  const pickupKey = JSON.stringify(pickup)
  const m = shopPageModel(raw, picks)
  const cartKey = JSON.stringify(m.items)
  const total = newTotal?.cart === cartKey ? newTotal.total : m.total
  const payLabel = `Zamawiam i płacę ${formatPln(total)}`

  // The tick is for one place and time: others need a new one.
  useEffect(() => { setPickupAccepted(false) }, [pickupKey])

  // The session's address fills the e-mail until the person types their own.
  useEffect(() => {
    if (user?.email && !emailTouched) setBuyer((b) => ({ ...b, email: user.email }))
  }, [user?.email, emailTouched])

  useEffect(() => {
    if (!refused) return
    const wrong = formRef.current?.querySelector('[aria-invalid="true"], [data-invalid]')
    wrong?.focus({ preventScroll: true })
    wrong?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, [refused])

  // „Back” from dpay into a page the browser kept: the address is the order's by now, so load that.
  useEffect(() => {
    const onShow = (e) => { if (e.persisted) window.location.reload() }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  if (!pickup || !shopOpen(raw)) return <><Heading raw={raw} /><EmptyShop slug={raw.slug} /></>

  const view = pickupView(pickup)
  const email = buyer.email.trim().toLowerCase()
  const sessionHolds = (user?.email && user.email.toLowerCase() === email) || verifiedEmail === email

  function check() {
    const errs = { ...(validateVoucherBuyer(buyer).fields ?? {}) }
    if (!pickupAccepted) errs.pickup = 'Zaznacz, że odbierzesz zamówienie na miejscu.'
    if (!serviceAccepted) errs.service = 'Zaznacz akceptację regulaminu.'
    const cart = validateShopCart(m.items)
    setFields(errs)
    setMyOrders(false)
    setMessage(cart.error ?? null)
    if (!cart.error && !m.problem && !Object.keys(errs).length) return true
    setRefused((n) => n + 1)
    return false
  }

  function settled() {
    // create-shop-order may have set the session cookie: drop what the browser cached about the previous visitor.
    clearAuthCache()
    clearFavoritesCache()
    clearNotificationsCache()
  }

  async function pay(withCode = null) {
    setBusy(true)
    setMessage(null)
    try {
      const r = await callFunction('create-shop-order', shopOrderBody({ slug: raw.slug, items: m.items, buyer, pickup, total, code: withCode }))
      settled()
      // Back from dpay lands on the order, not on this form.
      window.history.replaceState(null, '', orderPath(r.data.orderId))
      window.location.assign(r.data.redirectUrl)
    } catch (err) {
      if (withCode && AFTER_CODE.has(err.code)) {
        // The code opened the session before the sale answered: no second code for this address.
        setVerifiedEmail(email)
        settled()
      }
      if (err.code === 'dpay_unavailable' && err.orderId) {
        settled()
        navigate(orderPath(err.orderId), { replace: true, state: { payError: err.message } })
        return
      }
      const f = shopFailure(err, { onCode: step === 'code' })
      if (f.step === 'code') {
        setBusy(false)
        if (step !== 'code') await startCode()
        // The lost answer may have opened the session too: „Moje zapisy” needs it read again.
        if (f.myOrders) settled()
        setCodeError(withOrders(f.message, f.myOrders))
        return
      }
      if (f.reload) {
        // Before the message, so the page does not move under it; a slow answer is not waited for.
        const fresh = await Promise.race([
          reloadPublicRegistrationEvent(raw.slug), new Promise((resolve) => setTimeout(() => resolve(null), RELOAD_WAIT_MS)),
        ])
        if (fresh?.status === 'ok') setRaw(fresh.raw)
      }
      if (f.total != null) setNewTotal({ cart: cartKey, total: f.total })
      if (f.pickup) setNewPickup(f.pickup)
      if (f.retick) setPickupAccepted(false)
      setBusy(false)
      setStep('form')
      setFields(f.fields)
      setMyOrders(f.myOrders === true)
      setMessage(f.message)
      if (Object.keys(f.fields).length) setRefused((n) => n + 1)
    }
  }

  async function startCode() {
    setBusy(true)
    setMessage(null)
    try {
      await requestCode(email, honeypot, shopPath(raw.slug))
      setSentTo(email)
      setCode('')
      setCodeError(null)
      setResent(false)
      setStep('code')
    } catch (err) {
      setMessage(err.status == null ? 'Nie udało się połączyć. Spróbuj ponownie.' : err.message)
      if (err.code === 'email_retired') setFields({ email: err.message })
    } finally {
      setBusy(false)
    }
  }

  async function onSubmit(e) {
    e.preventDefault()
    if (busy || m.count === 0 || !check()) return
    if (sessionHolds) await pay()
    else await startCode()
  }

  if (step === 'code') {
    return (
      <CodeStep email={sentTo} code={code} onCode={setCode} error={codeError} busy={busy} submitLabel={payLabel} purchase resent={resent}
        note={<p className="text-base font-bold text-apex-text-bright" data-testid="shop-code-pickup">{PICKUP_TITLE}. <span className="inline-block">{NO_SHIPPING}</span></p>}
        onSubmit={(e) => { e.preventDefault(); if (!busy) pay(code) }}
        onResend={async () => {
          try { await requestCode(sentTo, honeypot, shopPath(raw.slug)); setResent(true); setCodeError(null) } catch (err) { setCodeError(err.message) }
        }}
        onChangeAddress={() => { setStep('form'); setCodeError(null) }} />
    )
  }

  const invalid = (k, id) => ({ 'aria-invalid': fields[k] ? 'true' : undefined, 'aria-describedby': fields[k] ? `${id}-error` : undefined })
  const setPerson = (k) => (e) => { const { value } = e.target; setBuyer((b) => ({ ...b, [k]: value })) }
  const seller = raw.club?.legalName ?? raw.club?.name
  return (
    <>
      <Heading raw={raw} />
      <PickupBox view={view} />
      <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-6" data-testid="shop-form">
        <div className="absolute -left-[9999px]" aria-hidden="true">
          <input type="text" name="website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
        </div>

        <ul className="flex flex-col gap-3">
          {m.products.map((p) => (
            <Product key={p.id} p={p} onRows={(rows) => { setPicks((all) => ({ ...all, [p.id]: rows })); setMessage(null) }} />
          ))}
        </ul>

        {/* With nothing left to buy there is nothing to order; a refusal's message still shows. */}
        {!m.allSoldOut && (
          <>
            <fieldset className="flex flex-col gap-4">
              <legend className={`${labelCls} mb-3`}>Kupujący</legend>
              <div className="grid sm:grid-cols-2 gap-4">
                <Field id="shop-first" label="Imię" error={fields.firstName}>
                  <input id="shop-first" className={`${inputCls} ${fields.firstName ? 'border-apex-red' : ''}`} autoComplete="given-name" value={buyer.firstName}
                    onChange={setPerson('firstName')} {...invalid('firstName', 'shop-first')} />
                </Field>
                <Field id="shop-last" label="Nazwisko" error={fields.lastName}>
                  <input id="shop-last" className={`${inputCls} ${fields.lastName ? 'border-apex-red' : ''}`} autoComplete="family-name" value={buyer.lastName}
                    onChange={setPerson('lastName')} {...invalid('lastName', 'shop-last')} />
                </Field>
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="shop-email" className={labelCls}>E-mail</label>
                <EmailInput id="shop-email" value={buyer.email} error={fields.email} errorClassName="text-apex-red-text text-sm" autoComplete="email"
                  onChange={(v) => { setEmailTouched(true); setBuyer((b) => ({ ...b, email: v })) }} />
              </div>
            </fieldset>

            <section aria-label="Podsumowanie" className="border-2 border-apex-yellow bg-apex-surface px-4 py-3.5 flex flex-col gap-3" data-testid="shop-summary">
              {m.lines.length > 0 && (
                <ul className="flex flex-col gap-1 border-b border-apex-border pb-3" data-testid="shop-lines">
                  {m.lines.map((l) => (
                    <li key={l.variantId} className="flex justify-between gap-3 text-base">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{l.label} <span className="whitespace-nowrap">× {l.qty}</span></span>
                      {/* Prices the server no longer agrees with are not added up here: „Razem” is its own total. */}
                      {total === m.total && <span className="font-mono whitespace-nowrap">{l.amountLabel}</span>}
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex justify-between items-baseline gap-3">
                <span className="text-lg font-bold text-apex-text-bright">Razem</span>
                <span className="font-mono text-2xl text-apex-text-bright whitespace-nowrap" data-testid="shop-total">{formatPln(total)}</span>
              </div>
              <div className="flex flex-col gap-1">
                {/* „Nie wysyłamy zamówień.” is never broken over two lines. */}
                <p className="text-base font-bold text-apex-text-bright">{PICKUP_TITLE}. <span className="inline-block">{NO_SHIPPING}</span></p>
                <PickupDetails view={view} />
              </div>
              {seller && <p className="text-sm text-apex-text [overflow-wrap:anywhere]" data-testid="shop-seller">Sprzedawca: {seller}</p>}
            </section>

            <div className="flex flex-col gap-3" data-testid="shop-acceptances">
              <Tick id="shop-pickup-tick" checked={pickupAccepted} error={fields.pickup}
                onChange={(on) => { setPickupAccepted(on); setFields(({ pickup: _, ...rest }) => rest) }}>{view.tick}</Tick>
              <Tick id="shop-service-tick" checked={serviceAccepted} error={fields.service}
                onChange={(on) => { setServiceAccepted(on); setFields(({ service: _, ...rest }) => rest) }}>
                Akceptuję <a href="/regulamin" target="_blank" rel="noopener noreferrer" className={linkCls}>Regulamin serwisu</a>.
              </Tick>
            </div>
          </>
        )}

        {message && (
          <p ref={showOnScreen} className="scroll-my-24 text-apex-red-text text-base" role="alert" data-testid="shop-message">
            {withOrders(message, myOrders)}
          </p>
        )}
        {!m.allSoldOut && (
          <button type="submit" disabled={busy || m.count === 0} className={primaryBtn} data-testid="shop-pay">{busy ? 'Chwileczkę…' : payLabel}</button>
        )}
      </form>
    </>
  )
}

// As api/event-page.js serves the address: the shop's title only while it sells something, else the race's own.
function Seo({ raw }) {
  const race = eventShareFields(raw, null)
  useSeo({
    ...(raw.shopPickup
      ? { title: shopShareTitle(raw.name), description: shopShareDescription(raw.name), path: shopPath(raw.slug) }
      : { title: eventShareTitle(race), description: eventShareDescription(race), path: eventPath(raw.slug) }),
    image: shopShareImage(raw.slug), noindex: true,
  })
  return null
}

export default function Sklep() {
  const { slug } = useParams()
  return (
    <RegistrationShell slug={slug}>
      {(raw) => (
        <div className="flex flex-col gap-4" data-testid="shop-page">
          <Seo raw={raw} />
          <Shop raw={raw} />
        </div>
      )}
    </RegistrationShell>
  )
}
