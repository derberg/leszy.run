import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scrape, typesFromTaxonomy } from '../src/scrapers/sources/motivato.js'
import { sources, changedKnownFields, mergeRawFields } from '../src/scrapers/index.js'

const motivato = sources.find((s) => s.name === 'motivato')

// The card of motivato:polmaraton-moscicki-2027, reduced to what scrape() reads.
const card = (surface) => `
  <article data-race-item data-id="polmaraton-moscicki-2027" data-date="2027-09-11"
    data-surface="${surface}" data-distance="polmaraton" data-search="2. półmaraton mościcki tarnów 21,0975 km">
    <div data-card-body>
      <h3 data-race-title><a href="/biegi/polmaraton-moscicki-2027/">2. Półmaraton Mościcki</a></h3>
      <p>Tarnów, małopolskie</p>
      <span class="bg-zinc-100">21,0975 km</span>
    </div>
  </article>`

async function scrapeCard(t, surface) {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, text: async () => card(surface) }))
  const [row] = await scrape()
  return motivato.mapRow(row)
}

test('a road race with no style in its name is uliczny', async (t) => {
  assert.deepEqual((await scrapeCard(t, 'road')).event_types, ['uliczny'])
})

test('no stated surface gives no type', async (t) => {
  assert.equal((await scrapeCard(t, '')).event_types, null)
})

test('the off-road signals win over the road surface', () => {
  assert.deepEqual(typesFromTaxonomy('road', 'maraton gorskie'), ['trail'])
  assert.deepEqual(typesFromTaxonomy('mountain', '10km'), ['trail'])
  assert.deepEqual(typesFromTaxonomy('trail', '10km'), ['trail'])
})

test('a kids-only card gets no style, a road race with a kids run does', () => {
  assert.deepEqual(typesFromTaxonomy('road', 'dzieci'), [])
  assert.deepEqual(typesFromTaxonomy('road', 'maraton 10km dzieci'), ['uliczny'])
})

test('a known row stored without a type is queued for re-merge, once', async (t) => {
  const row = await scrapeCard(t, 'road')
  const known = { source_id: row.source_id, event_types: null }
  assert.deepEqual(changedKnownFields(row, known, motivato.knownColumns), ['event_types'])
  assert.deepEqual(changedKnownFields(row, { ...known, event_types: ['uliczny'] }, motivato.knownColumns), [])
})

test('the re-merge adds the type and keeps what the enricher found', async (t) => {
  const row = await scrapeCard(t, 'road')
  const stored = {
    ...row,
    event_types: null,
    distances: '21.1 km, 5 km',
    registration_url: 'https://dostartu.pl/polmaraton-moscicki-v1',
    regulamin_url: 'https://example.pl/regulamin.pdf',
    website: 'https://example.pl/',
    registration_deadline: '2027-09-01',
    is_kids: true,
  }
  const incoming = {
    ...row,
    registration_url: 'https://dostartu.pl/other-v2',
    regulamin_url: 'https://example.pl/other.pdf',
    website: 'https://example.org/',
    registration_deadline: '2027-08-01',
  }
  const { updates } = mergeRawFields(stored, incoming, motivato, true)
  assert.deepEqual(updates.event_types, ['uliczny'])
  for (const field of ['distances', 'registration_url', 'regulamin_url', 'website', 'registration_deadline', 'is_kids']) {
    assert.equal(field in updates, false, `${field} must keep the stored value`)
  }

  // A terrain read from the regulamin is not joined by the surface label.
  const trail = mergeRawFields({ ...stored, event_types: ['trail', 'ultra'] }, incoming, motivato, true)
  assert.equal('event_types' in trail.updates, false)
})
