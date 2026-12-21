// Gift voucher fixtures for the LOCAL stack: the organizer's setting written directly, a voucher order
// through create_voucher_order as service_role (the way create-voucher-order calls it), a paid one, and
// the held-places invariant every gift voucher test runs in afterEach.
import postgres from 'postgres'
import { localEnv } from './stack.js'
import { attemptFor, confirmOk, db, one, profileFor, rpc, runnerEmail } from './orders.js'
import {
  GIFT_FORFEIT_VERSION, SERVICE_REGULAMIN_VERSION, giftValidUntil,
} from '../../../supabase/functions/_shared/registration/giftVouchers.js'

// Sales started long ago: the tests never wait for GIFT_VOUCHERS_FROM.
export const GIFT_FROM_PAST = '2020-01-01T00:00:00+01:00'

/** „Vouchery na prezent” on, with `days` of validity (registration_settings, directly). */
export async function enableGiftVouchers(eventId, { days = 30 } = {}) {
  const { error } = await db().from('registration_settings')
    .update({ gift_vouchers_enabled: true, gift_voucher_days: days }).eq('event_id', eventId)
  if (error) throw error
}

/** create_voucher_order's p_meta as create-voucher-order sends it; `over` replaces any key. */
export async function voucherMeta(eventId, over = {}) {
  const rs = await one('registration_settings', { event_id: eventId })
  const shown = giftValidUntil({ paidAt: new Date(), days: rs.gift_voucher_days, closesAt: new Date(rs.closes_at) })
  return {
    buyerName: 'Ola Leśna', ip: '203.0.113.9', userAgent: 'test',
    serviceRegulaminVersion: SERVICE_REGULAMIN_VERSION, forfeitVersion: GIFT_FORFEIT_VERSION,
    shownValidUntil: shown.toISOString(), giftFrom: GIFT_FROM_PAST, ...over,
  }
}

/**
 * create_voucher_order → the raw RPC result ({ data, error }). The buyer is the profile of `email`
 * (created when missing), or `profileId`. `displayedTotal` defaults to the competition's price.
 */
export async function createVoucherOrder(event, {
  categoryId = event.categoryIds[0], email = runnerEmail('gift'), profileId, gift = { occasion: 'prezent' },
  displayedTotal = event.prices?.[categoryId], meta = {},
} = {}) {
  return rpc('create_voucher_order', {
    p_profile_id: profileId ?? await profileFor(email),
    p_buyer_email: email,
    p_category_id: categoryId,
    p_displayed_total: displayedTotal,
    p_gift: gift,
    p_meta: await voucherMeta(event.eventId, meta),
  })
}

/** create_voucher_order that must succeed → { orderId, total, expiresAt, validUntil }. */
export async function buyVoucher(event, opts) {
  const r = await createVoucherOrder(event, opts)
  if (r.error) throw new Error(`create_voucher_order: ${r.error.message}`)
  return r.data
}

/**
 * A voucher order bought, a dpay attempt and its confirmation → { orderId, voucher } (the vouchers row
 * the payment issued, confirm_order's voucher branch). No e-mail: the settle path is not run.
 */
export async function paidVoucher(event, opts) {
  const { orderId, total } = await buyVoucher(event, opts)
  const att = await attemptFor(orderId, total)
  const r = await confirmOk(orderId, att.txn, total)
  if (r.outcome !== 'voucher_issued') throw new Error(`paidVoucher: ${r.outcome}`)
  return { orderId, voucher: await one('vouchers', { gift_order_id: orderId }) }
}

/** Throws with both numbers when competitions.held and the gift vouchers holding a place in it disagree. */
export async function assertHeldInvariant(categoryId) {
  const competition = await one('competitions', { category_id: categoryId })
  if (!competition) throw new Error(`Held invariant: no competition ${categoryId}`)
  const { data: links, error } = await db().from('voucher_competitions').select('voucher_id').eq('category_id', categoryId)
  if (error) throw error
  const ids = links.map((l) => l.voucher_id)
  let holding = 0
  if (ids.length) {
    const { count, error: vErr } = await db().from('vouchers').select('id', { count: 'exact', head: true })
      .in('id', ids).eq('holds_slot', true)
    if (vErr) throw vErr
    holding = count
  }
  if (competition.held !== holding) {
    throw new Error(`Held invariant broken for ${categoryId}: held ${competition.held}, holding gift vouchers ${holding}`)
  }
}

/**
 * Moves a gift voucher's valid_until (the expiry and reminder tests). vouchers_gift_guard refuses the
 * change to paid goods, so it is switched off for this one transaction only (ALTER TABLE takes an
 * exclusive lock, so no other session ever sees the guard off). LOCAL stack only (localEnv).
 */
export async function setValidUntil(voucherId, validUntil) {
  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  try {
    await sql.begin(async (tx) => {
      await tx`ALTER TABLE public.vouchers DISABLE TRIGGER vouchers_gift_guard`
      await tx`UPDATE public.vouchers SET valid_until = ${new Date(validUntil).toISOString()} WHERE id = ${voucherId}`
      await tx`ALTER TABLE public.vouchers ENABLE TRIGGER vouchers_gift_guard`
    })
  } finally {
    await sql.end()
  }
}

/**
 * Lock-order probe (LOCAL stack only). A second session takes `hold(tx)` (a FOR UPDATE on one row) and
 * keeps it; `call()` starts the RPC under test, which must then wait on that row. While it waits,
 * `probe(tx)` (a FOR UPDATE NOWAIT on a row the RPC needs after the held one in the global lock order)
 * runs in a third session: `free` is true when that row is not locked yet. Then the hold is released
 * and the RPC finishes → { free, result }.
 */
export async function lockProbe({ hold, call, probe }) {
  const sql = postgres(localEnv().dbUrl, { max: 2, onnotice: () => {} })
  const holder = await sql.reserve()
  const prober = await sql.reserve()
  let pending
  try {
    await holder`BEGIN`
    await hold(holder)
    const [{ pid }] = await holder`SELECT pg_backend_pid() AS pid`
    let settled
    pending = call().then((r) => { settled = r; return r })
    let blocked = false
    for (let i = 0; i < 400 && !blocked; i++) {
      const [{ n }] = await prober`SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid}::int = ANY (pg_blocking_pids(pid))`
      blocked = n > 0
      if (!blocked) await new Promise((r) => setTimeout(r, 25))
    }
    if (!blocked) throw new Error(`lockProbe: the call never waited on the held row (${settled ? JSON.stringify(settled) : 'still running'})`)
    let free = true
    await prober`BEGIN`
    try {
      await probe(prober)
    } catch (e) {
      if (e.code !== '55P03') throw e
      free = false
    }
    await prober`ROLLBACK`
    await holder`ROLLBACK`
    return { free, result: await pending }
  } finally {
    holder.release()
    prober.release()
    await sql.end()
    await pending
  }
}
