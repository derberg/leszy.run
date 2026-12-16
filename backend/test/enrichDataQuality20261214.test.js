// Rules found wrong in the 2026-12-14 event data audit: a default "uliczny",
// team/family/merch fees as the entry fee, a family category as a kids' race,
// kids' laps tagged trail, and a regulamin of another race (or edition)
// mined in step 8.1.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AI_FILLABLE } from '../scripts/lib/ai-fillable.js'
import { buildPrompt, editionCheck } from '../scripts/run-enrich-from-regulamin.js'
import { classifyTypeFromName } from '../scripts/run-enrich-flags.js'

const ROW = { name: '24 Maraton Komandosa', date: '2026-12-05', location: 'Lubliniec', distances: '', event_types: [] }

test('8.1 prompt has no uliczny default and allows an empty list', () => {
  const p = buildPrompt(ROW)
  assert.doesNotMatch(p, /DEFAULT for most events/)
  assert.doesNotMatch(p, /MUST classify every event/)
  assert.match(p, /empty list \[\]/)
  const uliczny = p.split('\n').find((l) => l.startsWith('- "uliczny"'))
  assert.match(uliczny, /park/)
  assert.match(uliczny, /forest road/)
})

test('8.1 prompt: przełaj is trail for adults only', () => {
  const p = buildPrompt(ROW)
  const trail = p.split('\n').find((l) => l.startsWith('- "trail"'))
  assert.match(trail, /kids-only/)
})

test('8.1 IS_KIDS: a family category is not a kids race (3 x Śnieżka)', () => {
  const p = buildPrompt(ROW)
  const kids = p.split('\n').find((l) => l.startsWith('3. IS_KIDS'))
  assert.match(kids, /family/i)
  assert.match(kids, /RODZINA/)
})

test('price hints exclude team, relay, family, package and merchandise fees', () => {
  for (const f of ['price_from', 'price_to']) {
    const h = AI_FILLABLE[f].promptHint
    for (const w of ['relay', 'team', 'family', 'package', 'T-shirt']) assert.match(h, new RegExp(w), `${f}: ${w}`)
  }
})

test('run-enrich-flags: przełaj tags górski for an adult race', () => {
  assert.ok(classifyTypeFromName('Bieg Przełajowy o Puchar Wójta', '5 km, 10 km').includes('górski'))
})

test('run-enrich-flags: kids-only przełaj gets no górski (35. Żukowski Przełaj - Kids Cup)', () => {
  assert.ok(!classifyTypeFromName('35. Żukowski Przełaj - Kids Cup', '').includes('górski'))
  assert.ok(!classifyTypeFromName('Przełaj Mini', '').includes('górski'))
  assert.ok(!classifyTypeFromName('Gminne Biegi Przełajowe', '400 m, 800 m, 1 km').includes('górski'))
})

test('run-enrich-flags: a mixed event with an adult distance keeps górski', () => {
  assert.ok(classifyTypeFromName('Przełaj dla dzieci i dorosłych', '600 m, 10 km').includes('górski'))
})

test('editionCheck: Winter Trail regulamin for the Summer Trail race is another event', () => {
  // Turbacz Summer Trail 2027-07-03 got Regulamin-TWT-2027.pdf (13-14.02.2027).
  const text = 'Turbacz Winter Trail odbędzie się w dniach 13-14.02.2027 r. Zapisy do 31.01.2027.'
  assert.equal(editionCheck(text, '2027-07-03'), 'other')
})

test('editionCheck: a document stating the race date matches', () => {
  assert.equal(editionCheck('Bieg odbędzie się 3 lipca 2027 r. Zapisy do 30.06.2027.', '2027-07-03'), 'match')
  assert.equal(editionCheck('Termin: 03.07.2027', '2027-07-03'), 'match')
})

test('editionCheck: the race day without its year, or inside a range, still matches', () => {
  assert.equal(editionCheck('Start w sobotę 3 lipca o 10:00. Zapisy do 30.06.2027.', '2027-07-03'), 'match')
  assert.equal(editionCheck('Zawody 3-4.07.2027, zapisy do 30.06.2027', '2027-07-03'), 'match')
  assert.equal(editionCheck('Zawody 2-3 lipca 2027', '2027-07-03'), 'match')
})

test('editionCheck: last year\'s edition on the same day is another edition', () => {
  assert.equal(editionCheck('Bieg odbędzie się 3 lipca 2026 r.', '2027-07-03'), 'other')
})

test('editionCheck: a regulamin two editions old is another edition', () => {
  // VII Bieg Malinowy Mikołaj 2027-12-04 (zmierzymyczas 2699) got the V edition's
  // regulamin_bieg_Malinowy_Mikołaj_2025.pdf, and step 8.1 mined its 40 zł,
  // its distance and its sign-up link on 2026-12-16.
  const text = '6.12.2025 godz. 11:00. Biuro zawodów w dniu 6 grudnia 2025 roku. '
    + 'Opłata wynosi: wpłacona do dnia 3.12.2025 – 40 zł.'
  assert.equal(editionCheck(text, '2027-12-04'), 'other')
  // One law cited by a date two years back is not an edition.
  assert.equal(editionCheck('zgodnie z ustawą z dnia 10.05.2025 r.', '2027-12-04'), 'unknown')
})

test('editionCheck: a document stating no dates is unknown, never rejected', () => {
  assert.equal(editionCheck('Regulamin biegu. Dystans 10 km. Opłata 50 zł.', '2027-07-03'), 'unknown')
  assert.equal(editionCheck('', '2027-07-03'), 'unknown')
  // Dates far from the race year (a law cited by date) say nothing.
  assert.equal(editionCheck('zgodnie z ustawą z dnia 29.08.1997 r.', '2027-07-03'), 'unknown')
})

// Reviewer, 2026-12-14: a correct regulamin written in a format dateMentions()
// did not read came out 'other' and was cleared.
test('editionCheck: other ways Polish (and English) regulamins write the race day', () => {
  const D = '2027-01-10'
  for (const text of [
    '10-go stycznia 2027 r. Zapisy do 5.01.2027',
    '10-tego stycznia 2027 r. Zapisy do 5.01.2027',
    'Termin 10 I 2027 r. Zapisy do 5.01.2027',
    'Termin 10.I.2027 r. Zapisy do 5.01.2027',
    '10 styczeń 2027. Zapisy do 5.01.2027',
    'Data: 2027.01.10. Zapisy do 5.01.2027',
    'Data: 2027-01-10. Zapisy do 5.01.2027',
    'Date: 10th January 2027. Entries close 5.01.2027',
    'Date: January 10, 2027. Entries close 5.01.2027',
  ]) assert.equal(editionCheck(text, D), 'match', text)
})

test('statesDate reads the same formats', async () => {
  const { statesDate } = await import('../scripts/lib/regulaminHunt.js')
  assert.equal(statesDate('Termin 10 I 2027 r.', '2027-01-10'), true)
  assert.equal(statesDate('10-go stycznia 2027', '2027-01-10'), true)
  assert.equal(statesDate('Data: 2027.01.10', '2027-01-10'), true)
  assert.equal(statesDate('13.12.2026', '2026-12-13'), true)
  assert.equal(statesDate('10 i 11 stycznia', '2027-01-10'), false)
  assert.equal(statesDate('Termin 10 I 2026 r.', '2027-01-10'), false)
})

test('regulaminAction: another edition is hunted for, never cleared on its own', async () => {
  const { regulaminAction } = await import('../scripts/run-enrich-from-regulamin.js')
  assert.equal(regulaminAction('not-regulamin', 'unknown'), 'hunt-or-clear')
  assert.equal(regulaminAction('regulamin', 'other'), 'hunt-or-keep')
  assert.equal(regulaminAction('unknown', 'other'), 'hunt-or-keep')
  assert.equal(regulaminAction('not-regulamin', 'other'), 'hunt-or-clear')
  assert.equal(regulaminAction('regulamin', 'match'), 'mine')
  assert.equal(regulaminAction('unknown', 'unknown'), 'mine')
})

// Mistrzostwa Gminy Kąty Wrocławskie w Biegach Przełajowych 2027 (ultimasport
// 526, race 1 on 2027-03-06 in Krobielowice) got all four races of the cycle,
// "6.1 km, 6.5 km, 4.5 km, 5 km": its regulamin covers the whole cycle ("Bieg 1
// (Krobielowice) – 6,1 km, Bieg 2 (Zachowice) – 6,5 km, …"), and the prompt said
// to collect distances from ALL sections (2026-12-15).
test('8.1 DISTANCES: a cycle regulamin gives only this race\'s distances', () => {
  const p = buildPrompt({ ...ROW, name: 'Mistrzostwa Gminy Kąty Wrocławskie w Biegach Przełajowych - 2027', date: '2027-03-06', location: 'Krobielowice' })
  const d = p.split('\n').find((l) => l.startsWith('1. DISTANCES'))
  assert.match(d, /cycle|series/i)
  assert.match(d, /date/)
  assert.match(d, /town/)
  assert.doesNotMatch(d, /collect distances from ALL of them\.$/)
})

test('price hints exclude a whole-cycle or season pass', () => {
  for (const f of ['price_from', 'price_to']) {
    assert.match(AI_FILLABLE[f].promptHint, /cycle/, f)
  }
})
