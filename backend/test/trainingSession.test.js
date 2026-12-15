import { test } from 'node:test'
import assert from 'node:assert/strict'
import { looksTrainingOrClass } from '../src/lib/trainingSession.js'
import { cleanDistance } from '../src/scrapers/sources/zapisyonline.js'

// zapisyonline 1162/1163/1169: weekly free training sessions of Stołeczne
// Centrum Sportu AKTYWNA WARSZAWA ("Regulamin cyklu treningowego"), published
// as races with a "1 m" placeholder distance that also made them kids' events
// (2026-12-15). Every name in the 43 scraper tables with these words was a
// non-race (8109 rows scanned): Warsztaty Mikołajkowe (zapisyonline 1156),
// KONFERENCJA SZKOLENIOWA ORGANIZATORÓW (datasport), Ninja AMS KARTUZY -
// zajęcia terenowe (elektronicznezapisy), Zajecia brydz, Strażackie Targi i
// Warsztaty Ratownicze.
test('training sessions, workshops and classes are not races', () => {
  for (const name of [
    'Poniedziałek biegowy w Ośrodku Rozbrat (trening funkcjonalny) 21 grudnia',
    'Trening biegowy z trenerem',
    'Cykl treningowy AKTYWNA WARSZAWA',
    'Bieg treningowy przed maratonem',
    'Warsztaty Mikołajkowe',
    'Strażackie Targi i Warsztaty Ratownicze',
    'Szkolenie sędziów biegowych',
    'KONFERENCJA SZKOLENIOWA ORGANIZATORÓW IMPREZ BIEGOWYCH W POLSCE JAROSŁAWIEC',
    'Ninja AMS KARTUZY - zajęcia terenowe dla dzieci i młodzieży',
    'Zajecia brydz - Lipa Piotrowska',
  ]) assert.equal(looksTrainingOrClass(name), true, name)
})

test('races keep their place', () => {
  for (const name of [
    'Bieg Niepodległości',
    'Mistrzostwa Gminy Kąty Wrocławskie w Biegach Przełajowych - 2027',
    'Pretreningowy Bieg Przyjaciół', // a word that only contains the stem
    'Bieg Szkolny o Puchar Dyrektora',
    'Zajączkowy Bieg Wielkanocny',
    // a training centre that hosts a race is not a course (reviewer, 2026-12-15)
    'Bieg o Puchar Komendanta Centrum Szkolenia Policji',
    'Bieg Pamięci Ośrodek Szkolenia Straży Granicznej',
    null,
  ]) assert.equal(looksTrainingOrClass(name), false, String(name))
})

test('zapisyonline: a "1 m" placeholder distance is no distance', () => {
  assert.equal(cleanDistance('1 m'), null)
  assert.equal(cleanDistance('5 m'), null)
  assert.equal(cleanDistance('50 m'), '50 m')
  assert.equal(cleanDistance('300 m'), '300 m')
  assert.equal(cleanDistance('5 km'), '5 km')
  assert.equal(cleanDistance('1 km'), '1 km')
})
