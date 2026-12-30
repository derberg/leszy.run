// The extras shop's page (/events/<slug>/sklep) and its link on the race page, as pure functions:
// Sklep.jsx and RA1 render them, the unit tests check them. What is on sale, the cart's limits and the
// pickup sentences are the shared rules (_shared/registration/shop.js). Imports by relative path so
// node --test loads it.
import { SHOP_MAX_QTY, pickupTickText, shopProducts } from '../../../supabase/functions/_shared/registration/shop.js'
import { warsawToday } from '../../../supabase/functions/_shared/registration/dates.js'
import { formatPln } from '../../../supabase/functions/_shared/registration/money.js'

export const shopPath = (slug) => `/events/${slug}/sklep`
export const SHOP_LINK = 'Kup koszulkę lub gadżet bez zapisu (odbiór na miejscu)'
export const SHOP_EMPTY = 'W sklepiku nie ma teraz nic do kupienia.'

/** Is there a shop to open? /api/event carries `shopPickup` only while the shop is live and sells something. */
export const shopOpen = (raw, now = new Date()) =>
  Boolean(raw?.shopPickup) && shopProducts(raw.extras, warsawToday(now)).length > 0

/** Is there a piece left to buy? The race page links to the shop only then; the shop itself lists what is sold out. */
export const shopSells = (raw, now = new Date()) =>
  shopOpen(raw, now) && shopProducts(raw.extras, warsawToday(now)).some((x) => (x.variants ?? []).some((v) => v.left > 0))

// ---------------------------------------------------------------- the pickup

const longDay = new Intl.DateTimeFormat('pl-PL', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

/** „sobota, 17 kwietnia 2027, 17:00–20:00 (namiot)”. The day and hours are already Warsaw's. */
export const hoursLabel = ({ date, from, to, note }) =>
  `${longDay.format(new Date(`${date}T12:00:00Z`))}, ${from}–${to}${note ? ` (${note})` : ''}`

/** The pickup as the page words it, the same in the box, beside the total and in the tick. */
export const pickupView = (pickup) => ({
  place: pickup.place, hours: pickup.hours.map(hoursLabel), tick: pickupTickText(pickup),
})

// ---------------------------------------------------------------- the products and the cart

// The cart is { [extraId]: [{ variantId, qty }] }: one row per variant a buyer wants of a product.

const maxOf = (left) => Math.max(0, Math.min(SHOP_MAX_QTY, left))
/** „Koszulka 2027, L”; a product whose only variant repeats its name is named once. */
export const nameWith = (name, label) => (label && label !== name ? `${name}, ${label}` : name)

function productModel(x, picked) {
  const variants = x.variants ?? []
  const inStock = variants.filter((v) => v.left > 0)
  const stored = (picked ?? []).filter((r) => variants.some((v) => v.id === r.variantId))
  const rows = stored.length ? stored : [{ variantId: inStock[0]?.id, qty: 0 }]
  const soldOut = inStock.length === 0
  const single = variants.length === 1
  return {
    id: x.id, name: x.name, price: x.price, priceLabel: formatPln(x.price),
    description: x.description ?? null, imageUrl: x.imageUrl ?? null, producer: x.producer ?? null,
    soldOut, single, singleLabel: single && variants[0].label !== x.name ? variants[0].label : null,
    variants,
    rows: soldOut ? [] : rows.map(({ variantId, qty }) => {
      const v = variants.find((y) => y.id === variantId)
      return {
        variantId, qty, max: maxOf(v.left), label: v.label,
        // The stock went down after the choice.
        problem: qty > 0 && qty > v.left ? (v.left > 0 ? `Zostało tylko ${v.left} szt.` : 'Wyprzedane') : null,
        variants: variants.map((y) => ({
          id: y.id, label: y.label, soldOut: !(y.left > 0), taken: y.id !== variantId && rows.some((r) => r.variantId === y.id),
        })),
      }
    }),
    // Another size of the same product, once every row has pieces.
    canAdd: rows.every((r) => r.qty > 0) && inStock.some((v) => !rows.some((r) => r.variantId === v.id)),
  }
}

/** @param {object} raw /api/event's document; @param {object} picks the cart; @param {Date} now */
export function shopPageModel(raw, picks = {}, now = new Date()) {
  const products = shopProducts(raw.extras, warsawToday(now)).map((x) => productModel(x, picks[x.id]))
  const lines = products.flatMap((p) => p.rows.filter((r) => r.qty > 0).map((r) => ({
    variantId: r.variantId, qty: r.qty, label: nameWith(p.name, r.label), amount: p.price * r.qty, amountLabel: formatPln(p.price * r.qty),
  })))
  return {
    products,
    lines,
    items: lines.map(({ variantId, qty }) => ({ variantId, qty })),
    count: lines.reduce((n, l) => n + l.qty, 0),
    total: lines.reduce((n, l) => n + l.amount, 0),
    problem: products.some((p) => p.rows.some((r) => r.problem)),
    allSoldOut: products.every((p) => p.soldOut),
  }
}

const bare = (rows) => rows.map(({ variantId, qty }) => ({ variantId, qty }))

/** The product's rows with row `i` changed ({ qty } or { variantId }), within the stock and 10 pieces. */
export function changeRow(product, i, patch) {
  return bare(product.rows).map((r, n) => {
    if (n !== i) return r
    const next = { ...r, ...patch }
    const left = product.variants.find((v) => v.id === next.variantId)?.left ?? 0
    return { ...next, qty: Math.max(0, Math.min(next.qty, maxOf(left))) }
  })
}

/** The product's rows and one more: a piece of the first variant left that no row has. */
export function addRow(product) {
  const free = product.variants.find((v) => v.left > 0 && !product.rows.some((r) => r.variantId === v.id))
  return free ? [...bare(product.rows), { variantId: free.id, qty: 1 }] : bare(product.rows)
}

// ---------------------------------------------------------------- the order

const trimmed = (s) => (s ?? '').trim()

/** create-shop-order's request. `pickup` goes back exactly as the server gave it; `total` is only compared. */
export function shopOrderBody({ slug, items, buyer, pickup, total, code }) {
  return {
    slug, items,
    buyer: { firstName: trimmed(buyer?.firstName), lastName: trimmed(buyer?.lastName), email: trimmed(buyer?.email).toLowerCase() },
    serviceRegulamin: true, pickupOnly: true, shownPickup: pickup, displayedTotal: total,
    ...(code ? { code } : {}),
  }
}

// The answer to an order was lost: it may have been made, and then it is paid from „Moje zapisy”.
const LOST = 'Nie udało się połączyć. Zamówienie mogło już powstać. Sprawdź to, zanim spróbujesz ponownie:'

const RELOAD = new Set(['price_changed', 'extra_sold_out', 'extra_unavailable', 'shop_closed'])

/**
 * Where a refusal of create-shop-order (or of the code inside it) is shown, with the server's own Polish
 * message. On the code step an answer without a code is the code's and stays there.
 * → { step: 'form'|'code', message, fields, total?, pickup?, retick?, reload?, myOrders? }
 *   `retick`: the pickup tick is cleared; `reload`: read the products again;
 *   `myOrders`: the message ends with a link to „Moje zapisy”.
 */
export function shopFailure(err, { onCode = false } = {}) {
  const out = (step, message, more = {}) => ({ step, message, fields: {}, ...more })
  if (err?.status == null) return out(onCode ? 'code' : 'form', LOST, { myOrders: true })
  if (err.code === 'code_required') return out('code', err.message)
  if (err.code === 'email_retired') return out('form', err.message, { fields: { email: err.message } })
  if (err.status === 404) return out('form', 'Nie znaleźliśmy tego sklepiku. Odśwież stronę.')
  if (err.status === 500) return out(onCode ? 'code' : 'form', 'Coś poszło nie tak. Spróbuj ponownie.')
  if (onCode && !err.code) return out('code', err.message)
  return out('form', err.message, {
    ...(err.fields ? { fields: err.fields } : {}),
    ...(err.code === 'price_changed' ? { ...(Number.isInteger(err.total) ? { total: err.total } : {}), retick: true } : {}),
    ...(err.code === 'pickup_changed' ? { ...(err.pickup ? { pickup: err.pickup } : {}), retick: true } : {}),
    ...(RELOAD.has(err.code) ? { reload: true } : {}),
    ...(err.code === 'too_many_pending' ? { myOrders: true } : {}),
  })
}
