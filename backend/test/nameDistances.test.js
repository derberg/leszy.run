import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nameDistances, nameDistancesConflict, distinguishingTags, hasDistinguishingConflict, hasHardConflict } from '../src/scrapers/dedup.js'
import { staleLink } from '../src/scrapers/index.js'
import { isDuplicatePair } from '../src/lib/duplicateGroups.js'

// Names are real scraper rows measured on 2026-12-23.

test('distances a name states', () => {
  assert.deepEqual(nameDistances('XL Bieg Stolemów na 10 km'), [10])
  assert.deepEqual(nameDistances('Pobiegnij nad Bałtykiem - XII Krokowska 10'), [10])
  assert.deepEqual(nameDistances('X Extreme Wolf - Nocny 12km'), [12])
  assert.deepEqual(nameDistances('Zamczyska Trail - 21K'), [21])
  assert.deepEqual(nameDistances('Marsz NW 3,5 km - SKL III Stargardzki Marsz Mikołajkowy'), [3.5])
  assert.deepEqual(nameDistances('XXXVII Policka Piętnastka'), [15])
  assert.deepEqual(nameDistances('Cicha Piątka / Cicha Dycha 2026').sort(), [10, 5])
})

test('a name that lists several distances states all of them', () => {
  const km = name => nameDistances(name).sort((a, b) => a - b)
  assert.deepEqual(km('Piastowski Festiwal Biegowy - 5 i 10 km'), [5, 10])
  assert.deepEqual(km('SZLAKIEM KASZUBSKIEGO BORU – 5, 10 i 21 km'), [5, 10, 21])
  assert.deepEqual(km('XIX Półmaraton Ełcki i IV Ełcka Piątka'), [5, 21.1])
  assert.deepEqual(km('Sztafeta 4x1km'), [1, 4])
  assert.deepEqual(km('7. Szczeciński Bieg Nocny 2026 - 5km'), [5])
  assert.deepEqual(km('Bieg 2026, 10 km'), [10])
  assert.deepEqual(km('X Świdnicki Bieg Noworoczny ZUPBADURA półmaraton 21,0975 km'), [21.0975, 21.1])
  assert.equal(nameDistancesConflict('Piastowski Festiwal Biegowy - 5 i 10 km', 'Piastowski Festiwal Biegowy - 5 km'), false)
  assert.equal(nameDistancesConflict('XIX Półmaraton Ełcki i IV Ełcka Piątka', 'XIX Półmaraton Ełcki 21 km'), false)
})

test('numbers that are not a distance', () => {
  for (const name of ['Sztafeta JYSK 2027 Miłków - Iłowa Dzień 15', '12 Bieg Elegant', 'Bieg Zimowy Jarocin 2027', 'Lisia Liga edycja 5', 'Grand Prix etap 10', 'Bieg Piątkowy', 'Bieg 100-lecia', '']) {
    assert.deepEqual(nameDistances(name), [], name)
  }
})

test('different distances are different races', () => {
  assert.equal(nameDistancesConflict('Pobiegnij nad Bałtykiem - VII Krokowska 5', 'Pobiegnij nad Bałtykiem - XII Krokowska 10'), true)
  assert.equal(nameDistancesConflict('Sierakowicka 5', 'Sierakowicka 15'), true)
  assert.equal(nameDistancesConflict('VI Zmrożona Połówka - 21 km', 'VI Zmrożona Połówka - 42 km'), true)
})

test('one shared, a rounded or a missing distance is no conflict', () => {
  assert.equal(nameDistancesConflict('Otwocka Dycha / Otwocka Piątka', 'Otwocka Dycha'), false)
  assert.equal(nameDistancesConflict('Bieg X 21 km', 'Bieg X 21,0975 km'), false)
  assert.equal(nameDistancesConflict('XL Bieg Stolemów', 'XL Bieg Stolemów na 5 km'), false)
})

const conflict = (fn, a, b) => fn(distinguishingTags({ name: a }), distinguishingTags({ name: b }))

test('the merge, dedup and review guards use it', () => {
  for (const fn of [hasDistinguishingConflict, hasHardConflict]) {
    assert.equal(conflict(fn, 'VIII Bieg Pocztyliona na 10 km', 'VIII Bieg Pocztyliona na 5 km'), true)
    assert.equal(conflict(fn, 'VIII Bieg Pocztyliona na 10 km', 'VIII Bieg Pocztyliona'), false)
    assert.equal(conflict(fn, 'Leśna Piątka i Dycha', 'Leśna Dycha'), false)
  }
})

test('a wrongly attached record leaves its row, the row\'s own record stays', () => {
  const row = { name: 'Pobiegnij nad Bałtykiem - VII Krokowska 5', location: 'Białogóra', source: 'zapisyinfo', source_id: '773' }
  assert.equal(staleLink(row, { name: 'Pobiegnij nad Bałtykiem - XII Krokowska 10', location: 'Białogóra', source: 'zapisyinfo', source_id: '772' }), true)
  assert.equal(staleLink(row, { name: 'Pobiegnij nad Bałtykiem - VII Krokowska 10', location: 'Białogóra', source: 'zapisyinfo', source_id: '773' }), false)
  assert.equal(staleLink(row, { name: row.name, location: 'Radom', source: 'zapisyinfo', source_id: '773' }), true)
})

test('the Duplikaty tab skips them unless they share a signup', () => {
  const ev = (name, registration_url) => ({ name, location: 'Gniewino', date: '2027-05-30', registration_url })
  assert.equal(isDuplicatePair(ev('XL Bieg Stolemów na 10 km', 'https://zapisy.info/imprezy/770/'), ev('XL Bieg Stolemów na 5 km', 'https://zapisy.info/imprezy/771/')), false)
  assert.equal(isDuplicatePair(ev('XL Bieg Stolemów na 10 km', 'https://zapisy.info/imprezy/770/'), ev('XL Bieg Stolemów na 5 km', 'https://zapisy.info/imprezy/770/')), true)
  assert.equal(isDuplicatePair(ev('XL Bieg Stolemów', null), ev('XL Bieg Stolemów na 5 km', 'https://zapisy.info/imprezy/771/')), true)
})
