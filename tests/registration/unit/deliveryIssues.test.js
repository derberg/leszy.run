// E-mail delivery issues, task 5: one open issue as the organizer's panel shows it (issueView).
// Spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md §3, §4.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { issueView, KIND_LABELS, OUTCOME_LABELS } from '../../../supabase/functions/_shared/registration/deliveryIssues.js'
import { KINDS, RESENDABLE_KINDS } from '../../../supabase/functions/_shared/emailTags.js'

// 2026-11-23 22:30 UTC is 23.11 in Warsaw (UTC+1); 2026-11-23 23:30 UTC is already 24.11.
const issue = (over) => ({
  registration_id: 'r1', kind: 'order_confirmation', to_role: 'runner', outcome: 'bounced',
  reason: '550 5.1.1 mailbox unavailable', occurred_at: '2026-11-23T22:30:00Z', ...over,
})
// An added adult with no account: registered by somebody else, consent awaiting.
const addedAdult = { profile_id: null, registered_by_profile_id: 'buyer', consent_state: 'awaiting', guardian_named: false }
const self = { profile_id: 'p1', registered_by_profile_id: 'p1', consent_state: 'accepted', guardian_named: false }
const namedParentChild = { profile_id: null, registered_by_profile_id: 'cap', consent_state: 'awaiting', guardian_named: true, guardian_profile_id: null, guardian_name: 'Ewa' }
const captainChild = { profile_id: null, registered_by_profile_id: 'cap', consent_state: 'accepted', guardian_named: false, guardian_profile_id: 'cap', guardian_name: 'Jan' }

test('label: kind, outcome and the Warsaw day', () => {
  assert.equal(issueView(issue(), self).label, 'E-mail nie dotarł: potwierdzenie zapisu — skrzynka nie istnieje (23.11)')
  assert.equal(issueView(issue({ kind: 'consent_request', outcome: 'blocked', occurred_at: '2026-11-23T23:30:00Z' }), self).label,
    'E-mail nie dotarł: prośba o zgodę — odrzucony przez serwer odbiorcy (24.11)')
  assert.equal(issueView(issue({ kind: 'payment_reminder', outcome: 'dropped', occurred_at: '2026-03-05T10:00:00Z' }), self).label,
    'E-mail nie dotarł: przypomnienie o wpłacie — adres zablokowany po wcześniejszym zwrocie (5.03)')
  assert.equal(issueView(issue({ kind: 'refund' }), self).label,
    'E-mail nie dotarł: informacja o zwrocie — skrzynka nie istnieje (23.11)')
})

test('label: the buyer role says so: the payer of an order, the person who registered a free entry', () => {
  assert.equal(issueView(issue({ to_role: 'buyer', order_id: 'o1' }), self).label,
    'E-mail nie dotarł: potwierdzenie zapisu — skrzynka nie istnieje (23.11) (do płacącego)')
  assert.equal(issueView(issue({ kind: 'free_confirmation', to_role: 'buyer', order_id: null }), self).label,
    'E-mail nie dotarł: potwierdzenie zapisu — skrzynka nie istnieje (23.11) (do osoby zapisującej)')
  assert.equal(issueView(issue({ to_role: 'runner', order_id: 'o1' }), self).label,
    'E-mail nie dotarł: potwierdzenie zapisu — skrzynka nie istnieje (23.11)')
})

test('every kind and every open outcome has a Polish label', () => {
  for (const k of KINDS) assert.ok(KIND_LABELS[k], k)
  assert.deepEqual(Object.keys(OUTCOME_LABELS).sort(), ['blocked', 'bounced', 'dropped'])
})

test('the view carries kind, role, outcome, masked reason and time', () => {
  const v = issueView(issue(), self)
  assert.deepEqual(Object.keys(v).sort(), ['at', 'canEdit', 'canResend', 'kind', 'label', 'outcome', 'reason', 'toRole'])
  assert.equal(v.kind, 'order_confirmation')
  assert.equal(v.toRole, 'runner')
  assert.equal(v.outcome, 'bounced')
  assert.equal(v.reason, '550 5.1.1 mailbox unavailable')
  assert.equal(v.at, '2026-11-23T22:30:00Z')
})

test('canResend: a resendable kind, blocked or a dropped that is no suppression', () => {
  assert.equal(RESENDABLE_KINDS.length, 6)
  for (const kind of RESENDABLE_KINDS) {
    assert.equal(issueView(issue({ kind, outcome: 'blocked' }), self).canResend, true, `${kind} blocked`)
    assert.equal(issueView(issue({ kind, outcome: 'bounced' }), self).canResend, false, `${kind} bounced`)
    assert.equal(issueView(issue({ kind, outcome: 'dropped', reason: 'Bounced Address' }), self).canResend, false, `${kind} dropped bounced address`)
    assert.equal(issueView(issue({ kind, outcome: 'dropped', reason: 'Invalid' }), self).canResend, false, `${kind} dropped invalid`)
    assert.equal(issueView(issue({ kind, outcome: 'dropped', reason: 'Unsubscribed Address' }), self).canResend, false, `${kind} dropped unsubscribed`)
    assert.equal(issueView(issue({ kind, outcome: 'dropped', reason: 'Spam Reporting Address' }), self).canResend, false, `${kind} dropped spam report`)
    assert.equal(issueView(issue({ kind, outcome: 'dropped', reason: 'Recipient List over Package Quota' }), self).canResend, true, `${kind} dropped other`)
    assert.equal(issueView(issue({ kind, outcome: 'dropped', reason: null }), self).canResend, true, `${kind} dropped no reason`)
  }
  for (const kind of KINDS.filter((k) => !RESENDABLE_KINDS.includes(k))) {
    for (const outcome of ['blocked', 'dropped', 'bounced']) {
      assert.equal(issueView(issue({ kind, outcome, reason: null }), self).canResend, false, `${kind} ${outcome}`)
    }
  }
})

test('canEdit: an added adult without an account, for the runner role only', () => {
  assert.equal(issueView(issue({ to_role: 'runner' }), addedAdult).canEdit, true)
  assert.equal(issueView(issue({ to_role: 'buyer' }), addedAdult).canEdit, false)
  assert.equal(issueView(issue({ to_role: 'runner' }), { ...addedAdult, profile_id: 'p9' }).canEdit, false, 'the address is somebody\'s login')
})

test('canEdit: never the person who registered themselves, nor a buyer, captain, holder or sender address', () => {
  for (const to_role of ['runner', 'buyer', 'captain', 'holder', 'sender', 'guardian']) {
    assert.equal(issueView(issue({ to_role }), self).canEdit, false, to_role)
  }
})

test('canEdit: a named parent without an account, for the guardian role only', () => {
  assert.equal(issueView(issue({ kind: 'consent_request', to_role: 'guardian' }), namedParentChild).canEdit, true)
  assert.equal(issueView(issue({ kind: 'consent_request', to_role: 'runner' }), namedParentChild).canEdit, false)
  assert.equal(issueView(issue({ kind: 'consent_request', to_role: 'guardian' }), { ...namedParentChild, guardian_profile_id: 'g1' }).canEdit, false)
  assert.equal(issueView(issue({ kind: 'consent_request', to_role: 'guardian' }), captainChild).canEdit, false, 'the captain is the guardian')
})

test('canEdit: closed from 00:00 Warsaw on race day', () => {
  assert.equal(issueView(issue(), addedAdult, { editOpen: false }).canEdit, false)
  assert.equal(issueView(issue({ to_role: 'guardian' }), namedParentChild, { editOpen: false }).canEdit, false)
})
