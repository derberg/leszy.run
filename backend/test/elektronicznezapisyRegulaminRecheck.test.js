import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedKnownFields, sources } from '../src/scrapers/index.js'
import { needsDetail } from '../src/scrapers/sources/elektronicznezapisy.js'

// XV Edycja Biegu Tropem Wilczym - Jędrzejów 2027 (16488) was scraped on
// 2026-12-31 at 07:05 with its distances and price. The organizer's regulamin
// PDF was created at 08:25. A row with distances and a price was never re-read,
// so the regulamin could not arrive.
const source = sources.find((s) => s.name === 'elektronicznezapisy')
const PDF = 'https://elektronicznezapisy.pl/download/23y0X4p480W0U1E7C9V8N7A0H5v5u7D7/open'
const TODAY = '2026-12-31'

// Only the columns index.js reads back reach needsDetail.
function readBack(stored) {
  const columns = source.knownColumns.split(',').map((c) => c.trim())
  return Object.fromEntries(columns.map((c) => [c, stored[c] ?? null]))
}

const STORED = {
  source_id: '16488', date: '2027-02-28', distances: '5 km, 10 km', price_from: 50,
  regulamin_urls: null, regulamin_url: null,
}

function reRead(overrides) {
  const known = readBack({ ...STORED, ...overrides })
  return needsDetail({ eventId: '16488' }, new Set(['16488']), new Map([['16488', known]]), TODAY)
}

test('a future row with distances and a price but no regulamin is re-read', () => {
  assert.equal(reRead({}), true)
  assert.equal(reRead({ regulamin_urls: [] }), true)
})

test('a row that has a regulamin, or a past race, costs no request', () => {
  assert.equal(reRead({ regulamin_urls: [PDF] }), false)
  // The dostartu-like API fills regulamin_url and leaves the page's list empty.
  assert.equal(reRead({ regulamin_url: 'https://dostartu.pl/statute_files/1_pl.pdf' }), false)
  assert.equal(reRead({ date: '2026-12-30' }), false)
})

test('a regulamin added after the first scrape queues the row for re-merge', () => {
  const scraped = { name: 'XV Edycja Biegu Tropem Wilczym', ...STORED }
  const known = readBack(STORED)
  assert.deepEqual(changedKnownFields(source.mapRow({ ...scraped, regulamin_urls: [PDF] }), known, source.knownColumns), ['regulamin_urls'])
  // Still no regulamin on the page: the row keeps merged_at.
  assert.deepEqual(changedKnownFields(source.mapRow({ ...scraped, regulamin_urls: [] }), known, source.knownColumns), [])
})
