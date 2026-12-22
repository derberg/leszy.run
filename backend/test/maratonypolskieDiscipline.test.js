import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSearchResults, wantsEvent } from '../src/scrapers/sources/maratonypolskie.js'
import { changedKnownFields, unionArray } from '../src/scrapers/index.js'

// Each listing row starts with a discipline icon. The detail page labels them:
// ik_63 "Biegi przełajowe", ik_61 "Biegi górskie", ik_70 "Ultra". ik_01 is the
// plain running icon and appears on forest cross runs and road 5 km alike, so
// it says nothing. Before this, the scraper read the icon only to drop ski races,
// and 3 Bieg Niezłomnych (91768, ik_63) and Wilcze Gronie (91704, ik_61) sat in
// the review queue with no event type (2026-12-22). Markup from the listing.

const row = (icon, date, city, code, name) => `<TR><TD BGCOLOR='#5C87E4'><CENTER><img src='pikto/szare/${icon}' border='0' align='middle' alt=''></TD><TD BGCOLOR='#CCCCCC'><FONT SIZE=1 FACE='verdana' COLOR='black'><CENTER>${date} (nd)</TD><TD BGCOLOR='#DDDDDD' ALIGN='left'><FONT SIZE=1 FACE='verdana' COLOR='black'>${city}</TD><TD BGCOLOR='#DDDDDD' ALIGN='left'><FONT SIZE=1 FACE='verdana' COLOR='black'><a class='czte' href='mp_index.php?dzial=3&action=5&code=${code}&bieganie'>${name}</a></TD></TD></TR>`

const page = rows => `<table><tr><td>wyszukane zawody</td></tr><tr><td>DATA</td><td>MIEJSCE</td><td>NAZWA</td></tr>${rows.join('')}</table>`

test('the discipline icon gives the event type', () => {
  const html = page([
    row('ik_63.gif', '28.02.2027', 'Luboń', '91768', '3 Bieg Niezłomnych'),
    row('ik_61.gif', '06.02.2027', 'Łękawica', '91704', 'Wilcze Gronie'),
    row('ik_70.gif', '06.03.2027', 'Kocioł', '91800', 'V Ultra Kocioł'),
    row('ik_01.gif', '24.01.2027', 'Katowice', '91733', 'XV Panewnicki Bieg Dzika'),
  ])
  const types = Object.fromEntries(parseSearchResults(html, '2026-12-22').map(e => [e.source_id, e.event_types]))
  assert.deepEqual(types, { 91768: ['trail'], 91704: ['trail'], 91800: ['ultra'], 91733: [] })
})

test('a known row is listed again once, to store a type it lacks', () => {
  const knownIds = new Set(['91768', '91733'])
  const knownRows = new Map([
    ['91768', { source_id: '91768', name: '3 Bieg Niezłomnych', event_types: null }],
    ['91733', { source_id: '91733', name: 'XV Panewnicki Bieg Dzika', event_types: null }],
  ])
  assert.equal(wantsEvent({ source_id: '91768', name: '3 Bieg Niezłomnych', event_types: ['trail'] }, knownIds, knownRows), true)
  // the plain icon has no type to store, so the row stays skipped
  assert.equal(wantsEvent({ source_id: '91733', name: 'XV Panewnicki Bieg Dzika', event_types: [] }, knownIds, knownRows), false)
  knownRows.set('91768', { ...knownRows.get('91768'), event_types: ['trail'] })
  assert.equal(wantsEvent({ source_id: '91768', name: '3 Bieg Niezłomnych', event_types: ['trail'] }, knownIds, knownRows), false)
})

test('a stored type array equal to the scraped one is not a change', () => {
  assert.deepEqual(changedKnownFields({ event_types: ['trail'] }, { event_types: ['trail'] }, 'source_id, event_types'), [])
  assert.deepEqual(changedKnownFields({ event_types: ['trail'] }, { event_types: null }, 'source_id, event_types'), ['event_types'])
  assert.deepEqual(changedKnownFields({ event_types: null }, { event_types: null }, 'source_id, event_types'), [])
})

// A re-listed row must not shrink the enricher's list in scraper_all to the
// icon's one type (["trail","ultra"] -> ["ultra"]): event_types is additive here.
test('the icon type is added to the stored types, never replaces them', () => {
  assert.equal(unionArray(['trail', 'ultra'], ['ultra']), null)
  assert.equal(unionArray(['nordic walking', 'trail'], ['trail']), null)
  assert.equal(unionArray(['uliczny'], ['trail']), null)
  assert.deepEqual(unionArray(['trail'], ['ultra']), ['trail', 'ultra'])
  assert.deepEqual(unionArray(['nocny'], ['trail']), ['nocny', 'trail'])
  assert.deepEqual(unionArray(null, ['trail']), ['trail'])
})
