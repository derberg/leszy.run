import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scrape } from '../src/scrapers/sources/b4sport.js'

const B = 'https://b4sportonline.pl'

// A listing card with one child per form: [text, path].
const card = (name, forms) => `
  <div class="event-soon-card"><div class="col-12">
    <div class="d-flex flex-column"><p>Gdynia</p></div>
    <h6 class="font-weight-bolder">${name}</h6>
    <p class="event-date">28 Sierpnia 2099</p>
    <div class="event-card-content"><a class="link show-event-card-list">Rozwiń listę</a></div>
    <div class="event-card-hidden-list"><ul class="event-card-list-container">
      ${forms.map(([text, path]) => `<li>${text} <a href="${path}">Dołącz &gt;</a></li>`).join('')}
    </ul></div>
  </div></div>`

const singleCard = (name, path) => `
  <div class="event-soon-card"><div class="col-12">
    <div class="d-flex flex-column"><p>Gdynia</p></div>
    <h6 class="font-weight-bolder">${name}</h6>
    <p class="event-date">28 Sierpnia 2099</p>
    <div class="event-card-content"><a class="link" href="${path}">Dołącz</a></div>
  </div></div>`

// The #eventList table of /<slug>/index: [id, name, distance].
const eventList = (slug, rows) => `<table id="eventList">${rows.map(([id, name, distance]) => `
  <tr><td><strong>${name}</strong><br>
    <span style="font-size: .8em">Dystans: ${distance}</span><br>
    <span style="font-size: .8em">Miejscowość: Gdynia</span></td>
    <td><a href="${B}/${slug}/lista_uczestnikow_x/${id}">Lista uczestników&nbsp;</a></td></tr>`).join('')}</table>`

async function distancesOf(slug, cardHtml, rows) {
  const pages = {
    [`${B}/kalendarz/`]: `<meta name="csrf-token" content="t">${cardHtml}`,
    [`${B}/${slug}/index`]: eventList(slug, rows),
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const body = pages[url]
    return { ok: body != null, status: body == null ? 404 : 200, headers: new Headers(), text: async () => body ?? '' }
  }
  try {
    const events = await scrape()
    assert.equal(events.length, 1)
    return events[0].distances
  } finally {
    globalThis.fetch = realFetch
  }
}

test('a card with no distance in its text takes them from the organizer index', async () => {
  // Bieg Morskiego Komandosa, sampled 2026-12-31. The first form is not always
  // the main race, so every form counts. The children's run is left out.
  const distances = await distancesOf('OCR_Events', card('Bieg Morskiego Komandosa #17', [
    ['T.E.S.T. - BIEG MORSKIEGO KOMANDOSA', '/OCR_Events/zapisy_na_test_bmk_1/13632'],
    ['Bieg Morskiego Komandosa', '/OCR_Events/zapisy_na_bieg_morskiego_komandosa_2027/13631'],
    ['Bieg Małego Komandosa 2027', '/OCR_Events/zapisy_na_bieg_malego_komandosa_2027/13630'],
  ]), [
    ['13631', 'Bieg Morskiego Komandosa  #18', '33.00 km'],
    ['13632', 'T.E.S.T. BMK', '2.00 km'],
    ['13630', 'Bieg Małego Komandosa', '1.00 km'],
    ['13999', 'Another race of this organizer', '7.00 km'],
  ])
  assert.equal(distances, '2km, 33km')
})

test('a single-form card takes its own form distance only', async () => {
  const distances = await distancesOf('polmaraton_kolobrzeg',
    singleCard('IV Kołobrzeski Półmaraton', '/polmaraton_kolobrzeg/zapisy_na_iv_polmaraton/13433'), [
      ['13433', 'IV Kołobrzeski Półmaraton', '21.10 km'],
      ['13434', 'Bieg towarzyszący', '5.00 km'],
    ])
  assert.equal(distances, '21.1km')
})

test('a loop length of a timed race and a 0 km shop item are not distances', async () => {
  // Ultra Świr lists its 15.5 km loop as the distance of the 6h and 48h races.
  // UltraKotlina sells a T-shirt through a form of its own.
  const distances = await distancesOf('ultra_swir', card('Ultra Świr', [
    ['Letni Ultra Świr', '/ultra_swir/zapisy_na_letni_48h/13539'],
    ['Koszulka', '/ultra_swir/zapisy_na_koszulka/13515'],
  ]), [
    ['13539', 'Letni Ultra Świr 48h - 27.08. 2027', '15.50 km'],
    ['13515', 'Koszulka UltraKotlina', '0.00 km'],
  ])
  assert.equal(distances, '')
})

test('distances in the card text still win over the index', async () => {
  const distances = await distancesOf('turbacz_trail', card('Turbacz Winter Trail', [
    ['Zimna Połówka 22km', '/turbacz_trail/zapisy_na_zimna_polowka_22km/13007'],
  ]), [['13007', 'Zimna Połówka (22km)', '22.25 km']])
  assert.equal(distances, '22km')
})
