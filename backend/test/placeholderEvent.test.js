import { test } from 'node:test'
import assert from 'node:assert/strict'
import { looksPlaceholder } from '../src/lib/placeholderEvent.js'

test('drops a platform demo event', () => {
  assert.equal(looksPlaceholder({ name: 'Marathon Przykładowy', location: 'Przykładowo' }), true)
  assert.equal(looksPlaceholder({ name: 'Bieg', location: 'Przykladowo' }), true)
  assert.equal(looksPlaceholder({ name: 'Lorem ipsum dolor', location: 'Warszawa' }), true)
})

test('drops a date reservation listed as an event', () => {
  // chronotex.pl 1412/1413 on 2026-12-16: "Nazwa zawodów: REZERWACJA", no
  // organizer, registration closed. The timing company holds the date for a race
  // that has no name yet.
  assert.equal(looksPlaceholder({ name: 'REZERWACJA', location: 'Futoma' }), true)
  assert.equal(looksPlaceholder({ name: ' Rezerwacja terminu ', location: 'Jadowniki' }), true)
})

test('keeps real races', () => {
  assert.equal(looksPlaceholder({ name: 'Poznań Maraton', location: 'Poznań' }), false)
  assert.equal(looksPlaceholder({ name: 'Bieg Przyjaźni', location: 'Przykona' }), false)
  assert.equal(looksPlaceholder({ name: 'Bieg bez rezerwacji', location: 'Kraków' }), false)
  assert.equal(looksPlaceholder({}), false)
})

test('drops a platform test event', () => {
  // dostartu 3621 and 17752, active on the public calendar on 2026-12-17, and
  // the datasport, egepard and zapisyonline tests rejected by hand before them.
  for (const name of [
    'Sylwestrowy bieg testowy',
    'Zawody testowe dla MKTeam',
    'zawody testowe',
    'Test_2026',
    'Test PKO',
    'Test Voucherów 2025',
    'Test importu 2025',
    'Biegi górskie w Falenicy - test',
    'TEST',
  ]) assert.equal(looksPlaceholder({ name, location: 'Kraków' }), true, name)
})

test('keeps the Cooper test and other races with test in a word', () => {
  for (const name of [
    'Test Coopera',
    'XIX Jastrzębski Test Coopera',
    'Test Coopera dla wszystkich',
    'Test Cooper 2027',
    'Uniwersytecki Test Coopera - edycja wios...',
    'Bieg Protestancki',
    'Testament Run',
    'Attest Trail',
  ]) assert.equal(looksPlaceholder({ name, location: 'Kraków' }), false, name)
})
