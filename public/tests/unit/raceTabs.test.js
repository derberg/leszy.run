import { test } from 'node:test'
import assert from 'node:assert/strict'
import { racesCount, raceTabLabels, nameRest } from '../../src/lib/raceTabs.js'

const labels = races => raceTabLabels(races).map(t => t.label)

test('adults and one kids race: Dorośli / Dzieci', () => {
  assert.deepEqual(labels([
    { name: 'X Charytatywny Bieg z Misiem 2027', date: '2027-04-24' },
    { name: 'X Charytatywny Bieg z Misiem 2027 – biegi dzieci i młodzieży', date: '2027-04-24' },
  ]), ['Dorośli', 'Dzieci'])
})

test('other races are named by what they add to the main one', () => {
  assert.deepEqual(labels([
    { name: 'XVII CROSS STRACEŃCÓW', date: '2027-04-24' },
    { name: 'XVII CROSS STRACEŃCÓW - Bieg Juniora', date: '2027-04-25' },
    { name: 'XVII CROSS STRACEŃCÓW - Sztafetowe Mistrzostwa Crossu Straceńców', date: '2027-04-25' },
  ]), ['Bieg główny', 'Dzieci', 'Sztafetowe Mistrzostwa Crossu S…'])
  assert.equal(nameRest('Biegi Jagienki dla dzieci (36. Maraton Juranda)', '36. Maraton Juranda'), 'Biegi Jagienki dla dzieci (36. Maraton Juranda')
})

test('two races of one event under a shared name: each tab names its own', () => {
  assert.deepEqual(labels([
    { name: 'Pobiegnij nad Bałtykiem - VII Krokowska 5', date: '2027-07-03' },
    { name: 'Pobiegnij nad Bałtykiem - XII Krokowska 10', date: '2027-07-03' },
  ]), ['VII Krokowska 5', 'XII Krokowska 10'])
  // The kids' race does not count towards the shared start.
  assert.deepEqual(labels([
    { name: 'XL Bieg Stolemów na 5 km', date: '2027-05-30' },
    { name: 'XL Bieg Stolemów na 10 km', date: '2027-05-30' },
    { name: 'Biegi dzieci', date: '2027-05-30' },
  ]), ['5 km', '10 km', 'Dzieci'])
})

test('no shared start, or only a year on top of it: Bieg główny stays', () => {
  assert.equal(labels([
    { name: '36. Maraton Juranda', date: '2027-04-24' },
    { name: 'Nocna Dycha', date: '2027-04-24' },
  ])[0], 'Bieg główny')
  assert.equal(labels([
    { name: 'Bieg Pamięci 2026', date: '2026-10-03' },
    { name: 'Bieg Pamięci', date: '2026-10-04' },
  ])[0], 'Bieg główny')
})

test('the same race on two days is told apart by the day', () => {
  assert.deepEqual(labels([
    { name: 'Akademicka Dycha', date: '2026-05-09' },
    { name: 'Akademicka Dycha', date: '2026-05-10' },
  ]), ['Sob. 9.05', 'Nd. 10.05'])
  assert.deepEqual(labels([
    { name: 'Garmin Ultra Race Gdańsk', date: '2026-12-04' },
    { name: 'Garmin Ultra Race Gdańsk', date: '2026-12-05' },
    { name: 'Garmin Ultra Race Gdańsk', date: '2026-12-06' },
  ]), ['Pt. 4.12', 'Sob. 5.12', 'Nd. 6.12'])
})

test('the count above the tabs', () => {
  assert.deepEqual([2, 4, 5, 12, 22].map(racesCount), ['2 biegi', '4 biegi', '5 biegów', '12 biegów', '22 biegi'])
})
