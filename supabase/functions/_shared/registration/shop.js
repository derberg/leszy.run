// Extras shop („Sklepik”): buying a race's extras without an entry, for pickup on site only. The one
// home of the rules shared by the edge functions, the public app (through the @registration alias) and
// the tests. Plain ESM, no runtime APIs.
//
// SQL twin: pickupOf ↔ registration_shop_pickup (20261231100000_extras_shop_schema.sql), compared by
// tests/registration/shop-schema.test.js.
import { EMAIL_INVALID_MESSAGE, isValidEmail } from './emailAddress.js'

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

// When the club has taken its pickup place or hours away: never an old place as if it were valid.
export const PICKUP_ASK = 'Zapytaj organizatora o miejsce i godziny odbioru.'
// An unpaid order whose pickup is not the one its buyer ticked: on its page, and in pay-order's 409s.
export const PICKUP_CHANGED = 'Zmieniło się miejsce lub czas odbioru.'
export const PICKUP_MISSING = 'Organizator nie podał teraz miejsca odbioru, więc zamówienia nie można opłacić.'
// The withdrawal function of Article 11a of Directive 2011/83/EU: its two labels, in the words it asks for.
export const WITHDRAW_BUTTON = 'Odstąp od umowy tutaj'
export const WITHDRAW_CONFIRM = 'Potwierdź odstąpienie od umowy'
// How to withdraw. It promises only what the system does: organizer refunds go through dpay until 00:00 on race
// day (registration_refund_cutoff), never after it.
const WITHDRAWAL_RIGHT = 'Od umowy możesz odstąpić przed odbiorem i w ciągu 14 dni od odbioru zamówienia.'
const WITHDRAWAL_LETTER = 'Możesz też napisać do organizatora.'
export const SHOP_WITHDRAWAL_MONEY = 'Przed dniem zawodów organizator zwraca pieniądze online, tą samą drogą, którą zostały wysłane. '
  + 'Od dnia zawodów rozliczasz się z organizatorem bezpośrednio.'
/** In the confirmation e-mail: all of it. */
export const SHOP_WITHDRAWAL = `${WITHDRAWAL_RIGHT} Najprościej przyciskiem „${WITHDRAW_BUTTON}” na stronie zamówienia. ${WITHDRAWAL_LETTER} ${SHOP_WITHDRAWAL_MONEY}`
/** On the order's page: above the button, with SHOP_WITHDRAWAL_MONEY under it. */
export const SHOP_WITHDRAWAL_PAGE = `${WITHDRAWAL_RIGHT} ${WITHDRAWAL_LETTER}`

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

// ---------------------------------------------------------------- the product data of an extra

// The extras section's key → its column in public.extras.
export const SHOP_FIELDS = Object.freeze({
  shopEnabled: 'shop_enabled', producerName: 'producer_name', producerAddress: 'producer_address',
  producerEmail: 'producer_email', euResponsible: 'eu_responsible', safetyInfo: 'safety_info',
})
const SHOP_COLUMNS = Object.values(SHOP_FIELDS)

/**
 * An extras item (snake_case, live or staged) with the shop columns it lacks taken from `stored`. A
 * client older than the shop sends none of them, and its save must not switch the shop off.
 */
export function keepStoredShop(item, stored) {
  const kept = SHOP_COLUMNS.filter((c) => !(c in item) && stored && c in stored)
  return { ...item, ...Object.fromEntries(kept.map((c) => [c, stored[c]])) }
}

/**
 * Finds the stored shop columns behind an item of an extras save: by id, the staged ones over the live.
 * An extra that is only staged has no id yet, so an item without one is matched to it by its exact
 * name, when no other id-less item, staged or sent, has that name.
 * @param {{ sent: object[], staged: object[], live: object[] }} p the save's items, the staged items
 *   (snake_case) and the public.extras rows
 * @returns {(item: object) => object|null}
 */
export function storedShopFor({ sent, staged, live }) {
  const nameOf = (x) => (typeof x?.name === 'string' ? x.name.trim() : '')
  const only = (items, name) => {
    const found = items.filter((x) => x && !x.id && nameOf(x) === name)
    return found.length === 1 ? found[0] : null
  }
  const byId = (rows, id) => rows.find((x) => x.id?.toLowerCase() === id)
  return (item) => {
    if (item?.id) {
      const id = String(item.id).toLowerCase()
      const row = keepStoredShop(byId(staged, id) ?? {}, byId(live, id))
      return Object.keys(row).length ? row : null
    }
    const name = nameOf(item)
    return name && only(sent, name) ? only(staged, name) : null
  }
}

/** registration_raw's `producer` of a snake_case row: null when nothing is filled in. */
export function producerOf(row) {
  const p = {
    name: row.producer_name ?? null, address: row.producer_address ?? null, email: row.producer_email ?? null,
    euResponsible: row.eu_responsible ?? null, safetyInfo: row.safety_info ?? null,
  }
  return Object.values(p).some(Boolean) ? p : null
}

/**
 * registration_raw as a runner may see it. The producer's data is served for every extra that has it,
 * in the shop or not (Regulation (EU) 2023/988 Art. 19 asks for it in every offer), but only while the
 * shop is live. `shopPickup` is there only while a shop product is on sale.
 * public/src/lib/shopFeatures.js holds /api/event's copy; public/tests/unit/shopFeatures.test.js compares them.
 * @param {object} raw
 * @param {{ live: boolean, today: string }} p `today`: the Warsaw day, 'YYYY-MM-DD'
 */
export function rawForShop(raw, { live, today }) {
  if (!raw) return raw
  const extras = (raw.extras ?? []).map(({ producer, ...x }) => ({
    ...x, shopEnabled: live && x.shopEnabled === true, ...(live && producer ? { producer } : {}),
  }))
  const onSale = raw.state !== 'closed' && shopProducts(extras, today).length > 0
  return { ...raw, extras, shopPickup: onSale ? (raw.shopPickup ?? null) : null }
}

/** A staged payload without its shop fields, for the preview while the shop is not live. */
export function payloadWithoutShop(payload) {
  if (!payload?.extras?.items) return payload
  const items = payload.extras.items.map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !SHOP_COLUMNS.includes(k))))
  return { ...payload, extras: { ...payload.extras, items } }
}

/** The statement itself, the same on the form and in both e-mails. */
export const withdrawalStatement = (eventName) => `Odstępuję od umowy zakupu w sklepiku zawodów ${eventName}.`

// Two names of an order (GIFT_BUYER_NAME_MAX each) with their space fit.
export const WITHDRAWAL_NAME_MAX = 200
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/

/**
 * withdraw-shop-order's body: the buyer's name and e-mail address and the order's lines.
 * @param {unknown} input { lineIds, name, email }
 * @returns {{ value: { lineIds: string[], name: string, email: string } } | { lines: true } | { fields: Record<string, string> }}
 *   `lines`: no usable product (a client's error, or none chosen)
 */
export function validateWithdrawal(input) {
  const b = input && typeof input === 'object' ? input : {}
  const ids = Array.isArray(b.lineIds) ? b.lineIds : []
  if (ids.length < 1 || ids.length > SHOP_MAX_LINES || !ids.every((id) => typeof id === 'string' && UUID_RE.test(id))) return { lines: true }
  const fields = {}
  const name = typeof b.name === 'string' ? b.name.replace(/\s+/g, ' ').trim() : ''
  if (name === '') fields.name = 'Wpisz imię i nazwisko.'
  else if (CONTROL_RE.test(name)) fields.name = 'Bez znaków sterujących.'
  else if ([...name].length > WITHDRAWAL_NAME_MAX) fields.name = `Najwyżej ${WITHDRAWAL_NAME_MAX} znaków.`
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : ''
  if (!isValidEmail(email)) fields.email = EMAIL_INVALID_MESSAGE
  if (Object.keys(fields).length) return { fields }
  return { value: { lineIds: [...new Set(ids.map((id) => id.toLowerCase()))], name, email } }
}

/** When the buyer withdrew from a shop line (shop_withdrawals rows), or null. */
export const withdrawnAtOf = (withdrawals, lineId) =>
  withdrawals.find((w) => w.items.some((i) => i.lineId === lineId))?.withdrawn_at ?? null

// Why an extra or a variant cannot be removed though nothing of it is sold: an expired or cancelled order,
// a runner's or a shop one, still names it. EXTRA_SALE_OFF works for both.
export const EXTRA_ORDERED = 'Tego dodatku lub wariantu nie można usunąć: mają go zamówienia, także wygasłe i anulowane.'
export const EXTRA_SALE_OFF = 'Możesz wyłączyć sprzedaż: dodatkowi ustaw wczorajszą datę „Zamówienia do”, a wariantowi limit 0.'
/** Is this database error that refusal (the foreign key of order_lines)? */
export const extraOrdered = (error) =>
  error?.code === '23503' && (error.message ?? '').includes('order_lines_extra_variant_id_fkey')

// create-shop-order's answers to create_shop_order's refusals: code → [status, text]. price_changed
// also carries the new total and pickup_changed the current pickup. The two about a product name it
// (shopRefusalText); their text here is for a variant that is not of this race.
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

const NAMED_REFUSALS = {
  extra_unavailable: (product) => `Produktu „${product}” nie można już kupić.`,
  extra_sold_out: (product) => `Wyprzedane: nie ma już tylu sztuk produktu „${product}”.`,
}

/**
 * The refusal's text, naming the product and the variant when create_shop_order did.
 * @param {string} code a key of SHOP_ORDER_REFUSALS
 * @param {string} [detail] the error's DETAIL: { name, variant } as JSON, or nothing
 */
export function shopRefusalText(code, detail) {
  let product = null
  try { product = JSON.parse(detail) } catch { /* no name */ }
  if (!product?.name || !Object.hasOwn(NAMED_REFUSALS, code)) return SHOP_ORDER_REFUSALS[code][1]
  const { name, variant } = product
  return NAMED_REFUSALS[code](variant && variant !== name ? `${name}, ${variant}` : name)
}
