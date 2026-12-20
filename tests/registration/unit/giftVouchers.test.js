// Gift voucher („Voucher w prezencie”), Task 1: the rules shared by the edge functions, the browser and
// the SQL twins (giftValidUntil ↔ registration_gift_valid_until, validateGift ↔ invalid_gift; the
// parity test runs both).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GIFT_DAYS_DEFAULT, GIFT_DAYS_MAX, GIFT_DAYS_MIN, GIFT_DEDICATION_MAX, GIFT_FORFEIT_VERSION, GIFT_FROM_MAX,
  GIFT_MIN_DAYS_LEFT, GIFT_OCCASION_LABELS, GIFT_OCCASIONS, GIFT_VOUCHERS_FROM,
  forfeitSentence, giftEligible, giftOffer, giftValidUntil, giftValidUntilLabel, validateGift,
} from '../../../supabase/functions/_shared/registration/giftVouchers.js'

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

test('giftEligible: an individual adult paid competition with a free place', () => {
  assert.equal(giftEligible(COMP), true)
  for (const c of [KIDS, TEAM, FREE, { ...COMP, priceGrosze: null }, { ...COMP, taken: 9, held: 1 }, { ...COMP, taken: 11, held: 0 }]) {
    assert.equal(giftEligible(c), false, JSON.stringify(c))
  }
  assert.equal(giftEligible({ ...COMP, held: undefined, taken: 9 }), true, 'a raw without held counts none')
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
  const full = giftOffer({ ...RAW, competitions: [{ ...COMP, taken: 9, held: 1 }, KIDS, TEAM, FREE] }, at('2027-02-01T10:00:00Z'), FROM)
  assert.equal(full.reason, 'full')
  assert.equal(full.open, false)
  const open = giftOffer(RAW, at('2027-02-01T10:00:00Z'), FROM)
  assert.deepEqual(open, { open: true, reason: null, competitions: [COMP] })
  // The default start date is GIFT_VOUCHERS_FROM.
  assert.equal(giftOffer(RAW, new Date(Date.parse(GIFT_VOUCHERS_FROM) - 1)).reason, 'not_yet')
})
