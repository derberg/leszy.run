// moneyFeaturesLive (flags.js) for an edge function's request: the function's own SUPABASE_URL and
// REGISTRATION_MONEY_TEST, and the request's x-registration-money header.
import { MONEY_OFF_HEADER, MONEY_TEST_ENV, localTestSwitchOn, moneyFeaturesLive } from './flags.js'
import { GIFT_VOUCHERS_FROM } from './giftVouchers.js'
import { shopLive } from './shop.js'

/** @param {Request} req */
export function moneyLiveFor(req) {
  const env = globalThis.Deno?.env
  return moneyFeaturesLive({
    supabaseUrl: env?.get('SUPABASE_URL'),
    testSwitch: env?.get(MONEY_TEST_ENV),
    offHeader: req?.headers?.get?.(MONEY_OFF_HEADER) ?? null,
  })
}

/**
 * Is the extras shop live for this request (shop.js shopLive)? Until SHOP_FLAG is on, only on the local
 * test stack, where `x-registration-money: off` closes it for one request.
 * @param {Request} req
 */
export function shopLiveFor(req) {
  const env = globalThis.Deno?.env
  const testSwitch = localTestSwitchOn({ supabaseUrl: env?.get('SUPABASE_URL'), testSwitch: env?.get(MONEY_TEST_ENV) })
    && req?.headers?.get?.(MONEY_OFF_HEADER) !== 'off'
  return shopLive({ moneyLive: moneyLiveFor(req), testSwitch })
}

// Gift vouchers go on sale on GIFT_VOUCHERS_FROM (the regulamin's effective date). The local test
// stack moves that date: the function env GIFT_VOUCHERS_FROM_TEST (tests/registration/functions.env), and
// for one request the x-gift-vouchers-from header. Both count only where the local test switch is on
// (REGISTRATION_MONEY_TEST=on on an http:// local SUPABASE_URL), never on a deployed project.
export const GIFT_FROM_TEST_ENV = 'GIFT_VOUCHERS_FROM_TEST'
export const GIFT_FROM_TEST_HEADER = 'x-gift-vouchers-from'

/**
 * The date gift voucher sales start for this request: GIFT_VOUCHERS_FROM, or the local test override.
 * @param {Request} req
 * @returns {string}
 */
export function giftVouchersFromFor(req) {
  const env = globalThis.Deno?.env
  if (!localTestSwitchOn({ supabaseUrl: env?.get('SUPABASE_URL'), testSwitch: env?.get(MONEY_TEST_ENV) })) {
    return GIFT_VOUCHERS_FROM
  }
  return req?.headers?.get?.(GIFT_FROM_TEST_HEADER) || env?.get(GIFT_FROM_TEST_ENV) || GIFT_VOUCHERS_FROM
}

/** The 409 every money path answers while the features are off. */
export const PAYMENTS_OFF_REFUSAL = { error: 'Płatności online będą dostępne wkrótce.', code: 'payments' }

/**
 * registration_raw as a runner may see it with the money features off: no donations, no extras, no
 * gift vouchers („Kup voucher w prezencie” hidden; the validity stays).
 * The same strip /api/event applies (public/src/lib/moneyFeatures.js withoutMoneyFeatures), for
 * the organizer's „Podgląd jako zawodnik” (preview-registration-event, Plan 7 follow-up NB-3).
 */
export function rawWithoutMoneyFeatures(raw) {
  return raw ? { ...raw, donationsEnabled: false, extras: [], giftVouchers: { ...(raw.giftVouchers ?? {}), enabled: false } } : raw
}

/**
 * A staged payload (registration_pending_changes.payload) with the money features off: no staged
 * extras, no staged donations switch and no staged gift voucher switch, so mergePending cannot bring
 * any of them back into the preview.
 * The rest of the staged sections is untouched. The input is not changed.
 */
export function payloadWithoutMoneyFeatures(payload) {
  if (!payload || typeof payload !== 'object') return payload
  const { extras: _extras, ...rest } = payload
  if (rest.basics && typeof rest.basics === 'object' && 'donations_enabled' in rest.basics) {
    const { donations_enabled: _donations, ...basics } = rest.basics
    rest.basics = basics
  }
  if (rest.payments && typeof rest.payments === 'object' && 'gift_vouchers_enabled' in rest.payments) {
    const { gift_vouchers_enabled: _gift, ...payments } = rest.payments
    rest.payments = payments
  }
  return rest
}

/**
 * Whether save-registration-section refuses this section's validated value (PAYMENTS_OFF_REFUSAL)
 * because it switches a money feature on while the features are off: „Vouchery na prezent”
 * (`payments.gift_vouchers_enabled: true`). Switching it off is always allowed.
 * @param {string} section
 * @param {object|null} value validateSection's value (column names)
 * @param {boolean} moneyLive moneyLiveFor(req)
 */
export function moneySettingRefused(section, value, moneyLive) {
  return !moneyLive && section === 'payments' && value?.gift_vouchers_enabled === true
}
