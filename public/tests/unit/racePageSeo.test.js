import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editionLabel, pageIndexable, buildJsonLd } from '../../src/lib/racePageSeo.js'

test('an edition label names its days once', () => {
  assert.equal(editionLabel({ edition: '2026-05-01', lastDate: '2026-05-01' }), '1 maja 2026')
  assert.equal(editionLabel({ edition: '2026-05-01', lastDate: '2026-05-02' }), '1–2 maja 2026')
  assert.equal(editionLabel({ edition: '2026-04-30', lastDate: '2026-05-02' }), '30 kwietnia – 2 maja 2026')
  assert.equal(editionLabel({ edition: '2026-12-31', lastDate: '2027-01-01' }), '31 grudnia 2026 – 1 stycznia 2027')
})

test('the series page is always indexed, another edition only until it is over', () => {
  assert.equal(pageIndexable({ isMain: true, lastDate: '2025-01-01' }, '2026-12-20'), true)
  assert.equal(pageIndexable({ isMain: false, lastDate: '2027-01-01' }, '2026-12-20'), true)
  assert.equal(pageIndexable({ isMain: false, lastDate: '2026-12-19' }, '2026-12-20'), false)
})

test('the structured data has one SportsEvent per race and a breadcrumb to the series', () => {
  const page = { path: '/kalendarz/bieg/2026-05-01', series: 'bieg', edition: '2026-05-01', isMain: false }
  const races = [
    { slug: 'bieg-2026-05-01', name: 'Bieg', date: '2026-05-01', location: 'Szubin' },
    { slug: 'bieg-dzieci-2026-05-01', name: 'Bieg - dzieci', date: '2026-05-01', location: 'Szubin' },
  ]
  const ld = buildJsonLd(page, races)
  const events = ld['@graph'].filter(n => n['@type'] === 'SportsEvent')
  assert.deepEqual(events.map(e => e.url), ['https://www.leszy.run/kalendarz/bieg/2026-05-01', 'https://www.leszy.run/kalendarz/bieg/2026-05-01'])
  assert.equal(events[1].image, 'https://www.leszy.run/kalendarz/bieg-dzieci-2026-05-01/og.png')
  const crumbs = ld['@graph'].find(n => n['@type'] === 'BreadcrumbList').itemListElement
  assert.deepEqual(crumbs.map(c => c.item), [
    'https://www.leszy.run', 'https://www.leszy.run/kalendarz', 'https://www.leszy.run/kalendarz/bieg', 'https://www.leszy.run/kalendarz/bieg/2026-05-01',
  ])
})

test('a past edition is indexed only when it has LESZY.RUN results', () => {
  assert.equal(pageIndexable({ isMain: false, lastDate: '2026-04-12' }, '2026-12-20'), false)
  assert.equal(pageIndexable({ isMain: false, lastDate: '2026-04-12', hasResults: true }, '2026-12-20'), true)
})
