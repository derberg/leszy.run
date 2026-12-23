import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eventCoords } from '../src/scrapers/sources/dostartu.js'

test("dostartu's default map pin is no location", () => {
  // An organizer who never moves the pin leaves it at the middle of Poland,
  // near Łódź. Taken as coordinates it made four Sztafeta JYSK 2027 stages
  // (Gnatowo, Krzyżowo, Czerteż, Wólka Tuczępska) and 13. Cross Mikołajkowy
  // Łódzkie, and 27 scraper_all rows carried it on 2026-12-23. Without
  // coordinates the geocoder resolves the town instead.
  assert.deepEqual(eventCoords({ locationLat: 52.142479791733, locationLng: 19.423828125 }), { lat: null, lng: null })
  assert.deepEqual(eventCoords({ locationLat: '52.142479791733', locationLng: '19.423828125' }), { lat: null, lng: null })
})

test('a real pin is kept', () => {
  assert.deepEqual(
    eventCoords({ locationLat: 50.65588184992, locationLng: 19.354991978799 }),
    { lat: 50.65588184992, lng: 19.354991978799 }
  )
})

test('no pin is no location', () => {
  assert.deepEqual(eventCoords({}), { lat: null, lng: null })
})
