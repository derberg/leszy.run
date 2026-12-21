// The event-wide cap on wrong voucher codes, shared by every place a code is judged: check-voucher,
// create-order and register-team. A refused code (voucher_invalid, voucher_expired, voucher_used_up,
// voucher_category, voucher_not_applicable) tells a guesser something about an organizer-chosen code,
// so each one spends a slot of voucher-wrong-event:<eventId> (WRONG_PER_EVENT_HOUR an hour, the
// guard a guesser cannot rotate around with more addresses or IPs). The slots are claimed before the
// code is judged (claim_throttle_slot, one statement each), so parallel guesses cannot all pass the
// cap, and given back (release_throttle_slot) for an accepted code and for an answer that judged no
// code; a failing throttle refuses (fail closed), as check-voucher does. Runs on the admin client.
import { checkAndIncrement } from '../throttle.js'
import { normalizeCode } from './vouchers.js'

export const WRONG_PER_EVENT_HOUR = 50
const HOUR = 3600

/** The event's wrong-code throttle key. */
export const wrongCodeEventKey = (eventId) => `voucher-wrong-event:${eventId}`

/** The distinct codes a request carries (normalized), in first-seen order. */
export function requestCodes(codes) {
  return [...new Set((codes ?? []).map((c) => normalizeCode(c ?? '')).filter(Boolean))]
}

/** Is an RPC refusal message a judged code (`voucher_<reason>:<index>`)? */
export function isWrongCodeRefusal(msg) {
  return /^voucher_(invalid|expired|used_up|category|not_applicable):\d+$/.test(msg ?? '')
}

/**
 * Claims one wrong-code slot of the event per distinct code (`n`) before the RPC judges them.
 * → { allowed: false, retryAfterSec } when the cap is reached (the slots claimed so far go back), or
 *   { allowed: true, settle(wrong) }: settle(true) keeps one slot (the RPC refuses the first wrong
 *   code it meets, and the codes before it were accepted) and gives the rest back; settle(false)
 *   gives every slot back. With no code nothing is claimed.
 */
export async function claimWrongCodeSlots(admin, eventId, n) {
  const key = wrongCodeEventKey(eventId)
  let held = 0
  const giveBack = async (count) => {
    for (let i = 0; i < count; i++) {
      const { error } = await admin.rpc('release_throttle_slot', { p_key: key })
      if (error) console.error('voucherGuess: release_throttle_slot:', error.message)
    }
  }
  for (let i = 0; i < n; i++) {
    const claim = await checkAndIncrement(admin, key, WRONG_PER_EVENT_HOUR, { windowSeconds: HOUR })
    if (!claim.allowed) {
      await giveBack(held)
      return { allowed: false, retryAfterSec: claim.retryAfterSec }
    }
    held++
  }
  return {
    allowed: true,
    settle: (wrong) => giveBack(wrong ? Math.max(0, held - 1) : held),
  }
}
