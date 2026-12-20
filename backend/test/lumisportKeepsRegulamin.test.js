import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existingRowUpdate, sources } from '../src/scrapers/index.js'

// lumisport fetches the product page, where the regulamin link lives, only for a
// NEW slug. For a known slug it returns regulamin_url: null, and the selective
// UPDATE of an existing row wrote that null over the link stored on the first
// scrape, so scraper_lumisport lost its regulamin on every run after the first.
const lumisport = sources.find((s) => s.name === 'lumisport')

function mapped(overrides) {
  return lumisport.mapRow({
    name: 'Bieg Testowy 2027',
    date: '2027-05-01',
    source_id: 'bieg-testowy-2027',
    source_url: 'https://lumisport.pl/produkt/bieg-testowy-2027/',
    registration_url: 'https://lumisport.pl/produkt/bieg-testowy-2027/',
    website: 'https://lumisport.pl/produkt/bieg-testowy-2027/',
    distances: '5 km, 10 km',
    price_from: 60,
    price_to: 80,
    regulamin_url: null,
    ...overrides,
  })
}

test('a known lumisport row keeps its stored regulamin_url when the re-scrape did not fetch it', () => {
  const fields = existingRowUpdate(mapped({}), lumisport)
  assert.equal('regulamin_url' in fields, false)
  assert.equal(fields.distances, '5 km, 10 km')
  assert.equal(fields.price_from, 60)
  assert.equal('source_id' in fields, false)
})

test('a regulamin_url the lumisport re-scrape did fetch is still written', () => {
  const url = 'https://lumisport.pl/wp-content/uploads/regulamin.pdf'
  const fields = existingRowUpdate(mapped({ regulamin_url: url }), lumisport)
  assert.equal(fields.regulamin_url, url)
})

test('a source that fetches every field on each run still writes its nulls', () => {
  const dostartu = sources.find((s) => s.name === 'dostartu')
  const row = dostartu.mapRow({ name: 'X', date: '2027-01-01', source_id: '1', regulamin_url: null })
  const fields = existingRowUpdate(row, dostartu)
  assert.equal(fields.regulamin_url, null)
})
