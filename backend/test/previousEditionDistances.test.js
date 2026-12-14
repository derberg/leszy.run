import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  findPreviousEdition,
  previousEditionFill,
  editionNameSimilarity,
  sameTown,
  variantConflict,
  hasDistances,
  distancesLocked,
  sourceDistancesUpdate,
  withCopyMarkerCleared,
  PREVIOUS_EDITION_MIN_SIMILARITY,
} from '../src/lib/previousEditionDistances.js'

// Rows as they stood in calendar_events on 2026-12-14.
const tygrys2026 = { id: 'tyg-26', name: 'XIV Bieg Tygrysa', date: '2026-08-22', status: 'active', location: 'Orzysz', distances: ['2 km', '12 km', '20 km', '30 km'], event_type: ['ocr', 'uliczny'] }
const noz2026 = { id: 'noz-26', name: '30 Bieg Przełajowy o Nóż Komandosa', date: '2026-10-10', status: 'active', location: 'Lubliniec', distances: ['10 km'], event_type: ['trail'] }
const maratonKomandosa2026 = { id: 'mk-26', name: 'XXIII Maraton Komandosa', date: '2026-11-28', status: 'active', location: 'Lubliniec', distances: ['42.3 km', '1 km'], event_type: ['trail', 'dzieci'] }
const pool = [tygrys2026, noz2026, maratonKomandosa2026]

const tygrys2027 = { id: 'tyg-27', name: 'Bieg Tygrysa', date: '2027-08-07', status: 'pending', location: 'Orzysz', distances: [], event_type: ['ocr', 'dzieci'] }
const noz2027 = { id: 'noz-27', name: '31 Bieg o Nóż Komandosa', date: '2027-10-09', status: 'pending', location: 'Lubliniec', distances: [], event_type: ['trail'] }

test('the 2027 edition finds the 2026 one', () => {
  assert.equal(findPreviousEdition(tygrys2027, pool).match.id, 'tyg-26')
  assert.deepEqual(findPreviousEdition(tygrys2027, pool).match.distances, ['2 km', '12 km', '20 km', '30 km'])
  assert.equal(findPreviousEdition(noz2027, pool).match.id, 'noz-26')
})

test('another race of the same town is not an edition', () => {
  // Maraton Komandosa is Lubliniec too, and shares "Komandosa".
  assert.equal(findPreviousEdition({ ...noz2027, name: '24 Maraton Komandosa', date: '2027-11-27' }, [noz2026]).match, null)
  const { match, nearMisses } = findPreviousEdition(noz2027, [maratonKomandosa2026])
  assert.equal(match, null)
  assert.equal(nearMisses[0]?.reason, 'below_threshold')
  // Zgierz runs several races a year.
  const zgierz = [
    { id: 'z1', name: 'Bieg Ulicą Długą', date: '2026-05-10', status: 'active', location: 'Zgierz', distances: ['10 km'] },
    { id: 'z2', name: 'Zgierska Dycha', date: '2026-09-10', status: 'active', location: 'Zgierz', distances: ['10 km'] },
  ]
  assert.equal(findPreviousEdition({ name: 'Bieg Niepodległości Zgierz', date: '2027-11-11', location: 'Zgierz' }, zgierz).match, null)
})

test('the edition markers do not count in the name', () => {
  assert.equal(editionNameSimilarity('Bieg Tygrysa', 'XIV Bieg Tygrysa', 'Orzysz'), 1)
  assert.equal(editionNameSimilarity('65. Bieg Westerplatte', '64. Bieg Westerplatte', 'Gdańsk'), 1)
  assert.equal(editionNameSimilarity('Pogórze Ultra Trail 2027', 'V PUT - Pogórze Ultra Trail', 'Strzyżów') >= PREVIOUS_EDITION_MIN_SIMILARITY, true)
  assert.equal(editionNameSimilarity('31 Bieg o Nóż Komandosa', '30 Bieg Przełajowy o Nóż Komandosa', 'Lubliniec') >= PREVIOUS_EDITION_MIN_SIMILARITY, true)
  // The town in the name ("Bieg Wilka Wilkowo") and the generic words.
  assert.equal(editionNameSimilarity('Bieg Wilka', 'Bieg Wilka Wilkowo', 'Wilkowo'), 1)
  assert.equal(editionNameSimilarity('Półmaraton Opole', '3 Półmaraton Opole', 'Opole'), 1)
  // "Bieg" and "Radia Wrocław" alone do not make one race.
  assert.equal(editionNameSimilarity('Bieg Mikołajkowy Radia Wrocław', 'Bieg Rodzinny Radia Wrocław', 'Wrocław') < PREVIOUS_EDITION_MIN_SIMILARITY, true)
  assert.equal(editionNameSimilarity('Turbacz Summer Trail 2027', 'Turbacz Winter Trail 2027', 'Nowy Targ') < PREVIOUS_EDITION_MIN_SIMILARITY, true)
})

test('a season, time of day or distance in the name makes another race', () => {
  assert.equal(variantConflict('Zimowy Bieg Zbója', 'Bieg Zbója'), true)
  assert.equal(variantConflict('Gdynia Ultra Way Summer Race 2027', 'Gdynia Ultra Way Winter Race 2027'), true)
  assert.equal(variantConflict('Chwałowicki Maraton Napoleoński', 'Chwałowicki Maraton Napoleoński - Wiosna'), true)
  assert.equal(variantConflict('LETNI ULTRA TURNICKI', 'ULTRA TURNICKI'), true)
  assert.equal(variantConflict('Silesia 10K RUN 2026', 'Silesia 5K RUN'), true)
  assert.equal(variantConflict('IPA Games 10 km', 'IPA Games 2026 - 5K'), true)
  assert.equal(variantConflict('13. Nocny Wrocław Półmaraton', '12. Tarczyński Nocny Wrocław Półmaraton'), false)
  assert.equal(variantConflict('Bieg Tygrysa', 'XIV Bieg Tygrysa'), false)
  const winter = { id: 'w', name: 'Gdynia Ultra Way Winter Race 2027', date: '2027-01-16', status: 'active', location: 'Gdynia', distances: ['76 km', '50 km'] }
  const { match, nearMisses } = findPreviousEdition({ name: 'Gdynia Ultra Way Summer Race 2027', date: '2027-06-25', location: 'Gdynia' }, [winter])
  assert.equal(match, null)
  assert.equal(nearMisses[0].reason, 'name_variant')
})

test('the town must be the same town, not a substring of another', () => {
  assert.equal(sameTown('Wroclaw', 'Inowroclaw'), false)
  assert.equal(sameTown('Wrocław', 'Wroclaw'), true)
  assert.equal(sameTown('Mosina', 'Krajkowo / Mosina'), true)
  assert.equal(sameTown('Nowy Targ', 'Nowy targ'), true)
  assert.equal(sameTown('Biskupiec, Stadion Miejski', 'Biskupiec'), true)
  assert.equal(sameTown('Orzysz', null), false)
  const ino = { id: 'ino', name: 'X Bieg Niepodległości', date: '2026-11-11', status: 'active', location: 'Inowrocław', distances: ['5 km'] }
  assert.equal(findPreviousEdition({ name: '11 Bieg Niepodległości', date: '2027-11-11', location: 'Wroclaw' }, [ino]).match, null)
})

test('a kids race and an adult race, or a half and a full marathon, stay apart', () => {
  const adult = { id: 'a', name: 'Kamień Extreme', date: '2026-06-01', status: 'active', location: 'Kamień', distances: ['10 km'] }
  assert.equal(findPreviousEdition({ name: 'Kamień Extreme Kids', date: '2027-06-01', location: 'Kamień' }, [adult]).match, null)
  const half = { id: 'h', name: 'Półmaraton Doliny Baryczy', date: '2026-06-01', status: 'active', location: 'Milicz', distances: ['21.1 km'] }
  const { match, nearMisses } = findPreviousEdition({ name: 'Maraton Doliny Baryczy', date: '2027-06-01', location: 'Milicz' }, [half])
  assert.equal(match, null)
  assert.equal(nearMisses[0].reason, 'distinguishing_conflict')
})

test('only an earlier active or cancelled row with real distances, within the window, is a source', () => {
  const base = { name: 'XIV Bieg Tygrysa', location: 'Orzysz', distances: ['12 km'] }
  const rows = [
    { ...base, id: 'pending', date: '2026-08-22', status: 'pending' },
    { ...base, id: 'rejected', date: '2026-08-22', status: 'rejected' },
    { ...base, id: 'copied', date: '2026-08-22', status: 'active', distances_copied_from: 'x' },
    { ...base, id: 'empty', date: '2026-08-22', status: 'active', distances: [] },
    { ...base, id: 'broken', date: '2026-08-22', status: 'active', distances: ['21', '0975 km'] },
    { ...base, id: 'later', date: '2027-09-01', status: 'active' },
    { ...base, id: 'same-day', date: '2027-08-07', status: 'active' },
    { ...base, id: 'too-old', date: '2025-05-01', status: 'active' },
  ]
  assert.equal(findPreviousEdition(tygrys2027, rows).match, null)
  const cancelled = { ...base, id: 'cancelled', date: '2026-08-22', status: 'cancelled' }
  assert.equal(findPreviousEdition(tygrys2027, [...rows, cancelled]).match.id, 'cancelled')
})

test('the most recent edition wins', () => {
  const older = { ...tygrys2026, id: 'tyg-25', name: 'XIII Bieg Tygrysa', date: '2025-08-23', distances: ['12 km'] }
  assert.equal(findPreviousEdition(tygrys2027, [older, tygrys2026]).match.id, 'tyg-26')
  assert.equal(findPreviousEdition(tygrys2027, [tygrys2026, older]).match.id, 'tyg-26')
})

test('previousEditionFill writes a copy for a row with no distances', () => {
  const { write, match } = previousEditionFill(tygrys2027, pool, '2026-12-14')
  assert.deepEqual(write, { distances: ['2 km', '12 km', '20 km', '30 km'], distances_copied_from: 'tyg-26' })
  assert.equal(match.name, 'XIV Bieg Tygrysa')
})

test('previousEditionFill leaves real, locked and past rows alone', () => {
  assert.equal(previousEditionFill({ ...tygrys2027, distances: ['5 km'] }, pool, '2026-12-14').write, null)
  assert.equal(previousEditionFill({ ...tygrys2027, locked_fields: ['distances'] }, pool, '2026-12-14').write, null)
  assert.equal(previousEditionFill({ ...tygrys2027, community_locked_fields: ['distances'] }, pool, '2026-12-14').write, null)
  assert.equal(previousEditionFill(tygrys2027, pool, '2027-08-08').write, null)
})

test('previousEditionFill refreshes a copy only when it would change', () => {
  const copied = { ...tygrys2027, distances: ['2 km', '12 km', '20 km', '30 km'], distances_copied_from: 'tyg-26' }
  assert.equal(previousEditionFill(copied, pool, '2026-12-14').write, null)
  const stale = { ...tygrys2027, distances: ['12 km'], distances_copied_from: 'tyg-25' }
  assert.deepEqual(previousEditionFill(stale, pool, '2026-12-14').write, { distances: ['2 km', '12 km', '20 km', '30 km'], distances_copied_from: 'tyg-26' })
})

test('helpers', () => {
  assert.equal(hasDistances([]), false)
  assert.equal(hasDistances(null), false)
  assert.equal(hasDistances(''), false)
  assert.equal(hasDistances(['10 km']), true)
  assert.equal(hasDistances('5 km, 10 km'), true)
  assert.equal(distancesLocked({ locked_fields: ['website'] }), false)
  assert.equal(distancesLocked({ locked_fields: ['distances'] }), true)
  assert.equal(distancesLocked({ community_locked_fields: ['distances'] }), true)
})

test("a source's distances replace copied ones and clear the marker", () => {
  const copied = { distances: ['2 km', '12 km', '20 km', '30 km'], distances_copied_from: 'tyg-26' }
  assert.deepEqual(sourceDistancesUpdate(copied, '12 km').upd, { distances: ['12 km'], distances_copied_from: null })
  assert.deepEqual(sourceDistancesUpdate(copied, ['12 km', '30 km']).upd, { distances: ['12 km', '30 km'], distances_copied_from: null })
  // Nothing from the source: the copy stays.
  assert.deepEqual(sourceDistancesUpdate(copied, null).upd, {})
})

test("a source's distances on a row with real ones follow the old rule", () => {
  assert.deepEqual(sourceDistancesUpdate({ distances: [] }, '5 km, 10 km').upd, { distances: ['5 km', '10 km'] })
  assert.deepEqual(sourceDistancesUpdate({ distances: ['5 km'] }, '5 km, 10 km').upd, { distances: ['5 km', '10 km'] })
  const same = sourceDistancesUpdate({ distances: ['5 km'] }, '10 km')
  assert.deepEqual(same.upd, {})
  assert.equal(same.skipped[0].reason, 'same_count_different_values')
  assert.equal(sourceDistancesUpdate({ distances: ['5 km', '10 km'] }, '10 km').skipped[0].reason, 'lower_count')
})

test('locked distances, by an admin or the community, are never written', () => {
  for (const lock of [{ locked_fields: ['distances'] }, { community_locked_fields: ['distances'] }]) {
    const r = sourceDistancesUpdate({ distances: ['7 km'], distances_copied_from: 'x', ...lock }, '10 km, 21 km')
    assert.deepEqual(r.upd, {})
    assert.equal(r.skipped[0].reason, 'locked')
  }
})

test('an edit of the distances clears the copy marker, other edits keep it', () => {
  assert.deepEqual(withCopyMarkerCleared({ distances: ['10 km'] }), { distances: ['10 km'], distances_copied_from: null })
  assert.deepEqual(withCopyMarkerCleared({ distances: [] }), { distances: [], distances_copied_from: null })
  assert.deepEqual(withCopyMarkerCleared({ website: 'https://x.pl' }), { website: 'https://x.pl' })
})
