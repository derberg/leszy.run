// The gift voucher e-mails to its buyer: the voucher issued (after payment), the reminder before it
// expires, and a refund of its payment. Pure, like emails.js: every input is passed in, amounts are
// integer grosze shown through formatPln. The voucher is sold by the organizer: its price is collected
// on the organizer's behalf, as an entry fee is, and nothing is payable to LESZY.RUN.
import { formatPln } from './money.js'
import { escapeHtml, htmlBlock, isoDay, textBlock } from './emails.js'
import { GIFT_CODE_TYPED, GIFT_LINK_LABEL, forfeitSentence, giftLinkHowTo, giftSignUp, giftValidUntilLabel } from './giftVouchers.js'

const dateTimeFmt = new Intl.DateTimeFormat('pl-PL', {
  timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const paidAtLabel = (iso) => {
  const d = iso ? new Date(iso) : null
  return d && !Number.isNaN(d.getTime()) ? dateTimeFmt.format(d) : null
}

function whenOf(event) {
  const when = [isoDay(event.eventDate), event.place].filter(Boolean).join(', ')
  return when ? ` (${when})` : ''
}

/** The voucher's facts: the code, its competition and the last day it works. */
function voucherFacts(voucher) {
  return [
    ['Kod vouchera', voucher.code],
    ['Konkurencja', voucher.competition],
  ]
}
/** The voucher link (its competition's form, the code filled in) and the plain event page, in HTML. */
const voucherLinks = (voucherUrl, eventUrl) =>
  `<p><a href="${escapeHtml(voucherUrl)}">${escapeHtml(GIFT_LINK_LABEL)}</a>: ${escapeHtml(voucherUrl)}<br>`
  + `Strona zawodów: <a href="${escapeHtml(eventUrl)}">${escapeHtml(eventUrl)}</a></p>`
const validLine = (voucher) => `Ważny do ${giftValidUntilLabel(voucher.validUntil)}`

/**
 * „Twój voucher na <wydarzenie>”, after payment. event { name, eventDate?, place? }, order { total,
 * paidTransactionId?, paidAt? }, voucher { code, competition, validUntil, dedication?, from?, isKids? (a kids
 * competition: the how-to also fits a guardian signing up a child) },
 * organizer { name } (the seller), orderUrl (the order page, where „Pobierz PDF” is), voucherUrl (the
 * voucher link, giftVoucherLink: its competition's form with the code filled in), eventUrl (the event
 * page without the code).
 */
export function giftVoucherIssuedEmail({ event, order, voucher, organizer = { name: 'Organizator' }, orderUrl, voucherUrl, eventUrl }) {
  const seller = organizer?.name ?? 'Organizator'
  const personal = [
    ...(voucher.dedication ? [['Dedykacja', voucher.dedication]] : []),
    ...(voucher.from ? [['Od', voucher.from]] : []),
  ]
  const money = [[`Cena vouchera (pobrana w imieniu i na rzecz Organizatora: ${seller})`, formatPln(order.total)]]
  const payment = [
    ...(order.paidTransactionId ? [['Transakcja dpay', order.paidTransactionId]] : []),
    ...(paidAtLabel(order.paidAt) ? [['Data płatności', paidAtLabel(order.paidAt)]] : []),
  ]
  const forfeit = forfeitSentence(voucher.validUntil)
  const how = `${giftLinkHowTo('ten link', { kids: voucher.isKids === true })} ${GIFT_CODE_TYPED}`
  const note = 'To potwierdzenie płatności, nie jest paragonem ani fakturą.'

  const text = [
    'Cześć,',
    '',
    `płatność za voucher na zawody ${event.name}${whenOf(event)} została przyjęta.`,
    '',
    ...textBlock(voucherFacts(voucher)),
    validLine(voucher),
    ...(personal.length ? ['', ...textBlock(personal)] : []),
    '',
    forfeit,
    '',
    how,
    `${GIFT_LINK_LABEL}: ${voucherUrl}`,
    `Strona zawodów: ${eventUrl}`,
    '',
    `Pobierz PDF (voucher do wydruku lub wysłania): ${orderUrl}`,
    '',
    ...textBlock(money),
    ...(payment.length ? textBlock(payment) : []),
    '',
    note,
    '',
    'LESZY.RUN',
  ].join('\n')

  const html = [
    '<p>Cześć,</p>',
    `<p>płatność za voucher na zawody <strong>${escapeHtml(event.name)}</strong>${escapeHtml(whenOf(event))} została przyjęta.</p>`,
    htmlBlock(voucherFacts(voucher)).replace(/<\/p>$/, `<br>${escapeHtml(validLine(voucher))}</p>`),
    personal.length ? htmlBlock(personal) : '',
    `<p><strong>${escapeHtml(forfeit)}</strong></p>`,
    `<p>${escapeHtml(how)}</p>`,
    voucherLinks(voucherUrl, eventUrl),
    `<p><a href="${escapeHtml(orderUrl)}">Pobierz PDF</a> (voucher do wydruku lub wysłania): ${escapeHtml(orderUrl)}</p>`,
    htmlBlock(money),
    payment.length ? htmlBlock(payment) : '',
    `<p>${escapeHtml(note)}</p>`,
    '<p>LESZY.RUN</p>',
  ].join('')

  return { subject: `Twój voucher na ${event.name}`, text, html }
}

/**
 * The reminder 7 or 2 days before an unused voucher expires (registration-jobs), or the organizer's own
 * reminder („Wyślij przypomnienie” in „Sprzedane vouchery”, organizer-vouchers `remind_gift`).
 * event { name }, voucher { code, competition, validUntil, isKids? }, daysLeft 7 | 2 (which automatic reminder)
 * or null (the organizer's, neutral wording, sent from the club and signed with organizer.name, which
 * it then requires), voucherUrl (giftVoucherLink), eventUrl (the event page without the code), replyTo
 * (the organizer's reminder only: the event's contact address the mail replies to; without one the
 * reply would reach LESZY.RUN, so the mail points to the event page's contact instead). It names
 * the last valid day, never „za N dni”: after a jobs outage the 7-day reminder can go out with fewer
 * days left.
 */
export function giftVoucherReminderEmail({ event, voucher, daysLeft, voucherUrl, eventUrl, organizer = null, replyTo = null }) {
  const manual = daysLeft === null
  if (!manual && daysLeft !== 7 && daysLeft !== 2) throw new Error(`giftVoucherReminderEmail: daysLeft ${daysLeft}`)
  if (manual && !organizer?.name) throw new Error('giftVoucherReminderEmail: the organizer\'s reminder needs organizer.name')
  const until = giftValidUntilLabel(voucher.validUntil)
  const lead = manual
    ? `Przypominamy: Twój voucher na zawody ${event.name} czeka na wykorzystanie. Jest ważny do ${until}.`
    : `Twój voucher na zawody ${event.name} jest ważny do ${until} i nie został jeszcze wykorzystany.`
  const after = 'Niewykorzystany voucher wygasa bez zwrotu. Aby z niego skorzystać, wystarczy otworzyć ten link albo kod QR '
    + `z PDF-u i ${giftSignUp(voucher.isKids === true)}. ${GIFT_CODE_TYPED}`
  const contact = !manual ? null
    : replyTo ? 'Pytania kieruj do organizatora: wystarczy odpowiedzieć na tę wiadomość.'
      : 'Pytania kieruj do organizatora: jego dane kontaktowe są na stronie zawodów.'
  const signature = manual ? organizer.name : 'LESZY.RUN'
  const text = [
    'Cześć,',
    '',
    lead,
    '',
    ...textBlock(voucherFacts(voucher)),
    validLine(voucher),
    '',
    after,
    `${GIFT_LINK_LABEL}: ${voucherUrl}`,
    `Strona zawodów: ${eventUrl}`,
    '',
    ...(contact ? [contact, ''] : []),
    signature,
  ].join('\n')
  const html = [
    '<p>Cześć,</p>',
    `<p>${escapeHtml(lead)}</p>`,
    htmlBlock(voucherFacts(voucher)).replace(/<\/p>$/, `<br>${escapeHtml(validLine(voucher))}</p>`),
    `<p>${escapeHtml(after)}</p>`,
    voucherLinks(voucherUrl, eventUrl),
    contact ? `<p>${escapeHtml(contact)}</p>` : '',
    `<p>${escapeHtml(signature)}</p>`,
  ].join('')
  const subject = manual
    ? `Przypomnienie: voucher na ${event.name} czeka na wykorzystanie`
    : `Twój voucher na ${event.name} jest ważny do ${until}`
  return { subject, text, html }
}

// Why the payment comes back: confirm_order's late refund reasons, its double payment, and an
// organizer's refund. 'late' is the neutral sentence for a reason with none of its own.
// Never „pozostaje ważny”: a refund dpay accepts on a later retry may find the voucher used or refunded.
const PAID_TWICE = 'Voucher był już opłacony, a ta płatność była kolejną. Jej zwrot nie zmienia nic w Twoim voucherze.'
const REFUND_REASONS = {
  late: 'Płatność dotarła, gdy voucher nie mógł już zostać wydany.',
  full: 'Zanim płatność dotarła, inne osoby zajęły ostatnie wolne miejsca w tej konkurencji, więc voucher nie mógł zostać wydany.',
  closed: 'Płatność dotarła później niż 7 dni przed zamknięciem zapisów, a voucher musi być ważny co najmniej tydzień, więc nie mógł zostać wydany.',
  // An expired order paid late after the organizer moved the close before its gift_valid_until
  // (registration_confirm_voucher, security review L2).
  close_moved: 'Organizator przesunął zamknięcie zapisów przed datę ważności vouchera, zaakceptowaną przy zamówieniu, więc voucher nie mógł zostać wydany.',
  unavailable: 'Płatność dotarła, gdy zapisy na tę konkurencję nie były już prowadzone, więc voucher nie mógł zostać wydany.',
  // An expired order paid after the validity it fixed (registration_confirm_voucher).
  gift_expired: 'Płatność dotarła po upływie daty ważności vouchera, więc voucher nie mógł już zostać wydany.',
  cancelled: 'Płatność dotarła po anulowaniu zamówienia vouchera.',
  double_payment: PAID_TWICE,
  double: PAID_TWICE, // the name executeRefund (orderFlow.js) gives a double payment
  organizer: 'Organizator zwrócił płatność za voucher.',
}

/**
 * A refund of a voucher payment. event { name }, order { id? }, amount (grosze, this refund), reason
 * (a key of REFUND_REASONS; any other throws). An automatic refund is the whole payment; the
 * organizer's may be part of it. cancelledEntry { competition, person { firstName, lastName } | null }:
 * the organizer's refund cancelled the entry the voucher paid for and that entry's address is the
 * buyer's own, so this one e-mail also tells them the entry was cancelled (no separate notice).
 */
export function giftVoucherRefundedEmail({ event, order, amount, reason, cancelledEntry = null }) {
  const why = REFUND_REASONS[reason]
  if (!why) throw new Error(`unknown refund reason: ${reason}`)
  const facts = [['Kwota zwrotu', formatPln(amount)], ...(order?.id ? [['Zamówienie', order.id]] : [])]
  const lead = reason === 'organizer'
    ? { text: `${why} Dotyczy zawodów ${event.name}.`, html: `${escapeHtml(why)} Dotyczy zawodów <strong>${escapeHtml(event.name)}</strong>.` }
    : {
        text: `zwracamy w całości Twoją płatność za voucher na zawody ${event.name}. ${why}`,
        html: `zwracamy w całości Twoją płatność za voucher na zawody <strong>${escapeHtml(event.name)}</strong>. ${escapeHtml(why)}`,
      }
  const back = 'Pieniądze wrócą tą samą drogą, którą zostały wysłane, zwykle w ciągu kilku dni roboczych.'
  const who = [cancelledEntry?.person?.firstName, cancelledEntry?.person?.lastName].filter(Boolean).join(' ')
  const cancelled = cancelledEntry
    ? {
        text: `Zapis na ${cancelledEntry.competition}, ${event.name}${who ? ` (${who})` : ''}, opłacony tym voucherem, został anulowany.`,
        html: `Zapis na ${escapeHtml(cancelledEntry.competition)}, <strong>${escapeHtml(event.name)}</strong>`
          + `${who ? ` (${escapeHtml(who)})` : ''}, opłacony tym voucherem, został anulowany.`,
      }
    : null
  const text = ['Cześć,', '', lead.text, ...(cancelled ? ['', cancelled.text] : []), '', ...textBlock(facts), '', back, '', 'LESZY.RUN'].join('\n')
  const html = ['<p>Cześć,</p>', `<p>${lead.html}</p>`, cancelled ? `<p>${cancelled.html}</p>` : '', htmlBlock(facts),
    `<p>${escapeHtml(back)}</p>`, '<p>LESZY.RUN</p>'].join('')
  const subject = cancelled
    ? `Zwrot płatności za voucher i anulowanie zapisu — ${event.name}`
    : `Zwrot płatności za voucher — ${event.name}`
  return { subject, text, html }
}

/**
 * The runner's notice that the organizer's refund of the gift voucher that paid for their entry
 * cancelled it (gift voucher task 8). No amount: the money went back to whoever bought the voucher,
 * never to the runner. Sent from the club („<club> przez LESZY.RUN”), reply-to its contact address,
 * plain text like the club's refund e-mail (organizerRefundEmail). No link: nothing for the runner to
 * open. event { name }, person { firstName, lastName } | null (the entry's own name; null for a
 * deleted account), organizer { name }, contactEmail the event's contact address (null: left out).
 */
export function giftEntryCancelledEmail({ event, person, organizer, contactEmail = null }) {
  const who = [person?.firstName, person?.lastName].filter(Boolean).join(' ')
  const text = [
    'Cześć,',
    '',
    `organizator zawodów ${event.name}, ${organizer.name}, anulował ${who ? `zgłoszenie: ${who}` : 'Twoje zgłoszenie'}.`,
    'Zgłoszenie było opłacone voucherem prezentowym, więc wpłata za voucher wróciła do osoby, która go kupiła.',
    '',
    contactEmail
      ? `Pytania kieruj do organizatora (${contactEmail}): wystarczy odpowiedzieć na tę wiadomość.`
      : 'Pytania kieruj do organizatora: wystarczy odpowiedzieć na tę wiadomość.',
    '',
    organizer.name,
  ].join('\n')
  return { subject: `Zgłoszenie anulowane — ${event.name}`, text }
}
