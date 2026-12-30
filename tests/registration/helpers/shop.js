// Extras shop fixtures for the LOCAL stack: a race with a pickup place, products on sale in the shop, a
// shop order through create_shop_order as service_role (the way create-shop-order calls it), a paid
// one, and the stock invariant every shop test runs in afterEach.
import { createPublishedPaidEvent } from './registrationFixtures.js'
import { makeExtra } from './cart.js'
import { attemptFor, confirmOk, db, one, profileFor, rows, rpc, runnerEmail } from './orders.js'
import { dpayMode, payMock } from './dpayControl.js'
import { nodeDpay } from './organizerRefund.js'
import { registerTransaction } from '../../../supabase/functions/_shared/dpay.js'
import { PICKUP_TEXT_VERSION } from '../../../supabase/functions/_shared/registration/shop.js'
import { SERVICE_REGULAMIN_VERSION } from '../../../supabase/functions/_shared/registration/giftVouchers.js'

const PRODUCER = {
  producer_name: 'Szwalnia Sp. z o.o.', producer_address: 'ul. Krawiecka 1, 44-100 Gliwice', producer_email: 'gpsr@szwalnia.example',
}
const DAY_MS = 86_400_000
const isoDay = (days) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10)

/** A published paid event with a race office, so the shop can sell. Options as createPublishedPaidEvent. */
export function shopEvent(owner, opts = {}) {
  return createPublishedPaidEvent(owner, {
    office: { sameAsEvent: true, hours: [{ date: isoDay(29), from: '17:00', to: '20:00' }] }, ...opts,
  })
}

export async function setExtra(extraId, values) {
  const { error } = await db().from('extras').update(values).eq('id', extraId)
  if (error) throw error
}

/** makeExtra, sold in the shop too → { extra, variants }. */
export async function makeProduct(event, opts = {}) {
  const made = await makeExtra(event, opts)
  await setExtra(made.extra.id, { shop_enabled: true, ...PRODUCER })
  return made
}

/** The pickup as the page shows it (registration_raw's shopPickup). */
export async function shownPickup(eventId) {
  const { data, error } = await rpc('registration_raw', { p_event_id: eventId })
  if (error) throw error
  return data.shopPickup
}

/** Σ price × qty of [{ variantId, qty }] at the prices stored now. */
async function cartTotal(items) {
  let total = 0
  for (const { variantId, qty } of items) {
    const variant = await one('extra_variants', { id: variantId })
    total += (await one('extras', { id: variant.extra_id })).price * qty
  }
  return total
}

/** create_shop_order's p_meta as create-shop-order sends it; `over` replaces any key. */
export async function shopMeta(eventId, over = {}) {
  return {
    buyerName: 'Ola Leśna', ip: '203.0.113.9', userAgent: 'test', serviceRegulaminVersion: SERVICE_REGULAMIN_VERSION,
    pickupVersion: PICKUP_TEXT_VERSION, ...('shownPickup' in over ? {} : { shownPickup: await shownPickup(eventId) }), ...over,
  }
}

/** create_shop_order's arguments, ready for rpc(). The buyer is the profile of `email`, or `profileId`. */
export async function shopArgs(event, { items, email = runnerEmail('shop'), sendEmail = email, profileId, displayedTotal, meta = {} }) {
  return {
    p_profile_id: profileId === undefined ? await profileFor(email) : profileId,
    p_buyer_email: sendEmail,
    p_event_id: event.eventId,
    p_items: items,
    p_displayed_total: displayedTotal ?? await cartTotal(items),
    p_meta: await shopMeta(event.eventId, meta),
  }
}

/** create_shop_order → the raw RPC result ({ data, error }). */
export const createShopOrder = async (event, opts) => rpc('create_shop_order', await shopArgs(event, opts))

/** create_shop_order that must succeed → { orderId, total, expiresAt }. */
export async function buyShop(event, opts) {
  const r = await createShopOrder(event, opts)
  if (r.error) throw new Error(`create_shop_order: ${r.error.message}`)
  return r.data
}

/** A shop order with a dpay attempt → { orderId, total, expiresAt, txn }. */
export async function shopWithAttempt(event, opts) {
  const order = await buyShop(event, opts)
  return { ...order, txn: (await attemptFor(order.orderId, order.total)).txn }
}

/** A paid shop order → { orderId, total, txn }. No e-mail: the settle path is not run. */
export async function paidShop(event, opts) {
  const order = await shopWithAttempt(event, opts)
  const r = await confirmOk(order.orderId, order.txn, order.total)
  if (r.outcome !== 'shop_paid') throw new Error(`paidShop: ${r.outcome}`)
  return order
}

/** paidShop through a transaction the dpay mock holds as paid, so organizer-refund can refund it there. */
export async function paidShopAtDpay(event, opts) {
  const order = await buyShop(event, opts)
  const { transactionId: txn } = await registerTransaction(nodeDpay(), { orderId: order.orderId, grosze: order.total })
  await attemptFor(order.orderId, order.total, txn)
  await dpayMode({ dropIpn: true })
  await payMock(txn, 'paid')
  await dpayMode({ dropIpn: false })
  const r = await confirmOk(order.orderId, txn, order.total)
  if (r.outcome !== 'shop_paid') throw new Error(`paidShopAtDpay: ${r.outcome}`)
  return { ...order, txn }
}

/** The order's pickup ticks, oldest first. */
export const pickupTicks = async (orderId) => (await rows('order_acceptances', { order_id: orderId, kind: 'pickup_only' }))
  .sort((a, b) => a.accepted_at.localeCompare(b.accepted_at))

/** add_payment_attempt's p_tick as pay-order sends it, for the pickup shown now unless `shownPickup` is given. */
export const retick = async (eventId, over = {}) => ({
  shownPickup: 'shownPickup' in over ? over.shownPickup : await shownPickup(eventId),
  textVersion: PICKUP_TEXT_VERSION, ip: '203.0.113.77', userAgent: 'second browser', ...over,
})

/** Moves the order's expiry `minutes` into the past. */
export async function expiredFor(orderId, minutes) {
  const { error } = await db().from('orders')
    .update({ expires_at: new Date(Date.now() - minutes * 60_000).toISOString() }).eq('id', orderId)
  if (error) throw error
}

export const soldOf = async (variantId) => (await one('extra_variants', { id: variantId })).sold

/** Throws with both numbers when a variant's `sold` is not the qty on its pending and paid orders. */
export async function assertStockInvariant(variantId) {
  const v = await one('extra_variants', { id: variantId })
  let held = 0
  for (const l of await rows('order_lines', { extra_variant_id: variantId })) {
    if (['pending', 'paid'].includes((await one('orders', { id: l.order_id })).status)) held += l.qty
  }
  if (v.sold !== held || v.sold > v.stock) {
    throw new Error(`Stock invariant broken for ${variantId}: sold ${v.sold}, on live orders ${held}, stock ${v.stock}`)
  }
}
