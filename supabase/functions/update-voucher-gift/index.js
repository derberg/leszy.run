import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { checkAndIncrement } from '../_shared/throttle.js'
import { isUuid } from '../_shared/registration/organizerEvent.js'
import { orderForSession } from '../_shared/registration/orderAccess.js'
import { json, NOT_FOUND } from '../_shared/registration/registrationRequest.js'
import { VOUCHER_GIFT_REFUSALS, validateGift } from '../_shared/registration/giftVouchers.js'

// Edits per voucher order and hour (claim_throttle_slot; refused when the counter is unavailable).
const GIFT_EDIT_LIMIT = 30
const HOUR = 3600
const FIELDS = VOUCHER_GIFT_REFUSALS.invalid_gift[1]

// POST { orderId, occasion, dedication?, from? } → 200 { data: { occasion, dedication, from } }
// The buyer of a gift voucher changes its occasion, dedication and „Od kogo” on the order page while
// the voucher is unused (update_voucher_gift checks that under the order and voucher locks). Who may
// call it is who may read the order page: the buyer's session (orderForSession). 401 without a
// session; 404 for an unknown order, anybody else's, or a voucher order not paid yet; 429 past
// GIFT_EDIT_LIMIT an hour; 422 fields (validateGift); 409 voucher_used.
Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }

  try {
    const session = await getSession(req, admin)
    if (!session) return json({ error: 'Authorization required' }, 401, req)
    const orderId = body?.orderId
    if (!isUuid(orderId)) return json(NOT_FOUND, 404, req)
    const head = await orderForSession(admin, orderId, session, 'id')
    if (!head || head.kind !== 'voucher') return json(NOT_FOUND, 404, req)

    // Counted after the ownership check, so nobody else can spend the buyer's edits.
    const throttle = await checkAndIncrement(admin, `voucher-gift:${orderId}`, GIFT_EDIT_LIMIT, { failOpen: false, windowSeconds: HOUR })
    if (!throttle.allowed) {
      return json({ error: 'Zbyt wiele prób. Spróbuj ponownie później.' }, 429, req,
        { 'retry-after': String(throttle.retryAfterSec) })
    }

    const gift = validateGift({ occasion: body.occasion, dedication: body.dedication, from: body.from })
    if (gift.fields) return json({ error: FIELDS, code: 'fields', fields: gift.fields }, 422, req)

    const { data, error } = await admin.rpc('update_voucher_gift', {
      p_order_id: orderId, p_profile_id: session.userId, p_gift: gift.value,
    })
    if (error) {
      const refusal = VOUCHER_GIFT_REFUSALS[error.message]
      if (!refusal) throw error
      if (error.message === 'not_found') return json(NOT_FOUND, 404, req)
      if (error.message === 'invalid_gift') return json({ error: FIELDS, code: 'fields', fields: {} }, 422, req)
      return json({ error: refusal[1], code: error.message }, refusal[0], req)
    }
    return json({ data }, 200, req)
  } catch (err) {
    console.error('update-voucher-gift error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
