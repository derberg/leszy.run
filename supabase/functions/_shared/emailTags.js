// Tags a mail carries to SendGrid (custom_args) so the delivery webhook can tie an event back to the
// registration it was about. All values are strings; never an address or a name.
export const KINDS = [
  'order_confirmation', 'free_confirmation', 'payment_reminder', 'order_expired',
  'surcharge_request', 'surcharge_expired', 'surcharge_refunded', 'surcharge_confirmation',
  'competition_changed', 'refund', 'auto_refund', 'consent_request', 'transfer_invite',
  'transfer_cancelled', 'transfer_accepted', 'transfer_confirmation', 'transfer_holder',
  'team_swap', 'organizer_message', 'change_notice',
  'voucher_confirmation', 'voucher_reminder', 'voucher_refunded', 'voucher_entry_cancelled',
  'shop_confirmation', 'shop_pickup_changed', 'shop_withdrawal_receipt',
]
export const ROLES = ['runner', 'guardian', 'buyer', 'captain', 'holder', 'sender']
// Kinds the organizer may send again from Zgłoszenia.
export const RESENDABLE_KINDS = ['consent_request', 'order_confirmation', 'free_confirmation', 'payment_reminder', 'surcharge_request', 'refund']

export function mailTags({ kind, toRole, eventId, registrationIds = [], orderId = null, refId = null }) {
  if (!KINDS.includes(kind)) throw new Error(`mailTags: unknown kind ${kind}`)
  if (!ROLES.includes(toRole)) throw new Error(`mailTags: unknown toRole ${toRole}`)
  const tags = { app: 'leszyrun', kind, to_role: toRole }
  if (eventId != null) tags.event_id = String(eventId)
  const ids = (registrationIds ?? []).filter((id) => id != null).map(String)
  if (ids.length) tags.registration_ids = ids.join(',')
  if (orderId != null) tags.order_id = String(orderId)
  if (refId != null) tags.ref_id = String(refId)
  return tags
}
