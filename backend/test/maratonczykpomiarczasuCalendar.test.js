import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as cheerio from 'cheerio'
import { parseCalendar, assignIds, parseEventPage } from '../src/scrapers/sources/maratonczykpomiarczasu.js'

// maratonczykpomiarczasu.pl moved off Drupal in December 2026. Its old listing
// (/wydarzenia-biegowe) answers 404, and from 2026-11-29 the scraper stored
// nothing: 3. Bieg Niezłomnych (Luboń, 2027-02-28) reached the review queue
// from maratonypolskie with no link, while its page on the new site had the
// fees, the close and the sign-up. Markup below is copied from
// https://www.maratonczykpomiarczasu.pl/kalendarz/ and the event pages,
// sampled 2026-12-22.

const svg = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="13" cy="4" r="1"/></svg>'
const pill = (kind, title, text) => `<span class="pigulka pigulka-ik"><span class="ik-dysc ik-${kind}" title="${title}">${svg}<span class="ukryte">${title}</span></span>${text}</span>`

const LUBON_CARD = `<li class="kal-wiersz" data-tekst="3. bieg niezłomnych im. mjr zenona wechmanna luboń 1963 m 5 km 200–800 m" data-rodzaj="bieg nordic" data-miasto="Luboń" data-woj="" data-miesiac="2027-02">
  <span class="kartka"><small>Nd</small><strong>28</strong><span>lut</span></span>
  <span class="kal-opis"><b>3. Bieg Niezłomnych im. mjr Zenona Wechmanna</b>
    <small>Luboń · start 10:30</small>
    <span class="kal-pigulki">${pill('bieg', 'Bieg', '<span class="ukryte">Nordic walking</span>1963 m')}${pill('bieg', 'Bieg', '5 km')}${pill('bieg', 'Bieg', '200–800 m')}</span>
  </span>
  <span class="kal-akcje"><a class="przycisk przycisk-maly" href="/bieg-niezlomnych-lubon/">Zapisz się</a></span>
  <span class="kal-kafle"><a class="kal-kafel" href="/bieg-niezlomnych-lubon/lista-startowa/">Lista startowa</a></span>
</li>`

const MIALY_CARD = `<li class="kal-wiersz" data-tekst="50. bieg/nw sylwestrowy w miałach" data-rodzaj="bieg nordic" data-miasto="Miały" data-woj="wielkopolskie" data-miesiac="2026-12">
  <span class="kartka"><small>Czw</small><strong>31</strong><span>gru</span></span>
  <span class="kal-opis"><b>50. Bieg/NW Sylwestrowy w Miałach</b>
    <small>Miały, wielkopolskie · start 12:00</small>
    <span class="kal-pigulki">${pill('bieg', 'Bieg', '10 km')}${pill('nordic', 'Nordic walking', 'NW 6,5 km')}${pill('bieg', 'Bieg', 'dzieci 100–800 m')}</span>
  </span>
  <span class="kal-akcje"><a class="przycisk przycisk-maly przycisk-drugi" href="/wyniki-online/x/">Wyniki LIVE</a><a class="przycisk przycisk-maly" href="https://panel.maratonczykpomiarczasu.pl/bieg-sylwestrowy--mialy">Zapisz się</a></span>
  <span class="kal-kafle"><a class="kal-kafel" href="https://panel.maratonczykpomiarczasu.pl/sites/default/files/u22/50%20Bieg%20NW%20Sylwestrowy%20w%20Mia%C5%82ach%20-%20regulamin.pdf">Regulamin</a></span>
</li>`

const WARTA_CARD = `<li class="kal-wiersz" data-rodzaj="bieg nordic" data-miasto="Biedrusko" data-woj="wielkopolskie" data-miesiac="2027-01">
  <span class="kartka"><small>So</small><strong>2</strong><span>sty</span></span>
  <span class="kal-opis"><b>WARTA CHALLENGE — Bieg Noworoczny 2027</b>
    <span class="kal-pigulki">${pill('bieg', 'Bieg', '5 km')}${pill('bieg', 'Bieg', 'półmaraton')}${pill('bieg', 'Bieg', 'maraton')}${pill('nordic', 'Nordic walking', 'NW 5 km')}</span>
  </span>
  <span class="kal-akcje"><a class="przycisk przycisk-maly" href="https://panel.maratonczykpomiarczasu.pl/warta-challenge-noworoczny-2027">Zapisz się</a></span>
  <span class="kal-kafle"><a class="kal-kafel" href="https://bieg-trzech-kroli.pl/">Strona</a></span>
</li>`

const calendar = cards => cheerio.load(`<ul class="kal-lista">${cards.join('\n')}</ul>`)

test('a calendar card gives the date, place, distances and links', () => {
  const [lubon, mialy, warta] = parseCalendar(calendar([LUBON_CARD, MIALY_CARD, WARTA_CARD]))

  assert.equal(lubon.name, '3. Bieg Niezłomnych im. mjr Zenona Wechmanna')
  assert.equal(lubon.date, '2027-02-28')
  assert.equal(lubon.location, 'Luboń')
  assert.equal(lubon.voivodeship, null)
  // the hidden discipline label is not part of the distance, and a kids' range is no distance
  assert.equal(lubon.distances, '1963 m, 5 km')
  // the event page of the new site, never its /zapis/ form (robots.txt disallows /*/zapis/)
  assert.equal(lubon.registration_url, 'https://www.maratonczykpomiarczasu.pl/bieg-niezlomnych-lubon/')
  assert.equal(lubon.source_url, lubon.registration_url)
  assert.ok(lubon.event_types.includes('nordic walking'))

  assert.equal(mialy.date, '2026-12-31')
  assert.equal(mialy.voivodeship, 'Wielkopolskie')
  assert.equal(mialy.distances, '10 km, 6.5 km')
  assert.equal(mialy.registration_url, 'https://panel.maratonczykpomiarczasu.pl/bieg-sylwestrowy--mialy')
  assert.match(mialy.regulamin_candidate, /50%20Bieg%20NW%20Sylwestrowy.*regulamin\.pdf$/)
  assert.equal(mialy.source_url, 'https://www.maratonczykpomiarczasu.pl/kalendarz/')

  assert.equal(warta.date, '2027-01-02')
  assert.equal(warta.distances, '5 km, 21.1 km, 42.2 km')
  assert.equal(warta.website, 'https://bieg-trzech-kroli.pl/')
})

// Ids survive the move: before it, a row's id was made from its Drupal title.
// The calendar renamed some events ("PROTOUR CYCLOCROSS CUP SEZON 2026/27 -
// Gorzów" became "PROTOUR CYCLOCROSS CUP 2026/27 – Gorzów"), so the id is found
// through the stored sign-up link and date instead.
test('a card keeps the id its event was stored under before the move', () => {
  const rows = parseCalendar(calendar([MIALY_CARD, LUBON_CARD]))
  const knownRows = new Map([
    ['50-biegnw-sylwestrowy-w-miałach-old', {
      source_id: '50-biegnw-sylwestrowy-w-miałach-old',
      registration_url: 'https://panel.maratonczykpomiarczasu.pl/bieg-sylwestrowy--mialy',
      date: '2026-12-31',
      name: '50. Bieg Sylwestrowy',
    }],
  ])
  const [mialy, lubon] = assignIds(rows, knownRows)
  assert.equal(mialy.source_id, '50-biegnw-sylwestrowy-w-miałach-old')
  // a new event gets the id the Drupal site would have given it
  assert.equal(lubon.source_id, '3-bieg-niezłomnych-im-mjr-zenona-wechmanna')
})

test('a kids card and an adults card that share a link and a date keep their own ids', () => {
  const card = (name) => `<li class="kal-wiersz" data-rodzaj="bieg" data-miasto="Poznań" data-woj="wielkopolskie" data-miesiac="2027-04">
    <span class="kartka"><strong>24</strong></span><span class="kal-opis"><b>${name}</b></span>
    <span class="kal-akcje"><a href="https://panel.maratonczykpomiarczasu.pl/charytatywny-bieg-z-misiem2027">Zapisz się</a></span></li>`
  const rows = parseCalendar(calendar([card('X Charytatywny Bieg z Misiem 2027 – biegi dzieci i młodzieży'), card('X Charytatywny Bieg z Misiem 2027')]))
  const known = (id, name) => [id, { source_id: id, name, date: '2027-04-24', registration_url: 'https://panel.maratonczykpomiarczasu.pl/charytatywny-bieg-z-misiem2027' }]
  const knownRows = new Map([known('misiem-adults', 'X Charytatywny Bieg z Misiem 2027'), known('misiem-kids', 'X Charytatywny Bieg z Misiem 2027 – biegi dzieci i młodzieży')])
  assert.deepEqual(assignIds(rows, knownRows).map(r => r.source_id), ['misiem-kids', 'misiem-adults'])
})

const ticket = (name, price) => `<li class="ev-bilet">
  <div class="ev-b-nazwa"><h3>${name}</h3><p>start 12:05</p></div>
  <div class="ev-b-miejsca">wolnych 196</div>
  <div class="ev-b-cena">${price}</div>
  <div class="ev-b-akcja"><a class="przycisk" href="/x/zapis/?dystans=1">Zapisz się</a></div>
</li>`
const ladder = (label, steps) => `${label ? `<h3 class="ev-pod">${label}</h3>` : ''}
    <ol class="ev-progi">${steps.map(([when, fee]) => `<li><span class="ev-prog-kiedy">${when}</span><b>${fee}</b></li>`).join('')}</ol>`

const eventPage = ({ adults, kids = [], ladders, opis = '', okres = 'od 2.12.2026 10:00<br>do 23.02.2027 23:59', regulamin = '/bieg-niezlomnych-lubon/regulamin/', addOns = '' }) => `<html><body>
<div class="ev-glowna">
  <section id="dystanse" class="ev-sekcja">
    <h2>Dystanse</h2>
    <ul class="ev-bilety">${adults.map(t => ticket(...t)).join('')}</ul>
    ${kids.length ? `<h3 class="ev-pod">Biegi dzieci</h3><ul class="ev-bilety">${kids.map(t => ticket(...t)).join('')}</ul>` : ''}
  </section>
  <section class="ev-sekcja">
    <h2>Opłaty</h2>
    ${ladders.join('')}
  </section>
  ${addOns}
  <section class="ev-sekcja"><h2>O imprezie</h2><div class="ev-opis"><p>${opis}</p></div></section>
</div>
<aside class="ev-karta">
  <dl class="ev-k-dane"><div><dt>Zapisy</dt><dd class="ev-k-okres">${okres}</dd></div></dl>
  ${regulamin ? `<a class="ev-k-lista ev-k-regulamin" href="${regulamin}" target="_blank" rel="noopener"><span class="ev-k-ikona">Regulamin</span><span>otwórz</span></a>` : ''}
</aside></body></html>`

test('the Luboń page gives distances, the adult fee ladder, the close and the regulamin', () => {
  const page = parseEventPage(cheerio.load(eventPage({
    adults: [['Bieg 1963 m', '69 zł'], ['Bieg 5 km', '69 zł'], ['Marsz NW 5 km', '69 zł']],
    kids: [['Biegi dzieci', '44 zł']],
    ladders: [
      ladder('Bieg 1963 m · Bieg 5 km · Marsz NW 5 km', [['do 17.01.2027 <em>teraz</em>', '69 zł'], ['18.01 – 14.02.2027', '74 zł'], ['15.02 – 23.02.2027', '79 zł']]),
      ladder('Biegi dzieci', [['do 23.02.2027', '44 zł']]),
      ladder('W biurze zawodów', [['jeśli będą wolne miejsca', 'jak online']]),
    ],
  })))
  assert.deepEqual(page, {
    distances: '1963 m, 5 km',
    price_from: 69,
    price_to: 79,
    registration_deadline: '2027-02-23',
    regulamin_url: 'https://www.maratonczykpomiarczasu.pl/bieg-niezlomnych-lubon/regulamin/',
  })
})

// Gęsia Dycha's kids' ticket is called "Dzieci"; Międzyborze's is "Śnieżny
// Berek 2,4km". Either way it sits under "Biegi dzieci", so its fee group is a
// kids' fee. The T-shirts sold with the entry are add-ons, not fees.
test('a kids fee group and the add-ons do not set an adults event price', () => {
  const page = parseEventPage(cheerio.load(eventPage({
    adults: [['Mała Zabawa Biegowa 5,4km', '60 zł'], ['Zimowy Nordic Walking 5,4km', '50 zł']],
    kids: [['Śnieżny Berek 2,4km', '30 zł']],
    ladders: [
      ladder('Mała Zabawa Biegowa 5,4km', [['do 08.02.2027', '60 zł']]),
      ladder('Zimowy Nordic Walking 5,4km', [['do 08.02.2027', '50 zł']]),
      ladder('Śnieżny Berek 2,4km', [['do 08.02.2027', '30 zł']]),
    ],
    addOns: `<section class="ev-sekcja"><h2>Do dokupienia przy zapisie</h2><ul class="ev-dodatki-kafle"><li><span class="ev-dod-nazwa">Koszulka techniczna</span><b>+15 zł</b></li></ul></section>`,
  })))
  assert.equal(page.distances, '5.4 km, 2.4 km')
  assert.equal(page.price_from, 50)
  assert.equal(page.price_to, 60)
})

test('a page that says taking part is free is price 0; a WOŚP collection box is no price', () => {
  const free = parseEventPage(cheerio.load(eventPage({
    adults: [['Bieg 2027 m', 'wpłata do puszki WOŚP']],
    ladders: [ladder('', [['do 20.01.2027', 'wpłata do puszki WOŚP']])],
    opis: 'Nie ma rywalizacji ani pomiaru miejsc. Udział jest bezpłatny.',
    okres: 'od 15.12.2026 10:00<br>do 20.01.2027 23:59',
  })))
  assert.equal(free.price_from, 0)
  assert.equal(free.price_to, 0)
  assert.equal(free.distances, '2027 m')
  assert.equal(free.registration_deadline, '2027-01-20')

  const box = parseEventPage(cheerio.load(eventPage({
    adults: [['700m x 40min', 'wpłata do puszki WOŚP']],
    ladders: [ladder('', [['do 17.01.2027', 'wpłata do puszki WOŚP']])],
    opis: 'Bieg ma charakter koleżeński.',
    regulamin: null,
  })))
  assert.equal(box.price_from, null)
  assert.equal(box.distances, '700 m')
  assert.equal(box.regulamin_url, null)
})

test('next year\'s edition with last year\'s name gets its own id, not the stored one', () => {
  const card = `<li class="kal-wiersz" data-rodzaj="bieg" data-miasto="Czarnków" data-woj="" data-miesiac="2028-01">
    <span class="kartka"><strong>30</strong></span><span class="kal-opis"><b>Bieg dla WOŚP – Czarnków</b></span>
    <span class="kal-akcje"><a href="/bieg-dla-wosp-czarnkow-28/">Zapisz się</a></span></li>`
  const knownRows = new Map([['bieg-dla-wośp-–-czarnków', { source_id: 'bieg-dla-wośp-–-czarnków', name: 'Bieg dla WOŚP – Czarnków', date: '2027-01-31', registration_url: 'https://www.maratonczykpomiarczasu.pl/bieg-dla-wosp-czarnkow/' }]])
  const [row] = assignIds(parseCalendar(calendar([card])), knownRows)
  assert.equal(row.source_id, 'bieg-dla-wośp-–-czarnków-2028-01-30')
})

test('a page with no Opłaty section takes the fee from its adult tickets', () => {
  const page = parseEventPage(cheerio.load(eventPage({
    adults: [['Bieg 6,25 km', '85 zł'], ['Nordic walking 6,25 km', '85 zł']],
    kids: [['Dzieci', '20 zł']],
    ladders: [],
  })))
  assert.equal(page.price_from, 85)
  assert.equal(page.price_to, 85)
})
