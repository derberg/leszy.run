// Gift voucher: every JS rule with an SQL twin runs both over the same fixtures. Written in Task 1;
// the SQL side arrives in Task 2 (registration_gift_valid_until, create_voucher_order) and Task 3
// (registration_gift_code), so this file is red until then. LOCAL stack only.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { localEnv, sessionFor } from './helpers/stack.js'
import { acceptAgreement, createPublishedPaidEvent } from './helpers/registrationFixtures.js'
import { db, rand } from './helpers/orders.js'
import {
  GIFT_FORFEIT_VERSION, giftValidUntil, validateGift,
} from '../../supabase/functions/_shared/registration/giftVouchers.js'
import { CODE_ALPHABET } from '../../supabase/functions/_shared/registration/vouchers.js'

let owner, sqlClient
before(async () => {
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => { if (sqlClient) await sqlClient.end() })

// Session TimeZone UTC, as on Supabase: the SQL must name Europe/Warsaw itself.
function sql() {
  if (!sqlClient) sqlClient = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {}, connection: { TimeZone: 'UTC' } })
  return sqlClient
}

const VALID_UNTIL = [
  { paidAt: '2027-01-11T22:30:00Z', days: 30, closesAt: '2027-03-01T23:00:00Z', want: '2027-02-10T23:00:00.000Z' },
  { paidAt: '2027-01-10T22:30:00Z', days: 30, closesAt: '2027-03-01T23:00:00Z', want: '2027-02-09T23:00:00.000Z' },
  { paidAt: '2027-01-11T23:30:00Z', days: 30, closesAt: '2027-03-01T23:00:00Z', want: '2027-02-11T23:00:00.000Z' },
  { paidAt: '2027-02-20T10:00:00Z', days: 30, closesAt: '2027-03-01T23:00:00Z', want: '2027-03-01T23:00:00.000Z' },
  { paidAt: '2027-03-10T12:00:00Z', days: 30, closesAt: '2027-06-01T22:00:00Z', want: '2027-04-09T22:00:00.000Z' },
  { paidAt: '2027-10-20T21:30:00Z', days: 14, closesAt: '2027-12-01T23:00:00Z', want: '2027-11-03T23:00:00.000Z' },
  { paidAt: '2027-01-11T10:00:00Z', days: 7, closesAt: '2027-03-01T23:00:00Z', want: '2027-01-18T23:00:00.000Z' },
  { paidAt: '2027-01-11T10:00:00Z', days: 90, closesAt: '2027-06-01T22:00:00Z', want: '2027-04-11T22:00:00.000Z' },
]

test('giftValidUntil equals registration_gift_valid_until on every fixture', async () => {
  for (const f of VALID_UNTIL) {
    const js = giftValidUntil({ paidAt: new Date(f.paidAt), days: f.days, closesAt: new Date(f.closesAt) }).toISOString()
    assert.equal(js, f.want, `JS ${JSON.stringify(f)}`)
    const [row] = await sql()`select public.registration_gift_valid_until(${f.paidAt}::timestamptz, ${f.days}::integer, ${f.closesAt}::timestamptz) as v`
    assert.equal(new Date(row.v).toISOString(), js, `SQL ${JSON.stringify(f)}`)
  }
})

const GIFTS = [
  { occasion: 'prezent', dedication: 'ż'.repeat(121) },
  { occasion: 'prezent', dedication: '🎁'.repeat(121) },
  { occasion: 'prezent', from: 'a'.repeat(41) },
  { occasion: 'prezent', from: 'Ola\nKowalska' },
  { occasion: 'prezent', dedication: 'Wszystkiego\u0007najlepszego' },
  { occasion: 'x' },
  { occasion: 'swieta', dedication: 'ż'.repeat(120), from: 'a'.repeat(40) },
  { occasion: 'walentynki', dedication: '  Dla Ani  ', from: '' },
  { occasion: 'urodziny', dedication: '🎁'.repeat(120) },
  // Task 2: JS trim's whitespace set (tabs, line breaks, NBSP, BOM) at the edges is trimmed, not refused;
  // a line separator inside is refused; a non-string is refused; null is no text.
  { occasion: 'prezent', dedication: '\n\tDla Ani\u00A0', from: '\uFEFF' },
  { occasion: 'prezent', dedication: '\u3000' + 'ż'.repeat(120) + '\u2029' },
  { occasion: 'prezent', dedication: 'Dla\u2028Ani' },
  { occasion: 'prezent', from: 5 },
  { occasion: 'prezent', dedication: null, from: null },
]

test('validateGift and create_voucher_order agree on invalid_gift', async () => {
  const event = await createPublishedPaidEvent(owner, { prices: { 'Bieg 9 km': 9900 } })
  await sql()`update public.registration_settings set gift_vouchers_enabled = true where event_id = ${event.eventId}`
  const [rs] = await sql()`select closes_at, gift_voucher_days from public.registration_settings where event_id = ${event.eventId}`
  const shown = giftValidUntil({ paidAt: new Date(), days: rs.gift_voucher_days, closesAt: new Date(rs.closes_at) }).toISOString()
  for (const gift of GIFTS) {
    const js = validateGift(gift)
    // A buyer of its own each time: two pending voucher orders per buyer and event is the cap.
    const buyer = await sessionFor(`gift-parity-${rand()}@test.local`)
    const { error } = await db().rpc('create_voucher_order', {
      p_profile_id: buyer.profileId, p_buyer_email: null, p_category_id: event.categoryIds[0], p_displayed_total: 9900,
      p_gift: gift,
      p_meta: {
        buyerName: 'Ola Leśna', ip: '10.0.0.1', userAgent: 'parity', serviceRegulaminVersion: 'test',
        forfeitVersion: GIFT_FORFEIT_VERSION, shownValidUntil: shown,
        giftFrom: '2020-01-01T00:00:00+01:00',
      },
    })
    if (js.fields) assert.equal(error?.message, 'invalid_gift', `refused in JS, not in SQL: ${JSON.stringify(gift)}`)
    else assert.equal(error, null, `accepted in JS, refused in SQL: ${JSON.stringify(gift)} ${error?.message}`)
  }
})

test('registration_gift_code uses only CODE_ALPHABET and the slug consonants', async () => {
  const tag = rand()
  const [ev] = await sql()`insert into public.events (name, slug) values (${`Niebokros ${tag}`}, ${`niebokros-${tag}`}) returning id`
  await sql()`insert into public.registration_settings (event_id, club_id, slug)
    select ${ev.id}, id, ${`niebokros-${tag}`} from public.clubs where slug = 'zatyrani-test'`
  const symbols = `[${CODE_ALPHABET}]`
  const shape = new RegExp(`^NBK-${symbols}{4}-${symbols}{4}$`)
  const codes = await sql()`select public.registration_gift_code(${ev.id}) as code from generate_series(1, 200)`
  assert.equal(codes.length, 200)
  for (const { code } of codes) {
    assert.match(code, shape)
    assert.doesNotMatch(code.slice(4), /[0O1I]/)
  }
  assert.ok(new Set(codes.map((c) => c.code)).size > 190, 'random, not repeated')
})
