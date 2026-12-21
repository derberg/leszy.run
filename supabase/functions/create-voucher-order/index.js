import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { clientIp } from '../_shared/clientIp.js'
import { getSession } from '../_shared/session.js'
import { checkAndIncrement } from '../_shared/throttle.js'
import { verifyCodeAndOpenSession } from '../_shared/verifyCode.js'
import { isEmailRetired, RETIRED_EMAIL_MESSAGE } from '../_shared/deletedEmails.js'
import { clubRegistrationEnabled } from '../_shared/organizer.js'
import { dpayConfig } from '../_shared/dpay.js'
import { isUuid } from '../_shared/registration/organizerEvent.js'
import { isValidSlug } from '../_shared/registration/slug.js'
import { NOT_FOUND, json, orderThrottles, throttled } from '../_shared/registration/registrationRequest.js'
import { DPAY_DOWN, PAYMENTS_OFF, startPaymentAttempt } from '../_shared/registration/orderFlow.js'
import { PAYMENTS_OFF_REFUSAL, giftVouchersFromFor, moneyLiveFor } from '../_shared/registration/moneyLive.js'
import {
  GIFT_FORFEIT_VERSION, SERVICE_REGULAMIN_VERSION, VOUCHER_ORDER_REFUSALS, giftValidUntil, validateGift,
  validateVoucherBuyer, voucherSaleGate,
} from '../_shared/registration/giftVouchers.js'

const FIELDS = 'Popraw zaznaczone pola.'
const ACCEPTANCES = 'Zaznacz wymagane zgody.'

// POST { slug, categoryId, occasion, dedication?, from?, buyer: { firstName, lastName, email }, code?,
//        serviceRegulamin: true, forfeit: true, displayedTotal, shownValidUntil? }
//   → 201 { data: { orderId, redirectUrl } }
// „Kup voucher w prezencie”: a pending voucher order (create_voucher_order) and its dpay transaction, as
// create-order does for an entry. In this order: the kill switch (409 payments), the sale start
// GIFT_VOUCHERS_FROM (409 not_yet), the total (400 invalid_total), the event (404 for a bad slug, an
// unknown or draft event, a disabled club, a competition not of it), the fields (422 fields: the gift,
// the buyer's names and address), both ticks (422 acceptances), the throttles (create-order's), a retired
// address (403), then the session or the e-mail code (401 code_required, the code logs the buyer in), the
// RPC, and the payment. An order that leaves without a redirect is cancelled, except when dpay refused it:
// the 502 names the order, which stays pending (P3-R7).
Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const gate = voucherSaleGate({ moneyLive: moneyLiveFor(req), now: new Date(), from: giftVouchersFromFor(req) })
  if (gate === 'payments') return json(PAYMENTS_OFF_REFUSAL, 409, req)
  if (gate === 'not_yet') return json({ error: VOUCHER_ORDER_REFUSALS.not_yet[1], code: 'not_yet' }, 409, req)

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }
  body = body && typeof body === 'object' ? body : {}

  const { displayedTotal, slug, categoryId, code } = body
  if (!Number.isSafeInteger(displayedTotal) || displayedTotal < 0) {
    return json({ error: 'Odśwież stronę i sprawdź podsumowanie.', code: 'invalid_total' }, 400, req)
  }

  let withCookie = {}
  try {
    // ---- the event and the competition
    if (!isValidSlug(slug) || !isUuid(categoryId)) return json(NOT_FOUND, 404, req)
    const { data: settings, error: rsErr } = await admin.from('registration_settings')
      .select('event_id, club_id, state, closes_at, gift_voucher_days').eq('slug', slug).maybeSingle()
    if (rsErr) throw rsErr
    if (!settings || settings.state === 'draft') return json(NOT_FOUND, 404, req)
    if (!(await clubRegistrationEnabled(admin, settings.club_id))) return json(NOT_FOUND, 404, req)
    const { data: competition, error: cErr } = await admin.from('competitions')
      .select('category_id, event_id').eq('category_id', categoryId.toLowerCase()).maybeSingle()
    if (cErr) throw cErr
    if (!competition || competition.event_id !== settings.event_id) return json(NOT_FOUND, 404, req)

    // ---- the fields and the ticks
    const gift = validateGift({ occasion: body.occasion, dedication: body.dedication, from: body.from })
    const buyer = validateVoucherBuyer(body.buyer)
    if (gift.fields || buyer.fields) {
      return json({ error: FIELDS, code: 'fields', fields: { ...gift.fields, ...buyer.fields } }, 422, req)
    }
    if (body.serviceRegulamin !== true || body.forfeit !== true) {
      return json({ error: ACCEPTANCES, code: 'acceptances' }, 422, req)
    }
    const { email, firstName, lastName } = buyer.value

    // ---- the throttles, a retired address, who buys
    const ip = await clientIp(req)
    for (const t of orderThrottles(ip)(email)) {
      const throttle = await checkAndIncrement(admin, t.key, t.limit, { failOpen: true, windowSeconds: t.windowSeconds })
      if (!throttle.allowed) return throttled(req, throttle.retryAfterSec)
    }
    if (await isEmailRetired(admin, email)) {
      return json({ error: RETIRED_EMAIL_MESSAGE, code: 'email_retired' }, 403, req)
    }
    let profileId
    const session = await getSession(req, admin)
    if (session && session.email?.toLowerCase() === email) {
      profileId = session.userId
    } else {
      if (!code) return json({ error: VOUCHER_ORDER_REFUSALS.session_required[1], code: 'code_required' }, 401, req)
      const verified = await verifyCodeAndOpenSession(admin, { email, code, ip })
      if (!verified.ok) {
        const extra = verified.retryAfterSec ? { 'retry-after': String(verified.retryAfterSec) } : {}
        return json({ error: verified.error, ...(verified.code ? { code: verified.code } : {}) }, verified.status, req, extra)
      }
      profileId = verified.profile.id
      withCookie = { 'Set-Cookie': verified.cookie }
    }
    const answer = (payload, status) => json(payload, status, req, withCookie)

    // A paid voucher order needs dpay; without its settings the order is cancelled below (503).
    let cfg = null
    try {
      cfg = dpayConfig(Deno.env)
    } catch (err) {
      console.error('create-voucher-order:', err?.message)
    }

    // The forfeit tick's date as the page showed it (body.shownValidUntil), stored as the evidence of
    // the tick. Only a date within two days of today's computation is taken (a page left open over
    // midnight); anything else is replaced by the date computed now (the RPC returns the same, from SQL).
    const computedValidUntil = giftValidUntil({
      paidAt: new Date(), days: settings.gift_voucher_days, closesAt: new Date(settings.closes_at),
    })
    const shownMs = typeof body.shownValidUntil === 'string' ? Date.parse(body.shownValidUntil) : NaN
    const shownValidUntil = Number.isFinite(shownMs) && Math.abs(shownMs - computedValidUntil.getTime()) <= 2 * 24 * 3600 * 1000
      ? new Date(shownMs).toISOString()
      : computedValidUntil.toISOString()
    const { data: created, error } = await admin.rpc('create_voucher_order', {
      p_profile_id: profileId,
      p_buyer_email: email,
      p_category_id: competition.category_id,
      p_displayed_total: displayedTotal,
      p_gift: gift.value,
      p_meta: {
        buyerName: `${firstName} ${lastName}`, ip, userAgent: req.headers.get('user-agent') || null,
        serviceRegulaminVersion: SERVICE_REGULAMIN_VERSION, forfeitVersion: GIFT_FORFEIT_VERSION,
        shownValidUntil, giftFrom: giftVouchersFromFor(req),
      },
    })
    if (error) {
      const msg = error.message ?? ''
      if (msg === 'not_found') return answer(NOT_FOUND, 404)
      if (msg === 'session_required') return answer({ error: VOUCHER_ORDER_REFUSALS.session_required[1], code: 'code_required' }, 401)
      if (msg === 'invalid_buyer_email') {
        return answer({ error: FIELDS, code: 'fields', fields: { email: VOUCHER_ORDER_REFUSALS.invalid_buyer_email[1] } }, 422)
      }
      if (msg === 'invalid_gift') return answer({ error: FIELDS, code: 'fields', fields: {} }, 422)
      const changed = /^price_changed:(\d+)$/.exec(msg)
      if (changed) return answer({ error: VOUCHER_ORDER_REFUSALS.price_changed[1], code: 'price_changed', total: Number(changed[1]) }, 409)
      if (VOUCHER_ORDER_REFUSALS[msg]) {
        const [status, text] = VOUCHER_ORDER_REFUSALS[msg]
        return answer({ error: text, code: msg }, status)
      }
      throw error
    }

    const orderId = created.orderId
    const attempt = await startPaymentAttempt(admin, cfg, { orderId, total: created.total, cancelOnFailure: true })
    if (attempt.redirectUrl) return answer({ data: { orderId, redirectUrl: attempt.redirectUrl } }, 201)
    if (attempt.refused === 'dpay_unconfigured') return answer({ error: PAYMENTS_OFF }, 503)
    if (attempt.refused === 'dpay_unavailable') return answer({ error: DPAY_DOWN, code: 'dpay_unavailable', orderId }, 502)
    if (attempt.refused === 'full') return answer({ error: VOUCHER_ORDER_REFUSALS.full[1], code: 'full' }, 409)
    return answer({ error: VOUCHER_ORDER_REFUSALS.closed[1], code: 'closed' }, 409)
  } catch (err) {
    console.error('create-voucher-order error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req, withCookie)
  }
})
