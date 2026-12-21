import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { clearAuthCache } from '../../hooks/useAuth.js'
import { clearFavoritesCache } from '../../hooks/useFavorites.js'
import { clearNotificationsCache } from '../../hooks/useNotifications.js'
import { forgetPublicRegistrationEvent } from '../../hooks/usePublicRegistrationEvent.js'
import { callFunction } from '../../lib/auth.js'
import { releaseLeaveGuard } from '../../lib/leaveGuard.js'
import { backToForm, listPricesFrom, newOrderPayable, PAYING_CLOSED_TEXT, PAYING_CLOSES_BEFORE_MS, repriceCart } from '../../lib/checkout.js'
import { checkoutCart, donationOf, extraLineLabel } from '../../lib/cartModel.js'
import { formatPln } from '@registration/money.js'
import PageTop from '../../components/registration/PageTop.jsx'
import MetaLine from '../../components/registration/MetaLine.jsx'
import DonationChips from '../../components/registration/DonationChips.jsx'
import { primaryBtn, sectionCls } from '../../components/registration/ui.js'
import { forgetKod } from '../../lib/giftVoucherPage.js'

// RA4 (paid events): one line per person (name, competition · group, that competition's
// price) and „Razem”. „Zapłać” calls create-order with register-free's body plus
// the total shown here (the server only compares it with its own), then hands
// the browser to dpay. The amounts are money.js's,
// the same module the server uses. The person reaches it with their own
// session (the code step opened it), so no code is sent here.
//
// Before leaving for dpay the current history entry becomes the order page, so
// Back from dpay lands on /zamowienie/<id> (pending, with „Zapłać”), never on
// this step frozen at „Chwileczkę…” or on an empty form. A page restored from
// the back/forward cache reloads, which then shows that order page.
// A new paid order stops one hour before closes_at (plan ruling 7), as
// create_order does: „Zapłać” is off from then, with the server's wording.
// A price_changed answer re-prices every line from the server's per-person prices
// (repriceLines), never a new total beside stale lines; one the lines cannot be priced
// from starts again from a fresh event page; the new prices go back to the form too
// (`onRepriced`), so „Wróć” then „Dalej” does not show the old ones again. A refusal about a
// person (their card's `index`, the generic group refusal, no session, or a full competition
// an added card is in) goes back to the form, which routes it to the card (backToForm,
// groupFailure). A full competition only card 1 is in stays Plan 3's RA4 message: the form
// cannot change card 1's competition.
//
// RB3 is this page with `team`: one fee line, the squad numbered above it, „Zapłać” calling
// register-team (`endpoint`). A paid team's answer always carries a redirect; a 2xx with no
// `data` is the honeypot's, which is answered as if nothing happened (D5-26, D5-27).
//
// Plan 7 (task 8a): a line may carry a code (`voucher`, shown as „60,00 zł − 15% (KOD) = 51,00 zł”)
// and the person's extras („Koszulka · M · 45,00 zł”); a charity event with donations on adds the
// chips (`donation`). The amounts are cartAmounts' (checkoutCart), and with extras or a donation
// „Opłaty startowe”, „Dodatki” and „Darowizna na cel” stand above „Razem”. Nothing is payable to
// LESZY.RUN (2026-10-31). A free event whose total stays 0 registers through `onRegisterFree`
// (register-free) instead. A refused code or extra goes back to that person's card; a refused
// donation stays here, under the chips.

export const orderPath = (orderId) => `/zamowienie/${orderId}`

const row = 'flex justify-between gap-2.5 py-2 border-b border-apex-border text-base'

/**
 * @param {{ raw: object, open: boolean,
 *   lines: Array<{ key, categoryId, name, competitionName, ageGroupLabel, priceGrosze, voucher?, extras? }>,
 *   body: object (groupDraft's toRequest, without a code), addedCategoryIds: string[],
 *   onBack: () => void, onFailure: (err: Error) => void,
 *   onRepriced: (byCategory: Record<string, number>) => void, endpoint?: string, stepLabel?: string,
 *   team?: { name: string, members: Array<{ key, name, detail, extras? }> },
 *   donation?: { goal: string|null, percent?: number|null }|null, onRegisterFree?: (() => Promise<void>)|null }} p
 * A line's `priceGrosze` is its list price, `voucher` { code, percent } and `extras`
 * [{ name, variantLabel, price, qty }] (cartModel's pickedExtras).
 */
export default function Podsumowanie({
  raw, open, lines: formLines, body, addedCategoryIds = [], onBack, onFailure, onRepriced, endpoint = 'create-order', stepLabel = 'KROK 2/3', team = null,
  donation = null, onRegisterFree = null, welcome = null,
}) {
  const navigate = useNavigate()
  // The lines as the server last priced them: the form's, until a price_changed re-prices them.
  const [lines, setLines] = useState(formLines)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const [chip, setChip] = useState('none')
  const [other, setOther] = useState('')
  const [donationError, setDonationError] = useState(null)
  const [, tick] = useState(0)
  const payable = newOrderPayable(raw.closesAt)
  const given = donation ? donationOf(chip, other) : { ok: true, grosze: 0 }
  const cart = checkoutCart(lines, given.ok ? given.grosze : 0)
  const free = onRegisterFree != null && cart.total === 0
  const m = {
    totalLabel: formatPln(cart.total),
    displayedTotal: cart.total,
    payDisabled: busy || !open || (!payable && !free) || !given.ok,
  }
  const shownDonationError = donationError ?? (chip === 'other' && other.trim() !== '' && !given.ok ? given.error : null)
  const itemized = cart.extrasTotal > 0 || cart.donation > 0

  // The form above it was scrolled to its end: the summary starts at its top.
  useEffect(() => { window.scrollTo(0, 0) }, [])

  // A page left open into the last hour turns „Zapłać” off when it starts.
  useEffect(() => {
    const until = Date.parse(raw.closesAt ?? '') - PAYING_CLOSES_BEFORE_MS - Date.now()
    if (!(until > 0) || until > 2 ** 31 - 1) return undefined
    const t = setTimeout(() => tick((n) => n + 1), until + 50)
    return () => clearTimeout(t)
  }, [raw.closesAt])

  // Restored from the back/forward cache after leaving for dpay: the address is
  // already the order page, so load it.
  useEffect(() => {
    const onShow = (e) => { if (e.persisted) window.location.reload() }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  function settled() {
    // create-order set the session cookie: drop whatever the browser cached about the previous visitor.
    clearAuthCache()
    clearFavoritesCache()
    clearNotificationsCache()
    forgetPublicRegistrationEvent(raw.slug)
  }

  async function pay() {
    if (m.payDisabled) return
    setBusy(true)
    setMessage(null)
    setDonationError(null)
    if (free) {
      // register-free: the form handles its answer (Zapis.jsx's register), success and refusal alike.
      await onRegisterFree()
      return
    }
    try {
      const r = await callFunction(endpoint, {
        ...body,
        ...(donation ? { donation: cart.donation } : {}),
        displayedTotal: m.displayedTotal,
      })
      settled()
      // The order took the tab's `?kod=` code (a redemption): the next visit does not bring it back.
      forgetKod(raw.slug)
      if (r.data?.redirectUrl) {
        // Back from dpay must land on the order, not on this step (React Router does not
        // see replaceState, and this page is left at once).
        window.history.replaceState(null, '', orderPath(r.data.orderId))
        // The group form's leave guard must not hold up the payment (Zapis.jsx).
        releaseLeaveGuard()
        window.location.assign(r.data.redirectUrl)
        return
      }
      navigate(r.data ? orderPath(r.data.orderId) : `/events/${raw.slug}`, { replace: true })
    } catch (err) {
      setBusy(false)
      if (err.code === 'pending_order' && err.orderId) {
        settled()
        navigate(orderPath(err.orderId), { replace: true })
        return
      }
      // dpay refused the payment: the order is kept, and its page pays it.
      if (err.code === 'dpay_unavailable' && err.orderId) {
        settled()
        releaseLeaveGuard()
        navigate(orderPath(err.orderId), { replace: true, state: { payError: err.message } })
        return
      }
      if (err.field === 'donation') {
        setDonationError(err.message)
        return
      }
      if (err.code === 'price_changed') {
        const repriced = repriceCart(lines, err.amounts, { extrasTotal: cart.extrasTotal, donation: cart.donation })
        if (repriced) {
          setLines(repriced)
          // A line whose card holds a code is never fed back as a list price (N-1).
          onRepriced?.(listPricesFrom(lines, repriced))
          setMessage(err.message)
          return
        }
        // The server could not say the new price: start again from a fresh event page.
        forgetPublicRegistrationEvent(raw.slug)
        releaseLeaveGuard()
        window.location.assign(`/events/${raw.slug}`)
        return
      }
      if (backToForm(err, addedCategoryIds, { team: team != null })) {
        onFailure(err)
        return
      }
      setMessage(err.status == null ? 'Nie udało się połączyć. Spróbuj ponownie.' : err.message)
    }
  }

  return (
    <div className="flex flex-col gap-[18px]" data-testid="checkout">
      <PageTop back={{ label: 'Wróć', onClick: onBack }} right={stepLabel} />
      <h1 className="font-display font-extrabold text-[32px] leading-none uppercase text-apex-text-bright">{team ? 'Jedna opłata za drużynę' : 'Podsumowanie'}</h1>
      {welcome && (
        <p className="text-base leading-snug border-l-2 border-apex-yellow pl-3" data-testid="welcome-back" role="status">{welcome}</p>
      )}
      {team && (
        <div className="flex flex-col gap-2">
          <span className={sectionCls}><span className="[overflow-wrap:anywhere]">{team.name}</span></span>
          <ol className="flex flex-col">
            {team.members.map((m, i) => (
              <li key={m.key} className="flex gap-3 py-1.5" data-testid="team-member">
                <span className="font-mono text-apex-muted">{i + 1}.</span>
                <span className="min-w-0">
                  <span className="block text-apex-text-bright text-[17px] [overflow-wrap:anywhere]">{m.name}</span>
                  <MetaLine parts={[m.detail]} />
                  {(m.extras ?? []).map((x) => (
                    <span key={x.variantId ?? x.name} className="block text-[15px] text-apex-text [overflow-wrap:anywhere]" data-testid="checkout-extra">
                      {extraLineLabel(x)}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div>
        {lines.map((l, i) => (
          <div key={l.key} className="py-2 border-b border-apex-border flex flex-col gap-1" data-testid="checkout-line">
            <div className="flex justify-between gap-2.5 text-base">
              <span className="min-w-0">
                <span className="block text-apex-text-bright text-[17px]">{l.name}</span>
                <MetaLine parts={[l.competitionName, l.ageGroupLabel]} />
              </span>
              <span className="font-mono text-apex-text-bright whitespace-nowrap" data-testid="checkout-line-price">{formatPln(cart.lines[i].price)}</span>
            </div>
            {cart.voucherLabels[i] && (
              <span className="font-mono text-sm text-apex-yellow [overflow-wrap:anywhere]" data-testid="checkout-voucher">{cart.voucherLabels[i]}</span>
            )}
            {/* RB3 lists each member's extras under the member, above; the fee line carries them for the amounts. */}
            {!team && (l.extras ?? []).map((x) => (
              <span key={x.variantId ?? x.name} className="text-[15px] text-apex-text [overflow-wrap:anywhere]" data-testid="checkout-extra">
                {extraLineLabel(x)}
              </span>
            ))}
          </div>
        ))}
      </div>
      {donation && (
        <DonationChips goal={donation.goal} percent={donation.percent ?? null} chip={chip} other={other} error={shownDonationError} disabled={busy}
          onChip={(k) => { setChip(k); setDonationError(null) }} onOther={(t) => { setOther(t); setDonationError(null) }} />
      )}
      <div data-testid="checkout-amounts">
        {itemized && (
          <>
            <div className={row} data-testid="amount-entries">
              <span>Opłaty startowe</span><span className="font-mono text-apex-text-bright whitespace-nowrap">{formatPln(cart.entryTotal)}</span>
            </div>
            {cart.extrasTotal > 0 && (
              <div className={row} data-testid="amount-extras">
                <span>Dodatki</span><span className="font-mono text-apex-text-bright whitespace-nowrap">{formatPln(cart.extrasTotal)}</span>
              </div>
            )}
            {cart.donation > 0 && (
              <div className={row} data-testid="amount-donation">
                <span>Dodatkowa darowizna na cel</span><span className="font-mono text-apex-text-bright whitespace-nowrap">{formatPln(cart.donation)}</span>
              </div>
            )}
          </>
        )}
        <div className="flex justify-between gap-2.5 py-2 text-xl font-bold text-apex-text-bright" data-testid="checkout-total">
          <span>Razem</span><span className="font-mono text-apex-yellow whitespace-nowrap">{m.totalLabel}</span>
        </div>
      </div>
      {!open && <p className="text-apex-red text-base">Zapisy są zamknięte.</p>}
      {open && !payable && !free && <p className="text-apex-red text-base" data-testid="paying-closed">{PAYING_CLOSED_TEXT}</p>}
      {message && <p className="text-apex-red text-base" role="alert">{message}</p>}
      <button type="button" onClick={pay} disabled={m.payDisabled} className={primaryBtn} data-testid="pay">
        {busy ? 'Chwileczkę…' : free ? 'Zapisz się' : 'Zapłać'}
      </button>
      {team && <p className="text-base text-apex-text">Skład możesz zmieniać do zamknięcia zapisów.</p>}
      {!free && <p className="text-sm text-apex-muted">
        Płatność obsługuje dpay. Opłaty startowe pobieramy w imieniu i na rzecz organizatora: {raw.club?.legalName || raw.club?.name || 'klubu'}.
      </p>}
    </div>
  )
}
