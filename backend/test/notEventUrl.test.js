import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isSearchOrMapUrl, eventUrl } from '../src/lib/notEventUrl.js'

// Every URL below was in scraper_all on 2026-12-08.
test('a search or map address is not an event URL', () => {
  assert.equal(isSearchOrMapUrl('https://www.google.com/search?q=Strzelinski%20Rogaining%20registration'), true)
  assert.equal(isSearchOrMapUrl('https://www.google.com/search?q=Domki+Letniskowe+Frida+wiele&oq=x'), true)
  assert.equal(isSearchOrMapUrl('https://www.google.com/maps/search/Wejherowo,+ul.+Sobieskiego+255?entry=gmail'), true)
  assert.equal(isSearchOrMapUrl('https://maps.app.goo.gl/abc123'), true)
  assert.equal(isSearchOrMapUrl('https://www.google.pl/maps/place/Strzelin'), true)
  assert.equal(eventUrl('https://www.google.com/search?q=9%20x%20Kopa%20Cwila%20Warszawa%20zapisy'), null)
})

test('event pages, forms and documents stay', () => {
  assert.equal(isSearchOrMapUrl('https://docs.google.com/forms/d/e/abc/viewform'), false)
  assert.equal(isSearchOrMapUrl('https://drive.google.com/file/d/abc/view'), false)
  assert.equal(isSearchOrMapUrl('https://sites.google.com/view/bieg'), false)
  assert.equal(isSearchOrMapUrl('https://zapisy.rogaining.pl/46/'), false)
  assert.equal(isSearchOrMapUrl('not a url'), false)
  assert.equal(eventUrl('https://elektronicznezapisy.pl/event/16080/signup.html'), 'https://elektronicznezapisy.pl/event/16080/signup.html')
  assert.equal(eventUrl(null), null)
})
