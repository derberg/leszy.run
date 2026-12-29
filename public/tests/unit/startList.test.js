import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NO_CLUB, activeFilterCount, filterStartList, splitStartList, startListCountText, startListFilterOptions, startListView } from '../../src/lib/startList.js'

// The snapshot start_list() returns. Entries awaiting payment are listed by name
// with payment 'awaiting' (2026-11-22) and counted per competition as `awaiting`.
const SNAP = {
  version: 'v1',
  competitions: [
    { categoryId: 'c1', name: 'Bieg 9 km', capacity: 80, paid: 32, free: 0, awaiting: 2 },
    { categoryId: 'c2', name: 'Bieg 3 km', capacity: 40, paid: 21, free: 0, awaiting: 0 },
    { categoryId: 'c3', name: 'Dzieci 1 km', capacity: 20, paid: 0, free: 5, awaiting: 0 },
  ],
  entries: [
    { name: 'Agnieszka Mazur', club: 'ZATYRANI', categoryId: 'c1', competition: 'Bieg 9 km', ageGroupLabel: 'K40–49', payment: 'paid' },
    { name: 'Paweł Zieliński', club: 'KB Sośnica', categoryId: 'c2', competition: 'Bieg 3 km', ageGroupLabel: null, payment: 'paid' },
    { name: 'Zosia Mała', club: null, categoryId: 'c3', competition: 'Dzieci 1 km', ageGroupLabel: 'Dzieci I', payment: 'free' },
  ],
}

const FREE_EVENT = {
  competitions: [{ categoryId: 'f1', name: 'Bieg 5 km', capacity: 50, paid: 0, free: 3, awaiting: 0 }],
  entries: [{ name: 'Ola Leśna', club: null, categoryId: 'f1', competition: 'Bieg 5 km', ageGroupLabel: 'K open', payment: 'free' }],
}

describe('startListView (RA8 columns, ruling P3-R14)', () => {
  it('per competition: paid entries of capacity (P3-R15), the bars, „+N czeka na wpłatę” as a count only', () => {
    const v = startListView(SNAP, { paidEvent: true })
    assert.deepEqual(v.competitions[0], {
      categoryId: 'c1', name: 'Bieg 9 km', label: 'Bieg 9 km', isKids: false, taken: 32, capacity: 80, paidPct: 40, freePct: 0,
      heldPct: 0, paidLabel: '32 opłacone', freeLabel: null, awaitingLabel: '+2 czekają na wpłatę', heldLabel: null,
    })
    assert.equal(v.competitions[1].awaitingLabel, null)
  })

  it('places held by paid gift vouchers: named per competition and in the header, never counted as entries', () => {
    const v = startListView(SNAP, { paidEvent: true, held: { c1: 1, c3: 0, nope: 4 } })
    assert.equal(v.competitions[0].taken, 32)
    assert.equal(v.competitions[0].paidLabel, '32 opłacone')
    assert.equal(v.competitions[0].heldLabel, '1 z vouchera')
    assert.equal(v.competitions[0].heldPct, 1.3)
    assert.equal(v.competitions[1].heldLabel, null)
    assert.equal(v.header, '53 opłacone · 5 bez opłaty · +2 czekają na wpłatę · 1 z vouchera')
    const snap = { competitions: [{ categoryId: 'c', name: 'B', capacity: 10, paid: 9, free: 0, awaiting: 0 }], entries: [] }
    const two = startListView(snap, { paidEvent: true, held: { c: 2 } })
    assert.equal(two.competitions[0].heldLabel, '2 z voucherów')
    assert.equal(two.competitions[0].heldPct, 10, 'the bar never passes 100%')
    assert.equal(startListView(snap, { paidEvent: true, held: { c: 5 } }).header, '9 opłaconych · 5 z voucherów')
    assert.equal(startListView(snap, { paidEvent: true }).header, '9 opłaconych', 'no held: unchanged')
  })

  it('a 0 zł competition of a paid event is never „opłacone”: its runners are counted as free', () => {
    const c = startListView(SNAP, { paidEvent: true }).competitions[2]
    assert.equal(c.paidLabel, null)
    assert.equal(c.freeLabel, '5 bez opłaty')
    assert.equal(c.paidPct, 0)
    assert.equal(c.freePct, 25)
  })

  it('the header of a paid event: opłacone, the free ones and the awaiting count', () => {
    assert.equal(startListView(SNAP, { paidEvent: true }).header, '53 opłacone · 5 bez opłaty · +2 czekają na wpłatę')
    assert.equal(startListView({ competitions: [], entries: [] }, { paidEvent: true }).header, '0 opłaconych')
  })

  it('counts take their Polish form (M5): 1 opłacone / +1 czeka, 5 opłaconych / +5 czeka, 12 opłaconych', () => {
    const snap = (paid, awaiting) => ({ competitions: [{ categoryId: 'c', name: 'B', capacity: 50, paid, free: 0, awaiting }], entries: [] })
    assert.equal(startListView(snap(1, 1), { paidEvent: true }).header, '1 opłacone · +1 czeka na wpłatę')
    assert.equal(startListView(snap(5, 5), { paidEvent: true }).header, '5 opłaconych · +5 czeka na wpłatę')
    assert.equal(startListView(snap(12, 3), { paidEvent: true }).header, '12 opłaconych · +3 czekają na wpłatę')
    assert.equal(startListView(snap(1, 1), { paidEvent: true }).competitions[0].paidLabel, '1 opłacone')
    const free = (n) => ({ competitions: [{ categoryId: 'f', name: 'B', capacity: 50, paid: 0, free: n, awaiting: 0 }], entries: [] })
    assert.equal(startListView(free(1), { paidEvent: false }).header, '1 osoba zapisana')
    assert.equal(startListView(free(5), { paidEvent: false }).header, '5 osób zapisanych')
  })

  it('a free event: „N osoby zapisane”, no badge, nothing about payment anywhere', () => {
    const v = startListView(FREE_EVENT, { paidEvent: false })
    assert.equal(v.header, '3 osoby zapisane')
    assert.equal(v.entries[0].badge, null)
    assert.equal(v.competitions[0].paidLabel, null)
    assert.equal(v.competitions[0].freeLabel, null)
    assert.ok(!JSON.stringify(v).includes('opłac'))
  })

  it('each entry: name, club, competition · category, no town; „opłacone” only for a paid entry', () => {
    const [a, b, c] = startListView(SNAP, { paidEvent: true }).entries
    assert.deepEqual(a, {
      name: 'Agnieszka Mazur', club: 'ZATYRANI', categoryId: 'c1', competition: 'Bieg 9 km',
      category: 'K40–49', gender: null, where: 'ZATYRANI', what: 'Bieg 9 km · K40–49', badge: 'opłacone',
      awaiting: false,
    })
    assert.equal(b.where, 'KB Sośnica')
    assert.equal(b.what, 'Bieg 3 km')
    assert.equal(c.badge, null)
    assert.equal(c.where, '')
  })

  it('the bars never go past 100 percent', () => {
    const v = startListView({ competitions: [{ categoryId: 'x', name: 'X', capacity: 10, paid: 9, free: 2, awaiting: 1 }], entries: [] }, { paidEvent: true })
    const c = v.competitions[0]
    assert.ok(c.paidPct + c.freePct <= 100)
  })

  it('an entry awaiting payment is listed with „czeka na wpłatę”, a person and a team; a free event shows no badge', () => {
    const snap = {
      competitions: [
        { categoryId: 'c', name: 'Bieg', kind: 'individual', capacity: 10, paid: 0, free: 0, awaiting: 1 },
        { categoryId: 't', name: 'Sztafeta', kind: 'team', capacity: 10, paid: 0, free: 0, awaiting: 1 },
      ],
      entries: [
        { name: 'Bartek Czekaj', club: null, categoryId: 'c', competition: 'Bieg', payment: 'awaiting' },
        { kind: 'team', name: 'Wilki', members: ['Ola Nowak'], size: 1, categoryId: 't', competition: 'Sztafeta', payment: 'awaiting' },
      ],
    }
    const v = startListView(snap, { paidEvent: true })
    assert.deepEqual(v.entries.map((e) => [e.badge, e.awaiting]), [['czeka na wpłatę', true], ['czeka na wpłatę', true]])
    assert.equal(v.competitions[0].taken, 0, 'still holds no place')
    assert.ok(startListView(snap, { paidEvent: false }).entries.every((e) => e.badge === null && e.awaiting === false))
  })

  it('P3-R15 entries awaiting payment hold no place: „N / limit” and the bar leave them out', () => {
    const v = startListView({ competitions: [{ categoryId: 'x', name: 'X', capacity: 2, paid: 0, free: 0, awaiting: 5 }], entries: [] }, { paidEvent: true })
    const c = v.competitions[0]
    assert.equal(c.taken, 0)
    assert.equal(c.paidPct + c.freePct, 0)
    assert.equal(c.awaitingLabel, '+5 czeka na wpłatę')
    assert.ok(!('awaitingPct' in c))
  })
})

// Plan 4 task 7 (G-42, G-43): RA8/RA8d filters over the same snapshot. start_list()
// adds `gender` and `kidsGroupLabel`; the order is start_list's (pl-PL collation).
const FULL = {
  competitions: [
    { categoryId: 'c1', name: 'Bieg 9 km', capacity: 80, paid: 3, free: 0, awaiting: 1 },
    { categoryId: 'c2', name: 'NW 9 km', capacity: 40, paid: 1, free: 0, awaiting: 0 },
    { categoryId: 'c3', name: 'Bieg dzieci', capacity: 20, isKids: true, paid: 0, free: 1, awaiting: 0 },
  ],
  entries: [
    { name: 'Agnieszka Mazur', club: 'ZATYRANI', categoryId: 'c1', competition: 'Bieg 9 km', ageGroupLabel: 'K40–49', kidsGroupLabel: null, gender: 'K', payment: 'paid' },
    { name: 'Tomasz Łoś', club: null, categoryId: 'c1', competition: 'Bieg 9 km', ageGroupLabel: 'M30–39', kidsGroupLabel: null, gender: 'M', payment: 'paid' },
    { name: 'Paweł Zieliński', club: 'KB Sośnica', categoryId: 'c1', competition: 'Bieg 9 km', ageGroupLabel: 'M30–39', kidsGroupLabel: null, gender: 'M', payment: 'paid' },
    { name: 'Grażyna Wiśniewska', club: 'Kijki Pyskowice', categoryId: 'c2', competition: 'NW 9 km', ageGroupLabel: 'K50–59', kidsGroupLabel: null, gender: 'K', payment: 'paid' },
    { name: 'Zosia Wiśniewska', club: null, categoryId: 'c3', competition: 'Bieg dzieci', ageGroupLabel: 'K dzieci', kidsGroupLabel: 'Dzieci I', gender: 'K', payment: 'free' },
  ],
}
const ALL = { categoryId: '', category: '', gender: '', club: '', q: '' }
const names = (r) => r.entries.map((e) => e.name)

describe('G-42 filterStartList (RA8/RA8d filters)', () => {
  const v = startListView(FULL, { paidEvent: true })

  it('the kids-group label is the category of a kids entry, the age group otherwise', () => {
    assert.equal(v.entries[4].category, 'Dzieci I')
    assert.equal(v.entries[4].what, 'Bieg dzieci · Dzieci I')
    assert.equal(v.entries[0].category, 'K40–49')
    assert.equal(v.entries[0].gender, 'K')
  })

  it('no filter → everyone, in start_list order; total is the whole list', () => {
    const r = filterStartList(v, ALL)
    assert.deepEqual(names(r), FULL.entries.map((e) => e.name))
    assert.equal(r.total, 5)
    assert.deepEqual(names(filterStartList(v, {})), FULL.entries.map((e) => e.name))
  })

  it('each filter alone', () => {
    assert.deepEqual(names(filterStartList(v, { ...ALL, categoryId: 'c2' })), ['Grażyna Wiśniewska'])
    assert.deepEqual(names(filterStartList(v, { ...ALL, category: 'M30–39' })), ['Tomasz Łoś', 'Paweł Zieliński'])
    assert.deepEqual(names(filterStartList(v, { ...ALL, category: 'Dzieci I' })), ['Zosia Wiśniewska'])
    assert.deepEqual(names(filterStartList(v, { ...ALL, category: 'K dzieci' })), [], 'a kids entry is filtered by its kids group')
    assert.deepEqual(names(filterStartList(v, { ...ALL, gender: 'M' })), ['Tomasz Łoś', 'Paweł Zieliński'])
    assert.deepEqual(names(filterStartList(v, { ...ALL, club: 'ZATYRANI' })), ['Agnieszka Mazur'])
    assert.deepEqual(names(filterStartList(v, { ...ALL, club: '__none' })), ['Tomasz Łoś', 'Zosia Wiśniewska'])
    assert.equal(filterStartList(v, { ...ALL, gender: 'M' }).total, 5)
  })

  it('search: name and club, case- and diacritic-insensitive; never a town', () => {
    assert.deepEqual(names(filterStartList(v, { ...ALL, q: 'wisniewska' })), ['Grażyna Wiśniewska', 'Zosia Wiśniewska'])
    assert.deepEqual(names(filterStartList(v, { ...ALL, q: 'LOS' })), ['Tomasz Łoś'])
    assert.deepEqual(names(filterStartList(startListView({ ...FULL, entries: [{ ...FULL.entries[1], town: 'Gliwice' }] }, { paidEvent: true }), { ...ALL, q: 'gliwice' })), [])
    assert.deepEqual(names(filterStartList(v, { ...ALL, q: 'sosnica' })), ['Paweł Zieliński'])
    assert.deepEqual(names(filterStartList(v, { ...ALL, q: '  kijki  ' })), ['Grażyna Wiśniewska'])
    assert.deepEqual(names(filterStartList(v, { ...ALL, q: '1985' })), [])
    assert.deepEqual(names(filterStartList(v, { ...ALL, q: 'łoś  tom' })), ['Tomasz Łoś'], 'last name first')
    assert.deepEqual(names(filterStartList(v, { ...ALL, q: 'los pawel' })), [], 'every word must match')
  })

  it('combined filters narrow; one that matches nothing gives an empty list', () => {
    assert.deepEqual(names(filterStartList(v, { ...ALL, categoryId: 'c1', gender: 'M', club: '__none' })), ['Tomasz Łoś'])
    assert.deepEqual(names(filterStartList(v, { ...ALL, gender: 'K', q: 'wisniewska', categoryId: 'c3' })), ['Zosia Wiśniewska'])
    const none = filterStartList(v, { ...ALL, categoryId: 'c2', gender: 'M' })
    assert.deepEqual(none.entries, [])
    assert.equal(none.total, 5)
  })

  it('options: competitions in card order, categories and clubs in Polish order, „Bez klubu” only when someone has no club', () => {
    const o = startListFilterOptions(v)
    assert.deepEqual(o.competitions, [{ value: 'c1', label: 'Bieg 9 km' }, { value: 'c2', label: 'NW 9 km' }, { value: 'c3', label: 'Bieg dzieci' }])
    assert.deepEqual(o.categories, ['Dzieci I', 'K40–49', 'K50–59', 'M30–39'])
    assert.deepEqual(o.genders, [{ value: 'K', label: 'Kobiety' }, { value: 'M', label: 'Mężczyźni' }])
    assert.deepEqual(o.clubs, [
      { value: 'KB Sośnica', label: 'KB Sośnica' }, { value: 'Kijki Pyskowice', label: 'Kijki Pyskowice' },
      { value: 'ZATYRANI', label: 'ZATYRANI' }, { value: '__none', label: 'Bez klubu' },
    ])
    const allClubs = startListFilterOptions(startListView({ ...FULL, entries: FULL.entries.slice(0, 1) }, { paidEvent: true }))
    assert.deepEqual(allClubs.clubs, [{ value: 'ZATYRANI', label: 'ZATYRANI' }])
  })
})

describe('G-43 a free event never mentions payment', () => {
  it('every entry free, no badge, no payment text anywhere in the view', () => {
    const snap = {
      competitions: [{ categoryId: 'f1', name: 'Bieg 5 km', capacity: 50, paid: 0, free: 2, awaiting: 0 }],
      entries: [
        { name: 'Ola Leśna', club: null, categoryId: 'f1', competition: 'Bieg 5 km', ageGroupLabel: 'K open', kidsGroupLabel: null, gender: 'K', payment: 'free' },
        { name: 'Jan Bór', club: 'ZATYRANI', categoryId: 'f1', competition: 'Bieg 5 km', ageGroupLabel: 'M open', kidsGroupLabel: null, gender: 'M', payment: 'free' },
      ],
    }
    const v = startListView(snap, { paidEvent: false })
    assert.ok(v.entries.every((e) => e.badge === null))
    const text = JSON.stringify([v, startListFilterOptions(v), filterStartList(v, {})])
    assert.ok(!/opłac|wpłat|płatn/i.test(text), text)
  })
})

describe('task 7 review fix round 1 (F4, F5)', () => {
  const v = startListView(FULL, { paidEvent: true })

  it('F5 a kids competition selected: „Dziewczynki” / „Chłopcy”; any other or none: „Kobiety” / „Mężczyźni”', () => {
    assert.deepEqual(startListFilterOptions(v, { categoryId: 'c3' }).genders, [{ value: 'K', label: 'Dziewczynki' }, { value: 'M', label: 'Chłopcy' }])
    assert.deepEqual(startListFilterOptions(v, { categoryId: 'c1' }).genders, [{ value: 'K', label: 'Kobiety' }, { value: 'M', label: 'Mężczyźni' }])
    assert.deepEqual(startListFilterOptions(v).genders.map((g) => g.label), ['Kobiety', 'Mężczyźni'])
    assert.equal(v.competitions[2].isKids, true)
  })

  it('F4 the active filter count: blank search and empty selects count for nothing', () => {
    assert.equal(activeFilterCount({}), 0)
    assert.equal(activeFilterCount({ q: '   ', categoryId: '', category: '', gender: '', club: '' }), 0)
    assert.equal(activeFilterCount({ q: 'ola', categoryId: 'c1', category: '', gender: 'K', club: '__none' }), 3)
  })
})

// Plan 5 task 8 (T-72): a confirmed team is one entry, with the first names of its people.
const TEAMS = {
  competitions: [
    { categoryId: 'c1', name: 'Bieg 9 km', kind: 'individual', capacity: 80, paid: 2, free: 0, awaiting: 0 },
    { categoryId: 't1', name: 'Sztafeta', kind: 'team', capacity: 20, paid: 2, free: 1, awaiting: 1 },
  ],
  entries: [
    { name: 'Anna Mazur', club: 'ZATYRANI', categoryId: 'c1', competition: 'Bieg 9 km', ageGroupLabel: 'K40', kidsGroupLabel: null, gender: 'K', payment: 'paid' },
    { name: 'Tomasz Łoś', club: null, categoryId: 'c1', competition: 'Bieg 9 km', ageGroupLabel: 'M30', kidsGroupLabel: null, gender: 'M', payment: 'paid' },
    { kind: 'team', name: 'Wilcze Stado', members: ['Ola', 'Piotr', 'Zosia', 'Staś'], size: 4, categoryId: 't1', competition: 'Sztafeta', payment: 'paid' },
    { kind: 'team', name: 'Żubry', members: ['Ewa', 'Jan'], size: 5, categoryId: 't1', competition: 'Sztafeta', payment: 'free' },
  ],
}

describe('T-72 teams on the start list', () => {
  const view = startListView(TEAMS, { paidEvent: true })
  const team = view.entries[2]

  it('a team competition counts drużyny, and its card says so', () => {
    const c = view.competitions[1]
    assert.equal(c.label, 'Sztafeta · drużyny')
    assert.equal(c.taken, 3)
    assert.equal(c.capacity, 20)
    assert.equal(c.awaitingLabel, '+1 czeka na wpłatę')
    assert.equal(view.competitions[0].label, 'Bieg 9 km')
  })

  it('a team row: its name, the first names, „SZTAFETA · 4 OSOBY”, and one place for the size on desktop', () => {
    assert.deepEqual(team, {
      kind: 'team', name: 'Wilcze Stado', membersText: 'Ola, Piotr, Zosia, Staś', members: ['Ola', 'Piotr', 'Zosia', 'Staś'],
      club: null, categoryId: 't1', competition: 'Sztafeta', category: null, gender: null,
      unnamedText: null, squad: 4,
      size: '4 osoby', where: 'Ola, Piotr, Zosia, Staś', what: 'Sztafeta · 4 osoby', badge: 'opłacone',
      awaiting: false,
    })
  })

  it('the size is the squad, not the names listed: a person waiting to accept is still in it', () => {
    assert.equal(view.entries[3].membersText, 'Ewa, Jan')
    assert.equal(view.entries[3].size, '5 osób')
    assert.equal(view.entries[3].unnamedText, '+3 czekają na potwierdzenie')
    assert.equal(view.entries[3].badge, null)
  })

  it('osoba / osoby / osób for 1, 2, 5, 12, 22, 25', () => {
    const size = (n) => startListView({ competitions: [], entries: [{ kind: 'team', name: 'X', members: [], size: n, categoryId: 't', competition: 'S', payment: 'free' }] }, { paidEvent: false }).entries[0].size
    assert.deepEqual([1, 2, 5, 12, 22, 25].map(size), ['1 osoba', '2 osoby', '5 osób', '12 osób', '22 osoby', '25 osób'])
  })

  it('Kategoria, Płeć and Klub each hide teams; a competition keeps them', () => {
    for (const f of [{ category: 'K40' }, { gender: 'K' }, { club: 'ZATYRANI' }, { club: NO_CLUB }]) {
      assert.ok(filterStartList(view, f).entries.every((e) => e.kind !== 'team'), JSON.stringify(f))
    }
    assert.deepEqual(names(filterStartList(view, { categoryId: 't1' })), ['Wilcze Stado', 'Żubry'])
    assert.equal(filterStartList(view, {}).total, 4)
  })

  it('search matches a team by its name and by a first name, ignoring case and diacritics', () => {
    assert.deepEqual(names(filterStartList(view, { q: 'piotr' })), ['Wilcze Stado'])
    assert.deepEqual(names(filterStartList(view, { q: 'stas' })), ['Wilcze Stado'])
    assert.deepEqual(names(filterStartList(view, { q: 'wilcze piotr' })), [], 'words never match across two names')
    assert.deepEqual(names(filterStartList(view, { q: 'zubry' })), ['Żubry'])
  })

  it('nobody has a town to search, and a team no club to offer: „Bez klubu” comes from people only', () => {
    assert.deepEqual(names(filterStartList(view, { q: 'gliwice' })), [])
    const onlyTeams = startListView({ competitions: TEAMS.competitions, entries: TEAMS.entries.slice(2) }, { paidEvent: true })
    assert.deepEqual(startListFilterOptions(onlyTeams).clubs, [])
    assert.deepEqual(startListFilterOptions(onlyTeams).genders, [])
    assert.deepEqual(startListFilterOptions(onlyTeams).categories, [])
    assert.ok(startListFilterOptions(view).clubs.some((c) => c.value === NO_CLUB), 'Tomasz has no club')
  })

  it('a free event counts people and teams apart, each in its own words', () => {
    const free = { competitions: [
      { categoryId: 'c1', name: 'Bieg', kind: 'individual', capacity: 50, paid: 0, free: 5, awaiting: 0 },
      { categoryId: 't1', name: 'Sztafeta', kind: 'team', capacity: 20, paid: 0, free: 2, awaiting: 0 },
    ], entries: [] }
    assert.equal(startListView(free, { paidEvent: false }).header, '5 osób zapisanych · 2 drużyny zapisane')
    free.competitions.shift()
    assert.equal(startListView(free, { paidEvent: false }).header, '2 drużyny zapisane')
    assert.equal(startListView({ competitions: [{ ...free.competitions[0], free: 1 }], entries: [] }, { paidEvent: false }).header, '1 drużyna zapisana')
  })
})

describe('Final review I-5: a paid event\'s header never adds people and teams', () => {
  it('a mixed paid event: people, then teams, each in its own words', () => {
    assert.equal(startListView(TEAMS, { paidEvent: true }).header,
      '2 osoby opłacone · 2 drużyny opłacone · 1 drużyna bez opłaty · +1 drużyna czeka na wpłatę')
  })
  it('only teams: drużyny alone; no teams: unchanged', () => {
    const onlyTeams = { competitions: [{ ...TEAMS.competitions[1], paid: 5, free: 0, awaiting: 2 }], entries: [] }
    assert.equal(startListView(onlyTeams, { paidEvent: true }).header, '5 drużyn opłaconych · +2 drużyny czekają na wpłatę')
    assert.equal(startListView(SNAP, { paidEvent: true }).header, '53 opłacone · 5 bez opłaty · +2 czekają na wpłatę')
  })
  it('a mixed paid event with no person yet still says 0 people, never folds teams into them', () => {
    const v = startListView({ competitions: [{ ...TEAMS.competitions[0], paid: 0 }, TEAMS.competitions[1]], entries: [] }, { paidEvent: true })
    assert.equal(v.header, '0 osób opłaconych · 2 drużyny opłacone · 1 drużyna bez opłaty · +1 drużyna czeka na wpłatę')
  })
})

describe('Two lists: people, then teams', () => {
  const view = startListView(TEAMS, { paidEvent: true })
  const all = splitStartList(view.entries)

  it('splits people from teams, each in start_list order', () => {
    assert.deepEqual(all.people.map((e) => e.name), ['Anna Mazur', 'Tomasz Łoś'])
    assert.deepEqual(all.teams.map((e) => e.name), ['Wilcze Stado', 'Żubry'])
  })

  it('„Na liście” never adds people and teams', () => {
    assert.equal(startListCountText(all, all, false), '2 osoby · 2 drużyny')
    const shown = splitStartList(filterStartList(view, { q: 'wilcze' }).entries)
    assert.equal(startListCountText(shown, all, true), '0 osób z 2 · 1 drużyna z 2')
  })

  it('with no team on the list it is the bare number, as before', () => {
    const people = splitStartList(startListView(SNAP, { paidEvent: true }).entries)
    assert.equal(startListCountText(people, people, false), String(people.people.length))
  })

  it('only teams: no 0 osób', () => {
    const teams = { people: [], teams: all.teams }
    assert.equal(startListCountText(teams, teams, false), '2 drużyny')
  })
})
