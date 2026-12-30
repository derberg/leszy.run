// An extras shop order after it was made, as pure functions: its page (ShopOrder.jsx) and its row in „Moje
// zapisy” render them, the unit tests check them. A purchase is no entry, so no sentence here speaks of
// one. Imports by relative path so node --test loads it.
import { PICKUP_ASK } from '../../../supabase/functions/_shared/registration/shop.js'
import { handoutUnits } from '../../../supabase/functions/_shared/registration/extrasList.js'
import { formatPln } from '../../../supabase/functions/_shared/registration/money.js'
import { payLinkOpen } from './checkout.js'
import { refundState } from './orderOutcome.js'
import { nameWith, pickupView } from './shopPage.js'

/** order-status's (or my-registrations') items; `left` is the club's hand-out list's own count, `gone`: nothing left to collect. */
export const shopOrderItems = (items) => items.map((i) => {
  const left = handoutUnits(i)
  return {
    lineId: i.lineId, label: nameWith(i.name, i.variant), qty: i.qty, left, gone: left === 0,
    amountLabel: formatPln(i.amount), refundedLabel: i.refunded > 0 ? formatPln(i.refunded) : null,
  }
})

/**
 * What the order's page shows. `timeup`: unpaid past its deadline, before the expiry job ran. `refunded`
 * (grosze) adds up the products: order-status's amounts.refunded also counts a second payment given back,
 * after which everything still waits for pickup.
 * @returns {{ state: 'pending'|'timeup'|'paid'|'refunded'|'expired'|'cancelled', refunded: number }}
 */
export function shopOrderState(order, now = new Date()) {
  const refunded = order.shop.items.reduce((n, i) => n + i.refunded, 0)
  if (order.status === 'pending') return { state: payLinkOpen(order.expiresAt, now) ? 'pending' : 'timeup', refunded }
  if (order.status === 'paid') return { state: refundState(order.total, refunded) === 'full' ? 'refunded' : 'paid', refunded }
  return { state: order.status, refunded }
}

/** The pickup as the page words it, or null when the club has none now: an old place is never shown as valid. */
export const orderPickup = ({ pickup, pickupRemoved }) => (pickup && !pickupRemoved ? pickupView(pickup) : null)

const NOTHING_PAID = 'Nic nie zapłacono.'
// A payment came and could not be accepted (registration_confirm_shop's reasons).
const TOO_LATE = {
  stock: 'Płatność dotarła po terminie, a zamówionych sztuk już zabrakło. Zwracamy ją w całości.',
  closed: 'Płatność dotarła po terminie, gdy sprzedaż tych produktów była już zakończona. Zwracamy ją w całości.',
  unavailable: 'Płatność dotarła po terminie, gdy sklepik nie sprzedawał już tych produktów. Zwracamy ją w całości.',
}
const CANCELLED = {
  organizer: 'Organizator anulował to zamówienie.',
  buyer_cancelled: 'Zamówienie anulowano na Twoją prośbę.',
}

/** Why an expired or cancelled order ended, and what happened with the money. */
export function shopEndedText({ status, cancelledReason, lateRefund }) {
  if (status === 'expired') return lateRefund ? 'Płatność dotarła po terminie. Zwracamy ją w całości.' : NOTHING_PAID
  if (Object.hasOwn(TOO_LATE, cancelledReason ?? '')) return TOO_LATE[cancelledReason]
  const why = Object.hasOwn(CANCELLED, cancelledReason ?? '') ? CANCELLED[cancelledReason] : 'To zamówienie nie jest już ważne.'
  return `${why} ${lateRefund ? 'Płatność dotarła później. Zwracamy ją w całości.' : NOTHING_PAID}`
}

/** A row of „Zakupy ze sklepiku” from one of my-registrations' purchases. */
export const purchaseRow = (p, now = new Date()) => ({
  items: shopOrderItems(p.items),
  payable: p.status === 'pending' && payLinkOpen(p.expiresAt, now),
  pickup: p.status === 'refunded' ? null
    : p.pickup && !p.pickupRemoved ? `Odbiór na miejscu: ${p.pickup.place}` : PICKUP_ASK,
})
