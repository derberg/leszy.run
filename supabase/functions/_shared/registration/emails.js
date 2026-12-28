// The paid registration e-mails. Pure: every input is passed in, nothing is read from the
// runtime, so the same module runs in the edge functions and in node:test. Amounts are
// integer grosze, shown only through formatPln. No e-mail mentions a bib: numbers are
// assigned later, by the organizer. The confirmation is the payment confirmation, not a
// fiscal receipt: the entry fees are collected on the organizer's behalf.
import { formatPln } from './money.js'

const TZ = 'Europe/Warsaw'
const dayFmt = new Intl.DateTimeFormat('pl-PL', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' })
const timeFmt = new Intl.DateTimeFormat('pl-PL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

/** '2026-11-28' → '28.11.2026' (a calendar date, no time zone involved). */
export function isoDay(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}.${m}.${y}`
}

/** An instant in Warsaw time: '29.10.2026, 11:15'. */
function warsawDateTime(iso) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return `${dayFmt.format(d)}, ${timeFmt.format(d)}`
}

export const textBlock = (pairs) => pairs.map(([k, v]) => `${k}: ${v}`)
export const htmlBlock = (pairs) => `<p>${pairs.map(([k, v]) => `${escapeHtml(k)}: <strong>${escapeHtml(v)}</strong>`).join('<br>')}</p>`
export const link = (url, label) => `<p><a href="${escapeHtml(url)}">${escapeHtml(label)}</a></p>`

function personLines(lines) {
  return lines.map((l) => {
    const name = `${l.firstName ?? ''} ${l.lastName ?? ''}`.trim()
    // A line whose package was handed on (Plan 7): the holder's name only, nothing else of theirs;
    // after an organizer transfer not even that (ruling N-1).
    if (l.transferred && (l.transferredBy === 'organizer' || !name)) return 'Pakiet przekazany przez organizatora'
    if (l.transferred) return `${name} — przejął(-ęła) pakiet`
    const facts = [l.competition, l.ageGroupLabel ? `kategoria ${l.ageGroupLabel}` : null, l.startTime ? `start ${l.startTime}` : null]
      .filter(Boolean).join(', ')
    return `${name} — ${facts}`
  })
}

/** Under the consent e-mail's link: the way that needs no link (a later e-mail kills this one). */
const noLinkText = (url) => `Link nie działa? Zaloguj się na LESZY.RUN adresem, na który przyszedł ten e-mail, i zaakceptuj regulamin w „Moje zapisy”: ${url}`
const noLinkHtml = (url) => `<p>Link nie działa? Zaloguj się na LESZY.RUN adresem, na który przyszedł ten e-mail, i zaakceptuj regulamin w <a href="${escapeHtml(url)}">„Moje zapisy”</a>.</p>`

/**
 * The „PS” of a confirmation: who is not on the start list yet, because they (or a child's named
 * parent) have not accepted the regulamin, and how to correct the address their link went to.
 * people [{ firstName, lastName, consentState, role, parentName?, transferred?, cancelled?,
 * editEmailUrl? }]: only the ones 'awaiting' now are named, so a re-send after the acceptance has no
 * PS. editEmailUrl opens the field at that person; without it (an account is behind the address) the
 * PS names the organizer's contactEmail. → { text: [lines], html }, both empty when nobody waits.
 */
export function awaitingConsentNote(people, contactEmail = null) {
  const waiting = people.filter((p) => p.consentState === 'awaiting' && !p.transferred && !p.cancelled && fullName(p))
  if (!waiting.length) return { text: [], html: '' }
  const child = (p) => p.role === 'minor'
  const parent = (p) => (p.parentName ? `rodzic lub opiekun: ${p.parentName}` : 'rodzic lub opiekun')
  const one = waiting.length === 1
  const who = waiting[0]
  const fixLabel = (p) => (child(p) ? 'Popraw adres e-mail opiekuna' : 'Popraw adres e-mail')
  const intro = one
    ? child(who)
      ? `${fullName(who)}: tego dziecka nie widać jeszcze na liście startowej. Najpierw zgodę musi dać ${parent(who)}.`
      : `${fullName(who)}: tej osoby nie widać jeszcze na liście startowej. Najpierw musi zaakceptować regulamin.`
    : 'Tych osób nie widać jeszcze na liście startowej:'
  const needs = (p) => `${fullName(p)}: ${child(p) ? `zgodę musi dać ${parent(p)}` : 'musi zaakceptować regulamin'}`
  const where = one
    ? `Link do akceptacji jest w osobnym e-mailu, wysyłanym na adres podany w zgłoszeniu. ${child(who)
      ? 'Rodzic lub opiekun może to też zrobić bez tego linku: wystarczy zalogować się tym adresem na LESZY.RUN i wejść w „Moje zapisy”.'
      : 'Może to też zrobić bez tego linku: wystarczy zalogować się tym adresem na LESZY.RUN i wejść w „Moje zapisy”.'}`
    : 'Linki do akceptacji są w osobnych e-mailach, wysyłanych na adresy podane w zgłoszeniu. Można to też zrobić bez tych linków: wystarczy zalogować się swoim adresem na LESZY.RUN i wejść w „Moje zapisy”.'
  const missing = 'E-mail nie dotarł, także do spamu? Adres mógł zostać podany z błędem.'
  const editable = waiting.some((p) => p.editEmailUrl)
  const after = editable ? ' Po poprawieniu adresu od razu wyślemy nowy link.' : ''
  const locked = waiting.filter((p) => !p.editEmailUrl)
  const contact = locked.length && contactEmail
    ? `${editable ? `${locked.map(fullName).join(', ')}: w sprawie adresu napisz` : 'Napisz'} do organizatora: ${contactEmail}`
    : null

  const text = ['', `PS ${intro}`]
  if (!one) text.push(...waiting.map((p) => `- ${needs(p)}`))
  text.push(where, `${missing}${after}`)
  for (const p of waiting) if (p.editEmailUrl) text.push(`${fixLabel(p)} (${fullName(p)}): ${p.editEmailUrl}`)
  if (contact) text.push(contact)

  const html = [
    `<p><strong>PS</strong> ${escapeHtml(intro)}${one ? ` ${escapeHtml(where)}` : ''}</p>`,
    one ? '' : `<ul>${waiting.map((p) => `<li>${escapeHtml(needs(p))}</li>`).join('')}</ul><p>${escapeHtml(where)}</p>`,
    `<p>${escapeHtml(`${missing}${after}`)}</p>`,
    ...waiting.map((p) => (p.editEmailUrl ? link(p.editEmailUrl, `${fixLabel(p)} (${fullName(p)})`) : '')),
    contact ? `<p>${escapeHtml(contact)}</p>` : '',
  ].join('')
  return { text, html }
}

// What every paid confirmation states about the money, an order's and a team's alike. An order the
// organizer marked „opłacone poza systemem” passed through no dpay transaction and no LESZY.RUN
// account: it says only the amount and that it is settled with the organizer.
function paymentFacts(order, organizer) {
  if (order.paidOffline) {
    return {
      amounts: [['Razem', formatPln(order.total)]],
      payment: [['Płatność', `u organizatora (${organizer.name})`]],
      note: null,
    }
  }
  return {
    amounts: [
      [`Opłaty startowe (pobrane w imieniu i na rzecz Organizatora: ${organizer.name})`, formatPln(order.entryTotal)],
      ['Razem', formatPln(order.total)],
    ],
    payment: [
      ...(order.paidTransactionId ? [['Transakcja dpay', order.paidTransactionId]] : []),
      ...(warsawDateTime(order.paidAt) ? [['Data płatności', warsawDateTime(order.paidAt)]] : []),
    ],
    note: 'To potwierdzenie płatności, nie jest paragonem ani fakturą.',
  }
}

/**
 * The payment confirmation. event { name, slug?, eventDate?, place? }, order { id, entryTotal,
 * total, paidTransactionId, paidAt, paidOffline? }, lines [{ firstName, lastName,
 * competition, ageGroupLabel, startTime }], organizer { name }, orderUrl (optional: the order page).
 * A 0 zł order paid nothing, so it is a registration confirmation (P3-R9): „Zapis potwierdzony”,
 * no payment wording and no amount lines. An order marked „opłacone poza systemem” (paidOffline) is
 * a registration confirmation too, „potwierdzone przez organizatora”, with its total and „Płatność: u
 * organizatora”: no dpay transaction, never a claim that LESZY.RUN collected the money. Anybody who has not
 * accepted the regulamin yet is named in a PS (awaitingConsentNote; event.contactEmail).
 */
export function orderConfirmationEmail({ event, order, lines, organizer, orderUrl = null }) {
  const people = personLines(lines)
  const when = [isoDay(event.eventDate), event.place].filter(Boolean).join(', ')
  const whenText = when ? ` (${when})` : ''
  const free = order.total === 0
  const { amounts, payment, note } = free ? { amounts: [], payment: [], note: null } : paymentFacts(order, organizer)
  const ps = awaitingConsentNote(lines, event.contactEmail)
  // Paid outside the system: the organizer confirmed the entry, no online payment is claimed.
  const offline = !free && order.paidOffline === true
  const lead = (name) => (free || offline
    ? `Twoje zgłoszenie na zawody ${name}${whenText} zostało potwierdzone${offline ? ' przez organizatora' : ''}.`
    : `płatność za zgłoszenie na zawody ${name}${whenText} została przyjęta.`)
  const leadHtml = free || offline
    ? `Twoje zgłoszenie na zawody <strong>${escapeHtml(event.name)}</strong>${escapeHtml(whenText)} zostało potwierdzone${offline ? ' przez organizatora' : ''}.`
    : `płatność za zgłoszenie na zawody <strong>${escapeHtml(event.name)}</strong>${escapeHtml(whenText)} została przyjęta.`

  const text = [
    'Cześć,',
    '',
    lead(event.name),
    '',
    'Zgłoszone osoby:',
    ...people.map((p) => `- ${p}`),
    ...(amounts.length ? ['', ...textBlock(amounts)] : []),
    ...(payment.length ? ['', ...textBlock(payment)] : []),
    ...(note ? ['', note] : []),
    ...(orderUrl ? ['', `Twoje zgłoszenie: ${orderUrl}`] : []),
    '',
    'LESZY.RUN',
    ...ps.text,
  ].join('\n')

  const html = [
    '<p>Cześć,</p>',
    `<p>${leadHtml}</p>`,
    '<p>Zgłoszone osoby:</p>',
    `<ul>${people.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>`,
    amounts.length ? htmlBlock(amounts) : '',
    payment.length ? htmlBlock(payment) : '',
    note ? `<p>${escapeHtml(note)}</p>` : '',
    orderUrl ? link(orderUrl, 'Twoje zgłoszenie') : '',
    '<p>LESZY.RUN</p>',
    ps.html,
  ].join('')

  return { subject: `${free || offline ? 'Zapis potwierdzony' : 'Opłacone'} — ${event.name}`, text, html }
}

/**
 * The order is still unpaid: pay link and the moment it expires. An unpaid entry holds no place
 * (P3-R15): the paid entries fill the limit, so the runner is told that, never that a place waits.
 */
export function paymentReminderEmail({ event, order, payUrl }) {
  const until = warsawDateTime(order.expiresAt)
  const expiry = until ? `Bez wpłaty do ${until} zgłoszenie wygaśnie.` : 'Bez wpłaty w terminie zgłoszenie wygaśnie.'
  const placeNote = 'Miejsce zajmuje dopiero opłacone zgłoszenie — jeśli inne osoby opłacą wcześniej wszystkie miejsca, nie będzie można go już opłacić.'
  const facts = [['Do zapłaty', formatPln(order.total)], ...(until ? [['Termin', until]] : [])]
  const text = [
    'Cześć,',
    '',
    `Twoje zgłoszenie na zawody ${event.name} czeka na wpłatę. ${placeNote} ${expiry}`,
    '',
    ...textBlock(facts),
    '',
    `Zapłać: ${payUrl}`,
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Cześć,</p>',
    `<p>Twoje zgłoszenie na zawody <strong>${escapeHtml(event.name)}</strong> czeka na wpłatę. ${escapeHtml(placeNote)} ${escapeHtml(expiry)}</p>`,
    htmlBlock(facts),
    link(payUrl, 'Zapłać'),
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Zgłoszenie czeka na wpłatę — ${event.name}`, text, html }
}

/**
 * The payment window passed without a payment. The order never held a place (P3-R15), so nothing is
 * said about one; places may still be free, so the runner is pointed back to the sign-up.
 */
const AGAIN_NOTE = 'Jeśli są jeszcze wolne miejsca, możesz zapisać się ponownie i od razu opłacić zgłoszenie.'

export function orderExpiredEmail({ event, order, eventUrl }) {
  const text = [
    'Cześć,',
    '',
    `Twoje zgłoszenie na zawody ${event.name} wygasło, bo nie zostało opłacone w terminie (${formatPln(order.total)}).`,
    '',
    AGAIN_NOTE,
    '',
    `Zapisz się ponownie: ${eventUrl}`,
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Cześć,</p>',
    `<p>Twoje zgłoszenie na zawody <strong>${escapeHtml(event.name)}</strong> wygasło, bo nie zostało opłacone w terminie (${escapeHtml(formatPln(order.total))}).</p>`,
    `<p>${escapeHtml(AGAIN_NOTE)}</p>`,
    link(eventUrl, 'Zapisz się ponownie'),
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Zgłoszenie wygasło — ${event.name}`, text, html }
}

// 'late' and 'double' are the two kinds; the late kinds also take confirm_order's own reason
// (refunds.reason) for a sentence that says what actually happened.
const REFUND_REASONS = {
  late: 'Płatność dotarła, gdy zgłoszenie nie mogło już zostać przyjęte.',
  double: 'Zgłoszenie było już opłacone, a ta płatność była kolejną.',
  double_payment: 'Zgłoszenie było już opłacone, a ta płatność była kolejną.',
  closed: 'Płatność dotarła po zamknięciu zapisów.',
  // P3-R15: the limit counts paid entries only, so the last place may go to whoever pays first.
  full: 'Zanim płatność dotarła, inne osoby opłaciły ostatnie wolne miejsca. Limit miejsc liczy tylko opłacone zgłoszenia.',
  duplicate: 'Płatność dotarła po wygaśnięciu zgłoszenia, a ten adres e-mail został w tym czasie zapisany ponownie.',
  cancelled: 'Płatność dotarła po anulowaniu zgłoszenia.',
  unavailable: 'Płatność dotarła, gdy zapisy na tę konkurencję nie były już prowadzone.',
  // D7-20: an expired order's late payment could not take its code or its extras again (ruling 8).
  voucher: 'Płatność dotarła po wygaśnięciu zgłoszenia, a Twój kod rabatowy został w tym czasie wykorzystany.',
  stock: 'Płatność dotarła po wygaśnięciu zgłoszenia, a wybrany dodatek został w tym czasie wyprzedany.',
}

/** A payment refunded in full: reason 'late', 'double', or confirm_order's refund reason. */
export function paymentRefundedEmail({ event, order, amount, reason }) {
  const why = REFUND_REASONS[reason]
  if (!why) throw new Error(`unknown refund reason: ${reason}`)
  const facts = [['Kwota zwrotu', formatPln(amount)], ...(order?.id ? [['Zgłoszenie', order.id]] : [])]
  const text = [
    'Cześć,',
    '',
    `zwracamy Twoją płatność za zawody ${event.name} w całości. ${why}`,
    '',
    ...textBlock(facts),
    '',
    'Pieniądze wrócą tą samą drogą, którą zostały wysłane, zwykle w ciągu kilku dni roboczych.',
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Cześć,</p>',
    `<p>zwracamy Twoją płatność za zawody <strong>${escapeHtml(event.name)}</strong> w całości. ${escapeHtml(why)}</p>`,
    htmlBlock(facts),
    '<p>Pieniądze wrócą tą samą drogą, którą zostały wysłane, zwykle w ciągu kilku dni roboczych.</p>',
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Płatność zwrócona — ${event.name}`, text, html }
}

/**
 * An organizer's refund (Plan 6), sent as the club: plain text only (organizer messages are HTML
 * since 2026-11-30, this e-mail is not). event { name }, person { firstName, lastName } (the entry, null names for a deleted
 * account), grosze (this refund), cancelled (the refund cancelled the entry), organizer { name }.
 */
export function organizerRefundEmail({ event, person, grosze, cancelled, organizer, paidByOther = false }) {
  const amount = formatPln(grosze)
  const who = [person?.firstName, person?.lastName].filter(Boolean).join(' ')
  const entry = who ? `zgłoszenia: ${who}` : 'zgłoszenia'
  const text = [
    'Cześć,',
    '',
    `organizator zawodów ${event.name}, ${organizer.name}, zwrócił ${amount} z opłaty za ${entry}.`,
    ...(cancelled ? ['', 'Zgłoszenie zostało anulowane.'] : []),
    '',
    // A package taken over from somebody else (Plan 7): the money goes back to whoever paid.
    paidByOther
      ? 'Zwrot trafia do osoby, która zapłaciła za to zgłoszenie.'
      : 'Pieniądze wrócą tą samą drogą, którą zostały wysłane, zwykle w ciągu kilku dni roboczych.',
    'Pytania o zwrot kieruj do organizatora: wystarczy odpowiedzieć na tę wiadomość.',
    '',
    organizer.name,
  ].join('\n')
  return { subject: `Zwrot ${amount} — ${event.name}`, text }
}

const RESOLVE = 'backend/scripts/resolve-registration-refund.js --refund <refundId> --outcome accepted|rejected --note "…"'

/**
 * What the operator does about an alert kind, one line each, for the kinds Plan 6's organizer
 * refunds raise (the runbook in backend/scripts/resolve-registration-refund.js says the same).
 * An automatic refund's stalled or unknown alert keeps Plan 3's manual handling: the kinds in
 * ORGANIZER_ONLY_HINTS are raised for both, so their hint is shown only when an alert of that kind
 * carries payload.reason 'organizer' (Task 5 review M1).
 */
export const ALERT_HINTS = {
  refund_unknown: `zwrot organizatora bez pewnej odpowiedzi dpay (z polem verify: dpay odpowiedział 400, a /pbl/details nie rozstrzygnął; dpayRefunded to suma zwrotów w dpay, recorded nasza): sprawdź panel dpay, potem ${RESOLVE}`,
  refund_pending: `zwrot organizatora zapisany przez starszą wersję jako „w toku” (dpay 409): sprawdź panel dpay, potem ${RESOLVE}`,
  refund_blocked: 'dpay odpowiedział 409 „Transaction already has a refund form submitted!”: stary formularz zwrotu blokuje zwroty tej transakcji przez API i sam nie zniknie. Pieniądze nie wyszły, zwrot zapisany jako odrzucony. Napisz do dpay z identyfikatorem transakcji (txn). Zwrot organizatora (reason organizer): po odblokowaniu organizator zleca go ponownie. Zwrot automatyczny (double_payment, late_refund): nikt go nie ponowi, po odblokowaniu zwróć kwotę grosze ręcznie w panelu dpay',
  refund_stalled: `zwrot bez odpowiedzi dpay od 15 min. Organizatora (reason organizer): sprawdź panel dpay, potem ${RESOLVE}`,
  refund_never_sent: `zwrot nigdy nie wysłany do dpay. Organizatora (reason organizer): brak zwrotu w panelu dpay → ${RESOLVE} z --outcome rejected`,
  refund_email_failed: 'zwrot przyjęty, e-mail do biegacza nie wyszedł: popraw przyczynę lub napisz ręcznie; refunds.runner_notified_at = NULL każe zadaniu wysłać go ponownie. Z polem copy (payer / holder) nie wyszła tylko ta kopia, druga doszła: napisz do tej osoby ręcznie i nie zeruj runner_notified_at',
  refund_email_unknown: 'zwrot przyjęty, e-mail mógł wyjść (timeout): sprawdź SendGrid; tylko gdy nie doszedł, refunds.runner_notified_at = NULL (z polem copy nigdy: napisz ręcznie)',
  refund_followup_failed: 'zwrot zapisany, nie powiódł się wpis audytu lub e-mail po nim: pieniędzy to nie dotyczy; e-mail wyśle zadanie, gdy runner_notified_at jest puste',
  refund_cancel_failed: 'zwrot przyjęty, zgłoszenia nie udało się anulować: anuluj je ręcznie w panelu organizatora',
  refund_email_args_failed: 'zadanie nie odczytało danych do e-maila o zwrocie (błąd bazy): sprawdź wiersz refunds i jego order_line_id; zadanie próbuje co 15 min',
  refund_external: 'dpay pokazuje zwrot, którego leszy.run nie zapisał (zwrot zrobiony w panelu dpay, nie przez „Zwróć wpłatę”); difference w groszach: sprawdź transakcję txn w panelu dpay, potem backend/scripts/record-external-refund.js --order <orderId> --amount <zł> --note "…" (bez --apply to podgląd; --notify wysyła biegaczowi e-mail o zwrocie)',
  external_refund_check_failed: 'zadanie nie odczytało w dpay kwoty zwrotów (refunded_amount) części opłaconych zamówień, więc zwrot zrobiony w panelu dpay mógł zostać niezauważony: sprawdź dostęp do dpay i logi registration-jobs; zamówienia są sprawdzane ponownie następnego dnia',
  refund_insufficient_balance: 'zwrot organizatora odrzucony, saldo dpay za niskie: rezerwacja zwolniona, organizator może zlecić zwrot ponownie po zasileniu konta (nikt go nie ponawia)',
}

const ORGANIZER_ONLY_HINTS = new Set(['refund_unknown', 'refund_pending', 'refund_insufficient_balance'])

/** Operator digest of operator_alerts rows: [{ kind, orderId, payload, createdAt }]. */
export function operatorAlertEmail({ alerts }) {
  const kinds = [...new Set(alerts.map((a) => a.kind))]
  const entries = alerts.map((a) => [
    `${warsawDateTime(a.createdAt) ?? a.createdAt ?? ''} ${a.kind}`.trim(),
    `zamówienie ${a.orderId ?? '—'}`,
    a.payload ? JSON.stringify(a.payload) : '',
  ].filter(Boolean).join(' · '))
  const hinted = (k) => ALERT_HINTS[k] && (!ORGANIZER_ONLY_HINTS.has(k)
    || alerts.some((a) => a.kind === k && a.payload?.reason === 'organizer'))
  const hints = kinds.filter(hinted).map((k) => `${k}: ${ALERT_HINTS[k]}`)
  const text = [
    `Płatności wymagają sprawdzenia (${alerts.length}):`,
    '',
    ...entries.map((e) => `- ${e}`),
    ...(hints.length ? ['', 'Co zrobić:', ...hints.map((h) => `- ${h}`)] : []),
    '',
    'Sprawdź panel dpay przed jakimkolwiek ręcznym zwrotem.',
  ].join('\n')
  const html = [
    `<p>Płatności wymagają sprawdzenia (${alerts.length}):</p>`,
    `<ul>${entries.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`,
    ...(hints.length ? ['<p>Co zrobić:</p>', `<ul>${hints.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>`] : []),
    '<p>Sprawdź panel dpay przed jakimkolwiek ręcznym zwrotem.</p>',
  ].join('')
  return { subject: `[ALERT] Płatności: ${kinds.join(', ')}`, text, html }
}

// One entry of an operator mail. A payload it cannot read is shown raw: a throw here would hold back
// every other alert of the group, on every run.
const entryLine = (build) => (alert) => {
  try {
    return build({ ...alert, payload: alert.payload ?? {} })
  } catch {
    return `${warsawDateTime(alert.createdAt) ?? ''} nieczytelny wpis: ${JSON.stringify(alert.payload)}`.trim()
  }
}

// Names typed by organizers, in a subject: one line, at most three, never too long for a provider.
function subjectNames(names) {
  const clean = [...new Set(names.filter(Boolean).map((n) => String(n).replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 60)))]
  return clean.slice(0, 3).join(', ') + (clean.length > 3 ? ` i inne (${clean.length - 3})` : '')
}

const listMail = (lead, entries, tail) => ({
  text: [lead, '', ...entries.map((e) => `- ${e}`), '', ...tail].join('\n'),
  html: `<p>${escapeHtml(lead)}</p><ul>${entries.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>${tail.map((t) => `<p>${escapeHtml(t)}</p>`).join('')}`,
})

/**
 * The operator's notice that a payout account changed: operator_alerts rows of kind payout_changed
 * (migration 20261222180000), accounts already masked. It goes to the operator because the owner's
 * own notice lands in the mailbox a thief would log in from.
 */
export function payoutChangedAlertEmail({ alerts }) {
  const account = (p, side) => {
    if (p.scope === 'event' && p[`${side}Mode`] !== 'custom') return 'konto klubu'
    return p[side] ?? 'brak'
  }
  const entries = alerts.map(entryLine(({ payload: p, createdAt }) => {
    return [
      warsawDateTime(createdAt),
      p.scope === 'event' ? `zawody ${p.event ?? p.eventId} (klub ${p.club ?? '—'})` : `klub ${p.club ?? p.clubId}`,
      `rachunek: ${account(p, 'old')} → ${account(p, 'new')}`,
      p.ibanChanged && p.old && p.old === p.new ? 'to INNY numer, tylko początek i końcówka są takie same' : null,
      p.recipientChanged ? 'zmieniono też odbiorcę' : null,
      p.panel ? null : 'UWAGA: zmiana zrobiona poza panelem, prosto w bazie',
      p.due?.length ? `WYPŁATA W TYCH DNIACH: ${p.due.map((e) => `${e.name} (${isoDay(e.date)})`).join(', ')}` : null,
    ].filter(Boolean).join(' · ')
  }))
  const names = subjectNames(alerts.map((a) => a.payload?.event ?? a.payload?.club))
  return {
    subject: `[ALERT] Zmiana konta do wypłat: ${names || alerts.length}`,
    ...listMail('Zmieniono konto do wypłat:', entries, [
      'Zanim wyślesz przelew na nowe konto, zadzwoń do właściciela klubu i potwierdź numer. Nie potwierdzaj e-mailem: kto przejął skrzynkę, odpisze za właściciela.',
      'Jeżeli zmiany zrobionej poza panelem nie robiłeś Ty, wymień klucz service_role w Supabase.',
    ]),
  }
}

const REFUND_SOURCES = {
  organizer: 'zwrot organizatora',
  competition_change: 'zmiana na tańszą konkurencję',
  external: 'zwrot z panelu dpay, wpisany ręcznie',
}

/** The operator's notice of accepted refunds: refund_made rows, `by` = the username who ordered it, or null. */
export function refundsMadeEmail({ alerts }) {
  const total = alerts.reduce((sum, a) => sum + (Number.isSafeInteger(a.payload?.grosze) ? a.payload.grosze : 0), 0)
  const entries = alerts.map(entryLine(({ payload: p, createdAt, orderId, by }) => {
    return [
      warsawDateTime(createdAt), formatPln(p.grosze ?? 0), `${p.event ?? '—'} (klub ${p.club ?? '—'})`,
      REFUND_SOURCES[p.source] ?? REFUND_SOURCES.organizer, by ? `zlecił(a): ${by}` : null, `zamówienie ${orderId ?? '—'}`,
    ].filter(Boolean).join(' · ')
  }))
  return {
    subject: `Zwroty: ${alerts.length}, razem ${formatPln(total)}`,
    ...listMail('Zwroty przyjęte przez dpay:', entries, [
      'Pieniądze wracają do osoby, która zapłaciła. Jeżeli zwrotów jest nagle dużo, zadzwoń do klubu i sprawdź, czy to on je zleca.',
    ]),
  }
}

// ---------------------------------------------------------------- free sign-up and consent requests (Plan 4)

const fullName = (p) => `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim()

function officeLines(officeHours = []) {
  return officeHours.map((h) => `${dayFmt.format(new Date(h.starts_at))} ${timeFmt.format(new Date(h.starts_at))}–${timeFmt.format(new Date(h.ends_at))}${h.note ? ` (${h.note})` : ''}`)
}

/**
 * The free registration confirmation, one e-mail to whoever registered (Plan 2's „Jesteś na
 * liście”, moved here from register-free). event { name, eventDate, place, officePlace, url },
 * people [{ role: self|adult|minor, firstName, lastName, competition, ageGroupLabel, startTime }],
 * payerFirstName, officeHours [{ starts_at, ends_at, note }].
 *   one person who is the payer      → „Jesteś na liście — <nazwa>”, Plan 2's text unchanged
 *   more than one person             → „Jesteście na liście — <nazwa>”, every person listed
 *   one other person (payer does not run) → „<Imię Nazwisko> jest na liście — <nazwa>”
 * While an added adult has not accepted (consentState 'awaiting') they are not on the start list, so the
 * e-mail says „Zapis potwierdzony” / „zgłoszenie zostało przyjęte” instead, with a PS (awaitingConsentNote).
 * No bib is ever mentioned.
 */
export function freeConfirmationEmail({ event, people, payerFirstName, officeHours = [] }) {
  const office = officeLines(officeHours)
  const officeText = office.length
    ? ['', `Biuro zawodów${event.officePlace ? ` (${event.officePlace})` : ''}:`, ...office.map((o) => `- ${o}`)]
    : []
  const officeHtml = office.length
    ? `<p>Biuro zawodów${event.officePlace ? ` (${escapeHtml(event.officePlace)})` : ''}:</p><ul>${office.map((o) => `<li>${escapeHtml(o)}</li>`).join('')}</ul>`
    : ''
  const day = isoDay(event.eventDate)
  const footerText = ['', `Strona zawodów: ${event.url}`, '', 'LESZY.RUN']
  const footerHtml = [link(event.url, 'Strona zawodów'), '<p>LESZY.RUN</p>']

  if (people.length === 1 && people[0].role === 'self') {
    const person = people[0]
    const facts = [
      ['Konkurencja', person.competition],
      ['Kategoria', person.ageGroupLabel],
      ['Start', day ? `${day}${person.startTime ? `, godz. ${person.startTime}` : ''}` : null],
      ['Miejsce', event.place],
    ].filter(([, v]) => v)
    const text = [
      `Cześć ${person.firstName},`,
      '',
      `jesteś na liście startowej zawodów ${event.name}.`,
      '',
      ...textBlock(facts),
      ...officeText,
      ...footerText,
    ].join('\n')
    const html = [
      `<p>Cześć ${escapeHtml(person.firstName)},</p>`,
      `<p>jesteś na liście startowej zawodów <strong>${escapeHtml(event.name)}</strong>.</p>`,
      htmlBlock(facts),
      officeHtml,
      ...footerHtml,
    ].join('')
    return { subject: `Jesteś na liście — ${event.name}`, text, html }
  }

  const lines = personLines(people)
  const ps = awaitingConsentNote(people, event.contactEmail)
  const waiting = ps.text.length > 0
  const facts = [['Data', day], ['Miejsce', event.place]].filter(([, v]) => v)
  const subject = waiting ? `Zapis potwierdzony — ${event.name}` : people.length > 1
    ? `Jesteście na liście — ${event.name}`
    : `${fullName(people[0])} jest na liście — ${event.name}`
  const lead = waiting ? 'przyjęliśmy Twoje zgłoszenie na zawody' : people.length > 1 ? 'zgłoszone osoby są na liście startowej zawodów' : 'zgłoszona osoba jest na liście startowej zawodów'
  const greeting = payerFirstName ? `Cześć ${payerFirstName},` : 'Cześć,'
  const text = [
    greeting,
    '',
    `${lead} ${event.name}.`,
    '',
    ...lines.map((l) => `- ${l}`),
    ...(facts.length ? ['', ...textBlock(facts)] : []),
    ...officeText,
    ...footerText,
    ...ps.text,
  ].join('\n')
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${escapeHtml(lead)} <strong>${escapeHtml(event.name)}</strong>.</p>`,
    `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
    facts.length ? htmlBlock(facts) : '',
    officeHtml,
    ...footerHtml,
    ps.html,
  ].join('')
  return { subject, text, html }
}

/**
 * The consent request to an adult somebody else registered (ruling 10: the Art. 14 notice,
 * the data did not come from them). event { name, eventDate, place? }, person { firstName },
 * registeredBy (who provided the data), competition { name, startTime }, link (the consent
 * page, `/zgoda#<token>`), entriesUrl („Moje zapisy”), dataInfoUrl (the runner data information). `reminder: true` prefixes
 * the subject with „Przypomnienie: ”. team { name } (optional) adds „w drużynie <nazwa>”.
 * `detailsOwed` (a team member, memberDetails.js): the captain left out a field the event requires,
 * so the data note says what the captain gave and the link asks for the rest. `guardian` (a child
 * whose parent is not the captain, consentRecipient): the e-mail goes to that parent and asks for
 * the child's participation instead (guardianConsentEmail). The link is the only place the token appears.
 */
export function consentRequestEmail({
  event, person, registeredBy, competition, link: url, entriesUrl, dataInfoUrl, reminder = false, team = null, detailsOwed = false, guardian = null,
}) {
  if (guardian) return guardianConsentEmail({ event, person, registeredBy, competition, link: url, entriesUrl, dataInfoUrl, reminder, team })
  const day = isoDay(event.eventDate)
  const start = [day, competition?.startTime ? `godz. ${competition.startTime}` : null].filter(Boolean).join(', ')
  const facts = [
    ['Konkurencja', competition?.name],
    ['Start', start || null],
    ['Miejsce', event.place],
  ].filter(([, v]) => v)
  // Nobody named: „Inna osoba” opens a sentence, „inna osoba” sits inside one.
  const who = registeredBy || 'Inna osoba'
  const whoInside = registeredBy || 'inna osoba'
  const office = 'Jeśli nie zaakceptujesz online, podpiszesz regulamin w biurze zawodów.'
  const dataNote = detailsOwed
    ? `Twoje imię, nazwisko, datę urodzenia, płeć, e-mail i ewentualnie inne pola zgłoszenia podał(a) ${whoInside}. Brakujące dane, np. telefon, uzupełnisz sam(a) pod linkiem. Kto przetwarza Twoje dane, w jakim celu i jakie masz prawa:`
    : `Twoje dane (imię, nazwisko, datę urodzenia, płeć, e-mail, telefon i pozostałe pola zgłoszenia) podał(a) ${whoInside}. Kto je przetwarza, w jakim celu i jakie masz prawa:`
  const action = detailsOwed ? 'Uzupełnij dane i zaakceptuj regulamin' : 'Zaakceptuj regulamin'
  const greeting = person?.firstName ? `Cześć ${person.firstName},` : 'Cześć,'
  const inTeam = team?.name ? ` w drużynie ${team.name}` : ''
  const text = [
    greeting,
    '',
    `${who} zapisał(a) Cię na zawody ${event.name}${inTeam}.`,
    '',
    ...textBlock(facts),
    '',
    `${action}: ${url}`,
    '',
    noLinkText(entriesUrl),
    '',
    office,
    '',
    dataNote,
    dataInfoUrl,
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${escapeHtml(who)} zapisał(a) Cię na zawody <strong>${escapeHtml(event.name)}</strong>${escapeHtml(inTeam)}.</p>`,
    htmlBlock(facts),
    link(url, action),
    noLinkHtml(entriesUrl),
    `<p>${escapeHtml(office)}</p>`,
    `<p>${escapeHtml(dataNote)} <a href="${escapeHtml(dataInfoUrl)}">${escapeHtml(dataInfoUrl)}</a></p>`,
    '<p>LESZY.RUN</p>',
  ].join('')
  const subject = `Zapisano Cię na ${event.name} — ${detailsOwed ? 'uzupełnij dane i ' : ''}zaakceptuj regulamin`
  // The link carries the token in its fragment: no click-tracking redirect may rewrite it.
  return { subject: reminder ? `Przypomnienie: ${subject}` : subject, text, html, noTracking: true }
}

/**
 * consentRequestEmail for a child's parent or guardian, whom the captain named on the team form: who
 * entered the child, where, and the link to accept the child's participation. The data note is
 * the Art. 14 notice for both the child's data and the parent's own name and address, which the
 * captain gave. `person` is the child (first name only).
 */
function guardianConsentEmail({ event, person, registeredBy, competition, link: url, entriesUrl, dataInfoUrl, reminder, team }) {
  const day = isoDay(event.eventDate)
  const start = [day, competition?.startTime ? `godz. ${competition.startTime}` : null].filter(Boolean).join(', ')
  const facts = [
    ['Konkurencja', competition?.name],
    ['Start', start || null],
    ['Miejsce', event.place],
  ].filter(([, v]) => v)
  const who = registeredBy || 'Inna osoba'
  const child = person?.firstName ? `Twoje dziecko, ${person.firstName},` : 'Twoje dziecko'
  const inTeam = team?.name ? ` w drużynie ${team.name}` : ''
  const ask = 'Jako rodzic lub opiekun prawny zdecyduj, czy dziecko wystartuje: pod linkiem sprawdzisz i poprawisz jego dane i zaakceptujesz regulamin.'
  const action = 'Zaakceptuj udział dziecka'
  const office = 'Jeśli nie zaakceptujesz online, zgodę podpiszesz w biurze zawodów.'
  const dataNote = `${who} podał(a) dane dziecka (imię, nazwisko, datę urodzenia, płeć i pozostałe pola zgłoszenia) oraz Twoje imię, nazwisko i adres e-mail. Kto je przetwarza, w jakim celu i jakie masz prawa:`
  const text = [
    'Dzień dobry,',
    '',
    `${who} zapisał(a) ${child} na zawody ${event.name}${inTeam}.`,
    '',
    ...textBlock(facts),
    '',
    ask,
    '',
    `${action}: ${url}`,
    '',
    noLinkText(entriesUrl),
    '',
    office,
    '',
    dataNote,
    dataInfoUrl,
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Dzień dobry,</p>',
    `<p>${escapeHtml(who)} zapisał(a) ${escapeHtml(child)} na zawody <strong>${escapeHtml(event.name)}</strong>${escapeHtml(inTeam)}.</p>`,
    htmlBlock(facts),
    `<p>${escapeHtml(ask)}</p>`,
    link(url, action),
    noLinkHtml(entriesUrl),
    `<p>${escapeHtml(office)}</p>`,
    `<p>${escapeHtml(dataNote)} <a href="${escapeHtml(dataInfoUrl)}">${escapeHtml(dataInfoUrl)}</a></p>`,
    '<p>LESZY.RUN</p>',
  ].join('')
  const subject = `Zapisano dziecko na ${event.name} — zaakceptuj udział dziecka`
  // The link carries the token in its fragment: no click-tracking redirect may rewrite it.
  return { subject: reminder ? `Przypomnienie: ${subject}` : subject, text, html, noTracking: true }
}

// ---------------------------------------------------------------- teams (Plan 5)

function memberLine(m) {
  const facts = [
    m.ageGroupLabel ? `kategoria ${m.ageGroupLabel}` : null,
    m.role === 'self' ? 'kapitan' : null,
    // A child whose parent is not the captain (parentName) waits for that parent's consent.
    m.role === 'minor' ? (m.parentName ? `opiekun: ${m.parentName}${m.consentState === 'awaiting' ? ' (czeka na zgodę)' : ''}` : 'opiekun: kapitan') : null,
    m.transferred ? 'przejął(-ęła) pakiet' : null,
  ].filter(Boolean).join(', ')
  return facts ? `${fullName(m)} — ${facts}` : fullName(m)
}

/**
 * The team confirmation, to the captain. event { name, eventDate?, place? }, team { name,
 * competition }, members [{ firstName, lastName, role: self|adult|minor, ageGroupLabel, parentName?,
 * consentState? }] (parentName: a child's parent who is not the captain), link
 * (the squad page). `paid` is { order, organizer, orderUrl } for a fee that was paid, which makes
 * this the payment confirmation as well; a free team and a 0 zł fee pass null (P3-R9). No bib and
 * no leg numbers.
 */
export function teamConfirmationEmail({ event, team, members, link: url, paid = null }) {
  const lines = members.map(memberLine)
  const facts = [['Konkurencja', team.competition], ['Data', isoDay(event.eventDate)], ['Miejsce', event.place]].filter(([, v]) => v)
  const { amounts, payment, note } = paid ? paymentFacts(paid.order, paid.organizer) : { amounts: [], payment: [], note: null }
  const orderUrl = paid?.orderUrl ?? null
  // The team is on the list; a member who has not accepted yet is not named there.
  const ps = awaitingConsentNote(members, event.contactEmail)
  const lead = 'jest na liście startowej zawodów'
  const text = [
    'Cześć,',
    '',
    `drużyna ${team.name} ${lead} ${event.name}.`,
    '',
    ...textBlock(facts),
    '',
    'Skład:',
    ...lines.map((l) => `- ${l}`),
    ...(amounts.length ? ['', ...textBlock(amounts)] : []),
    ...(payment.length ? ['', ...textBlock(payment)] : []),
    ...(note ? ['', note] : []),
    '',
    `Zarządzaj składem: ${url}`,
    ...(orderUrl ? [`Twoje zgłoszenie: ${orderUrl}`] : []),
    '',
    'LESZY.RUN',
    ...ps.text,
  ].join('\n')
  const html = [
    '<p>Cześć,</p>',
    `<p>drużyna <strong>${escapeHtml(team.name)}</strong> ${lead} <strong>${escapeHtml(event.name)}</strong>.</p>`,
    htmlBlock(facts),
    '<p>Skład:</p>',
    `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
    amounts.length ? htmlBlock(amounts) : '',
    payment.length ? htmlBlock(payment) : '',
    note ? `<p>${escapeHtml(note)}</p>` : '',
    link(url, 'Zarządzaj składem'),
    orderUrl ? link(orderUrl, 'Twoje zgłoszenie') : '',
    '<p>LESZY.RUN</p>',
    ps.html,
  ].join('')
  return { subject: `Drużyna ${team.name} jest na liście — ${event.name}`, text, html }
}

/**
 * To an adult swapped out of a squad. event { name }, team { name }. `child: true`: to the parent a
 * captain named for a child, about that child (firstName is the child's).
 */
export function squadRemovedEmail({ event, team, firstName, child = false }) {
  if (child) return childRemovedEmail({ event, team, firstName })
  const greeting = firstName ? `Cześć ${firstName},` : 'Cześć,'
  const after = 'Kapitan zmienił skład, więc Twoje zgłoszenie nie jest już aktywne.'
  const text = [
    greeting,
    '',
    `nie jesteś już w składzie drużyny ${team.name} na zawody ${event.name}. ${after}`,
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>nie jesteś już w składzie drużyny <strong>${escapeHtml(team.name)}</strong> na zawody <strong>${escapeHtml(event.name)}</strong>. ${escapeHtml(after)}</p>`,
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Nie jesteś już w składzie drużyny ${team.name}`, text, html }
}

function childRemovedEmail({ event, team, firstName }) {
  const who = firstName ? `Twoje dziecko, ${firstName},` : 'Twoje dziecko'
  const after = 'Kapitan zmienił skład, więc zgłoszenie dziecka nie jest już aktywne i nie potrzebujemy Twojej zgody.'
  const text = [
    'Dzień dobry,',
    '',
    `${who} nie jest już w składzie drużyny ${team.name} na zawody ${event.name}. ${after}`,
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Dzień dobry,</p>',
    `<p>${escapeHtml(who)} nie jest już w składzie drużyny <strong>${escapeHtml(team.name)}</strong> na zawody <strong>${escapeHtml(event.name)}</strong>. ${escapeHtml(after)}</p>`,
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Dziecko nie jest już w składzie drużyny ${team.name}`, text, html }
}

/**
 * To the captain, after a swap or an add. event { name }, team { name }, members as in
 * teamConfirmationEmail, link (the squad page). removedName (first name) is null on an add.
 * consentAsked is the first name of an adult whose consent e-mail goes out now, else null;
 * parentAsked the name of a child's parent (not the captain) whose consent e-mail goes out now.
 */
export function squadChangedEmail({
  event, team, members, link: url, removedName = null, addedName, consentAsked = null, parentAsked = null,
}) {
  const lines = members.map(memberLine)
  const changes = [removedName ? `Wypisano: ${removedName}` : null, `Dopisano: ${addedName}`].filter(Boolean)
  const asked = parentAsked ? `${parentAsked} dostanie e-mail z prośbą o zgodę na udział dziecka.`
    : consentAsked ? `${consentAsked} dostanie osobny e-mail z prośbą o akceptację regulaminu.` : null
  const text = [
    'Cześć,',
    '',
    `skład drużyny ${team.name} na zawody ${event.name} został zmieniony.`,
    '',
    ...changes,
    ...(asked ? ['', asked] : []),
    '',
    'Skład:',
    ...lines.map((l) => `- ${l}`),
    '',
    `Zarządzaj składem: ${url}`,
    '',
    'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Cześć,</p>',
    `<p>skład drużyny <strong>${escapeHtml(team.name)}</strong> na zawody <strong>${escapeHtml(event.name)}</strong> został zmieniony.</p>`,
    `<p>${changes.map(escapeHtml).join('<br>')}</p>`,
    asked ? `<p>${escapeHtml(asked)}</p>` : '',
    '<p>Skład:</p>',
    `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
    link(url, 'Zarządzaj składem'),
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Zmiana składu drużyny ${team.name} — ${event.name}`, text, html }
}

// ---- Moving a registration to another competition (competition change) ----------------------
// These mails name the event and the two competitions and nothing else: no person's name, no
// address (the payer's and the runner's may differ, and neither may learn the other's). Sent as
// the club („<klub> przez LESZY.RUN”, reply-to the event's contact address) by
// competitionChangeMail.js.

/**
 * A dearer move waits for the difference to be paid. `reminder` is the job's second mail.
 * grosze = the surcharge, url = the order page, expiresAt = when the offer lapses (optional).
 */
export function surchargeEmail({ eventName, from, to, grosze, url, expiresAt = null, reminder = false }) {
  const until = warsawDateTime(expiresAt)
  const facts = [['Do zapłaty', formatPln(grosze)], ...(until ? [['Termin', until]] : [])]
  const lead = `Zmiana konkurencji na zawodach ${eventName}: z ${from} na ${to} wymaga dopłaty.`
  const keep = `Do czasu wpłaty zostajesz w konkurencji ${from}; zmiana nastąpi dopiero po opłaceniu dopłaty.`
  const placeNote = `Miejsce w konkurencji ${to} zajmuje dopiero opłacona dopłata — jeśli inne osoby opłacą wcześniej wszystkie miejsca, dopłaty nie będzie można już opłacić.`
  const text = [
    'Cześć,', '', lead, keep, placeNote, '', ...textBlock(facts), '', `Zapłać: ${url}`, '', 'LESZY.RUN',
  ].join('\n')
  const html = [
    '<p>Cześć,</p>',
    `<p>${escapeHtml(lead)}</p>`,
    `<p>${escapeHtml(keep)}</p>`,
    `<p>${escapeHtml(placeNote)}</p>`,
    htmlBlock(facts),
    link(url, 'Zapłać'),
    '<p>LESZY.RUN</p>',
  ].join('')
  const subject = `${reminder ? 'Przypomnienie: dopłata za zmianę konkurencji' : 'Dopłata za zmianę konkurencji'} — ${eventName}`
  return { subject, text, html }
}

/** The entry is in the other competition now. A refund line only when the cheaper move was refunded. */
export function competitionChangedEmail({ eventName, from, to, refundGrosze = null }) {
  const refund = refundGrosze > 0
    ? `Zwrot różnicy: ${formatPln(refundGrosze)} trafi na konto, z którego zapłacono.`
    : null
  const lead = `Zgłoszenie na zawody ${eventName} zostało przeniesione z konkurencji ${from} do konkurencji ${to}.`
  const text = ['Cześć,', '', lead, ...(refund ? ['', refund] : []), '', 'Pytania kieruj do organizatora: wystarczy odpowiedzieć na tę wiadomość.', '', 'LESZY.RUN'].join('\n')
  const html = [
    '<p>Cześć,</p>',
    `<p>${escapeHtml(lead)}</p>`,
    refund ? `<p>${escapeHtml(refund)}</p>` : '',
    '<p>Pytania kieruj do organizatora: wystarczy odpowiedzieć na tę wiadomość.</p>',
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Zmieniono konkurencję — ${eventName}`, text, html }
}

/** The surcharge was not paid in time (or the organizer withdrew it): the entry stays where it was. */
export function surchargeExpiredEmail({ eventName, from }) {
  const lead = `Dopłata za zmianę konkurencji na zawodach ${eventName} wygasła, bo nie została opłacona w terminie.`
  const stay = `Zgłoszenie zostaje w konkurencji ${from}.`
  const text = ['Cześć,', '', lead, stay, '', 'Pytania kieruj do organizatora: wystarczy odpowiedzieć na tę wiadomość.', '', 'LESZY.RUN'].join('\n')
  const html = [
    '<p>Cześć,</p>', `<p>${escapeHtml(lead)}</p>`, `<p>${escapeHtml(stay)}</p>`,
    '<p>Pytania kieruj do organizatora: wystarczy odpowiedzieć na tę wiadomość.</p>', '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Dopłata wygasła — zostajesz w ${from}`, text, html }
}

/** What the sentence of a refunded surcharge says; the wording of any reason without its own is neutral. */
function surchargeRefundWhy(reason, to) {
  switch (reason) {
    case 'full': return `brak wolnych miejsc w ${to}`
    case 'unavailable': return `konkurencja ${to} nie jest już dostępna`
    case 'closed': return 'zapisy zostały już zamknięte'
    default: return 'zgłoszenie zmieniło się'
  }
}

/** A surcharge that arrived when the move could no longer be made: refunded in full. */
export function surchargeRefundedEmail({ eventName, from, to, grosze, reason }) {
  const why = surchargeRefundWhy(reason, to)
  const lead = `Zwracamy dopłatę za zmianę konkurencji na zawodach ${eventName} w całości (${formatPln(grosze)}), bo ${why}.`
  // A changed entry may be cancelled or moved on: only a refusal about the target says it stays put.
  const stay = ['full', 'unavailable', 'closed'].includes(reason) ? `Zgłoszenie zostaje w konkurencji ${from}.` : null
  const back = 'Pieniądze wrócą tą samą drogą, którą zostały wysłane, zwykle w ciągu kilku dni roboczych.'
  const text = ['Cześć,', '', lead, ...(stay ? [stay] : []), '', back, '', 'LESZY.RUN'].join('\n')
  const html = [
    '<p>Cześć,</p>', `<p>${escapeHtml(lead)}</p>`, stay ? `<p>${escapeHtml(stay)}</p>` : '', `<p>${escapeHtml(back)}</p>`, '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: 'Dopłata zwrócona', text, html }
}

// ---- The runner's own change (my-entry-action) --------------------------------------------------
// To the club (the event's contact address): which entry, what changed, the panel link. The
// person's name only, which the club holds already; a data edit names the fields, never a value.

const FIELD_LABELS = {
  birthDate: 'Data urodzenia', gender: 'Płeć', phone: 'Telefon', city: 'Miejscowość', club: 'Klub',
  nationality: 'Narodowość', iceName: 'Kontakt alarmowy (imię i nazwisko)', icePhone: 'Telefon kontaktu alarmowego',
  firstName: 'Imię', lastName: 'Nazwisko',
}

function runnerChangeLines({ from, to, outcome, grosze, refundStatus }) {
  const lines = [`Zmiana konkurencji: z ${from} na ${to}.`]
  if (outcome === 'surcharge') {
    lines.push(`Nowa konkurencja jest droższa: zawodnik dostał prośbę o dopłatę ${formatPln(grosze)}. Zmiana nastąpi po jej opłaceniu.`)
  } else if (outcome === 'refund') {
    const amount = formatPln(Math.abs(grosze))
    if (refundStatus === 'accepted') lines.push(`Różnica ${amount} została zwrócona płacącemu przez operatora płatności.`)
    else if (refundStatus === 'unknown') lines.push(`Zwrot różnicy ${amount} jest w toku: operator płatności jeszcze go nie potwierdził.`)
    else lines.push(`Operator płatności nie przyjął zwrotu różnicy ${amount}. Zwróć ją przez „Zwróć wpłatę” w panelu zgłoszeń.`)
  } else if (outcome === 'moved_offline_refund') {
    lines.push(`Różnica ${formatPln(Math.abs(grosze))} do zwrotu poza systemem.`)
  } else {
    lines.push('Cena się nie zmieniła.')
  }
  return lines
}

/**
 * @param {{ eventName: string, person: string, url: string,
 *   change?: { from, to, outcome, grosze, refundStatus? }, fields?: string[] }} args
 */
export function runnerChangeClubEmail({ eventName, person, url, change = null, fields = null }) {
  const lead = `Zgłoszenie: ${person}. Na zawodach ${eventName} zawodnik (albo opiekun dziecka) sam zmienił je w „Moje zapisy”.`
  const lines = change
    ? runnerChangeLines(change)
    : [`Zmienione dane: ${(fields ?? []).map((f) => FIELD_LABELS[f] ?? f).join(', ')}.`]
  const text = ['Cześć,', '', lead, ...lines, '', `Zgłoszenia: ${url}`, '', 'LESZY.RUN'].join('\n')
  const html = [
    '<p>Cześć,</p>',
    `<p>${escapeHtml(lead)}</p>`,
    ...lines.map((l) => `<p>${escapeHtml(l)}</p>`),
    link(url, 'Zgłoszenia'),
    '<p>LESZY.RUN</p>',
  ].join('')
  return { subject: `Zawodnik zmienił zgłoszenie — ${eventName}`, text, html }
}
