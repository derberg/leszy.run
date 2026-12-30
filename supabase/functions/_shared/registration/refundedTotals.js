// What dpay has actually paid back per order: the accepted refunds, automatic and organizer alike.
// A refund still pending or unknown has moved no money yet, so it is not counted. And latePaymentOf: whether a
// payment reached an order that had ended. Plain ESM.
import { allRows } from './allRows.js'

const CHUNK = 100

/**
 * @param {object} admin a service-role client
 * @param {string[]} orderIds
 * @returns {Promise<Map<string, number>>} order id → refunded grosze (orders with none are absent)
 */
export async function acceptedRefundTotals(admin, orderIds) {
  const out = new Map()
  for (let i = 0; i < orderIds.length; i += CHUNK) {
    const ids = orderIds.slice(i, i + CHUNK)
    const rows = await allRows(() => admin.from('refunds').select('id, order_id, amount')
      .in('order_id', ids).eq('dpay_status', 'accepted').order('id'))
    for (const r of rows) out.set(r.order_id, (out.get(r.order_id) ?? 0) + r.amount)
  }
  return out
}

// A claimed refund with no answer this long after is stuck (stalled_refunds' own limit).
const STALLED_MS = 15 * 60_000

/**
 * Whether an automatic refund is done or on its way. 'rejected' and 'unknown' are not: nobody can promise that
 * money to the buyer. Too little dpay balance (406) counts only while the job retries it: a retry scheduled or
 * due (next_retry_at), or running (claimed after the last answer). After the last one the job gives up.
 */
function comingBack(r, now) {
  if (r.dpay_status === 'accepted' || r.dpay_status === 'pending') return true
  if (r.dpay_status !== 'insufficient_balance') return false
  if (r.next_retry_at) return true
  const asked = Date.parse(r.requested_at)
  return asked > now - STALLED_MS && !(Date.parse(r.responded_at) >= asked)
}

/**
 * Whether money reached an order that expired or was cancelled, and whether it is going back:
 *   'none'       no payment is recorded, which does not prove that none was made (a late IPN)
 *   'returning'  every payment has its automatic refund, on its way or done
 *   'unclear'    a payment came, and its refund was refused, has no clear answer or does not exist
 *   'unknown'    a read failed: nothing may be said about the money
 * A payment of another amount (alert amount_mismatch) leaves its attempt `created` and has no refund. The
 * attempts are read before the refunds, which confirm_order writes in the same transaction.
 * @param {object} admin a service-role client
 * @param {string} orderId
 */
export async function latePaymentOf(admin, orderId) {
  const read = async (query) => {
    const { data, error } = await query
    if (error) throw error
    return data
  }
  try {
    const mismatch = await read(admin.from('operator_alerts').select('id').eq('order_id', orderId).eq('kind', 'amount_mismatch').limit(1))
    const paid = await read(admin.from('payment_attempts').select('id').eq('order_id', orderId).neq('status', 'created'))
    const refunds = await read(admin.from('refunds').select('payment_attempt_id, dpay_status, next_retry_at, requested_at, responded_at').eq('order_id', orderId).eq('kind', 'automatic'))
    if (!mismatch.length && !paid.length && !refunds.length) return 'none'
    const back = new Set(refunds.filter((r) => comingBack(r, Date.now())).map((r) => r.payment_attempt_id))
    return !mismatch.length && back.size === refunds.length && paid.every((a) => back.has(a.id)) ? 'returning' : 'unclear'
  } catch (err) {
    console.error('late payment read failed:', err?.message)
    return 'unknown'
  }
}
