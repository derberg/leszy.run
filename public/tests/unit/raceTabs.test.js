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
