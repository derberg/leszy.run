import { test } from 'node:test'
import assert from 'node:assert/strict'
import { raceKindConflict } from '../src/lib/raceKind.js'

// The same cases as enricher/tests/test_race_kind_and_site_address.py.
const MARATON = { name: 'Poznań Maraton' }

test('a half marathon address is not a marathon\'s', () => {
  assert.equal(raceKindConflict(MARATON, 'https://halfmarathon.poznan.pl/strefa-zawodnika/zgloszenia/'), true)
  assert.equal(raceKindConflict(MARATON, 'https://example.pl/polmaraton/zapisy'), true)
  assert.equal(raceKindConflict(MARATON, 'https://poznanhalfmarathon.pl/zapisy'), true)
  assert.equal(raceKindConflict(MARATON, 'https://marathon.poznan.pl/strefa-zawodnika/zgloszenia/'), false)
})

test('a marathon address is not a half marathon\'s', () => {
  const half = { name: 'Poznań Półmaraton' }
  assert.equal(raceKindConflict(half, 'https://marathon.poznan.pl/strefa-zawodnika/zgloszenia/'), true)
  assert.equal(raceKindConflict(half, 'https://halfmarathon.poznan.pl/strefa-zawodnika/zgloszenia/'), false)
  assert.equal(raceKindConflict(half, 'https://polmaratonopole.pl/zapisy'), false)
  assert.equal(raceKindConflict({ name: 'Pół Maraton Sobótka' }, 'https://marathon.sobotka.pl/zapisy'), true)
})

test('what must not be judged', () => {
  const both = { name: 'Silesia Ultramarathon, Silesia Marathon, Silesia Half Marathon' }
  assert.equal(raceKindConflict(both, 'https://silesiamarathon.pl/start-zapisow-silesia-marathon-2026/'), false)
  assert.equal(raceKindConflict({ name: 'Bieg Niepodległości' }, 'https://halfmarathon.poznan.pl/x'), false)
  assert.equal(raceKindConflict(MARATON, 'https://poznanmaraton.pl/2026/11/24/zapisy-ruszyly/'), false)
  assert.equal(raceKindConflict({ name: 'Maraton Warszawski' }, 'https://maratonwarszawski.com/on-behalf-of/'), false)
  assert.equal(raceKindConflict({ name: 'Półmaraton Warszawski' }, 'https://maratonczykpomiarczasu.pl/zapisy/123'), false)
  assert.equal(raceKindConflict({ name: 'Półmaraton Warszawski' }, 'https://zapisy.maratonwarszawski.com/'), false)
  assert.equal(raceKindConflict({ name: '1/2 Maratonu Ślężańskiego' }, 'https://maratonslezanski.pl/zapisy'), false)
  assert.equal(raceKindConflict({ name: 'Pół Maraton Sobótka' }, 'https://polmaratonsobotka.pl/'), false)
  assert.equal(raceKindConflict({ name: 'Tarnopol Maraton' }, 'https://marathon.tarnopol.pl/'), false)
  assert.equal(raceKindConflict(MARATON, 'not a url'), false)
})

test('an address with Polish letters is judged like the Python copy', () => {
  assert.equal(raceKindConflict(MARATON, 'https://x.pl/półmaraton/zapisy'), true)
  assert.equal(raceKindConflict(MARATON, 'https://półmaraton.pl/zapisy'), true)
})
