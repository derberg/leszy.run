// Gift voucher, task 3: the three e-mails of a gift voucher (giftVoucherMail.js). Pure builders.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  giftEntryCancelledEmail, giftVoucherIssuedEmail, giftVoucherRefundedEmail, giftVoucherReminderEmail,
} from '../../../supabase/functions/_shared/registration/giftVoucherMail.js'
import { GIFT_LINK_LABEL, forfeitSentence, giftVoucherStatus } from '../../../supabase/functions/_shared/registration/giftVouchers.js'

// The guard of noParticipantFees.test.js (G-76), word for word.
const FORBIDDEN = /wspieram|nie tym razem|wesprzesz|wspierasz|wsparci|obsługa płatności|opłat\p{L}* za obsług|doliczamy/iu

const EVENT = { name: 'Bieg Łosia', slug: 'bieg-losia', eventDate: '2027-03-06', place: 'Puszcza, Polana' }
const VALID_UNTIL = '2027-02-10T23:00:00.000Z' // exclusive end: the last day is 10.02.2027
const ORDER = { id: '00000000-0000-4000-8000-0000000000aa', total: 6000, paidTransactionId: 'TXN-1', paidAt: '2027-01-11T10:00:00Z' }
const VOUCHER = {
  code: 'BLS-7Q4M-X2PA', competition: 'Bieg 9 km', validUntil: VALID_UNTIL,
  occasion: 'urodziny', dedication: 'Sto lat, <Aniu>!', from: 'Tata',
}
const ORDER_URL = 'https://www.leszy.run/zamowienie/00000000-0000-4000-8000-0000000000aa'
// giftVoucherLink: the event page with the code and the voucher's competition.
const VOUCHER_URL = 'https://www.leszy.run/events/bieg-losia?kod=BLS-7Q4M-X2PA&k=0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
const EVENT_URL = 'https://www.leszy.run/events/bieg-losia'
const inBody = (body, url) => body.includes(url) || body.includes(url.replaceAll('&', '&amp;'))

const issued = () => giftVoucherIssuedEmail({
  event: EVENT, order: ORDER, voucher: VOUCHER, organizer: { name: 'Klub Łosia' }, orderUrl: ORDER_URL, voucherUrl: VOUCHER_URL, eventUrl: EVENT_URL,
})

test('the issued voucher e-mail: subject, code, validity, forfeit sentence, the PDF link and the seller', () => {
  const m = issued()
  assert.equal(m.subject, 'Twój voucher na Bieg Łosia')
  for (const body of [m.text, m.html]) {
    assert.ok(body.includes('BLS-7Q4M-X2PA'), 'the code')
    assert.ok(body.includes('Bieg 9 km'), 'the competition')
    assert.ok(body.includes('Ważny do 10.02.2027'), 'valid until')
    assert.ok(body.includes(forfeitSentence(VALID_UNTIL)), 'the forfeit sentence')
    assert.ok(body.includes(ORDER_URL), 'the order page')
    assert.ok(body.includes('Pobierz PDF'))
    assert.ok(body.includes('Klub Łosia'), 'the organizer sells it')
    assert.ok(inBody(body, VOUCHER_URL), 'the voucher link: its competition\'s form with the code')
    assert.ok(body.includes(GIFT_LINK_LABEL))
    assert.equal(GIFT_LINK_LABEL, 'Link do zapisu z voucherem (kod wpisany)')
    assert.ok(body.includes('Osoba, której podarujesz voucher, otwiera ten link albo kod QR z PDF-u i zapisuje się bez opłaty startowej.'))
    assert.ok(body.includes('Kod można też wpisać w formularzu zapisu'), 'typing the code still works')
    assert.doesNotMatch(body, /wpisuje kod/)
    assert.ok(body.includes(`Strona zawodów: ${body === m.html ? `<a href="${EVENT_URL}">` : ''}${EVENT_URL}`), 'the plain event page too')
  }
  assert.ok(m.text.includes(`${GIFT_LINK_LABEL}: ${VOUCHER_URL}`))
  assert.ok(m.text.includes('60,00 zł'))
  assert.ok(m.html.includes('Sto lat, &lt;Aniu&gt;!'), 'the dedication is escaped')
  assert.ok(!m.html.includes('<Aniu>'))
})

test('the reminder names the last valid day, never a count of days (a late send stays true)', () => {
  const two = giftVoucherReminderEmail({ event: EVENT, voucher: VOUCHER, daysLeft: 2, voucherUrl: VOUCHER_URL, eventUrl: EVENT_URL })
  assert.equal(two.subject, 'Twój voucher na Bieg Łosia jest ważny do 10.02.2027')
  const seven = giftVoucherReminderEmail({ event: EVENT, voucher: VOUCHER, daysLeft: 7, voucherUrl: VOUCHER_URL, eventUrl: EVENT_URL })
  assert.equal(seven.subject, 'Twój voucher na Bieg Łosia jest ważny do 10.02.2027')
  for (const m of [two, seven]) {
    assert.ok(m.text.includes('Twój voucher na zawody Bieg Łosia jest ważny do 10.02.2027 i nie został jeszcze wykorzystany.'))
    for (const body of [m.subject, m.text, m.html]) assert.doesNotMatch(body, /za \d+ dni/)
  }
  for (const body of [two.text, two.html]) {
    assert.ok(body.includes('BLS-7Q4M-X2PA'))
    assert.ok(body.includes('Ważny do 10.02.2027'))
    assert.ok(inBody(body, VOUCHER_URL))
    assert.ok(body.includes(GIFT_LINK_LABEL))
    assert.ok(body.includes(EVENT_URL + (body === two.html ? '"' : '\n')), 'the plain event page')
    assert.ok(body.includes('otworzyć ten link albo kod QR z PDF-u i zapisać się bez opłaty'))
    assert.doesNotMatch(body, /wpisz kod/)
  }
  assert.throws(() => giftVoucherReminderEmail({ event: EVENT, voucher: VOUCHER, daysLeft: 3, voucherUrl: VOUCHER_URL }))
})

test('the refund e-mail has a sentence for every late refund reason and for the organizer', () => {
  const seen = new Set()
  for (const reason of ['full', 'closed', 'close_moved', 'unavailable', 'cancelled', 'double_payment', 'organizer', 'late', 'gift_expired']) {
    const m = giftVoucherRefundedEmail({ event: EVENT, order: ORDER, amount: 6000, reason })
    assert.ok(m.subject.includes('Bieg Łosia'), reason)
    assert.ok(m.text.includes('60,00 zł'), reason)
    seen.add(m.text)
  }
  assert.equal(seen.size, 9, 'each reason its own wording')
  // executeRefund (orderFlow.js) names a double payment 'double'.
  const twice = (reason) => giftVoucherRefundedEmail({ event: EVENT, order: ORDER, amount: 6000, reason })
  assert.deepEqual(twice('double'), twice('double_payment'))
  assert.throws(() => giftVoucherRefundedEmail({ event: EVENT, order: ORDER, amount: 6000, reason: 'nope' }))
})

test('the refund for a close moved before the accepted validity (close_moved) is not worded as the 7-day cut (closed)', () => {
  const moved = giftVoucherRefundedEmail({ event: EVENT, order: ORDER, amount: 6000, reason: 'close_moved' })
  const late = giftVoucherRefundedEmail({ event: EVENT, order: ORDER, amount: 6000, reason: 'closed' })
  for (const body of [moved.text, moved.html]) {
    assert.ok(body.includes('Organizator przesunął zamknięcie zapisów przed datę ważności vouchera, zaakceptowaną przy zamówieniu, więc voucher nie mógł zostać wydany.'), body)
    assert.doesNotMatch(body, /7 dni/)
  }
  assert.ok(late.text.includes('Płatność dotarła później niż 7 dni przed zamknięciem zapisów, a voucher musi być ważny co najmniej tydzień, więc nie mógł zostać wydany.'))
})

test('no gift voucher e-mail words a charge payable to LESZY.RUN', () => {
  const all = [
    issued(),
    giftVoucherReminderEmail({ event: EVENT, voucher: VOUCHER, daysLeft: 7, voucherUrl: VOUCHER_URL }),
    ...['full', 'closed', 'close_moved', 'unavailable', 'cancelled', 'double_payment', 'organizer', 'gift_expired'].map((reason) =>
      giftVoucherRefundedEmail({ event: EVENT, order: ORDER, amount: 6000, reason })),
  ]
  for (const m of all) for (const s of [m.subject, m.text, m.html]) assert.doesNotMatch(s, FORBIDDEN)
})

test('giftVoucherStatus: zwrócony, wykorzystany, wygasły, aktywny', () => {
  const now = new Date('2027-02-01T12:00:00Z')
  const v = { used: 0, redeemedAt: null, expiredAt: null, validUntil: VALID_UNTIL, refunded: false }
  assert.equal(giftVoucherStatus(v, now), 'aktywny')
  // A use taken by an entry still awaiting payment is not spent yet: an expiring order gives it back.
  assert.equal(giftVoucherStatus({ ...v, used: 1 }, now), 'aktywny')
  assert.equal(giftVoucherStatus({ ...v, redeemedAt: '2027-01-20T10:00:00Z', used: 1 }, now), 'wykorzystany')
  assert.equal(giftVoucherStatus(v, new Date(VALID_UNTIL)), 'wygasły', 'valid_until is the exclusive end')
  assert.equal(giftVoucherStatus({ ...v, expiredAt: '2027-01-30T00:00:00Z' }, now), 'wygasły')
  assert.equal(giftVoucherStatus({ ...v, refunded: true }, now), 'zwrócony')
  assert.equal(giftVoucherStatus({ ...v, refunded: true, used: 1 }, now), 'zwrócony')
})

test('the runner\'s notice that a voucher refund cancelled the entry: no amount, the buyer got the money, the club\'s contact', () => {
  const m = giftEntryCancelledEmail({
    event: EVENT, person: { firstName: 'Ola', lastName: 'Leśna' }, organizer: { name: 'Klub Łosia' }, contactEmail: 'zapisy@klub.example',
  })
  assert.equal(m.subject, 'Zgłoszenie anulowane — Bieg Łosia')
  assert.equal(m.html, undefined, 'plain text, like the club\'s refund e-mail')
  assert.match(m.text, /organizator zawodów Bieg Łosia, Klub Łosia, anulował zgłoszenie: Ola Leśna\./)
  assert.match(m.text, /wpłata za voucher wróciła do osoby, która go kupiła/)
  assert.match(m.text, /\(zapisy@klub\.example\)/)
  assert.ok(!/zł|\d+,\d\d/.test(m.text), 'no amount')
  assert.ok(!/https?:/.test(m.text), 'no link')
  assert.ok(m.text.trimEnd().endsWith('Klub Łosia'))
  assert.ok(!FORBIDDEN.test(m.text))
  const anon = giftEntryCancelledEmail({ event: EVENT, person: null, organizer: { name: 'Klub Łosia' } })
  assert.match(anon.text, /anulował Twoje zgłoszenie\./)
  assert.match(anon.text, /Pytania kieruj do organizatora: wystarczy odpowiedzieć/)
})

test('the organizer\'s voucher refund that cancelled the buyer\'s own entry says so in the one refund e-mail', () => {
  const m = giftVoucherRefundedEmail({
    event: EVENT, order: ORDER, amount: 6000, reason: 'organizer',
    cancelledEntry: { competition: 'Bieg 9 km', person: { firstName: 'Ola', lastName: 'Leśna' } },
  })
  assert.equal(m.subject, 'Zwrot płatności za voucher i anulowanie zapisu — Bieg Łosia')
  for (const body of [m.text, m.html]) {
    assert.ok(body.includes('Organizator zwrócił płatność za voucher.'))
    assert.ok(body.includes('60,00 zł'))
  }
  assert.ok(m.text.includes('Zapis na Bieg 9 km, Bieg Łosia (Ola Leśna), opłacony tym voucherem, został anulowany.'), m.text)
  assert.ok(m.html.includes('Zapis na Bieg 9 km, <strong>Bieg Łosia</strong> (Ola Leśna), opłacony tym voucherem, został anulowany.'), m.html)
  assert.doesNotMatch(m.text, FORBIDDEN)
  const anon = giftVoucherRefundedEmail({
    event: EVENT, order: ORDER, amount: 6000, reason: 'organizer', cancelledEntry: { competition: 'Bieg 9 km', person: null },
  })
  assert.ok(anon.text.includes('Zapis na Bieg 9 km, Bieg Łosia, opłacony tym voucherem, został anulowany.'), anon.text)
  // Without a cancelled entry the organizer's refund reads as before.
  const plain = giftVoucherRefundedEmail({ event: EVENT, order: ORDER, amount: 6000, reason: 'organizer' })
  assert.equal(plain.subject, 'Zwrot płatności za voucher — Bieg Łosia')
  assert.ok(!/anulowan/.test(plain.text))
})

test('the HTML link of the voucher escapes the & of its query (a valid href)', () => {
  const m = issued()
  assert.ok(m.html.includes(`href="${VOUCHER_URL.replaceAll('&', '&amp;')}"`))
})

test('the organizer\'s reminder (daysLeft null): neutral wording, the code, validity, both links, the club as the sender', () => {
  const m = giftVoucherReminderEmail({
    event: EVENT, voucher: VOUCHER, daysLeft: null, voucherUrl: VOUCHER_URL, eventUrl: EVENT_URL, organizer: { name: 'Klub Łosia' },
    replyTo: 'zapisy@klub.example',
  })
  assert.equal(m.subject, 'Przypomnienie: voucher na Bieg Łosia czeka na wykorzystanie')
  for (const body of [m.text, m.html]) {
    assert.ok(body.includes('Przypominamy: Twój voucher na zawody Bieg Łosia czeka na wykorzystanie. Jest ważny do 10.02.2027.'), body)
    assert.ok(body.includes('BLS-7Q4M-X2PA'))
    assert.ok(body.includes('Bieg 9 km'))
    assert.ok(body.includes('Ważny do 10.02.2027'))
    assert.ok(inBody(body, VOUCHER_URL), 'the voucher link with &k=')
    assert.ok(body.includes(GIFT_LINK_LABEL))
    assert.ok(body.includes(EVENT_URL + (body === m.html ? '"' : '\n')), 'the plain event page')
    assert.ok(body.includes('Pytania kieruj do organizatora: wystarczy odpowiedzieć na tę wiadomość.'))
    assert.doesNotMatch(body, /za \d+ dni/)
    assert.doesNotMatch(body, FORBIDDEN)
    assert.doesNotMatch(body, /nie został jeszcze wykorzystany/, 'not the automatic wording')
  }
  assert.ok(m.text.trimEnd().endsWith('Klub Łosia'), 'signed by the organizer')
  assert.ok(m.html.endsWith('<p>Klub Łosia</p>'))
  assert.throws(() => giftVoucherReminderEmail({ event: EVENT, voucher: VOUCHER, daysLeft: null, voucherUrl: VOUCHER_URL, eventUrl: EVENT_URL }),
    /organizer/, 'the organizer\'s reminder names its sender')
})

test('the organizer\'s reminder with no reply-to (no contact_email) points to the event page, never „odpowiedzieć”', () => {
  const m = giftVoucherReminderEmail({
    event: EVENT, voucher: VOUCHER, daysLeft: null, voucherUrl: VOUCHER_URL, eventUrl: EVENT_URL, organizer: { name: 'Klub Łosia' },
  })
  for (const body of [m.text, m.html]) {
    assert.doesNotMatch(body, /odpowiedzieć/)
    assert.ok(body.includes('Pytania kieruj do organizatora: jego dane kontaktowe są na stronie zawodów.'), body)
  }
})

test('every reminder says the entry is free of the start fee („bez opłaty startowej”), not free of any charge', () => {
  for (const daysLeft of [7, 2, null]) {
    const m = giftVoucherReminderEmail({
      event: EVENT, voucher: VOUCHER, daysLeft, voucherUrl: VOUCHER_URL, eventUrl: EVENT_URL, organizer: { name: 'Klub Łosia' },
    })
    for (const body of [m.text, m.html]) {
      assert.ok(body.includes('zapisać się bez opłaty startowej.'), body)
      assert.doesNotMatch(body, /bez opłaty\./)
    }
  }
})

test('GV-KID1 a kids competition\'s voucher: the issued and reminder e-mails also fit a guardian signing up a child', () => {
  const kids = { ...VOUCHER, competition: 'Bieg dzieci 400 m', isKids: true }
  const m = giftVoucherIssuedEmail({
    event: EVENT, order: ORDER, voucher: kids, organizer: { name: 'Klub Łosia' }, orderUrl: ORDER_URL, voucherUrl: VOUCHER_URL, eventUrl: EVENT_URL,
  })
  for (const body of [m.text, m.html]) {
    assert.ok(body.includes('otwiera ten link albo kod QR z PDF-u i zapisuje się albo zapisuje dziecko bez opłaty startowej.'), body)
  }
  for (const daysLeft of [7, 2, null]) {
    const r = giftVoucherReminderEmail({
      event: EVENT, voucher: kids, daysLeft, voucherUrl: VOUCHER_URL, eventUrl: EVENT_URL, organizer: { name: 'Klub Łosia' },
    })
    for (const body of [r.text, r.html]) assert.ok(body.includes('zapisać się albo zapisać dziecko bez opłaty startowej.'), body)
  }
  // An adult competition keeps its wording.
  assert.ok(issued().text.includes('i zapisuje się bez opłaty startowej.'))
})
