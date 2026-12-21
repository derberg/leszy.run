// voucherGuess.js: the per-account wrong-code cap of create-order and register-team (never
// check-voucher's anonymous event cap); gift voucher codes are never capped.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  WRONG_PER_ACCOUNT_HOUR, claimWrongCodeSlots, isWrongCodeRefusal, requestCodes, wrongCodeAccountKey, wrongCodeIndex,
} from '../../../supabase/functions/_shared/registration/voucherGuess.js'

/**
 * A fake admin client: claim_throttle_slot allows `allow` claims (or errors), release_throttle_slot is
 * recorded, and the vouchers read answers `gifts` (the event's gift voucher codes) or `giftError`.
 */
function fakeAdmin({ allow = Infinity, error = null, gifts = [], giftError = null } = {}) {
  const calls = []
  const reads = []
  let n = 0
  const query = () => {
    const q = { filters: [] }
    const chain = {
      select: (cols) => { q.cols = cols; return chain },
      eq: (c, v) => { q.filters.push(['eq', c, v]); return chain },
      in: (c, v) => { q.filters.push(['in', c, v]); return chain },
      not: (c, op, v) => { q.filters.push(['not', c, op, v]); return chain },
      then: (resolve) => {
        reads.push(q)
        const codes = q.filters.find(([k]) => k === 'in')[2]
        resolve(giftError
          ? { data: null, error: { message: giftError } }
          : { data: codes.filter((c) => gifts.includes(c)).map((code) => ({ code })), error: null })
      },
    }
    return chain
  }
  return {
    calls,
    reads,
    from: (table) => { assert.equal(table, 'vouchers'); return query() },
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
const claims = (admin) => admin.calls.filter(([fn]) => fn === 'claim_throttle_slot')
const account = { profileId: 'p1', email: 'Ola@Example.PL' }

test('V-68c the key is the account\'s own, never check-voucher\'s event key; 20 an hour', () => {
  assert.equal(wrongCodeAccountKey('e1', account), 'voucher-wrong-account:e1:p1')
  assert.equal(wrongCodeAccountKey('e1', { profileId: null, email: ' Ola@Example.PL ' }), 'voucher-wrong-account:e1:ola@example.pl')
  assert.equal(WRONG_PER_ACCOUNT_HOUR, 20)
})

test('V-68c requestCodes: distinct normalized codes only', () => {
  assert.deepEqual(requestCodes(['kod-1', 'KOD-1', '', null, undefined, ' kod-2 ']), ['KOD-1', 'KOD-2'])
  assert.deepEqual(requestCodes([]), [])
})

test('V-68c isWrongCodeRefusal: only a wrong code; voucher_not_applicable (a valid code on a 0 zł entry) is not', () => {
  for (const m of ['voucher_invalid:0', 'voucher_expired:1', 'voucher_used_up:2', 'voucher_category:0']) {
    assert.equal(isWrongCodeRefusal(m), true, m)
  }
  for (const m of ['voucher_not_applicable:3', 'voucher_not_applicable:0', 'full', 'price_changed:5100',
    'extra_sold_out:0', 'voucher_invalid', '', undefined]) {
    assert.equal(isWrongCodeRefusal(m), false, String(m))
  }
  assert.equal(wrongCodeIndex('voucher_category:2'), 2)
  assert.equal(wrongCodeIndex('voucher_not_applicable:2'), null)
})

test('V-68c claimWrongCodeSlots: one account slot per code; settle keeps one for a counted wrong code, none otherwise', async () => {
  const none = fakeAdmin()
  const zero = await claimWrongCodeSlots(none, 'e1', account, [])
  assert.equal(zero.allowed, true)
  await zero.settle('ANY-CODE')
  assert.equal(none.calls.length, 0, 'no code: nothing claimed or released')
  assert.equal(none.reads.length, 0, 'no code: no lookup')

  const a = fakeAdmin()
  const two = await claimWrongCodeSlots(a, 'e1', account, ['kod-1', 'KOD-2'])
  assert.equal(two.allowed, true)
  assert.deepEqual(claims(a).map(([, args]) => args.p_key), ['voucher-wrong-account:e1:p1', 'voucher-wrong-account:e1:p1'])
  await two.settle('kod-2')
  assert.equal(releases(a), 1, 'a refused code keeps one slot')

  const b = fakeAdmin()
  await (await claimWrongCodeSlots(b, 'e1', account, ['KOD-1', 'KOD-2'])).settle(null)
  assert.equal(releases(b), 2, 'accepted codes (or no code judged) give every slot back')
})

test('V-68c claimWrongCodeSlots: a gift voucher code of the event is never counted', async () => {
  const a = fakeAdmin({ gifts: ['GIFT-1234'] })
  const r = await claimWrongCodeSlots(a, 'e1', account, ['gift-1234', 'KOD-1'])
  assert.equal(claims(a).length, 1, 'only the organizer code claims a slot')
  assert.deepEqual(a.reads[0].filters, [['eq', 'event_id', 'e1'], ['in', 'code', ['GIFT-1234', 'KOD-1']], ['not', 'gift_order_id', 'is', null]])
  await r.settle('GIFT-1234')
  assert.equal(releases(a), 1, 'a refused gift code keeps nothing')

  // Only gift codes: nothing claimed, so even a full account cap never refuses them.
  const full = fakeAdmin({ gifts: ['GIFT-1234'], allow: 0 })
  const g = await claimWrongCodeSlots(full, 'e1', account, ['GIFT-1234'])
  assert.equal(g.allowed, true)
  assert.equal(claims(full).length, 0)
})

test('V-68c claimWrongCodeSlots: the cap reached gives back what it took; a throttle or lookup that cannot answer refuses (fail closed)', async () => {
  const capped = fakeAdmin({ allow: 1 })
  const r = await claimWrongCodeSlots(capped, 'e1', account, ['KOD-1', 'KOD-2'])
  assert.deepEqual(r, { allowed: false, retryAfterSec: 900 })
  assert.equal(releases(capped), 1)

  const down = fakeAdmin({ error: 'PGRST002' })
  const d = await claimWrongCodeSlots(down, 'e1', account, ['KOD-1'])
  assert.equal(d.allowed, false)
  assert.equal(releases(down), 0)

  await assert.rejects(claimWrongCodeSlots(fakeAdmin({ giftError: 'boom' }), 'e1', account, ['KOD-1']))
})
