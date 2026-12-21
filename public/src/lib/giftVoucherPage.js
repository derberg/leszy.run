// „Kup voucher w prezencie” (/events/<slug>/voucher) and the `?kod=` link a voucher's QR carries, as
// pure functions: Voucher.jsx and RA1 render them, the unit tests check them. The rules themselves are
// the shared ones (giftVouchers.js: giftOffer, giftValidUntil, the refusal texts); nothing here asks
// the server about a code. Imports by relative path so node --test loads it.
import {
  GIFT_OCCASION_LABELS, GIFT_VOUCHERS_FROM, VOUCHER_ORDER_REFUSALS, forfeitSentence, giftOffer, giftValidUntil, giftValidUntilLabel,
  GIFT_LINK_COMPETITION, giftLinkCategory, giftVoucherLink, GIFT_CODE_TYPED, GIFT_LINK_LABEL, giftLinkHowTo, giftRecipientNote,
} from '../../../supabase/functions/_shared/registration/giftVouchers.js'

export { GIFT_LINK_LABEL }
import { PAYMENTS_OFF_REFUSAL } from '../../../supabase/functions/_shared/registration/moneyLive.js'
import { normalizeCode } from '../../../supabase/functions/_shared/registration/vouchers.js'
import { formatPln } from '../../../supabase/functions/_shared/registration/money.js'
import { MONEY_FEATURES_FLAG } from './moneyFeatures.js'

// ---------------------------------------------------------------- the sale start in tests

// A dev build (the Playwright stack) may start the sale at VITE_GIFT_VOUCHERS_FROM_TEST, and one tab
// may move it with sessionStorage[GIFT_FROM_TEST_KEY] (GV-P1: „from = tomorrow”). A production build
// (DEV false) always uses GIFT_VOUCHERS_FROM, the regulamin's effective date.
export const GIFT_FROM_TEST_KEY = 'leszy:gift-from-test'

/**
 * @param {Record<string, unknown>|undefined} env import.meta.env
 * @param {{ getItem: (k: string) => string|null }|undefined} storage sessionStorage
 */
export function giftSaleFrom(env, storage) {
  const test = env?.DEV === true && typeof env.VITE_GIFT_VOUCHERS_FROM_TEST === 'string' && env.VITE_GIFT_VOUCHERS_FROM_TEST.trim()
  if (!test) return GIFT_VOUCHERS_FROM
  let override = null
  try { override = storage?.getItem(GIFT_FROM_TEST_KEY) ?? null } catch { override = null }
  return override || test
}

// ---------------------------------------------------------------- the purchase page

const REASON_TEXT = {
  not_yet: VOUCHER_ORDER_REFUSALS.not_yet[1],
  off: VOUCHER_ORDER_REFUSALS.gift_vouchers_off[1],
  closed: VOUCHER_ORDER_REFUSALS.closed[1],
  too_late: VOUCHER_ORDER_REFUSALS.closed[1],
  full: VOUCHER_ORDER_REFUSALS.full[1],
  payments: PAYMENTS_OFF_REFUSAL.error,
}

/**
 * What the purchase page shows at `now`: the competitions a voucher can be bought for, the chosen one's
 * price (the current tier's list price, paid to the organizer), „Ważny do” and the forfeit sentence the
 * buyer ticks; or why the sale is shut (`message`, Polish).
 * @param {object} raw /api/event
 * @param {Date} now
 * `validUntil`: the server's date after a 409 valid_until_changed, which replaces the page's own.
 * @param {{ categoryId?: string|null, from?: string, moneyLive?: boolean, validUntil?: string|null }} [opts]
 */
export function voucherPageModel(raw, now, {
  categoryId = null, from = GIFT_VOUCHERS_FROM, moneyLive = MONEY_FEATURES_FLAG, validUntil: serverUntil = null,
} = {}) {
  const offer = moneyLive ? giftOffer(raw, now, from) : { open: false, competitions: [], reason: 'payments' }
  if (!offer.open) {
    return {
      open: false, reason: offer.reason, message: REASON_TEXT[offer.reason] ?? REASON_TEXT.closed, competitions: [],
      categoryId: null, price: null, priceLabel: null, validUntil: null, validUntilLabel: null, forfeit: null, recipientNote: null,
    }
  }
  const competitions = offer.competitions.map((c) => ({
    categoryId: c.categoryId, name: c.name, priceGrosze: c.priceGrosze, priceLabel: formatPln(c.priceGrosze),
    isKids: c.isKids === true,
  }))
  const chosen = competitions.find((c) => c.categoryId === categoryId) ?? competitions[0]
  const validUntil = serverUntil
    ? new Date(serverUntil)
    : giftValidUntil({ paidAt: now, days: raw.giftVouchers.days, closesAt: new Date(raw.closesAt) })
  return {
    open: true, reason: null, message: null, competitions,
    categoryId: chosen.categoryId, price: chosen.priceGrosze, priceLabel: chosen.priceLabel,
    validUntil: validUntil.toISOString(), validUntilLabel: giftValidUntilLabel(validUntil), forfeit: forfeitSentence(validUntil),
    // A kids competition's voucher is used by a guardian signing up a child too (owner 2026-12-21).
    recipientNote: giftRecipientNote(chosen.isKids),
  }
}

const trimmed = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

/** create-voucher-order's body. Both ticks are true: the page sends nothing until both are ticked. */
export function voucherOrderBody({ slug, categoryId, occasion, dedication, from, buyer, price, validUntil, code }) {
  return {
    slug, categoryId, occasion,
    dedication: trimmed(dedication), from: trimmed(from),
    buyer: {
      firstName: (buyer?.firstName ?? '').trim(), lastName: (buyer?.lastName ?? '').trim(),
      email: (buyer?.email ?? '').trim().toLowerCase(),
    },
    serviceRegulamin: true, forfeit: true, displayedTotal: price,
    ...(validUntil ? { shownValidUntil: validUntil } : {}),
    ...(code ? { code } : {}),
  }
}

const NOT_FOUND_TEXT = 'Nie znaleźliśmy tej konkurencji. Odśwież stronę.'
const OFFLINE_TEXT = 'Nie udało się połączyć. Spróbuj ponownie.'

/**
 * Where a refusal of create-voucher-order (or of the code inside it) is shown, with the server's own
 * Polish message. On the code step an answer without a code is the code's (wrong, expired, throttled):
 * it stays there; every refusal of the sale itself goes back to the form.
 * → { step: 'form'|'code', message, fields, price? }
 */
export function voucherFailure(err, { onCode = false } = {}) {
  const out = (step, message, fields = {}) => ({ step, message, fields })
  if (err?.status == null) return out(onCode ? 'code' : 'form', OFFLINE_TEXT)
  if (err.code === 'code_required') return out('code', err.message)
  if (err.code === 'email_retired') return out('form', err.message, { email: err.message })
  if (err.status === 404) return out('form', NOT_FOUND_TEXT)
  if (onCode && !err.code) return out('code', err.message)
  if (err.code === 'valid_until_changed') return { ...out('form', err.message), validUntil: err.validUntil ?? null }
  if (err.code === 'price_changed') return { ...out('form', err.message), ...(Number.isInteger(err.total) ? { price: err.total } : {}) }
  return out('form', err.message, err.fields ?? {})
}

// ---------------------------------------------------------------- ?kod= on the event page

/** sessionStorage key of the code a `?kod=` link brought to this event. */
export const kodStorageKey = (slug) => `leszy:kod:${slug}`
/** sessionStorage key of the voucher's competition (`k`) that link carried, so RA1 still knows it after a detour. */
export const kodCategoryStorageKey = (slug) => `leszy:kod-k:${slug}`

/** The code of a `?kod=` query string, upper-cased, or null. */
export function kodFromSearch(search) {
  return normalizeCode(new URLSearchParams(search ?? '').get('kod'))
}

/**
 * A form link carrying the code. Only for a tab without sessionStorage: where storeKod kept the code,
 * the links stay bare and the form reads it from the tab (sec, client Low: the code out of the address
 * bar and the history).
 */
export function withKod(path, kod) {
  return kod ? `${path}?kod=${encodeURIComponent(kod)}` : path
}

/**
 * The query string without the voucher link's `kod` and `k`, every other parameter kept in order
 * ('' when nothing is left). The page shows this once the tab keeps the code (storeKod), so the code
 * stays out of the address bar, the history and its autocomplete.
 */
export function searchWithoutKod(search) {
  const params = new URLSearchParams(search ?? '')
  params.delete('kod')
  params.delete(GIFT_LINK_COMPETITION)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}

/**
 * Replaces the address bar's URL with the same one without `kod` and `k` (history.replaceState, the
 * router's state kept), when it has them. No navigation, no reload.
 */
export function dropKodFromAddress() {
  try {
    const { pathname, search, hash } = window.location
    const clean = searchWithoutKod(search)
    if (clean === search) return
    window.history.replaceState(window.history.state, '', `${pathname}${clean}${hash}`)
  } catch { /* no window or history: nothing to clean */ }
}

/** The strip on RA1. It names the code only: the page does not ask the server about it. */
export const kodStripText = (kod) => `Masz kod: ${kod} — wybierz konkurencję z vouchera.`

/** The voucher's competition a link carries next to its code (`?kod=…&k=<categoryId>`), or null. */
export function kodCategoryFromSearch(search) {
  return kodFromSearch(search) ? giftLinkCategory(search) : null
}

/**
 * Where a voucher link lands on RA1, given check-voucher's `place` (withKodPlace): the voucher's
 * competition `k` when its form is open for this code, else null (RA1 with the code strip; never a
 * guess at another competition). No `k` (a hand-typed `?kod=`): null, RA1 with the strip.
 */
export function kodLinkTarget(competitions, k, place) {
  if (!k) return null
  const c = withKodPlace({ competitions: competitions ?? [] }, place).competitions.find((x) => x.categoryId === k)
  return c && c.kind === 'individual' && c.state === 'open' ? k : null
}

/**
 * The competition to ask check-voucher about: `k`, the voucher's competition, when the page lists it
 * held-full (kodHeldCandidates); else null and the page asks nothing (no `k` included).
 */
export function kodCandidate(competitions, k) {
  return k && kodHeldCandidates(competitions).some((c) => c.categoryId === k) ? k : null
}

/**
 * The competitions a gift code may still open: individual ones that are „full” only because paid
 * gift vouchers hold their last free places (taken < capacity, held > 0). Only these are asked
 * about (check-voucher), so a page with free places never spends the code's checks.
 * @param {Array<{ kind: string, state: string, capacity: number|null, taken: number, held?: number }>|null} competitions eventPageModel's rows
 */
export function kodHeldCandidates(competitions) {
  return (competitions ?? []).filter((c) => c.kind === 'individual' && c.state === 'full'
    && (c.held ?? 0) > 0 && Number.isInteger(c.capacity) && (c.taken ?? 0) < c.capacity)
}

/**
 * eventPageModel's model with `categoryId` (kodPlace) open for this page:
 * check-voucher said the page's code is a gift voucher holding its place there (holdsPlace), or could
 * not answer (kodPlace). Its own held place is the holder's to take; create_order counts the order's
 * own holds the same way and stays the judge. Only a competition full because of held places opens,
 * never one whose confirmed entries fill it (kodHeldCandidates).
 */
export function withKodPlace(model, categoryId) {
  if (!categoryId) return model
  return {
    ...model,
    competitions: model.competitions.map((c) => (c.categoryId === categoryId && kodHeldCandidates([c]).length
      ? { ...c, state: 'open', kodPlace: true }
      : c)),
  }
}

/** What a competition row shows instead of „wolne 0” when the page's gift code opened its held place. */
export const KOD_PLACE_LABEL = 'Miejsce z vouchera'

/**
 * A competition row's free-places label: KOD_PLACE_LABEL on the row withKodPlace opened, else
 * „wolne N” (`total`: „wolne N / limit”), or null with no limit.
 */
export function freeLabel(c, { total = false } = {}) {
  if (c.kodPlace) return KOD_PLACE_LABEL
  if (c.free == null) return null
  return total ? `wolne ${c.free} / ${c.capacity}` : `wolne ${c.free}`
}

/**
 * The page's code checked in its held-full competition (kodCandidate) → that id when check-voucher
 * says the code holds a place there, or when the check could not run (429, a server failure, no
 * connection: voucherCheck's 'unchecked'), so a throttled check never locks the holder out and
 * create_order decides; else null. `check(categoryId)` is checkVoucherCode for one competition.
 * @returns {Promise<string|null>}
 */
export async function kodPlace(categoryId, check) {
  if (!categoryId) return null
  const r = await check(categoryId)
  return (r.state === 'ok' && r.holdsPlace) || r.state === 'unchecked' ? categoryId : null
}

/**
 * Does card 1's code open the form's held-full competition (`row`)? An accepted code that holds a
 * place there, or a code check-voucher could not check (`unverified`: a 429, a server failure, no
 * connection), which create_order then decides. A refused code, or a check that says it holds no
 * place there, never does.
 */
export function kodOpensPlace(row, voucher) {
  if (kodHeldCandidates(row ? [row] : []).length !== 1) return false
  if (voucher?.state === 'ok') return voucher.holdsPlace === true
  return voucher?.state === 'idle' && voucher.unverified === true && (voucher.code ?? '').trim() !== ''
}

/** The tab's sessionStorage, or undefined where storage is off. */
export function sessionStore() {
  try { return window.sessionStorage } catch { return undefined }
}

/** sessionStorage, read and written without throwing (private mode, storage off). */
export function readStoredKod(slug) {
  try { return normalizeCode(window.sessionStorage.getItem(kodStorageKey(slug))) } catch { return null }
}
/** The voucher's competition kept with the tab's code (the link's `k`), or null. */
export function readStoredKodCategory(slug) {
  try {
    const k = window.sessionStorage.getItem(kodCategoryStorageKey(slug))
    return k ? giftLinkCategory(`?${GIFT_LINK_COMPETITION}=${encodeURIComponent(k)}`) : null
  } catch { return null }
}
/**
 * The tab's code for the form of `categoryId`: only when the code was kept with that competition as
 * its `k` (the voucher's own competition), else null. A code kept without `k`, or with another
 * competition's, pre-fills no form: typed into card 1 of another competition it would be refused
 * (`voucher_category`) and spend a slot of check-voucher's wrong-code caps (final review Minor 4).
 */
export function storedKodFor(slug, categoryId) {
  const k = readStoredKodCategory(slug)
  return k && k === categoryId ? readStoredKod(slug) : null
}
/**
 * Keeps a link's code and its `k` for the tab (a link without `k` drops a `k` kept before).
 * → true when the tab now holds the code (read back), false where storage is off: then the links
 * must still carry it (withKod) and the address keeps it.
 */
export function storeKod(slug, kod, k = null) {
  try {
    window.sessionStorage.setItem(kodStorageKey(slug), kod)
    if (k) window.sessionStorage.setItem(kodCategoryStorageKey(slug), k)
    else window.sessionStorage.removeItem(kodCategoryStorageKey(slug))
    return readStoredKod(slug) === kod
  } catch { return false /* storage off: the link still carries it */ }
}
/** Drops the tab's code once a registration took it (create-order or register-free accepted it). */
export function forgetKod(slug) {
  try {
    window.sessionStorage.removeItem(kodStorageKey(slug))
    window.sessionStorage.removeItem(kodCategoryStorageKey(slug))
  } catch { /* storage off: nothing kept */ }
}

// ---------------------------------------------------------------- the order page (GiftVoucherView)

const STATUS_LABELS = { aktywny: 'Aktywny', wykorzystany: 'Wykorzystany', 'wygasły': 'Wygasły', 'zwrócony': 'Zwrócony' }

/**
 * What the order page shows of a paid gift voucher (order-status kind 'voucher'), or null when there
 * is none (not paid yet, or the payment was refunded instead of issuing it). The occasion, dedication
 * and „Od kogo” can be changed only while the voucher is „aktywny” and no entry awaiting payment has
 * taken its code (`inUse`) and no refund of it is reserved (`refundPending`); update-voucher-gift
 * refuses both, 409 voucher_used.
 * @param {object|null} order order-status's data
 */
export function giftVoucherViewModel(order) {
  const v = order?.voucher
  if (!v) return null
  const free = v.status === 'aktywny' && v.inUse !== true && v.refundPending !== true
  // The voucher link (its competition's form, code filled in), only for a code free to use whose
  // competition order-status named.
  const signUpHref = free && v.categoryId && v.event?.slug ? giftVoucherLink('', v.event.slug, v.code, v.categoryId) : null
  return {
    code: v.code,
    status: v.status,
    statusLabel: STATUS_LABELS[v.status] ?? v.status,
    validUntilLabel: giftValidUntilLabel(v.validUntil),
    competition: v.competition ?? null,
    occasion: v.occasion,
    occasionLabel: GIFT_OCCASION_LABELS[v.occasion] ?? null,
    dedication: v.dedication ?? null,
    from: v.from ?? null,
    eventName: v.event?.name ?? null,
    eventSlug: v.event?.slug ?? null,
    inUse: v.status === 'aktywny' && v.inUse === true,
    refundPending: v.status === 'aktywny' && v.refundPending === true,
    editable: v.status === 'aktywny' && v.inUse !== true && v.refundPending !== true,
    // How to use it, only for a code free to use (not in use, no refund reserved): the link below
    // (giftLinkHowTo, as in the e-mail) when there is one, else the code typed in the form.
    howTo: free
      ? `${signUpHref ? `${giftLinkHowTo('link poniżej', { kids: v.isKids === true })} ${GIFT_CODE_TYPED}` : 'Kod wpisuje się w formularzu zapisu, w polu „Kod rabatowy”.'} Niewykorzystany wygasa bez zwrotu.`
      : null,
    signUpHref,
  }
}

/** update-voucher-gift's body: the texts trimmed, an empty one null. */
export function giftTextBody(orderId, { occasion, dedication, from }) {
  const text = (s) => (typeof s === 'string' && s.trim() !== '' ? s.trim() : null)
  return { orderId, occasion, dedication: text(dedication), from: text(from) }
}

/**
 * An ended (expired or cancelled, unpaid) voucher order offers buying a voucher again only while the
 * event still sells them (the same rule as RA1's „Kup voucher w prezencie”).
 * @param {object|null} raw /api/event, null while it loads or when it failed
 * @param {Date} now
 * @param {{ from?: string, moneyLive?: boolean }} [opts]
 */
export function voucherSaleOpen(raw, now, opts = {}) {
  return raw != null && voucherPageModel(raw, now, opts).open
}

// An unpaid voucher order that ended: no voucher was issued. A payment that arrived too late is
// refunded in full (confirm_order's late_refund), and the refund e-mail says the same.
const ENDED_TEXT = {
  buyer_cancelled: 'Anulowano zamówienie vouchera na Twoją prośbę. Voucher nie został wystawiony.',
  full: 'Zanim Twoja wpłata dotarła, zabrakło wolnych miejsc. Voucher nie został wystawiony, zwracamy całą wpłatę.',
  unavailable: 'Ta konkurencja nie jest już dostępna. Voucher nie został wystawiony, zwracamy całą wpłatę.',
  closed: 'Wpłata dotarła po zamknięciu sprzedaży voucherów. Voucher nie został wystawiony, zwracamy całą wpłatę.',
  close_moved: 'Organizator przesunął zamknięcie zapisów przed datę ważności vouchera, zaakceptowaną przy zamówieniu. Voucher nie został wystawiony, zwracamy całą wpłatę.',
  gift_expired: 'Wpłata dotarła po upływie daty ważności vouchera. Voucher nie został wystawiony, zwracamy całą wpłatę.',
}

/**
 * What the order page says about an expired or cancelled voucher order (GiftVoucherEnded). A
 * buyer-cancelled order paid after the cancel (lateRefund: confirm_order refunded it, reason
 * 'cancelled') adds that the payment comes back in full; every other reason's sentence says so already.
 * @param {{ status: string, cancelledReason?: string|null, lateRefund?: boolean }} order order-status's data
 */
export function giftVoucherEndedText(order) {
  if (order.status === 'expired') {
    return order.lateRefund === true
      ? 'Wpłata za voucher dotarła, gdy nie mógł już zostać wystawiony. Zwracamy całą wpłatę; powód podaliśmy w e-mailu o zwrocie.'
      : 'Nie dostaliśmy wpłaty za voucher w terminie. Voucher nie został wystawiony.'
  }
  const text = ENDED_TEXT[order.cancelledReason] ?? 'To zamówienie nie jest już ważne. Voucher nie został wystawiony.'
  return order.cancelledReason === 'buyer_cancelled' && order.lateRefund === true
    ? `${text} Wpłata dotarła po anulowaniu; zwracamy ją w całości.`
    : text
}
