// W-87: „Moje zapisy” — shapeMyRegistrations, the pure half of the my-registrations function.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareEvents, shapeMyPurchases, shapeMyRegistrations, shapeMyVouchers } from '../../../supabase/functions/_shared/registration/myRegistrations.js'

const ME = 'me'
// 2026-11-02 12:00 in Warsaw.
const NOW = new Date('2026-11-02T11:00:00Z')

const settings = [
  { event_id: 'e-future', slug: 'bieg-przyszly', name: 'Bieg Przyszły', state: 'published', event_date: '2026-12-06', first_start_time: '10:00:00' },
  { event_id: 'e-soon', slug: 'bieg-wkrotce', name: 'Bieg Wkrótce', state: 'published', event_date: '2026-11-02', first_start_time: null },
  { event_id: 'e-past', slug: 'bieg-dawny', name: 'Bieg Dawny', state: 'closed', event_date: '2026-09-01', first_start_time: '09:30:00' },
  { event_id: 'e-older', slug: 'bieg-starszy', name: 'Bieg Starszy', state: 'closed', event_date: '2026-05-01', first_start_time: '09:30:00' },
  { event_id: 'e-draft', slug: 'szkic', name: 'Szkic', state: 'draft', event_date: '2026-12-01', first_start_time: null },
]
// The fixture settings carry no runner switches or closes_at: no action anywhere.
const NONE = { change: false, edit: false }
const competitions = [{ category_id: 'c1', name: 'Bieg 10 km' }, { category_id: 'c2', name: 'Bieg dzieci' }]
const reg = (over) => ({ category_id: 'c1', status: 'confirmed', first_name: 'Ola', last_name: 'Leśna', profile_id: null, created_at: '2026-10-01T10:00:00Z', ...over })
const order = (over) => ({ buyer_profile_id: ME, status: 'paid', total: 6000, expires_at: null, paid_at: '2026-10-01T10:05:00Z', created_at: '2026-10-01T10:00:00Z', ...over })

test('W-87 orders and people per event, upcoming soonest first then past latest first; drafts and dead rows left out', () => {
  const data = shapeMyRegistrations({
    userId: ME,
    settings,
    competitions,
    orders: [
      order({ id: 'o1', event_id: 'e-future' }),
      order({ id: 'o2', event_id: 'e-future', status: 'pending', paid_at: null, expires_at: '2026-11-05T10:00:00Z', created_at: '2026-10-02T10:00:00Z', total: 3000 }),
      order({ id: 'o3', event_id: 'e-future', status: 'expired' }),
      order({ id: 'o4', event_id: 'e-future', status: 'cancelled' }),
      order({ id: 'o5', event_id: 'e-draft' }),
      order({ id: 'o6', event_id: 'e-past', buyer_profile_id: 'someone-else' }),
    ],
    registrations: [
      reg({ id: 'r-kid', event_id: 'e-future', category_id: 'c2', first_name: 'Kuba', created_at: '2026-10-01T10:00:01Z' }),
      reg({ id: 'r-me', event_id: 'e-future', profile_id: ME, created_at: '2026-10-01T10:00:02Z' }),
      reg({ id: 'r-pend', event_id: 'e-future', status: 'pending_payment', first_name: 'Ala', created_at: '2026-10-02T10:00:00Z' }),
      reg({ id: 'r-cancel', event_id: 'e-future', status: 'cancelled' }),
      reg({ id: 'r-moved', event_id: 'e-future', status: 'transferred_out' }),
      reg({ id: 'r-soon', event_id: 'e-soon', profile_id: ME }),
      reg({ id: 'r-past', event_id: 'e-past', profile_id: ME }),
      reg({ id: 'r-older', event_id: 'e-older', profile_id: ME }),
      reg({ id: 'r-draft', event_id: 'e-draft', profile_id: ME }),
      reg({ id: 'r-unknown', event_id: 'e-nowhere', profile_id: ME }),
    ],
    now: NOW,
  })
  assert.deepEqual(data.map((e) => e.eventId), ['e-soon', 'e-future', 'e-past', 'e-older'])
  const future = data[1]
  assert.deepEqual(
    { slug: future.slug, eventName: future.eventName, eventDate: future.eventDate, firstStartTime: future.firstStartTime },
    { slug: 'bieg-przyszly', eventName: 'Bieg Przyszły', eventDate: '2026-12-06', firstStartTime: '10:00' },
  )
  assert.deepEqual(future.orders, [
    { id: 'o1', status: 'paid', total: 6000, refunded: 0, cancelled: false, expiresAt: null, paidAt: '2026-10-01T10:05:00Z', createdAt: '2026-10-01T10:00:00Z' },
    { id: 'o2', status: 'pending', total: 3000, refunded: 0, cancelled: false, expiresAt: '2026-11-05T10:00:00Z', paidAt: null, createdAt: '2026-10-02T10:00:00Z' },
  ])
  assert.deepEqual(future.people, [
    { id: 'r-me', firstName: 'Ola', lastName: 'Leśna', competition: 'Bieg 10 km', status: 'confirmed', mine: true, needsMyConsent: false, asGuardian: false, surcharge: null, actions: NONE, transfer: null },
    { id: 'r-kid', firstName: 'Kuba', lastName: 'Leśna', competition: 'Bieg dzieci', status: 'confirmed', mine: false, needsMyConsent: false, asGuardian: false, surcharge: null, actions: NONE, transfer: null },
    { id: 'r-pend', firstName: 'Ala', lastName: 'Leśna', competition: 'Bieg 10 km', status: 'pending_payment', mine: false, needsMyConsent: false, asGuardian: false, surcharge: null, actions: NONE, transfer: null },
  ])
  assert.deepEqual(data[2].orders, [], 'another buyer’s order is never listed')
  assert.equal(data[0].firstStartTime, null)
})

test('W-87 an event with only dead rows is left out; nothing at all is an empty list', () => {
  assert.deepEqual(shapeMyRegistrations({ userId: ME, settings, competitions, orders: [], registrations: [], now: NOW }), [])
  const data = shapeMyRegistrations({
    userId: ME, settings, competitions, now: NOW,
    orders: [order({ id: 'o1', event_id: 'e-future', status: 'expired' })],
    registrations: [reg({ id: 'r1', event_id: 'e-future', status: 'expired', profile_id: ME })],
  })
  assert.deepEqual(data, [])
})

test('W-87 a row seen twice (own entry and in an own order) is listed once; an order alone keeps its event', () => {
  const r = reg({ id: 'r1', event_id: 'e-future', profile_id: ME })
  const data = shapeMyRegistrations({
    userId: ME, settings, competitions, now: NOW,
    orders: [order({ id: 'o1', event_id: 'e-past' }), order({ id: 'o1', event_id: 'e-past' })],
    registrations: [r, { ...r }],
  })
  assert.equal(data.length, 2)
  assert.equal(data[0].people.length, 1)
  assert.equal(data[1].orders.length, 1)
  assert.deepEqual(data[1].people, [])
})

test('W-87 a paid order whose entries were all cancelled is marked, with what dpay paid back', () => {
  const data = shapeMyRegistrations({
    userId: ME, settings, competitions, now: NOW,
    orders: [order({ id: 'o-gone', event_id: 'e-future', total: 2000 }), order({ id: 'o-live', event_id: 'e-future', created_at: '2026-10-02T10:00:00Z' })],
    registrations: [],
    refunded: new Map([['o-gone', 2000], ['o-live', 500]]),
    liveOrderIds: new Set(['o-live']),
  })
  assert.deepEqual(data[0].orders.map((o) => [o.id, o.cancelled, o.refunded]), [['o-gone', true, 2000], ['o-live', false, 500]])
})

test('W-87 compareEvents: race day is upcoming, an undated event ends the upcoming ones', () => {
  const today = '2026-11-02'
  const ev = (eventId, eventDate) => ({ eventId, eventDate, eventName: eventId })
  const list = [ev('past1', '2026-10-01'), ev('none', null), ev('today', '2026-11-02'), ev('later', '2027-01-01'), ev('past2', '2026-10-30')]
  assert.deepEqual(list.sort((a, b) => compareEvents(a, b, today)).map((e) => e.eventId), ['today', 'later', 'none', 'past2', 'past1'])
})

// Competition change (CC readers): a surcharge order owns no registration. A paid one is never a
// separate (let alone cancelled) order; a pending one the session pays is shown on its entry.
test('CC a surcharge order is never listed as an order; a pending one the session pays sits on its entry', () => {
  const surcharge = (over) => order({
    kind: 'surcharge', event_id: 'e-future', total: 2000, surcharge_registration_id: 'r-me',
    surcharge_to_category_id: 'c2', created_at: '2026-10-03T10:00:00Z', ...over,
  })
  const data = shapeMyRegistrations({
    userId: ME, settings, competitions, now: NOW,
    orders: [
      order({ id: 'o1', event_id: 'e-future', kind: 'registration' }),
      surcharge({ id: 's-paid', status: 'paid' }),
      surcharge({ id: 's-open', status: 'pending', paid_at: null, expires_at: '2026-11-05T10:00:00Z' }),
      surcharge({ id: 's-other', status: 'pending', paid_at: null, expires_at: '2026-11-05T10:00:00Z', surcharge_registration_id: 'r-kid', buyer_profile_id: 'someone-else' }),
      surcharge({ id: 's-due', status: 'pending', paid_at: null, expires_at: '2026-11-01T10:00:00Z', surcharge_registration_id: 'r-kid' }),
    ],
    registrations: [
      reg({ id: 'r-me', event_id: 'e-future', profile_id: ME }),
      reg({ id: 'r-kid', event_id: 'e-future', created_at: '2026-10-01T10:00:01Z' }),
    ],
    // The paid surcharge holds no registration: it must not read as an order whose entries went.
    liveOrderIds: new Set(['o1']),
  })
  assert.equal(data.length, 1)
  assert.deepEqual(data[0].orders.map((o) => [o.id, o.cancelled]), [['o1', false]])
  const byId = new Map(data[0].people.map((p) => [p.id, p]))
  assert.deepEqual(byId.get('r-me').surcharge, { orderId: 's-open', toCompetition: 'Bieg dzieci', grosze: 2000, expiresAt: '2026-11-05T10:00:00Z' })
  assert.equal(byId.get('r-kid').surcharge, null, 'another payer’s surcharge and one past its window are not offered')
})

test('CC an event reached only through a surcharge order is not listed', () => {
  const data = shapeMyRegistrations({
    userId: ME, settings, competitions, now: NOW,
    orders: [order({ id: 's1', kind: 'surcharge', event_id: 'e-future', surcharge_registration_id: 'r-x', surcharge_to_category_id: 'c1' })],
    registrations: [],
  })
  assert.deepEqual(data, [])
})

test('RS-15 actions: the runner’s own entry, before close, with the club’s switches; never a team member', () => {
  const open = { ...settings[0], club_id: 'club1', closes_at: '2026-12-01T22:00:00Z', runner_competition_change: true, runner_data_edit: true }
  const enabledClubs = new Set(['club1'])
  const shape = (over, opts = {}) => shapeMyRegistrations({
    userId: ME, email: 'ola@example.com', settings: [{ ...open, ...opts.settings }], competitions, orders: opts.orders ?? [],
    registrations: [reg({ id: 'r1', event_id: 'e-future', ...over })], captains: opts.captains, now: NOW,
    enabledClubs: opts.enabledClubs ?? enabledClubs, openSurcharges: opts.openSurcharges ?? [],
    agreementClubs: opts.agreementClubs ?? new Set(['club1']),
    changeTargets: opts.changeTargets ?? new Map([['e-future', new Set(['c1', 'c3'])]]),
  })[0].people[0]
  assert.deepEqual(shape({ profile_id: ME }).actions, { change: true, edit: true })
  assert.deepEqual(shape({ email: 'OLA@example.com' }).actions, { change: true, edit: true }, 'an adult entry at the session’s address')
  assert.deepEqual(shape({ email: null, guardian_profile_id: ME }).actions, { change: true, edit: true }, 'a child’s guardian')
  assert.deepEqual(shape({ email: 'inna@example.com', registered_by_profile_id: ME }).actions, NONE, 'another adult the session registered')
  assert.deepEqual(shape({ profile_id: ME, status: 'pending_payment' }).actions, { change: false, edit: true })
  assert.deepEqual(shape({ profile_id: ME }, { settings: { runner_competition_change: false } }).actions, { change: false, edit: true })
  assert.deepEqual(shape({ profile_id: ME }, { settings: { runner_data_edit: false } }).actions, { change: true, edit: false })
  assert.deepEqual(shape({ profile_id: ME }, { settings: { closes_at: '2026-11-02T10:59:59Z' } }).actions, NONE, 'after closes_at')
  assert.deepEqual(shape({ profile_id: ME, team_id: 't1' }).actions, NONE, 'a team member')
  assert.deepEqual(shape({ profile_id: ME, team_id: 't1' }, { captains: new Set(['r1']) }).actions, { change: false, edit: true }, 'a captain edits only')
  assert.deepEqual(shape({ profile_id: ME }, { enabledClubs: new Set() }).actions, NONE, 'a club with registration switched off')
  assert.deepEqual(shape({ profile_id: ME }, { agreementClubs: new Set() }).actions, { change: false, edit: true },
    'a club with no organizer agreement: no competition change (money), the data edit stays (L-2)')
  assert.deepEqual(shape({ profile_id: ME }, { changeTargets: new Map([['e-future', new Set(['c1'])]]) }).actions, { change: false, edit: true },
    'RS-15b one visible individual competition: nowhere to go, no „Zmień konkurencję”')
  assert.deepEqual(shape({ profile_id: ME }, { changeTargets: new Map() }).actions, { change: false, edit: true }, 'no targets known')
  const othersSurcharge = order({ id: 's0', event_id: 'e-future', buyer_profile_id: 'the-buyer', kind: 'surcharge', status: 'pending', total: 2000,
    surcharge_registration_id: 'r1', surcharge_to_category_id: 'c2', expires_at: '2026-11-03T10:00:00Z' })
  const waitsForOther = shape({ profile_id: ME }, { openSurcharges: [othersSurcharge] })
  assert.deepEqual([waitsForOther.actions, waitsForOther.surcharge], [{ change: false, edit: true }, null],
    'somebody else’s pending surcharge hides the change; only its payer gets „Zapłać”')
  const surcharge = order({ id: 's1', event_id: 'e-future', kind: 'surcharge', status: 'pending', total: 2000, surcharge_registration_id: 'r1', surcharge_to_category_id: 'c2', expires_at: '2026-11-03T10:00:00Z' })
  const people = shapeMyRegistrations({
    userId: ME, settings: [open], competitions, orders: [surcharge],
    registrations: [reg({ id: 'r1', event_id: 'e-future', profile_id: ME })], enabledClubs, now: NOW,
  })[0].people[0]
  assert.deepEqual(people.surcharge, { orderId: 's1', toCompetition: 'Bieg dzieci', grosze: 2000, expiresAt: '2026-11-03T10:00:00Z' })
  assert.deepEqual(people.actions, { change: false, edit: true }, 'a surcharge waiting: Zapłać instead of a second change')
})

test('RS-19 each person carries its transfer block from transferViews, null without one', () => {
  const block = { allowed: true, until: '2026-12-05', pending: null, refundPending: false }
  const people = shapeMyRegistrations({
    userId: ME, settings, competitions, orders: [], now: NOW,
    registrations: [reg({ id: 'r1', event_id: 'e-future', profile_id: ME }), reg({ id: 'r2', event_id: 'e-future', created_at: '2026-10-02T10:00:00Z' })],
    transfers: new Map([['r1', block]]),
  })[0].people
  assert.deepEqual(people.map((p) => [p.id, p.transfer]), [['r1', block], ['r2', null]])
})

test('RS-15b hasChangeTarget: another visible individual competition than the entry\'s own', async () => {
  const { hasChangeTarget } = await import('../../../supabase/functions/_shared/registration/selfService.js')
  assert.equal(hasChangeTarget(new Set(['c1']), 'c1'), false)
  assert.equal(hasChangeTarget(new Set(['c1', 'c2']), 'c1'), true)
  assert.equal(hasChangeTarget(new Set(['c2']), 'c1'), true)
  assert.equal(hasChangeTarget(null, 'c1'), false)
  assert.equal(hasChangeTarget([], 'c1'), false)
})

// „Kupione vouchery”: shapeMyVouchers, the gift vouchers the session bought (paid voucher orders only).
test('MV-1 shapeMyVouchers: paid voucher orders only, with the status word, active first then by date; no gift texts', () => {
  const vo = (over) => ({ buyer_profile_id: ME, kind: 'voucher', status: 'paid', event_id: 'e-future', gift_category_id: 'c1', gift_dedication: 'Sto lat', gift_from: 'Ciocia', ...over })
  const v = (over) => ({ used: 0, redeemed_at: null, expired_at: null, valid_until: '2026-12-01T23:00:00Z', ...over })
  const data = shapeMyVouchers({
    userId: ME,
    settings,
    competitions,
    orders: [
      vo({ id: 'oa' }),
      vo({ id: 'ob', event_id: 'e-past' }),
      vo({ id: 'oc', event_id: 'e-soon' }),
      vo({ id: 'od' }),
      vo({ id: 'oe', event_id: 'e-past' }),
      vo({ id: 'of', status: 'pending' }),
      vo({ id: 'og', status: 'expired' }),
      vo({ id: 'oh', buyer_profile_id: 'someone-else' }),
      vo({ id: 'oi', event_id: 'e-draft' }),
      order({ id: 'oj', event_id: 'e-future', kind: 'registration' }),
    ],
    vouchers: [
      v({ id: 'va', gift_order_id: 'oa', code: 'AKTYWNY1', valid_until: '2026-11-20T23:00:00Z' }),
      v({ id: 'vb', gift_order_id: 'ob', code: 'UZYTY01', used: 1, redeemed_at: '2026-08-01T10:00:00Z', valid_until: '2026-08-20T22:00:00Z' }),
      v({ id: 'vc', gift_order_id: 'oc', code: 'AKTYWNY2', valid_until: '2026-11-02T23:00:00Z' }),
      v({ id: 'vd', gift_order_id: 'od', code: 'ZWROT01' }),
      v({ id: 've', gift_order_id: 'oe', code: 'MINAL01', valid_until: '2026-10-01T22:00:00Z' }),
      v({ id: 'vf', gift_order_id: 'of', code: 'NIE01' }),
      v({ id: 'vh', gift_order_id: 'oh', code: 'OBCY01' }),
      v({ id: 'vi', gift_order_id: 'oi', code: 'SZKIC01' }),
    ],
    lines: [{ id: 'ld', order_id: 'od', amount: 6000 }, { id: 'la', order_id: 'oa', amount: 6000 }],
    lineRefunded: new Map([['ld', 6000], ['la', 1000]]),
    now: NOW,
  })
  assert.deepEqual(data.map((x) => [x.orderId, x.code, x.status]), [
    ['oc', 'AKTYWNY2', 'aktywny'],
    ['oa', 'AKTYWNY1', 'aktywny'],
    ['od', 'ZWROT01', 'zwrócony'],
    ['oe', 'MINAL01', 'wygasły'],
    ['ob', 'UZYTY01', 'wykorzystany'],
  ])
  assert.deepEqual(data[1], {
    orderId: 'oa', eventId: 'e-future', slug: 'bieg-przyszly', eventName: 'Bieg Przyszły', eventDate: '2026-12-06',
    competition: 'Bieg 10 km', code: 'AKTYWNY1', status: 'aktywny', validUntil: '2026-11-20T23:00:00Z',
  })
  for (const row of data) assert.ok(!('dedication' in row) && !('from' in row) && !('occasion' in row))
  assert.deepEqual(shapeMyVouchers({ userId: ME, settings, competitions, orders: [], vouchers: [], now: NOW }), [])
})

// Final review Minor 3: a full refund of the voucher reserved (code disabled) or waiting for dpay is
// not „aktywny”: the buyer would forward a code check-voucher refuses. The order page's refundPending.
test('MV-3 shapeMyVouchers: a voucher whose full refund is reserved or pending reads „zwrot w toku”, not „aktywny”', () => {
  const vo = (over) => ({ buyer_profile_id: ME, kind: 'voucher', status: 'paid', event_id: 'e-future', gift_category_id: 'c1', ...over })
  const v = (over) => ({ used: 0, redeemed_at: null, expired_at: null, disabled_at: null, valid_until: '2026-11-20T23:00:00Z', ...over })
  const data = shapeMyVouchers({
    userId: ME,
    settings,
    competitions,
    orders: [vo({ id: 'oa' }), vo({ id: 'ob' }), vo({ id: 'oc' })],
    vouchers: [
      v({ id: 'va', gift_order_id: 'oa', code: 'AKTYWNY1' }),
      v({ id: 'vb', gift_order_id: 'ob', code: 'WTOKU01', disabled_at: '2026-11-01T10:00:00Z' }),
      // Accepted in full: „zwrócony” wins over the disabled code.
      v({ id: 'vc', gift_order_id: 'oc', code: 'ZWROT01', disabled_at: '2026-11-01T10:00:00Z' }),
    ],
    lines: [{ id: 'lb', order_id: 'ob', amount: 6000 }, { id: 'lc', order_id: 'oc', amount: 6000 }],
    lineRefunded: new Map([['lc', 6000]]),
    now: NOW,
  })
  assert.deepEqual(data.map((x) => [x.code, x.status]), [
    ['AKTYWNY1', 'aktywny'],
    ['WTOKU01', 'zwrot w toku'],
    ['ZWROT01', 'zwrócony'],
  ])
})

test('G-89 an entry waiting for the viewer comes first, marked, with no action until it is accepted; a child reads as the guardian\'s', () => {
  const open = settings.map((x) => ({ ...x, club_id: 'k', closes_at: '2026-12-01T10:00:00Z', runner_competition_change: true, runner_data_edit: true }))
  const shape = (consentState, awaitingMe) => shapeMyRegistrations({
    userId: ME, email: 'me@test.local', settings: open, competitions, orders: [], now: NOW, awaitingMe,
    enabledClubs: new Set(['k']), agreementClubs: new Set(['k']), changeTargets: new Map([['e-future', new Set(['c1', 'c2'])]]),
    registrations: [
      reg({ id: 'r-own', event_id: 'e-future', profile_id: ME, email: 'me@test.local', created_at: '2026-09-01T10:00:00Z' }),
      reg({ id: 'r-added', event_id: 'e-future', email: 'Me@Test.local', consent_state: consentState }),
      reg({ id: 'r-child', event_id: 'e-future', email: null, consent_state: consentState }),
    ],
  })[0].people
  const waiting = shape('awaiting', new Set(['r-added', 'r-child']))
  assert.deepEqual(waiting.map((p) => [p.id, p.needsMyConsent, p.asGuardian]), [['r-added', true, false], ['r-child', true, true], ['r-own', false, false]])
  assert.deepEqual(waiting[0].actions, NONE)
  assert.deepEqual(waiting[2].actions, { change: true, edit: true })
  assert.deepEqual(shape('accepted', new Set()).find((p) => p.id === 'r-added').actions, { change: true, edit: true })
})

test('SH-56 shapeMyPurchases: unpaid orders first, then upcoming races, newest order first within one; refunded only when all of it came back', () => {
  const view = (id, date, over = {}, items = [{ lineId: 'l', name: 'Kubek', variant: 'Kubek', qty: 1, amount: 3500, refunded: 0 }]) => ({
    kind: 'shop',
    order: { id, event_id: `e-${date}`, status: 'paid', total: 3500, created_at: '2026-10-01T10:00:00Z', expires_at: '2026-10-02T10:00:00Z', buyer_profile_id: ME, ...over },
    settings: { slug: `bieg-${date}`, name: 'Bieg', event_date: date },
    shop: { items, pickup: { place: 'Polana' }, pickupRemoved: false, contact: {} },
  })
  const half = [{ lineId: 'l', name: 'Kubek', variant: 'Kubek', qty: 1, amount: 3500, refunded: 500 }]
  const all = [{ lineId: 'l', name: 'Kubek', variant: 'Kubek', qty: 1, amount: 3500, refunded: 3500 }]
  const data = shapeMyPurchases({
    userId: ME,
    now: NOW,
    views: [
      view('past', '2026-09-01', {}, all),
      view('older', '2026-12-06', {}, half),
      view('newer', '2026-12-06', { created_at: '2026-10-05T10:00:00Z', status: 'pending' }),
      view('stranger', '2026-12-06', { buyer_profile_id: 'x' }),
      view('gone', '2026-12-06', { status: 'expired' }),
      view('unpaid', '2027-05-01', { status: 'pending' }),
      null,
    ],
  })
  assert.deepEqual(data.map((p) => [p.orderId, p.status, p.refunded]), [['newer', 'pending', 0], ['unpaid', 'pending', 0], ['older', 'paid', 500], ['past', 'refunded', 3500]])
  assert.deepEqual(data[0].event, { id: 'e-2026-12-06', slug: 'bieg-2026-12-06', name: 'Bieg', date: '2026-12-06' })
  assert.deepEqual([data[0].total, data[0].expiresAt, data[0].pickup, data[0].pickupRemoved], [3500, '2026-10-02T10:00:00Z', { place: 'Polana' }, false])
})
