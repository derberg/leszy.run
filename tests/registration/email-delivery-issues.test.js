// E-mail delivery issues in Zgłoszenia (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md
// §3, §4; plan Review Focus 3): the organizer's list carries each entry's open delivery issues.
// Rows of email_delivery_events are inserted directly (the webhook's tests cover how they arrive).
// LOCAL stack only.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { admin, fillThrottle, resetThrottle, sessionFor } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedFreeEvent, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { attemptFor, confirmOk, profileFor, rpc, runnerEmail } from './helpers/orders.js'
import { adult, orderGroupOk, registerGroup } from './helpers/groups.js'
import { messagesTo, tagsFor } from './helpers/emailCapture.js'

const db = () => admin()
const hash = (address) => crypto.createHash('sha256').update(address.toLowerCase(), 'utf8').digest('hex')
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString()

let owner
before(async () => {
  await resetThrottle()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})

/** A free group: the buyer runs and adds an adult with no account → { event, selfId, addedId, addedEmail }. */
async function groupWithAddedAdult({ added = runnerEmail('added') } = {}) {
  const event = await createPublishedFreeEvent(owner)
  const buyer = runnerEmail('buyer')
  const r = await registerGroup(event, [adult(event.categoryIds[0], 'self', buyer), adult(event.categoryIds[0], 'adult', added)],
    { profileId: await profileFor(buyer) })
  assert.ifError(r.error)
  const regs = r.data.registrations
  return { event, buyer, selfId: regs.find((x) => x.role === 'self').id, addedId: regs.find((x) => x.role === 'adult').id, addedEmail: added }
}

async function insert(event, over) {
  const r = await db().from('email_delivery_events').insert({
    event_id: event.eventId,
    sg_event_id: `sg-${crypto.randomUUID()}`,
    kind: 'consent_request',
    to_role: 'runner',
    outcome: 'bounced',
    reason: '550 5.1.1 mailbox unavailable',
    occurred_at: minutesAgo(10),
    ...over,
  })
  assert.ifError(r.error)
}

async function list(event, session = owner) {
  const r = await callFn('list-event-registrations', session, { eventId: event.eventId })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body
}

test('a bounced consent request shows on the added adult\'s row, editable, and is counted', async () => {
  const { event, selfId, addedId, addedEmail } = await groupWithAddedAdult()
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail) })
  const body = await list(event)
  const row = body.data.find((x) => x.id === addedId)
  assert.equal(row.deliveryIssues.length, 1)
  const [issue] = row.deliveryIssues
  assert.equal(issue.kind, 'consent_request')
  assert.equal(issue.toRole, 'runner')
  assert.equal(issue.outcome, 'bounced')
  assert.match(issue.label, /^E-mail nie dotarł: prośba o zgodę — skrzynka nie istnieje \(\d{1,2}\.\d{2}\)$/)
  assert.equal(issue.canResend, false, 'a bounced address is dropped again unchanged')
  assert.equal(issue.canEdit, true, 'an added adult with no account')
  // The view never carries an address.
  assert.ok(!JSON.stringify(row.deliveryIssues).includes('@'))
  assert.deepEqual(body.data.find((x) => x.id === selfId).deliveryIssues, [])
  assert.equal(body.counts.deliveryIssues, 1)
})

test('a newer delivered event closes the issue', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail), outcome: 'blocked', occurred_at: minutesAgo(20) })
  let body = await list(event)
  assert.equal(body.data.find((x) => x.id === addedId).deliveryIssues[0].canResend, true, 'blocked can be sent again')
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail), outcome: 'delivered', reason: null, occurred_at: minutesAgo(5) })
  body = await list(event)
  assert.deepEqual(body.data.find((x) => x.id === addedId).deliveryIssues, [])
  assert.equal(body.counts.deliveryIssues, 0)
})

test('Review Focus 3: after the address was corrected, a late event for the old address reopens nothing', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  const fixed = runnerEmail('fixed')
  const upd = await db().from('registrations').update({ email: fixed }).eq('id', addedId)
  assert.ifError(upd.error)
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail), occurred_at: minutesAgo(30) })
  const body = await list(event)
  assert.deepEqual(body.data.find((x) => x.id === addedId).deliveryIssues, [])
  assert.equal(body.counts.deliveryIssues, 0)
})

test('a self entry\'s confirmation dropped as a suppression: neither editable nor resendable', async () => {
  const { event, selfId } = await groupWithAddedAdult()
  const { data: self } = await db().from('registrations').select('email').eq('id', selfId).single()
  await insert(event, { registration_id: selfId, kind: 'free_confirmation', to_role: 'runner', outcome: 'dropped', reason: 'Bounced Address', address_sha256: hash(self.email) })
  const row = (await list(event)).data.find((x) => x.id === selfId)
  assert.equal(row.deliveryIssues.length, 1)
  assert.equal(row.deliveryIssues[0].canEdit, false)
  assert.equal(row.deliveryIssues[0].canResend, false, 'a suppression drop')
})

test('a club member (not owner or admin) still gets 404', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail) })
  const member = await sessionFor('member@zatyrani-test.local')
  const r = await callFn('list-event-registrations', member, { eventId: event.eventId })
  assert.equal(r.status, 404)
  assert.equal(r.body.data, undefined)
})

// ---------------------------------------------------------------- resend_email (Task 6, spec §6)

const resend = (registrationId, kind, session = owner, extra = {}) =>
  callFn('organizer-entry-action', session, { action: 'resend_email', registrationId, kind, ...extra })
const attempts = async (key) => (await db().from('otp_throttle').select('attempts').eq('key', key).maybeSingle()).data?.attempts ?? 0
const tokenHashOf = async (registrationId) =>
  (await db().from('consent_requests').select('token_hash').eq('registration_id', registrationId).single()).data?.token_hash
/** Messages to `address` carrying tag kind `kind`. */
const mailsOf = async (address, kind) => (await messagesTo(address)).filter((m) => tagsFor(m, address).kind === kind)

test('a blocked consent request is sent again: a new tagged mail, the token rotated, the resend logged', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail), outcome: 'blocked', reason: '421 try later' })
  // register_free alone issues no request (register-free does, after it): the first link, as it would.
  const issued = await rpc('issue_consent_request', { p_registration_id: addedId, p_token_hash: crypto.randomBytes(32).toString('hex') })
  assert.equal(issued.data, true, JSON.stringify(issued.error))
  const before = await mailsOf(addedEmail, 'consent_request')
  const hashBefore = await tokenHashOf(addedId)

  const r = await resend(addedId, 'consent_request')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body, { data: { sent: true } })
  const after = await mailsOf(addedEmail, 'consent_request')
  assert.equal(after.length, before.length + 1)
  const tags = tagsFor(after.at(-1), addedEmail)
  assert.equal(tags.registration_ids, addedId)
  assert.equal(tags.to_role, 'runner')
  assert.notEqual(await tokenHashOf(addedId), hashBefore, 'the old link dies')
  const { data: logged } = await db().from('organizer_actions').select('target, payload')
    .eq('event_id', event.eventId).eq('action', 'email_resent')
  assert.deepEqual(logged, [{ target: addedId, payload: { registrationId: addedId, kind: 'consent_request' } }])
  assert.equal(await attempts(`email-resend:${addedId}`), 1)
})

test('a bounced consent request on an unchanged address cannot be sent again (409 not_resendable); no issue → 404', async () => {
  const { event, selfId, addedId, addedEmail } = await groupWithAddedAdult()
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail), outcome: 'bounced' })
  const r = await resend(addedId, 'consent_request')
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'not_resendable')
  assert.equal(r.body.error, 'Tego e-maila nie da się wysłać ponownie.')
  assert.equal(await attempts(`email-resend:${addedId}`), 0, 'a refusal spends nothing')

  const none = await resend(selfId, 'consent_request')
  assert.equal(none.status, 404)
  const unknownKind = await resend(addedId, 'login_code')
  assert.equal(unknownKind.status, 404)
})

test('a club member (not owner or admin) cannot resend', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail), outcome: 'blocked' })
  const member = await sessionFor('member@zatyrani-test.local')
  const r = await resend(addedId, 'consent_request', member)
  // loadOrganizerEvent(…, { write: true }): a member's write is 403.
  assert.equal(r.status, 403, JSON.stringify(r.body))
  assert.equal(await attempts(`email-resend:${addedId}`), 0)
})

test('Review Focus 1: a group order\'s blocked confirmation shows on all 3 rows; one resend sends one mail, the 4th that day from any row is 429', async () => {
  const event = await createPublishedPaidEvent(owner)
  const [cat] = event.categoryIds
  const buyer = runnerEmail('payer')
  const order = await orderGroupOk(event, [adult(cat, 'self', buyer), adult(cat, 'adult'), adult(cat, 'adult')])
  const att = await attemptFor(order.orderId, order.total)
  assert.equal((await confirmOk(order.orderId, att.txn, order.total)).outcome, 'confirmed')
  const { data: regs } = await db().from('registrations').select('id').eq('order_id', order.orderId).order('created_at')
  assert.equal(regs.length, 3)
  // The webhook stores one row per registration named in the mail's tags.
  const sg = `sg-${crypto.randomUUID()}`
  for (const reg of regs) {
    await insert(event, {
      registration_id: reg.id, sg_event_id: sg, kind: 'order_confirmation', to_role: 'buyer', order_id: order.orderId,
      outcome: 'blocked', reason: '421 try later', address_sha256: hash(buyer),
    })
  }
  const body = await list(event)
  for (const reg of regs) {
    const issues = body.data.find((x) => x.id === reg.id).deliveryIssues
    assert.equal(issues.length, 1)
    assert.equal(issues[0].canResend, true)
  }

  const before = (await mailsOf(buyer, 'order_confirmation')).length
  const r = await resend(regs[1].id, 'order_confirmation')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const sent = await mailsOf(buyer, 'order_confirmation')
  assert.equal(sent.length, before + 1, 'one mail for the whole order')
  assert.deepEqual(tagsFor(sent.at(-1), buyer).registration_ids.split(',').sort(), regs.map((x) => x.id).sort())
  assert.equal(await attempts(`email-resend:order:${order.orderId}`), 1)
  assert.equal(await attempts(`email-resend:${regs[1].id}`), 0)
  const { data: ord } = await db().from('orders').select('confirmation_sent_at').eq('id', order.orderId).single()

  assert.equal((await resend(regs[0].id, 'order_confirmation')).status, 200)
  assert.equal((await resend(regs[2].id, 'order_confirmation')).status, 200)
  const fourth = await resend(regs[1].id, 'order_confirmation')
  assert.equal(fourth.status, 429, JSON.stringify(fourth.body))
  assert.equal(fourth.body.error, 'Wysłano już 3 razy w ciągu doby.')
  assert.equal((await mailsOf(buyer, 'order_confirmation')).length, before + 3)
  const { data: ordAfter } = await db().from('orders').select('confirmation_sent_at').eq('id', order.orderId).single()
  assert.equal(ordAfter.confirmation_sent_at, ord.confirmation_sent_at, 'the resend never touches the claim')
})

test('the sender refuses the resend: 502 email_failed and the allowance is given back', async () => {
  // runner-bounce-… is refused by the capture server (helpers/emailCaptureServer.js), as a SendGrid outage.
  const bounce = runnerEmail('bounce')
  const { event, addedId } = await groupWithAddedAdult({ added: bounce })
  await insert(event, { registration_id: addedId, address_sha256: hash(bounce), outcome: 'blocked', reason: '421 try later' })
  const r = await resend(addedId, 'consent_request')
  assert.equal(r.status, 502, JSON.stringify(r.body))
  assert.equal(r.body.code, 'email_failed')
  assert.equal(await attempts(`email-resend:${addedId}`), 0, 'the allowance is back')
  assert.equal(await attempts(`consent-remind:${addedId}`), 0, 'and the consent reminder allowance')
  const { data: logged } = await db().from('organizer_actions').select('id').eq('event_id', event.eventId).eq('action', 'email_resent')
  assert.deepEqual(logged, [])
})

test('a free group\'s blocked confirmation goes again to the person who registered, once, listing the group', async () => {
  const { event, buyer, selfId, addedId } = await groupWithAddedAdult()
  const sg = `sg-${crypto.randomUUID()}`
  for (const id of [selfId, addedId]) {
    await insert(event, { registration_id: id, sg_event_id: sg, kind: 'free_confirmation', to_role: 'buyer', outcome: 'blocked', reason: '421 try later', address_sha256: hash(buyer) })
  }
  const row = (await list(event)).data.find((x) => x.id === addedId)
  assert.equal(row.deliveryIssues.length, 1, 'a free group has no order: the buyer is the registering account')
  const before = (await mailsOf(buyer, 'free_confirmation')).length
  const r = await resend(addedId, 'free_confirmation')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const sent = await mailsOf(buyer, 'free_confirmation')
  assert.equal(sent.length, before + 1)
  const mail = sent.at(-1)
  assert.deepEqual(tagsFor(mail, buyer).registration_ids.split(',').sort(), [selfId, addedId].sort())
  assert.match(mail.subject, /^Jesteście na liście — /)
})

test('a pending order\'s blocked payment reminder is sent again and spends its own allowance too', async () => {
  const event = await createPublishedPaidEvent(owner)
  const [cat] = event.categoryIds
  const buyer = runnerEmail('payer')
  const order = await orderGroupOk(event, [adult(cat, 'self', buyer), adult(cat, 'adult')])
  const { data: regs } = await db().from('registrations').select('id').eq('order_id', order.orderId)
  for (const reg of regs) {
    await insert(event, { registration_id: reg.id, kind: 'payment_reminder', to_role: 'buyer', order_id: order.orderId, outcome: 'blocked', address_sha256: hash(buyer) })
  }
  const before = (await mailsOf(buyer, 'payment_reminder')).length
  const r = await resend(regs[0].id, 'payment_reminder')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal((await mailsOf(buyer, 'payment_reminder')).length, before + 1)
  assert.equal(await attempts(`email-resend:order:${order.orderId}`), 1)
  assert.equal(await attempts(`pay-remind:${order.orderId}`), 1)
})

test('a blocked refund notice is sent again for the refund it was about, without its claim', async () => {
  const event = await createPublishedPaidEvent(owner)
  const [cat] = event.categoryIds
  const buyer = runnerEmail('payer')
  const order = await orderGroupOk(event, [adult(cat, 'self', buyer)])
  const att = await attemptFor(order.orderId, order.total)
  assert.equal((await confirmOk(order.orderId, att.txn, order.total)).outcome, 'confirmed')
  const { data: line } = await db().from('order_lines').select('id, registration_id').eq('order_id', order.orderId).eq('kind', 'entry').single()
  const ownerId = await profileFor('owner@zatyrani-test.local')
  const reserved = await rpc('reserve_organizer_refund', { p_line_id: line.id, p_grosze: 1000, p_actor: ownerId, p_request_key: crypto.randomUUID() })
  assert.ifError(reserved.error)
  assert.ifError((await rpc('finish_organizer_refund', { p_refund_id: reserved.data.refundId, p_outcome: 'accepted' })).error)
  await insert(event, {
    registration_id: line.registration_id, kind: 'refund', to_role: 'buyer', order_id: order.orderId,
    ref_id: reserved.data.refundId, outcome: 'blocked', address_sha256: hash(buyer),
  })
  const before = (await mailsOf(buyer, 'refund')).length
  const r = await resend(line.registration_id, 'refund')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const sent = await mailsOf(buyer, 'refund')
  assert.equal(sent.length, before + 1)
  assert.equal(tagsFor(sent.at(-1), buyer).ref_id, reserved.data.refundId)
  const { data: refund } = await db().from('refunds').select('runner_notified_at').eq('id', reserved.data.refundId).single()
  assert.equal(refund.runner_notified_at, null, 'the job\'s claim is left alone')
})

test('the consent request\'s own 3 a day are spent: 429 says so, and the re-send allowance is given back', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail), outcome: 'blocked', reason: '421 try later' })
  await fillThrottle(`consent-remind:${addedId}`, 3)
  const r = await resend(addedId, 'consent_request')
  assert.equal(r.status, 429, JSON.stringify(r.body))
  assert.equal(r.body.error, 'Prośbę o zgodę można wysłać najwyżej 3 razy na dobę.')
  assert.equal(await attempts(`email-resend:${addedId}`), 0)
})

test('a free registration\'s buyer issue is labelled for the person who registered', async () => {
  const { event, buyer, selfId } = await groupWithAddedAdult()
  await insert(event, { registration_id: selfId, kind: 'free_confirmation', to_role: 'buyer', outcome: 'blocked', address_sha256: hash(buyer) })
  const row = (await list(event)).data.find((x) => x.id === selfId)
  assert.match(row.deliveryIssues[0].label, / \(do osoby zapisującej\)$/)
})
