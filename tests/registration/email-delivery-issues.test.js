// E-mail delivery issues in Zgłoszenia (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md
// §3, §4; plan Review Focus 3): the organizer's list carries each entry's open delivery issues.
// Rows of email_delivery_events are inserted directly (the webhook's tests cover how they arrive).
// LOCAL stack only.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { admin, fillThrottle, resetThrottle, sessionFor, withRetiredListUnreadable } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedFreeEvent, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { attemptFor, confirmOk, minutesFromNow, profileFor, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import { adult, minor, orderGroupOk, registerGroup } from './helpers/groups.js'
import { captain, freeTeamEvent, teamOk } from './helpers/teams.js'
import { hashToken, newToken } from '../../supabase/functions/_shared/registration/tokens.js'
import { warsawToday } from '../../supabase/functions/_shared/registration/dates.js'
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
  assert.match(mail.subject, /^Zapis potwierdzony — /, 'the added adult has not accepted yet')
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

// ---------------------------------------------------------------- edit_email (Task 7, spec §5)

const editEmail = (registrationId, email, session = owner) =>
  callFn('organizer-entry-action', session, { action: 'edit_email', registrationId, email })
const regRow = async (id) => (await db().from('registrations').select('*').eq('id', id).single()).data
const TOKEN_RE = /\/zgoda#([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/

/** An open consent request with a token we know → the token. */
async function openConsent(registrationId) {
  const { token, hash: tokenHash } = await newToken()
  const issued = await rpc('issue_consent_request', { p_registration_id: registrationId, p_token_hash: tokenHash })
  assert.equal(issued.data, true, JSON.stringify(issued.error))
  return token
}

test('edit_email: an added adult\'s typo is corrected on the entry and the participant; the consent link goes to the new address and the old one dies', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  const oldToken = await openConsent(addedId)
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail), outcome: 'bounced' })
  const fixed = runnerEmail('fixed')

  const r = await editEmail(addedId, `  ${fixed.toUpperCase()} `)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body, { data: { field: 'email', resent: ['consent_request'] } })
  const reg = await regRow(addedId)
  assert.equal(reg.email, fixed.toLowerCase())
  assert.equal(reg.profile_id, null)
  const { data: part } = await db().from('participants').select('email').eq('id', reg.participant_id).single()
  assert.equal(part.email, fixed.toLowerCase())

  const mails = await mailsOf(fixed, 'consent_request')
  assert.equal(mails.length, 1, 'one consent mail, never two')
  const newToken_ = (mails[0].text ?? mails[0].html ?? JSON.stringify(mails[0])).match(TOKEN_RE)?.[1]
  assert.ok(newToken_, 'the mail carries the link')
  const stored = await tokenHashOf(addedId)
  assert.equal(stored, await hashToken(newToken_))
  assert.notEqual(stored, await hashToken(oldToken), 'the link that went to the wrong address is dead')
  // The old issue is closed (its address is no longer the entry's); the re-send spent no allowance.
  assert.deepEqual((await list(event)).data.find((x) => x.id === addedId).deliveryIssues, [])
  assert.equal(await attempts(`email-resend:${addedId}`), 0)
  // Ids only in the audit.
  const { data: audit } = await db().from('organizer_actions').select('payload, target')
    .eq('action', 'entry_email_changed').eq('target', addedId)
  assert.equal(audit.length, 1)
  assert.ok(!JSON.stringify(audit[0].payload ?? {}).includes('@'))
})

test('edit_email: a named parent\'s address is corrected on guardian_email; the child\'s own email stays empty', async () => {
  const event = await freeTeamEvent(owner)
  const cat = event.categoryIds[0]
  const parent = runnerEmail('parent')
  const child = { ...minor(cat, { firstName: `Zosia${crypto.randomBytes(3).toString('hex')}` }), guardian: { name: 'Marta Leśna', email: parent } }
  const out = await teamOk(event, { members: [captain(), adult(cat, 'adult'), child] })
  const childId = out.registrations[2].id
  await openConsent(childId)
  const fixed = runnerEmail('parent-fixed')

  const r = await editEmail(childId, fixed)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.data.field, 'guardian_email')
  const reg = await regRow(childId)
  assert.equal(reg.guardian_email, fixed.toLowerCase())
  assert.equal(reg.email, null)
  assert.equal(reg.guardian_profile_id, null)
  const { data: part } = await db().from('participants').select('email').eq('id', reg.participant_id).single()
  assert.equal(part.email, null, 'the child\'s participant carries no address')
  assert.equal((await mailsOf(fixed, 'consent_request')).length, 1)
})

test('edit_email refusals: self → 409 not_editable, another live entry\'s address → 409 duplicate, gmail..com → 422, retired → 409', async () => {
  const { buyer, selfId, addedId } = await groupWithAddedAdult()
  let r = await editEmail(selfId, runnerEmail('x'))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'not_editable')

  r = await editEmail(addedId, buyer.toUpperCase())
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'duplicate')

  r = await editEmail(addedId, 'ala@gmail..com')
  assert.equal(r.status, 422, JSON.stringify(r.body))
  assert.equal(r.body.code, 'invalid_email')
  assert.ok(r.body.fields?.email)

  const retired = runnerEmail('retired')
  const ins = await db().from('deleted_email_hashes').upsert({ email_hash: hash(retired) }, { onConflict: 'email_hash' })
  assert.ifError(ins.error)
  r = await editEmail(addedId, retired)
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'email_retired')
  // F-28: the list of retired addresses cannot be read → the address is not saved.
  r = await withRetiredListUnreadable(() => editEmail(addedId, retired))
  assert.equal(r.status, 500, JSON.stringify(r.body))

  const member = await sessionFor('member@zatyrani-test.local')
  r = await editEmail(addedId, runnerEmail('m'), member)
  assert.equal(r.status, 403)
  const reg = await regRow(addedId)
  assert.notEqual(reg.email, retired)
})

test('edit_email on the race day (00:00 Warsaw on event_date) → 409 race_day, nothing changes', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  await setSettings(event.eventId, { closes_at: minutesFromNow(-1), event_date: warsawToday(new Date()) })
  const r = await editEmail(addedId, runnerEmail('late'))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'race_day')
  assert.equal((await regRow(addedId)).email, addedEmail.toLowerCase())
})

test('edit_email after close but before race day is allowed (consent can still be given)', async () => {
  const { event, addedId } = await groupWithAddedAdult()
  await setSettings(event.eventId, { closes_at: minutesFromNow(-1) })
  const r = await editEmail(addedId, runnerEmail('after-close'))
  assert.equal(r.status, 200, JSON.stringify(r.body))
})

test('edit_email to an address with an account links that profile; the entry is then no longer editable', async () => {
  const { event, addedId } = await groupWithAddedAdult()
  const known = runnerEmail('known')
  const profile = await profileFor(known)
  const r = await editEmail(addedId, known)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal((await regRow(addedId)).profile_id, profile)
  await insert(event, { registration_id: addedId, address_sha256: hash(known), outcome: 'blocked' })
  const row = (await list(event)).data.find((x) => x.id === addedId)
  assert.equal(row.deliveryIssues[0].canEdit, false)
  const again = await editEmail(addedId, runnerEmail('again'))
  assert.equal(again.status, 409)
  assert.equal(again.body.code, 'not_editable')
})

test('edit_email on a cancelled entry → 409 not_live', async () => {
  const { addedId } = await groupWithAddedAdult()
  const upd = await db().from('registrations').update({ status: 'cancelled' }).eq('id', addedId)
  assert.ifError(upd.error)
  const r = await editEmail(addedId, runnerEmail('gone'))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'not_live')
})

test('edit_email is capped: 3 per entry a day, the 4th is 429 and changes nothing; each edit spends the event\'s organizer-people too', async () => {
  const { event, addedId } = await groupWithAddedAdult()
  const peopleBefore = await attempts(`organizer-people:${event.eventId}`)
  for (let i = 0; i < 3; i++) {
    const r = await editEmail(addedId, runnerEmail(`cap${i}`))
    assert.equal(r.status, 200, JSON.stringify(r.body))
  }
  assert.equal(await attempts(`email-edit:${addedId}`), 3)
  assert.equal(await attempts(`organizer-people:${event.eventId}`), peopleBefore + 3)
  const stored = (await regRow(addedId)).email
  const fourth = runnerEmail('cap3')
  const r = await editEmail(addedId, fourth)
  assert.equal(r.status, 429, JSON.stringify(r.body))
  assert.equal(r.body.error, 'Adres tego zgłoszenia zmieniono już 3 razy w ciągu doby.')
  assert.equal((await regRow(addedId)).email, stored, 'the RPC never ran')
  assert.equal((await messagesTo(fourth)).length, 0)
  assert.equal(await attempts(`organizer-people:${event.eventId}`), peopleBefore + 3, 'nothing spent on the refusal')
})

test('edit_email: a refused edit (duplicate) gives both slots back', async () => {
  const { event, buyer, addedId } = await groupWithAddedAdult()
  const peopleBefore = await attempts(`organizer-people:${event.eventId}`)
  const r = await editEmail(addedId, buyer)
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'duplicate')
  assert.equal(await attempts(`email-edit:${addedId}`), 0)
  assert.equal(await attempts(`organizer-people:${event.eventId}`), peopleBefore)
})

test('edit_email: the event\'s organizer-people allowance spent → 429, the entry\'s slot given back', async () => {
  const { event, addedId } = await groupWithAddedAdult()
  await fillThrottle(`organizer-people:${event.eventId}`, 100)
  const r = await editEmail(addedId, runnerEmail('people'))
  assert.equal(r.status, 429, JSON.stringify(r.body))
  assert.equal(await attempts(`email-edit:${addedId}`), 0)
})

test('edit_email after closes_at changes the entry but leaves the host-owned participant row alone', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  await setSettings(event.eventId, { closes_at: minutesFromNow(-1) })
  const fixed = runnerEmail('closed')
  const r = await editEmail(addedId, fixed)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const reg = await regRow(addedId)
  assert.equal(reg.email, fixed.toLowerCase())
  const { data: part } = await db().from('participants').select('email').eq('id', reg.participant_id).single()
  assert.equal(part.email, addedEmail.toLowerCase())
})

// ---------------------------------------------------------------- email_details (Task 8, spec §4)

const emailDetails = (registrationId, session = owner) =>
  callFn('organizer-entry-action', session, { action: 'email_details', registrationId })

test('email_details: the current address of an editable issue, the runner\'s or the named parent\'s; 404 otherwise', async () => {
  const { event, selfId, addedId, addedEmail } = await groupWithAddedAdult()
  // No issue yet → 404, although the address could be corrected.
  assert.equal((await emailDetails(addedId)).status, 404)
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail) })
  let r = await emailDetails(addedId)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body, { data: { field: 'email', email: addedEmail.toLowerCase() } })

  // The self entry's issue is never editable: its address is a login.
  const { data: self } = await db().from('registrations').select('email').eq('id', selfId).single()
  await insert(event, { registration_id: selfId, kind: 'free_confirmation', to_role: 'runner', address_sha256: hash(self.email) })
  assert.equal((await emailDetails(selfId)).status, 404)

  // A club member gets 403, like every write of the panel; an unknown id 404.
  const member = await sessionFor('member@zatyrani-test.local')
  assert.equal((await emailDetails(addedId, member)).status, 403)
  assert.equal((await emailDetails(crypto.randomUUID())).status, 404)

  // From 00:00 Warsaw on race day nothing is editable.
  await setSettings(event.eventId, { closes_at: minutesFromNow(-1), event_date: warsawToday(new Date()) })
  assert.equal((await emailDetails(addedId)).status, 404)
})

test('email_details: a named parent\'s address (guardian_email)', async () => {
  const event = await freeTeamEvent(owner)
  const cat = event.categoryIds[0]
  const parent = runnerEmail('parent-d')
  const child = { ...minor(cat, { firstName: `Ola${crypto.randomBytes(3).toString('hex')}` }), guardian: { name: 'Marta Leśna', email: parent } }
  const out = await teamOk(event, { members: [captain(), adult(cat, 'adult'), child] })
  const childId = out.registrations[2].id
  await insert(event, { registration_id: childId, to_role: 'guardian', address_sha256: hash(parent) })
  const r = await emailDetails(childId)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body, { data: { field: 'guardian_email', email: parent.toLowerCase() } })
})

test('the CSV export honours the „Problemy z e-mailem” filter (emailIssues: true) and logs the key, never a value', async () => {
  const { event, addedId, addedEmail } = await groupWithAddedAdult()
  await insert(event, { registration_id: addedId, address_sha256: hash(addedEmail) })
  const all = await callFn('export-event-registrations', owner, { eventId: event.eventId, filter: {} })
  assert.equal(all.status, 200, JSON.stringify(all.body))
  const r = await callFn('export-event-registrations', owner, { eventId: event.eventId, filter: { emailIssues: true } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const lines = (csv) => csv.replace(/^﻿/, '').trim().split(/\r?\n/)
  assert.equal(lines(all.body.data.csv).length, 3, 'header and both people')
  assert.equal(lines(r.body.data.csv).length, 2, 'header and the one with an issue')
  assert.ok(r.body.data.csv.includes(addedEmail.toLowerCase()))
  const { data: audit } = await db().from('organizer_actions').select('payload')
    .eq('action', 'csv_exported').eq('event_id', event.eventId).order('created_at', { ascending: false }).limit(1)
  assert.deepEqual(audit[0].payload.filter, { keys: ['emailIssues'], search: false })
})
