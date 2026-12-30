import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchDetailPage, scrape } from '../src/scrapers/sources/datasport.js'
import { sources, changedKnownFields, mergeRawFields } from '../src/scrapers/index.js'

// Every <h4> category on a datasport page is followed by one or more fee tables:
// "od dnia / do dnia / kwota" rows, then the same again for a resident card.
// 11. Kobierzycki Bieg z Konstytucją (13031, 2027-05-03) published with no fee
// and no deadline because only the headings were read. Shapes below mirror the
// real pages, sampled 2026-12-23.

const HEAD = '<tr><th><span data-i18n="oddnia"></span></th><th><span data-i18n="dodnia"></span></th><th><span data-i18n="kwota"></span></th></tr>'
const table = (...rows) =>
  `<table class="table">${HEAD}${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`
const page = (body) => `<html><body>
  <section id="features"><div class="container"></div></section>
  <section><div class="container">${body}</div></section>
</body></html>`

const RESIDENT = 'Posiadacz Karty Mieszkańca Gminy Kobierzyce'
const KOBIERZYCE = page(`
  <h4>Półmaraton 21,097</h4>
  ${table(['2027-01-01', '2027-01-31', '90.00 PLN'], ['2027-04-01', '2027-05-02', '150.00 PLN'])}
  ${RESIDENT}${table(['2027-01-01', '2027-01-31', '60.00 PLN'], ['2027-04-01', '2027-05-02', '120.00 PLN'])}
  <h4>5 km Nordic Walking</h4>
  ${table(['2027-01-01', '2027-05-02', '60.00 PLN'])}
  <h4>bieg małego patrioty – 1350 m</h4>
  ${table(['2027-01-01', '2027-04-25', '30.00 PLN'])}
  ${RESIDENT}${table(['2027-01-01', '2027-04-25', '20.00 PLN'])}
  <h4>bieg młodego patrioty – 2700 m</h4>
  ${table(['2027-01-01', '2027-04-25', '30.00 PLN'])}`)

const LISTING = `<div class="event-list-box">
  <h5><a href="zawody_files/zawody13031.html">11. Kobierzycki Bieg z Konstytucją</a></h5>
  <ul><li>Kobierzyce</li></ul><span>2027-05-03</span>
</div>`

// The pages are windows-1250, so the Polish letters the headings are matched on
// have to be encoded that way here too.
const CP1250 = { ą: 0xb9, ć: 0xe6, ę: 0xea, ł: 0xb3, ń: 0xf1, ó: 0xf3, ś: 0x9c, ź: 0x9f, ż: 0xbf, '–': 0x96 }
const encode = (s) => Uint8Array.from([...s], c => CP1250[c] ?? c.charCodeAt(0)).buffer

async function withPage(html, run) {
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes('/statcont/')) return { ok: false, status: 404 }
    return { ok: true, arrayBuffer: async () => encode(String(url).endsWith('/lista.html') ? LISTING : html) }
  }
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

const read = (html, date = '2027-05-03') => withPage(html, () => fetchDetailPage('13031', date))

test('scrape emits the fee range and the last tier end as the deadline', async () => {
  const [row] = await withPage(KOBIERZYCE, () => scrape({ today: '2026-12-23' }))
  assert.equal(row.price_from, 60)
  assert.equal(row.price_to, 150)
  assert.equal(row.registration_deadline, '2027-05-02')
})

test("an event with children's categories only keeps their fee", async () => {
  const detail = await read(page(`<h4>5 - 7 lat (roczniki 2020 - 2022) - ok. 400 m</h4>
    ${table(['2026-11-25', '2027-03-31', '39.00 PLN'], ['2027-04-01', '2027-04-10', '49.00 PLN'])}`))
  assert.equal(detail.priceFrom, 39)
  assert.equal(detail.priceTo, 49)
})

test('tiers sold by number of entries give a fee and no deadline', async () => {
  const detail = await read(page(`<h4>Bieg 5km</h4>${table(['100', '89.00 PLN'], ['300', '99.00 PLN'])}`))
  assert.equal(detail.priceFrom, 89)
  assert.equal(detail.priceTo, 99)
  assert.equal(detail.registrationDeadline, null)
})

test('a fee for some birth years only is not the fee of the race', async () => {
  const detail = await read(page(`<h4>Bieg 5 km</h4>
    ${table(['600', '109.00 PLN'], ['600', '60.00 PLN (Dla roczników: 2009 - 2018)'])}`))
  assert.equal(detail.priceFrom, 109)
})

test('a fee whose birth years take in every adult is the fee of the race', async () => {
  // Tropem Wilczym - Lwówek 2027 (13038): the only row of the page.
  const detail = await read(page(`<h4></h4>
    ${table(['2026-12-29', '2027-02-25', '30.00 PLN (Dla roczników: 1900 - 2010)'])}`), '2027-02-28')
  assert.equal(detail.priceFrom, 30)
  assert.equal(detail.priceTo, 30)
  assert.equal(detail.registrationDeadline, '2027-02-25')
})

test('a fee for seniors or for teenagers only is not the fee of the race', async () => {
  // 15. Półmaraton Jeleniogórski (12977) prices both groups apart.
  const detail = await read(page(`<h4>Bieg 10km</h4>
    ${table(['2026-11-25', '2027-03-31', '79.00 PLN (Dla roczników: 2007 - 2012)'],
            ['2026-11-25', '2027-03-31', '69.00 PLN (Dla roczników: 1900 - 1967)'])}`), '2027-04-11')
  assert.equal(detail.priceFrom, null)
})

const stored = {
  source_id: '13031', date: '2027-05-03', distances: null, regulamin_url: null,
  price_from: 60, price_to: 150, registration_deadline: '2027-05-02',
}
const rescrape = (html, known = stored) => withPage(html, () => scrape({
  knownIds: new Set(['13031']), knownRows: new Map([['13031', known]]), today: '2026-12-23',
}))

test('a re-read that finds no fee table keeps the stored fee and deadline', async () => {
  const [row] = await rescrape(page('<h4>Bieg 5 km</h4>'))
  assert.equal(row.price_from, 60)
  assert.equal(row.price_to, 150)
  assert.equal(row.registration_deadline, '2027-05-02')
})

test('a re-read fee table replaces the stored values as a whole', async () => {
  // The last tier now ends after the race, so the stored deadline is no longer true.
  const [row] = await rescrape(page(`<h4>Bieg 5 km</h4>${table(['2027-01-01', '2027-05-31', '70.00 PLN'])}`))
  assert.equal(row.price_from, 70)
  assert.equal(row.price_to, 70)
  assert.equal(row.registration_deadline, null)
})

test('the fee and the deadline reach the raw table and queue a re-merge', async () => {
  const source = sources.find(s => s.name === 'datasport')
  const known = { ...stored, price_from: null, price_to: null, registration_deadline: null }
  const [raw] = await rescrape(KOBIERZYCE, known)
  const row = source.mapRow(raw)
  assert.deepEqual(
    changedKnownFields(row, known, source.knownColumns).filter(c => c !== 'distances'),
    ['price_from', 'price_to', 'registration_deadline'],
  )
  assert.equal(source.mapRow({ ...raw, price_from: 0, price_to: 0 }).price_from, 0)
})

test('a free start beside a paid one does not make the race free', async () => {
  const paid = ['2026-11-05', '2027-04-04', '190.00 PLN']
  const free = ['2026-11-05', '2027-04-04', '0.00 PLN']
  assert.equal((await read(page(`<h4>Maraton</h4>${table(paid)}65 lat${table(free)}`))).priceFrom, 190)
  assert.equal((await read(page(`<h4>Bieg 5 km</h4>${table(free)}`))).priceFrom, 0)
})

test('a tier that ends after the race leaves the deadline blank', async () => {
  // Signup is still open on 05-01, so 04-30 would be too early.
  const detail = await read(page(`<h4>Bieg 5 km</h4>
    ${table(['2027-01-01', '2027-04-30', '50.00 PLN'], ['2027-05-01', '2027-05-31', '70.00 PLN'])}`))
  assert.equal(detail.registrationDeadline, null)
})

test('a resident-card table is not the lowest fee of the race', async () => {
  const detail = await read(page(`<h4>Bieg 10 km</h4>
    ${table(['2027-01-01', '2027-05-02', '80.00 PLN'])}${RESIDENT}${table(['2027-01-01', '2027-05-02', '40.00 PLN'])}`))
  assert.equal(detail.priceFrom, 80)
  assert.equal(detail.priceTo, 80)
})

test('birth years of adults do not make a category a children\'s one', async () => {
  const detail = await read(page(`<h4>Bieg 5 km (roczniki 2008 i starsi)</h4>
    ${table(['2027-01-01', '2027-05-02', '70.00 PLN'])}
    <h4>Bieg 10 km</h4>${table(['2027-01-01', '2027-05-02', '90.00 PLN'])}`))
  assert.equal(detail.priceFrom, 70)
})

test('a page with no fee table gives no fee and no deadline', async () => {
  const detail = await read(page('<h4>Bieg 5 km</h4>'))
  assert.equal(detail.priceFrom, null)
  assert.equal(detail.priceTo, null)
  assert.equal(detail.registrationDeadline, null)
})

test('a re-merge fills an empty fee, deadline and distances and replaces none', () => {
  const source = sources.find(s => s.name === 'datasport')
  const row = { name: 'Bieg', distances: '42.2 km, 21.1 km', price_from: 130, price_to: 460, registration_deadline: '2027-09-04' }

  const mined = { name: 'Bieg stary', distances: '8 km, 42 km', price_from: 150, price_to: null, registration_deadline: '2027-08-07' }
  const kept = mergeRawFields(mined, row, source, true)
  assert.deepEqual(kept.updates, { name: 'Bieg' })
  assert.deepEqual(kept.filledFields, [])

  const empty = mergeRawFields({ name: 'Bieg' }, row, source, true)
  assert.deepEqual(empty.updates, row)
  assert.deepEqual(empty.filledFields.sort(), ['distances', 'price_from', 'price_to', 'registration_deadline'])
})

test('a source without fillOnlyFields still replaces its own values', () => {
  const out = mergeRawFields({ price_from: 50, distances: '5 km' }, { price_from: 60, distances: '6 km' }, {}, true)
  assert.deepEqual(out.updates, { price_from: 60, distances: '6 km' })
  assert.deepEqual(out.overwrittenFields.sort(), ['distances', 'price_from'])
})

test("a re-merge keeps the children's flag, which datasport never states", () => {
  const source = sources.find(s => s.name === 'datasport')
  // mergeIntoScraperAll builds the row with is_kids: raw.is_kids || false.
  const out = mergeRawFields({ is_kids: true }, { is_kids: false }, source, true)
  assert.deepEqual(out, { updates: {}, overwrittenFields: [], filledFields: [] })
})
