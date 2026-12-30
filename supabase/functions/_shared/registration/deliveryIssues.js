// E-mail delivery issues in Zgłoszenia (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md
// §3, §4): one open issue from registration_email_issues() as the organizer's panel shows it. The
// Polish labels live here once, for the row and the dialogs. Plain ESM: Deno, Node and the browser.
import { RESENDABLE_KINDS } from '../emailTags.js'
import { registrationRole } from './group.js'
import { warsawToday } from './dates.js'

export const KIND_LABELS = {
  order_confirmation: 'potwierdzenie zapisu',
  free_confirmation: 'potwierdzenie zapisu',
  payment_reminder: 'przypomnienie o wpłacie',
  order_expired: 'informacja o wygaśnięciu zgłoszenia',
  surcharge_request: 'prośba o dopłatę',
  surcharge_expired: 'informacja o wygaśnięciu dopłaty',
  surcharge_refunded: 'informacja o zwrocie dopłaty',
  surcharge_confirmation: 'potwierdzenie dopłaty',
  competition_changed: 'informacja o zmianie konkurencji',
  refund: 'informacja o zwrocie',
  auto_refund: 'informacja o zwrocie',
  consent_request: 'prośba o zgodę',
  transfer_invite: 'zaproszenie do przejęcia pakietu',
  transfer_cancelled: 'informacja o cofnięciu zaproszenia',
  transfer_accepted: 'informacja o przejęciu pakietu',
  transfer_confirmation: 'potwierdzenie przejęcia pakietu',
  transfer_holder: 'informacja o przekazaniu pakietu',
  team_swap: 'informacja o zmianie składu',
  organizer_message: 'wiadomość od organizatora',
  change_notice: 'informacja o zmianach w wydarzeniu',
  voucher_confirmation: 'voucher po zakupie',
  voucher_reminder: 'przypomnienie o voucherze',
  voucher_refunded: 'informacja o zwrocie za voucher',
  voucher_entry_cancelled: 'informacja o anulowaniu zgłoszenia opłaconego voucherem',
  shop_confirmation: 'potwierdzenie zakupu w sklepiku',
  shop_pickup_changed: 'informacja o zmianie odbioru',
  shop_withdrawal_receipt: 'potwierdzenie odstąpienia od umowy',
}

export const OUTCOME_LABELS = {
  bounced: 'skrzynka nie istnieje',
  blocked: 'odrzucony przez serwer odbiorcy',
  dropped: 'adres zablokowany po wcześniejszym zwrocie',
}

// SendGrid drops a mail to an address on one of its suppression lists (bounce, invalid, unsubscribe,
// spam report): sent again unchanged, it is dropped again, so only a corrected address helps.
const SUPPRESSION = /bounced address|invalid|unsubscribed address|spam reporting address/i

// '23.11': the Warsaw day of the instant, month always two digits.
function dayMonth(instant) {
  const [, month, day] = warsawToday(new Date(instant)).split('-')
  return `${Number(day)}.${month}`
}

/**
 * Whether the organizer may correct the address the failed mail went to: an added adult's own
 * address with no account behind it (role 'runner'), or a named parent's with no account (role
 * 'guardian'). Every other address is somebody's login. `editOpen` is false from 00:00 Warsaw on
 * race day. `reg` is the registrations row (profile_id, guardian_named, guardian_profile_id and
 * the fields registrationRole reads).
 */
function editable(issue, reg, editOpen) {
  if (!editOpen) return false
  const role = registrationRole(reg)
  if (issue.to_role === 'runner') return role === 'adult' && reg.profile_id == null
  if (issue.to_role === 'guardian') return role === 'minor' && reg.guardian_named === true && reg.guardian_profile_id == null
  return false
}

/**
 * One row of registration_email_issues() for the panel (a buyer's mail is labelled for the payer
 * when it was about an order, for the person who registered when there is none: a free entry) → { kind, toRole, outcome, reason, at,
 * label, canResend, canEdit }. `reason` is the stored one, already masked by the webhook.
 */
export function issueView(issue, reg, { editOpen = true } = {}) {
  const resendable = RESENDABLE_KINDS.includes(issue.kind)
  const canResend = resendable && (issue.outcome === 'blocked'
    || (issue.outcome === 'dropped' && !SUPPRESSION.test(issue.reason ?? '')))
  const kindLabel = KIND_LABELS[issue.kind] ?? 'wiadomość'
  const outcomeLabel = OUTCOME_LABELS[issue.outcome] ?? 'nie dostarczono'
  const label = `E-mail nie dotarł: ${kindLabel} — ${outcomeLabel} (${dayMonth(issue.occurred_at)})`
    + (issue.to_role !== 'buyer' ? '' : issue.order_id ? ' (do płacącego)' : ' (do osoby zapisującej)')
  return {
    kind: issue.kind,
    toRole: issue.to_role,
    outcome: issue.outcome,
    reason: issue.reason ?? null,
    at: issue.occurred_at,
    label,
    canResend,
    canEdit: editable(issue, reg, editOpen),
  }
}
