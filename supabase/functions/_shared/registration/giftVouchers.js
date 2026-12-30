// Gift voucher („Voucher w prezencie”): the one home of the rules shared by the edge functions, the
// public app (through the @registration alias) and the tests. Plain ESM, no runtime APIs beyond Intl.
//
// SQL twins, kept equal by tests/registration/gift-voucher-parity.test.js:
//   giftValidUntil ↔ registration_gift_valid_until, validateGift ↔ create_voucher_order's invalid_gift,
//   GIFT_VOUCHERS_FROM ↔ p_meta.giftFrom (SQL holds no copy of the date: create-voucher-order passes it).
import { warsawDayAfter, warsawToday } from './dates.js'
import { freePlaces } from './capacity.js'
import { EMAIL_INVALID_MESSAGE, isValidEmail } from './emailAddress.js'
import { pluralPl } from './plural.js'
import { allRows } from './allRows.js'

export const GIFT_OCCASIONS = ['prezent', 'swieta', 'urodziny', 'walentynki']
export const GIFT_OCCASION_LABELS = { prezent: 'Prezent', swieta: 'Święta', urodziny: 'Urodziny', walentynki: 'Walentynki' }
export const GIFT_DEDICATION_MAX = 120
export const GIFT_FROM_MAX = 40
// registration_settings.gift_voucher_days: CHECK 7..90, default 30.
export const GIFT_DAYS_MIN = 7
export const GIFT_DAYS_MAX = 90
export const GIFT_DAYS_DEFAULT = 30
// Buying needs at least this many days before the registration closes (owner decision 2026-12-20).
export const GIFT_MIN_DAYS_LEFT = 7
// order_acceptances.text_version of the forfeit tick („Niewykorzystany wygasa bez zwrotu”).
export const GIFT_FORFEIT_VERSION = 'gift-voucher-forfeit-2026-12'
// Warsaw midnight of 2026-12-22, the regulamin version that brought §5 ust. 6–12: no voucher is sold before it.
// It stays when a later version bumps POLICY_VERSION, or voucher sales would stop until that date.
// §5 ust. 6–12 bind only a voucher buyer, who accepts them at purchase, and change nothing for other users,
// so sales start with the version, not after §10's 14-day notice (owner decision 2026-12-21); the unit test checks it.
export const GIFT_VOUCHERS_FROM = '2026-12-22T00:00:00+01:00'

// The voucher link (the PDF's QR, the e-mails, the order page): the event page with the code and,
// in GIFT_LINK_COMPETITION, the voucher's competition (orders.gift_category_id), so RA1 opens that
// competition's form with the code filled in. Every voucher has its competition (orders' CHECK on
// gift_category_id), so a link with a code always carries `k`.
export const GIFT_LINK_COMPETITION = 'k'
// The voucher link's label: the e-mails' line and the order page's button.
export const GIFT_LINK_LABEL = 'Link do zapisu z voucherem (kod wpisany)'
/**
 * How the voucher is used, „zapisać się …” (the reminders). A kids competition's voucher (owner
 * 2026-12-21) is mostly used by a guardian who signs a child up, so its wording says both.
 * @param {boolean} kids the voucher's competition is a kids one (competitions.is_kids)
 */
export const giftSignUp = (kids) => `zapisać się${kids ? ' albo zapisać dziecko' : ''} bez opłaty startowej`
/**
 * How the recipient uses the voucher (issued e-mail, order page); `link` names the voucher link where
 * it stands; `kids`: the voucher's competition is a kids one (giftSignUp).
 */
export const giftLinkHowTo = (link = 'ten link', { kids = false } = {}) =>
  `Osoba, której podarujesz voucher, otwiera ${link} albo kod QR z PDF-u i zapisuje się${kids ? ' albo zapisuje dziecko' : ''} bez opłaty startowej.`
/** The buy form's note under the price, for the chosen competition (gender-neutral). */
export const giftRecipientNote = (kids) =>
  `Płacisz organizatorowi cenę zapisu. Osoba, której podarujesz voucher, ${kids ? 'zapisuje się albo zapisuje dziecko' : 'zapisuje się sama'}, wpisując kod z vouchera.`
// The code still works typed by hand (a code read out or copied).
export const GIFT_CODE_TYPED = 'Kod można też wpisać w formularzu zapisu, w polu „Kod rabatowy”.'
const LINK_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * `${site}/events/<slug>?kod=<code>&k=<categoryId>`; no code → the event page; no slug → `site`.
 * A code needs its competition: without `categoryId` it throws (no voucher link lacks `k`).
 */
export function giftVoucherLink(site, slug, code, categoryId) {
  if (!slug) return site
  const page = `${site}/events/${encodeURIComponent(slug)}`
  if (!code) return page
  if (!categoryId) throw new Error('giftVoucherLink: a voucher code needs its competition (categoryId)')
  return `${page}?kod=${encodeURIComponent(code)}&${GIFT_LINK_COMPETITION}=${encodeURIComponent(categoryId)}`
}

/** The competition id a voucher link's `k` names (a UUID, lower-cased), or null. */
export function giftLinkCategory(search) {
  const k = new URLSearchParams(search ?? '').get(GIFT_LINK_COMPETITION)
  return k && LINK_UUID_RE.test(k) ? k.toLowerCase() : null
}

// order_acceptances.text_version of the service regulamin tick on a voucher order, and the policy version
// export-my-data returns (policy_version_at_export). The regulamin is
// versioned with the privacy policy: equal to POLICY_VERSION (public/src/lib/policyVersion.js), which
// tests/registration/unit/giftVouchers.test.js checks.
export const SERVICE_REGULAMIN_VERSION = '2027-01-01'
// The buyer's first and last name on a voucher order.
export const GIFT_BUYER_NAME_MAX = 80

// create-voucher-order's answers to create_voucher_order's refusals: code → [status, text]. The page
// words its own messages from the same table. not_found answers as create-order does; invalid_gift
// (JS and SQL drifted; the parity test guards it), invalid_buyer_email and session_required are the
// form's field and code answers; price_changed carries the new total.
export const VOUCHER_ORDER_REFUSALS = {
  not_yet: [409, 'Sprzedaż voucherów jeszcze się nie rozpoczęła.'],
  not_found: [404, 'Not found'],
  invalid_gift: [422, 'Popraw zaznaczone pola.'],
  session_required: [401, 'Wpisz kod wysłany na adres e-mail.'],
  invalid_buyer_email: [422, EMAIL_INVALID_MESSAGE],
  gift_vouchers_off: [409, 'Ten organizator nie sprzedaje voucherów.'],
  not_eligible: [409, 'Na tę konkurencję nie można kupić vouchera.'],
  closed: [409, 'Sprzedaż voucherów jest zamknięta.'],
  full: [409, 'Brak wolnych miejsc'],
  too_many_pending: [409, 'Masz już nieopłacone vouchery na te zawody.'],
  price_changed: [409, 'Cena się zmieniła. Sprawdź podsumowanie.'],
  // ORDER_REFUSALS.no_price (registrationRequest.js), kept equal by the unit test.
  no_price: [409, 'Ta konkurencja nie ma jeszcze ceny. Spróbuj później.'],
}

// update-voucher-gift's answers to update_voucher_gift's refusals (the order page's text edit): a
// voucher taken by an entry, redeemed, expired or refunded keeps its texts.
export const VOUCHER_GIFT_REFUSALS = {
  not_found: [404, 'Not found'],
  voucher_used: [409, 'Voucher został już wykorzystany.'],
  invalid_gift: [422, 'Popraw zaznaczone pola.'],
}

const DAY_MS = 24 * 3600 * 1000
// C0 and C1 control characters, DEL, and the Unicode line and paragraph separators: the dedication
// and „Od kogo” are one line each on the PDF. The SQL twin refuses the same set.
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/
const codePoints = (s) => [...s].length

function giftText(value, max, field, fields) {
  if (value == null) return null
  if (typeof value !== 'string') {
    fields[field] = 'Nieprawidłowa wartość.'
    return null
  }
  const s = value.trim()
  if (s === '') return null
  if (CONTROL.test(s)) fields[field] = 'Bez znaków nowej linii i znaków sterujących.'
  else if (codePoints(s) > max) fields[field] = `Najwyżej ${max} znaków.`
  return s
}

/**
 * The buyer's choices for the voucher: occasion, dedication (optional), „Od kogo” (optional).
 * Trims; an empty text is null; a line break or control character is refused; length counts code points.
 * @param {{ occasion?: unknown, dedication?: unknown, from?: unknown }} input
 * @returns {{ value: { occasion: string, dedication: string|null, from: string|null } } | { fields: Record<string, string> }}
 */
export function validateGift(input) {
  const g = input && typeof input === 'object' ? input : {}
  const fields = {}
  if (!GIFT_OCCASIONS.includes(g.occasion)) fields.occasion = 'Wybierz okazję.'
  const dedication = giftText(g.dedication, GIFT_DEDICATION_MAX, 'dedication', fields)
  const from = giftText(g.from, GIFT_FROM_MAX, 'from', fields)
  if (Object.keys(fields).length) return { fields }
  return { value: { occasion: g.occasion, dedication, from } }
}

/**
 * When a voucher paid at `paidAt` stops working: the Warsaw midnight after the Warsaw day of
 * paidAt + days (days of 24 h, as SQL adds them in a UTC session), never later than the close.
 * @param {{ paidAt: Date, days: number, closesAt: Date }} p
 * @returns {Date}
 */
export function giftValidUntil({ paidAt, days, closesAt }) {
  const end = warsawDayAfter(warsawToday(new Date(paidAt.getTime() + days * DAY_MS)))
  return end.getTime() > closesAt.getTime() ? new Date(closesAt.getTime()) : end
}

/** The last Warsaw day a voucher works, 'DD.MM.RRRR' (valid_until is the exclusive end). */
export function giftValidUntilLabel(validUntil) {
  const [y, m, d] = warsawToday(new Date(new Date(validUntil).getTime() - 1)).split('-')
  return `${d}.${m}.${y}`
}

/**
 * create-voucher-order's 409 valid_until_changed: the date the page showed by the forfeit tick is not
 * the server's (another Warsaw day). The page shows the server's date and asks for the tick again.
 */
export function validUntilChangedMessage(validUntil) {
  return `Data ważności vouchera zmieniła się na ${giftValidUntilLabel(validUntil)}. Zaznacz ją ponownie.`
}

/** The forfeit sentence the buyer ticks before paying. */
export function forfeitSentence(validUntil) {
  return `Voucher ważny do ${giftValidUntilLabel(validUntil)}. Niewykorzystany wygasa bez zwrotu.`
}

/**
 * A gift voucher's status word, as the buyer and the organizer see it. Checked in this order:
 * „zwrócony” (its line refunded in full), „wykorzystany” (redeemed: the entry that used it is
 * confirmed), „wygasły” (expired by the job, or past valid_until, the exclusive end), else „aktywny”.
 * A use taken by an entry still awaiting payment is not spent (an expiring order gives it back), so
 * that voucher is still „aktywny”.
 * @param {{ used: number, redeemedAt?: string|null, expiredAt?: string|null, validUntil: string, refunded?: boolean }} v
 * @param {Date} now
 * @returns {'aktywny'|'wykorzystany'|'wygasły'|'zwrócony'}
 */
export function giftVoucherStatus(v, now) {
  if (v.refunded === true) return 'zwrócony'
  if (v.redeemedAt != null) return 'wykorzystany'
  if (v.expiredAt != null || now.getTime() >= Date.parse(v.validUntil)) return 'wygasły'
  return 'aktywny'
}

const MASK = '•'
const bullets = (s) => s.replace(/[^-]/g, MASK)

// registration_gift_code (20261221120000_gift_voucher_confirm.sql): the prefix is three of these
// letters (the slug's consonants, X pads), then two groups of four GIFT_CODE_ALPHABET symbols (= vouchers.js
// CODE_ALPHABET). The unit test reads both strings and the format back from the SQL function.
export const GIFT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const GIFT_CODE_PREFIX_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'
const GIFT_CODE_RE = new RegExp(`^[${GIFT_CODE_PREFIX_LETTERS}]{3}-[${GIFT_CODE_ALPHABET}]{4}-[${GIFT_CODE_ALPHABET}]{4}$`)

/**
 * Has the code the shape of a gift voucher code (case-insensitive, as codes are compared upper-cased)?
 * An organizer's own code of this shape is refused before any write or uniqueness check
 * (organizer-vouchers, and the trigger vouchers_gift_code_reserved in the database): otherwise
 * create/update's „Ten kod już istnieje.” would let the club guess a masked gift code back.
 * @param {string|null} code
 */
export function isGiftCodeShape(code) {
  return typeof code === 'string' && GIFT_CODE_RE.test(code.toUpperCase())
}

/**
 * A gift voucher's code as the organizer sees it (owner decision 2026-12-21): the club must not be
 * able to redeem a buyer's voucher before the recipient does, so no organizer answer (the „Sprzedane
 * vouchery” list, the codes CSV, B3's „Kod rabatowy”) carries the full code, whatever its status.
 * The code is PRE-XXXX-XXXX (registration_gift_code): the prefix and the last 2 characters stay, the
 * rest becomes bullets, one per character: NBK-7QHD-W9RM → NBK-••••-••RM, so 6 of the 8 random
 * symbols (30 bits) stay hidden. Any other shape: every character but the last 2 hidden, dashes kept
 * (a code of four characters or fewer, entirely). Masked on the server only; the organizer acts on a
 * voucher by its id, never by its code.
 * @param {string|null} code
 * @returns {string|null}
 */
export function maskGiftCode(code) {
  if (code == null) return null
  const s = String(code)
  const parts = s.split('-')
  if (parts.length >= 3) {
    const last = parts[parts.length - 1]
    return [parts[0], ...parts.slice(1, -1).map(bullets), bullets(last.slice(0, -2)) + last.slice(-2)].join('-')
  }
  if (s.replace(/-/g, '').length <= 4) return bullets(s)
  return bullets(s.slice(0, -2)) + s.slice(-2)
}

/**
 * Can a voucher be bought for this registration_raw competition? Individual (a kids one too: owner
 * 2026-12-21; a child's entry from it is made by the guardian on the usual rules), paid, with a free
 * place. A team competition never.
 * @param {{ kind: string, priceGrosze: number|null, capacity: number, taken: number, held?: number }} c
 */
export function giftEligible(c) {
  return c.kind === 'individual' && Number(c.priceGrosze) > 0 && freePlaces(c) > 0
}

/**
 * Whether the event page offers „Kup voucher w prezencie”, and for which competitions.
 * The reasons are checked in this order: not_yet (before `from`), off, closed (window not open),
 * too_late (under GIFT_MIN_DAYS_LEFT before the close), full (no eligible competition).
 * @param {object} raw registration_raw / /api/event
 * @param {Date} now
 * @param {string} [from] GIFT_VOUCHERS_FROM
 * @returns {{ open: boolean, competitions: object[], reason: 'not_yet'|'off'|'closed'|'too_late'|'full'|null }}
 */
export function giftOffer(raw, now, from = GIFT_VOUCHERS_FROM) {
  const shut = (reason) => ({ open: false, competitions: [], reason })
  const t = now.getTime()
  const start = Date.parse(from)
  // An unparsable start date fails closed, as create_voucher_order does.
  if (!Number.isFinite(start) || t < start) return shut('not_yet')
  if (raw?.giftVouchers?.enabled !== true) return shut('off')
  const opens = Date.parse(raw.opensAt)
  const closes = Date.parse(raw.closesAt)
  if (!(opens <= t && t < closes)) return shut('closed')
  if (closes - t < GIFT_MIN_DAYS_LEFT * DAY_MS) return shut('too_late')
  const competitions = (raw.competitions ?? []).filter(giftEligible)
  if (competitions.length === 0) return shut('full')
  return { open: true, competitions, reason: null }
}

/**
 * Is a voucher sale possible at all for this request, before anything is read? → null, or the
 * refusal: 'payments' (the money features are off: the kill switch), then 'not_yet' (before
 * `from`; an unparsable date fails closed).
 * @param {{ moneyLive: boolean, now: Date, from?: string }} p
 * @returns {'payments'|'not_yet'|null}
 */
export function voucherSaleGate({ moneyLive, now, from = GIFT_VOUCHERS_FROM }) {
  if (!moneyLive) return 'payments'
  const start = Date.parse(from)
  if (!Number.isFinite(start) || now.getTime() < start) return 'not_yet'
  return null
}

/**
 * The voucher buyer: first and last name (1..80 characters after trimming) and the e-mail address.
 * @param {unknown} input { firstName, lastName, email }
 * @returns {{ value: { firstName: string, lastName: string, email: string } } | { fields: Record<string, string> }}
 */
export function validateVoucherBuyer(input) {
  const b = input && typeof input === 'object' ? input : {}
  const fields = {}
  const name = (key, label) => {
    const v = typeof b[key] === 'string' ? b[key].trim() : ''
    if (v === '') fields[key] = `Wpisz ${label}.`
    else if (CONTROL.test(v)) fields[key] = 'Bez znaków nowej linii i znaków sterujących.'
    else if (codePoints(v) > GIFT_BUYER_NAME_MAX) fields[key] = `Najwyżej ${GIFT_BUYER_NAME_MAX} znaków.`
    return v
  }
  const firstName = name('firstName', 'imię')
  const lastName = name('lastName', 'nazwisko')
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : ''
  if (!isValidEmail(email)) fields.email = EMAIL_INVALID_MESSAGE
  if (Object.keys(fields).length) return { fields }
  return { value: { firstName, lastName, email } }
}

// ---------------------------------------------------------------- organizer changes after a sale (Task 7)

/**
 * The active gift vouchers per competition (get-registration-event's `giftVoucherHolds`, owner/admin):
 * vouchers rows with `holds_slot` (paid, not redeemed, not expired; a pending redemption still holds),
 * each with its one `voucher_competitions` link. → [{ categoryId, name, active, validUntil }] in the
 * competitions' order, `validUntil` the latest (ISO), competitions without one left out.
 * @param {{ valid_until: string, voucher_competitions: { category_id: string }[] }[]} vouchers
 * @param {{ category_id: string, name: string }[]} competitions
 */
export function giftVoucherHoldsOf(vouchers, competitions) {
  const by = new Map()
  for (const v of vouchers ?? []) {
    const categoryId = v.voucher_competitions?.[0]?.category_id
    if (!categoryId) continue
    const until = new Date(v.valid_until).toISOString()
    const h = by.get(categoryId) ?? { active: 0, validUntil: until }
    h.active += 1
    if (until > h.validUntil) h.validUntil = until
    by.set(categoryId, h)
  }
  return (competitions ?? []).filter((c) => by.has(c.category_id))
    .map((c) => ({ categoryId: c.category_id, name: c.name, ...by.get(c.category_id) }))
}

/** „Masz N niewykorzystanych voucherów prezentowych (ważne do DD.MM.RRRR).” */
export function giftVoucherWarningText(active, validUntil) {
  const words = pluralPl(active, 'niewykorzystany voucher prezentowy', 'niewykorzystane vouchery prezentowe',
    'niewykorzystanych voucherów prezentowych')
  return `Masz ${active} ${words} (ważne do ${giftValidUntilLabel(validUntil)}).`
}

const EVENT_WIDE = new Set(['basics.event_date', 'basics.closes_at'])

/**
 * The warning before a change touches sold gift vouchers (owner's requirement): a change of the event
 * date or the registration close concerns every competition, so one line for the event (categoryId
 * null, the sum, the latest valid_until); a limit change one line for its competition. Nothing active,
 * or no such change → [].
 * @param {{ field: string, categoryId?: string }[]} diff changeDiff rows (or the wizard's own)
 * @param {{ categoryId: string, name: string, active: number, validUntil: string }[]} holds giftVoucherHolds
 * @returns {{ categoryId: string|null, name: string|null, active: number, validUntil: string, text: string }[]}
 */
export function giftVoucherWarnings(diff, holds) {
  const active = (holds ?? []).filter((h) => h.active > 0)
  if (!active.length) return []
  const line = (categoryId, name, n, validUntil) => ({ categoryId, name, active: n, validUntil, text: giftVoucherWarningText(n, validUntil) })
  const out = []
  if ((diff ?? []).some((d) => EVENT_WIDE.has(d.field))) {
    const total = active.reduce((sum, h) => sum + h.active, 0)
    const latest = active.map((h) => new Date(h.validUntil).toISOString()).sort().at(-1)
    out.push(line(null, null, total, latest))
  }
  const limits = new Set((diff ?? []).filter((d) => d.field === 'competitions.capacity').map((d) => d.categoryId))
  for (const h of active) if (limits.has(h.categoryId)) out.push(line(h.categoryId, h.name, h.active, new Date(h.validUntil).toISOString()))
  return out
}

// A change of the date or the place reaches the buyers of active vouchers too (a start time does not).
const BUYER_NOTICE_FIELDS = new Set(['basics.event_date', 'basics.town_label', 'basics.place_details', 'basics.lat', 'basics.lng'])

/** Does the opt-in change notice of this diff go to the buyers of active gift vouchers? */
export function noticeReachesBuyers(diff) {
  return (diff ?? []).some((d) => BUYER_NOTICE_FIELDS.has(d.field))
}

/** The 409 voucher_window_locked text: the registration cannot close before the latest valid_until. */
export function voucherWindowLockedMessage(validUntil) {
  return `Nie można skrócić zapisów: niewykorzystane vouchery prezentowe są ważne do ${giftValidUntilLabel(validUntil)}.`
}

/**
 * The event's active gift vouchers (service-role client) → giftVoucherHoldsOf's shape.
 * @param {object} admin supabase-js client (service role)
 * @param {string} eventId
 * @param {{ category_id: string, name: string }[]} competitions the event's competitions, in order
 */
export async function loadGiftVoucherHolds(admin, eventId, competitions) {
  const vouchers = await allRows(() => admin.from('vouchers').select('id, valid_until, voucher_competitions(category_id)')
    .eq('event_id', eventId).eq('holds_slot', true).not('gift_order_id', 'is', null).order('id'))
  return giftVoucherHoldsOf(vouchers, competitions)
}
