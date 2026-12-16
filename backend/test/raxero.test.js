import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  parseListing, parseDetail, buildRow, townFromVenue, detectEventTypes, isoDate,
} from '../src/scrapers/sources/raxero.js'

// Pages of www.raxero.com as served on 2026-12-16, scripts and styles removed
// except the venue coordinates.
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8')

const ULTRA = { editionId: '122', url: 'https://www.raxero.com/wydarzenie/58-ultra-ck-maraton/122-ultra-ck-maraton' }
const GORALA = {
  editionId: '123',
  url: 'https://www.raxero.com/wydarzenie/59-i-zimowy-bieg-gorala-szlakiem-papieskim-oraz-marsz-nordic-walking/123-i-zimowy-bieg-gorala-szlakiem-papieskim-oraz-marsz-nordic-walking',
}

test('the home page lists each upcoming edition once, keyed by edition id', () => {
  const entries = parseListing(fixture('raxero-home'))
  assert.deepEqual(entries.map(e => e.editionId).sort(), ['122', '123', '124'])
  assert.equal(entries.find(e => e.editionId === '122').url, ULTRA.url)
})

test('an open event: sign-up button, regulamin tab, price tiers, coordinates', () => {
  const row = buildRow(GORALA, parseDetail(fixture('raxero-zimowy-gorala')))
  assert.equal(row.name, 'I Zimowy Bieg Górala Szlakiem Papieskim oraz marsz Nordic Walking')
  assert.equal(row.date, '2027-01-16')
  assert.equal(row.location, 'Laliki')
  assert.equal(row.distances, '22 km, 10 km, 5 km')
  assert.equal(row.registration_url, GORALA.url.replace('/wydarzenie/', '/zapisz/'))
  // storage/125/reg.pdf says nothing; the tab's label "Regulamin" does.
  assert.equal(row.regulamin_url, 'https://www.raxero.com/storage/125/reg.pdf')
  assert.equal(row.price_from, 70)
  assert.equal(row.price_to, 150)
  assert.equal(row.registration_deadline, '2027-01-16')
  assert.deepEqual([row.lat, row.lng], [49.5456485, 19.0162878])
  assert.deepEqual(row.event_types, ['nordic walking'])
  assert.equal(row.source, 'raxero')
  assert.equal(row.source_id, '123')
  assert.equal(row.source_url, GORALA.url)
})

test('an MTB distance counts toward neither the distances nor the prices', () => {
  const row = buildRow(ULTRA, parseDetail(fixture('raxero-ultra-ck')))
  assert.equal(row.name, 'ULTRA CK MARATON')
  assert.equal(row.location, 'Kielce')
  // The ultra tab's label has no number; its route table says 51,18 km.
  assert.equal(row.distances, '51.2 km, 15 km')
  // Runs: 169/199 and 99/129 zł. The MTB tab's 119/149 zł stays out.
  assert.equal(row.price_from, 99)
  assert.equal(row.price_to, 199)
  // The last price tier ends two days before the race.
  assert.equal(row.registration_deadline, '2027-01-04')
  assert.equal(row.regulamin_url, 'https://www.raxero.com/storage/124/REGULAMIN-UCK-2027.pdf')
})

test('a closed event links its own page and states the deadline', () => {
  const entry = { editionId: '116', url: 'https://www.raxero.com/wydarzenie/53-viii-bieg-lisow-jedrzejow/116-jedrzejowski-bieg-uliczny-imkazimierza-mazurkiewicza' }
  const row = buildRow(entry, parseDetail(fixture('raxero-bieg-lisow-closed')))
  assert.equal(row.registration_url, entry.url)
  assert.equal(row.registration_deadline, '2026-06-05')
  assert.equal(row.location, 'Jędrzejów')
  assert.equal(row.regulamin_url, 'https://www.raxero.com/storage/91/REG_BL_26.pdf')
})

test('an event made only of bike or swim distances is dropped', () => {
  const detail = {
    name: 'mtbcrossmaraton: Daleszyce', date: '2027-05-01', venue: 'Daleszyce', regulaminUrl: null,
    signUp: null, closedOn: null, lat: null, lng: null,
    distances: [{ label: 'MTB Mega', km: '50 km', prices: [100], tierEnds: [] }],
  }
  assert.equal(buildRow({ editionId: '1', url: 'u' }, detail), null)
})

test('the town is cut off the venue, and capitals become a name', () => {
  assert.equal(townFromVenue('KIELCE Hala Legionów ul.L.Drogosza'), 'Kielce')
  assert.equal(townFromVenue('Jędrzejów Świętej Barbary'), 'Jędrzejów')
  assert.equal(townFromVenue('Laliki'), 'Laliki')
  assert.equal(townFromVenue('Busko-Zdrój'), 'Busko-Zdrój')
  assert.equal(townFromVenue('MIEDZIANA GÓRA'), 'Miedziana Góra')
  assert.equal(townFromVenue(''), null)
})

test('a style from a distance tab only when the name has none', () => {
  assert.deepEqual(detectEventTypes('Bieg Leśny', ['Nordic Walking 5km']), ['trail'])
  assert.deepEqual(detectEventTypes('Bieg Niepodległości', ['Bieg 10km', 'Nordic Walking 5km']), ['nordic walking'])
  assert.deepEqual(detectEventTypes('Bieg Niepodległości', ['Bieg 10km']), [])
})

test('dates are read as DD.MM.YYYY', () => {
  assert.equal(isoDate(' 6.01.2027 '), '2027-01-06')
  assert.equal(isoDate('-'), null)
})

test('a single distance has no tab button; its label is the pane heading', () => {
  const entry = { editionId: '124', url: 'https://www.raxero.com/wydarzenie/60-kielecki-bieg-sylwestrowy-2026/124-kielecki-bieg-sylwestrowy-2026' }
  const row = buildRow(entry, parseDetail(fixture('raxero-sylwestrowy')))
  assert.equal(row.name, 'KIELECKI BIEG SYLWESTROWY 2026')
  assert.equal(row.date, '2026-12-31')
  assert.equal(row.distances, '5 km')
  assert.equal(row.price_from, 65)
  assert.equal(row.price_to, 65)
})

test('an amount of a thousand or more keeps its thousands', () => {
  const html = fixture('raxero-sylwestrowy').replace('65,00 PLN', '1 200,00 PLN')
  const row = buildRow({ editionId: '124', url: 'u' }, parseDetail(html))
  assert.equal(row.price_to, 1200)
})
