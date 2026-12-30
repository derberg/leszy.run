// The payment window jobs (plan 3, task 7), run by the registration-jobs edge function
// (supabase/functions/registration-jobs/index.js); here so a Node test can run them with or
// without dpay settings.
import { dpayConfig, transactionDetails } from '../dpay.js'
import { SENDGRID_TIMEOUT_MS, sendEmail } from '../email.js'
import { operatorAlertEmail, orderExpiredEmail, paymentReminderEmail, payoutChangedAlertEmail, refundsMadeEmail } from './emails.js'
import {
  checkAttemptsAtDpay, executeRefund, loadOrderView, refundLedger, logPaymentEvent, orderEmailArgs, orderMailTags, raiseAlert, sendOrderConfirmation,
} from './orderFlow.js'
import { issueConsentRequestsReport, rotateAndSend } from './consentRequests.js'
import { notifyRefundRunner, refundNoticeArgs } from './refundNotice.js'
import { resendTransferEmails } from './transfers.js'
import { sendSurchargeEmail, sendSurchargeExpired } from './competitionChangeMail.js'
import { sendAgreementNotices } from './agreementNotices.js'
import { isEmailRetired } from '../deletedEmails.js'
import { mailTags } from '../emailTags.js'
import { giftVoucherReminderEmail } from './giftVoucherMail.js'
import { giftVoucherLink } from './giftVouchers.js'
import { shopPickupChangedEmail } from './shopMail.js'
import { sendWithdrawalMail } from './shopWithdrawal.js'

// The payment window jobs (plan 3, task 7). pg_cron POSTs here every 15 minutes through pg_net
// (job `registration-jobs`) with the header x-jobs-secret = REGISTRATION_JOBS_SECRET; anything
// else gets 404, as if the function did not exist (also when the secret is not configured).
// Order expiry itself is SQL (expire_orders and release_orphan_orders, every 5 minutes); this does
// what needs dpay or e-mail.
//
// A run has a time budget (BUDGET_MS, 90 s, under pg_net's 120 s timeout and the edge runtime's
// wall clock). Steps run cheapest and most critical first, each checks what is left, and whatever
// does not fit is left for the next run (its rows stay unclaimed):
//   1. the operator digest: every alert not e-mailed yet
//   2. stalled refunds (P3-R10, review I1), automatic and organizer ones alike (Plan 6, D6-22):
//      never sent, or sent and never answered → one alert each (deduplicated), never a send. An
//      organizer refund is then the operator's: backend/scripts/resolve-registration-refund.js
//   3. refund retries: insufficient_balance (406) only, an hour apart, 24 at most
//   4. reminders: a pending order with a window over 24 h, 3 days before expiry (at its half when shorter)
//      Surcharges of a competition change (claim_surcharge_reminders, claim_surcharge_expired_notices,
//      claim_surcharge_confirmations) ride the same steps (4, 6, 7) with their own wording; the three
//      order claims skip them.
//   5. dpay check (Task 5 review M6, review I2): an order about to expire, or expired less than
//      2 h ago and not told yet, that holds an unpaid dpay transaction is checked at dpay. A
//      payment whose IPN never reached us is confirmed through confirm_order (late if the order
//      already expired). Only a definitive "not paid" for every attempt stamps dpay_checked_at,
//      the proof step 6 needs. Bounded: 5 at a time, its own deadline, a timeout per call.
//   6. „Zgłoszenie wygasło” (skipped for the run when step 5 failed): claim_expired_notices only
//      hands out orders with that proof, with no unpaid transaction, or expired over 2 h ago
//   7. lost confirmations (P3-R10): a paid order with no confirmation_sent_at 10 min after payment
//      and at least one entry still confirmed (an order whose entries were all cancelled or
//      refunded meanwhile is stamped and gets nothing, migration 20261102130000). A gift voucher's
//      „Twój voucher na …” rides the same step (claim_voucher_confirmations), and so does a
//      shop order's „Odbiór na miejscu — …” (claim_shop_confirmations): never claimed for an
//      erased buyer address, and claimed but not sent to an address isEmailRetired reports.
//   7b. refund e-mails (Plan 6, D6-23; no dpay, so it runs under P3-R16): an accepted organizer
//      refund whose runner_notified_at is still null (organizer-refund gave its claim back after a
//      failed send, or died, or the operator resolved an `unknown` refund to accepted) gets the
//      club's refund e-mail (refundNotice.js, the function's own copy). Claimed first; a failure
//      is alerted (refund_email_failed / refund_email_unknown), the claim kept, never resent.
//      A batch of 5 starts only with a SendGrid wait left in the budget (the rest is deferred,
//      unclaimed), and a row whose arguments cannot be read is alerted once
//      (refund_email_args_failed, deduplicated per refund) without stopping the others.
//   7c. gift vouchers (no dpay; runs right after 7, before 7b): expire_gift_vouchers releases the
//      place held by every unused gift voucher past valid_until (no refund; one whose use a redemption awaiting payment holds waits
//      for that order), then the buyer's reminders 7 and 2 days before expiry
//      (claim_gift_voucher_reminders, each once per voucher, never for an erased buyer; an address
//      isEmailRetired reports keeps the claim and gets nothing). A failed send is alerted
//      (email_failed, template gift_voucher_reminder), the claim kept, never resent.
//   7d. extras shop (no dpay; runs right after 7c): „Zmiana odbioru — …” to the buyer of every paid shop
//      order whose pickup is no longer the one they were last told of (claim_shop_pickup_notices; the
//      confirmation of step 7 tells it too). Batches of 5, each claimed only with a SendGrid wait left in
//      the budget. An address isEmailRetired reports keeps the claim and gets nothing. A failed send is
//      alerted (email_failed, template shop_pickup_changed), the claim kept, never resent.
//   7e. extras shop withdrawals (no dpay; runs right after 7d): the receipt to the buyer and the statement to
//      the club that did not go out with the statement (claim_shop_withdrawal_mails, 10 min after it),
//      20 of each a run. sendWithdrawalMail's rules: a refusal for now is retried for hours, any other failure
//      alerted (email_failed, template shop_withdrawal_receipt / shop_withdrawal_club) and never resent. A
//      receipt's address isEmailRetired reports keeps the claim and gets nothing.
//   8. consent requests (plan 4, D4-24; no dpay, so it runs under P3-R16):
//      a. a confirmed adult awaiting consent with no request (the function died after the commit)
//         is issued one (issueConsentRequests: issue_consent_request is the claim, so idempotent).
//         Oldest first; a row that cannot be issued is counted (consent_issue_failed), alerted
//         once at its 3rd failure (consent_issue_failed, deduplicated per registration), and from
//         then on swept after every other row, so it cannot starve newer ones;
//      b. a request whose first e-mail never went out (emailed_at NULL, issued 10+ min ago) gets
//         its link re-sent once (claim_consent_resends, a new token);
//      c. the automatic reminder 72 h before closes_at (claim_consent_reminders, once per request,
//         never within 24 h of the last e-mail), „Przypomnienie: …” with a rotated token.
//      A failed send is alerted and never retried by the same sub-step (claim-then-send). The
//      step needs CONSENT_STEP_MS to start, and each sub-step starts (claims) only with
//      CONSENT_PART_MS left, so a claim is never made that the run has no time to send; what
//      does not fit waits, unclaimed, for the next run. Its counts are e-mails sent, not claims.
//   8a. agreement notices (owner decision 2026-11-25; no dpay): a new organizer agreement version
//      is an update, never a re-acceptance (§13 ust. 6). Every enabled club whose newest accepted
//      version is older than ORGANIZER_AGREEMENT_VERSION is claimed once per version
//      (claim_agreement_notices, an organizer_agreement_notices row) and its owner and admins get
//      „Zaktualizowaliśmy umowę organizatora”, one e-mail per address (agreementNotices.js). A
//      failed send is alerted (email_failed, template agreement_notice), never resent.
//   8b. refunds made in the dpay panel (external_refunds): dpay sends no IPN for a refund, so an
//      organizer who refunds in the merchant panel instead of „Zwróć wpłatę” leaves the order paid
//      and the entry live. Each paid order whose event is at most 60 days past is claimed once a
//      day (claim_external_refund_checks) and its paid transaction read at dpay (/pbl/details
//      refunded_amount). When dpay shows more than our accepted refunds plus those still in flight
//      (pending / unknown, which have their own alerts), one refund_external alert names the order
//      and the difference, deduplicated per order and dpay amount; the operator records it with
//      backend/scripts/record-external-refund.js. A failed read is counted and retried the next
//      day; the step needs dpay settings (skipped without them) and runs only with a dpay wait left.
//   9. the operator digest again, for the alerts this run raised
// A finished run stamps registration_job_heartbeats ('registration-jobs'); the
// registration-watchdog function (hourly, P3-R18) alerts when that stamp is older than 3 runs.
//
// Every runner-facing item is claimed before it is acted on (claim_* RPCs: one UPDATE … WHERE
// <stamp> IS NULL over rows locked SKIP LOCKED), so overlapping runs never send the same thing
// twice. Claim-then-send is at-most-once: a runner e-mail that fails after its claim is alerted,
// never resent. The operator digest is the opposite: alerts are marked e-mailed only after the
// digest went out, so a crash or a failure sends them again next time (a second digest is cheap,
// a lost one hides a problem).
// Without dpay settings (P3-R16: paid registration not switched on, no production dpay
// secrets yet) steps 3, 5 and 8b are skipped and reported in `skipped` as dpay_not_configured, with
// no alert; everything else runs and the heartbeat is still stamped.
// POST body: {} from cron; { budgetMs } may only shorten the budget (tests).
// → 200 { data: { checked, confirmed, reminders, expiredNotices, confirmationsResent, voucherConfirmationsResent, shopConfirmationsResent,
//   refundEmails, refundRetries, stalledRefunds, consentRequestsIssued, consentEmailsResent, consentReminders,
//   giftVouchersExpired, giftVoucherReminders, shopPickupNotices, shopWithdrawalMails, transferEmailsResent, agreementNotices, agreementNoticeEmails, externalRefundsChecked, externalRefundAlerts, externalRefundErrors,
//   alertsEmailed, deferred: [step…], skipped: { step: reason } } }

const BUDGET_MS = 90_000
const MIN_BUDGET_MS = 5_000
const LIMIT = { check: 50, reminders: 100, notices: 100, confirmations: 50, refundEmails: 50, retries: 20, stalled: 100, alerts: 200, consent: 50, transfers: 50, agreementNotices: 20, externalRefunds: 20, giftReminders: 100, pickupNotices: 200, withdrawalMails: 20 }
const CHECK_AHEAD_MS = 20 * 60_000 // a run every 15 min sees each order at least once before expiry
const CHECK_BEHIND_MS = 2 * 3_600_000 // after this an expired order is told without a dpay check
const CHECK_GAP_MS = 10 * 60_000
const ATTEMPT_AGE_MS = 15_000 // as order-status: dpay's IPN normally lands first
const CHECK_WIDTH = 5
const DPAY_CALL_MS = 8_000
// dpay calls per order and run. An order holding more unpaid attempts is checked on its newest
// ones but never gets the proof stamp (re-review I2-a): it falls back to the 2 h cutoff.
const MAX_ATTEMPTS_CHECKED = 3
const MAX_RETRIES = 24
// Share of the budget after which a step that calls dpay starts nothing new.
const RETRY_SHARE = 0.3
const CHECK_SHARE = 0.6

export const DPAY_NOT_CONFIGURED = 'dpay_not_configured'
// The steps that call dpay: skipped without its settings.
export const DPAY_STEPS = ['refund_retries', 'dpay_check', 'external_refunds']
// Step 8b asks dpay about 5 orders at a time and starts a batch only with one dpay wait and the
// final digest left in the budget.
const EXTERNAL_WIDTH = 5
const EXTERNAL_BATCH_MS = DPAY_CALL_MS + 3_000
const DEFAULT_SITE = 'https://www.leszy.run'
// Step 8 claims up to LIMIT.consent rows three times and sends 5 at a time: up to 30 rounds of
// e-mail, about 1 s each through SendGrid.
const CONSENT_STEP_MS = 15_000
// The refund_emails and shop_pickup_notices steps send 5 at a time; a batch starts only with one
// SendGrid wait (10 s) and a margin left, so a run is never cut off between a claim and its send
// (Task 5 review M3).
const MAIL_WIDTH = 5
const MAIL_BATCH_MS = SENDGRID_TIMEOUT_MS + 2_000
const CONSENT_PART_MS = 10_000
// The run at which a missing request that keeps failing is alerted (m7).
const CONSENT_ISSUE_ALERT_AT = 3

/**
 * What a run needs from the environment (Deno.env, or anything with get(), or a plain object).
 * → { cfg, dpayMissing, site, alertTo } or { error } when PIPELINE_ALERT_EMAIL is missing (an alert
 * nobody receives is worse than a run that refuses). Missing or broken dpay settings are not an
 * error: cfg is null and the dpay steps are skipped (P3-R16).
 */
export function jobsSettings(env) {
  const read = (k) => (typeof env?.get === 'function' ? env.get(k) : env?.[k])
  const alertTo = read('PIPELINE_ALERT_EMAIL')?.trim()
  if (!alertTo) return { error: 'PIPELINE_ALERT_EMAIL is not set' }
  let cfg = null
  try { cfg = dpayConfig(env) } catch { /* not configured: the dpay steps are skipped */ }
  const site = (cfg?.publicSiteUrl ?? read('PUBLIC_SITE_URL')?.trim() ?? DEFAULT_SITE).replace(/\/+$/, '') || DEFAULT_SITE
  return { cfg, dpayMissing: !cfg, site, alertTo }
}

/** One run, then the heartbeat the registration-watchdog function reads (P3-R11, P3-R18). */
export async function runJobsAndBeat(admin, { cfg, site, alertTo }, { budgetMs } = {}) {
  const asked = Number(budgetMs)
  const budget = Number.isFinite(asked) ? Math.max(MIN_BUDGET_MS, Math.min(BUDGET_MS, asked)) : BUDGET_MS
  const data = await runJobs(admin, cfg, { site, alertTo, budgetMs: budget })
  // A failed step still stamps; it raised its own alert. A failed stamp is logged and never
  // fails the run.
  const { error: beatErr } = await admin.rpc('registration_job_heartbeat', { p_job: 'registration-jobs' })
  if (beatErr) console.error('registration-jobs: heartbeat not stamped:', beatErr.message)
  return data
}

const iso = (ms) => new Date(ms).toISOString()

async function rpcRows(admin, fn, args) {
  const { data, error } = await admin.rpc(fn, args)
  if (error) throw new Error(`${fn}: ${error.message}`)
  return data ?? []
}

function clock(budgetMs) {
  const start = Date.now()
  return {
    left: () => start + budgetMs - Date.now(),
    until: (share) => start + budgetMs * share - Date.now(),
  }
}

// One runner e-mail for a claimed order. A failure is alerted, never resent.
async function mailClaimed(admin, orderId, kind, build) {
  try {
    const view = await loadOrderView(admin, orderId)
    if (!view?.order.buyer_email) return false
    const tags = orderMailTags(view, kind === 'reminder' ? 'payment_reminder' : 'order_expired')
    const res = await sendEmail({ to: view.order.buyer_email, ...build(orderEmailArgs(view)), noTracking: true, tags })
    if (res && res.ok === false) throw new Error(`e-mail not accepted (${res.status})`)
    return true
  } catch (err) {
    console.error(`registration-jobs: ${kind} e-mail failed:`, err?.message)
    await raiseAlert(admin, 'email_failed', orderId, { template: kind, error: String(err?.message ?? err) })
    return false
  }
}

// Whether the claimed order's buyer address belongs to a deleted account (deleted_email_hashes). A
// read that fails is alerted and counts as retired: the claim is kept and nothing is sent.
async function buyerRetired(admin, orderId) {
  try {
    const { data, error } = await admin.from('orders').select('buyer_email').eq('id', orderId).single()
    if (error) throw error
    return data.buyer_email == null || await isEmailRetired(admin, data.buyer_email)
  } catch (err) {
    console.error('registration-jobs: buyer address check failed:', err?.message)
    await raiseAlert(admin, 'confirmation_email_failed', orderId, { error: String(err?.message ?? err) })
    return true
  }
}

// The same for a withdrawal's receipt, which goes to the address on the statement.
async function receiptRetired(admin, id) {
  const { data, error } = await admin.from('shop_withdrawals').select('order_id, email').eq('id', id).maybeSingle()
  try {
    if (error) throw error
    return data?.email == null || await isEmailRetired(admin, data.email)
  } catch (err) {
    console.error('registration-jobs: receipt address check failed:', err?.message)
    await raiseAlert(admin, 'email_failed', data?.order_id ?? null, { template: 'shop_withdrawal_receipt', error: String(err?.message ?? err) })
    return true
  }
}

// Step 7c: one gift voucher reminder for a claimed voucher. → true when sent. An erased or retired
// buyer address gets nothing (no alert: nothing failed); a failure is alerted, never resent.
async function mailGiftReminder(admin, voucherId, daysLeft, site) {
  let orderId = null
  try {
    const { data: v, error } = await admin.from('vouchers')
      .select('id, code, valid_until, event_id, gift_order_id').eq('id', voucherId).single()
    if (error) throw error
    orderId = v.gift_order_id
    const [order, settings, link] = await Promise.all([
      admin.from('orders').select('buyer_email, gift_category_id').eq('id', v.gift_order_id).single(),
      admin.from('registration_settings').select('name, slug').eq('event_id', v.event_id).single(),
      admin.from('voucher_competitions').select('category_id').eq('voucher_id', v.id).single(),
    ])
    for (const r of [order, settings, link]) if (r.error) throw r.error
    const to = order.data.buyer_email
    if (to == null || await isEmailRetired(admin, to)) return false
    const { data: comp, error: cErr } = await admin.from('competitions').select('name, is_kids')
      .eq('category_id', link.data.category_id).single()
    if (cErr) throw cErr
    const slug = settings.data.slug
    const res = await sendEmail({
      to,
      ...giftVoucherReminderEmail({
        event: { name: settings.data.name },
        voucher: { code: v.code, competition: comp.name, validUntil: v.valid_until, isKids: comp.is_kids === true },
        daysLeft,
        voucherUrl: giftVoucherLink(site, slug, v.code, link.data.category_id),
        eventUrl: giftVoucherLink(site, slug, null),
      }),
      noTracking: true,
      tags: mailTags({ kind: 'voucher_reminder', toRole: 'buyer', eventId: v.event_id, orderId: v.gift_order_id }),
    })
    if (res && res.ok === false) throw new Error(`e-mail not accepted (${res.status})`)
    return true
  } catch (err) {
    console.error('registration-jobs: gift voucher reminder failed:', err?.message)
    await raiseAlert(admin, 'email_failed', orderId, {
      template: 'gift_voucher_reminder', voucherId, daysLeft, error: String(err?.message ?? err),
    })
    return false
  }
}

// Step 7d: „Zmiana odbioru — …” for one claimed order. → true when sent. An erased or retired buyer
// address gets nothing (no alert: nothing failed); a failure is alerted, never resent.
async function mailPickupChanged(admin, { order_id: orderId, before, after }, site) {
  try {
    const { data: order, error } = await admin.from('orders').select('buyer_email, event_id').eq('id', orderId).single()
    if (error) throw error
    const to = order.buyer_email
    if (to == null || await isEmailRetired(admin, to)) return false
    const { data: event, error: eErr } = await admin.from('registration_settings')
      .select('name, contact_email, contact_phone').eq('event_id', order.event_id).single()
    if (eErr) throw eErr
    const res = await sendEmail({
      to,
      ...shopPickupChangedEmail({
        event: { name: event.name }, before, after,
        contact: { email: event.contact_email, phone: event.contact_phone },
        orderUrl: `${site}/zamowienie/${encodeURIComponent(orderId)}`,
      }),
      noTracking: true,
      tags: mailTags({ kind: 'shop_pickup_changed', toRole: 'buyer', eventId: order.event_id, orderId }),
    })
    if (res && res.ok === false) throw new Error(`e-mail not accepted (${res.status})`)
    return true
  } catch (err) {
    console.error('registration-jobs: pickup change e-mail failed:', err?.message)
    await raiseAlert(admin, 'email_failed', orderId, { template: 'shop_pickup_changed', error: String(err?.message ?? err) })
    return false
  }
}

// One surcharge e-mail for a claimed order (the helper never throws and reports { sent, error }). A
// failure is alerted, never resent; an order with no address to send to is not a failure.
async function mailSurcharge(admin, orderId, template, send) {
  const { error } = await send()
  if (error) await raiseAlert(admin, 'email_failed', orderId, { template, error })
}

// One consent link for a claimed request (rotateAndSend). A request accepted or signed in the
// office meanwhile gets nothing; a failure is alerted, never resent by this claim.
async function consentMail(admin, registrationId, { reminder, site, template }) {
  try {
    const outcome = await rotateAndSend(admin, registrationId, { reminder, site })
    if (outcome !== 'failed') return outcome === 'sent'
    await raiseAlert(admin, 'email_failed', null, { template, registrationId })
  } catch (err) {
    console.error(`registration-jobs: ${template} failed:`, err?.message)
    await raiseAlert(admin, 'email_failed', null, { template, registrationId, error: String(err?.message ?? err) })
  }
  return false
}

// Step 8a: one more failed attempt at issuing a missing request. The 3rd is alerted, once
// (deduplicated per registration); a count that cannot be stored is logged and never fails the step.
async function countIssueFailure(admin, registrationId) {
  const { data: failures, error } = await admin.rpc('consent_issue_failed', { p_registration_id: registrationId })
  if (error) {
    console.error(`registration-jobs: consent issue failure of ${registrationId} not counted:`, error.message)
    return
  }
  if (failures >= CONSENT_ISSUE_ALERT_AT) {
    await raiseAlert(admin, 'consent_issue_failed', null, { registrationId, failures },
      { dedupeKey: `consent_issue_failed:${registrationId}` })
  }
}

async function eachLimited(items, fn, width = 5) {
  for (let i = 0; i < items.length; i += width) await Promise.all(items.slice(i, i + width).map(fn))
}

// Kinds with an e-mail of their own, so a routine refund never hides under „wymagają sprawdzenia”.
const OWN_MAIL = { payout_changed: payoutChangedAlertEmail, refund_made: refundsMadeEmail }

// Who ordered each refund: { refundId: username }. Only an extra in the mail, so a failure is logged.
async function refundActors(admin, alerts) {
  const ids = alerts.filter((a) => a.kind === 'refund_made' && a.payload?.refundId).map((a) => a.payload.refundId)
  if (!ids.length) return {}
  const { data, error } = await admin.from('refunds').select('id, profiles(username)').in('id', ids)
  if (error) console.error('registration-jobs: refund actors not read:', error.message)
  return Object.fromEntries((data ?? []).map((r) => [r.id, r.profiles?.username ?? null]))
}

// Steps 1 and 9. One e-mail per group, sent side by side and each marked only when it went out; a
// group that fails does not hold back the others. Exported for its unit test (`send`).
export async function digest(admin, alertTo, { send = sendEmail } = {}) {
  const { data: alerts, error } = await admin.from('operator_alerts')
    .select('id, kind, order_id, payload, created_at').is('emailed_at', null)
    .order('created_at').limit(LIMIT.alerts)
  if (error) throw error
  if (!alerts?.length) return 0
  const by = await refundActors(admin, alerts)
  const groups = new Map()
  for (const a of alerts) {
    const build = OWN_MAIL[a.kind] ?? operatorAlertEmail
    groups.set(build, [...(groups.get(build) ?? []), a])
  }
  const results = await Promise.allSettled([...groups].map(async ([build, group]) => {
    const res = await send({
      to: alertTo,
      ...build({
        alerts: group.map((a) => ({
          kind: a.kind, orderId: a.order_id, payload: a.payload, createdAt: a.created_at, by: by[a.payload?.refundId] ?? null,
        })),
      }),
    })
    if (res && res.ok === false) throw new Error(`digest not accepted (${res.status})`)
    const { error: mErr } = await admin.from('operator_alerts').update({ emailed_at: new Date().toISOString() })
      .in('id', group.map((a) => a.id)).is('emailed_at', null)
    if (mErr) console.error('registration-jobs: alerts not marked e-mailed:', mErr.message)
    return group.length
  }))
  const failed = results.find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
  return results.reduce((n, r) => n + r.value, 0)
}

// Step 5. → { checked, confirmed, cut }
async function checkAtDpay(admin, cfg, time) {
  const now = Date.now()
  const gapSince = now - CHECK_GAP_MS
  // Least recently checked first, so a run never keeps re-reading the same rows.
  const { data: orders, error } = await admin.from('orders').select('id, last_status_check_at')
    .or(`and(status.eq.pending,expires_at.lte.${iso(now + CHECK_AHEAD_MS)}),` +
        `and(status.eq.expired,expired_notified_at.is.null,expires_at.gt.${iso(now - CHECK_BEHIND_MS)})`)
    .order('last_status_check_at', { ascending: true, nullsFirst: true })
    .order('expires_at', { ascending: true })
    .limit(LIMIT.check * 4)
  if (error) throw error
  const ids = (orders ?? [])
    .filter((o) => !o.last_status_check_at || Date.parse(o.last_status_check_at) < gapSince)
    .map((o) => o.id)
  if (!ids.length) return { checked: 0, confirmed: 0, cut: false }

  const { data: attempts, error: aErr } = await admin.from('payment_attempts')
    .select('id, order_id, dpay_transaction_id, created_at').in('order_id', ids).eq('status', 'created')
    .lt('created_at', iso(now - ATTEMPT_AGE_MS)).order('created_at', { ascending: false })
  if (aErr) throw aErr
  const byOrder = new Map()
  for (const a of attempts ?? []) {
    if (!byOrder.has(a.order_id)) byOrder.set(a.order_id, [])
    byOrder.get(a.order_id).push(a)
  }
  const queue = ids.filter((id) => byOrder.has(id)).slice(0, LIMIT.check)

  let checked = 0
  let confirmed = 0
  let cut = false
  let aborted = false
  const worker = async () => {
    for (;;) {
      const left = time.until(CHECK_SHARE)
      if (aborted || !queue.length) return
      if (left < DPAY_CALL_MS + 1_000) { cut = true; return }
      const id = queue.shift()
      // The claim: of overlapping runs (and order-status's own poll) one asks dpay per CHECK_GAP.
      const { data: claimed, error: cErr } = await admin.from('orders')
        .update({ last_status_check_at: new Date().toISOString() })
        .eq('id', id)
        .or(`last_status_check_at.is.null,last_status_check_at.lt.${iso(Date.now() - CHECK_GAP_MS)}`)
        .select('id')
      if (cErr) throw cErr
      if (!claimed?.length) continue
      checked++
      const callCfg = { ...cfg, timeoutMs: Math.min(DPAY_CALL_MS, Math.max(1_000, left - 1_000)) }
      const all = byOrder.get(id)
      const { settled } = await checkAttemptsAtDpay(admin, callCfg, id, all.slice(0, MAX_ATTEMPTS_CHECKED))
      const { data: o } = await admin.from('orders').select('status').eq('id', id).maybeSingle()
      if (o?.status === 'paid') confirmed++
      // The proof covers the whole set of unpaid attempts, never just the ones asked about.
      else if (settled && all.length <= MAX_ATTEMPTS_CHECKED) {
        const { error: sErr } = await admin.from('orders').update({ dpay_checked_at: new Date().toISOString() }).eq('id', id)
        if (sErr) throw sErr
      }
    }
  }
  // One worker failing stops the others: the step then counts as failed and skips the notices.
  await Promise.all(Array.from({ length: CHECK_WIDTH }, () => worker().catch((err) => { aborted = true; throw err })))
  return { checked, confirmed, cut: cut || queue.length > 0 }
}

// Step 8b for one claimed order: dpay's refunded_amount against our ledger. → 'alert' | 'ok' | 'error'
async function checkExternalRefund(admin, cfg, { order_id: orderId, txn }) {
  try {
    const { data: attempt, error: aErr } = await admin.from('payment_attempts').select('id')
      .eq('order_id', orderId).eq('dpay_transaction_id', txn).maybeSingle()
    if (aErr) throw aErr
    if (!attempt) return 'ok'
    const details = await transactionDetails(cfg, txn)
    await logPaymentEvent(admin, {
      kind: 'status_check', orderId, attemptId: attempt.id,
      payload: { txn, status: details.status, refundedGrosze: details.refundedGrosze, source: 'external_refunds' },
    })
    if (!Number.isSafeInteger(details.refundedGrosze)) return 'error'
    // Read after dpay answered, so a refund reserved meanwhile counts as in flight.
    const { recorded, inFlight } = await refundLedger(admin, attempt.id)
    if (details.refundedGrosze <= recorded + inFlight) return 'ok'
    await raiseAlert(admin, 'refund_external', orderId, {
      txn, dpayRefunded: details.refundedGrosze, recorded, inFlight, difference: details.refundedGrosze - recorded,
    }, { dedupeKey: `refund_external:${orderId}:${details.refundedGrosze}` })
    return 'alert'
  } catch (err) {
    console.error(`registration-jobs: external refund check of ${orderId} failed:`, err?.message)
    return 'error'
  }
}

export async function runJobs(admin, cfg, { site, alertTo, budgetMs }) {
  const time = clock(budgetMs)
  const counts = {
    checked: 0, confirmed: 0, reminders: 0, expiredNotices: 0, confirmationsResent: 0, refundEmails: 0,
    surchargeReminders: 0, surchargeExpiredNotices: 0, surchargeConfirmationsResent: 0, voucherConfirmationsResent: 0,
    shopConfirmationsResent: 0,
    giftVouchersExpired: 0, giftVoucherReminders: 0, shopPickupNotices: 0, shopWithdrawalMails: 0,
    refundRetries: 0, stalledRefunds: 0, consentRequestsIssued: 0, consentEmailsResent: 0, consentReminders: 0,
    transferEmailsResent: 0, agreementNotices: 0, agreementNoticeEmails: 0, externalRefundsChecked: 0, externalRefundAlerts: 0, externalRefundErrors: 0,
    alertsEmailed: 0, deferred: [], skipped: {},
  }
  const hour = new Date().toISOString().slice(0, 13)
  const budgetAlert = (step) => raiseAlert(admin, 'jobs_step_failed', null,
    { step: `${step}_budget`, budgetMs }, { dedupeKey: `jobs_budget:${step}:${hour}` })
  let checkFailed = false

  const steps = [
    ['digest', 1_000, async () => { counts.alertsEmailed += await digest(admin, alertTo) }],
    ['stalled_refunds', 1_000, async () => {
      const rows = await rpcRows(admin, 'stalled_refunds', { p_limit: LIMIT.stalled })
      for (const f of rows) {
        await raiseAlert(admin, f.alert_kind, f.order_id, {
          refundId: f.refund_id, attemptId: f.attempt_id, grosze: f.amount, reason: f.reason,
          recordedAt: f.created_at, requestedAt: f.requested_at,
        }, { dedupeKey: f.dedupe_key })
      }
      counts.stalledRefunds = rows.length
    }],
    ['refund_retries', DPAY_CALL_MS + 2_000, async () => {
      for (;;) {
        const left = time.until(RETRY_SHARE)
        if (left < DPAY_CALL_MS + 1_000) {
          // Anything still due waits for the next run, unclaimed.
          const { count } = await admin.from('refunds').select('id', { count: 'exact', head: true })
            .eq('dpay_status', 'insufficient_balance').lte('next_retry_at', new Date().toISOString()).lt('attempts', MAX_RETRIES)
          if (count) { counts.deferred.push('refund_retries'); await budgetAlert('refund_retries') }
          return
        }
        const [r] = await rpcRows(admin, 'claim_refund_retries', { p_limit: 1 })
        if (!r) return
        counts.refundRetries++
        const outcome = await executeRefund(admin, { ...cfg, timeoutMs: Math.min(cfg.timeoutMs ?? 10_000, left - 1_000) }, {
          orderId: r.order_id, txn: r.txn, refundId: r.refund_id, messageId: r.message_id, attemptId: r.attempt_id,
          grosze: r.amount, reason: r.reason, partial: r.amount < r.attempt_grosze, source: 'retry',
        })
        if (outcome === 'insufficient_balance' && r.attempts >= MAX_RETRIES) {
          // Exhausted: no further retry, and the row no longer looks due (review M4).
          await admin.from('refunds').update({ next_retry_at: null }).eq('id', r.refund_id)
          await raiseAlert(admin, 'refund_retry_exhausted', r.order_id,
            { refundId: r.refund_id, txn: r.txn, grosze: r.amount, attempts: r.attempts },
            { dedupeKey: `refund_retry_exhausted:${r.refund_id}` })
        }
      }
    }],
    ['reminders', 2_000, async () => {
      const ids = await rpcRows(admin, 'claim_payment_reminders', { p_limit: LIMIT.reminders })
      await eachLimited(ids, (id) => mailClaimed(admin, id, 'reminder',
        (a) => paymentReminderEmail({ event: a.event, order: a.order, payUrl: `${site}/zamowienie/${encodeURIComponent(id)}` })))
      counts.reminders = ids.length
      // A competition change's surcharge: its own wording („Przypomnienie: dopłata …”).
      const due = await rpcRows(admin, 'claim_surcharge_reminders', { p_limit: LIMIT.reminders })
      await eachLimited(due, (id) => mailSurcharge(admin, id, 'surcharge_reminder', () => sendSurchargeEmail(admin, id, { reminder: true, site })))
      counts.surchargeReminders = due.length
    }],
    ['dpay_check', DPAY_CALL_MS + 2_000, async () => {
      try {
        const r = await checkAtDpay(admin, cfg, time)
        counts.checked = r.checked
        counts.confirmed = r.confirmed
        if (r.cut) { counts.deferred.push('dpay_check'); await budgetAlert('dpay_check') }
      } catch (err) {
        checkFailed = true
        throw err
      }
    }],
    ['expired_notices', 2_000, async () => {
      if (checkFailed) { counts.deferred.push('expired_notices'); return }
      const ids = await rpcRows(admin, 'claim_expired_notices', { p_limit: LIMIT.notices })
      await eachLimited(ids, (id) => mailClaimed(admin, id, 'expired',
        (a) => orderExpiredEmail({
          event: a.event, order: a.order,
          eventUrl: a.event.slug ? `${site}/events/${encodeURIComponent(a.event.slug)}` : site,
        })))
      counts.expiredNotices = ids.length
      const lapsed = await rpcRows(admin, 'claim_surcharge_expired_notices', { p_limit: LIMIT.notices })
      await eachLimited(lapsed, (id) => mailSurcharge(admin, id, 'surcharge_expired', () => sendSurchargeExpired(admin, id)))
      counts.surchargeExpiredNotices = lapsed.length
    }],
    ['confirmations', 2_000, async () => {
      const ids = await rpcRows(admin, 'claim_confirmation_resends', { p_limit: LIMIT.confirmations })
      await eachLimited(ids, (id) => sendOrderConfirmation(admin, id, { claimed: true }))
      counts.confirmationsResent = ids.length
      // A lost „Zmieniono konkurencję”: the same claim-and-send as a confirmation, so a refusal for
      // now is retried within the hours after payment and anything else is alerted, never resent.
      const changes = await rpcRows(admin, 'claim_surcharge_confirmations', { p_limit: LIMIT.confirmations })
      await eachLimited(changes, (id) => sendOrderConfirmation(admin, id, { claimed: true }))
      counts.surchargeConfirmationsResent = changes.length
      // A lost „Twój voucher na …” or „Odbiór na miejscu — …”. An address retired meanwhile (a deleted
      // account) keeps the claim and gets nothing: never resent, and no alert, since nothing failed.
      for (const [claim, count] of [
        ['claim_voucher_confirmations', 'voucherConfirmationsResent'],
        ['claim_shop_confirmations', 'shopConfirmationsResent'],
      ]) {
        const lost = await rpcRows(admin, claim, { p_limit: LIMIT.confirmations })
        await eachLimited(lost, async (id) => {
          if (await buyerRetired(admin, id)) return
          await sendOrderConfirmation(admin, id, { claimed: true })
          counts[count]++
        })
      }
    }],
    ['gift_vouchers', 2_000, async () => {
      const { data: expired, error } = await admin.rpc('expire_gift_vouchers')
      if (error) throw new Error(`expire_gift_vouchers: ${error.message}`)
      counts.giftVouchersExpired = expired ?? 0
      for (const days of [7, 2]) {
        const ids = await rpcRows(admin, 'claim_gift_voucher_reminders', { p_days: days, p_limit: LIMIT.giftReminders })
        await eachLimited(ids, async (id) => {
          if (await mailGiftReminder(admin, id, days, site)) counts.giftVoucherReminders++
        })
      }
    }],
    ['shop_pickup_notices', 2_000, async () => {
      for (let claimed = 0; claimed < LIMIT.pickupNotices;) {
        if (time.left() < MAIL_BATCH_MS) { counts.deferred.push('shop_pickup_notices'); return }
        const batch = await rpcRows(admin, 'claim_shop_pickup_notices', { p_limit: MAIL_WIDTH })
        if (!batch.length) return
        claimed += batch.length
        const sent = await Promise.all(batch.map((row) => mailPickupChanged(admin, row, site)))
        counts.shopPickupNotices += sent.filter(Boolean).length
      }
      // The cap was reached: the rest waits for the next run.
      counts.deferred.push('shop_pickup_notices')
    }],
    ['shop_withdrawal_mails', 2_000, async () => {
      for (const mail of ['club', 'receipt']) {
        // One claim, not batches until none is left: a refusal for now gives the claim back at once.
        if (time.left() < MAIL_BATCH_MS) { counts.deferred.push('shop_withdrawal_mails'); return }
        const ids = await rpcRows(admin, 'claim_shop_withdrawal_mails', { p_mail: mail, p_limit: LIMIT.withdrawalMails })
        await eachLimited(ids, async (id) => {
          if (mail === 'receipt' && await receiptRetired(admin, id)) return
          if (await sendWithdrawalMail(admin, id, mail, { claimed: true })) counts.shopWithdrawalMails++
        })
      }
    }],
    ['refund_emails', 2_000, async () => {
      const { data: due, error } = await admin.from('refunds').select('id, order_id, order_line_id, amount')
        .eq('kind', 'organizer').eq('dpay_status', 'accepted').is('runner_notified_at', null)
        .order('responded_at', { ascending: true }).limit(LIMIT.refundEmails)
      if (error) throw error
      const list = due ?? []
      for (let i = 0; i < list.length; i += MAIL_WIDTH) {
        // Review M3: a batch claims only when a whole send still fits; the rest waits, unclaimed.
        if (time.left() < MAIL_BATCH_MS) { counts.deferred.push('refund_emails'); return }
        await Promise.all(list.slice(i, i + MAIL_WIDTH).map(async (row) => {
          // Review M4: one row that cannot be read never stops the others; alerted once per refund.
          try {
            const args = await refundNoticeArgs(admin, row)
            if (!args) return
            const outcome = await notifyRefundRunner(admin, args.settings, args.refund, { onFailure: 'keep' })
            if (outcome === 'sent') counts.refundEmails++
          } catch (err) {
            console.error('registration-jobs: refund e-mail arguments not read:', err?.message)
            await raiseAlert(admin, 'refund_email_args_failed', row.order_id,
              { refundId: row.id, error: String(err?.message ?? err) }, { dedupeKey: `refund_email_args:${row.id}` })
          }
        }))
      }
    }],
    // Plan 7: a transfer's accepted, confirmation or holder e-mail whose first send certainly
    // failed (its claim was given back), once, 10 minutes after the transfer.
    ['transfer_emails', 2_000, async () => {
      counts.transferEmailsResent = await resendTransferEmails(admin, { limit: LIMIT.transfers })
    }],
    ['consent_reminders', CONSENT_STEP_MS, async () => {
      const fits = () => {
        if (time.left() >= CONSENT_PART_MS) return true
        counts.deferred.push('consent_reminders')
        return false
      }
      const missing = await rpcRows(admin, 'consent_requests_missing', { p_limit: LIMIT.consent })
      if (missing.length) {
        const { sent, failed } = await issueConsentRequestsReport(admin, missing, { site })
        counts.consentRequestsIssued = sent
        for (const id of failed) await countIssueFailure(admin, id)
      }
      if (!fits()) return
      const resends = await rpcRows(admin, 'claim_consent_resends', { p_limit: LIMIT.consent })
      await eachLimited(resends, async (id) => {
        if (await consentMail(admin, id, { reminder: false, site, template: 'consent_resend' })) counts.consentEmailsResent++
      })
      if (!fits()) return
      const due = await rpcRows(admin, 'claim_consent_reminders', { p_limit: LIMIT.consent })
      await eachLimited(due, async (id) => {
        if (await consentMail(admin, id, { reminder: true, site, template: 'consent_reminder' })) counts.consentReminders++
      })
    }],
    ['agreement_notices', 2_000, async () => {
      const r = await sendAgreementNotices(admin, { site, limit: LIMIT.agreementNotices })
      counts.agreementNotices = r.clubs
      counts.agreementNoticeEmails = r.emails
    }],
    ['external_refunds', EXTERNAL_BATCH_MS, async () => {
      try {
        await externalRefunds()
      } finally {
        // A read that keeps failing (dpay down, a changed answer) must not look like "no refunds":
        // one alert a day says how many orders went unchecked.
        if (counts.externalRefundErrors) {
          await raiseAlert(admin, 'external_refund_check_failed', null,
            { errors: counts.externalRefundErrors, checked: counts.externalRefundsChecked },
            { dedupeKey: `external_refund_check_failed:${hour.slice(0, 10)}` })
        }
      }
    }],
    ['digest', 1_000, async () => { counts.alertsEmailed += await digest(admin, alertTo) }],
  ]
  async function externalRefunds() {
    let claimedTotal = 0
    while (claimedTotal < LIMIT.externalRefunds) {
      const left = time.left()
      // Nothing is claimed that this run has no time to ask about (a claim waits a day).
      if (left < EXTERNAL_BATCH_MS) { counts.deferred.push('external_refunds'); return }
      const batch = await rpcRows(admin, 'claim_external_refund_checks',
        { p_limit: Math.min(EXTERNAL_WIDTH, LIMIT.externalRefunds - claimedTotal) })
      if (!batch.length) return
      claimedTotal += batch.length
      const callCfg = { ...cfg, timeoutMs: Math.min(DPAY_CALL_MS, Math.max(1_000, left - 3_000)) }
      const outcomes = await Promise.all(batch.map((row) => checkExternalRefund(admin, callCfg, row)))
      counts.externalRefundsChecked += batch.length
      counts.externalRefundAlerts += outcomes.filter((o) => o === 'alert').length
      counts.externalRefundErrors += outcomes.filter((o) => o === 'error').length
    }
  }
  for (const [name, needs, step] of steps) {
    if (!cfg && DPAY_STEPS.includes(name)) {
      counts.skipped[name] = DPAY_NOT_CONFIGURED
      continue
    }
    if (time.left() < needs) {
      counts.deferred.push(name)
      continue
    }
    try {
      await step()
    } catch (err) {
      console.error(`registration-jobs: ${name} failed:`, err?.message)
      if (name !== 'digest') {
        await raiseAlert(admin, 'jobs_step_failed', null, { step: name, error: String(err?.message ?? err) },
          { dedupeKey: `jobs_step_failed:${name}:${hour}` })
      }
    }
  }
  return counts
}
