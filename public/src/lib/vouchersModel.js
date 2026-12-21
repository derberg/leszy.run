// Płatności „Kody rabatowe” (A6, Plan 7): organizer-vouchers' rows as the table shows them, and
// the forms as the request organizer-vouchers takes. The server validates everything; a value the
// form cannot read as a whole number goes as typed, so the 422 names its field.
// Relative paths, not the @registration alias, so node --test loads this file as well.
import { warsawToday } from '../../../supabase/functions/_shared/registration/dates.js'
import { formatPln } from '../../../supabase/functions/_shared/registration/money.js'

/** 'YYYY-MM-DD' → 'd.mm.yyyy' */
const day = (iso) => {
  const [y, m, d] = iso.split('-')
  return `${Number(d)}.${m}.${y}`
}

/**
 * @param {{ id, code, percent, used, maxUses, validUntil: string|null, partner: { name }|null, disabled }} v
 * @param {{ today: string }} o today's Warsaw day: „Ważny do” D lasts through the whole of D
 */
export function voucherView(v, { today }) {
  const state = v.disabled ? 'WYŁĄCZONY'
    : v.used >= v.maxUses ? 'WYKORZYSTANY'
      : v.validUntil && v.validUntil < today ? 'WYGASŁ'
        : null
  return {
    id: v.id,
    code: v.code,
    discount: `−${v.percent}%`,
    uses: `${v.used} / ${v.maxUses}`,
    partner: v.partner?.name ?? '—',
    validUntil: v.validUntil ? day(v.validUntil) : '—',
    state,
    canDisable: !v.disabled,
    canDelete: v.used === 0,
  }
}

const whole = (text) => {
  const t = String(text ?? '').trim()
  return /^\d+$/.test(t) ? Number(t) : t
}
const orNull = (text) => (String(text ?? '').trim() === '' ? null : String(text).trim())

/**
 * „+ Kod” → create's body; with `generate`, „Wygeneruj kody” → generate's (n and a prefix, no code
 * and no limit: generated codes are single-use).
 */
export function voucherRequest(form, { generate = false } = {}) {
  const common = {
    percent: whole(form.percent),
    validUntil: orNull(form.validUntil),
    partnerId: orNull(form.partnerId),
    categoryIds: form.categoryIds ?? [],
  }
  if (generate) return { n: whole(form.n), prefix: orNull(form.prefix), ...common }
  const code = orNull(form.code)
  return { ...(code ? { code } : {}), percent: common.percent, maxUses: whole(form.maxUses), ...common }
}

/** 'YYYY-MM-DD' → 'DD.MM.RRRR' */
const fullDay = (iso) => {
  const [y, m, d] = iso.split('-')
  return `${d}.${m}.${y}`
}

/**
 * One paid gift voucher of organizer-vouchers' `list` (giftVouchers) as „Vouchery prezentowe” shows it.
 * `status` is giftVoucherStatus's word; `active` marks the only state that still holds a place. `code`
 * arrives masked (maskGiftCode on the server, NBK-••••-••RM): never key or act on it, use `id`.
 * @param {{ id, code, competition, buyerName: string|null, paid: number, paidAt: string|null,
 *   validUntil: string|null, status: 'aktywny'|'wykorzystany'|'wygasły'|'zwrócony', lineId: string|null, refundable: boolean }} g
 */
export function giftVoucherView(g) {
  return {
    id: g.id,
    code: g.code,
    competition: g.competition ?? '—',
    buyer: g.buyerName || '—',
    paid: formatPln(g.paid),
    paidAt: g.paidAt ? fullDay(warsawToday(new Date(g.paidAt))) : '—',
    validUntil: g.validUntil ? fullDay(g.validUntil) : '—',
    status: g.status.toLocaleUpperCase('pl-PL'),
    active: g.status === 'aktywny',
    refundable: g.refundable === true && Boolean(g.lineId),
    remindable: g.remindable === true,
    lastReminder: g.lastReminderAt ? fullDay(warsawToday(new Date(g.lastReminderAt))) : null,
  }
}

/**
 * The row RefundDialog takes for a gift voucher: its one voucher line, refunded to the buyer. No
 * entry is named (registrationId null). A redeemed voucher whose entry is confirmed carries that
 * entry's own money lines (`entryLines`, not offered here), so refundCancelsEntry says
 * „i anuluj zgłoszenie” exactly when finish_organizer_refund will cancel it: the voucher line and
 * every paid surcharge back.
 */
export function giftRefundRow(g) {
  const entry = Array.isArray(g.entryLines)
  return {
    id: null,
    name: `Voucher ${g.code}`,
    competition: g.competition,
    paidAmount: g.paid,
    refundUnconfirmed: entry ? (g.entryRefundUnconfirmed ?? 0) : 0,
    lines: [{ id: g.lineId, kind: 'voucher', amount: g.paid, refunded: g.refunded ?? 0, gift: entry }],
    ...(entry ? { entryLines: g.entryLines } : {}),
  }
}
