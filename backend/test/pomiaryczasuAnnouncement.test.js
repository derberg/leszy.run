import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scrape } from '../src/scrapers/sources/pomiaryczasu.js'

const B = 'https://www.pomiaryczasu.pl'
const row = (date, name, slug, signup) => `<tr>
  <td class="events_list-event_start">${date}</td><td class="events_list-event_name">${name}</td>
  <td class="events_list-type_name">Zawody Biegowe</td>
  <td class="events_list-event_details"><a href="${B}/event/${slug}/">Szczegóły</a></td>
  <td class="events_list-event_signup">${signup ? `<a href="${B}/registration/${slug}/">Zapisz się</a>` : ''}</td><td></td></tr>`
const LISTING = `<table class="events_list">
  ${row('16.01.2027', 'I Zimowy Bieg Górala', 'i_zimowy', true)}
  ${row('07.11.2027', '37. Bieg Legionów', '37__bieg_legionow', false)}
</table>`
const BARE_PAGE = '<html><body><h1>37. Bieg Legionów</h1>Typ zawodów: Zawody Biegowe</body></html>'

function withFetch(fn) {
  const real = globalThis.fetch
  const realTimeout = globalThis.setTimeout
  globalThis.setTimeout = (cb) => realTimeout(cb, 0)
  globalThis.fetch = async (url) => ({ ok: true, status: 200, text: async () => (String(url) === `${B}/` ? LISTING : BARE_PAGE) })
  return fn().finally(() => { globalThis.fetch = real; globalThis.setTimeout = realTimeout })
}

test('an announcement with no sign-up and no site is not an event yet (37. Bieg Legionów, 2026-12-17)', () => withFetch(async () => {
  const rows = await scrape()
  assert.deepEqual(rows.map((r) => r.source_id), ['i_zimowy'])
  assert.equal(rows[0].registration_url, `${B}/registration/i_zimowy/`)
}))

test('a known row with no link is read again; a complete known row is not', () => withFetch(async () => {
  const knownIds = new Set(['i_zimowy', '37__bieg_legionow'])
  const knownRows = new Map([
    ['i_zimowy', { source_id: 'i_zimowy', registration_url: null, website: null }],
    ['37__bieg_legionow', { source_id: '37__bieg_legionow', registration_url: 'x', website: null }],
  ])
  const rows = await scrape({ knownIds, knownRows })
  assert.deepEqual(rows.map((r) => r.source_id), ['i_zimowy'])
}))
