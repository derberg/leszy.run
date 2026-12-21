// Gift voucher, final fix round: the legal texts say what the code does. Each pair (the .md source and
// the page's copy, the regulamin and its mirror table) must carry the same sentence.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel) => readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8')
const agreement = [read('docs/legal/zapisy/umowa-organizatora.md'), read('public/src/legal/organizerAgreement.js')]
const regulamin = [read('public/src/pages/Regulamin.jsx'), read('docs/legal/zapisy/zmiany-regulaminu-serwisu.md')]
const ropa = read('docs/gdpr/ropa.md')

const inAll = (docs, text) => docs.forEach((d, i) => assert.ok(d.includes(text), `copy ${i}: ${text}`))
const inNone = (docs, text) => docs.forEach((d, i) => assert.ok(!d.includes(text), `copy ${i} still has: ${text}`))

test('umowa §4 ust. 4: a transfer into another competition needs a free place there (apply_transfer `full`)', () => {
  inNone(agreement, 'może przekroczyć limit tej konkurencji')
  inAll(agreement, 'Przekazanie pakietu innej osobie do innej konkurencji wymaga wolnego miejsca w tej konkurencji; miejsca zajęte przez opłacone Vouchery prezentowe liczą się przy tym jako zajęte.')
})

test('the gift entry surcharge is the target list price less the voucher competition and paid surcharges (change_competition sec L1)', () => {
  inNone([...agreement, ...regulamin], 'różnicę opłat startowych obu konkurencji')
  inAll(agreement, 'kwotę, o jaką opłata startowa nowej konkurencji przewyższa sumę opłaty startowej konkurencji, na którą sprzedano Voucher prezentowy, i dopłat wpłaconych wcześniej za to Zgłoszenie, a niezwróconych')
  inAll(regulamin, 'kwotę, o jaką opłata startowa nowej konkurencji przewyższa sumę opłaty startowej konkurencji, na którą sprzedano voucher, i dopłat wpłaconych wcześniej za ten zapis, a niezwróconych')
  inAll([...agreement, ...regulamin], 'Przy zmianie na konkurencję tańszą lub bezpłatną różnica nie jest zwracana')
})

test('umowa §10 lit. g: an abandoned voucher order loses the gift texts 30 days after it expires or is cancelled', () => {
  inAll(agreement, '„Od kogo” na Voucherze prezentowym — 30 dni po Dniu zawodów, a w zamówieniu Vouchera, które wygasło bez płatności lub zostało anulowane — 30 dni po wygaśnięciu lub anulowaniu')
})

test('umowa §4a ust. 6: the organizer\'s manual reminder, at most once per 24 h', () => {
  inAll(agreement, 'przyciskiem „Wyślij przypomnienie” w panelu Wydarzenia, najwyżej raz na 24 godziny dla jednego Vouchera prezentowego')
})

test('regulamin §5 ust. 11 names the close moved before the accepted validity date (refund reason close_moved)', () => {
  inAll(regulamin, 'Organizator przesunął zamknięcie zapisów przed datę ważności vouchera zaakceptowaną przy zamówieniu')
})

test('ROPA 14a: „Kupione vouchery”, the manual reminder and the 1.17 changelog', () => {
  assert.ok(!ropa.includes('zamówienia vouchera nie pojawiają się w „Moich zapisach”'))
  assert.ok(ropa.includes('w sekcji „Kupione vouchery”'))
  assert.ok(ropa.includes('`gift_voucher_reminded`'))
  const changelog = ropa.split('\n').find((l) => l.startsWith('| 1.17 |'))
  for (const s of ['wygasłego bez płatności lub anulowanego', 'kod zamaskowany', '„Kupione vouchery”']) assert.ok(changelog.includes(s), s)
})

test('GV-KID3 a kids competition sells a voucher: umowa §4a ust. 2, 5, 7, regulamin §5 ust. 8, 11, ROPA 14a and the agreement change list name the guardian', () => {
  inNone(agreement, 'która nie jest konkurencją dziecięcą')
  inAll(agreement, 'wyłącznie na konkurencję indywidualną (także dziecięcą), która ma opłatę startową,')
  inAll(agreement, 'Zgłoszenia osoby niepełnoletniej z Voucherem prezentowym dokonuje jej opiekun prawny, na zasadach obowiązujących przy każdym Zgłoszeniu osoby niepełnoletniej.')
  inAll(agreement, 'Uczestnik (przy Zgłoszeniu osoby niepełnoletniej — jej opiekun prawny) otrzymuje wtedy e-mail o anulowaniu Zgłoszenia, bez kwot zwrotu.')
  inAll(regulamin, 'Zapisu osoby niepełnoletniej z voucherem dokonuje jej opiekun prawny, na zasadach obowiązujących przy każdym zapisie osoby niepełnoletniej.')
  inAll(regulamin, 'Uczestnik (przy zapisie osoby niepełnoletniej — jej opiekun prawny) otrzymuje wtedy e-mail o anulowaniu zapisu.')
  assert.ok(ropa.includes('z identyfikatorem vouchera, bez danych Kupującego;'))
  assert.ok(!ropa.includes('z identyfikatorem vouchera, bez danych osobowych'))
  assert.ok(ropa.includes('zapisu osoby niepełnoletniej z kodem dokonuje jej opiekun, na zasadach pkt 10'))
  assert.ok(ropa.includes('zawodnik (przy zapisie osoby niepełnoletniej — jej opiekun) dostaje e-mail o anulowaniu'))
  const changes = read('supabase/functions/_shared/organizer.js')
  assert.ok(changes.includes('Voucher sprzedaje się na płatną konkurencję indywidualną (także dziecięcą)'))
  assert.ok(changes.includes('zgłoszenia osoby niepełnoletniej z voucherem dokonuje jej opiekun prawny (§4a ust. 1, 2, 3 i 5)'))
})
