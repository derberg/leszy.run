// The voucher invariant of plan 7: a voucher's `used` equals the live registrations
// (pending_payment or confirmed) holding it. A use is released when its registration leaves live as
// cancelled or expired, never on transferred_out (the recipient's new registration takes the voucher
// over) or a partial refund. A gift voucher (gift_order_id) whose redeeming entry was confirmed
// (redeemed_at) keeps used = 1 for good and holds no place; one holding a place is neither redeemed
// nor expired. Every DB test that touches a voucher calls it in afterEach.
import { db, one } from './orders.js'

const LIVE = ['pending_payment', 'confirmed']

/** The live registrations holding the voucher. */
export async function liveVoucherUses(voucherId) {
  const { count, error } = await db().from('registrations').select('id', { count: 'exact', head: true })
    .eq('voucher_id', voucherId).in('status', LIVE)
  if (error) throw error
  return count
}

/** Throws with both numbers when vouchers.used and the live registrations holding it disagree. */
export async function assertVoucherInvariant(voucherId) {
  const voucher = await one('vouchers', { id: voucherId })
  if (!voucher) throw new Error(`Voucher invariant: no voucher ${voucherId}`)
  const live = await liveVoucherUses(voucherId)
  // A gift voucher is spent for good once its redeeming entry is confirmed (redeemed_at): its one use
  // stays taken when that entry is later cancelled, refunded or moved. Before that it follows the rule.
  const gift = voucher.gift_order_id != null
  const expected = gift && voucher.redeemed_at != null ? 1 : live
  if (voucher.used !== expected) {
    throw new Error(`Voucher invariant broken for ${voucher.code} (${voucherId}): used ${voucher.used}, expected ${expected} (live registrations ${live})`)
  }
  if (gift && voucher.redeemed_at != null && voucher.holds_slot) {
    throw new Error(`Voucher invariant broken for ${voucher.code} (${voucherId}): redeemed but still holds a place`)
  }
  if (gift && voucher.holds_slot && (voucher.expired_at != null || voucher.redeemed_at != null)) {
    throw new Error(`Voucher invariant broken for ${voucher.code} (${voucherId}): holds a place while expired or redeemed`)
  }
}
