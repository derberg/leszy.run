// Extras shop („Sklepik”): buying a race's extras without an entry, for pickup on site only. The one
// home of the rules shared by the edge functions, the public app (through the @registration alias) and
// the tests. Plain ESM, no runtime APIs.
//
// SQL twin: pickupOf ↔ registration_shop_pickup (20261231100000_extras_shop_schema.sql), compared by
// tests/registration/shop-schema.test.js.
import { EMAIL_INVALID_MESSAGE } from './emailAddress.js'

// Off until the shop's legal texts are published. The local test switch turns it on for the tests.
export const SHOP_FLAG = false

/**
 * Is the shop live?
 * @param {{ moneyLive?: boolean, testSwitch?: boolean }} p `moneyLive`: moneyFeaturesLive's answer;
 *   `testSwitch`: localTestSwitchOn's answer (flags.js), never the raw environment value
 */
export function shopLive({ moneyLive, testSwitch } = {}) {
  return moneyLive === true && (SHOP_FLAG || testSwitch === true)
}

// order_acceptances.text_version of the pickup tick (kind 'pickup_only'). Bump it with the wording.
export const PICKUP_TEXT_VERSION = 'pickup-only-2026-12'
export const PICKUP_TITLE = 'Tylko odbiór na miejscu'
export const NO_SHIPPING = 'Nie wysyłamy zamówień.'

/** The required tick above the pay button. `date` is 'YYYY-MM-DD', or null in a draft's preview. */
export function pickupTickText({ place, date }) {
  const day = date ? date.split('-').reverse().join('.') : null
  return `Rozumiem, że zamówienie odbiorę tylko na miejscu (${[place, day].filter(Boolean).join(', ')}) i że nie będzie wysłane.`
}

const text = (s) => (s ?? '').trim()
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * Where and when a buyer collects, for drafts and the organizer's preview. Buyers are always shown the
 * SQL function's answer.
 *
 * The place is the race office, as on the event page: its own address, or the event's place when the
 * office is „w miejscu startu”. An office that is elsewhere with no address yet gives null, never the
 * event's place: a buyer would be sent to the wrong address.
 * @param {object} settings camelCase registration_settings (get-registration-event's `settings`)
 * @param {{ date: string, from: string, to: string, note?: string|null }[]} officeHours Warsaw days
 *   and hours (get-registration-event's `officeHours`), in any order
 * @returns {{ place: string, hours: object[], date: string|null }|null} `date` is the event's; null
 *   without a place or any office hours
 */
export function pickupOf(settings, officeHours) {
  const s = settings ?? {}
  const place = s.officeSameAsEvent
    ? [text(s.townLabel), text(s.placeDetails)].filter(Boolean).join(', ')
    : text(s.officeAddress)
  const hours = (officeHours ?? [])
    .map(({ date, from, to, note }) => ({ date, from, to, note: note ?? null }))
    .sort((a, b) => byText(a.date, b.date) || byText(a.from, b.from) || byText(a.to, b.to) || byText(a.note ?? '', b.note ?? ''))
  if (!place || !hours.length) return null
  return { place, hours, date: s.eventDate ?? null }
}

export const SHOP_MAX_LINES = 20
export const SHOP_MAX_QTY = 10
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The cart: 1–20 variants, each once, 1–10 pieces of each. Any other key (a price) is dropped.
 * @param {unknown} items [{ variantId, qty }]
 * @returns {{ value: { variantId: string, qty: number }[] } | { error: string }}
 */
export function validateShopCart(items) {
  if (!Array.isArray(items)) return { error: 'Nieprawidłowe zamówienie.' }
  if (items.length === 0) return { error: 'Wybierz co najmniej jeden produkt.' }
  if (items.length > SHOP_MAX_LINES) return { error: `W jednym zamówieniu może być najwyżej ${SHOP_MAX_LINES} pozycji.` }
  const value = []
  const seen = new Set()
  for (const item of items) {
    if (typeof item?.variantId !== 'string' || !UUID_RE.test(item.variantId)) return { error: 'Nieprawidłowe zamówienie.' }
    const variantId = item.variantId.toLowerCase()
    if (seen.has(variantId)) return { error: 'Ten sam produkt jest w zamówieniu dwa razy.' }
    seen.add(variantId)
    if (!Number.isInteger(item.qty) || item.qty < 1 || item.qty > SHOP_MAX_QTY) {
      return { error: `Liczba sztuk: od 1 do ${SHOP_MAX_QTY}.` }
    }
    value.push({ variantId, qty: item.qty })
  }
  return { value }
}

/**
 * The extras on sale in the shop: switched on, and „Zamówienia do” not past yet (that day included).
 * A sold-out one stays, shown as „Wyprzedane”.
 * @param {{ shopEnabled?: boolean, orderUntil: string }[]} extras registration_raw's `extras`
 * @param {string} today the Warsaw day, 'YYYY-MM-DD' (warsawToday())
 */
export function shopProducts(extras, today) {
  return (extras ?? []).filter((x) => x.shopEnabled === true && Boolean(x.orderUntil) && x.orderUntil >= today)
}

// create-shop-order's answers to create_shop_order's refusals: code → [status, text]. price_changed
// also carries the new total and pickup_changed the current pickup.
export const SHOP_ORDER_REFUSALS = {
  session_required: [401, 'Wpisz kod wysłany na adres e-mail.'],
  invalid_buyer_email: [422, EMAIL_INVALID_MESSAGE],
  not_found: [404, 'Not found'],
  shop_closed: [409, 'Sklepik jest teraz zamknięty.'],
  invalid_cart: [422, 'Popraw wybrane produkty.'],
  extra_unavailable: [409, 'Tego produktu nie można już kupić.'],
  extra_sold_out: [409, 'Wyprzedane: nie ma już tylu sztuk wybranego produktu.'],
  // PRICE_CHANGED (registrationRequest.js), kept equal by the unit test.
  price_changed: [409, 'Cena się zmieniła. Sprawdź podsumowanie.'],
  pickup_changed: [409, 'Miejsce, godziny lub data odbioru się zmieniły. Sprawdź je i zaznacz pole jeszcze raz.'],
  too_many_pending: [409, 'Masz już dwa nieopłacone zamówienia ze sklepiku na te zawody.'],
}
