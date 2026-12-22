import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resultsPathOf,
  seriesName, townKey, isKidsRace, isKidsRaceBeside, groupSeries, assignSeries, seriesPages, isGenericName, seriesRedirects,
} from '../../scripts/lib/eventSeries.js'

const e = (id, name, date, location, extra = {}) => ({ id, name, date, location, ...extra })
const manifestOf = (...entries) => Object.fromEntries(entries.map(x => [`${x.id}-slug`, x]))

test('the series name drops the year, the edition number and dates', () => {
  assert.equal(seriesName('IX Cartusia Półmaraton'), 'cartusia polmaraton')
  assert.equal(seriesName('X Cartusia Półmaraton 2027'), 'cartusia polmaraton')
  assert.equal(seriesName('13 PKO Białystok Półmaraton'), 'pko bialystok polmaraton')
  assert.equal(seriesName('34. Żukowski Przełaj'), 'zukowski przelaj')
  assert.equal(seriesName('2 edycja RODZINNA MILA BALATOŃSKA'), 'rodzinna mila balatonska')
  assert.equal(seriesName('Tyski Bieg "ZŁAP ZAJĄCZKA" - Tychy, 4.04.2026r'), 'tyski bieg zlap zajaczka tychy')
})

test('a number that is part of the name stays, and so does the Polish "i"', () => {
  assert.equal(seriesName('Sianowska 5'), 'sianowska 5')
  assert.equal(seriesName('Warta Trail 24'), 'warta trail 24')
  assert.equal(seriesName('Cieplicka Piątka i Uzdrowiskowa Mila'), 'cieplicka piatka i uzdrowiskowa mila')
})

test('the town is the location up to its first comma', () => {
  assert.equal(townKey('Kędzierzyn-Koźle, OP'), 'kedzierzyn kozle')
  assert.equal(townKey('Kędzierzyn Koźle'), 'kedzierzyn kozle')
  assert.equal(townKey(null), '')
})

test('kids races are recognised by flag, type or name', () => {
  assert.equal(isKidsRace({ name: 'X', is_kids: true }), true)
  assert.equal(isKidsRace({ name: 'X', event_type: ['dzieci'] }), true)
  assert.equal(isKidsRace({ name: 'Bieg Zająca - dzieci' }), true)
  assert.equal(isKidsRace({ name: 'Bieg Tytana Junior' }), true)
  assert.equal(isKidsRace({ name: 'Biegi dziecięce' }), true)
  assert.equal(isKidsRace({ name: 'Półmaraton Warszawski' }), false)
})

test('two years of one race form one series', () => {
  const m = manifestOf(
    e('a', 'IX Cartusia Półmaraton', '2026-03-29', 'Kartuzy'),
    e('b', 'X Cartusia Półmaraton', '2027-04-04', 'Kartuzy'),
  )
  const groups = groupSeries(m)
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].slugs, ['a-slug', 'b-slug'])
})

test('the same name in two towns is two series', () => {
  const m = manifestOf(
    e('a', 'Bieg Niepodległości', '2026-11-11', 'Gdańsk'),
    e('b', 'Bieg Niepodległości', '2026-11-11', 'Kraków'),
  )
  assert.equal(groupSeries(m).length, 2)
})

test('a kids race beside the adults one joins its series', () => {
  const m = manifestOf(
    e('a', 'IV Bieg Zająca', '2026-04-02', 'Gostyń'),
    e('b', 'IV Bieg Zająca - dzieci', '2026-04-02', 'Gostyń'),
    e('c', 'Kids Run podczas Imprezy pod nazwą DOZ Maraton Łódź 2026', '2026-04-11', 'Łódź'),
    e('d', 'DOZ Maraton Łódź', '2026-04-12', 'Łódź'),
  )
  const groups = groupSeries(m)
  assert.equal(groups.length, 2)
  assert.deepEqual(groups.map(g => g.slugs), [['a-slug', 'b-slug'], ['c-slug', 'd-slug']])
})

test('a kids race does not join a series in another town, another month, or with a one-word name', () => {
  const m = manifestOf(
    e('a', 'Bieg Zająca', '2026-04-02', 'Gostyń'),
    e('b', 'Bieg Zająca - dzieci', '2026-04-02', 'Leszno'),
    e('c', 'Bieg Zająca - dzieci', '2026-06-02', 'Gostyń'),
    e('d', 'Tortura', '2026-05-01', 'Wrocław'),
    e('e', 'Tortura Kids', '2026-05-01', 'Wrocław'),
  )
  const groups = groupSeries(m)
  const a = groups.find(g => g.slugs.includes('a-slug'))
  assert.deepEqual(a.slugs, ['a-slug'])
  assert.ok(groups.find(g => g.slugs.includes('e-slug')).slugs.length === 1)
})

test('a series slug is the bare name, with the town when the name is shared or generic', () => {
  const m = manifestOf(
    e('a', 'IX Cartusia Półmaraton', '2026-03-29', 'Kartuzy'),
    e('b', 'Bieg Niepodległości', '2026-11-11', 'Gdańsk'),
    e('c', 'Bieg Niepodległości', '2026-11-11', 'Kraków'),
    e('d', 'Bieg', '2026-05-01', 'Lublin'),
  )
  assignSeries({}, m)
  assert.equal(m['a-slug'].series, 'cartusia-polmaraton')
  assert.equal(m['b-slug'].series, 'bieg-niepodleglosci-gdansk')
  assert.equal(m['c-slug'].series, 'bieg-niepodleglosci-krakow')
  assert.equal(m['d-slug'].series, 'bieg-lublin')
  assert.equal(isGenericName('Nocny Bieg Niepodległości'), true)
  assert.equal(isGenericName('Cartusia Półmaraton'), false)
})

test('a published series slug survives a new race with the same name elsewhere', () => {
  const prev = manifestOf(e('a', 'Bieg Leszego', '2026-05-01', 'Szubin', { series: 'bieg-leszego' }))
  const next = manifestOf(
    e('a', 'Bieg Leszego', '2026-05-01', 'Szubin'),
    e('b', 'Bieg Leszego', '2026-06-01', 'Nakło'),
  )
  assert.deepEqual(assignSeries(prev, next), [])
  assert.equal(next['a-slug'].series, 'bieg-leszego')
  assert.equal(next['b-slug'].series, 'bieg-leszego-naklo')
})

test('the next edition inherits the series slug of the published ones', () => {
  const prev = manifestOf(e('a', 'IX Cartusia Półmaraton', '2026-03-29', 'Kartuzy', { series: 'cartusia' }))
  const next = manifestOf(
    e('a', 'IX Cartusia Półmaraton', '2026-03-29', 'Kartuzy'),
    e('b', 'X Cartusia Półmaraton', '2027-04-04', 'Kartuzy'),
  )
  assignSeries(prev, next)
  assert.equal(next['b-slug'].series, 'cartusia')
})

test('a race that moves to another series keeps its old series address as a redirect', () => {
  // The kids race had a page of its own; now it joins the adults' one.
  const prev = manifestOf(
    e('a', 'IV Bieg Zająca', '2026-04-02', 'Gostyń', { series: 'bieg-zajaca' }),
    e('b', 'IV Bieg Zająca - dzieci', '2026-04-02', 'Gostyń', { series: 'bieg-zajaca-dzieci' }),
  )
  const next = manifestOf(
    e('a', 'IV Bieg Zająca', '2026-04-02', 'Gostyń'),
    e('b', 'IV Bieg Zająca - dzieci', '2026-04-02', 'Gostyń'),
  )
  const changed = assignSeries(prev, next)
  assert.deepEqual(changed, [{ id: 'b', from: 'bieg-zajaca-dzieci', to: 'bieg-zajaca' }])
  assert.equal(next['b-slug'].series, 'bieg-zajaca')
  assert.deepEqual(next['b-slug'].former_series, ['bieg-zajaca-dzieci'])
  assert.equal(next['a-slug'].former_series, undefined)
})

test('a series slug never takes an edition address', () => {
  const m = { 'bieg-leszego': e('a', 'Bieg Leszego', '2026-05-01', 'Szubin') }
  assignSeries({}, m)
  assert.equal(m['bieg-leszego'].series, 'bieg-leszego-szubin')
})

test('the main page is the next edition; the others sit under their date', () => {
  const m = manifestOf(
    e('a', 'IX Cartusia Półmaraton', '2026-03-29', 'Kartuzy'),
    e('b', 'X Cartusia Półmaraton', '2027-04-04', 'Kartuzy'),
    e('c', 'XI Cartusia Półmaraton', '2028-04-02', 'Kartuzy'),
  )
  const { pages, pathBySlug } = seriesPages(m, '2026-12-20')
  assert.deepEqual(pathBySlug, {
    'a-slug': '/kalendarz/cartusia-polmaraton/2026-03-29',
    'b-slug': '/kalendarz/cartusia-polmaraton',
    'c-slug': '/kalendarz/cartusia-polmaraton/2028-04-02',
  })
  assert.equal(pages.filter(p => p.isMain).length, 1)
  assert.equal(pages[0].editions.length, 3)
})

test('with no edition ahead, the last one is the main page', () => {
  const m = manifestOf(
    e('a', 'IX Cartusia Półmaraton', '2025-03-29', 'Kartuzy'),
    e('b', 'X Cartusia Półmaraton', '2026-04-04', 'Kartuzy'),
  )
  const { pathBySlug, linkBySlug } = seriesPages(m, '2026-12-20')
  assert.equal(pathBySlug['b-slug'], '/kalendarz/cartusia-polmaraton')
  assert.equal(pathBySlug['a-slug'], '/kalendarz/cartusia-polmaraton/2025-03-29')
  // a page with one race needs no tab anchor
  assert.equal(linkBySlug['b-slug'], '/kalendarz/cartusia-polmaraton')
})

test('races within three days share an edition page, adults first', () => {
  const m = manifestOf(
    e('k', 'XVI Cross Straceńców BIEG Cross Junior', '2026-04-26', 'Głogów'),
    e('a', 'XVI Cross Straceńców', '2026-04-25', 'Głogów'),
  )
  const { pages, linkBySlug } = seriesPages(m, '2026-01-01')
  assert.equal(pages.length, 1)
  assert.deepEqual(pages[0].slugs, ['a-slug', 'k-slug'])
  // a link to one race of the page opens its tab
  assert.equal(linkBySlug['k-slug'], `${pages[0].path}#k-slug`)
  assert.equal(pages[0].edition, '2026-04-25')
  assert.equal(pages[0].lastDate, '2026-04-26')
})

test('a monthly series gets one page per date', () => {
  const m = manifestOf(
    e('a', 'Gliwicka Prowokacja biegowa', '2026-03-28', 'Gliwice'),
    e('b', 'Gliwicka Prowokacja biegowa', '2026-04-25', 'Gliwice'),
    e('c', 'Gliwicka Prowokacja biegowa', '2026-05-30', 'Gliwice'),
  )
  const { pathBySlug } = seriesPages(m, '2026-04-01')
  assert.equal(pathBySlug['b-slug'], '/kalendarz/gliwicka-prowokacja-biegowa')
  assert.equal(pathBySlug['a-slug'], '/kalendarz/gliwicka-prowokacja-biegowa/2026-03-28')
  assert.equal(pathBySlug['c-slug'], '/kalendarz/gliwicka-prowokacja-biegowa/2026-05-30')
})

test('a series that leaves the calendar for a while returns at its old address', () => {
  const registry = {}
  const first = manifestOf(
    e('a', 'Bieg Papieski', '2027-04-02', 'Warszawa'),
    e('b', 'Bieg Papieski', '2027-04-02', 'Kraków'),
  )
  assignSeries({}, first, registry)
  assert.equal(first['a-slug'].series, 'bieg-papieski-warszawa')
  // Kraków's race goes back to pending: Warszawa keeps its slug, and the bare name stays free.
  const second = manifestOf(e('a', 'Bieg Papieski', '2027-04-02', 'Warszawa'))
  assignSeries(first, second, registry)
  assert.equal(second['a-slug'].series, 'bieg-papieski-warszawa')
  // Warszawa's race leaves too, then both come back.
  const third = manifestOf(e('c', 'Inny Bieg', '2027-04-02', 'Gdańsk'))
  assignSeries(second, third, registry)
  const back = manifestOf(
    e('a', 'Bieg Papieski', '2027-04-02', 'Warszawa'),
    e('b', 'Bieg Papieski', '2027-04-02', 'Kraków'),
  )
  assignSeries(third, back, registry)
  assert.equal(back['a-slug'].series, 'bieg-papieski-warszawa')
  assert.equal(back['b-slug'].series, 'bieg-papieski-krakow')
})

test('a new series never takes the address the registry keeps for one that is away', () => {
  const registry = { 'bieg leszego|szubin': 'bieg-leszego' }
  const next = manifestOf(e('n', 'Bieg Leszego', '2027-05-01', 'Nakło'))
  assignSeries({}, next, registry)
  assert.equal(next['n-slug'].series, 'bieg-leszego-naklo')
  assert.equal(registry['bieg leszego|naklo'], 'bieg-leszego-naklo')
})

test('an edition keeps its old dated address when its date moves or a race joins the day before', () => {
  const m = {
    'cartusia-2026-03-29': e('a', 'IX Cartusia Półmaraton', '2026-03-29', 'Kartuzy'),
    // moved from 2027-04-11 to 2027-04-04: former_slugs keep the old date
    'x-cartusia-2027-04-04': e('b', 'X Cartusia Półmaraton', '2027-04-04', 'Kartuzy', { former_slugs: ['x-cartusia-2027-04-11'] }),
    'xi-cartusia-2028-04-02': e('c', 'XI Cartusia Półmaraton', '2028-04-02', 'Kartuzy'),
    'xi-cartusia-dzieci-2028-04-01': e('d', 'XI Cartusia Półmaraton - dzieci', '2028-04-01', 'Kartuzy'),
  }
  const { pages, pathBySlug } = seriesPages(m, '2026-12-20')
  const stubs = seriesRedirects(pages, m, pathBySlug)
  const to = p => stubs.get(p)?.target
  assert.equal(to('/kalendarz/cartusia-polmaraton/2027-04-04'), '/kalendarz/cartusia-polmaraton')
  assert.equal(to('/kalendarz/cartusia-polmaraton/2027-04-11'), '/kalendarz/cartusia-polmaraton')
  // the kids race the day before made 2028-04-01 the edition's key; 2028-04-02 still resolves
  assert.equal(to('/kalendarz/cartusia-polmaraton/2028-04-02'), '/kalendarz/cartusia-polmaraton/2028-04-01')
  assert.equal(to('/kalendarz/x-cartusia-2027-04-11'), '/kalendarz/cartusia-polmaraton')
  assert.equal(to('/kalendarz/cartusia-2026-03-29'), '/kalendarz/cartusia-polmaraton/2026-03-29')
  // never over a live page, never pointing at itself
  for (const page of pages) assert.equal(stubs.has(page.path), false)
  for (const [path, { target }] of stubs) assert.notEqual(path, target)
})

test('a race whose name or town is corrected keeps its series address', () => {
  const registry = {}
  const first = manifestOf(e('a', 'Bieg Leszego', '2027-05-01', 'Szubn'), e('b', 'Bieg Leszego - dzieci', '2027-05-01', 'Szubn'))
  assignSeries({}, first, registry)
  const slug = first['a-slug'].series
  const fixed = manifestOf(e('a', 'Bieg Leszego', '2027-05-01', 'Szubin'), e('b', 'Bieg Leszego - dzieci', '2027-05-01', 'Szubin'))
  assert.deepEqual(assignSeries(first, fixed, registry), [])
  assert.equal(fixed['a-slug'].series, slug)
  assert.equal(fixed['b-slug'].series, slug)
  assert.deepEqual(Object.entries(registry).filter(([, v]) => v === slug).map(([k]) => k), ['bieg leszego|szubin'])
})

test('stages of a series are its editions, and "etap"/"runda" never stays in the name', () => {
  assert.equal(seriesName('Wesołe Biegi Górskie - etap 1'), 'wesole biegi gorskie')
  assert.equal(seriesName('Wesołe Biegi Górskie - etap finałowy'), 'wesole biegi gorskie')
  assert.equal(seriesName('Bieg Charytatywny CZTERY PORY ROKU - Etap IV'), 'bieg charytatywny cztery pory roku')
  assert.equal(seriesName('I etap XVI Jurajski Puchar Nordic Walking'), 'jurajski puchar nordic walking')
  assert.equal(seriesName('Zorientuj się na Ełk 2026 r- I runda'), 'zorientuj sie na elk')
  // names, not stage marks
  assert.equal(seriesName('IX Sokołowska RUNda'), 'sokolowska runda')
  assert.equal(seriesName('IV BIEG RUNda 29 - 5 km'), 'bieg runda 29 5 km')
  assert.equal(seriesName('I TRÓJBIEG DĘBICKI - ETAP GMINNY'), 'trojbieg debicki etap gminny')
  assert.equal(seriesName('VI RUNda KAMPINOS'), 'runda kampinos')
  assert.equal(seriesName('V RUNda Żubra'), 'runda zubra')
  assert.equal(seriesName('II RUNda przez Pulwy'), 'runda przez pulwy')
  assert.equal(seriesName('I etap XVI Jurajski Puchar Nordic Walking'), 'jurajski puchar nordic walking')
})

test('a published slug given up on purpose gets a new slug and becomes a redirect', () => {
  const prev = manifestOf(
    e('a', 'Wesołe Biegi Górskie - etap 1', '2026-05-01', 'Wisła', { series: 'wesole-biegi-gorskie-etap-1' }),
    e('b', 'Wesołe Biegi Górskie - etap 2', '2026-06-01', 'Wisła', { series: 'wesole-biegi-gorskie-etap-2' }),
  )
  const next = manifestOf(e('a', 'Wesołe Biegi Górskie - etap 1', '2026-05-01', 'Wisła'), e('b', 'Wesołe Biegi Górskie - etap 2', '2026-06-01', 'Wisła'))
  const registry = {}
  assignSeries(prev, next, registry, { reslug: ['wesole-biegi-gorskie-etap-1', 'wesole-biegi-gorskie-etap-2'] })
  assert.equal(next['a-slug'].series, 'wesole-biegi-gorskie')
  assert.equal(next['b-slug'].series, 'wesole-biegi-gorskie')
  assert.deepEqual(next['a-slug'].former_series, ['wesole-biegi-gorskie-etap-1'])
  assert.deepEqual(next['b-slug'].former_series, ['wesole-biegi-gorskie-etap-2'])
  const { pathBySlug, pages } = seriesPages(next, '2026-01-01')
  const stubs = seriesRedirects(pages, next, pathBySlug)
  assert.equal(stubs.get('/kalendarz/wesole-biegi-gorskie-etap-2')?.target, '/kalendarz/wesole-biegi-gorskie')
  assert.equal(pathBySlug['b-slug'], '/kalendarz/wesole-biegi-gorskie/2026-06-01')
})

test('a slug given up with reslug is never handed to another series later', () => {
  const registry = {}
  const p0 = manifestOf(e('a', 'Bieg Zająca', '2026-05-01', 'Wisła'))
  assignSeries({}, p0, registry)
  assert.equal(p0['a-slug'].series, 'bieg-zajaca')
  const p1 = manifestOf(e('a', 'Bieg Zająca', '2026-05-01', 'Wisła'))
  assignSeries(p0, p1, registry, { reslug: ['bieg-zajaca'] })
  assert.equal(p1['a-slug'].series, 'bieg-zajaca-wisla')
  const p2 = manifestOf(e('a', 'Bieg Zająca', '2026-05-01', 'Wisła'), e('k', 'Bieg Zająca', '2026-06-01', 'Kraków'))
  assignSeries(p1, p2, registry)
  assert.notEqual(p2['k-slug'].series, 'bieg-zajaca')
  assert.deepEqual(p2['a-slug'].former_series, ['bieg-zajaca'])
})

test('a series merged by hand joins the other for good, and its address redirects', () => {
  const registry = {}
  const p0 = manifestOf(e('a', 'NieboCross - Pamięci Marka Nowakowskiego', '2026-04-12', 'Nieborowice'), e('b', 'II NieboCross 2027', '2027-04-18', 'Nieborowice'))
  assignSeries({}, p0, registry)
  assert.equal(p0['a-slug'].series, 'niebocross-pamieci-marka-nowakowskiego')
  assert.equal(p0['b-slug'].series, 'niebocross')
  const p1 = manifestOf(e('a', 'NieboCross - Pamięci Marka Nowakowskiego', '2026-04-12', 'Nieborowice'), e('b', 'II NieboCross 2027', '2027-04-18', 'Nieborowice'))
  assignSeries(p0, p1, registry, { merge: [['niebocross-pamieci-marka-nowakowskiego', 'niebocross']] })
  assert.equal(p1['a-slug'].series, 'niebocross')
  assert.deepEqual(p1['a-slug'].former_series, ['niebocross-pamieci-marka-nowakowskiego'])
  // Later runs keep the merge, and nobody gets the old address.
  const p2 = manifestOf(e('a', 'NieboCross - Pamięci Marka Nowakowskiego', '2026-04-12', 'Nieborowice'), e('b', 'II NieboCross 2027', '2027-04-18', 'Nieborowice'),
    e('c', 'NieboCross - Pamięci Marka Nowakowskiego', '2026-05-01', 'Kraków'))
  assignSeries(p1, p2, registry)
  assert.equal(p2['a-slug'].series, 'niebocross')
  assert.notEqual(p2['c-slug'].series, 'niebocross-pamieci-marka-nowakowskiego')
  const { pages } = seriesPages(p2, '2026-12-20')
  assert.deepEqual(pages.filter(p => p.series === 'niebocross').map(p => p.path).sort(), ['/kalendarz/niebocross', '/kalendarz/niebocross/2026-04-12'])
})

test('merge refuses an unknown series', () => {
  const p0 = manifestOf(e('a', 'Bieg A', '2026-04-12', 'X'))
  assignSeries({}, p0, {})
  assert.throws(() => assignSeries(p0, manifestOf(e('a', 'Bieg A', '2026-04-12', 'X')), {}, { merge: [['nope', 'bieg-a-x']] }))
})

test('merges chain, and follow the target through a rename', () => {
  const registry = {}
  const races = (bTown = 'Łódź') => manifestOf(e('a', 'Alfa Mountain Race', '2025-05-01', 'Łódź'), e('b', 'Beta Mountain Race', '2026-05-01', bTown), e('c', 'Gamma Night Ultra', '2027-05-01', 'Łódź'))
  const p0 = races(); assignSeries({}, p0, registry)
  const p1 = races(); assignSeries(p0, p1, registry, { merge: [['alfa-mountain-race', 'beta-mountain-race']] })
  assert.equal(p1['a-slug'].series, 'beta-mountain-race')
  // The target's town is corrected: both keep the address.
  const p2 = races('Łódź Centrum'); assignSeries(p1, p2, registry)
  assert.deepEqual([p2['a-slug'].series, p2['b-slug'].series], ['beta-mountain-race', 'beta-mountain-race'])
  // B into C: A follows.
  const p3 = races('Łódź Centrum'); assignSeries(p2, p3, registry, { merge: [['beta-mountain-race', 'gamma-night-ultra']] })
  assert.deepEqual([p3['a-slug'].series, p3['b-slug'].series, p3['c-slug'].series], ['gamma-night-ultra', 'gamma-night-ultra', 'gamma-night-ultra'])
  const p4 = races('Łódź Centrum'); assignSeries(p3, p4, registry)
  assert.deepEqual([p4['a-slug'].series, p4['b-slug'].series], ['gamma-night-ultra', 'gamma-night-ultra'])
})

test('a merge survives the target giving up its slug, and the target leaving and coming back', () => {
  const both = () => manifestOf(e('a', 'Alfa Mountain Race', '2025-05-01', 'Łódź'), e('b', 'Beta Mountain Race', '2026-05-01', 'Łódź'))
  let reg = {}
  const p0 = both(); assignSeries({}, p0, reg)
  const p1 = both(); assignSeries(p0, p1, reg, { merge: [['alfa-mountain-race', 'beta-mountain-race']] })
  const p2 = both(); assignSeries(p1, p2, reg, { reslug: ['beta-mountain-race'] })
  const s2 = p2['b-slug'].series
  assert.equal(p2['a-slug'].series, s2)
  const p3 = both(); assignSeries(p2, p3, reg)
  assert.deepEqual([p3['a-slug'].series, p3['b-slug'].series], [s2, s2])

  reg = {}
  const q0 = both(); assignSeries({}, q0, reg)
  const q1 = both(); assignSeries(q0, q1, reg, { merge: [['alfa-mountain-race', 'beta-mountain-race']] })
  const q2 = manifestOf(e('a', 'Alfa Mountain Race', '2025-05-01', 'Łódź')); assignSeries(q1, q2, reg)
  assert.equal(q2['a-slug'].series, 'beta-mountain-race')
  const q3 = both(); assignSeries(q2, q3, reg)
  assert.deepEqual([q3['a-slug'].series, q3['b-slug'].series], ['beta-mountain-race', 'beta-mountain-race'])
})

test('a race LESZY.RUN timed links to its results page: by event id, else by date, name and town', () => {
  const events = [{ id: 'ev1', slug: 'niebocross-pamieci-marka-nowakowskiego', name: 'NieboCross - Pamięci Marka Nowakowskiego', date: '2026-04-12', location: 'Nieborowice', results: [{ category: 'Bieg 9 km' }], stats: { participants: 233 } }]
  assert.equal(resultsPathOf({ leszyrun_event_id: 'ev1', name: 'x', date: '2026-01-01' }, events), '/events/niebocross-pamieci-marka-nowakowskiego/results')
  assert.equal(resultsPathOf({ name: 'NieboCross – Pamięci Marka Nowakowskiego', date: '2026-04-12', location: 'Nieborowice' }, events), '/events/niebocross-pamieci-marka-nowakowskiego/results')
  assert.equal(resultsPathOf({ name: 'NieboCross', date: '2026-04-13', location: 'Nieborowice' }, events), null)
  assert.equal(resultsPathOf({ leszyrun_event_id: 'ev2' }, [{ id: 'ev2', slug: 'x', results: [], stats: { participants: 0 } }]), null)
  // entries but nobody timed: no results page
  assert.equal(resultsPathOf({ leszyrun_event_id: 'ev3' }, [{ id: 'ev3', slug: 'y', results: [], stats: { participants: 40 } }]), null)
  assert.equal(resultsPathOf({ name: 'NieboCross - Pamięci Marka Nowakowskiego', date: '2026-04-12' }, [{ ...events[0], location: null }]), null)
})

test('rename gives a series an address chosen by hand; the old one redirects and is never reused', () => {
  const registry = {}
  const races = () => manifestOf(e('a', 'Lisia Dycha #66 - I Grand Prix Lisiej Dychy - bieg 4 z 12', '2026-12-02', 'Gdańsk'), e('b', 'Lisia Dycha #67 - I Grand Prix Lisiej Dychy - bieg 5 z 12', '2027-01-06', 'Gdańsk'))
  const p0 = races()
  assignSeries({}, p0, registry)
  const ugly = p0['b-slug'].series
  const p1 = races()
  assignSeries(p0, p1, registry, { merge: [[p0['a-slug'].series, ugly]], rename: [[ugly, 'lisia-dycha']] })
  assert.equal(p1['a-slug'].series, 'lisia-dycha')
  assert.equal(p1['b-slug'].series, 'lisia-dycha')
  assert.ok(p1['b-slug'].former_series.includes(ugly))
  // Later runs keep it, and a new race of that old name does not get the old address.
  const p2 = races()
  p2['c-slug'] = { ...e('c', 'Lisia Dycha #66 - I Grand Prix Lisiej Dychy - bieg 4 z 12', '2026-05-01', 'Kraków'), slug: 'c-slug' }
  assignSeries(p1, p2, registry)
  assert.equal(p2['b-slug'].series, 'lisia-dycha')
  assert.notEqual(p2['c-slug'].series, ugly)
})

test('rename refuses a bad, taken or unknown address', () => {
  const p0 = manifestOf(e('a', 'Bieg A', '2026-04-12', 'X'), e('b', 'Bieg B', '2026-04-12', 'Y'))
  assignSeries({}, p0, {})
  const again = () => manifestOf(e('a', 'Bieg A', '2026-04-12', 'X'), e('b', 'Bieg B', '2026-04-12', 'Y'))
  assert.throws(() => assignSeries(p0, again(), {}, { rename: [[p0['a-slug'].series, 'Zła Nazwa']] }))
  assert.throws(() => assignSeries(p0, again(), {}, { rename: [[p0['a-slug'].series, p0['b-slug'].series]] }))
  assert.throws(() => assignSeries(p0, again(), {}, { rename: [['nope', 'cokolwiek']] }))
})

test('rename refuses a series merged away in the same run', () => {
  const p0 = manifestOf(e('a', 'Bieg Alfa', '2026-04-12', 'X'), e('b', 'Bieg Beta', '2027-04-12', 'X'))
  assignSeries({}, p0, {})
  const again = manifestOf(e('a', 'Bieg Alfa', '2026-04-12', 'X'), e('b', 'Bieg Beta', '2027-04-12', 'X'))
  assert.throws(() => assignSeries(p0, again, {}, { merge: [[p0['a-slug'].series, p0['b-slug'].series]], rename: [[p0['a-slug'].series, 'xx']] }))
})

test('isKidsRaceBeside: the kids race of a series, not a longer name of it', () => {
  const main = { name: 'III Szczeciński Bieg Klimatyczny', location: 'Szczecin' }
  assert.equal(isKidsRaceBeside({ name: 'III SZCZECIŃSKI BIEG KLIMATYCZNY - BIEG DLA DZIECI', location: 'Szczecin' }, main), true)
  assert.equal(isKidsRaceBeside(main, { name: 'III SZCZECIŃSKI BIEG KLIMATYCZNY - BIEG DLA DZIECI', location: 'Szczecin' }), false)
  assert.equal(isKidsRaceBeside({ name: 'III Szczeciński Bieg Klimatyczny Nordic Walking', location: 'Szczecin', is_kids: true }, main), false)
  assert.equal(isKidsRaceBeside({ name: 'III Szczeciński Bieg Klimatyczny dzieci', location: 'Police' }, main), false)
})

test('seriesName: a month at the end names the edition of a monthly race', () => {
  assert.equal(seriesName('Panewnicki Bieg Dzika – edycja XIV - maj'), 'panewnicki bieg dzika')
  assert.equal(seriesName('Panewnicki Bieg Dzika – edycja XIV - październik'), 'panewnicki bieg dzika')
  assert.equal(seriesName('XV Panewnicki Bieg Dzika'), 'panewnicki bieg dzika')
  assert.equal(seriesName('MLB 5 km - Luty 2027'), 'mlb 5 km')
  // Not at the end, not nominative, or the whole name: a name, kept.
  assert.equal(seriesName('POZNAŃSKI CZERWIEC’56 – BIEG PAMIĘCI'), 'poznanski czerwiec 56 bieg pamieci')
  assert.equal(seriesName('Bieg 3 Maja'), 'bieg 3 maja')
  assert.equal(seriesName('Bieg Listopadowy'), 'bieg listopadowy')
  assert.equal(seriesName('Maj'), 'maj')
})
