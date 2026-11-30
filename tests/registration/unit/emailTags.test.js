import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailTags, KINDS, ROLES, RESENDABLE_KINDS } from '../../../supabase/functions/_shared/emailTags.js'
import { buildSendGridBody } from '../../../supabase/functions/_shared/email.js'
import { tagsFor } from '../helpers/emailCapture.js'

test('mailTags builds string tags and drops nulls', () => {
  assert.deepEqual(mailTags({ kind: 'consent_request', toRole: 'runner', eventId: 'e1', registrationIds: ['r1', 'r2'] }),
    { app: 'leszyrun', kind: 'consent_request', to_role: 'runner', event_id: 'e1', registration_ids: 'r1,r2' })
  assert.deepEqual(mailTags({ kind: 'refund', toRole: 'buyer', eventId: 'e1', orderId: 'o1', refId: 'f1' }),
    { app: 'leszyrun', kind: 'refund', to_role: 'buyer', event_id: 'e1', order_id: 'o1', ref_id: 'f1' })
})
test('mailTags refuses an unknown kind or role', () => {
  assert.throws(() => mailTags({ kind: 'x', toRole: 'runner', eventId: 'e' }))
  assert.throws(() => mailTags({ kind: 'refund', toRole: 'x', eventId: 'e' }))
})
test('vocabularies are exact', () => {
  assert.equal(KINDS.length, 20)
  assert.deepEqual(ROLES, ['runner', 'guardian', 'buyer', 'captain', 'holder', 'sender'])
  assert.deepEqual(RESENDABLE_KINDS, ['consent_request', 'order_confirmation', 'free_confirmation', 'payment_reminder', 'surcharge_request', 'refund'])
})
test('buildSendGridBody puts per-recipient tags in custom_args, one personalization each', () => {
  const b = buildSendGridBody({ to: ['a@x.pl', 'b@x.pl'], subject: 's', text: 't', tags: (a) => ({ kind: a }) }, 'f@x.pl')
  assert.deepEqual(b.personalizations.map((p) => p.custom_args), [{ kind: 'a@x.pl' }, { kind: 'b@x.pl' }])
  assert.deepEqual(b.personalizations.map((p) => p.to), [[{ email: 'a@x.pl' }], [{ email: 'b@x.pl' }]])
})
test('an object applies to every recipient', () => {
  const b = buildSendGridBody({ to: ['a@x.pl', 'b@x.pl'], subject: 's', text: 't', tags: { app: 'leszyrun' } }, 'f@x.pl')
  assert.deepEqual(b.personalizations.map((p) => p.custom_args), [{ app: 'leszyrun' }, { app: 'leszyrun' }])
})
test('buildSendGridBody without tags has no custom_args', () => {
  const b = buildSendGridBody({ to: 'a@x.pl', subject: 's', text: 't' }, 'f@x.pl')
  assert.equal(b.personalizations[0].custom_args, undefined)
})
test('tagsFor reads a captured message', () => {
  assert.deepEqual(tagsFor({ tags: { 'A@x.pl': { kind: 'refund' } } }, 'a@x.pl'), { kind: 'refund' })
  assert.deepEqual(tagsFor({}, 'a@x.pl'), {})
})
