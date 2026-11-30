// E-mail delivery issues in Zgłoszenia (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md
// §3, §4; plan Review Focus 3): the organizer's list carries each entry's open delivery issues.
// Rows of email_delivery_events are inserted directly (the webhook's tests cover how they arrive).
// LOCAL stack only.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { admin, resetThrottle, sessionFor } from './helpers/stack.js'
import { acceptAgreement, callFn, createPublishedFreeEvent } from './helpers/registrationFixtures.js'
import { profileFor, runnerEmail } from './helpers/orders.js'
import { adult, registerGroup } from './helpers/groups.js'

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
async function groupWithAddedAdult() {
  const event = await createPublishedFreeEvent(owner)
  const buyer = runnerEmail('buyer')
  const added = runnerEmail('added')
  const r = await registerGroup(event, [adult(event.categoryIds[0], 'self', buyer), adult(event.categoryIds[0], 'adult', added)],
    { profileId: await profileFor(buyer) })
  assert.ifError(r.error)
  const regs = r.data.registrations
  return { event, selfId: regs.find((x) => x.role === 'self').id, addedId: regs.find((x) => x.role === 'adult').id, addedEmail: added }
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
