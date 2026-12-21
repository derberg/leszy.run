import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { clientIp } from '../_shared/organizer.js'
import { dpayConfig } from '../_shared/dpay.js'
import {
  json, PENDING_ORDER, TEAM_REFUSALS, orderThrottles, prepareRegistration, rpcPeople, teamAttemptRefusal, teamRefusal, throttled,
} from '../_shared/registration/registrationRequest.js'
import {
  ownPendingOrder, sendOrderConfirmation, sendTeamConfirmation, startPaymentAttempt,
} from '../_shared/registration/orderFlow.js'
import { issueConsentRequests, issueOrderConsentRequests } from '../_shared/registration/consentRequests.js'
import { claimWrongCodeSlots, isWrongCodeRefusal } from '../_shared/registration/voucherGuess.js'

// POST { categoryId, teamName, members: [{ person, leg?, guardianConsent? }], membersConsent,
//        acceptedConsentIds, serviceRegulamin, displayedTotal, code?, website?, voucherCode?, donation? }
//   (Plan 7: the team's voucherCode is the team line's; each member may carry extras [{ variantId, qty }])
//   → 201 { data: { orderId, teamId, redirectUrl } }, or { data: { teamId, status: 'confirmed' } }
//     (with orderId for a 0 zł fee on a paid event, D5-23).
// Member 0 is the captain: the session must be that address, otherwise the e-mail code for it logs
// them in and sets the cookie. A filled `website` is the form's honeypot, answered as
// auth-request-code answers it, with nothing written. create_team_registration writes the team in
// one transaction; a paid team claims no slot until its fee lands (P3-R15). The status decides what
// follows, never the orderId: a 0 zł team has an order and goes nowhere near dpay. No e-mail goes
// out before payment: a paid team's confirmation and consent requests come from settleConfirmOutcome.
// An order that leaves without a redirect is cancelled, which frees the name (P3-R7, D5-24), except when
// dpay refused the transaction: then it stays pending and the 502 names it for the order page. A resubmit
// while this captain's team waits for payment answers 409 pending_order with its id, also when
// their own pending team is what holds the name.
// A team's voucherCode spends the account's own wrong-code cap (voucherGuess.js:
// voucher-wrong-account:<eventId>:<account>), never check-voucher's anonymous event cap; a gift
// voucher's code is never capped. The slot is claimed before create_team_registration judges the code
// and kept only when it refuses it as wrong; past the cap the answer is check-voucher's 429, and a
// throttle that cannot answer refuses.
Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }

  if (body?.website) return json({ success: true }, 200, req)

  const { displayedTotal } = body ?? {}
  if (!Number.isSafeInteger(displayedTotal) || displayedTotal < 0) {
    return json({ error: 'Odśwież stronę i sprawdź podsumowanie.', code: 'invalid_total' }, 400, req)
  }

  let withCookie = {}
  try {
    const ip = await clientIp(req)
    const prepared = await prepareRegistration(req, admin, body, {
      team: true,
      // A paid team waits for PAID_REGISTRATION_ENABLED while the money features are off (flags.js).
      pricing: (settings, cart, { moneyLive }) => (!moneyLive && settings.pricing_mode !== 'free' ? 'payments' : null),
      refusals: TEAM_REFUSALS,
      throttles: orderThrottles(ip),
    })
    if (prepared.response) return prepared.response
    const { competition, settings, people, teamName, consentIds, email, profileId, buyerName, cart } = prepared
    withCookie = prepared.withCookie
    const answer = (payload, status) => json(payload, status, req, withCookie)

    // A team that needs no payment never reaches dpay, so missing settings only refuse a paid one.
    let cfg = null
    try {
      cfg = dpayConfig(Deno.env)
    } catch (err) {
      console.error('register-team:', err?.message)
    }

    const slots = await claimWrongCodeSlots(admin, settings.event_id, { profileId, email }, [cart.voucherCode])
    if (!slots.allowed) return throttled(req, slots.retryAfterSec, withCookie)

    const { data: created, error } = await admin.rpc('create_team_registration', {
      p_category_id: competition.category_id,
      p_team_name: teamName,
      p_members: rpcPeople(people),
      p_profile_id: profileId,
      p_buyer_email: email,
      p_displayed_total: displayedTotal,
      p_meta: {
        consentIds, buyerName, ip, userAgent: req.headers.get('user-agent') || null,
        donation: cart.donation, ...(cart.voucherCode ? { voucherCode: cart.voucherCode } : {}),
      },
    })
    await slots.settle(error && isWrongCodeRefusal(error.message) ? cart.voucherCode : null)
    if (error) {
      const msg = error.message ?? ''
      if (msg === 'team_name_taken' || /^duplicate:\d+$/.test(msg)) {
        const pendingId = await ownPendingOrder(admin, settings.event_id, people, profileId)
        if (pendingId) return answer({ error: PENDING_ORDER, code: 'pending_order', orderId: pendingId }, 409)
      }
      const refused = await teamRefusal(admin, error, { competition, people, email, settings, cart })
      if (refused) return answer(refused[1], refused[0])
      throw error
    }

    const { orderId, teamId } = created
    if (created.status === 'confirmed') {
      if (orderId) {
        await sendOrderConfirmation(admin, orderId)
        await issueOrderConsentRequests(admin, orderId, { registeredBy: buyerName })
      } else {
        await sendTeamConfirmation(admin, teamId, email)
        // Every adult member, and every child whose parent is not the captain (their request goes to
        // that parent): issueConsentRequests takes only the rows awaiting consent.
        await issueConsentRequests(admin, created.registrations.map((r) => r.id), { registeredBy: buyerName })
      }
      return answer({ data: { teamId, status: 'confirmed', ...(orderId ? { orderId } : {}) } }, 201)
    }

    const attempt = await startPaymentAttempt(admin, cfg, { orderId, total: created.total, cancelOnFailure: true })
    if (attempt.redirectUrl) return answer({ data: { orderId, teamId, redirectUrl: attempt.redirectUrl } }, 201)
    const [status, refusedBody] = teamAttemptRefusal(attempt.refused)
    // dpay refused: the order stays pending, and the page sends the captain to its „Zapłać”.
    return answer(attempt.refused === 'dpay_unavailable' ? { ...refusedBody, orderId } : refusedBody, status)
  } catch (err) {
    console.error('register-team error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req, withCookie)
  }
})
