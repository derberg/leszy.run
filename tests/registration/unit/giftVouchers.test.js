// Gift voucher („Voucher w prezencie”), Task 1: the rules shared by the edge functions, the browser and
// the SQL twins (giftValidUntil ↔ registration_gift_valid_until, validateGift ↔ invalid_gift; the
// parity test runs both).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  GIFT_DAYS_DEFAULT, GIFT_DAYS_MAX, GIFT_DAYS_MIN, GIFT_DEDICATION_MAX, GIFT_FORFEIT_VERSION, GIFT_FROM_MAX,
  GIFT_MIN_DAYS_LEFT, GIFT_OCCASION_LABELS, GIFT_OCCASIONS, GIFT_VOUCHERS_FROM,
  forfeitSentence, giftEligible, giftOffer, giftValidUntil, giftValidUntilLabel, validateGift,
  GIFT_BUYER_NAME_MAX, SERVICE_REGULAMIN_VERSION, VOUCHER_ORDER_REFUSALS, validateVoucherBuyer, voucherSaleGate,
  validUntilChangedMessage, GIFT_LINK_COMPETITION, giftVoucherLink, giftLinkCategory, maskGiftCode,
  isGiftCodeShape, GIFT_CODE_ALPHABET, GIFT_CODE_PREFIX_LETTERS, giftLinkHowTo, giftSignUp, giftRecipientNote,
} from '../../../supabase/functions/_shared/registration/giftVouchers.js'
import { ORDER_REFUSALS, PRICE_CHANGED } from '../../../supabase/functions/_shared/registration/registrationRequest.js'
import { POLICY_VERSION } from '../../../public/src/lib/policyVersion.js'
import { warsawDayStart } from '../../../supabase/functions/_shared/registration/dates.js'

test('the constants are the spec\'s values', () => {
  assert.deepEqual(GIFT_OCCASIONS, ['prezent', 'swieta', 'urodziny', 'walentynki'])
  assert.deepEqual(GIFT_OCCASION_LABELS, { prezent: 'Prezent', swieta: 'Święta', urodziny: 'Urodziny', walentynki: 'Walentynki' })
  assert.equal(GIFT_DEDICATION_MAX, 120)
  assert.equal(GIFT_FROM_MAX, 40)
  assert.deepEqual([GIFT_DAYS_MIN, GIFT_DAYS_MAX, GIFT_DAYS_DEFAULT, GIFT_MIN_DAYS_LEFT], [7, 90, 30, 7])
  assert.equal(GIFT_FORFEIT_VERSION, 'gift-voucher-forfeit-2026-12')
  assert.equal(typeof GIFT_VOUCHERS_FROM, 'string')
  assert.ok(Number.isFinite(Date.parse(GIFT_VOUCHERS_FROM)), 'an ISO date')
})

test('validateGift trims, maps empty to null and enforces the limits', () => {
  assert.deepEqual(validateGift({ occasion: 'swieta', dedication: '  Dla Ani  ', from: '' }).value,
    { occasion: 'swieta', dedication: 'Dla Ani', from: null })
  assert.deepEqual(validateGift({ occasion: 'prezent' }).value, { occasion: 'prezent', dedication: null, from: null })
  assert.deepEqual(validateGift({ occasion: 'urodziny', dedication: '   ', from: '  Ola ' }).value,
    { occasion: 'urodziny', dedication: null, from: 'Ola' })
  assert.ok(validateGift({ occasion: 'x' }).fields.occasion)
  assert.ok(validateGift({}).fields.occasion)
  assert.ok(validateGift({ occasion: 'prezent', dedication: 'ż'.repeat(121) }).fields.dedication)
  assert.equal(validateGift({ occasion: 'prezent', dedication: 'ż'.repeat(120) }).value.dedication.length, 120)
  // Counted in code points: 120 emoji (240 UTF-16 units) fit, 121 do not.
  assert.ok(validateGift({ occasion: 'prezent', dedication: '🎁'.repeat(120) }).value)
  assert.ok(validateGift({ occasion: 'prezent', dedication: '🎁'.repeat(121) }).fields.dedication)
  assert.ok(validateGift({ occasion: 'prezent', from: 'a'.repeat(40) }).value)
  assert.ok(validateGift({ occasion: 'prezent', from: 'a'.repeat(41) }).fields.from)
  assert.ok(validateGift({ occasion: 'prezent', from: 'a\nb' }).fields.from)
  assert.ok(validateGift({ occasion: 'prezent', dedication: 'a\r\nb' }).fields.dedication)
  assert.ok(validateGift({ occasion: 'prezent', dedication: 'a\u0007b' }).fields.dedication)
  assert.ok(validateGift({ occasion: 'prezent', dedication: 'a\u2028b' }).fields.dedication, 'a Unicode line separator')
  assert.ok(validateGift({ occasion: 'prezent', from: 5 }).fields.from)
  assert.ok(validateGift(null).fields.occasion)
})

test('giftValidUntil is the Warsaw midnight after paid + days, capped at closes', () => {
  const closes = new Date('2027-03-01T23:00:00Z') // Warsaw midnight 2 March
  // 2027-01-11T22:30Z = 11 Jan 23:30 Warsaw; + 30 days = 10 Feb 23:30 Warsaw → end of 10 Feb = 2027-02-10T23:00Z
  assert.equal(giftValidUntil({ paidAt: new Date('2027-01-11T22:30:00Z'), days: 30, closesAt: closes }).toISOString(), '2027-02-10T23:00:00.000Z')
  // one day earlier the Warsaw day is 9 Feb: 2027-01-10T22:30Z + 30 days → 2027-02-09T23:00Z
  assert.equal(giftValidUntil({ paidAt: new Date('2027-01-10T22:30:00Z'), days: 30, closesAt: closes }).toISOString(), '2027-02-09T23:00:00.000Z')
  // 23:30 UTC is already the next Warsaw day
  assert.equal(giftValidUntil({ paidAt: new Date('2027-01-11T23:30:00Z'), days: 30, closesAt: closes }).toISOString(), '2027-02-11T23:00:00.000Z')
  assert.equal(giftValidUntil({ paidAt: new Date('2027-02-20T10:00:00Z'), days: 30, closesAt: closes }).toISOString(), closes.toISOString())
  // across the spring DST change (28 Mar 2027): paid 2027-03-10T12:00Z + 30 days → end of 9 Apr Warsaw = 2027-04-09T22:00Z
  assert.equal(giftValidUntil({ paidAt: new Date('2027-03-10T12:00:00Z'), days: 30, closesAt: new Date('2027-06-01T22:00:00Z') }).toISOString(), '2027-04-09T22:00:00.000Z')
  // across the autumn change (31 Oct 2027): paid 2027-10-20T21:30Z (23:30 Warsaw, CEST) + 14 days → end of 3 Nov = 2027-11-03T23:00Z
  assert.equal(giftValidUntil({ paidAt: new Date('2027-10-20T21:30:00Z'), days: 14, closesAt: new Date('2027-12-01T23:00:00Z') }).toISOString(), '2027-11-03T23:00:00.000Z')
  assert.equal(giftValidUntilLabel(new Date('2027-02-10T23:00:00Z')), '10.02.2027')
  assert.equal(giftValidUntilLabel(new Date('2027-04-09T22:00:00Z')), '09.04.2027')
  assert.equal(forfeitSentence(new Date('2027-02-10T23:00:00Z')), 'Voucher ważny do 10.02.2027. Niewykorzystany wygasa bez zwrotu.')
})

const COMP = { categoryId: 'a', kind: 'individual', isKids: false, capacity: 10, taken: 2, held: 1, priceGrosze: 9900 }
const KIDS = { ...COMP, categoryId: 'k', isKids: true }
const TEAM = { ...COMP, categoryId: 't', kind: 'team' }
const FREE = { ...COMP, categoryId: 'f', priceGrosze: 0 }
const RAW = {
  giftVouchers: { enabled: true, days: 30 },
  opensAt: '2027-01-01T00:00:00Z',
  closesAt: '2027-03-01T23:00:00Z',
  competitions: [COMP, KIDS, TEAM, FREE],
}
const FROM = '2026-12-01T00:00:00+01:00'
const DAY = 86_400_000

test('giftEligible: an individual paid competition with a free place, a kids one too (owner 2026-12-21), never a team', () => {
  assert.equal(giftEligible(COMP), true)
  assert.equal(giftEligible(KIDS), true, 'GV-KID1 a kids competition sells a voucher')
  assert.equal(giftEligible({ ...KIDS, taken: 9, held: 1 }), false, 'a full kids competition does not')
  assert.equal(giftEligible({ ...KIDS, priceGrosze: 0 }), false, 'nor a free one')
  assert.equal(giftEligible({ ...TEAM, isKids: true }), false, 'a team never, kids or not')
  for (const c of [TEAM, FREE, { ...COMP, priceGrosze: null }, { ...COMP, taken: 9, held: 1 }, { ...COMP, taken: 11, held: 0 }]) {
    assert.equal(giftEligible(c), false, JSON.stringify(c))
  }
  assert.equal(giftEligible({ ...COMP, held: undefined, taken: 9 }), true, 'a raw without held counts none')
  assert.equal(giftEligible({ ...COMP, capacity: 3, taken: 2, held: 1 }), false, 'GV-K the last free place is held')
})

test('giftOffer needs the start date, enabled, an open window, 7 days left and an eligible competition', () => {
  const at = (iso) => new Date(iso)
  const notYet = giftOffer(RAW, new Date(Date.parse(FROM) - 1), FROM)
  assert.equal(notYet.reason, 'not_yet')
  assert.equal(notYet.open, false)
  assert.deepEqual(notYet.competitions, [])
  // not_yet comes first, even with everything else off
  assert.equal(giftOffer({ ...RAW, giftVouchers: { enabled: false, days: 30 } }, new Date(Date.parse(FROM) - 1), FROM).reason, 'not_yet')
  assert.equal(giftOffer({ ...RAW, giftVouchers: { enabled: false, days: 30 } }, at('2027-02-01T10:00:00Z'), FROM).reason, 'off')
  assert.equal(giftOffer({ ...RAW, giftVouchers: undefined }, at('2027-02-01T10:00:00Z'), FROM).reason, 'off')
  assert.equal(giftOffer(RAW, at('2026-12-15T10:00:00Z'), FROM).reason, 'closed')
  assert.equal(giftOffer(RAW, at('2027-03-01T23:00:00Z'), FROM).reason, 'closed')
  const closes = Date.parse(RAW.closesAt)
  const tooLate = giftOffer(RAW, new Date(closes - (7 * DAY - 3_600_000)), FROM)
  assert.equal(tooLate.reason, 'too_late')
  assert.equal(tooLate.open, false)
  // exactly seven days left is still open
  assert.equal(giftOffer(RAW, new Date(closes - 7 * DAY), FROM).open, true)
  const full = giftOffer({ ...RAW, competitions: [{ ...COMP, taken: 9, held: 1 }, { ...KIDS, taken: 10, held: 0 }, TEAM, FREE] }, at('2027-02-01T10:00:00Z'), FROM)
  assert.equal(full.reason, 'full')
  assert.equal(full.open, false)
  const open = giftOffer(RAW, at('2027-02-01T10:00:00Z'), FROM)
  assert.deepEqual(open, { open: true, reason: null, competitions: [COMP, KIDS] })
  // The default start date is GIFT_VOUCHERS_FROM.
  assert.equal(giftOffer(RAW, new Date(Date.parse(GIFT_VOUCHERS_FROM) - 1)).reason, 'not_yet')
})

// ---------------------------------------------------------------- Task 2: buying

test('voucherSaleGate: the kill switch first, then the start date (an unparsable one fails closed)', () => {
  const from = '2027-01-04T00:00:00+01:00'
  const before = new Date('2027-01-03T22:59:59Z')
  const at = new Date('2027-01-03T23:00:00Z')
  assert.equal(voucherSaleGate({ moneyLive: false, now: at, from }), 'payments')
  assert.equal(voucherSaleGate({ moneyLive: false, now: before, from }), 'payments')
  assert.equal(voucherSaleGate({ moneyLive: true, now: before, from }), 'not_yet')
  assert.equal(voucherSaleGate({ moneyLive: true, now: at, from }), null)
  assert.equal(voucherSaleGate({ moneyLive: true, now: at, from: 'jutro' }), 'not_yet')
  assert.equal(voucherSaleGate({ moneyLive: true, now: new Date() }), Date.now() < Date.parse(GIFT_VOUCHERS_FROM) ? 'not_yet' : null)
})

test('validateVoucherBuyer: names 1..80 after trimming, one line, and the one e-mail rule', () => {
  assert.deepEqual(validateVoucherBuyer({ firstName: ' Ola ', lastName: 'Leśna', email: ' Ola@Example.PL ' }),
    { value: { firstName: 'Ola', lastName: 'Leśna', email: 'ola@example.pl' } })
  assert.equal(GIFT_BUYER_NAME_MAX, 80)
  assert.ok(validateVoucherBuyer({ firstName: 'ż'.repeat(80), lastName: 'L', email: 'a@b.pl' }).value)
  const bad = validateVoucherBuyer({ firstName: '   ', lastName: 'ż'.repeat(81), email: 'x@gmail..com' })
  assert.deepEqual(Object.keys(bad.fields).sort(), ['email', 'firstName', 'lastName'])
  assert.ok(validateVoucherBuyer({ firstName: 'Ola\nX', lastName: 'L', email: 'a@b.pl' }).fields.firstName)
  assert.deepEqual(Object.keys(validateVoucherBuyer(null).fields).sort(), ['email', 'firstName', 'lastName'])
})

test('the voucher order refusals: the brief\'s words, no_price and price_changed as create-order', () => {
  assert.deepEqual(VOUCHER_ORDER_REFUSALS.not_yet, [409, 'Sprzedaż voucherów jeszcze się nie rozpoczęła.'])
  assert.deepEqual(VOUCHER_ORDER_REFUSALS.gift_vouchers_off, [409, 'Ten organizator nie sprzedaje voucherów.'])
  assert.deepEqual(VOUCHER_ORDER_REFUSALS.not_eligible, [409, 'Na tę konkurencję nie można kupić vouchera.'])
  assert.deepEqual(VOUCHER_ORDER_REFUSALS.closed, [409, 'Sprzedaż voucherów jest zamknięta.'])
  assert.deepEqual(VOUCHER_ORDER_REFUSALS.full, [409, 'Brak wolnych miejsc'])
  assert.deepEqual(VOUCHER_ORDER_REFUSALS.too_many_pending, [409, 'Masz już nieopłacone vouchery na te zawody.'])
  assert.deepEqual(VOUCHER_ORDER_REFUSALS.no_price, ORDER_REFUSALS.no_price)
  assert.deepEqual(VOUCHER_ORDER_REFUSALS.price_changed, [409, PRICE_CHANGED])
  assert.equal(VOUCHER_ORDER_REFUSALS.not_found[0], 404)
  assert.equal(VOUCHER_ORDER_REFUSALS.session_required[0], 401)
  assert.equal(VOUCHER_ORDER_REFUSALS.invalid_gift[0], 422)
  assert.equal(VOUCHER_ORDER_REFUSALS.invalid_buyer_email[0], 422)
})

test('SERVICE_REGULAMIN_VERSION is the regulamin\'s version: POLICY_VERSION', () => {
  assert.equal(SERVICE_REGULAMIN_VERSION, POLICY_VERSION)
})

// The regulamin's 14-day notice (§10): sales start at Warsaw midnight 14 days after the POLICY_VERSION
// bump that announced the gift voucher terms, the date §5 states.
test('GIFT_VOUCHERS_FROM is Warsaw midnight of POLICY_VERSION + 14 days', () => {
  const [y, m, d] = POLICY_VERSION.split('-').map(Number)
  const effective = new Date(Date.UTC(y, m - 1, d + 14)).toISOString().slice(0, 10)
  assert.ok(Number.isFinite(Date.parse(GIFT_VOUCHERS_FROM)), 'parses')
  assert.equal(new Date(GIFT_VOUCHERS_FROM).getTime(), warsawDayStart(effective).getTime())
  // The regulamin §5 states the same day.
  const months = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia']
  const [ey, em, ed] = effective.split('-').map(Number)
  const regulamin = readFileSync(new URL('../../../public/src/pages/Regulamin.jsx', import.meta.url), 'utf8')
  assert.ok(regulamin.includes(`Ust. 6–12 obowiązują od ${ed} ${months[em - 1]} ${ey} r.`), 'Regulamin §5 names the effective day')
})

// Task 7: the organizer's warning while gift vouchers hold places.
test('giftVoucherWarnings: the Polish plural for 1, 3 and 7, the latest valid_until, one line per competition', async () => {
  const { giftVoucherWarnings } = await import('../../../supabase/functions/_shared/registration/giftVouchers.js')
  const until = '2027-02-10T23:00:00.000Z' // the Warsaw midnight after 10.02.2027
  const holds = (n) => [{ categoryId: 'a', name: 'Bieg 9 km', active: n, validUntil: until }]
  const date = [{ field: 'basics.event_date', label: 'Data zawodów', before: '1', after: '2' }]
  assert.deepEqual(giftVoucherWarnings(date, holds(1)).map((w) => w.text), ['Masz 1 niewykorzystany voucher prezentowy (ważne do 10.02.2027).'])
  assert.deepEqual(giftVoucherWarnings(date, holds(3)).map((w) => w.text), ['Masz 3 niewykorzystane vouchery prezentowe (ważne do 10.02.2027).'])
  assert.deepEqual(giftVoucherWarnings(date, holds(7)).map((w) => w.text), ['Masz 7 niewykorzystanych voucherów prezentowych (ważne do 10.02.2027).'])

  const two = [
    { categoryId: 'a', name: 'Bieg 9 km', active: 2, validUntil: until },
    { categoryId: 'b', name: 'Bieg 5 km', active: 3, validUntil: '2027-03-01T23:00:00.000Z' },
  ]
  // A date or close change concerns every competition: one line for the event, the sum and the latest date.
  assert.deepEqual(giftVoucherWarnings([{ field: 'basics.closes_at' }], two), [{
    categoryId: null, name: null, active: 5, validUntil: '2027-03-01T23:00:00.000Z',
    text: 'Masz 5 niewykorzystanych voucherów prezentowych (ważne do 01.03.2027).',
  }])
  // A limit change concerns its competition only.
  assert.deepEqual(giftVoucherWarnings([{ field: 'competitions.capacity', categoryId: 'a' }, { field: 'competitions.capacity', categoryId: 'c' }], two), [{
    categoryId: 'a', name: 'Bieg 9 km', active: 2, validUntil: until,
    text: 'Masz 2 niewykorzystane vouchery prezentowe (ważne do 10.02.2027).',
  }])
  assert.deepEqual(giftVoucherWarnings([{ field: 'basics.name' }], two), [])
  assert.deepEqual(giftVoucherWarnings(date, []), [])
  assert.deepEqual(giftVoucherWarnings(date, undefined), [])
})

test('giftVoucherHoldsOf: holding vouchers grouped per competition, the latest valid_until', async () => {
  const { giftVoucherHoldsOf } = await import('../../../supabase/functions/_shared/registration/giftVouchers.js')
  const rows = [
    { valid_until: '2027-02-10T23:00:00+00:00', voucher_competitions: [{ category_id: 'a' }] },
    { valid_until: '2027-02-12T23:00:00+00:00', voucher_competitions: [{ category_id: 'a' }] },
    { valid_until: '2027-01-01T23:00:00+00:00', voucher_competitions: [{ category_id: 'b' }] },
  ]
  assert.deepEqual(giftVoucherHoldsOf(rows, [{ category_id: 'a', name: 'A' }, { category_id: 'b', name: 'B' }]), [
    { categoryId: 'a', name: 'A', active: 2, validUntil: '2027-02-12T23:00:00.000Z' },
    { categoryId: 'b', name: 'B', active: 1, validUntil: '2027-01-01T23:00:00.000Z' },
  ])
  assert.deepEqual(giftVoucherHoldsOf([], []), [])
})

test('noticeReachesBuyers: the date or the place, never only a start time', async () => {
  const { noticeReachesBuyers } = await import('../../../supabase/functions/_shared/registration/giftVouchers.js')
  for (const f of ['basics.event_date', 'basics.town_label', 'basics.place_details', 'basics.lat', 'basics.lng']) {
    assert.equal(noticeReachesBuyers([{ field: f }]), true, f)
  }
  assert.equal(noticeReachesBuyers([{ field: 'basics.first_start_time' }, { field: 'competitions.start_time', categoryId: 'a' }]), false)
  assert.equal(noticeReachesBuyers([]), false)
})

test('voucherWindowLockedMessage names the last valid day', async () => {
  const { voucherWindowLockedMessage } = await import('../../../supabase/functions/_shared/registration/giftVouchers.js')
  assert.equal(voucherWindowLockedMessage('2027-02-10T23:00:00+00:00'),
    'Nie można skrócić zapisów: niewykorzystane vouchery prezentowe są ważne do 10.02.2027.')
})

test('validUntilChangedMessage words the 409 with the last valid Warsaw day', () => {
  assert.equal(validUntilChangedMessage('2027-02-10T23:00:00.000Z'), 'Data ważności vouchera zmieniła się na 10.02.2027. Zaznacz ją ponownie.')
})

test('giftVoucherLink: the event page with the code and the voucher\'s competition (one format for e-mail, PDF, order page)', () => {
  const cat = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
  assert.equal(GIFT_LINK_COMPETITION, 'k')
  assert.equal(giftVoucherLink('https://www.leszy.run', 'bieg-losia', 'BLS-7Q4M-X2PA', cat),
    `https://www.leszy.run/events/bieg-losia?kod=BLS-7Q4M-X2PA&k=${cat}`)
  assert.equal(giftVoucherLink('', 'bieg-losia', 'BLS-7Q4M-X2PA', cat), `/events/bieg-losia?kod=BLS-7Q4M-X2PA&k=${cat}`)
  // A code without its competition is a caller's bug: every voucher has one (orders' CHECK), so no link lacks `k`.
  assert.throws(() => giftVoucherLink('https://www.leszy.run', 'bieg-losia', 'BLS-7Q4M-X2PA', null), /needs its competition/)
  assert.throws(() => giftVoucherLink('', 'bieg-losia', 'BLS-7Q4M-X2PA', ''), /needs its competition/)
  // No slug: the site; no code: the event page.
  assert.equal(giftVoucherLink('https://www.leszy.run', null, 'BLS-7Q4M-X2PA', cat), 'https://www.leszy.run')
  assert.equal(giftVoucherLink('https://www.leszy.run', 'bieg-losia', null, cat), 'https://www.leszy.run/events/bieg-losia')
  assert.equal(giftVoucherLink('https://www.leszy.run', 'bieg-losia', null), 'https://www.leszy.run/events/bieg-losia')
})

test('giftLinkCategory reads `k` only as a competition id (a UUID), lower-cased', () => {
  const cat = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
  assert.equal(giftLinkCategory(`?kod=BLS-7Q4M-X2PA&k=${cat}`), cat)
  assert.equal(giftLinkCategory(`?kod=BLS-7Q4M-X2PA&k=${cat.toUpperCase()}`), cat)
  assert.equal(giftLinkCategory('?kod=BLS-7Q4M-X2PA'), null)
  assert.equal(giftLinkCategory('?kod=BLS-7Q4M-X2PA&k=c1'), null)
  assert.equal(giftLinkCategory('?k=<script>'), null)
  assert.equal(giftLinkCategory(undefined), null)
})

// Owner decision 2026-12-21: the organizer never sees a gift voucher's full code (they could redeem a
// buyer's voucher before the recipient). The prefix and the last 2 characters stay: 6 of the 8 random
// symbols (30 bits) are hidden (dual review).
test('maskGiftCode keeps the prefix and the last 2 characters of PRE-XXXX-XXXX, the rest as bullets', () => {
  assert.equal(maskGiftCode('NBK-7QHD-W9RM'), 'NBK-••••-••RM')
  assert.equal(maskGiftCode('XXX-AAAA-2345'), 'XXX-••••-••45')
  // Not the gift format: everything but the last 2 characters hidden, dashes kept.
  assert.equal(maskGiftCode('AB-CD-EFG-HIJ'), 'AB-••-•••-•IJ')
  assert.equal(maskGiftCode('ABCDEFGH'), '••••••GH')
  assert.equal(maskGiftCode('A-B'), '•-•')
  assert.equal(maskGiftCode('AB'), '••')
  assert.equal(maskGiftCode(null), null)
  assert.equal(maskGiftCode(''), '')
  for (const shown of ['7QHD', 'W9', 'QHDW']) assert.ok(!maskGiftCode('NBK-7QHD-W9RM').includes(shown), shown)
})

// registration_gift_code: three of its consonants (X pads), then two groups of four CODE_ALPHABET symbols.
// An organizer's own code of that shape is refused (no code_taken oracle on a masked gift code).
test('isGiftCodeShape is exactly registration_gift_code\'s format, read from the SQL function', () => {
  for (const c of ['NBK-7QHD-W9RM', 'XXX-AAAA-2345', 'nbk-7qhd-w9rm', 'ZZZ-9999-ABCD']) assert.equal(isGiftCodeShape(c), true, c)
  for (const c of ['NBK-7QHD-W9R', 'NBK-7QHD-W9RMX', 'NAK-7QHD-W9RM', 'NBK-7QH0-W9RM', 'NBK-7QHI-W9RM', 'NBK-1QHD-W9RM',
    'NBKX-7QHD-W9RM', 'NBK7QHDW9RM', 'NBK-7QHDW9RM', 'LATO2027', '', null]) assert.equal(isGiftCodeShape(c), false, String(c))
  // The SQL function's alphabets are the ones the pattern is built from.
  const sql = readFileSync(new URL('../../../supabase/migrations/20261221120000_gift_voucher_confirm.sql', import.meta.url), 'utf8')
  assert.match(sql, new RegExp(`c_alphabet\\s+constant text := '${GIFT_CODE_ALPHABET}'`))
  assert.match(sql, new RegExp(`c_consonants constant text := '${GIFT_CODE_PREFIX_LETTERS}'`))
  assert.match(sql, /RETURN v_prefix \|\| '-' \|\| substr\(v_random, 1, 4\) \|\| '-' \|\| substr\(v_random, 5, 4\);/)
  // The database's twin (vouchers_gift_code_reserved) uses the same pattern.
  const trigger = readFileSync(new URL('../../../supabase/migrations/20261221233700_vouchers_gift_code_reserved.sql', import.meta.url), 'utf8')
  const g = `[${GIFT_CODE_ALPHABET}]{4}`
  assert.ok(trigger.includes(`upper(NEW.code) ~ '^[${GIFT_CODE_PREFIX_LETTERS}]{3}-${g}-${g}$'`), 'the trigger\'s pattern')
})

// Final review Minor 6: one copy of the buyer gate (throttles, retired address, session or e-mail code).
test('create-voucher-order verifies the buyer through the shared verifyBuyer, never its own copy', () => {
  const src = readFileSync(new URL('../../../supabase/functions/create-voucher-order/index.js', import.meta.url), 'utf8')
  assert.match(src, /verifyBuyer\(req, admin, \{ email, code, throttles: orderThrottles\(ip\) \}\)/)
  for (const copy of ['verifyCodeAndOpenSession', 'isEmailRetired', 'getSession', 'checkAndIncrement']) {
    assert.ok(!src.includes(copy), `no local ${copy}`)
  }
  const shared = readFileSync(new URL('../../../supabase/functions/_shared/registration/registrationRequest.js', import.meta.url), 'utf8')
  assert.equal(shared.match(/verifyCodeAndOpenSession\(admin/g)?.length, 1, 'one call, in verifyBuyer')
})

test('GV-KID1 the recipient wording: a kids competition\'s voucher also fits a guardian signing up a child, gender-neutral', () => {
  assert.equal(giftLinkHowTo(),
    'Osoba, której podarujesz voucher, otwiera ten link albo kod QR z PDF-u i zapisuje się bez opłaty startowej.')
  assert.equal(giftLinkHowTo('link poniżej', { kids: true }),
    'Osoba, której podarujesz voucher, otwiera link poniżej albo kod QR z PDF-u i zapisuje się albo zapisuje dziecko bez opłaty startowej.')
  assert.equal(giftSignUp(false), 'zapisać się bez opłaty startowej')
  assert.equal(giftSignUp(true), 'zapisać się albo zapisać dziecko bez opłaty startowej')
  assert.equal(giftRecipientNote(false),
    'Płacisz organizatorowi cenę zapisu. Osoba, której podarujesz voucher, zapisuje się sama, wpisując kod z vouchera.')
  assert.equal(giftRecipientNote(true),
    'Płacisz organizatorowi cenę zapisu. Osoba, której podarujesz voucher, zapisuje się albo zapisuje dziecko, wpisując kod z vouchera.')
  for (const t of [giftRecipientNote(false), giftRecipientNote(true)]) assert.doesNotMatch(t, /Obdarowany|sam,/)
})
