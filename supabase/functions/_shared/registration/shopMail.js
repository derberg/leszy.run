// The extras shop's e-mails: to its buyer the confirmation after payment, a changed pickup, an automatic
// refund of a payment, the club's refund of a product and the receipt of a withdrawal; to the club the
// withdrawal itself. Pure, like emails.js: every input is passed in,
// amounts are integer grosze shown through formatPln. The club is the seller, the goods are collected on
// site only, and nothing is payable to LESZY.RUN. The wording of these e-mails lives here, except the
// sentences the pages share (shop.js: NO_SHIPPING, PICKUP_ASK, SHOP_WITHDRAWAL).
import { formatPln } from './money.js'
import { escapeHtml, htmlBlock, isoDay, textBlock } from './emails.js'
import { handoutUnits } from './extrasList.js'
import { warsawDateTime } from './dates.js'
import { NO_SHIPPING, PICKUP_ASK, SHOP_WITHDRAWAL, withdrawalStatement } from './shop.js'

const PICKUP_ONLY = `Zamówienie odbierzesz tylko na miejscu. ${NO_SHIPPING}`
const PICKUP_CHANGED_SINCE = 'Od złożenia zamówienia zmieniło się miejsce lub czas odbioru.'

// „Koszulka 2027, L × 2”; a product whose only variant repeats its name is named once.
const itemLabel = ({ name, variant, qty }) =>
  `${[name, variant && variant !== name ? variant : null].filter(Boolean).join(', ')} × ${qty}`

const hoursLabel = ({ date, from, to, note }) => `${isoDay(date)}, ${from}–${to}${note ? ` (${note})` : ''}`

// „160,00 zł (zwrócono 80,00 zł, do odbioru 1 szt.)”: a line partly given back. The pieces left are the
// club's hand-out list's own count (handoutUnits). A withdrawn product waits for no pickup.
function paidLabel(item) {
  const left = handoutUnits(item)
  const notes = [
    item.refunded ? `zwrócono ${formatPln(item.refunded)}` : null,
    item.withdrawnAt ? `odstąpienie od umowy ${warsawDateTime(item.withdrawnAt)}` : null,
    item.refunded && !item.withdrawnAt && left < item.qty ? `do odbioru ${left} szt.` : null,
  ].filter(Boolean)
  return notes.length ? `${formatPln(item.amount)} (${notes.join(', ')})` : formatPln(item.amount)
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
export function contactText(contact) {
  const reach = [contact?.email, contact?.phone].filter(Boolean).join(', ')
  return reach ? `Kontakt: ${reach}` : 'Dane kontaktowe organizatora są na stronie zawodów.'
}

/**
 * „Odbiór na miejscu — <wydarzenie>”, after payment. event { name }, club { name } (the seller),
 * items [{ name, variant, qty, amount, refunded?, withdrawnAt? }], total (the order's, grosze), pickup { place, hours: [{ date, from, to,
 * note }], date }, contact { email, phone } (either may be null), orderUrl (the order page).
 * pickupRemoved: the club has no pickup now and `pickup` is an old one, so the e-mail says whom to ask instead.
 * pickupChanged: `pickup` is not the one the buyer ticked. No „Zmiana odbioru” follows, so the e-mail says it.
 *
 * A lost confirmation can be sent after refunds: a product refunded in full is left out, a part refund
 * is shown and the total is what the buyer has paid less what came back.
 */
export function shopConfirmationEmail({ event, club, items, total, pickup, pickupRemoved = false, pickupChanged = false, contact, orderUrl }) {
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
    ...(pickupChanged ? [PICKUP_CHANGED_SINCE, ''] : []),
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
    pickupChanged ? `<p><strong>${escapeHtml(PICKUP_CHANGED_SINCE)}</strong></p>` : '',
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
 * variant, qty, amount, refunded, withdrawnAt? } (the line, `refunded` everything given back so far, this refund
 * included), grosze (this refund), organizer { name }, orderUrl. It says whether the product still waits
 * for pickup, by the hand-out list's own count (never one the buyer withdrew from), and after an earlier part refund the total given back.
 * A shop buyer has no entry, so it names none.
 */
export function shopOrganizerRefundEmail({ event, item, grosze, organizer, orderUrl }) {
  const amount = formatPln(grosze)
  const left = handoutUnits(item)
  const lead = `organizator zawodów ${event.name}, ${organizer.name}, zwrócił ${amount} za zakupy w sklepiku: ${itemLabel(item)}.`
  const sum = item.refunded > grosze ? `Łącznie zwrócono ${formatPln(item.refunded)} z ${formatPln(item.amount)}. ` : ''
  const pickup = left === 0
    ? 'Cena została zwrócona w całości, więc produkt nie czeka już na odbiór.'
    : item.withdrawnAt
      ? `To zwrot części ceny po odstąpieniu od umowy. ${sum}`.trim()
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

const statementFacts = ({ order, buyer, withdrawnAt }) => [
  ['Imię i nazwisko', buyer.name ?? 'Usunięte konto'],
  ...(buyer.email ? [['Adres e-mail', buyer.email]] : []),
  ['Zamówienie', order.id],
  ['Data i godzina złożenia', `${warsawDateTime(withdrawnAt)} (czas polski)`],
]

/**
 * „Potwierdzenie odstąpienia od umowy — <wydarzenie>”: the receipt Article 11a asks for, on a durable
 * medium, with the statement's content, date and hour. event { name }, order { id }, items [{ name,
 * variant, qty }] (the statement's own), buyer { name, email } as confirmed on the form, withdrawnAt (the
 * statement's, not the e-mail's), club { name } (the seller), contact { email, phone }, orderUrl. It
 * promises no money and no date for it: the club refunds, by its own click.
 */
export function shopWithdrawalReceiptEmail({ event, order, items, buyer, withdrawnAt, club, contact, orderUrl }) {
  const seller = club?.name ?? 'Organizator'
  const lead = 'potwierdzamy, że odstąpienie od umowy zostało złożone. Zachowaj tę wiadomość. Treść oświadczenia:'
  const statement = withdrawalStatement(event.name)
  const products = items.map(itemLabel)
  const facts = statementFacts({ order, buyer, withdrawnAt })
  const after = `Sprzedawcą jest ${seller}. Przekazujemy mu to oświadczenie. Pieniądze zwraca organizator. Jeśli masz już produkty, zapytaj go, jak je oddać.`
  const contactLine = contactText(contact)
  const text = [
    'Cześć,', '', lead, '', statement, '', 'Produkty:', ...products.map((p) => `- ${p}`), '', ...textBlock(facts), '',
    after, contactLine, '', `Twoje zamówienie: ${orderUrl}`, '', 'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Cześć,</p>', `<p>${escapeHtml(lead)}</p>`, `<p><strong>${escapeHtml(statement)}</strong></p>`,
    `<p>Produkty:<br>${htmlLines(products)}</p>`, htmlBlock(facts), `<p>${escapeHtml(after)}<br>${escapeHtml(contactLine)}</p>`,
    `<p><a href="${escapeHtml(orderUrl)}">Twoje zamówienie</a>: ${escapeHtml(orderUrl)}</p>`, '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Potwierdzenie odstąpienia od umowy — ${event.name}`, text, html }
}

/**
 * „Odstąpienie od umowy — <wydarzenie>”: the statement, passed on to the club. event, order, buyer and
 * withdrawnAt as in the receipt (the buyer's name and e-mail null after the account was deleted), items
 * with `amount` (grosze left of each line at the statement) and of it `inFlight` (a refund dpay has not
 * confirmed) and `givenBack` (refunded since), so that the club never settles them twice; refundUntil: the last
 * day the panel refunds online ('YYYY-MM-DD'), null from race day on; panelUrl („Zgłoszenia” of the race). Nothing personal but the
 * buyer's name and e-mail, which the club needs to answer.
 */
export function shopWithdrawalClubEmail({ event, order, items, buyer, withdrawnAt, refundUntil, panelUrl }) {
  const lead = `kupujący odstąpił od umowy zakupu w sklepiku zawodów ${event.name}.`
  const sum = (key) => items.reduce((n, i) => n + (i[key] ?? 0), 0)
  const products = items.map((i) => [
    `${itemLabel(i)}: ${formatPln(i.amount)}`,
    i.givenBack > 0 ? `. Już zwrócono ${formatPln(i.givenBack)}.` : null,
    i.inFlight > 0 ? `${i.givenBack > 0 ? '' : '.'} Zwrot ${formatPln(i.inFlight)} jest już w toku.` : null,
  ].filter(Boolean).join(''))
  const facts = statementFacts({ order, buyer, withdrawnAt })
  const settled = sum('inFlight') + sum('givenBack')
  const left = sum('amount') - settled
  const pay = refundUntil
    ? `Zwróć pieniądze w panelu: „Zgłoszenia”, „Zakupy bez zapisu”, „Zwróć wpłatę”. Tak możesz to zrobić do ${isoDay(refundUntil)}. Od dnia zawodów rozlicz się z kupującym bezpośrednio.`
    : 'Od dnia zawodów nie ma zwrotów online: rozlicz się z kupującym bezpośrednio.'
  const todo = left > 0
    ? `${settled > 0 ? `Do zwrotu zostaje ${formatPln(left)}. ` : ''}${pay}`
    : sum('inFlight') > 0
      ? 'Nie zwracaj tych pieniędzy drugi raz. Za jakiś czas sprawdź w panelu („Zgłoszenia”, „Zakupy bez zapisu”), czy zwrot się udał.'
      : 'Pieniądze za te produkty są już zwrócone. Nie zwracaj ich drugi raz.'
  const handout = 'Nie wydawaj tych produktów, a jeśli kupujący już je ma, ustal z nim, jak je odda.'
    + (left > 0 ? ` Na liście do wydania mają dopisek o odstąpieniu${refundUntil ? ' i znikną z niej, gdy zwrócisz za nie pieniądze' : ''}. Nic nie zwraca się samo.` : '')
  const text = [
    'Cześć,', '', lead, '', 'Produkty:', ...products.map((p) => `- ${p}`), '', ...textBlock(facts), '',
    todo, '', handout, '', `Zgłoszenia: ${panelUrl}`, '', 'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Cześć,</p>', `<p>${escapeHtml(lead)}</p>`, `<p>Produkty:<br>${htmlLines(products)}</p>`, htmlBlock(facts),
    `<p>${escapeHtml(todo)}</p>`, `<p>${escapeHtml(handout)}</p>`,
    `<p><a href="${escapeHtml(panelUrl)}">Zgłoszenia</a>: ${escapeHtml(panelUrl)}</p>`, '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Odstąpienie od umowy — ${event.name}`, text, html }
}
