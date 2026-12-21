// The wrong-code cap of the signed-in routes that judge a voucher code: create-order and register-team.
// A refused code (voucher_invalid, voucher_expired, voucher_used_up, voucher_category) tells a guesser
// something about an organizer-chosen code, so each one spends a slot of the account's own key,
// voucher-wrong-account:<eventId>:<profile id, else the buyer's e-mail> (WRONG_PER_ACCOUNT_HOUR an
// hour). voucher_not_applicable (a valid code on a 0 zł entry) is no wrong guess and spends nothing.
// These routes never touch check-voucher's anonymous event-wide key (voucher-wrong-event:<eventId>):
// anyone can fill that one, and a full one must never turn a correct code away at the order.
// A gift voucher's code is never capped: its random part is 40 bits, and even the organizer, who sees it
// masked (prefix and last 2 characters, maskGiftCode), has 30 bits left to guess, so a cap protects
// nothing, and a paid voucher that met a 429 would lapse unused. Whether a code is a gift voucher of this event is
// decided before any slot is claimed (giftCodes); the lookup tells a guesser nothing.
// The slots are claimed before the code is judged (claim_throttle_slot, one statement each), so
// parallel guesses cannot all pass the cap, and given back (release_throttle_slot) for an accepted
// code and for an answer that judged no code; a failing throttle refuses (fail closed). Admin client.
import { checkAndIncrement } from '../throttle.js'
import { normalizeCode } from './vouchers.js'

export const WRONG_PER_ACCOUNT_HOUR = 20
const HOUR = 3600

/** The account's wrong-code throttle key for an event: the profile id, else the lowercased e-mail. */
export const wrongCodeAccountKey = (eventId, { profileId, email }) =>
  `voucher-wrong-account:${eventId}:${profileId ?? String(email ?? '').trim().toLowerCase()}`

/** The distinct codes a request carries (normalized), in first-seen order. */
export function requestCodes(codes) {
  return [...new Set((codes ?? []).map((c) => normalizeCode(c ?? '')).filter(Boolean))]
}

/** Is an RPC refusal a wrong code (`voucher_<reason>:<index>`)? → the index, else null. */
export function wrongCodeIndex(msg) {
  const m = /^voucher_(invalid|expired|used_up|category):(\d+)$/.exec(msg ?? '')
  return m ? Number(m[2]) : null
}

/** Is an RPC refusal message a wrong code? voucher_not_applicable is not. */
export const isWrongCodeRefusal = (msg) => wrongCodeIndex(msg) !== null

/** The codes among `codes` (normalized) that are gift vouchers of the event, as a Set. */
export async function giftCodes(admin, eventId, codes) {
  if (!codes.length) return new Set()
  const { data, error } = await admin.from('vouchers').select('code')
    .eq('event_id', eventId).in('code', codes).not('gift_order_id', 'is', null)
  if (error) throw error
  return new Set((data ?? []).map((v) => v.code))
}

/**
 * Claims one wrong-code slot of the account per distinct code that is no gift voucher of the event,
 * before the RPC judges them.
 * → { allowed: false, retryAfterSec } when the account's cap is reached (the slots claimed so far go
 *   back), or { allowed: true, settle(refusedCode) }: settle with the code the RPC refused as wrong
 *   keeps one slot when that code was counted (the RPC refuses the first wrong code it meets, the codes
 *   before it were accepted) and gives the rest back; settle(null) gives every slot back.
 */
export async function claimWrongCodeSlots(admin, eventId, account, codes) {
  const distinct = requestCodes(codes)
  const gifts = await giftCodes(admin, eventId, distinct)
  const counted = new Set(distinct.filter((c) => !gifts.has(c)))
  const key = wrongCodeAccountKey(eventId, account)
  let held = 0
  const giveBack = async (count) => {
    for (let i = 0; i < count; i++) {
      const { error } = await admin.rpc('release_throttle_slot', { p_key: key })
      if (error) console.error('voucherGuess: release_throttle_slot:', error.message)
    }
  }
  for (let i = 0; i < counted.size; i++) {
    const claim = await checkAndIncrement(admin, key, WRONG_PER_ACCOUNT_HOUR, { windowSeconds: HOUR })
    if (!claim.allowed) {
      await giveBack(held)
      return { allowed: false, retryAfterSec: claim.retryAfterSec }
    }
    held++
  }
  return {
    allowed: true,
    settle: (refusedCode) => {
      const code = refusedCode == null ? null : normalizeCode(refusedCode)
      return giveBack(code && counted.has(code) ? Math.max(0, held - 1) : held)
    },
  }
}
