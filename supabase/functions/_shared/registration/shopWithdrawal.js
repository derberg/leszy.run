// The two e-mails of a withdrawal from an extras shop order (shop_withdrawals): the buyer's receipt and the
// statement for the club. withdraw-shop-order sends them right after it stored the statement; registration-jobs
// sends again whatever SendGrid has not accepted, from 15 minutes after the last try; the first try 6 hours
// after the statement is the last. Nothing is sent a day after the statement: an e-mail that has no answer by
// then is given up without a try (giveUpOldWithdrawalMails). The statement never depends on them.
import { sendEmail } from '../email.js'
import { mailTags } from '../emailTags.js'
import { isEmailRetired } from '../deletedEmails.js'
import { publicSite } from './consentRequests.js'
import { warsawDayStart, warsawToday } from './dates.js'
import { unconfirmedRefundGrosze } from './entries.js'
import { orderPageUrl, raiseAlert } from './orderFlow.js'
import { shopWithdrawalClubEmail, shopWithdrawalReceiptEmail } from './shopMail.js'

const MAILS = {
  receipt: { build: receiptMail, claimed: 'receipt_claimed_at', sent: 'receipt_sent_at', failed: 'receipt_failed_at' },
  club: { build: clubMail, claimed: 'club_claimed_at', sent: 'club_sent_at', failed: 'club_failed_at' },
}

async function single(query) {
  const { data, error } = await query
  if (error) throw error
  return data
}

function receiptMail({ w, eventId, args, club, settings }) {
  if (!w.email) return null
  return {
    to: w.email,
    ...shopWithdrawalReceiptEmail({
      ...args, club, contact: { email: settings.contact_email, phone: settings.contact_phone }, orderUrl: orderPageUrl(w.order_id),
    }),
    tags: mailTags({ kind: 'shop_withdrawal_receipt', toRole: 'buyer', eventId, orderId: w.order_id }),
  }
}

/**
 * The statement's items as the club must settle them now: `inFlight`, the club's own refund of the product that
 * dpay has not confirmed, and `givenBack`, what was accepted since the statement (an e-mail sent again later),
 * both in grosze.
 */
async function withRefunds(admin, items) {
  const ids = items.map((i) => i.lineId)
  const [refunds, lines] = await Promise.all([
    single(admin.from('refunds').select('order_line_id, kind, dpay_status, amount').in('order_line_id', ids)),
    single(admin.from('order_lines').select('id, amount').in('id', ids)),
  ])
  return items.map((i) => {
    const own = refunds.filter((r) => r.order_line_id === i.lineId)
    const back = own.filter((r) => r.dpay_status === 'accepted').reduce((n, r) => n + r.amount, 0)
    const left = lines.find((l) => l.id === i.lineId).amount - back
    return { ...i, inFlight: unconfirmedRefundGrosze({ refunds: own }), givenBack: i.amount - left }
  })
}

// No tags, like every notice to a club.
function clubMail({ w, eventId, args, club, settings }) {
  if (!settings.contact_email) throw Object.assign(new Error('no contact e-mail'), { permanent: true })
  // registration_refund_cutoff: the panel refunds until 00:00 on race day.
  const cutoff = settings.event_date ? warsawDayStart(settings.event_date).getTime() : 0
  return {
    to: settings.contact_email,
    ...shopWithdrawalClubEmail({
      ...args,
      refundUntil: Date.now() < cutoff ? warsawToday(new Date(cutoff - 1)) : null,
      panelUrl: `${publicSite()}/klub/${encodeURIComponent(club.slug)}/wydarzenia/${encodeURIComponent(eventId)}/zgloszenia`,
    }),
    ...(w.email ? { replyTo: w.email } : {}),
  }
}

/** Builds and sends one of the two. → false when the buyer's address is gone; throws when not accepted. */
async function deliverWithdrawalMail(admin, id, mail) {
  const w = await single(admin.from('shop_withdrawals').select('order_id, items, name, email, withdrawn_at, orders(event_id)').eq('id', id).single())
  const eventId = w.orders.event_id
  const settings = await single(admin.from('registration_settings')
    .select('name, event_date, contact_email, contact_phone, club_id').eq('event_id', eventId).single())
  const club = await single(admin.from('clubs').select('name, slug').eq('id', settings.club_id).single())
  const args = {
    event: { name: settings.name }, order: { id: w.order_id }, buyer: { name: w.name, email: w.email }, withdrawnAt: w.withdrawn_at,
    items: mail === 'club' ? await withRefunds(admin, w.items) : w.items,
  }
  const built = MAILS[mail].build({ w, eventId, args, club, settings })
  if (!built || (mail === 'receipt' && await isEmailRetired(admin, w.email))) return false
  const { tags, ...message } = built
  const res = await sendEmail({ ...message, noTracking: true, tags })
  if (res && res.ok === false) throw Object.assign(new Error(`e-mail not accepted (${res.status})`), { status: res.status })
  return true
}

// A 4xx that says nothing of the e-mail: our key or account (401, 403), a slow request (408), too many (429).
const TEMPORARY = new Set([401, 403, 408, 429])
/** The same request would be refused again: any other 4xx, or a race with no contact address. */
const refusedForGood = (err) => err?.permanent === true || (err?.status >= 400 && err.status < 500 && !TEMPORARY.has(err.status))

/**
 * One try of one of the two e-mails: claimed (a stamp) before it is sent, and stamped as sent only once SendGrid
 * accepted it. Unlike sendOrderConfirmation, whatever is not known to be accepted is sent again (no answer, a
 * refusal for now, a crash): a second copy does no harm. Given up, with an alert (email_failed, no name or
 * address): refused for good, or not accepted in the `last` try. An erased or retired address is given up
 * without an alert. Never throws. `deliver` is for the tests.
 * @param {string} id shop_withdrawals.id
 * @param {'receipt'|'club'} mail
 * @param {{ claimed?: boolean, last?: boolean }} [options] the job's: claim_shop_withdrawal_mails claimed it
 * @returns {Promise<'sent'|'retry'|'failed'>} as file_shop_withdrawal's `receipt`; 'retry': registration-jobs tries again
 */
export async function sendWithdrawalMail(admin, id, mail, { claimed = false, last = false, deliver = deliverWithdrawalMail } = {}) {
  const stamps = MAILS[mail]
  // The first writer wins: an e-mail once accepted stays „sent”.
  const stamp = async (column) => (await single(admin.from('shop_withdrawals').update({ [column]: new Date().toISOString() })
    .eq('id', id).is(column, null).is(stamps.sent, null).select('id'))).length > 0
  try {
    if (!claimed && !(await stamp(stamps.claimed))) return 'retry'
    if (await deliver(admin, id, mail)) {
      await stamp(stamps.sent)
      return 'sent'
    }
    await stamp(stamps.failed)
    return 'failed'
  } catch (err) {
    console.error(`shop withdrawal: ${mail} e-mail not sent:`, id, err?.status ?? err?.code ?? '')
    if (!last && !refusedForGood(err)) return 'retry'
    return await giveUp(admin, id, mail, err, () => stamp(stamps.failed)) ? 'failed' : 'retry'
  }
}

const DAY_MS = 86_400_000

/**
 * Gives up, with the same alert, the e-mails that a day after the statement are neither accepted nor given up:
 * claim_shop_withdrawal_mails hands them out no more. Sends nothing, so it runs also when no e-mail can go
 * out. An erased or retired buyer address gets no alert.
 * @param {number} limit of each of the two, a run; the rest waits for the next one
 */
export async function giveUpOldWithdrawalMails(admin, limit) {
  const dayAgo = new Date(Date.now() - DAY_MS).toISOString()
  for (const [mail, { sent, failed }] of Object.entries(MAILS)) {
    const query = admin.from('shop_withdrawals').select('id, email')
      .lte('withdrawn_at', dayAgo).is(sent, null).is(failed, null).order('withdrawn_at').limit(limit)
    const old = await single(mail === 'receipt' ? query.not('email', 'is', null) : query)
    for (const { id, email } of old) {
      const stampFailed = async () => (await single(admin.from('shop_withdrawals').update({ [failed]: new Date().toISOString() })
        .eq('id', id).is(failed, null).is(sent, null).select('id'))).length > 0
      // Not known: treated as not retired. Nothing is sent here, and the alert names no address.
      if (mail === 'receipt' && await isEmailRetired(admin, email).catch(() => false)) await stampFailed()
      else await giveUp(admin, id, mail, new Error('not accepted within a day of the statement'), stampFailed)
    }
  }
}

/** Alerts, then stops the re-sends. → false when either could not be stored: the job tries again. */
async function giveUp(admin, id, mail, err, stampFailed) {
  try {
    const { order_id: orderId } = await single(admin.from('shop_withdrawals').select('order_id').eq('id', id).single())
    const alerted = await raiseAlert(admin, 'email_failed', orderId, {
      template: `shop_withdrawal_${mail}`, error: err?.deliveryUnknown ? 'no answer from the sender' : String(err?.message ?? err),
    }, { dedupeKey: `shop_withdrawal_${mail}:${id}` })
    return alerted && await stampFailed()
  } catch (e) {
    console.error('shop withdrawal: not given up:', id, e?.code ?? '')
    return false
  }
}
