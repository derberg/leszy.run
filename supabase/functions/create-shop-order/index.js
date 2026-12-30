import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { clientIp } from '../_shared/clientIp.js'
import { clubRegistrationEnabled } from '../_shared/organizer.js'
import { dpayConfig } from '../_shared/dpay.js'
import { isValidSlug } from '../_shared/registration/slug.js'
import { NOT_FOUND, json, orderThrottles, verifyBuyer } from '../_shared/registration/registrationRequest.js'
import { DPAY_DOWN, PAYMENTS_OFF, startPaymentAttempt } from '../_shared/registration/orderFlow.js'
import { shopLiveFor } from '../_shared/registration/moneyLive.js'
import { SERVICE_REGULAMIN_VERSION, validateVoucherBuyer } from '../_shared/registration/giftVouchers.js'
import { PICKUP_TEXT_VERSION, SHOP_ORDER_REFUSALS, shopRefusalText, validateShopCart } from '../_shared/registration/shop.js'

const FIELDS = 'Popraw zaznaczone pola.'
const ACCEPTANCES = 'Zaznacz oba wymagane pola.'

// POST { slug, items: [{ variantId, qty }], buyer: { firstName, lastName, email }, code?,
//        serviceRegulamin: true, pickupOnly: true, shownPickup, displayedTotal }
//   → 201 { data: { orderId, redirectUrl } }
//   shownPickup: { place, hours, date } as the page showed it by the pickup tick. Only compared, never
//   stored: another pickup in the database → 409 pickup_changed { error, pickup } for a new tick.
//   displayedTotal: only compared too → 409 price_changed { error, total }.
//   409 extra_sold_out and extra_unavailable name the product and its variant, as stored.
// The extras shop: a pending shop order (create_shop_order, which claims the stock) and its dpay
// transaction, as create-voucher-order does for a voucher and in its order: the shop live (409
// shop_closed), the total (400 invalid_total), the event (404 for a bad slug, an unknown or draft event,
// a disabled club), the cart (422 invalid_cart) and the buyer (422 fields), both ticks (422 acceptances),
// the throttles, a retired address (403), the session or the e-mail code (401 code_required), the RPC,
// the payment. The registration window is never consulted. An order that leaves without a redirect is
// cancelled and gives its stock back, except when dpay refused it: the 502 names the order, which stays
// pending (P3-R7).
Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const refusal = (code, extra = {}) => [{ error: SHOP_ORDER_REFUSALS[code][1], code, ...extra }, SHOP_ORDER_REFUSALS[code][0]]
  if (!shopLiveFor(req)) return json(...refusal('shop_closed'), req)

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }
  body = body && typeof body === 'object' ? body : {}

  const { displayedTotal, slug, code } = body
  if (!Number.isSafeInteger(displayedTotal) || displayedTotal < 0) {
    return json({ error: 'Odśwież stronę i sprawdź podsumowanie.', code: 'invalid_total' }, 400, req)
  }

  let withCookie = {}
  try {
    // ---- the event
    if (!isValidSlug(slug)) return json(NOT_FOUND, 404, req)
    const { data: settings, error: rsErr } = await admin.from('registration_settings')
      .select('event_id, club_id, state').eq('slug', slug).maybeSingle()
    if (rsErr) throw rsErr
    if (!settings || settings.state === 'draft') return json(NOT_FOUND, 404, req)
    if (!(await clubRegistrationEnabled(admin, settings.club_id))) return json(NOT_FOUND, 404, req)

    // ---- the cart, the buyer and the ticks
    const cart = validateShopCart(body.items)
    if (cart.error) return json({ error: cart.error, code: 'invalid_cart' }, 422, req)
    const buyer = validateVoucherBuyer(body.buyer)
    if (buyer.fields) return json({ error: FIELDS, code: 'fields', fields: buyer.fields }, 422, req)
    if (body.serviceRegulamin !== true || body.pickupOnly !== true) {
      return json({ error: ACCEPTANCES, code: 'acceptances' }, 422, req)
    }
    const { email, firstName, lastName } = buyer.value

    // ---- the throttles, a retired address, who buys: create-order's gate (verifyBuyer)
    const ip = await clientIp(req)
    const who = await verifyBuyer(req, admin, { email, code, throttles: orderThrottles(ip) })
    if (who.response) return who.response
    if (who.cookie) withCookie = { 'Set-Cookie': who.cookie }
    const answer = (payload, status) => json(payload, status, req, withCookie)
    const refuse = (...args) => answer(...refusal(...args))

    // The payment needs dpay; without its settings the order is cancelled below (503).
    let cfg = null
    try {
      cfg = dpayConfig(Deno.env)
    } catch (err) {
      console.error('create-shop-order:', err?.message)
    }

    const { data: created, error } = await admin.rpc('create_shop_order', {
      p_profile_id: who.profileId,
      p_buyer_email: email,
      p_event_id: settings.event_id,
      p_items: cart.value,
      p_displayed_total: displayedTotal,
      p_meta: {
        buyerName: `${firstName} ${lastName}`, ip, userAgent: req.headers.get('user-agent') || null,
        serviceRegulaminVersion: SERVICE_REGULAMIN_VERSION, pickupVersion: PICKUP_TEXT_VERSION,
        shownPickup: body.shownPickup ?? null,
      },
    })
    if (error) {
      const msg = error.message ?? ''
      if (msg === 'not_found') return answer(NOT_FOUND, 404)
      if (msg === 'session_required') return answer({ error: SHOP_ORDER_REFUSALS.session_required[1], code: 'code_required' }, 401)
      if (msg === 'invalid_buyer_email') {
        return answer({ error: FIELDS, code: 'fields', fields: { email: SHOP_ORDER_REFUSALS.invalid_buyer_email[1] } }, 422)
      }
      if (msg === 'pickup_changed') {
        const { data: raw, error: rawErr } = await admin.rpc('registration_raw', { p_event_id: settings.event_id })
        if (rawErr) throw rawErr
        // Gone between the two reads: there is nowhere to collect, so the shop is closed.
        return raw?.shopPickup ? refuse('pickup_changed', { pickup: raw.shopPickup }) : refuse('shop_closed')
      }
      const changed = /^price_changed:(\d+)$/.exec(msg)
      if (changed) return refuse('price_changed', { total: Number(changed[1]) })
      if (Object.hasOwn(SHOP_ORDER_REFUSALS, msg)) return refuse(msg, { error: shopRefusalText(msg, error.details) })
      throw error
    }

    const orderId = created.orderId
    const attempt = await startPaymentAttempt(admin, cfg, { orderId, total: created.total, cancelOnFailure: true })
    if (attempt.redirectUrl) return answer({ data: { orderId, redirectUrl: attempt.redirectUrl } }, 201)
    if (attempt.refused === 'dpay_unconfigured') return answer({ error: PAYMENTS_OFF }, 503)
    if (attempt.refused === 'dpay_unavailable') return answer({ error: DPAY_DOWN, code: 'dpay_unavailable', orderId }, 502)
    // The club changed the pickup while dpay answered. The order is cancelled, so the page asks for a new tick.
    if (attempt.refused === 'pickup_changed') return refuse('pickup_changed', { pickup: attempt.pickup })
    // pickup_missing: there is nowhere to collect any more.
    // not_payable: the order's window ended while dpay answered (the last „Zamówienia do” day is over).
    return refuse('shop_closed')
  } catch (err) {
    console.error('create-shop-order error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req, withCookie)
  }
})
