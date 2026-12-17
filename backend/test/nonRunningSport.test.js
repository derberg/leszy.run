import { test } from 'node:test'
import assert from 'node:assert/strict'
import { looksNonRunningSport } from '../src/lib/nonRunningSport.js'

test('ski events are dropped in their declined Polish forms', () => {
  for (const name of [
    '51. Bieg Piastów – Festiwal Narciarstwa Biegowego - 15 km FT',
    'Charytatywny Bieg Narciarski dla Filipka Janasa',
    '23. Mistrzostwa Gminy Włoszakowice w Narciarstwie Alpejskim i Snowboardzie',
    'LETNI CHALLENGE NARCIARSKI 2026 - EDYCJA VII',
    'Puchar Narciarskiej Ligi',
    'ZŁOTY GROŃ SKITUR ATAK 2026',
    'Zawody Ski-Tour Beskidy',
    'Gigant - Puchar Polski w skialpinizmie',
    'Skimo Sprint',
    'Skiroll Cup',
  ]) assert.equal(looksNonRunningSport(name), true, name)
})

test('pumptrack and off-road motor events are dropped', () => {
  for (const name of [
    'Pumptrackowy Puchar Brennej vol. 14',
    'Pump Track Challenge',
    'Off-road Mazury',
    'Rajd OFFROAD Bory',
    'Zlot 4x4 Roztocze',
    'Zawody QUAD i ATV',
    '15 Terenowa Integracja Dla Choinki Zamość 2026',
  ]) assert.equal(looksNonRunningSport(name), true, name)
})

test('running races that only look alike are kept', () => {
  for (const name of [
    'Bieg Quadrans Kraków',
    'Sztafeta 4x400 m',
    'Bieg Kwadrat',
    'Bieg Leśny Ski-Hill Trail',
    'Bieg ulicą Skierniewicką',
    'Bieg Niepodległości',
    'Tropem Wilczym',
  ]) assert.equal(looksNonRunningSport(name), false, name)
})

test('any of the texts may carry the word', () => {
  assert.equal(looksNonRunningSport('ZŁOTY GROŃ 2026', 'Gigant - Puchar Polski w skialpinizmie'), true)
  assert.equal(looksNonRunningSport(null, undefined, ''), false)
})

// b4sport listed this children's swimming contest (Mogilno, 2027-02-06) and the
// merge's `pływani\w*` never matched the adjective. b4sport also tests its
// ASCII registration slug, hence the plywa- spellings.
test('swimming contests are dropped in every inflection, adjective included', () => {
  for (const name of [
    'II AMATORSKIE ZAWODY PŁYWACKIE DLA DZIECI I MŁODZIEŻY',
    'Zawody pływackie o Puchar Burmistrza',
    'Mityng Pływacki Mogilno',
    'Mistrzostwa Pływackie Szkół',
    'Otwarte Mistrzostwa w Pływaniu',
    'Zimowe Pływanie Morsów',
    'Maraton Pływacki Jezioro Mogileńskie',
    'Puchar Pływackich Talentów',
    'Gala pływań',
    'zawody plywackie dla dzieci',
    'otwarte mistrzostwa w plywaniu',
  ]) assert.equal(looksNonRunningSport(name), true, name)
})

test('runs that only mention water or a swimming pool are kept', () => {
  for (const name of [
    'Bieg Morsów',
    'Bieg z Pływalni',
    'Bieg wokół Pływalni Miejskiej',
    'Bieg Pływalnia Run',
    'Bieg po Wodzie',
    'Bieg nad Jeziorem Pływającym',
    'Mokra Piątka',
  ]) assert.equal(looksNonRunningSport(name), false, name)
})

test('drops roller skating', () => {
  // VIII Mazurski Maraton Rolkowy (timesport) was active on the public calendar
  // on 2026-12-17, as were the Rybno roller half and a roller-ski race.
  for (const name of [
    'VIII Mazurski Maraton Rolkowy',
    'VIII Półmaraton Rolkarski o Puchar Wójta Gminy Rybno 2026',
    'Cracovia Maraton na rolkach',
    'V Zawody w jeździe szybkiej na rolkach - O Puchar Skarbnika - 21 km',
    'ROLKOWY PARK- SŁUPSK 2026 WIECZORNY PRZEJAZD PRZEZ PKiW',
    'V OGÓLNOPOLSKI BIEG ARIAŃSKI NA NARTOROLKACH WOJCIECHÓW 2026',
    'Zawody na rolki dla dzieci',
    'Roller skating marathon',
    'Zawody na wrotkach',
  ]) assert.equal(looksNonRunningSport(name), true, name)
})

test('runs that only sound like rollers are kept', () => {
  for (const name of [
    'X Rollercoaster',
    'Bieg Rolnika',
    'Lublin Wrotków Run',
    'Bieg po Wrotkowie',
    'Memoriał Jana Rolki',
  ]) assert.equal(looksNonRunningSport(name), false, name)
})

test('a ski regulamin is recognised by two of its signals, not by one ski word', async () => {
  const { looksLikeSkiRegulamin } = await import('../src/lib/nonRunningSport.js')
  // XIV Bieg Podhalański im. Jana Pawła II, 2027: the name says nothing about skis.
  assert.equal(looksLikeSkiRegulamin('Popularyzacja narciarstwa biegowego na Podhalu. 16.01.2027 r. (sobota) - styl klasyczny (CT). Zgodnie z NRS PZN.'), true)
  assert.equal(looksLikeSkiRegulamin('Mistrzostw Polski Amatorów PZN 2027 w biegach narciarskich'), true)
  // A run held at a ski station, or organised with a ski club, stays a run.
  assert.equal(looksLikeSkiRegulamin('Start i meta przy stacji narciarskiej. Współorganizator: Klub Narciarski Beskidy. Bieg na 10 km.'), false)
  assert.equal(looksLikeSkiRegulamin('Zawody rozgrywane zgodnie z przepisami PZLA, kategorie K/M (F).'), false)
  // Nordic walking: "technika klasyczna" plus a PZN category is no ski race.
  assert.equal(looksLikeSkiRegulamin('Nordic Walking: obowiązuje technika klasyczna. Kategoria niewidomych (PZN).'), false)
  // Singular, and a word split at a line end.
  assert.equal(looksLikeSkiRegulamin('XX Bieg Narciarski stylem dowolnym'), true)
  assert.equal(looksLikeSkiRegulamin('Popularyzacja narciar-\nstwa biegowego. Trasa dla nart.'), true)
  assert.equal(looksLikeSkiRegulamin(null), false)
})
