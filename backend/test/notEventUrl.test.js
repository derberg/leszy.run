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

// 2026-12-14: biegigorskie took the ZAPISY cell's link for Zimowy Bieg Zbója,
// https://www.biegzboja.pl/, the race's home page, as its registration URL.
test('a site root is never a registration URL', async () => {
  const { isSiteRoot, registrationAndWebsite } = await import('../src/lib/notEventUrl.js')
  assert.equal(isSiteRoot('https://www.biegzboja.pl/'), true)
  assert.equal(isSiteRoot('https://biegikoszalin.eu'), true)
  assert.equal(isSiteRoot('https://biegikoszalin.eu/#zapisy'), true)
  assert.equal(isSiteRoot('https://www.biegzboja.pl/zapisy'), false)
  assert.equal(isSiteRoot('https://site.pl/?event=12'), false)
  // A dedicated registration subdomain's root IS the sign-up page.
  assert.equal(isSiteRoot('https://rejestracja.maratonwarszawski.com/'), false)
  assert.equal(isSiteRoot('https://zapisy.rogaining.pl/'), false)
  assert.equal(isSiteRoot('not a url'), false)
  assert.equal(isSiteRoot(null), false)

  // Moved to website when that is empty.
  assert.deepEqual(
    registrationAndWebsite('https://www.biegzboja.pl/', null),
    { registration_url: null, website: 'https://www.biegzboja.pl/' },
  )
  // Dropped when a website is already known.
  assert.deepEqual(
    registrationAndWebsite('https://www.biegzboja.pl/', 'https://www.facebook.com/biegzboja'),
    { registration_url: null, website: 'https://www.facebook.com/biegzboja' },
  )
  // A registration platform's root is no event's website either.
  assert.deepEqual(
    registrationAndWebsite('https://b4sportonline.pl/', null),
    { registration_url: null, website: null },
  )
  // Untouched otherwise.
  assert.deepEqual(
    registrationAndWebsite('https://b4sportonline.pl/ultra_swir/', 'https://x.pl/'),
    { registration_url: 'https://b4sportonline.pl/ultra_swir/', website: 'https://x.pl/' },
  )
  assert.deepEqual(registrationAndWebsite(null, null), { registration_url: null, website: null })
})
