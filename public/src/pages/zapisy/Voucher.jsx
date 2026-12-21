import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import useAuth, { clearAuthCache } from '../../hooks/useAuth.js'
import { clearFavoritesCache } from '../../hooks/useFavorites.js'
import { clearNotificationsCache } from '../../hooks/useNotifications.js'
import useSeo from '../../hooks/useSeo.js'
import { callFunction, requestCode } from '../../lib/auth.js'
import { isUnlistedRegistration } from '../../lib/eventListing.js'
import { giftSaleFrom, sessionStore, voucherFailure, voucherOrderBody, voucherPageModel } from '../../lib/giftVoucherPage.js'
import {
  GIFT_DEDICATION_MAX, GIFT_FROM_MAX, GIFT_OCCASIONS, GIFT_OCCASION_LABELS, VOUCHER_ORDER_REFUSALS, validateGift,
  validateVoucherBuyer,
} from '@registration/giftVouchers.js'
import { formatPln } from '@registration/money.js'
import CodeStep from '../../components/registration/CodeStep.jsx'
import EmailInput from '../../components/registration/EmailInput.jsx'
import PageTop from '../../components/registration/PageTop.jsx'
import { inputCls, labelCls, linkCls, primaryBtn, secondaryBtn } from '../../components/registration/ui.js'
import RegistrationShell from './RegistrationShell.jsx'
import { orderPath } from './Podsumowanie.jsx'
import { eventPath, voucherPath } from './RegistrationEventPage.jsx'

// „Kup voucher w prezencie” (/events/<slug>/voucher): the buyer picks the competition, the occasion,
// an optional dedication and „Od kogo”, gives their name and e-mail, ticks the service regulamin and
// the forfeit sentence („Voucher ważny do …. Niewykorzystany wygasa bez zwrotu.”) and pays through
// create-voucher-order → dpay. The price is the competition's current list price, paid to the
// organizer like an entry fee. An address the session does not hold gets the e-mail code first
// (CodeStep), which the order call verifies and which logs the buyer in. Every refusal is shown with
// the server's own Polish message. Read from /api/event only, like RA1.

// The occasion's colour on its tile, after the approved PDF designs (theme tokens, so both modes work).
const OCCASION_ACCENT = {
  prezent: 'border-apex-yellow text-apex-yellow',
  swieta: 'border-apex-red text-apex-red-text',
  urodziny: 'border-apex-cyan text-apex-cyan-text',
  walentynki: 'border-apex-rose text-apex-rose',
}

function Counter({ id, n, max }) {
  return <span id={id} className={`font-mono text-xs ${n > max ? 'text-apex-red-text' : 'text-apex-muted'}`} data-testid={id}>{n}/{max}</span>
}

const codePoints = (s) => [...(s ?? '')].length

// Refusals create-voucher-order gives only after the code verified (and logged the buyer in).
const AFTER_CODE = new Set([...Object.keys(VOUCHER_ORDER_REFUSALS), 'dpay_unavailable'].filter((c) => c !== 'session_required'))

function Field({ id, label, error, children, right }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between items-baseline gap-3">
        <label htmlFor={id} className={labelCls}>{label}</label>
        {right}
      </div>
      {children}
      {error && <p id={`${id}-error`} className="text-apex-red-text text-sm" data-testid={`${id}-error`}>{error}</p>}
    </div>
  )
}

function Closed({ raw, message }) {
  return (
    <div className="flex flex-col gap-4" data-testid="voucher-closed">
      <p className="text-lg text-apex-text-bright" role="status">{message}</p>
      <Link to={eventPath(raw.slug)} className={secondaryBtn}>Wróć do wydarzenia</Link>
    </div>
  )
}

function VoucherForm({ raw }) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const from = useMemo(() => giftSaleFrom(import.meta.env, sessionStore()), [])
  const [categoryId, setCategoryId] = useState(null)
  const [priceOverride, setPriceOverride] = useState({})
  // The server's validity after a 409 valid_until_changed (the page's day differed: midnight, a clock off).
  const [serverUntil, setServerUntil] = useState(null)
  const m = voucherPageModel(raw, new Date(), { categoryId, from, validUntil: serverUntil })
  const price = priceOverride[m.categoryId] ?? m.price

  const [occasion, setOccasion] = useState('prezent')
  const [dedication, setDedication] = useState('')
  const [giftFrom, setGiftFrom] = useState('')
  const [buyer, setBuyer] = useState({ firstName: '', lastName: '', email: '' })
  const [emailTouched, setEmailTouched] = useState(false)
  const [serviceAccepted, setServiceAccepted] = useState(false)
  const [forfeitAccepted, setForfeitAccepted] = useState(false)
  const [honeypot, setHoneypot] = useState('')
  const [fields, setFields] = useState({})
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState('form')
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState(null)
  const [sentTo, setSentTo] = useState(null)
  const [resent, setResent] = useState(false)
  // The address a code already verified here: the session it opened may not be in the auth cache yet.
  const [verifiedEmail, setVerifiedEmail] = useState(null)

  // The forfeit tick is for one date: a new date (midnight passed, the server's answer) needs a new tick.
  useEffect(() => { setForfeitAccepted(false) }, [m.validUntilLabel])

  // The session's address fills the e-mail until the person types their own.
  useEffect(() => {
    if (user?.email && !emailTouched) setBuyer((b) => ({ ...b, email: user.email }))
  }, [user?.email, emailTouched])

  if (!m.open) return <Closed raw={raw} message={m.message} />

  const email = buyer.email.trim().toLowerCase()
  const sessionHolds = (user?.email && user.email.toLowerCase() === email) || verifiedEmail === email

  function check() {
    const gift = validateGift({ occasion, dedication, from: giftFrom })
    const who = validateVoucherBuyer(buyer)
    const errs = { ...(gift.fields ?? {}), ...(who.fields ?? {}) }
    if (!serviceAccepted || !forfeitAccepted) errs.acceptances = 'Zaznacz wymagane zgody.'
    setFields(errs)
    if (Object.keys(errs).length) {
      setMessage(errs.acceptances && Object.keys(errs).length === 1 ? errs.acceptances : 'Popraw zaznaczone pola.')
      return false
    }
    return true
  }

  function settled() {
    // create-voucher-order may have set the session cookie: drop what the browser cached about the previous visitor.
    clearAuthCache()
    clearFavoritesCache()
    clearNotificationsCache()
  }

  async function pay(withCode = null) {
    setBusy(true)
    setMessage(null)
    try {
      const r = await callFunction('create-voucher-order', voucherOrderBody({
        slug: raw.slug, categoryId: m.categoryId, occasion, dedication, from: giftFrom, buyer,
        price, validUntil: m.validUntil, code: withCode,
      }))
      settled()
      if (r.data?.redirectUrl) {
        // Back from dpay lands on the order, not on this form.
        window.history.replaceState(null, '', orderPath(r.data.orderId))
        window.location.assign(r.data.redirectUrl)
        return
      }
      navigate(orderPath(r.data.orderId), { replace: true })
    } catch (err) {
      setBusy(false)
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
      const f = voucherFailure(err, { onCode: step === 'code' })
      if (f.price != null) setPriceOverride((p) => ({ ...p, [m.categoryId]: f.price }))
      if (f.validUntil) setServerUntil(f.validUntil)
      if (f.step === 'code') {
        if (step !== 'code') await startCode()
        setCodeError(f.message)
        return
      }
      setStep('form')
      setFields(f.fields)
      setMessage(f.message)
    }
  }

  async function startCode() {
    setBusy(true)
    setMessage(null)
    try {
      await requestCode(email, honeypot, voucherPath(raw.slug))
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
    if (busy || !check()) return
    if (sessionHolds) await pay()
    else await startCode()
  }

  if (step === 'code') {
    return (
      <CodeStep email={sentTo} code={code} onCode={setCode} error={codeError} busy={busy} submitLabel="Zapłać"
        resent={resent}
        onSubmit={(e) => { e.preventDefault(); if (!busy) pay(code) }}
        onResend={async () => {
          try { await requestCode(sentTo, honeypot, voucherPath(raw.slug)); setResent(true); setCodeError(null) } catch (err) { setCodeError(err.message) }
        }}
        onChangeAddress={() => { setStep('form'); setCodeError(null) }} />
    )
  }

  const err = (k) => fields[k]
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6" data-testid="voucher-form">
      <div className="absolute -left-[9999px]" aria-hidden="true">
        <input type="text" name="website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
      </div>

      <Field id="gv-competition" label="Konkurencja">
        <select id="gv-competition" className={inputCls} value={m.categoryId}
          onChange={(e) => { setCategoryId(e.target.value); setMessage(null) }}>
          {m.competitions.map((c) => <option key={c.categoryId} value={c.categoryId}>{c.name} · {c.priceLabel}</option>)}
        </select>
      </Field>

      <fieldset className="flex flex-col gap-2" data-testid="gv-occasions">
        <legend className={`${labelCls} mb-2`}>Okazja</legend>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {GIFT_OCCASIONS.map((o) => {
            const on = occasion === o
            return (
              <label key={o} className={`min-h-12 flex items-center justify-center px-3 border-2 cursor-pointer font-display font-extrabold text-lg uppercase whitespace-nowrap transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-apex-yellow ${on
                ? `${OCCASION_ACCENT[o]} bg-apex-surface-2`
                : 'border-apex-border-mid text-apex-text hover:border-apex-border-bright'}`}>
                <input type="radio" name="gv-occasion" value={o} checked={on} onChange={() => setOccasion(o)} className="sr-only" />
                {GIFT_OCCASION_LABELS[o]}
              </label>
            )
          })}
        </div>
        {err('occasion') && <p className="text-apex-red-text text-sm">{err('occasion')}</p>}
      </fieldset>

      <Field id="gv-dedication" label="Dedykacja (opcjonalnie)" error={err('dedication')}
        right={<Counter id="gv-dedication-count" n={codePoints(dedication)} max={GIFT_DEDICATION_MAX} />}>
        <input id="gv-dedication" className={inputCls} value={dedication} maxLength={GIFT_DEDICATION_MAX * 2}
          placeholder="np. Żeby w nowym sezonie biegła po swoje!" aria-describedby="gv-dedication-count"
          onChange={(e) => setDedication(e.target.value.replace(/[\r\n]+/g, ' '))} />
      </Field>

      <Field id="gv-from" label="Od kogo (opcjonalnie)" error={err('from')}
        right={<Counter id="gv-from-count" n={codePoints(giftFrom)} max={GIFT_FROM_MAX} />}>
        <input id="gv-from" className={inputCls} value={giftFrom} maxLength={GIFT_FROM_MAX * 2} aria-describedby="gv-from-count"
          onChange={(e) => setGiftFrom(e.target.value.replace(/[\r\n]+/g, ' '))} />
      </Field>

      <div className="flex flex-col gap-4">
        <span className={labelCls}>Kupujący</span>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field id="gv-first" label="Imię" error={err('firstName')}>
            <input id="gv-first" className={inputCls} autoComplete="given-name" value={buyer.firstName}
              onChange={(e) => setBuyer((b) => ({ ...b, firstName: e.target.value }))} />
          </Field>
          <Field id="gv-last" label="Nazwisko" error={err('lastName')}>
            <input id="gv-last" className={inputCls} autoComplete="family-name" value={buyer.lastName}
              onChange={(e) => setBuyer((b) => ({ ...b, lastName: e.target.value }))} />
          </Field>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="gv-email" className={labelCls}>E-mail</label>
          <EmailInput id="gv-email" value={buyer.email} error={err('email')} autoComplete="email"
            onChange={(v) => { setEmailTouched(true); setBuyer((b) => ({ ...b, email: v })) }} />
          <span className="text-sm text-apex-muted">Tu wyślemy potwierdzenie zakupu.</span>
        </div>
      </div>

      <div className="border border-apex-border bg-apex-surface px-4 py-3.5 flex flex-col gap-2" data-testid="gv-summary">
        <div className="flex justify-between items-baseline gap-3">
          <span className="text-base text-apex-text-bright">Voucher na start</span>
          <span className="font-mono text-2xl text-apex-text-bright whitespace-nowrap" data-testid="gv-price">{formatPln(price)}</span>
        </div>
        <span className="font-mono text-sm uppercase text-apex-text whitespace-nowrap" data-testid="gv-valid-until">Ważny do {m.validUntilLabel}</span>
        <span className="text-sm text-apex-muted">Płacisz organizatorowi cenę zapisu. Obdarowany zapisuje się sam, wpisując kod z vouchera.</span>
      </div>

      <fieldset className="flex flex-col gap-3" data-testid="gv-acceptances">
        <legend className={`${labelCls} mb-3`}>Zgody</legend>
        <label className="flex gap-3 items-start font-sans text-[15px] leading-snug text-apex-text cursor-pointer">
          <input type="checkbox" className="mt-0.5 w-5 h-5 shrink-0 accent-apex-yellow rounded-none" checked={serviceAccepted}
            onChange={(e) => { setServiceAccepted(e.target.checked); setMessage(null) }} />
          <span><span className="text-apex-red" aria-hidden="true">*</span> Akceptuję <a href="/regulamin" target="_blank" rel="noopener noreferrer" className={linkCls}>regulamin serwisu LESZY.RUN</a>.</span>
        </label>
        <label className="flex gap-3 items-start font-sans text-[15px] leading-snug text-apex-text cursor-pointer">
          <input type="checkbox" className="mt-0.5 w-5 h-5 shrink-0 accent-apex-yellow rounded-none" checked={forfeitAccepted}
            onChange={(e) => { setForfeitAccepted(e.target.checked); setMessage(null) }} data-testid="gv-forfeit" />
          <span><span className="text-apex-red" aria-hidden="true">*</span> {m.forfeit}</span>
        </label>
        {err('acceptances') && <p className="text-apex-red-text text-sm">{err('acceptances')}</p>}
      </fieldset>

      {message && <p className="text-apex-red-text text-base" role="alert" data-testid="gv-message">{message}</p>}
      <button type="submit" disabled={busy} className={primaryBtn} data-testid="gv-pay">
        {busy ? 'Chwileczkę…' : 'Zapłać'}
      </button>
    </form>
  )
}

function Seo({ raw }) {
  useSeo({
    title: `Voucher w prezencie — ${raw.name}`,
    path: voucherPath(raw.slug),
    // A link-only event stays out of search here too.
    noindex: isUnlistedRegistration(raw),
    description: `Kup voucher na start w zawodach ${raw.name} w prezencie: wybierz konkurencję i okazję, dodaj dedykację.`,
  })
  return null
}

export default function Voucher() {
  const { slug } = useParams()
  return (
    <RegistrationShell slug={slug}>
      {(raw) => (
        <>
          <Seo raw={raw} />
          <div className="flex flex-col gap-5" data-testid="voucher-page">
            <PageTop back={{ to: eventPath(raw.slug), label: 'Wróć' }} right={raw.name} />
            <h1 className="font-display font-extrabold text-[38px] leading-none uppercase text-apex-text-bright">Voucher w prezencie</h1>
            <VoucherForm raw={raw} />
          </div>
        </>
      )}
    </RegistrationShell>
  )
}
