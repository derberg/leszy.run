import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  voucherPageModel, giftSaleFrom, GIFT_FROM_TEST_KEY, kodFromSearch, withKod, kodStripText,
  kodStorageKey, storeKod, readStoredKod, readStoredKodCategory, storedKodFor, forgetKod, kodHeldCandidates, withKodPlace, kodOpensPlace, kodPlace, freeLabel, KOD_PLACE_LABEL, voucherOrderBody, voucherFailure, giftVoucherViewModel, giftTextBody, voucherSaleOpen,
  kodCategoryFromSearch, kodCandidate, kodLinkTarget, GIFT_LINK_LABEL, searchWithoutKod, dropKodFromAddress, giftVoucherEndedText,
} from '../../src/lib/giftVoucherPage.js'
import { newDraft, setCardVoucher, kodCardOf, setNotRunning, toRequest } from '../../src/lib/groupDraft.js'
import { eventPageModel } from '../../src/lib/eventPageModel.js'

// A paid event selling gift vouchers (30 days): registration open 1.01–31.03.2027, two adult
// individual competitions, a kids' one (a gift too, owner 2026-12-21) and a team one (never a gift).
const comp = (over) => ({
  categoryId: over.categoryId, name: over.name, kind: 'individual', isKids: false, priceGrosze: 9900,
  capacity: 50, taken: 0, held: 0, ...over,
})
const RAW = {
  slug: 'niebokros-2027', name: 'Niebokros 2027', listed: true,
  opensAt: '2026-12-31T23:00:00Z', closesAt: '2027-03-31T22:00:00Z',
  giftVouchers: { enabled: true, days: 30 },
  competitions: [
    comp({ categoryId: 'c1', name: 'Bieg 10 km' }),
    comp({ categoryId: 'c2', name: 'Bieg 5 km', priceGrosze: 6000 }),
    comp({ categoryId: 'c3', name: 'Bieg dzieci', isKids: true, priceGrosze: 2000 }),
    comp({ categoryId: 'c4', name: 'Sztafeta', kind: 'team' }),
  ],
}
const NOW = new Date('2027-01-11T22:30:00Z')
const PAST = '2020-01-01T00:00:00+01:00'
const model = (raw = RAW, now = NOW, opts = {}) => voucherPageModel(raw, now, { from: PAST, moneyLive: true, ...opts })

describe('voucherPageModel', () => {
  it('open: the eligible competitions, the first one priced, valid for 30 days from now (Warsaw day), the forfeit sentence', () => {
    const m = model()
    assert.equal(m.open, true)
    assert.equal(m.message, null)
    assert.deepEqual(m.competitions.map((c) => c.categoryId), ['c1', 'c2', 'c3'])
    assert.equal(m.categoryId, 'c1')
    assert.equal(m.price, 9900)
    assert.equal(m.priceLabel, '99,00 zł')
    assert.equal(m.validUntilLabel, '10.02.2027')
    assert.equal(m.forfeit, 'Voucher ważny do 10.02.2027. Niewykorzystany wygasa bez zwrotu.')
  })

  it('the chosen competition gives the price', () => {
    const m = model(RAW, NOW, { categoryId: 'c2' })
    assert.equal(m.categoryId, 'c2')
    assert.equal(m.price, 6000)
    assert.equal(m.priceLabel, '60,00 zł')
  })

  it('a competition that cannot be a gift (a team) falls back to the first eligible one', () => {
    assert.equal(model(RAW, NOW, { categoryId: 'c4' }).categoryId, 'c1')
  })

  it('GV-KID1 a kids competition is on the list, with the note that also fits a guardian signing up a child', () => {
    assert.deepEqual(model().competitions.map((c) => c.categoryId), ['c1', 'c2', 'c3'])
    const kids = model(RAW, NOW, { categoryId: 'c3' })
    assert.equal(kids.categoryId, 'c3')
    assert.equal(kids.price, 2000)
    assert.equal(kids.recipientNote, 'Płacisz organizatorowi cenę zapisu. Osoba, której podarujesz voucher, zapisuje się albo zapisuje dziecko, wpisując kod z vouchera.')
    assert.equal(model().recipientNote, 'Płacisz organizatorowi cenę zapisu. Osoba, której podarujesz voucher, zapisuje się sama, wpisując kod z vouchera.')
  })

  it('validity never runs past the registration close', () => {
    const m = model({ ...RAW, closesAt: '2027-01-25T22:59:00Z' })
    assert.equal(m.validUntilLabel, '25.01.2027')
    assert.equal(m.validUntil, '2027-01-25T22:59:00.000Z')
  })

  it('closed reasons, each with its Polish message', () => {
    const shut = (m) => ({ open: m.open, message: m.message, competitions: m.competitions.length })
    assert.deepEqual(shut(model(RAW, NOW, { from: '2027-01-12T00:00:00+01:00' })),
      { open: false, message: 'Sprzedaż voucherów jeszcze się nie rozpoczęła.', competitions: 0 })
    assert.deepEqual(shut(model({ ...RAW, closesAt: '2027-01-17T22:00:00Z' })),
      { open: false, message: 'Sprzedaż voucherów jest zamknięta.', competitions: 0 })
    assert.deepEqual(shut(model({ ...RAW, closesAt: '2027-01-10T22:00:00Z' })),
      { open: false, message: 'Sprzedaż voucherów jest zamknięta.', competitions: 0 })
    const full = { ...RAW, competitions: RAW.competitions.map((c) => ({ ...c, taken: 40, held: 10 })) }
    assert.deepEqual(shut(model(full)), { open: false, message: 'Brak wolnych miejsc', competitions: 0 })
    assert.deepEqual(shut(model({ ...RAW, giftVouchers: { enabled: false, days: 30 } })),
      { open: false, message: 'Ten organizator nie sprzedaje voucherów.', competitions: 0 })
  })

  it('the money kill switch closes the sale', () => {
    const m = model(RAW, NOW, { moneyLive: false })
    assert.equal(m.open, false)
    assert.equal(m.reason, 'payments')
    assert.equal(m.message, 'Płatności online będą dostępne wkrótce.')
  })

  it('the server\'s date (after valid_until_changed) replaces the page\'s own', () => {
    const m = model(RAW, NOW, { validUntil: '2027-02-11T23:00:00.000Z' })
    assert.equal(m.validUntil, '2027-02-11T23:00:00.000Z')
    assert.equal(m.validUntilLabel, '11.02.2027')
    assert.equal(m.forfeit, 'Voucher ważny do 11.02.2027. Niewykorzystany wygasa bez zwrotu.')
  })

  it('an unparsable start date fails closed', () => {
    assert.equal(model(RAW, NOW, { from: 'nonsense' }).reason, 'not_yet')
  })
})

describe('giftSaleFrom', () => {
  const store = (v) => ({ getItem: (k) => (k === GIFT_FROM_TEST_KEY ? v : null) })
  it('production: the constant, whatever the environment or storage says', () => {
    const constant = giftSaleFrom({ DEV: false, VITE_GIFT_VOUCHERS_FROM_TEST: PAST }, store('2030-01-01'))
    assert.match(constant, /^\d{4}-\d\d-\d\dT/)
    assert.notEqual(constant, PAST)
    assert.equal(giftSaleFrom({ DEV: true }, store('2030-01-01')), constant)
    assert.equal(giftSaleFrom(undefined, undefined), constant)
  })
  it('a dev build with the test variable: the variable, or the per-tab override', () => {
    assert.equal(giftSaleFrom({ DEV: true, VITE_GIFT_VOUCHERS_FROM_TEST: PAST }, store(null)), PAST)
    assert.equal(giftSaleFrom({ DEV: true, VITE_GIFT_VOUCHERS_FROM_TEST: PAST }, store('2030-01-01T00:00:00Z')), '2030-01-01T00:00:00Z')
  })
})

describe('?kod=', () => {
  it('reads a valid code, upper-cased; anything else is null', () => {
    assert.equal(kodFromSearch('?kod=nbk-7q4m-x2'), 'NBK-7Q4M-X2')
    assert.equal(kodFromSearch('?x=1'), null)
    assert.equal(kodFromSearch('?kod=a'), null)
    assert.equal(kodFromSearch('?kod=<script>'), null)
  })
  it('links carry it', () => {
    assert.equal(withKod('/events/a/zapis/c1', 'NBK-7Q4M'), '/events/a/zapis/c1?kod=NBK-7Q4M')
    assert.equal(withKod('/events/a/zapis/c1', null), '/events/a/zapis/c1')
  })
  it('the strip names the code only', () => {
    assert.equal(kodStripText('NBK-7Q4M-X2'), 'Masz kod: NBK-7Q4M-X2 — wybierz konkurencję z vouchera.')
    assert.equal(kodStorageKey('niebokros-2027'), 'leszy:kod:niebokros-2027')
  })
  it('kodHeldCandidates: individual competitions full only because gift vouchers hold their last places', () => {
    const c = (categoryId, over = {}) => ({ categoryId, kind: 'individual', state: 'full', capacity: 1, taken: 0, held: 1, ...over })
    const ids = (list) => kodHeldCandidates(list).map((x) => x.categoryId)
    assert.deepEqual(ids([c('a'), c('b', { taken: 1, held: 0 }), c('t', { kind: 'team' }), c('o', { state: 'open' }), c('s', { state: 'soon' })]), ['a'])
    assert.deepEqual(ids([c('x', { capacity: 3, taken: 3, held: 0 })]), [])
    assert.deepEqual(kodHeldCandidates(null), [])
  })
  it('withKodPlace opens only the competition check-voucher said the code holds', () => {
    const model = eventPageModel({ ...RAW, competitions: [comp({ categoryId: 'c1', name: 'Bieg 10 km', capacity: 1, held: 1 })] }, NOW)
    assert.equal(model.competitions[0].state, 'full')
    assert.equal(model.competitions[0].held, 1)
    assert.equal(withKodPlace(model, null), model)
    const opened = withKodPlace(model, 'c1')
    assert.equal(opened.competitions[0].state, 'open')
    // A place another runner took meanwhile is not opened.
    const taken = eventPageModel({ ...RAW, competitions: [comp({ categoryId: 'c1', name: 'Bieg 10 km', capacity: 1, taken: 1 })] }, NOW)
    assert.equal(withKodPlace(taken, 'c1').competitions[0].state, 'full')
  })
  it('freeLabel: the row a ?kod= link opened on its held place says it is the voucher\'s place, never „wolne 0”', () => {
    const model = eventPageModel({ ...RAW, competitions: [
      comp({ categoryId: 'c1', name: 'Bieg 10 km', capacity: 1, held: 1 }),
      comp({ categoryId: 'c2', name: 'Bieg 5 km', capacity: 50, taken: 10 }),
    ] }, NOW)
    const [held, other] = withKodPlace(model, 'c1').competitions
    assert.equal(held.kodPlace, true)
    assert.equal(freeLabel(held), KOD_PLACE_LABEL)
    assert.equal(freeLabel(held, { total: true }), KOD_PLACE_LABEL)
    assert.equal(KOD_PLACE_LABEL, 'Miejsce z vouchera')
    assert.equal(other.kodPlace, undefined)
    assert.equal(freeLabel(other), 'wolne 40')
    assert.equal(freeLabel(other, { total: true }), 'wolne 40 / 50')
    // Without the code the held-full row still reads „wolne 0”; no limit, no label.
    assert.equal(freeLabel(model.competitions[0]), 'wolne 0')
    assert.equal(freeLabel({ free: null, capacity: null }), null)
  })
  it('kodOpensPlace: the form opens a held place only for a code check-voucher accepted as holding it', () => {
    const row = { categoryId: 'c1', kind: 'individual', state: 'full', capacity: 1, taken: 0, held: 1 }
    assert.equal(kodOpensPlace(row, { state: 'ok', holdsPlace: true }), true)
    assert.equal(kodOpensPlace(row, { state: 'ok', holdsPlace: false }), false)
    assert.equal(kodOpensPlace(row, { state: 'idle', holdsPlace: true }), false)
    assert.equal(kodOpensPlace(row, null), false)
    assert.equal(kodOpensPlace({ ...row, taken: 1, held: 0 }, { state: 'ok', holdsPlace: true }), false)
  })
  it('kodPlace: the competition when the code holds its place there or the check could not run (429); a refusal or holdsPlace false opens nothing', async () => {
    const answer = (r) => async () => r
    assert.equal(await kodPlace('a', answer({ state: 'ok', holdsPlace: true })), 'a')
    assert.equal(await kodPlace('a', answer({ state: 'unchecked', note: 'Za dużo prób.' })), 'a')
    assert.equal(await kodPlace('a', answer({ state: 'ok', holdsPlace: false })), null)
    assert.equal(await kodPlace('a', answer({ state: 'error', error: 'Nieprawidłowy kod.' })), null)
    let asked = 0
    assert.equal(await kodPlace(null, async () => { asked++; return { state: 'ok', holdsPlace: true } }), null)
    assert.equal(asked, 0, 'no competition, nothing asked')
  })
  it('withKodPlace never opens a competition its entries fill, even when the check could not run', () => {
    const model = eventPageModel({ ...RAW, competitions: [
      comp({ categoryId: 'c1', name: 'Bieg 10 km', capacity: 1, held: 1 }),
      comp({ categoryId: 'c3', name: 'Bieg 21 km', capacity: 1, taken: 1 }),
    ] }, NOW)
    assert.deepEqual(model.competitions.map((c) => c.state), ['full', 'full'])
    assert.deepEqual(withKodPlace(model, 'c1').competitions.map((c) => c.state), ['open', 'full'])
    assert.deepEqual(withKodPlace(model, 'c3').competitions.map((c) => c.state), ['full', 'full'])
  })
  it('kodOpensPlace: a code check-voucher could not check (429: unverified) opens the held-full competition for card 1; a genuinely full one never', () => {
    const row = { categoryId: 'c1', kind: 'individual', state: 'full', capacity: 1, taken: 0, held: 1 }
    const draft = newDraft('c1', { voucherCode: 'NBK-AB2C-D3EF' })
    const key = draft.cards[0].key
    const throttled = setCardVoucher(draft, key, { state: 'idle', unverified: true }).cards[0].voucher
    assert.equal(kodOpensPlace(row, throttled), true)
    assert.equal(kodOpensPlace({ ...row, taken: 1, held: 0 }, throttled), false, 'taken >= capacity never opens')
    assert.equal(kodOpensPlace({ ...row, state: 'full', capacity: 2, taken: 2, held: 1 }, throttled), false)
    assert.equal(kodOpensPlace(row, { ...throttled, code: '  ' }), false, 'no code, nothing to decide')
    // A new code is unchecked again: the throttled mark goes with the old one.
    assert.equal(kodOpensPlace(row, setCardVoucher(setCardVoucher(draft, key, { state: 'idle', unverified: true }), key, { code: 'NBK-ZZZZ-ZZZZ' }).cards[0].voucher), false)
    // A later check that answers decides: refused or holding no place there closes it again.
    assert.equal(kodOpensPlace(row, { ...throttled, state: 'error' }), false)
    assert.equal(kodOpensPlace(row, { ...throttled, state: 'ok', holdsPlace: false }), false)
  })
  it('forgetKod drops the tab\'s code after a registration took it; storage off never throws', () => {
    const map = new Map()
    globalThis.window = { sessionStorage: { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) } }
    try {
      const K = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
      storeKod('niebokros-2027', 'NBK-AB2C-D3EF', K)
      assert.equal(readStoredKod('niebokros-2027'), 'NBK-AB2C-D3EF')
      assert.equal(readStoredKodCategory('niebokros-2027'), K, 'the link\'s k is kept with its code')
      // A link without k (typed by hand) replaces the code and drops the k kept before.
      storeKod('niebokros-2027', 'NBK-ZZZZ-ZZZZ')
      assert.equal(readStoredKodCategory('niebokros-2027'), null)
      storeKod('niebokros-2027', 'NBK-AB2C-D3EF', K)
      forgetKod('niebokros-2027')
      assert.equal(readStoredKod('niebokros-2027'), null)
      assert.equal(readStoredKodCategory('niebokros-2027'), null)
      map.set('leszy:kod-k:niebokros-2027', 'not-a-uuid')
      assert.equal(readStoredKodCategory('niebokros-2027'), null)
      globalThis.window = {}
      forgetKod('niebokros-2027')
    } finally {
      delete globalThis.window
    }
  })
  it('storedKodFor pre-fills only the form of the competition the tab\'s code belongs to (its k); no k, nothing', () => {
    const map = new Map()
    globalThis.window = { sessionStorage: { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) } }
    try {
      const K = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
      const OTHER = '1e7f2d4f-8b3c-4d2e-8f9a-23456789abcd'
      assert.equal(storedKodFor('niebokros-2027', K), null, 'no code kept')
      storeKod('niebokros-2027', 'NBK-AB2C-D3EF', K)
      assert.equal(storedKodFor('niebokros-2027', K), 'NBK-AB2C-D3EF', 'the voucher\'s own competition')
      assert.equal(storedKodFor('niebokros-2027', OTHER), null, 'another competition\'s form stays empty')
      storeKod('niebokros-2027', 'NBK-ZZZZ-ZZZZ')
      assert.equal(storedKodFor('niebokros-2027', K), null, 'a code kept without k pre-fills no form')
      globalThis.window = {}
      assert.equal(storedKodFor('niebokros-2027', K), null, 'storage off')
    } finally {
      delete globalThis.window
    }
  })
  it('storeKod says whether the tab kept the code: true when read back, false with storage off or refusing', () => {
    const map = new Map()
    globalThis.window = { sessionStorage: { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) } }
    try {
      assert.equal(storeKod('niebokros-2027', 'NBK-AB2C-D3EF'), true)
      globalThis.window = { sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } }
      assert.equal(storeKod('niebokros-2027', 'NBK-AB2C-D3EF'), false, 'a store that keeps nothing')
      globalThis.window = { sessionStorage: { getItem: () => null, setItem: () => { throw new Error('QuotaExceeded') }, removeItem: () => {} } }
      assert.equal(storeKod('niebokros-2027', 'NBK-AB2C-D3EF'), false, 'a store that throws')
      globalThis.window = {}
      assert.equal(storeKod('niebokros-2027', 'NBK-AB2C-D3EF'), false, 'no storage')
    } finally {
      delete globalThis.window
    }
  })
  it('searchWithoutKod drops kod and k and keeps every other parameter in order', () => {
    const K = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
    assert.equal(searchWithoutKod(`?kod=NBK-7Q4M-X2&k=${K}`), '')
    assert.equal(searchWithoutKod(`?utm_source=qr&kod=NBK-7Q4M-X2&z=1&k=${K}`), '?utm_source=qr&z=1')
    assert.equal(searchWithoutKod('?z=1'), '?z=1')
    assert.equal(searchWithoutKod(''), '')
    assert.equal(searchWithoutKod(undefined), '')
  })
  it('dropKodFromAddress replaces the address without kod and k, keeping the path, the other parameters, the hash and the router state', () => {
    const calls = []
    const state = { usr: null, key: 'abc', idx: 3 }
    const at = (search) => ({
      location: { pathname: '/events/niebokros-2027', search, hash: '#zapisy' },
      history: { state, replaceState: (...a) => calls.push(a) },
    })
    try {
      globalThis.window = at('?kod=NBK-7Q4M-X2&k=0d6f1c3e-7a2b-4c1d-9e8f-123456789abc&z=1')
      dropKodFromAddress()
      assert.deepEqual(calls, [[state, '', '/events/niebokros-2027?z=1#zapisy']])
      // Nothing to drop: no history entry is touched.
      globalThis.window = at('?z=1')
      dropKodFromAddress()
      assert.equal(calls.length, 1)
      globalThis.window = {}
      dropKodFromAddress()
    } finally {
      delete globalThis.window
    }
  })
  it('newDraft pre-fills the first card’s code', () => {
    const d = newDraft('c1', { voucherCode: 'NBK-7Q4M-X2' })
    assert.equal(d.cards[0].voucher.code, 'NBK-7Q4M-X2')
    assert.equal(d.cards[0].voucher.state, 'idle')
    assert.equal(newDraft('c1').cards[0].voucher.code, '')
  })
})

describe('the order request and its refusals', () => {
  it('the body create-voucher-order takes', () => {
    const body = voucherOrderBody({
      slug: 'niebokros-2027', categoryId: 'c1', occasion: 'urodziny', dedication: '  Sto lat! ', from: '',
      buyer: { firstName: 'Ola', lastName: 'Leśna', email: 'Ola@Example.com ' }, price: 9900,
      validUntil: '2027-02-10T23:00:00.000Z', code: null,
    })
    assert.deepEqual(body, {
      slug: 'niebokros-2027', categoryId: 'c1', occasion: 'urodziny', dedication: 'Sto lat!', from: null,
      buyer: { firstName: 'Ola', lastName: 'Leśna', email: 'ola@example.com' },
      serviceRegulamin: true, forfeit: true, displayedTotal: 9900, shownValidUntil: '2027-02-10T23:00:00.000Z',
    })
    assert.equal(voucherOrderBody({ slug: 's', categoryId: 'c', occasion: 'prezent', buyer: {}, price: 1, code: '123456' }).code, '123456')
  })

  const err = (o) => Object.assign(new Error(o.message ?? ''), o)
  it('every server refusal is shown with its own Polish message', () => {
    assert.deepEqual(voucherFailure(err({ status: 409, code: 'full', message: 'Brak wolnych miejsc' })),
      { step: 'form', message: 'Brak wolnych miejsc', fields: {} })
    assert.deepEqual(voucherFailure(err({ status: 422, code: 'fields', message: 'Popraw zaznaczone pola.', fields: { dedication: 'Najwyżej 120 znaków.' } })),
      { step: 'form', message: 'Popraw zaznaczone pola.', fields: { dedication: 'Najwyżej 120 znaków.' } })
    assert.deepEqual(voucherFailure(err({ status: 409, code: 'price_changed', message: 'Cena się zmieniła. Sprawdź podsumowanie.', total: 12000 })),
      { step: 'form', message: 'Cena się zmieniła. Sprawdź podsumowanie.', fields: {}, price: 12000 })
    assert.deepEqual(voucherFailure(err({ status: 401, code: 'code_required', message: 'Wpisz kod wysłany na adres e-mail.' })),
      { step: 'code', message: 'Wpisz kod wysłany na adres e-mail.', fields: {} })
    assert.deepEqual(voucherFailure(err({ status: 403, code: 'email_retired', message: 'X' })),
      { step: 'form', message: 'X', fields: { email: 'X' } })
    assert.equal(voucherFailure(err({ status: 404, message: 'Not found' })).message, 'Nie znaleźliśmy tej konkurencji. Odśwież stronę.')
    assert.equal(voucherFailure(err({ status: undefined, message: 'Failed to fetch' })).message, 'Nie udało się połączyć. Spróbuj ponownie.')
  })
  it('valid_until_changed carries the server\'s date for a new tick', () => {
    const f = voucherFailure(err({ status: 409, code: 'valid_until_changed', message: 'Data ważności vouchera zmieniła się na 11.02.2027. Zaznacz ją ponownie.', validUntil: '2027-02-11T23:00:00.000Z' }))
    assert.deepEqual(f, { step: 'form', message: 'Data ważności vouchera zmieniła się na 11.02.2027. Zaznacz ją ponownie.', fields: {}, validUntil: '2027-02-11T23:00:00.000Z' })
  })

  it('a wrong code stays on the code step', () => {
    assert.deepEqual(voucherFailure(err({ status: 401, message: 'Nieprawidłowy kod.' }), { onCode: true }),
      { step: 'code', message: 'Nieprawidłowy kod.', fields: {} })
    // The code opened the session, then the sale refused: back to the form.
    assert.equal(voucherFailure(err({ status: 409, code: 'full', message: 'Brak wolnych miejsc' }), { onCode: true }).step, 'form')
  })
})

describe('giftVoucherViewModel (the order page, Task 12)', () => {
  const order = (status, over = {}) => ({
    kind: 'voucher', status: 'paid', total: 9900,
    voucher: {
      code: 'NBK-AB2C-D3EF', status, validUntil: '2027-02-10T23:00:00.000Z', competition: 'Bieg 10 km',
      occasion: 'urodziny', dedication: 'Sto lat!', from: 'Tata',
      event: { name: 'Niebokros 2027', slug: 'niebokros-2027', eventDate: '2027-04-10', place: 'Niebo' },
      ...over,
    },
  })

  it('an active voucher: code, „Ważny do”, the competition, the gift texts, editable', () => {
    assert.deepEqual(giftVoucherViewModel(order('aktywny')), {
      code: 'NBK-AB2C-D3EF', status: 'aktywny', statusLabel: 'Aktywny', validUntilLabel: '10.02.2027',
      competition: 'Bieg 10 km', occasion: 'urodziny', occasionLabel: 'Urodziny', dedication: 'Sto lat!', from: 'Tata',
      eventName: 'Niebokros 2027', eventSlug: 'niebokros-2027', inUse: false, refundPending: false, editable: true,
      howTo: 'Kod wpisuje się w formularzu zapisu, w polu „Kod rabatowy”. Niewykorzystany wygasa bez zwrotu.',
      signUpHref: null,
    })
  })

  it('GV-KID1 a kids competition\'s voucher: the how-to also fits a guardian signing up a child', () => {
    const K = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
    assert.equal(giftVoucherViewModel(order('aktywny', { categoryId: K, isKids: true, competition: 'Bieg dzieci' })).howTo,
      'Osoba, której podarujesz voucher, otwiera link poniżej albo kod QR z PDF-u i zapisuje się albo zapisuje dziecko bez opłaty startowej. '
      + 'Kod można też wpisać w formularzu zapisu, w polu „Kod rabatowy”. Niewykorzystany wygasa bez zwrotu.')
  })

  it('the how-to names the voucher link when there is one, and the code still typed by hand', () => {
    const K = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
    assert.equal(giftVoucherViewModel(order('aktywny', { categoryId: K })).howTo,
      'Osoba, której podarujesz voucher, otwiera link poniżej albo kod QR z PDF-u i zapisuje się bez opłaty startowej. '
      + 'Kod można też wpisać w formularzu zapisu, w polu „Kod rabatowy”. Niewykorzystany wygasa bez zwrotu.')
    assert.equal(GIFT_LINK_LABEL, 'Link do zapisu z voucherem (kod wpisany)')
  })

  it('a code free to use links to its competition\'s form with the code (the voucher link, same-site path)', () => {
    const K = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
    assert.equal(giftVoucherViewModel(order('aktywny', { categoryId: K })).signUpHref, `/events/niebokros-2027?kod=NBK-AB2C-D3EF&k=${K}`)
    for (const over of [{ inUse: true }, { refundPending: true }]) {
      assert.equal(giftVoucherViewModel(order('aktywny', { categoryId: K, ...over })).signUpHref, null)
    }
    assert.equal(giftVoucherViewModel(order('wykorzystany', { categoryId: K })).signUpHref, null)
  })

  it('an active voucher whose code an unpaid entry has taken: still „aktywny”, in use, not editable', () => {
    const m = giftVoucherViewModel(order('aktywny', { inUse: true }))
    assert.deepEqual([m.status, m.inUse, m.editable], ['aktywny', true, false])
    // No „Kod wpisuje się w formularzu zapisu…” for a code an entry is already using.
    assert.equal(m.howTo, null)
  })

  it('an active voucher whose refund is reserved: refund pending, not editable, not „in use”', () => {
    const m = giftVoucherViewModel(order('aktywny', { refundPending: true }))
    assert.deepEqual([m.status, m.inUse, m.refundPending, m.editable, m.howTo], ['aktywny', false, true, false, null])
  })

  it('a used, expired or refunded voucher is not editable', () => {
    for (const [status, label] of [['wykorzystany', 'Wykorzystany'], ['wygasły', 'Wygasły'], ['zwrócony', 'Zwrócony']]) {
      const m = giftVoucherViewModel(order(status))
      assert.equal(m.editable, false, status)
      assert.equal(m.statusLabel, label)
    }
  })

  it('no voucher (not paid yet, or refunded instead of issued) → null', () => {
    assert.equal(giftVoucherViewModel({ kind: 'voucher', status: 'pending', voucher: null }), null)
    assert.equal(giftVoucherViewModel(null), null)
  })

  it('an ended voucher order offers buying again only while the event sells vouchers', () => {
    const now = new Date('2027-01-11T22:30:00Z')
    const opts = { from: '2020-01-01T00:00:00+01:00', moneyLive: true }
    assert.equal(voucherSaleOpen(RAW, now, opts), true)
    assert.equal(voucherSaleOpen({ ...RAW, giftVouchers: { enabled: false, days: 30 } }, now, opts), false)
    assert.equal(voucherSaleOpen(RAW, new Date('2027-03-28T12:00:00Z'), opts), false, 'under 7 days before the close')
    assert.equal(voucherSaleOpen(null, now, opts), false)
  })

  it('the edit body trims and sends null for an empty text', () => {
    assert.deepEqual(giftTextBody('o1', { occasion: 'swieta', dedication: '  Wesołych ', from: '' }),
      { orderId: 'o1', occasion: 'swieta', dedication: 'Wesołych', from: null })
  })
})

describe('a voucher link with its competition (?kod=…&k=<categoryId>)', () => {
  const K = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
  const c = (categoryId, over = {}) => ({ categoryId, kind: 'individual', state: 'open', capacity: 10, taken: 0, held: 0, ...over })
  it('reads k only next to a code', () => {
    assert.equal(kodCategoryFromSearch(`?kod=NBK-7Q4M-X2&k=${K}`), K)
    assert.equal(kodCategoryFromSearch(`?k=${K}`), null)
    assert.equal(kodCategoryFromSearch('?kod=NBK-7Q4M-X2&k=nope'), null)
  })
  it('goes to k\'s form when it is open, even with several open competitions', () => {
    assert.equal(kodLinkTarget([c('a'), c(K)], K, null), K)
  })
  it('stays on RA1 when k is unknown (hidden), closed, full or a team: never guesses another competition', () => {
    assert.equal(kodLinkTarget([c('a')], K, null), null)
    assert.equal(kodLinkTarget([c('a'), c(K, { state: 'closed' })], K, null), null)
    assert.equal(kodLinkTarget([c('a'), c(K, { state: 'full', capacity: 1, taken: 1 })], K, null), null)
    assert.equal(kodLinkTarget([c(K, { kind: 'team' })], K, null), null)
  })
  it('a held-full k opens once check-voucher said the code holds it (or could not answer)', () => {
    const held = c(K, { state: 'full', capacity: 1, taken: 0, held: 1 })
    assert.equal(kodLinkTarget([c('a'), held], K, null), null)
    assert.equal(kodLinkTarget([c('a'), held], K, K), K)
    // Full by confirmed entries: never opened, whatever the check said.
    assert.equal(kodLinkTarget([c(K, { state: 'full', capacity: 1, taken: 1, held: 0 })], K, K), null)
  })
  it('without k (a hand-typed ?kod=) RA1 opens nothing and asks nothing, even with one open competition', () => {
    const held = (id) => c(id, { state: 'full', capacity: 1, taken: 0, held: 1 })
    assert.equal(kodLinkTarget([c('a'), c('t', { kind: 'team' })], null, null), null)
    assert.equal(kodLinkTarget([held('a')], null, 'a'), null)
    assert.equal(kodCandidate([held('a'), held('b')], null), null)
  })
  it('kodCandidate: only k is asked about, and only when the page lists it held-full', () => {
    const held = (id) => c(id, { state: 'full', capacity: 1, taken: 0, held: 1 })
    assert.equal(kodCandidate([held('a'), held(K)], K), K)
    assert.equal(kodCandidate([held('a'), c(K)], K), null)
    // A k the page does not list asks about nothing: RA1 with the strip, no check of other competitions.
    assert.equal(kodCandidate([held('a'), held('b')], K), null)
  })
})

describe('GiftVoucherEnded', () => {
  it('GV-P4b has its own text for every reason an unpaid voucher order is dropped (no generic fallback)', async () => {
    const { readFile } = await import('node:fs/promises')
    const src = await readFile(new URL('../../src/lib/giftVoucherPage.js', import.meta.url), 'utf8')
    const block = src.slice(src.indexOf('const ENDED_TEXT = {'), src.indexOf('}', src.indexOf('const ENDED_TEXT = {')))
    for (const reason of ['buyer_cancelled', 'full', 'unavailable', 'closed', 'close_moved', 'gift_expired']) {
      assert.match(block, new RegExp(`\\n  ${reason}: '`), reason)
    }
  })
})

describe('giftVoucherEndedText (an ended voucher order)', () => {
  it('a buyer-cancelled order whose payment came late says the payment comes back in full', () => {
    assert.equal(giftVoucherEndedText({ status: 'cancelled', cancelledReason: 'buyer_cancelled', lateRefund: true }),
      'Anulowano zamówienie vouchera na Twoją prośbę. Voucher nie został wystawiony. Wpłata dotarła po anulowaniu; zwracamy ją w całości.')
    assert.equal(giftVoucherEndedText({ status: 'cancelled', cancelledReason: 'buyer_cancelled', lateRefund: false }),
      'Anulowano zamówienie vouchera na Twoją prośbę. Voucher nie został wystawiony.')
    assert.equal(giftVoucherEndedText({ status: 'cancelled', cancelledReason: 'full', lateRefund: true }),
      'Zanim Twoja wpłata dotarła, zabrakło wolnych miejsc. Voucher nie został wystawiony, zwracamy całą wpłatę.')
    assert.equal(giftVoucherEndedText({ status: 'expired', lateRefund: false }), 'Nie dostaliśmy wpłaty za voucher w terminie. Voucher nie został wystawiony.')
  })
})

describe('the voucher link into a kids competition (GV-KID2)', () => {
  const K = 'kids-cat'
  it('opens with the guardian as card 1 („Nie startuję”) and the code on the child card, the first person registered', () => {
    const d = newDraft(K, { voucherCode: 'NBK-AB2C-D3EF', kids: true })
    assert.equal(d.notRunning, true)
    assert.equal(d.cards.length, 2)
    assert.equal(d.cards[0].voucher.code, '')
    assert.equal(d.cards[1].categoryId, K)
    assert.equal(d.cards[1].voucher.code, 'NBK-AB2C-D3EF')
    assert.equal(kodCardOf(d).key, d.cards[1].key)
  })
  it('an adult competition keeps the code on card 1', () => {
    const d = newDraft('c1', { voucherCode: 'NBK-AB2C-D3EF' })
    assert.equal(d.notRunning, false)
    assert.equal(kodCardOf(d).key, d.cards[0].key)
    const plain = newDraft('c1')
    assert.equal(kodCardOf(plain).key, plain.cards[0].key)
  })
  it('the code follows „Nie startuję”: to the child card when ticked, back to card 1 when unticked with that card still empty', () => {
    const adult = newDraft('c1', { voucherCode: 'NBK-AB2C-D3EF' })
    const on = setNotRunning(adult, true)
    assert.equal(on.cards[0].voucher.code, '')
    assert.equal(on.cards[1].voucher.code, 'NBK-AB2C-D3EF')
    assert.equal(kodCardOf(on).key, on.cards[1].key)
    const kids = newDraft(K, { voucherCode: 'NBK-AB2C-D3EF', kids: true })
    const off = setNotRunning(kids, false)
    assert.equal(off.cards.length, 1)
    assert.equal(off.cards[0].voucher.code, 'NBK-AB2C-D3EF')
    assert.equal(kodCardOf(off).key, off.cards[0].key)
  })
  it('the request carries the code on the child\'s person (the guardian is the buyer)', () => {
    let d = newDraft(K, { voucherCode: 'NBK-AB2C-D3EF', kids: true })
    d = { ...d, cards: d.cards.map((c, i) => ({ ...c, person: i === 0
      ? { ...c.person, firstName: 'Ola', lastName: 'Leśna', email: 'ola@example.com' }
      : { ...c.person, firstName: 'Zosia', lastName: 'Leśna', birthDate: '2018-05-05', gender: 'K' }, guardianConsent: i === 1 })) }
    const body = toRequest(d, { consents: [], today: '2027-01-12' })
    assert.equal(body.people.length, 1)
    assert.equal(body.people[0].voucherCode, 'NBK-AB2C-D3EF')
    assert.equal(body.people[0].guardianConsent, true)
    assert.equal(body.buyer.email, 'ola@example.com')
  })
})
