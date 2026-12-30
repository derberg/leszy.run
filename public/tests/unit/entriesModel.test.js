import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  AWAITING_CONSENT, actionLabel, competitionChips, entryActions, extendChoices, entryCounts, filterEntries, listedTile, noPlacesForAwaiting,
  extraChips, emailIssueChip, issueLineText, offlineIncomeNote, partnerChips, refundCancelsEntry, refundFeeNote, shopIncomeNote, shopRefundRow, statusChips, transferPersonFrom, transferRecipients, transferTargets,
} from '../../src/lib/entriesModel.js'

const row = (over = {}) => ({
  id: 'r', name: 'Anna Nowak', firstName: 'Anna', lastName: 'Nowak', email: 'anna@example.pl', bib: null, categoryId: 'c1',
  status: 'confirmed', statusKey: 'paid', consentState: 'accepted', team: null, partnerId: null, role: 'self',
  paidAmount: 6000, refunded: 0, refundUnconfirmed: 0, lines: [{ id: 'l', kind: 'entry', amount: 6000, refunded: 0 }], ...over,
})
const COMPETITIONS = [
  { id: 'c1', name: 'Bieg 9 km', capacity: 10, taken: 3, kind: 'individual' },
  { id: 'c2', name: 'Sztafeta', capacity: 5, taken: 1, kind: 'team' },
]

describe('filterEntries (O-03)', () => {
  const rows = [
    row({ id: 'a', name: 'Anna Wiśniewska', lastName: 'Wiśniewska', bib: 214 }),
    row({ id: 'b', name: 'Paweł Łoś', lastName: 'Łoś', email: 'PAWEL@example.pl', categoryId: 'c2', team: { id: 't', name: 'Leśne Dziki' }, partnerId: 'p1' }),
    row({ id: 'c', name: 'Ola Mała', statusKey: 'awaiting', status: 'pending_payment', email: 'ola@example.pl' }),
    row({ id: 'd', name: 'Iga Lis', consentState: 'awaiting', email: 'iga@example.pl' }),
    row({ id: 'e', name: 'Jan Lis', status: 'pending_payment', statusKey: 'awaiting', consentState: 'awaiting', email: 'jan@example.pl' }),
  ]
  const ids = (filters) => filterEntries(rows, filters).map((r) => r.id)

  it('without filters returns everybody', () => assert.deepEqual(ids({}), ['a', 'b', 'c', 'd', 'e']))
  it('finds a name whatever the case and the diacritics', () => {
    assert.deepEqual(ids({ q: 'wisniewska' }), ['a'])
    assert.deepEqual(ids({ q: 'WIŚNIEWSKA' }), ['a'])
    assert.deepEqual(ids({ q: 'los' }), ['b'])
  })
  it('finds a bib', () => assert.deepEqual(ids({ q: '214' }), ['a']))
  it('finds an e-mail', () => assert.deepEqual(ids({ q: 'pawel@' }), ['b']))
  it('finds a team name', () => assert.deepEqual(ids({ q: 'lesne dziki' }), ['b']))
  it('filters by competition, status and partner, together', () => {
    assert.deepEqual(ids({ categoryId: 'c2' }), ['b'])
    assert.deepEqual(ids({ statusKey: 'awaiting' }), ['c', 'e'])
    assert.deepEqual(ids({ partnerId: 'p1' }), ['b'])
    assert.deepEqual(ids({ categoryId: 'c1', statusKey: 'awaiting', q: 'ola' }), ['c'])
  })
  it('„Czeka na zgody” holds confirmed entries only, as its count does', () => {
    assert.deepEqual(ids({ statusKey: AWAITING_CONSENT }), ['d'])
  })
})

describe('entryCounts', () => {
  const rows = [
    row({ id: 'a' }),
    row({ id: 'b', statusKey: 'free', paidAmount: 0, lines: [], consentState: 'awaiting' }),
    row({ id: 'c', refunded: 2000, lines: [{ id: 'l3', kind: 'entry', amount: 6000, refunded: 2000 }] }),
    row({ id: 'd', status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0, consentState: 'awaiting' }),
    row({ id: 'e', status: 'expired', statusKey: 'expired', paidAmount: 0 }),
    row({ id: 'f', status: 'pending_payment', statusKey: 'expired', paidAmount: 0 }),
    row({ id: 'g', status: 'cancelled', statusKey: 'cancelled', refunded: 6000, lines: [{ id: 'l7', kind: 'entry', amount: 6000, refunded: 6000 }] }),
    row({ id: 'h', status: 'cancelled', statusKey: 'withdraw_on_host', refunded: 6000, lines: [{ id: 'l8', kind: 'entry', amount: 6000, refunded: 6000 }] }),
    // One team, one slot, one fee: only the captain carries a line.
    row({ id: 't1', categoryId: 'c2', team: { id: 't' }, lines: [{ id: 'l9', kind: 'entry', amount: 20000, refunded: 0 }], paidAmount: 20000 }),
    row({ id: 't2', categoryId: 'c2', team: { id: 't' }, lines: [], paidAmount: 0 }),
    row({ id: 't3', categoryId: 'c2', team: { id: 't' }, lines: [], paidAmount: 0 }),
  ]
  const counts = entryCounts(rows, COMPETITIONS)

  it('listed equals the competitions\' taken: confirmed entries, a team once', () => {
    const taken = (kind) => COMPETITIONS.filter((c) => c.kind === kind).reduce((n, c) => n + c.taken, 0)
    assert.deepEqual(counts.listed, { people: taken('individual'), teams: taken('team') })
  })
  it('people and teams never add up into one number: listed and capacity keep them apart', () => {
    assert.deepEqual(counts.listed, { people: 3, teams: 1 })
    assert.deepEqual(counts.capacity, { people: 10, teams: 5 })
    const peopleOnly = entryCounts([row({ id: 'x' })], [COMPETITIONS[0]])
    assert.deepEqual(peopleOnly.listed, { people: 1, teams: 0 })
    assert.deepEqual(peopleOnly.capacity, { people: 10, teams: 0 })
  })
  it('awaiting stays outside listed and the limit (D6-14), a lapsed deadline is not awaiting', () => {
    assert.equal(counts.awaiting, 1)
    assert.equal(counts.expired, 2)
  })
  it('cancelled counts every cancelled entry, whatever its status key (F3)', () => {
    assert.equal(counts.cancelled, 2)
    const extra = [row({ status: 'cancelled', statusKey: 'refund_unconfirmed', refunded: 2000, refundUnconfirmed: 2000 })]
    assert.equal(entryCounts([...rows, ...extra], COMPETITIONS).cancelled, 3)
    assert.equal(counts.byStatus.withdraw_on_host, 1)
    assert.equal(counts.byStatus.paid, 5)
  })
  it('awaitingConsent counts confirmed entries only', () => assert.equal(counts.awaitingConsent, 1))
  it('clubIncome: paid lines minus accepted refunds', () => {
    assert.equal(counts.clubIncome, 6000 + 0 + (6000 - 2000) + 0 + 0 + 20000)
  })
  it('an unconfirmed refund has not left the club', () => {
    const r = row({ statusKey: 'refund_unconfirmed', refunded: 3000, refundUnconfirmed: 1000, lines: [{ id: 'l', kind: 'entry', amount: 6000, refunded: 3000 }] })
    assert.equal(entryCounts([r], COMPETITIONS).clubIncome, 4000)
  })
  it('gift vouchers: the money not on any row (counts.giftVoucherIncome) adds in; a redeemed one counts on its row', () => {
    const redeemed = row({ id: 'g', paidAmount: 10000, lines: [
      { id: 'e', kind: 'entry', amount: 0, refunded: 0 },
      { id: 'v', kind: 'voucher', amount: 10000, refunded: 1000, gift: true },
    ] })
    assert.equal(entryCounts([redeemed], COMPETITIONS, { giftVoucherIncome: 5000 }).clubIncome, 9000 + 5000)
    assert.equal(entryCounts([], COMPETITIONS, { giftVoucherIncome: 5000 }).clubIncome, 5000)
  })
  it('an unpaid order brings in nothing', () => {
    assert.equal(entryCounts([row({ status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0 })], COMPETITIONS).clubIncome, 0)
  })
  it('perCompetition keeps each competition with its own numbers', () => {
    assert.deepEqual(counts.perCompetition, [
      { id: 'c1', name: 'Bieg 9 km', kind: 'individual', capacity: 10, listed: 3, awaiting: 1 },
      { id: 'c2', name: 'Sztafeta', kind: 'team', capacity: 5, listed: 1, awaiting: 0 },
    ])
  })
})

describe('entryActions (O-06)', () => {
  const open = { closed: false, raceDay: false, isTeamRow: false }

  it('a paid entry before close', () => {
    assert.deepEqual(entryActions(row(), open), ['edit', 'change_competition', 'message', 'partner', 'transfer', 'refund', 'cancel'])
  })
  it('V-87 M-1: no „Przekaż pakiet” while a refund of the entry is in flight (refundPending)', () => {
    assert.deepEqual(entryActions(row({ refundPending: true }), open), ['edit', 'message', 'partner', 'refund', 'cancel'])
  })
  it('refund is absent on race day and for unpaid rows', () => {
    assert.ok(!entryActions(row(), { ...open, raceDay: true }).includes('refund'))
    assert.ok(!entryActions(row({ statusKey: 'free', paidAmount: 0, lines: [] }), open).includes('refund'))
    assert.ok(!entryActions(row({ status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0 }), open).includes('refund'))
  })
  it('refund is absent once nothing is left to return, present on a cancelled entry with money left', () => {
    const full = { paidAmount: 6000, refunded: 6000, lines: [{ id: 'l', kind: 'entry', amount: 6000, refunded: 6000 }] }
    assert.ok(!entryActions(row(full), open).includes('refund'))
    assert.deepEqual(entryActions(row({ status: 'cancelled', statusKey: 'cancelled' }), open), ['refund'])
  })
  it('edit is absent when closed', () => {
    assert.ok(!entryActions(row(), { ...open, closed: true }).includes('edit'))
    assert.deepEqual(entryActions(row(), { ...open, closed: true }), ['message', 'partner', 'transfer', 'refund', 'cancel'])
  })
  it('extend and the payment reminder are for an order still awaiting, before close', () => {
    const awaiting = row({ status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0 })
    assert.deepEqual(entryActions(awaiting, open), ['edit', 'remind_payment', 'extend', 'message', 'partner', 'cancel'])
    assert.ok(!entryActions(awaiting, { ...open, closed: true }).includes('extend'))
    assert.ok(!entryActions(row({ status: 'pending_payment', statusKey: 'expired', paidAmount: 0 }), open).includes('extend'))
    for (const statusKey of ['free', 'paid', 'cancelled', 'refund_unconfirmed']) {
      assert.ok(!entryActions(row({ statusKey }), open).includes('extend'), statusKey)
    }
  })
  it('the consent controls follow a confirmed entry still waiting', () => {
    const actions = entryActions(row({ consentState: 'awaiting' }), open)
    assert.ok(actions.includes('remind_consent') && actions.includes('consent_office'))
    assert.ok(!entryActions(row({ status: 'pending_payment', statusKey: 'awaiting', consentState: 'awaiting' }), open).includes('remind_consent'))
  })
  it('rename_team and squad only on team rows, which are not one person', () => {
    assert.ok(!entryActions(row(), open).includes('rename_team'))
    assert.ok(!entryActions(row(), open).includes('squad'))
    assert.deepEqual(entryActions(row({ consentState: 'awaiting' }), { ...open, isTeamRow: true }), ['message', 'refund', 'cancel', 'rename_team', 'squad'])
  })
  it('partner (Plan 7, V-33) on a live person row only: not a team row, not a lapsed or finished one', () => {
    assert.ok(entryActions(row({ status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0 }), open).includes('partner'))
    assert.ok(!entryActions(row(), { ...open, isTeamRow: true }).includes('partner'))
    for (const [status, statusKey] of [['cancelled', 'cancelled'], ['pending_payment', 'expired'], ['transferred_out', 'transferred']]) {
      assert.ok(!entryActions(row({ status, statusKey }), open).includes('partner'), statusKey)
    }
  })
  it('transfer (Plan 7, ruling 4): a confirmed adult\'s own row, a team member\'s only as captain, never on race day', () => {
    assert.ok(entryActions(row({ role: 'adult' }), open).includes('transfer'))
    assert.ok(entryActions(row(), { ...open, closed: true }).includes('transfer'), 'after close too: the organizer transfers until the race day')
    assert.ok(!entryActions(row(), { ...open, raceDay: true }).includes('transfer'))
    assert.ok(!entryActions(row({ role: 'minor' }), open).includes('transfer'))
    assert.ok(!entryActions(row({ status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0 }), open).includes('transfer'))
    const member = row({ categoryId: 'c2', team: { id: 't' } })
    assert.ok(!entryActions(member, open).includes('transfer'))
    assert.ok(entryActions(member, { ...open, isCaptain: true }).includes('transfer'))
    assert.ok(!entryActions(member, { ...open, isCaptain: true, isTeamRow: true }).includes('transfer'))
    for (const [status, statusKey] of [['cancelled', 'cancelled'], ['transferred_out', 'transferred'], ['transferred_out', 'withdraw_on_host']]) {
      assert.ok(!entryActions(row({ status, statusKey }), open).includes('transfer'), statusKey)
    }
  })
  it('CC-90: „Zmień konkurencję” for a confirmed individual entry before close only', () => {
    assert.ok(entryActions(row(), open).includes('change_competition'))
    assert.ok(entryActions(row({ statusKey: 'free', paidAmount: 0, lines: [] }), open).includes('change_competition'))
    assert.ok(entryActions(row({ paidOffline: true, statusKey: 'paid_offline' }), open).includes('change_competition'))
    assert.ok(entryActions(row({ role: 'minor' }), open).includes('change_competition'))
    assert.ok(!entryActions(row(), { ...open, closed: true }).includes('change_competition'))
    assert.ok(!entryActions(row({ status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0 }), open).includes('change_competition'))
    const member = row({ categoryId: 'c2', team: { id: 't' } })
    assert.ok(!entryActions(member, open).includes('change_competition'))
    assert.ok(!entryActions(member, { ...open, isCaptain: true }).includes('change_competition'))
    assert.ok(!entryActions(member, { ...open, isCaptain: true, isTeamRow: true }).includes('change_competition'))
    assert.ok(!entryActions(row({ refundPending: true }), open).includes('change_competition'))
    for (const [status, statusKey] of [['cancelled', 'cancelled'], ['transferred_out', 'transferred'], ['expired', 'expired']]) {
      assert.ok(!entryActions(row({ status, statusKey }), open).includes('change_competition'), statusKey)
    }
  })
  it('CC-91: „Zmień konkurencję” only with another visible individual competition to go to', async () => {
    const { otherIndividualCompetition } = await import('../../src/lib/entriesModel.js')
    assert.ok(!entryActions(row(), { ...open, hasChangeTarget: false }).includes('change_competition'))
    const one = [{ id: 'c1', kind: 'individual' }]
    assert.equal(otherIndividualCompetition(one, 'c1'), false)
    assert.equal(otherIndividualCompetition([...one, { id: 't1', kind: 'team' }], 'c1'), false, 'a team competition is no target')
    assert.equal(otherIndividualCompetition([...one, { id: 'c2', kind: 'individual' }], 'c1'), true)
    assert.equal(otherIndividualCompetition([], 'c1'), false)
  })
  it('CC-90: an open surcharge replaces „Zmień konkurencję” with its reminder and its cancel', () => {
    const surcharge = { orderId: 'o2', toCompetition: 'Bieg 21 km', grosze: 4000, expiresAt: '2026-12-01T10:00:00Z' }
    assert.deepEqual(entryActions(row({ surcharge }), open),
      ['edit', 'surcharge_remind', 'surcharge_cancel', 'message', 'partner', 'transfer', 'refund', 'cancel'])
    // Online payment stops an hour before close: no reminder, the cancel stays.
    const late = entryActions(row({ surcharge }), { ...open, payingClosed: true })
    assert.ok(!late.includes('surcharge_remind') && late.includes('surcharge_cancel'))
    assert.ok(entryActions(row({ surcharge }), { ...open, closed: true }).includes('surcharge_cancel'))
    assert.equal(actionLabel('change_competition', row()), 'Zmień konkurencję')
    assert.equal(actionLabel('surcharge_remind', row()), 'Przypomnij o dopłacie')
    assert.equal(actionLabel('surcharge_cancel', row()), 'Anuluj dopłatę')
  })
  it('a transferred entry\'s money is not refunded from its old row', () => {
    assert.ok(!entryActions(row({ status: 'transferred_out', statusKey: 'transferred' }), open).includes('refund'))
  })
  it('the payment items stop an hour before close, as the server does (paying_closed)', () => {
    const awaiting = row({ status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0 })
    assert.deepEqual(entryActions(awaiting, { ...open, payingClosed: true }), ['edit', 'message', 'partner', 'cancel'])
  })
  it('no payment reminder in a full competition, which the server refuses (D6-27); the extension stays', () => {
    const awaiting = row({ status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0 })
    assert.deepEqual(entryActions(awaiting, { ...open, full: true }), ['edit', 'extend', 'message', 'partner', 'cancel'])
  })
  it('a finished row offers nothing', () => {
    for (const [status, statusKey] of [['expired', 'expired'], ['transferred_out', 'transferred']]) {
      assert.deepEqual(entryActions(row({ status, statusKey, paidAmount: 0 }), open), [])
    }
    assert.deepEqual(entryActions(row({ status: 'pending_payment', statusKey: 'expired', paidAmount: 0 }), { ...open, isTeamRow: true }), [])
  })
})

describe('the panel\'s tiles and chips (O-50)', () => {
  const counts = (over = {}) => ({
    listed: { people: 31, teams: 2 }, capacity: { people: 50, teams: 10 }, awaitingConsent: 3,
    byStatus: { paid: 30, awaiting: 4, free: 1 },
    perCompetition: [{ kind: 'individual', capacity: 50, listed: 31, awaiting: 4 }, { kind: 'team', capacity: 10, listed: 2, awaiting: 0 }],
    ...over,
  })

  it('„NA LIŚCIE” keeps people and teams apart, and shows one kind alone', () => {
    assert.equal(listedTile(counts()), '31 / 50 · 2 / 10 DRUŻYN')
    assert.equal(listedTile(counts({ perCompetition: [{ kind: 'individual' }] })), '31 / 50')
    assert.equal(listedTile(counts({ perCompetition: [{ kind: 'team' }], capacity: { people: 0, teams: 1 } })), '2 / 1 DRUŻYNA')
    assert.equal(listedTile(counts({ perCompetition: [{ kind: 'team' }], capacity: { people: 0, teams: 3 } })), '2 / 3 DRUŻYNY')
  })

  it('„BRAK MIEJSC” only where a full competition holds an unpaid entry', () => {
    assert.equal(noPlacesForAwaiting(counts()), false)
    assert.equal(noPlacesForAwaiting(counts({ perCompetition: [{ kind: 'individual', capacity: 2, listed: 2, awaiting: 1 }] })), true)
    assert.equal(noPlacesForAwaiting(counts({ perCompetition: [{ kind: 'individual', capacity: 2, listed: 2, awaiting: 0 }] })), false)
  })

  it('competition chips count rows, and a team competition its teams', () => {
    const rows = [
      row({ id: 'a' }), row({ id: 'b' }),
      row({ id: 'c', categoryId: 'c2', team: { id: 't1' } }), row({ id: 'd', categoryId: 'c2', team: { id: 't1' } }),
      row({ id: 'e', categoryId: 'c2', team: { id: 't2' } }),
    ]
    assert.deepEqual(competitionChips(rows, COMPETITIONS).map((c) => c.label), ['Wszystkie · 5', 'Bieg 9 km · 2', 'Sztafeta · 2 drużyny'])
    assert.deepEqual(competitionChips([], COMPETITIONS).map((c) => c.label), ['Wszystkie · 0', 'Bieg 9 km · 0', 'Sztafeta · 0 drużyn'])
  })

  it('a released team is not counted; its people and a cancelled member count as people', () => {
    const rows = [
      row({ id: 'c', categoryId: 'c2', team: { id: 't1' } }), row({ id: 'd', categoryId: 'c2', team: { id: 't1' } }),
      row({ id: 'x', categoryId: 'c2', status: 'cancelled', statusKey: 'cancelled', team: { id: 't1' } }),
      row({ id: 'e', categoryId: 'c2', status: 'cancelled', statusKey: 'cancelled', team: { id: 't2' } }),
    ]
    assert.equal(competitionChips(rows, COMPETITIONS, [{ id: 't1' }])[2].label, 'Sztafeta · 1 drużyna · 2 os.')
  })

  it('status chips: „Do wycofania w pomiarze” only when somebody is to be withdrawn', () => {
    const labels = (c) => statusChips(c).map((x) => x.label)
    assert.deepEqual(labels(counts()), ['Wszystkie', 'Opłacone · 30', 'Czeka na wpłatę · 4', 'Czeka na zgody · 3', 'Wygasłe · 0', 'Anulowane · 0'])
    assert.ok(labels(counts({ byStatus: { withdraw_on_host: 2 } })).includes('Do wycofania w pomiarze · 2'))
    assert.equal(statusChips(counts()).find((c) => c.label.startsWith('Czeka na zgody')).key, AWAITING_CONSENT)
  })

  it('⋯ labels: the captain for a team row, the unpaid cancel by its own name', () => {
    assert.equal(actionLabel('message', row()), 'Napisz do zawodnika')
    assert.equal(actionLabel('message', row(), { isTeamRow: true }), 'Napisz do kapitana')
    assert.equal(actionLabel('cancel', row()), 'Anuluj zgłoszenie')
    assert.equal(actionLabel('cancel', row({ statusKey: 'awaiting' })), 'Anuluj nieopłacone zgłoszenie')
    assert.equal(actionLabel('partner', row()), 'Partner')
    assert.equal(actionLabel('transfer', row()), 'Przekaż pakiet')
    for (const a of ['edit', 'remind_payment', 'extend', 'remind_consent', 'consent_office', 'refund', 'rename_team', 'squad']) {
      assert.ok(actionLabel(a, row()))
    }
    assert.throws(() => actionLabel('nope', row()))
  })
})

describe('actionLabel', () => {
  it('cancel on a team row or the captain\'s own row cancels the team', () => {
    assert.equal(actionLabel('cancel', row(), { isTeamRow: true }), 'Anuluj drużynę')
    assert.equal(actionLabel('cancel', row(), { isCaptain: true }), 'Anuluj drużynę')
    assert.equal(actionLabel('cancel', row()), 'Anuluj zgłoszenie')
    assert.equal(actionLabel('cancel', row({ statusKey: 'awaiting' })), 'Anuluj nieopłacone zgłoszenie')
  })
})

describe('extendChoices (ExtendDialog)', () => {
  const now = new Date('2026-11-01T12:00:00Z')
  const at = (days) => new Date(now.getTime() + days * 86_400_000).toISOString()
  const untils = (o) => extendChoices({ now, ...o }).map((c) => c.until?.toISOString() ?? null)

  const margin = 10 * 60_000
  it('+ 7 and + 14 days count from the current deadline, never past 14 days from now less a margin for the clock', () => {
    assert.deepEqual(untils({ expiresAt: at(2), closesAt: at(30) }),
      [at(9), new Date(now.getTime() + 14 * 86_400_000 - margin).toISOString(), null])
  })
  it('every choice is capped at closes_at; one landing where an earlier one does is disabled', () => {
    assert.deepEqual(untils({ expiresAt: at(2), closesAt: at(5) }), [at(5), null, null])
    assert.deepEqual(untils({ expiresAt: at(1), closesAt: at(10) }), [at(8), at(10), null])
  })
  it('a choice that would not move the deadline forward is disabled', () => {
    assert.deepEqual(untils({ expiresAt: at(5), closesAt: at(5) }), [null, null, null])
  })
})

describe('partnerChips (B3 „Partnerzy”)', () => {
  const partners = [{ id: 'p1', name: 'Sklep Biegacz', count: 1 }, { id: 'p2', name: 'Radio Piekary', count: 0 }]
  it('„Wszyscy” and one chip per partner with the server\'s live count (9b I-1): never a cancelled or transferred-out row', () => {
    const rows = [
      row({ id: 'a', partnerId: 'p1' }),
      row({ id: 'b', partnerId: 'p1', status: 'cancelled', statusKey: 'cancelled' }),
      row({ id: 'c', partnerId: 'p1', status: 'transferred_out', statusKey: 'transferred' }),
    ]
    assert.deepEqual(partnerChips(rows, partners), [
      { id: null, label: 'Wszyscy' }, { id: 'p1', label: 'Sklep Biegacz · 1' }, { id: 'p2', label: 'Radio Piekary · 0' },
    ])
    // The filter still shows every row the partner is on.
    assert.deepEqual(filterEntries(rows, { partnerId: 'p1' }).map((r) => r.id), ['a', 'b', 'c'])
  })
  it('none without partners', () => assert.deepEqual(partnerChips([row()], []), []))
})

describe('filterEntries by extra', () => {
  const rows = [
    row({ id: 'a', extras: [{ extraId: 'e1' }, { extraId: 'e2' }] }),
    row({ id: 'b', extras: [{ extraId: 'e2' }] }),
    row({ id: 'c' }),
  ]
  it('extraId filters rows holding that extra', () => {
    assert.deepEqual(filterEntries(rows, { extraId: 'e1' }).map((r) => r.id), ['a'])
    assert.deepEqual(filterEntries(rows, { extraId: 'e2' }).map((r) => r.id), ['a', 'b'])
  })
})

describe('transferTargets (TransferDialog)', () => {
  const competitions = [
    { id: 'c1', name: 'Bieg 9 km', kind: 'individual' }, { id: 'c3', name: 'NW 9 km', kind: 'individual' }, { id: 'c2', name: 'Sztafeta', kind: 'team' },
  ]
  it('the competitions the server names at the same price, in the event\'s order, the own one first selected', () => {
    assert.deepEqual(transferTargets(row({ transferTo: ['c3', 'c1'] }), competitions).map((c) => c.id), ['c1', 'c3'])
  })
  it('the own competition stays offered when it is hidden (9b I-2): apply_transfer allows a move within it', () => {
    const r = row({ categoryId: 'c9', competition: 'Ukryty 9 km', transferTo: ['c9', 'c1'] })
    assert.deepEqual(transferTargets(r, competitions), [{ id: 'c9', name: 'Ukryty 9 km' }, { id: 'c1', name: 'Bieg 9 km', kind: 'individual' }])
  })
  it('without the server\'s list, the row\'s own competition only', () => {
    assert.deepEqual(transferTargets(row(), competitions).map((c) => c.id), ['c1'])
  })
})

describe('transferRecipients (TransferDialog: pick a person already on the list)', () => {
  const holder = row({ id: 'h', name: 'Łukasz Górnicki', orderId: 'o0' })
  const rows = [
    holder,
    row({ id: 'paid', name: 'Anna Paid', orderId: 'o1' }),
    row({ id: 'solo', name: 'Zofia Solo', status: 'pending_payment', statusKey: 'awaiting', role: 'self', orderId: 'o2', phone: '600100200', iceName: null }),
    row({ id: 'g1', name: 'Ewa Grupa', status: 'pending_payment', statusKey: 'awaiting', orderId: 'o3' }),
    row({ id: 'g2', name: 'Adam Grupa', status: 'pending_payment', statusKey: 'awaiting', role: 'adult', orderId: 'o3' }),
    row({ id: 'kid', name: 'Mała Kid', status: 'pending_payment', statusKey: 'awaiting', role: 'minor', orderId: 'o4' }),
    row({ id: 'team', name: 'Kapitan Drużyny', status: 'pending_payment', statusKey: 'awaiting', orderId: 'o5', team: { id: 't' } }),
    row({ id: 'gone', name: 'Stary Anulowany', status: 'cancelled', orderId: 'o6' }),
  ]
  const byId = Object.fromEntries(transferRecipients(rows, holder).map((r) => [r.id, r]))

  it('lists every live entry but the holder, the ones that can take the package first', () => {
    const list = transferRecipients(rows, holder)
    assert.deepEqual(list.map((r) => r.id), ['solo', 'paid', 'g1', 'g2', 'kid', 'team'])
  })
  it('an unpaid adult alone in their order can be picked', () => assert.equal(byId.solo.reason, null))
  it('a paid entry cannot: apply_transfer refuses it as duplicate', () => assert.equal(byId.paid.reason, 'Opłacone'))
  it('an unpaid entry in a group order cannot: apply_transfer refuses pending_elsewhere', () => {
    assert.equal(byId.g1.reason, 'W zamówieniu grupowym')
    assert.equal(byId.g2.reason, 'W zamówieniu grupowym')
  })
  it('a child cannot (recipient_minor), nor a team entry', () => {
    assert.equal(byId.kid.reason, 'Dziecko')
    assert.equal(byId.team.reason, 'Drużyna')
  })
  it('a picked entry fills the whole person, nulls as empty strings', () => {
    assert.deepEqual(transferPersonFrom(rows[2]), {
      firstName: 'Anna', lastName: 'Nowak', birthDate: '', gender: '', email: 'anna@example.pl',
      phone: '600100200', city: '', club: '', iceName: '', icePhone: '', nationality: '',
    })
  })
})

describe('TP-43 a child awaiting a parent who is not the captain', () => {
  it('the menu offers the reminder and the paper consent, worded for a guardian', () => {
    const child = row({ role: 'minor', consentState: 'awaiting', status: 'confirmed', statusKey: 'free' })
    const actions = entryActions(child)
    assert.ok(actions.includes('remind_consent'))
    assert.ok(actions.includes('consent_office'))
    assert.equal(actionLabel('remind_consent', child), 'Przypomnij opiekunowi o zgodzie')
    assert.equal(actionLabel('consent_office', child), 'Zgoda opiekuna na papierze')
    assert.equal(actionLabel('consent_office', row({ role: 'adult' })), 'Regulamin podpisany w biurze')
  })
})

describe('„Opłacone poza systemem” (OP-9, OP-10)', () => {
  const open = { closed: false, raceDay: false, isTeamRow: false }
  const awaiting = row({ status: 'pending_payment', statusKey: 'awaiting', paidAmount: 0, orderId: 'o1' })
  const offline = row({ statusKey: 'paid_offline', paidOffline: true, offlineNote: 'gotówka', orderId: 'o1' })

  it('offered on an unpaid entry of an order, also lapsed or expired and after close, never on race day', () => {
    assert.ok(entryActions(awaiting, open).includes('mark_paid_offline'))
    assert.ok(entryActions(awaiting, { ...open, closed: true }).includes('mark_paid_offline'))
    assert.ok(entryActions({ ...awaiting, statusKey: 'expired' }, open).includes('mark_paid_offline'))
    assert.deepEqual(entryActions(row({ status: 'expired', statusKey: 'expired', paidAmount: 0, orderId: 'o1' }), open), ['mark_paid_offline'])
    assert.ok(!entryActions(awaiting, { ...open, raceDay: true }).includes('mark_paid_offline'))
    assert.ok(!entryActions({ ...awaiting, orderId: null }, open).includes('mark_paid_offline'))
    assert.ok(!entryActions(awaiting, { ...open, full: true }).includes('mark_paid_offline'), 'the server refuses full')
    for (const statusKey of ['paid', 'free', 'cancelled']) {
      assert.ok(!entryActions(row({ statusKey, orderId: 'o1' }), open).includes('mark_paid_offline'), statusKey)
    }
  })
  it('an offline-paid entry: its note can be changed, nothing can be refunded through dpay, „Anuluj” stays', () => {
    const actions = entryActions(offline, open)
    assert.ok(actions.includes('offline_note'))
    assert.ok(actions.includes('cancel'))
    assert.ok(!actions.includes('refund'))
    assert.ok(!actions.includes('mark_paid_offline'))
  })
  it('its money is not the club\'s online income', () => {
    assert.equal(entryCounts([row(), offline], COMPETITIONS).clubIncome, 6000)
  })
  it('the income tile\'s line counts orders in Polish forms, and says nothing when none', () => {
    const pln = (g) => `${(g / 100).toFixed(2).replace('.', ',')} zł`
    assert.equal(offlineIncomeNote({ offlineTotal: 0, offlineOrders: 0 }, pln), null)
    assert.equal(offlineIncomeNote(null, pln), null)
    assert.equal(offlineIncomeNote({ offlineTotal: 20000, offlineOrders: 1 }, pln).join(' '), 'poza systemem: 200,00 zł (1 zgłoszenie)')
    assert.equal(offlineIncomeNote({ offlineTotal: 12000, offlineOrders: 2 }, pln).join(' '), 'poza systemem: 120,00 zł (2 zgłoszenia)')
    assert.equal(offlineIncomeNote({ offlineTotal: 30000, offlineOrders: 5 }, pln).join(' '), 'poza systemem: 300,00 zł (5 zgłoszeń)')
  })
  it('a status chip only while some entry was paid outside the system; labels', () => {
    const base = { listed: { people: 1, teams: 0 }, capacity: { people: 5, teams: 0 }, awaitingConsent: 0, perCompetition: [] }
    assert.ok(!statusChips({ ...base, byStatus: { paid: 1 } }).some((c) => c.key === 'paid_offline'))
    assert.equal(statusChips({ ...base, byStatus: { paid_offline: 2 } }).find((c) => c.key === 'paid_offline').label, 'Poza systemem · 2')
    assert.equal(actionLabel('mark_paid_offline', awaiting), 'Opłacone poza systemem')
    assert.equal(actionLabel('offline_note', offline), 'Notatka o wpłacie')
  })
})

describe('extraChips (B3 „Dodatki”)', () => {
  it('extraChips is empty without extras', () => {
    assert.deepEqual(extraChips([]), [])
    assert.deepEqual(extraChips(undefined), [])
  })
  it('extraChips labels name and unit count', () => {
    assert.deepEqual(extraChips([{ id: 'x1', name: 'Koszulka', count: 3 }, { id: 'x2', name: 'Medal', count: 0 }]), [
      { id: null, label: 'Wszystkie' }, { id: 'x1', label: 'Koszulka · 3' }, { id: 'x2', label: 'Medal · 0' },
    ])
  })
})

describe('e-mail delivery issues (spec §4)', () => {
  const issue = (over = {}) => ({
    kind: 'order_confirmation', toRole: 'buyer', outcome: 'blocked', reason: null, at: '2026-11-23T10:00:00Z',
    label: 'E-mail nie dotarł: potwierdzenie zapisu — odrzucony przez serwer odbiorcy (23.11) (do płacącego)',
    canResend: true, canEdit: false, ...over,
  })
  const blocked = row({ id: 'x', deliveryIssues: [issue()] })
  const bounced = row({ id: 'y', role: 'adult', deliveryIssues: [issue({ kind: 'consent_request', toRole: 'runner', outcome: 'bounced', canResend: false, canEdit: true })] })
  const clean = row({ id: 'z', deliveryIssues: [] })

  it('offers „Wyślij ponownie” only when an issue can be sent again', () => {
    assert.ok(entryActions(blocked).includes('resend_email'))
    assert.ok(!entryActions(bounced).includes('resend_email'))
    assert.ok(!entryActions(clean).includes('resend_email'))
    assert.ok(!entryActions(row()).includes('resend_email'))
  })
  it('offers „Popraw e-mail” only when an issue\'s address can be corrected', () => {
    assert.ok(entryActions(bounced).includes('edit_email'))
    assert.ok(!entryActions(blocked).includes('edit_email'))
    assert.ok(!entryActions(clean).includes('edit_email'))
  })
  it('never on a team row: the person rows hold them', () => {
    assert.ok(!entryActions(blocked, { isTeamRow: true }).includes('resend_email'))
    assert.ok(!entryActions(bounced, { isTeamRow: true }).includes('edit_email'))
  })
  it('stays offered on a row that is no longer live (a confirmation of an expired order is still the issue)', () => {
    const lapsed = row({ status: 'cancelled', statusKey: 'cancelled', deliveryIssues: [issue()] })
    assert.ok(entryActions(lapsed).includes('resend_email'))
  })
  it('„Popraw e-mail” only on a live entry (organizer_edit_email refuses not_live)', () => {
    for (const over of [{ status: 'cancelled', statusKey: 'cancelled' }, { status: 'expired', statusKey: 'expired' },
      { status: 'pending_payment', statusKey: 'expired' }]) {
      assert.ok(!entryActions({ ...bounced, ...over }).includes('edit_email'), JSON.stringify(over))
    }
    assert.ok(entryActions({ ...bounced, status: 'pending_payment', statusKey: 'awaiting' }).includes('edit_email'))
  })
  it('labels', () => {
    assert.equal(actionLabel('resend_email', blocked), 'Wyślij ponownie')
    assert.equal(actionLabel('edit_email', bounced), 'Popraw e-mail')
  })
  it('the filter emailIssues keeps the rows with an open issue', () => {
    assert.deepEqual(filterEntries([blocked, bounced, clean, row({ id: 'w' })], { emailIssues: true }).map((r) => r.id), ['x', 'y'])
    assert.deepEqual(filterEntries([blocked, clean], { emailIssues: false }).map((r) => r.id), ['x', 'z'])
  })
  it('entryCounts counts the rows with an open issue', () => {
    assert.equal(entryCounts([blocked, bounced, clean, row({ id: 'w' })], COMPETITIONS).deliveryIssues, 2)
  })
  it('the chip „Problemy z e-mailem (N)” only while N > 0', () => {
    assert.deepEqual(emailIssueChip({ deliveryIssues: 2 }), { label: 'Problemy z e-mailem (2)' })
    assert.equal(emailIssueChip({ deliveryIssues: 0 }), null)
  })
  it('the issue line says „popraw adres” when only a corrected address helps', () => {
    assert.equal(issueLineText(bounced.deliveryIssues[0]), `${bounced.deliveryIssues[0].label} — popraw adres`)
    assert.equal(issueLineText(blocked.deliveryIssues[0]), blocked.deliveryIssues[0].label)
    assert.equal(issueLineText(issue({ canResend: false, canEdit: false })), issue().label)
  })
})

describe('refundCancelsEntry (the dialog „i anuluj zgłoszenie”, as finish_organizer_refund decides)', () => {
  const plain = { lines: [{ id: 'e', kind: 'entry', amount: 6000, refunded: 0 }, { id: 'x', kind: 'extra', amount: 4500, refunded: 0 }] }
  const gift = (surchargeRefunded = 0) => ({ lines: [
    { id: 'e', kind: 'entry', amount: 0, refunded: 0 },
    { id: 's', kind: 'surcharge', amount: 2000, refunded: surchargeRefunded },
    { id: 'v', kind: 'voucher', amount: 10000, refunded: 0, gift: true },
  ] })
  it('an ordinary entry: the whole entry line cancels, an extra never counts', () => {
    assert.equal(refundCancelsEntry(plain, { e: 6000 }), true)
    assert.equal(refundCancelsEntry(plain, { e: 6000, x: 4500 }), true)
    assert.equal(refundCancelsEntry(plain, { e: 5000 }), false)
    assert.equal(refundCancelsEntry(plain, { x: 4500 }), false)
  })
  it('a gift entry: the voucher line and the paid surcharge both back → cancels', () => {
    assert.equal(refundCancelsEntry(gift(), { s: 2000, v: 10000 }), true)
  })
  it('a gift entry: the surcharge alone → no warning (the voucher money is still the entry\'s)', () => {
    assert.equal(refundCancelsEntry(gift(), { s: 2000 }), false)
  })
  it('a gift entry: the voucher line alone while a paid surcharge remains → no warning', () => {
    assert.equal(refundCancelsEntry(gift(), { v: 10000 }), false)
  })
  it('a gift entry whose surcharge is already back: the voucher line cancels; without a surcharge too', () => {
    assert.equal(refundCancelsEntry(gift(2000), { v: 10000 }), true)
    const noSurcharge = { lines: [{ id: 'e', kind: 'entry', amount: 0, refunded: 0 }, { id: 'v', kind: 'voucher', amount: 10000, refunded: 0, gift: true }] }
    assert.equal(refundCancelsEntry(noSurcharge, { v: 10000 }), true)
    assert.equal(refundCancelsEntry(noSurcharge, { v: 1000 }), false)
  })
  it('an unconfirmed refund cancels nothing yet', () => {
    assert.equal(refundCancelsEntry({ ...plain, refundUnconfirmed: 1000 }, { e: 6000 }), false)
  })
  it('entryLines: the entry\'s money the dialog does not offer (the gift voucher list) still counts', () => {
    const voucherOnly = (entryLines) => ({ lines: [{ id: 'v', kind: 'voucher', amount: 10000, refunded: 0, gift: true }], entryLines })
    assert.equal(refundCancelsEntry(voucherOnly([{ id: 'e', kind: 'entry', amount: 0, refunded: 0 }]), { v: 10000 }), true)
    assert.equal(refundCancelsEntry(voucherOnly([
      { id: 'e', kind: 'entry', amount: 0, refunded: 0 }, { id: 's', kind: 'surcharge', amount: 2000, refunded: 0 },
    ]), { v: 10000 }), false)
    assert.equal(refundCancelsEntry(voucherOnly([{ id: 's', kind: 'surcharge', amount: 2000, refunded: 2000 }]), { v: 10000 }), true)
  })
})

describe('refundFeeNote (RefundDialog: who gets the money back)', () => {
  const lines = [
    { id: 'e', kind: 'entry', amount: 6000, refunded: 0 },
    { id: 'v', kind: 'voucher', amount: 10000, refunded: 0, gift: true },
  ]
  const row = { paidAmount: 16000, lines }
  it('an entry line: the runner', () => {
    assert.equal(refundFeeNote(row, { e: 6000 }, false),
      'Prowizja operatora płatności: 1,44 zł za wpłatę + 0,54 zł za zwrot. Zawodnik dostaje pełną kwotę zwrotu, prowizję doliczamy do faktury LESZY.RUN.')
  })
  it('a gift voucher line only: the voucher\'s buyer; a charity event names no invoice', () => {
    assert.equal(refundFeeNote(row, { v: 10000 }, true),
      'Prowizja operatora płatności: 1,44 zł za wpłatę + 0,90 zł za zwrot. Kupujący voucher dostaje pełną kwotę zwrotu.')
  })
  it('both: each gets their full amount', () => {
    assert.match(refundFeeNote(row, { e: 6000, v: 10000 }, false), /Zawodnik i kupujący voucher dostają pełne kwoty zwrotu, prowizję/)
  })
})

describe('SH-78 shop purchases in the panel', () => {
  const order = {
    orderId: 'o', buyerName: 'Ola Leśna', total: 19500, refunded: 8000, status: 'paid', refundable: true,
    lines: [
      { id: 'a', kind: 'extra', name: 'Koszulka M ×2', amount: 16000, refunded: 8000 },
      { id: 'b', kind: 'extra', name: 'Kubek', amount: 3500, refunded: 3500 },
    ],
  }
  it('the refund row holds only the products with money left, and never cancels an entry', () => {
    const row = shopRefundRow(order)
    assert.deepEqual([row.id, row.name, row.paidAmount], [null, 'Ola Leśna', 19500])
    assert.deepEqual(row.lines.map((l) => l.id), ['a'])
    assert.equal(refundCancelsEntry(row, { a: 8000 }), false)
    assert.match(refundFeeNote(row, { a: 8000 }, false), /\. Kupujący dostaje pełną kwotę zwrotu, prowizję doliczamy/)
  })
  it('the shop is a line of its own under the income, only while a purchase is paid', () => {
    const pln = (g) => `${(g / 100).toFixed(2).replace('.', ',')} zł`
    assert.equal(shopIncomeNote([], 0, pln), null)
    assert.equal(shopIncomeNote([{ status: 'awaiting' }], 0, pln), null)
    assert.deepEqual(shopIncomeNote([{ status: 'refunded' }], 0, pln), ['sklepik:', '0,00 zł'])
    assert.deepEqual(shopIncomeNote([order], 8000, pln), ['sklepik:', '80,00 zł'])
  })
})
