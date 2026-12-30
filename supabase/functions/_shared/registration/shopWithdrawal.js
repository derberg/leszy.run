// The two e-mails of a withdrawal from an extras shop order (shop_withdrawals): the buyer's receipt and the
// statement for the club. Sent by withdraw-shop-order right after the statement is stored, and once more by
// registration-jobs when lost. The statement never depends on them.
import { sendEmail } from '../email.js'
import { mailTags } from '../emailTags.js'
import { publicSite } from './consentRequests.js'
import { warsawDayStart, warsawToday } from './dates.js'
import { CONFIRMATION_RETRY_HOURS, orderPageUrl, raiseAlert, refusedForNow } from './orderFlow.js'
import { shopWithdrawalClubEmail, shopWithdrawalReceiptEmail } from './shopMail.js'

const MAILS = {
  receipt: { stamp: 'receipt_sent_at', build: receiptMail },
  club: { stamp: 'club_sent_at', build: clubMail },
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

// No tags, like every notice to a club.
function clubMail({ w, eventId, args, club, settings }) {
  if (!settings.contact_email) throw new Error('no contact e-mail')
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

/** Builds and sends one of the two. → false when the buyer's address is gone; throws when not sent. */
async function deliverWithdrawalMail(admin, id, mail) {
  const w = await single(admin.from('shop_withdrawals').select('order_id, items, name, email, withdrawn_at, orders(event_id)').eq('id', id).single())
  const eventId = w.orders.event_id
  const settings = await single(admin.from('registration_settings')
    .select('name, event_date, contact_email, contact_phone, club_id').eq('event_id', eventId).single())
  const club = await single(admin.from('clubs').select('name, slug').eq('id', settings.club_id).single())
  const args = {
    event: { name: settings.name }, order: { id: w.order_id }, items: w.items, buyer: { name: w.name, email: w.email }, withdrawnAt: w.withdrawn_at,
  }
  const built = MAILS[mail].build({ w, eventId, args, club, settings })
  if (!built) return false
  const { tags, ...message } = built
  const res = await sendEmail({ ...message, noTracking: true, tags })
  if (res && res.ok === false) throw Object.assign(new Error(`e-mail not accepted (${res.status})`), { status: res.status })
  return true
}

/**
 * One of the two e-mails, at most once, by sendOrderConfirmation's rules: claimed (the stamp) before it is
 * sent; a first send that certainly failed gives the claim back for registration-jobs, one that may have
 * arrived keeps it and alerts. `claimed: true` is the job, which claimed already: a refusal for now within
 * CONFIRMATION_RETRY_HOURS of the statement gives the claim back, any other failure is alerted (email_failed,
 * with no name or address) and never re-sent. Never throws. `deliver` is for the tests.
 * @param {string} id shop_withdrawals.id
 * @param {'receipt'|'club'} mail
 * @returns {Promise<boolean>} sent
 */
export async function sendWithdrawalMail(admin, id, mail, { claimed = false, deliver = deliverWithdrawalMail } = {}) {
  const { stamp } = MAILS[mail]
  let mine = claimed
  try {
    if (!claimed) {
      const got = await single(admin.from('shop_withdrawals').update({ [stamp]: new Date().toISOString() })
        .eq('id', id).is(stamp, null).select('id'))
      if (!got?.length) return false
      mine = true
    }
    return await deliver(admin, id, mail)
  } catch (err) {
    console.error(`shop withdrawal: ${mail} e-mail not sent:`, id, err?.status ?? err?.code ?? '')
    if (!mine) return false
    const retry = claimed ? refusedForNow(err) : !err?.deliveryUnknown
    if (retry && await release(admin, id, stamp, claimed)) return false
    await alertFailed(admin, id, mail, err)
    return false
  }
}

/** Gives a claim back; the job's own only while the statement is younger than CONFIRMATION_RETRY_HOURS. */
async function release(admin, id, stamp, claimed) {
  let query = admin.from('shop_withdrawals').update({ [stamp]: null }).eq('id', id)
  if (claimed) query = query.gte('withdrawn_at', new Date(Date.now() - CONFIRMATION_RETRY_HOURS * 3_600_000).toISOString())
  const { data, error } = await query.select('id')
  if (error) console.error('shop withdrawal: claim not released:', id, error.message)
  return Boolean(data?.length)
}

async function alertFailed(admin, id, mail, err) {
  const { data } = await admin.from('shop_withdrawals').select('order_id').eq('id', id).maybeSingle()
  await raiseAlert(admin, 'email_failed', data?.order_id ?? null, {
    template: `shop_withdrawal_${mail}`, error: err?.deliveryUnknown ? 'no answer from the sender' : String(err?.message ?? err),
  })
}
