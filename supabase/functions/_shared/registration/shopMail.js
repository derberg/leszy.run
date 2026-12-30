// The extras shop's e-mails to its buyer: the confirmation after payment and an automatic refund of a
// payment. Pure, like emails.js: every input is passed in, amounts are integer grosze shown through
// formatPln. The club is the seller, the goods are collected on site only, and nothing is payable to
// LESZY.RUN. Every wording of these e-mails, the withdrawal paragraph included, lives here.
import { formatPln } from './money.js'
import { escapeHtml, htmlBlock, isoDay, textBlock } from './emails.js'
import { NO_SHIPPING } from './shop.js'

const PICKUP_ONLY = `Zamówienie odbierzesz tylko na miejscu. ${NO_SHIPPING}`

// „Koszulka 2027, L × 2”; a product whose only variant repeats its name is named once.
const itemLabel = ({ name, variant, qty }) =>
  `${[name, variant && variant !== name ? variant : null].filter(Boolean).join(', ')} × ${qty}`

const hoursLabel = ({ date, from, to, note }) => `${isoDay(date)}, ${from}–${to}${note ? ` (${note})` : ''}`

/** A list of lines in HTML, each on its own row. */
const htmlLines = (lines) => lines.map((l) => escapeHtml(l)).join('<br>')

/**
 * „Odbiór na miejscu — <wydarzenie>”, after payment. event { name }, club { name } (the seller),
 * items [{ name, variant, qty, amount }], total (grosze), pickup { place, hours: [{ date, from, to,
 * note }], date }, contact { email, phone } (either may be null), orderUrl (the order page).
 *
 * The withdrawal paragraph promises only what the system does: organizer refunds go through dpay
 * until 00:00 on race day (registration_refund_cutoff), and never after it.
 */
export function shopConfirmationEmail({ event, club, items, total, pickup, contact, orderUrl }) {
  const seller = club?.name ?? 'Organizator'
  const hours = (pickup?.hours ?? []).map(hoursLabel)
  const place = [['Miejsce odbioru', pickup?.place ?? '']]
  const date = pickup?.date ? [['Data zawodów', isoDay(pickup.date)]] : []
  const products = items.map((i) => [itemLabel(i), formatPln(i.amount)])
  const sum = [['Razem', formatPln(total)], ['Sprzedawca', seller]]
  const reach = [contact?.email, contact?.phone].filter(Boolean).join(', ')
  const contactLine = reach ? `Kontakt: ${reach}` : 'Dane kontaktowe organizatora są na stronie zawodów.'
  const accepted = `Płatność za zakupy w sklepiku zawodów ${event.name} została przyjęta.`
  const withdraw = 'Od umowy możesz odstąpić w ciągu 14 dni od odbioru zamówienia. Wystarczy, że napiszesz do organizatora. '
    + 'Przed dniem zawodów organizator zwraca pieniądze online, tą samą drogą, którą zostały wysłane. '
    + 'Od dnia zawodów rozliczasz się z organizatorem bezpośrednio.'
  const note = 'To potwierdzenie płatności, nie jest paragonem ani fakturą.'

  const text = [
    PICKUP_ONLY,
    '',
    ...textBlock(place),
    'Godziny odbioru:',
    ...hours.map((h) => `- ${h}`),
    ...textBlock(date),
    '',
    accepted,
    '',
    ...textBlock(products),
    ...textBlock(sum),
    '',
    contactLine,
    '',
    withdraw,
    '',
    `Twoje zamówienie: ${orderUrl}`,
    '',
    note,
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    `<p><strong>${escapeHtml(PICKUP_ONLY)}</strong></p>`,
    htmlBlock(place),
    `<p>Godziny odbioru:<br>${htmlLines(hours)}</p>`,
    date.length ? htmlBlock(date) : '',
    `<p>${escapeHtml(accepted)}</p>`,
    htmlBlock(products),
    htmlBlock(sum),
    `<p>${escapeHtml(contactLine)}</p>`,
    `<p>${escapeHtml(withdraw)}</p>`,
    `<p><a href="${escapeHtml(orderUrl)}">Twoje zamówienie</a>: ${escapeHtml(orderUrl)}</p>`,
    `<p>${escapeHtml(note)}</p>`,
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Odbiór na miejscu — ${event.name}`, text, html }
}

// Why the payment comes back: registration_confirm_shop's reasons, a cancelled order and a second
// payment. 'late' is the neutral sentence for a reason with none of its own.
const DOUBLE = 'Zamówienie było już opłacone, a ta płatność była kolejną. Zwracamy tylko ją, samo zamówienie się nie zmienia.'
const REFUND_REASONS = {
  late: 'Płatność dotarła, gdy zamówienie nie mogło już zostać przyjęte.',
  stock: 'Płatność dotarła po wygaśnięciu zamówienia, a w tym czasie zabrakło zamówionych sztuk.',
  closed: 'Płatność dotarła po wygaśnięciu zamówienia, gdy termin zamówień już minął.',
  unavailable: 'Płatność dotarła po wygaśnięciu zamówienia, gdy sklepik nie sprzedawał już tych produktów.',
  cancelled: 'Płatność dotarła po anulowaniu zamówienia.',
  double: DOUBLE,
  double_payment: DOUBLE,
}

/**
 * An automatic refund of a whole shop payment. event { name }, order { id }, items [{ name, variant,
 * qty }], amount (grosze), reason (a key of REFUND_REASONS; any other throws).
 */
export function shopRefundedEmail({ event, order, items, amount, reason }) {
  const why = REFUND_REASONS[reason]
  if (!why) throw new Error(`unknown refund reason: ${reason}`)
  const lead = `zwracamy w całości Twoją płatność za zakupy w sklepiku zawodów ${event.name}. ${why}`
  const nothing = why === DOUBLE ? null : 'Zamówienie nie zostało przyjęte, więc nie ma czego odbierać.'
  const products = items.map(itemLabel)
  const facts = [['Kwota zwrotu', formatPln(amount)], ['Zamówienie', order.id]]
  const back = 'Pieniądze wrócą tą samą drogą, którą zostały wysłane, zwykle w ciągu kilku dni roboczych.'
  const text = [
    'Cześć,', '', lead, ...(nothing ? ['', nothing] : []), '', 'Produkty:', ...products.map((p) => `- ${p}`), '',
    ...textBlock(facts), '', back, '', 'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Cześć,</p>', `<p>${escapeHtml(lead)}</p>`, nothing ? `<p>${escapeHtml(nothing)}</p>` : '',
    `<p>Produkty:<br>${htmlLines(products)}</p>`, htmlBlock(facts), `<p>${escapeHtml(back)}</p>`, '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Płatność zwrócona — ${event.name}`, text, html }
}
