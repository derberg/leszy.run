// voucherGuess.js: the event-wide wrong-code cap create-order and register-team share with check-voucher.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  WRONG_PER_EVENT_HOUR, claimWrongCodeSlots, isWrongCodeRefusal, requestCodes, wrongCodeEventKey,
} from '../../../supabase/functions/_shared/registration/voucherGuess.js'

/** A fake admin client: claim_throttle_slot allows `allow` claims (or errors), release_throttle_slot is recorded. */
function fakeAdmin({ allow = Infinity, error = null } = {}) {
  const calls = []
  let n = 0
  return {
    calls,
    rpc: async (fn, args) => {
      calls.push([fn, args])
      if (fn === 'claim_throttle_slot') {
        if (error) return { data: null, error: { message: error } }
        n++
        return { data: [{ allowed: n <= allow, retry_after_sec: 900 }], error: null }
      }
      return { data: null, error: null }
    },
  }
}
const releases = (admin) => admin.calls.filter(([fn]) => fn === 'release_throttle_slot').length

test('V-68c the key and the cap are check-voucher\'s', () => {
  assert.equal(wrongCodeEventKey('e1'), 'voucher-wrong-event:e1')
  assert.equal(WRONG_PER_EVENT_HOUR, 50)
})

test('V-68c requestCodes: distinct normalized codes only', () => {
  assert.deepEqual(requestCodes(['kod-1', 'KOD-1', '', null, undefined, ' kod-2 ']), ['KOD-1', 'KOD-2'])
  assert.deepEqual(requestCodes([]), [])
})

test('V-68c isWrongCodeRefusal: only a judged code', () => {
  for (const m of ['voucher_invalid:0', 'voucher_expired:1', 'voucher_used_up:2', 'voucher_category:0', 'voucher_not_applicable:3']) {
    assert.equal(isWrongCodeRefusal(m), true, m)
  }
  for (const m of ['full', 'price_changed:5100', 'extra_sold_out:0', 'voucher_invalid', '', undefined]) {
    assert.equal(isWrongCodeRefusal(m), false, String(m))
  }
})

test('V-68c claimWrongCodeSlots: one slot per code; settle keeps one for a wrong code, none for anything else', async () => {
  const none = fakeAdmin()
  const zero = await claimWrongCodeSlots(none, 'e1', 0)
  assert.equal(zero.allowed, true)
  await zero.settle(true)
  assert.equal(none.calls.length, 0, 'no code: nothing claimed or released')

  const a = fakeAdmin()
  const two = await claimWrongCodeSlots(a, 'e1', 2)
  assert.equal(two.allowed, true)
  await two.settle(true)
  assert.equal(releases(a), 1, 'a refused code keeps one slot')

  const b = fakeAdmin()
  await (await claimWrongCodeSlots(b, 'e1', 2)).settle(false)
  assert.equal(releases(b), 2, 'accepted codes give every slot back')
})

test('V-68c claimWrongCodeSlots: the cap reached gives back what it took; a throttle that cannot answer refuses (fail closed)', async () => {
  const capped = fakeAdmin({ allow: 1 })
  const r = await claimWrongCodeSlots(capped, 'e1', 2)
  assert.deepEqual(r, { allowed: false, retryAfterSec: 900 })
  assert.equal(releases(capped), 1)

  const down = fakeAdmin({ error: 'PGRST002' })
  const d = await claimWrongCodeSlots(down, 'e1', 1)
  assert.equal(d.allowed, false)
  assert.equal(releases(down), 0)
})
