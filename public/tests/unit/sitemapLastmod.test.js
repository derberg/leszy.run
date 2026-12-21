import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageLastmod } from '../../scripts/generate-event-pages.js'

const manifest = {
  a: { changed_at: '2026-03-01' },
  b: { changed_at: '2026-06-10' },
  k: { created_at: '2026-02-01T08:00:00Z' },
}
const pages = [
  { series: 's', path: '/kalendarz/s', isMain: true, slugs: ['b'], editions: [{ lastDate: '2026-04-12' }, { lastDate: '2027-04-18' }] },
  { series: 's', path: '/kalendarz/s/2026-04-12', isMain: false, slugs: ['a', 'k'] },
]

test('an edition page: the latest change of its races (created_at day when never stamped)', () => {
  assert.equal(pageLastmod(pages[1], pages, manifest, '2026-12-20'), '2026-03-01')
})

test('the series page: every race of the series, and the day after an edition ended', () => {
  assert.equal(pageLastmod(pages[0], pages, manifest, '2026-12-20'), '2026-06-10')
  const quiet = { a: { changed_at: '2026-01-01' }, b: { changed_at: '2026-01-02' }, k: {} }
  assert.equal(pageLastmod(pages[0], pages, quiet, '2026-12-20'), '2026-04-13')
})

test('never a day after today, null without dates', () => {
  assert.equal(pageLastmod(pages[1], pages, { a: { changed_at: '2027-01-01' } }, '2026-12-20'), null)
})

test('a past edition with results: at least the day after it ended', () => {
  const page = { series: 's', isMain: false, slugs: ['a'], lastDate: '2026-04-12', hasResults: true }
  assert.equal(pageLastmod(page, [page], { a: { changed_at: '2026-03-01' } }, '2026-12-20'), '2026-04-13')
})
