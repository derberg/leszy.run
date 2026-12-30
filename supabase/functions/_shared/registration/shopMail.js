// The extras shop's e-mails to its buyer: the confirmation after payment, a changed pickup, an automatic
// refund of a payment and the club's refund of a product. Pure, like emails.js: every input is passed in,
// amounts are integer grosze shown through formatPln. The club is the seller, the goods are collected on
// site only, and nothing is payable to LESZY.RUN. The wording of these e-mails lives here, except the
// sentences the pages share (shop.js: NO_SHIPPING, PICKUP_ASK, SHOP_WITHDRAWAL).
import { formatPln } from './money.js'
import { escapeHtml, htmlBlock, isoDay, textBlock } from './emails.js'
import { handoutUnits } from './extrasList.js'
import { NO_SHIPPING, PICKUP_ASK, SHOP_WITHDRAWAL } from './shop.js'

const PICKUP_ONLY = `Zamówienie odbierzesz tylko na miejscu. ${NO_SHIPPING}`

// „Koszulka 2027, L × 2”; a product whose only variant repeats its name is named once.
const itemLabel = ({ name, variant, qty }) =>
  `${[name, variant && variant !== name ? variant : null].filter(Boolean).join(', ')} × ${qty}`

const hoursLabel = ({ date, from, to, note }) => `${isoDay(date)}, ${from}–${to}${note ? ` (${note})` : ''}`

// „160,00 zł (zwrócono 80,00 zł, do odbioru 1 szt.)”: a line partly given back. The pieces left are the
// club's hand-out list's own count (handoutUnits).
function paidLabel(item) {
  if (!item.refunded) return formatPln(item.amount)
  const left = handoutUnits(item)
  return `${formatPln(item.amount)} (zwrócono ${formatPln(item.refunded)}${left < item.qty ? `, do odbioru ${left} szt.` : ''})`
}

/** A list of lines in HTML, each on its own row. */
const htmlLines = (lines) => lines.map((l) => escapeHtml(l)).join('<br>')

/** Where and when to collect ({ place, hours, date }) as { text: string[], html: string }. */
function pickupBlock(pickup) {
  const hours = (pickup?.hours ?? []).map(hoursLabel)
  const place = [['Miejsce odbioru', pickup?.place ?? '']]
  const date = pickup?.date ? [['Data zawodów', isoDay(pickup.date)]] : []
  return {
    text: [...textBlock(place), 'Godziny odbioru:', ...hours.map((h) => `- ${h}`), ...textBlock(date)],
    html: `${htmlBlock(place)}<p>Godziny odbioru:<br>${htmlLines(hours)}</p>${date.length ? htmlBlock(date) : ''}`,
  }
}

/** Whom to ask: contact { email, phone }, either may be null. */
function contactText(contact) {
  const reach = [contact?.email, contact?.phone].filter(Boolean).join(', ')
  return reach ? `Kontakt: ${reach}` : 'Dane kontaktowe organizatora są na stronie zawodów.'
}

/**
 * „Odbiór na miejscu — <wydarzenie>”, after payment. event { name }, club { name } (the seller),
 * items [{ name, variant, qty, amount, refunded? }], total (the order's, grosze), pickup { place, hours: [{ date, from, to,
 * note }], date }, contact { email, phone } (either may be null), orderUrl (the order page).
 * pickupRemoved: the club has no pickup now and `pickup` is an old one, so the e-mail says whom to ask instead.
 *
 * A lost confirmation can be sent after refunds: a product refunded in full is left out, a part refund
 * is shown and the total is what the buyer has paid less what came back.
 */
export function shopConfirmationEmail({ event, club, items, total, pickup, pickupRemoved = false, contact, orderUrl }) {
  const seller = club?.name ?? 'Organizator'
  const contactLine = contactText(contact)
  const collect = pickupRemoved
    ? { text: [PICKUP_ASK, contactLine], html: `<p>${escapeHtml(PICKUP_ASK)}<br>${escapeHtml(contactLine)}</p>` }
    : pickupBlock(pickup)
  const products = items.filter((i) => (i.refunded ?? 0) < i.amount).map((i) => [itemLabel(i), paidLabel(i)])
  const back = items.reduce((n, i) => n + (i.refunded ?? 0), 0)
  const sum = [[back ? 'Razem po zwrotach' : 'Razem', formatPln(total - back)], ['Sprzedawca', seller]]
  const accepted = `Płatność za zakupy w sklepiku zawodów ${event.name} została przyjęta.`
  const note = 'To potwierdzenie płatności, nie jest paragonem ani fakturą.'

  const text = [
    PICKUP_ONLY,
    '',
    ...collect.text,
    '',
    accepted,
    '',
    ...textBlock(products),
    ...textBlock(sum),
    '',
    ...(pickupRemoved ? [] : [contactLine, '']),
    SHOP_WITHDRAWAL,
    '',
    `Twoje zamówienie: ${orderUrl}`,
    '',
    note,
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    `<p><strong>${escapeHtml(PICKUP_ONLY)}</strong></p>`,
    collect.html,
    `<p>${escapeHtml(accepted)}</p>`,
    htmlBlock(products),
    htmlBlock(sum),
    pickupRemoved ? '' : `<p>${escapeHtml(contactLine)}</p>`,
    `<p>${escapeHtml(SHOP_WITHDRAWAL)}</p>`,
    `<p><a href="${escapeHtml(orderUrl)}">Twoje zamówienie</a>: ${escapeHtml(orderUrl)}</p>`,
    `<p>${escapeHtml(note)}</p>`,
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Odbiór na miejscu — ${event.name}`, text, html }
}

/**
 * „Zmiana odbioru — <wydarzenie>”: the club changed the place, the hours or the race's date after the
 * purchase. event { name }, before and after (the pickup last told and the current one, as
 * registration_shop_pickup gives them), contact { email, phone }, orderUrl. Both are shown whole, the
 * new one first.
 */
export function shopPickupChangedEmail({ event, before, after, contact, orderUrl }) {
  const lead = `zmienił się odbiór Twojego zamówienia ze sklepiku zawodów ${event.name}.`
  const now = pickupBlock(after)
  const old = pickupBlock(before)
  const contactLine = contactText(contact)
  const text = [
    'Cześć,', '', lead, '', 'AKTUALNY ODBIÓR', ...now.text, '', 'Poprzednio (już nieaktualne)', ...old.text, '',
    PICKUP_ONLY, '', contactLine, '', `Twoje zamówienie: ${orderUrl}`, '', 'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Cześć,</p>', `<p>${escapeHtml(lead)}</p>`,
    '<p><strong>AKTUALNY ODBIÓR</strong></p>', now.html,
    '<p><strong>Poprzednio (już nieaktualne)</strong></p>', old.html,
    `<p>${escapeHtml(PICKUP_ONLY)}</p>`, `<p>${escapeHtml(contactLine)}</p>`,
    `<p><a href="${escapeHtml(orderUrl)}">Twoje zamówienie</a>: ${escapeHtml(orderUrl)}</p>`, '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Zmiana odbioru — ${event.name}`, text, html }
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

/**
 * The club's refund of one product (organizer-refund), sent as the club. event { name }, item { name,
 * variant, qty, amount, refunded } (the line, `refunded` everything given back so far, this refund
 * included), grosze (this refund), organizer { name }, orderUrl. It says whether the product still waits
 * for pickup, by the hand-out list's own count, and after an earlier part refund the total given back.
 * A shop buyer has no entry, so it names none.
 */
export function shopOrganizerRefundEmail({ event, item, grosze, organizer, orderUrl }) {
  const amount = formatPln(grosze)
  const left = handoutUnits(item)
  const lead = `organizator zawodów ${event.name}, ${organizer.name}, zwrócił ${amount} za zakupy w sklepiku: ${itemLabel(item)}.`
  const sum = item.refunded > grosze ? `Łącznie zwrócono ${formatPln(item.refunded)} z ${formatPln(item.amount)}. ` : ''
  const pickup = left === 0
    ? 'Cena została zwrócona w całości, więc produkt nie czeka już na odbiór.'
    : `To zwrot części ceny. ${sum}Do odbioru na miejscu zostaje: ${itemLabel({ ...item, qty: left })}.`
  const back = 'Pieniądze wrócą tą samą drogą, którą zostały wysłane, zwykle w ciągu kilku dni roboczych.'
  const questions = 'Pytania o zwrot kieruj do organizatora: wystarczy odpowiedzieć na tę wiadomość.'
  const text = [
    'Cześć,', '', lead, '', pickup, '', back, questions, '', `Twoje zamówienie: ${orderUrl}`, '', organizer.name,
  ].join('\n')
  const html = [
    '<p>Cześć,</p>', `<p>${escapeHtml(lead)}</p>`, `<p>${escapeHtml(pickup)}</p>`, `<p>${escapeHtml(back)}<br>${escapeHtml(questions)}</p>`,
    `<p><a href="${escapeHtml(orderUrl)}">Twoje zamówienie</a>: ${escapeHtml(orderUrl)}</p>`, `<p>${escapeHtml(organizer.name)}</p>`,
  ].join('')
  return { subject: `Zwrot ${amount} — ${event.name}`, text, html }
}
