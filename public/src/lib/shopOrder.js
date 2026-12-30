// An extras shop order after it was made, as pure functions: its page (ShopOrder.jsx) and its row in „Moje
// zapisy” render them, the unit tests check them. A purchase is no entry, so no sentence here speaks of
// one. Imports by relative path so node --test loads it.
import { PICKUP_ASK } from '../../../supabase/functions/_shared/registration/shop.js'
import { handoutUnits } from '../../../supabase/functions/_shared/registration/extrasList.js'
import { warsawDateTime } from '../../../supabase/functions/_shared/registration/dates.js'
import { formatPln } from '../../../supabase/functions/_shared/registration/money.js'
import { payLinkOpen } from './checkout.js'
import { refundState } from './orderOutcome.js'
import { nameWith, pickupView } from './shopPage.js'

/** order-status's (or my-registrations') items; `left` is the club's hand-out list's own count, `gone`: the
 * price came back in full; `withdrawnLabel`: when the buyer withdrew from it; `withdrawable`: they still can. */
export const shopOrderItems = (items) => items.map((i) => {
  const left = handoutUnits(i)
  return {
    lineId: i.lineId, label: nameWith(i.name, i.variant), qty: i.qty, left, gone: left === 0,
    amountLabel: formatPln(i.amount), refundedLabel: i.refunded > 0 ? formatPln(i.refunded) : null,
    withdrawnLabel: warsawDateTime(i.withdrawnAt), withdrawable: left > 0 && !i.withdrawnAt,
  }
})

/** The products „Odstąp od umowy tutaj” offers. */
export const withdrawalItems = (items) => shopOrderItems(items).filter((i) => i.withdrawable)

/** Every product was withdrawn from or refunded: the buyer has nothing to collect. */
const nothingToCollect = (items) => !withdrawalItems(items).length

/**
 * What the order's page shows (a pending order past its deadline is the page's own to tell: usePayOrder's
 * `closed`). `refunded` (grosze) adds up the products: order-status's amounts.refunded also counts a second payment given back,
 * after which everything still waits for pickup.
 * 'withdrawn': nothing is left to collect, and not all of the money is back yet.
 * @returns {{ state: 'pending'|'paid'|'withdrawn'|'refunded'|'expired'|'cancelled', refunded: number }}
 */
export function shopOrderState(order) {
  const refunded = order.shop.items.reduce((n, i) => n + i.refunded, 0)
  if (order.status === 'paid') {
    const state = refundState(order.total, refunded) === 'full' ? 'refunded' : nothingToCollect(order.shop.items) ? 'withdrawn' : 'paid'
    return { state, refunded }
  }
  return { state: order.status, refunded }
}

/** The pickup as the page words it, or null when the club has none now: an old place is never shown as valid. */
export const orderPickup = ({ pickup, pickupRemoved }) => (pickup && !pickupRemoved ? pickupView(pickup) : null)

// A payment came and could not be accepted (registration_confirm_shop's reasons).
const TOO_LATE = {
  stock: 'Płatność dotarła po terminie, a zamówionych sztuk już zabrakło.',
  closed: 'Płatność dotarła po terminie, gdy sprzedaż tych produktów była już zakończona.',
  unavailable: 'Płatność dotarła po terminie, gdy sklepik nie sprzedawał już tych produktów.',
}
const CANCELLED = {
  organizer_cancelled: 'Organizator anulował to zamówienie.',
  buyer_cancelled: 'Zamówienie anulowano na Twoją prośbę.',
}
const RETURNING = 'Zwracamy ją w całości.'
const UNCLEAR = 'Zwrot nie jest jeszcze potwierdzony. Zapytaj o niego organizatora.'
const own = (texts, key) => (Object.hasOwn(texts, key ?? '') ? texts[key] : null)

/**
 * Why an expired or cancelled order ended, and what happened with the money: order-status's latePayment.
 * „Nie odnotowaliśmy wpłaty.” only for 'none', and never that nothing was paid: a payment may not have
 * reached us yet. An answer that is missing or not known promises nothing.
 */
export function shopEndedText({ status, cancelledReason, latePayment }) {
  const reason = status === 'cancelled' ? cancelledReason : null
  const why = status === 'expired' ? '' : `${own(CANCELLED, reason) ?? 'To zamówienie nie jest już ważne.'} `
  const refund = latePayment === 'returning' ? RETURNING : UNCLEAR
  const tooLate = own(TOO_LATE, reason)
  if (tooLate) return `${tooLate} ${refund}`
  if (latePayment === 'none') return `${why}Nie odnotowaliśmy wpłaty.`
  if (latePayment === 'returning' || latePayment === 'unclear') {
    return `${why}Płatność dotarła ${status === 'expired' ? 'po terminie' : 'później'}. ${refund}`
  }
  return `${why}Nie udało się sprawdzić, czy wpłata dotarła. Zapytaj o nią organizatora.`
}

/** Whether the ended order's page names the club's contact: it cancelled, or the money is a question for it. */
export const endedAsksClub = ({ cancelledReason, latePayment }) =>
  cancelledReason === 'organizer_cancelled' || !['none', 'returning'].includes(latePayment)

const payable = (p, now) => p.status === 'pending' && payLinkOpen(p.expiresAt, now)

/** A row of „Zakupy ze sklepiku” from one of my-registrations' purchases. */
export const purchaseRow = (p, now = new Date()) => ({
  items: shopOrderItems(p.items),
  payable: payable(p, now),
  // The way to the order's page, where it is paid. With no pickup now there is no payment.
  action: payable(p, now) && !p.pickupRemoved ? 'Zapłać' : 'Zamówienie',
  pickup: p.status === 'refunded' ? null
    : p.status !== 'pending' && nothingToCollect(p.items) ? 'Odstąpienie od umowy złożone.'
    : p.pickup && !p.pickupRemoved ? `Odbiór na miejscu: ${p.pickup.place}` : PICKUP_ASK,
})
