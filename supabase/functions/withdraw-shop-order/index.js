import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { checkAndIncrement } from '../_shared/throttle.js'
import { isUuid } from '../_shared/registration/organizerEvent.js'
import { orderForSession } from '../_shared/registration/orderAccess.js'
import { json, NOT_FOUND } from '../_shared/registration/registrationRequest.js'
import { validateWithdrawal } from '../_shared/registration/shop.js'
import { sendWithdrawalMail } from '../_shared/registration/shopWithdrawal.js'

// Statements per buyer, per hour (claim_throttle_slot).
const LIMIT = 20
const HOUR = 3600

const CHOOSE = 'Wybierz co najmniej jeden produkt.'
// file_shop_withdrawal's refusals.
const REFUSALS = {
  not_shop: [409, 'Od tej umowy nie można odstąpić na tej stronie. Napisz do organizatora.'],
  not_paid: [409, 'To zamówienie nie jest opłacone, więc nie ma od czego odstępować.'],
  nothing_left: [409, 'Pieniądze za te produkty zostały już zwrócone w całości.'],
  invalid_lines: [422, CHOOSE],
}

// POST { orderId, lineIds: [order_lines.id], name, email }
//   → 200 { data: { withdrawals: [{ withdrawnAt, email, items: [{ lineId, name, variant, qty, amount }] }],
//           receipt: 'sent' | 'unsent' } }
// „Odstąp od umowy tutaj” of a paid extras shop order (Article 11a of Directive 2011/83/EU). The statement
// is stored first, dated by the database, and never refused for time; then the receipt goes to `email` and
// the statement to the club. No money or stock moves. A repeat files nothing: it answers the statements the
// products are already in. `receipt` is 'unsent' when a receipt did not go out: registration-jobs sends it.
// Not behind the shop's switch: whoever has a paid order may withdraw from it.
// 401 without a session; 404 for an unknown order or anybody else's, as order-status; 422 fields { name,
// email } or invalid_lines; 409 not_shop / not_paid / nothing_left; 429 past LIMIT an hour.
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
    const throttle = await checkAndIncrement(admin, `shop-withdraw:${session.userId}`, LIMIT, { failOpen: true, windowSeconds: HOUR })
    if (!throttle.allowed) {
      return json({ error: 'Zbyt wiele prób. Spróbuj ponownie później.' }, 429, req, { 'retry-after': String(throttle.retryAfterSec) })
    }
    const orderId = body?.orderId
    if (!isUuid(orderId) || !(await orderForSession(admin, orderId, session))) return json(NOT_FOUND, 404, req)

    const { value, fields } = validateWithdrawal(body)
    if (fields) return json({ error: 'Popraw zaznaczone pola.', code: 'fields', fields }, 422, req)
    if (!value) return json({ error: CHOOSE, code: 'invalid_lines' }, 422, req)

    const { data: filed, error } = await admin.rpc('file_shop_withdrawal', {
      p_order_id: orderId, p_profile_id: session.userId, p_line_ids: value.lineIds, p_name: value.name, p_email: value.email,
    })
    if (error) {
      if (error.message === 'not_found') return json(NOT_FOUND, 404, req)
      const refusal = REFUSALS[error.message]
      if (!refusal) throw error
      return json({ error: refusal[1], code: error.message }, refusal[0], req)
    }
    const [sent] = filed.created
      ? await Promise.all([sendWithdrawalMail(admin, filed.created, 'receipt'), sendWithdrawalMail(admin, filed.created, 'club')])
      : [true]
    const earlier = filed.withdrawals.filter((w) => w.id !== filed.created)
    return json({
      data: {
        withdrawals: filed.withdrawals.map(({ withdrawnAt, email, items }) => ({ withdrawnAt, email, items })),
        receipt: sent && earlier.every((w) => w.receiptSentAt) ? 'sent' : 'unsent',
      },
    }, 200, req)
  } catch (err) {
    console.error('withdraw-shop-order error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
