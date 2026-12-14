import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  scrape,
  portalRow,
  portalPrices,
  portalRegulamin,
  portalWebsite,
} from '../src/scrapers/sources/zmierzymyczas.js'

// zmierzymyczas moved its 2027 editions to portal.zmierzymyczas.pl, an SPA fed by
// a public JSON API. On 2026-12-14 the portal listed 7 future races and 4 of them
// (8. Bieg Policz Się z Cukrzycą in Kamień Śląski, XVIII Półmaraton Komandosa,
// XI Setka Komandosa, 8 NOCNA DYCHA W BRZEGU) were in none of our tables: the
// old site links them to the portal with absolute hrefs, which the old listing
// parser (/^\/(\d+)\//) drops. Records below are trimmed from
// https://portal-api.zmierzymyczas.pl/api/v1/events sampled that day.

const TODAY = '2026-12-14'

const maraton = {
  id: '47465009-4384-4669-a021-de411f615f92',
  name: 'XXIV Maraton Komandosa',
  slug: 'xxiv-maraton-komandosa',
  discipline: 'running',
  disciplines: ['running'],
  date: '2027-11-27',
  city: 'Lubliniec',
  voivodeship: 'śląskie',
  publicationStatus: 'published',
  visibility: 'public',
  isTest: false,
  isHidden: false,
  isPrivate: false,
  registrationDeadline: '2027-11-10T23:45',
  registrationUntilEventStart: false,
  organizerInfo: {
    contacts: [{ email: 'kontakt@wkbmeta.pl', name: 'kontakt mailowy', website: 'https://wkbmeta.pl/' }],
    sponsors: [],
  },
  documents: [{
    name: 'Regulamin Maratonu Komandosa',
    type: 'regulamin',
    fileUrl: 'https://portal-api.zmierzymyczas.pl/uploads/event-docs/2e9a76865c43cb27365099f4b204a0d0.pdf',
    fileName: '20271127 Lubliniec - Regulamin MK 2027 v.261108.pdf',
  }],
  distances: [{
    name: 'Maraton Komandosa',
    length: '42.195',
    unit: 'km',
    startType: 'individual',
    teamPricingMode: 'per_person',
    price: '250.00',
    pricingVariants: [],
    priceTiers: [
      { name: 'Cena promocyjna', endDate: '2027-01-31', price: 250 },
      { name: 'Cena do 31.08.2027 r.', endDate: '2027-08-31', price: 270 },
      { name: 'Cena do 31.10.2027 r.', endDate: '2027-10-31', price: 290 },
      { name: 'Cena po 31.10.2027 r. tylko za zgodą Organizatora', endDate: '2027-11-10', price: 300 },
    ],
  }],
}

const dycha = {
  id: '90c2df52-ad18-4011-956c-f6e24a7ce43f',
  name: '8 NOCNA DYCHA W BRZEGU',
  slug: '8-nocna-dycha-w-brzegu',
  disciplines: ['running'],
  date: '2027-04-17',
  city: 'Brzeg',
  voivodeship: null,
  publicationStatus: 'published',
  visibility: 'public',
  registrationDeadline: '2027-04-02T23:45',
  organizerInfo: {
    contacts: [{ email: 'nocnadycha@wp.pl', website: 'https://www.facebook.com/profile.php?id=100049512230239' }],
  },
  documents: [{
    name: 'REGULAMIN-8-NOCNA-DYCHA-08.12.2026-1.pdf',
    type: 'regulamin',
    fileUrl: 'https://portal-api.zmierzymyczas.pl/uploads/event-docs/e9424bd19ad2e5f563df088ce851e043.pdf',
    fileName: 'REGULAMIN-8-NOCNA-DYCHA-08.12.2026-1.pdf',
  }],
  distances: [{
    name: '10 km',
    length: '10.000',
    unit: 'km',
    startType: 'individual',
    teamPricingMode: 'per_person',
    price: '130.00',
    // The office-only variant is the day-of price at the race office; the
    // public form never offers it.
    pricingVariants: [{ name: 'Zapis w biurze zawodów', price: '150.00', priceTiers: null, officeOnly: 1, visibleInPublicForm: 0 }],
    priceTiers: [
      { name: 'Cena promocyjna', endDate: '2026-12-31', price: 100 },
      { name: 'Cena do 31.01.2027', endDate: '2027-01-31', price: 110 },
      { name: 'Cena do 28.02.2027', endDate: '2027-02-28', price: 120 },
    ],
  }],
}

const cwiartka = {
  id: 'c982de2a-aa60-4cd3-b36a-096a530a2282',
  name: '13. Ćwierćmaraton Komandosa',
  slug: '13-cwiercmaraton-komandosa',
  disciplines: ['running'],
  date: '2027-05-22',
  city: 'Słupsk',
  voivodeship: 'pomorskie',
  publicationStatus: 'published',
  visibility: 'public',
  registrationDeadline: '2027-04-30T23:45',
  organizerInfo: { contacts: [{ website: 'https://fundacjasubventum.pl/' }] },
  documents: [],
  distances: [{
    name: 'Ćwierćmaraton Komandosa',
    length: '10.550',
    unit: 'km',
    startType: 'individual',
    teamPricingMode: 'per_person',
    price: '220.00',
    priceTiers: [],
    // Packages: the basic entry with a T-shirt, and a premium one with a fleece,
    // a cap and socks. The premium is merchandise on top of the entry.
    pricingVariants: [
      { name: 'PAKIET PODSTAWOWY (koszulka)', price: '220.00', officeOnly: 0, visibleInPublicForm: 1,
        priceTiers: [{ endDate: '2027-03-22', price: 220 }, { endDate: '2027-04-30', price: 320 }] },
      { name: 'PAKIET PREMIUM (koszulka, bluza polarowa, czapka, skarpety)', price: '350.00', officeOnly: 0, visibleInPublicForm: 1,
        priceTiers: [{ endDate: '2027-03-22', price: 350 }, { endDate: '2027-04-30', price: 450 }] },
    ],
  }],
}

const cukrzyca = {
  id: '112c395a-c6d7-4080-9ee3-078cfd668094',
  name: '8. Bieg Policz Się z Cukrzycą - Biegowe Światełko Do Nieba',
  slug: '8-bieg-policz-sie-z-cukrzyca-biegowe-swiatelko-do-nieba',
  disciplines: ['running'],
  date: '2027-01-31',
  city: 'Kamień Śląski',
  voivodeship: 'opolskie',
  publicationStatus: 'published',
  visibility: 'public',
  registrationDeadline: '2027-01-29T23:45',
  organizerInfo: { contacts: [{ website: 'https://silesiaring.pl/kontakt/' }] },
  documents: [],
  distances: [{ name: '2 okrążenia po Torze SILESIA RING', length: '7.272', unit: 'km', startType: 'individual', price: '50.00', priceTiers: [], pricingVariants: [] }],
}

test('a portal race becomes a row with the portal page as its address', () => {
  const row = portalRow(maraton, TODAY)
  assert.deepEqual(row, {
    name: 'XXIV Maraton Komandosa',
    date: '2027-11-27',
    location: 'Lubliniec',
    voivodeship: 'Śląskie',
    distances: '42.195 km',
    registration_url: 'https://portal.zmierzymyczas.pl/events/xxiv-maraton-komandosa',
    registration_deadline: '2027-11-10',
    regulamin_url: 'https://portal-api.zmierzymyczas.pl/uploads/event-docs/2e9a76865c43cb27365099f4b204a0d0.pdf',
    website: 'https://wkbmeta.pl/',
    is_kids: false,
    event_types: [],
    price_from: 250,
    price_to: 300,
    source: 'zmierzymyczas',
    source_id: 'portal-47465009-4384-4669-a021-de411f615f92',
    source_url: 'https://portal.zmierzymyczas.pl/events/xxiv-maraton-komandosa',
  })
})

test('a portal source_id never collides with an old-site numeric id', () => {
  assert.match(portalRow(dycha, TODAY).source_id, /^portal-[0-9a-f-]{36}$/)
})

test('the office-only day-of price is not an entry price', () => {
  assert.deepEqual(portalPrices(dycha), { price_from: 100, price_to: 130 })
})

test('a premium merchandise package does not raise price_to', () => {
  assert.deepEqual(portalPrices(cwiartka), { price_from: 220, price_to: 320 })
})

test('a per-team relay fee is not an individual entry price', () => {
  const relay = {
    distances: [
      { startType: 'relay', teamPricingMode: 'per_team', price: '400.00', priceTiers: [], pricingVariants: [] },
      { startType: 'individual', teamPricingMode: 'per_person', price: '80.00', priceTiers: [], pricingVariants: [] },
    ],
  }
  assert.deepEqual(portalPrices(relay), { price_from: 80, price_to: 80 })
})

test('a race with no prices has null prices', () => {
  assert.deepEqual(portalPrices({ distances: [{ price: null, priceTiers: [] }] }), { price_from: null, price_to: null })
})

test('the regulamin comes from the regulamin document, never a consent form', () => {
  const event = {
    documents: [
      { type: 'other', name: 'Oświadczenie rodzica', fileName: 'oswiadczenie.pdf', fileUrl: 'https://portal-api.zmierzymyczas.pl/uploads/event-docs/aaa.pdf' },
      { type: 'regulamin', name: 'Regulamin biegu', fileName: 'regulamin.pdf', fileUrl: 'https://portal-api.zmierzymyczas.pl/uploads/event-docs/bbb.pdf' },
    ],
  }
  assert.equal(portalRegulamin(event), 'https://portal-api.zmierzymyczas.pl/uploads/event-docs/bbb.pdf')
})

test('a document typed regulamin is taken even when its file name has no token', () => {
  const event = { documents: [{ type: 'regulamin', name: 'Zasady', fileName: '2027.pdf', fileUrl: 'https://portal-api.zmierzymyczas.pl/uploads/event-docs/ccc.pdf' }] }
  assert.equal(portalRegulamin(event), 'https://portal-api.zmierzymyczas.pl/uploads/event-docs/ccc.pdf')
})

test('an untyped document needs the regulamin token', () => {
  const event = { documents: [{ type: 'other', name: 'Plakat', fileName: 'plakat.pdf', fileUrl: 'https://x/ddd.pdf' }] }
  assert.equal(portalRegulamin(event), null)
})

test('the declared organizer site is the website, a Facebook page included', () => {
  assert.equal(portalWebsite(dycha), 'https://www.facebook.com/profile.php?id=100049512230239')
})

test('a contact page is cut to the organizer site root', () => {
  assert.equal(portalWebsite(cukrzyca), 'https://silesiaring.pl/')
})

test('no declared site leaves website null', () => {
  assert.equal(portalWebsite({ organizerInfo: { contacts: [{ email: 'a@b.pl' }] } }), null)
  assert.equal(portalWebsite({}), null)
})

test('a lower-case voivodeship is capitalised, a missing one stays null', () => {
  assert.equal(portalRow(cukrzyca, TODAY).voivodeship, 'Opolskie')
  assert.equal(portalRow(dycha, TODAY).voivodeship, null)
})

test('a registration close at 00:00 ends the day before', () => {
  const row = portalRow({ ...maraton, registrationDeadline: '2027-11-11T00:00' }, TODAY)
  assert.equal(row.registration_deadline, '2027-11-10')
})

test('registration open until the start ends on race day', () => {
  const row = portalRow({ ...maraton, registrationDeadline: null, registrationUntilEventStart: true }, TODAY)
  assert.equal(row.registration_deadline, '2027-11-27')
})

test('past, test, hidden, private and unpublished events are skipped', () => {
  assert.equal(portalRow({ ...maraton, date: '2026-12-13' }, TODAY), null)
  assert.equal(portalRow({ ...maraton, isTest: true }, TODAY), null)
  assert.equal(portalRow({ ...maraton, isHidden: true }, TODAY), null)
  assert.equal(portalRow({ ...maraton, isPrivate: true }, TODAY), null)
  assert.equal(portalRow({ ...maraton, visibility: 'private' }, TODAY), null)
  assert.equal(portalRow({ ...maraton, publicationStatus: 'draft' }, TODAY), null)
})

test('cycling, triathlon and swimming are skipped by discipline', () => {
  assert.equal(portalRow({ ...maraton, discipline: 'cycling', disciplines: ['cycling'] }, TODAY), null)
  assert.equal(portalRow({ ...maraton, discipline: 'triathlon', disciplines: ['triathlon'] }, TODAY), null)
  assert.equal(portalRow({ ...maraton, discipline: 'swimming', disciplines: ['swimming'] }, TODAY), null)
  assert.ok(portalRow({ ...maraton, disciplines: ['running', 'cycling'] }, TODAY))
  assert.ok(portalRow({ ...maraton, disciplines: ['nordic_walking'] }, TODAY))
})

test('a non-running sport in the name is skipped even under a running discipline', () => {
  assert.equal(portalRow({ ...maraton, name: 'Zawody pływackie 2027' }, TODAY), null)
  assert.equal(portalRow({ ...maraton, name: 'Duathlon Komandosa' }, TODAY), null)
})

test('style comes from the name, Nordic Walking from the discipline when the name has none', () => {
  assert.deepEqual(portalRow({ ...maraton, name: '31 Bieg Przełajowy "O Nóż Komandosa"' }, TODAY).event_types, ['trail'])
  assert.deepEqual(portalRow({ ...maraton, disciplines: ['running', 'nordic_walking'] }, TODAY).event_types, ['nordic walking'])
  assert.deepEqual(portalRow({ ...maraton, name: 'XI Setka Komandosa ultra' }, TODAY).event_types, ['ultra'])
})

test('a children race sets is_kids', () => {
  const kids = { ...maraton, distances: [...maraton.distances, { name: 'Bieg dla dzieci', length: '400', unit: 'm', startType: 'individual', price: '0', priceTiers: [], pricingVariants: [] }] }
  const row = portalRow(kids, TODAY)
  assert.equal(row.is_kids, true)
  assert.equal(row.distances, '42.195 km, 400 m')
})

function stubFetch(routes) {
  const original = globalThis.fetch
  const asked = []
  globalThis.fetch = async (url) => {
    asked.push(String(url))
    const body = routes(String(url))
    return {
      ok: body !== null,
      status: body === null ? 404 : 200,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? '')),
      json: async () => body,
    }
  }
  return { asked, restore: () => { globalThis.fetch = original } }
}

test('scrape() adds the portal races to the old-site rows with one listing call per page', async () => {
  const stub = stubFetch((url) => {
    if (url === 'https://www.zmierzymyczas.pl/') return '<html><body><table class="table-bordered zebra"><tbody></tbody></table></body></html>'
    if (url.startsWith('https://portal-api.zmierzymyczas.pl/api/v1/events?page=1')) {
      return { data: [maraton, dycha], total: 3, page: 1, pageSize: 2, totalPages: 2 }
    }
    if (url.startsWith('https://portal-api.zmierzymyczas.pl/api/v1/events?page=2')) {
      return { data: [cwiartka], total: 3, page: 2, pageSize: 2, totalPages: 2 }
    }
    return null
  })
  try {
    const rows = await scrape({ today: TODAY })
    assert.deepEqual(rows.map(r => r.source_id), [
      'portal-47465009-4384-4669-a021-de411f615f92',
      'portal-90c2df52-ad18-4011-956c-f6e24a7ce43f',
      'portal-c982de2a-aa60-4cd3-b36a-096a530a2282',
    ])
    assert.equal(stub.asked.filter(u => u.includes('portal-api')).length, 2)
  } finally {
    stub.restore()
  }
})

test('a portal outage leaves the old-site rows untouched', async () => {
  const stub = stubFetch((url) => {
    if (url === 'https://www.zmierzymyczas.pl/') return '<html><body><table class="table-bordered zebra"><tbody></tbody></table></body></html>'
    return null
  })
  try {
    assert.deepEqual(await scrape({ today: TODAY }), [])
  } finally {
    stub.restore()
  }
})
