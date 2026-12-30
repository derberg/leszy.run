// Extras shop, task 4: the shop buyer's e-mails (shopMail.js). Pure builders.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  shopConfirmationEmail, shopOrganizerRefundEmail, shopPickupChangedEmail, shopRefundedEmail, shopWithdrawalClubEmail, shopWithdrawalReceiptEmail,
} from '../../../supabase/functions/_shared/registration/shopMail.js'
import { SHOP_WITHDRAWAL } from '../../../supabase/functions/_shared/registration/shop.js'

// The guard of noParticipantFees.test.js (G-76), word for word.
const FORBIDDEN = /wspieram|nie tym razem|wesprzesz|wspierasz|wsparci|obsługa płatności|opłat\p{L}* za obsług|doliczamy/iu
const FIRST_LINE = 'Zamówienie odbierzesz tylko na miejscu. Nie wysyłamy zamówień.'
const ORDER_ID = '00000000-0000-4000-8000-0000000000aa'
const ORDER_URL = `https://www.leszy.run/zamowienie/${ORDER_ID}`
const EVENT = { name: 'Bieg Łosia' }
const ITEMS = [
  { name: 'Koszulka 2027', variant: 'L', qty: 2, amount: 16000 },
  { name: 'Kubek', variant: 'Kubek', qty: 1, amount: 3500 },
]
const PICKUP = {
  place: 'Puszcza, Polana 1',
  hours: [
    { date: '2027-03-05', from: '17:00', to: '20:00', note: null },
    { date: '2027-03-06', from: '08:00', to: '10:00', note: 'namiot biura' },
  ],
  date: '2027-03-06',
}
const confirmation = (over = {}) => shopConfirmationEmail({
  event: EVENT, club: { name: 'Klub Łosia' }, items: ITEMS, total: 19500, pickup: PICKUP,
  contact: { email: 'biuro@klub.example', phone: '500 600 700' }, orderUrl: ORDER_URL, ...over,
})
const refund = (reason, over = {}) => shopRefundedEmail({ event: EVENT, order: { id: ORDER_ID }, items: ITEMS, amount: 19500, reason, ...over })

test('SH-40 the confirmation opens with the pickup rule, then the place, the hours and the date, then the products', () => {
  const m = confirmation()
  assert.equal(m.subject, 'Odbiór na miejscu — Bieg Łosia')
  assert.equal(m.text.split('\n')[0], FIRST_LINE)
  assert.ok(m.html.startsWith(`<p><strong>${FIRST_LINE}</strong></p>`), m.html)
  for (const body of [m.text, m.html]) {
    const order = [FIRST_LINE, 'Puszcza, Polana 1', '05.03.2027, 17:00–20:00', '06.03.2027, 08:00–10:00 (namiot biura)', 'Data zawodów',
      'Koszulka 2027, L × 2', 'Kubek × 1', '195,00 zł', 'Klub Łosia', '14 dni'].map((s) => body.indexOf(s))
    assert.ok(order.every((at) => at >= 0), `${order}: ${body}`)
    assert.deepEqual(order, [...order].sort((a, b) => a - b), body)
    assert.ok(body.includes('160,00 zł') && body.includes('35,00 zł'), 'each line has its amount')
    assert.ok(body.includes('biuro@klub.example') && body.includes('500 600 700'), 'the contact')
    assert.ok(body.includes(ORDER_URL), 'the order page')
  }
})

test('SH-109 the club has removed its pickup: the confirmation says whom to ask, never the old place', () => {
  const m = confirmation({ pickupRemoved: true })
  assert.equal(m.subject, 'Odbiór na miejscu — Bieg Łosia')
  assert.equal(m.text.split('\n')[0], FIRST_LINE)
  assert.ok(m.html.startsWith(`<p><strong>${FIRST_LINE}</strong></p>`), m.html)
  for (const body of [m.text, m.html]) {
    const order = [FIRST_LINE, 'Zapytaj organizatora o miejsce i godziny odbioru.', 'biuro@klub.example', 'Koszulka 2027, L × 2'].map((s) => body.indexOf(s))
    assert.ok(order.every((at) => at >= 0), body)
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the contact stands by the question')
    assert.equal(body.split('biuro@klub.example').length, 2, 'the contact once')
    assert.doesNotMatch(body, /Puszcza|17:00|05\.03\.2027|06\.03\.2027|Miejsce odbioru|Godziny odbioru|Data zawodów|undefined|null/)
  }
  assert.ok(confirmation({ pickupRemoved: false }).text.includes('Puszcza, Polana 1'))
})

test('SH-140 the pickup changed after the buyer ticked it: the confirmation says so above the new one', () => {
  const CHANGED = 'Od złożenia zamówienia zmieniło się miejsce lub czas odbioru.'
  const m = confirmation({ pickupChanged: true })
  assert.equal(m.text.split('\n')[0], FIRST_LINE)
  for (const body of [m.text, m.html]) {
    const [rule, said, place] = [FIRST_LINE, CHANGED, 'Puszcza, Polana 1'].map((x) => body.indexOf(x))
    assert.ok(rule >= 0 && rule < said && said < place, body)
  }
  assert.ok(!confirmation().text.includes(CHANGED))
  // With no pickup now there is nothing new to name: it says whom to ask.
  assert.ok(!confirmation({ pickupRemoved: true, pickupChanged: false }).text.includes(CHANGED))
})

test('SH-40 withdrawing: before pickup and within 14 days of pickup, online before race day, directly with the organizer later', () => {
  for (const body of [confirmation().text, confirmation().html]) {
    assert.match(body, /Od umowy możesz odstąpić przed odbiorem i w ciągu 14 dni od odbioru zamówienia\./)
    assert.ok(body.includes(SHOP_WITHDRAWAL), 'the order page says the same')
    assert.match(body, /Przed dniem zawodów organizator zwraca pieniądze online/)
    assert.match(body, /Od dnia zawodów rozliczasz się z organizatorem bezpośrednio/)
  }
})

test('SH-40 a contact with only an e-mail, only a phone, or neither', () => {
  assert.match(confirmation({ contact: { email: 'biuro@klub.example', phone: null } }).text, /Kontakt: biuro@klub\.example$/m)
  assert.match(confirmation({ contact: { email: null, phone: '500 600 700' } }).text, /Kontakt: 500 600 700$/m)
  const none = confirmation({ contact: { email: null, phone: null } })
  for (const body of [none.text, none.html]) {
    assert.match(body, /na stronie zawodów/)
    assert.doesNotMatch(body, /null|undefined/)
  }
})

test('SH-41 every text the club writes is escaped in the HTML', () => {
  const evil = '<img src=x onerror=alert(1)>&"\''
  const args = {
    event: { name: evil }, club: { name: evil }, items: [{ name: evil, variant: evil + '2', qty: 1, amount: 100 }],
    pickup: { place: evil, hours: [{ date: '2027-03-05', from: '17:00', to: '20:00', note: evil }], date: '2027-03-06' },
    contact: { email: evil, phone: evil }, orderUrl: ORDER_URL,
  }
  for (const m of [confirmation(args), refund('stock', args)]) {
    assert.ok(!m.html.includes('<img'), m.html)
    assert.ok(m.html.includes('&lt;img'))
    assert.ok(m.text.includes(evil))
  }
})

test('SH-42 a payment paid back: each reason its own sentence, the products named, never an entry or a competition', () => {
  const seen = new Set()
  for (const reason of ['stock', 'closed', 'unavailable', 'cancelled', 'double', 'late']) {
    const m = refund(reason)
    assert.equal(m.subject, 'Płatność zwrócona — Bieg Łosia')
    for (const body of [m.text, m.html]) {
      assert.ok(body.includes('Koszulka 2027, L × 2') && body.includes('Kubek × 1'), `${reason}: the products`)
      assert.ok(body.includes('195,00 zł') && body.includes(ORDER_ID), reason)
      assert.doesNotMatch(body, /zgłoszeni|zapis|konkurencj|start|voucher/i, `${reason}: ${body}`)
    }
    seen.add(m.text)
  }
  assert.equal(seen.size, 6)
  assert.equal(refund('double_payment').text, refund('double').text)
  assert.throws(() => refund('nope'))
})

test('SH-42 a double payment leaves the order alone; every other reason says there is nothing to collect', () => {
  assert.doesNotMatch(refund('double').text, /nie zostało przyjęte/)
  assert.match(refund('double').text, /już opłacone/)
  for (const reason of ['stock', 'closed', 'unavailable', 'cancelled', 'late']) {
    assert.match(refund(reason).text, /Zamówienie nie zostało przyjęte, więc nie ma czego odbierać\./, reason)
  }
})

test('SH-51 a confirmation after refunds: no fully refunded product, the part refund shown, the total corrected', () => {
  const [shirt, mug] = ITEMS
  const some = confirmation({ items: [{ ...shirt, refunded: 8000 }, { ...mug, refunded: 3500 }] })
  const little = confirmation({ items: [{ ...shirt, refunded: 1000 }, { ...mug, refunded: 0 }] })
  for (const body of [some.text, some.html]) {
    assert.ok(!body.includes('Kubek') && !body.includes('195,00 zł'), body)
    assert.ok(body.includes('Koszulka 2027, L × 2') && body.includes('160,00 zł (zwrócono 80,00 zł, do odbioru 1 szt.)'), body)
    assert.match(body, /Razem po zwrotach.*80,00 zł/)
  }
  assert.ok(little.text.includes('160,00 zł (zwrócono 10,00 zł)') && little.text.includes('Kubek × 1: 35,00 zł'), little.text)
  assert.match(little.text, /Razem po zwrotach: 185,00 zł/)
  assert.match(confirmation({ items: ITEMS.map((i) => ({ ...i, refunded: 0 })) }).text, /^Razem: 195,00 zł$/m)
})

const clubRefund = (item, over = {}) => shopOrganizerRefundEmail({
  event: EVENT, item: { ...ITEMS[0], ...item }, grosze: 8000, organizer: { name: 'Klub Łosia' }, orderUrl: ORDER_URL, ...over,
})

test('SH-46 the club\'s refund of a product: its name, the amount, whether it still waits for pickup, never an entry', () => {
  const full = clubRefund({ refunded: 16000 })
  const piece = clubRefund({ refunded: 8000 })
  const price = clubRefund({ refunded: 1000 }, { grosze: 1000 })
  assert.equal(full.subject, 'Zwrot 80,00 zł — Bieg Łosia')
  for (const m of [full, piece, price]) {
    for (const body of [m.text, m.html]) {
      assert.ok(body.includes('Koszulka 2027, L × 2') && body.includes('Klub Łosia') && body.includes(ORDER_URL), body)
      assert.doesNotMatch(body, /zgłoszeni|zapis|konkurencj|start|voucher/i)
      assert.doesNotMatch(body, FORBIDDEN)
    }
  }
  assert.match(full.text, /zwrócona w całości, więc produkt nie czeka już na odbiór/)
  assert.doesNotMatch(full.text, /zostaje/)
  assert.match(piece.text, /Do odbioru na miejscu zostaje: Koszulka 2027, L × 1\./)
  assert.match(price.text, /Do odbioru na miejscu zostaje: Koszulka 2027, L × 2\./)
  assert.doesNotMatch(piece.text + price.text, /nie czeka/)
  const evil = '<img src=x>'
  assert.ok(!clubRefund({ name: evil }, { event: { name: evil }, organizer: { name: evil } }).html.includes('<img'))
})

test('SH-47 a later part refund adds the running total; the first one and a full refund do not', () => {
  const again = clubRefund({ refunded: 8000 }, { grosze: 5000 })
  for (const body of [again.text, again.html]) assert.ok(body.includes('Łącznie zwrócono 80,00 zł z 160,00 zł.'), body)
  assert.doesNotMatch(clubRefund({ refunded: 8000 }).text, /Łącznie/)
  assert.doesNotMatch(clubRefund({ refunded: 16000 }).text, /Łącznie/)
})

const MOVED = { place: 'Hala sportowa', hours: [{ date: '2027-03-12', from: '16:00', to: '19:00', note: null }], date: '2027-03-13' }
const pickupChanged = (over = {}) => shopPickupChangedEmail({
  event: EVENT, before: PICKUP, after: MOVED, contact: { email: 'biuro@klub.example', phone: '500 600 700' }, orderUrl: ORDER_URL, ...over,
})

test('SH-65 the pickup change: the new place, hours and date, then the old ones, the contact and the order page', () => {
  const m = pickupChanged()
  assert.equal(m.subject, 'Zmiana odbioru — Bieg Łosia')
  for (const body of [m.text, m.html]) {
    const order = ['Bieg Łosia', 'Hala sportowa', '12.03.2027, 16:00–19:00', '13.03.2027', 'Puszcza, Polana 1', '05.03.2027, 17:00–20:00',
      '06.03.2027, 08:00–10:00 (namiot biura)', 'biuro@klub.example, 500 600 700', ORDER_URL].map((s) => body.indexOf(s))
    assert.ok(order.every((at) => at >= 0), `${order}: ${body}`)
    assert.deepEqual(order, [...order].sort((a, b) => a - b), body)
    assert.ok(body.includes('Nie wysyłamy zamówień.'))
    assert.doesNotMatch(body, /zgłoszeni|zapis|konkurencj|voucher|null|undefined/i)
    assert.doesNotMatch(body, FORBIDDEN)
  }
  assert.match(pickupChanged({ contact: { email: null, phone: null } }).text, /na stronie zawodów/)
  const evil = '<img src=x>'
  const bad = { place: evil, hours: [{ date: '2027-03-05', from: '17:00', to: '20:00', note: evil }], date: '2027-03-06' }
  const html = pickupChanged({ event: { name: evil }, before: bad, after: bad, contact: { email: evil, phone: evil } }).html
  assert.ok(!html.includes('<img') && html.includes('&lt;img'))
})

test('no shop e-mail words a charge payable to LESZY.RUN', () => {
  for (const m of [confirmation(), refund('stock'), refund('double')]) {
    for (const s of [m.subject, m.text, m.html]) assert.doesNotMatch(s, FORBIDDEN)
  }
})

// ---------------------------------------------------------------- „Odstąp od umowy tutaj”

const FILED = {
  event: EVENT, order: { id: ORDER_ID }, items: ITEMS, buyer: { name: 'Ola Leśna', email: 'ola@test.example' }, withdrawnAt: '2027-01-15T22:30:00.123456+00:00',
}
const receipt = (over = {}) => shopWithdrawalReceiptEmail({
  ...FILED, club: { name: 'Klub Łosia' }, contact: { email: 'biuro@klub.example', phone: '500 600 700' }, orderUrl: ORDER_URL, ...over,
})
const PANEL = 'https://www.leszy.run/klub/losie/wydarzenia/e/zgloszenia'
const clubMail = (over = {}) => shopWithdrawalClubEmail({ ...FILED, refundUntil: '2027-03-06', panelUrl: PANEL, ...over })

test('SH-125 the receipt holds the whole statement, its date and hour in Warsaw, the club and its contact; it promises no money', () => {
  const m = receipt()
  assert.equal(m.subject, 'Potwierdzenie odstąpienia od umowy — Bieg Łosia')
  for (const body of [m.text, m.html]) {
    for (const part of ['15.01.2027, 23:30', 'Odstępuję od umowy', 'Bieg Łosia', 'Koszulka 2027, L × 2', 'Kubek × 1', 'Ola Leśna', 'ola@test.example',
      ORDER_ID, 'Klub Łosia', 'biuro@klub.example, 500 600 700', ORDER_URL]) assert.ok(body.includes(part), `${part}: ${body}`)
    assert.doesNotMatch(body, /zwrócimy|LESZY\.RUN zwróci|w ciągu|\d+ dni|dni robocz|undefined|null/i)
    assert.doesNotMatch(body, FORBIDDEN)
  }
  // Summer time, and the day that is another one in UTC.
  assert.ok(receipt({ withdrawnAt: '2027-07-15T22:30:00Z' }).text.includes('16.07.2027, 00:30'))
  assert.ok(receipt({ contact: { email: null, phone: null } }).text.includes('Dane kontaktowe organizatora są na stronie zawodów.'))
})

test('SH-125 the club\'s e-mail: who, what and when, the panel; refund there before race day, directly from it', () => {
  const m = clubMail()
  assert.equal(m.subject, 'Odstąpienie od umowy — Bieg Łosia')
  for (const body of [m.text, m.html]) {
    for (const part of ['15.01.2027, 23:30', 'Ola Leśna', 'ola@test.example', 'Koszulka 2027, L × 2', '160,00', ORDER_ID, PANEL, 'Zwróć wpłatę', '06.03.2027']) {
      assert.ok(body.includes(part), `${part}: ${body}`)
    }
    assert.match(body, /[Nn]ie wydawaj/)
    assert.doesNotMatch(body, /zwrócimy|LESZY\.RUN zwróci|undefined|null/i)
  }
  const late = clubMail({ refundUntil: null })
  assert.match(late.text, /rozlicz się z kupującym bezpośrednio/)
  assert.doesNotMatch(late.text, /Zwróć wpłatę/)
  const erased = clubMail({ buyer: { name: null, email: null } })
  assert.ok(erased.text.includes('Usunięte konto'))
  assert.doesNotMatch(erased.text + erased.html, /undefined|null/)
})

test('SH-145 the club\'s e-mail names a refund in flight or made since, and asks only for the rest', () => {
  const text = (over) => clubMail(over).text.replaceAll('\u00a0', ' ')
  const [shirt, mug] = ITEMS
  const mixed = { items: [{ ...shirt, inFlight: 8000 }, { ...mug, givenBack: 1000 }] }
  const some = text(mixed)
  assert.ok(some.includes('- Koszulka 2027, L × 2: 160,00 zł. Zwrot 80,00 zł jest już w toku.'), some)
  assert.ok(some.includes('- Kubek × 1: 35,00 zł. Już zwrócono 10,00 zł.'), some)
  assert.ok(some.includes('Do zwrotu zostaje 105,00 zł.') && some.includes('Zwróć pieniądze w panelu'), some)
  assert.match(clubMail(mixed).html.replaceAll('\u00a0', ' '), /Zwrot 80,00 zł jest już w toku\./)
  assert.match(text({ ...mixed, refundUntil: null }), /Do zwrotu zostaje 105,00 zł\..*rozlicz się z kupującym bezpośrednio/)

  // Nothing left to send: never „Zwróć pieniądze”, nor a settlement on the spot.
  for (const refundUntil of ['2027-03-06', null]) {
    const flying = text({ items: [{ ...shirt, inFlight: 16000 }], refundUntil })
    assert.match(flying, /Nie zwracaj tych pieniędzy drugi raz\. .*sprawdź w panelu.*czy zwrot się udał/i)
    const back = text({ items: [{ ...shirt, givenBack: 16000 }], refundUntil })
    assert.match(back, /Pieniądze za te produkty są już zwrócone\./)
    for (const t of [flying, back]) assert.doesNotMatch(t, /Zwróć pieniądze|Do zwrotu zostaje|Od dnia zawodów|Nic nie zwraca się samo/)
  }
  assert.doesNotMatch(text(), /w toku|zwrócono|Do zwrotu zostaje/)
})

test('SH-125 both e-mails escape the name, the address, the products and the race', () => {
  const evil = '<img src=x onerror=alert(1)>&"'
  const over = { event: { name: evil }, buyer: { name: evil, email: 'a&b@test.example' }, items: [{ ...ITEMS[0], name: evil }] }
  for (const m of [receipt({ ...over, club: { name: evil } }), clubMail(over)]) {
    assert.ok(!m.html.includes('<img'), m.html)
    assert.ok(m.html.includes('&lt;img src=x onerror=alert(1)&gt;&amp;&quot;') && m.html.includes('a&amp;b@test.example'))
    assert.ok(m.text.includes(evil))
  }
})

test('SH-123 a withdrawn product: marked in a late confirmation, and its part refund never says it waits for pickup', () => {
  const withdrawnAt = '2027-01-15T22:30:00Z'
  const m = confirmation({ items: [{ ...ITEMS[0], withdrawnAt }, ITEMS[1]] })
  assert.ok(m.text.replaceAll('\u00a0', ' ').includes('Koszulka 2027, L × 2: 160,00 zł (odstąpienie od umowy 15.01.2027, 23:30)'), m.text)
  const back = shopOrganizerRefundEmail({
    event: EVENT, item: { ...ITEMS[0], refunded: 8000, withdrawnAt }, grosze: 4000, organizer: { name: 'Klub Łosia' }, orderUrl: ORDER_URL,
  })
  assert.doesNotMatch(back.text, /[Dd]o odbioru/)
  assert.match(back.text.replaceAll('\u00a0', ' '), /Łącznie zwrócono 80,00 zł z 160,00 zł\./)
})
