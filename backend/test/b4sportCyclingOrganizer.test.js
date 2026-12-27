import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scrape } from '../src/scrapers/sources/b4sport.js'

const B = 'https://b4sportonline.pl'

const card = (name, path) => `
  <div class="event-soon-card"><div class="col-12">
    <div class="d-flex flex-column"><p>Kórnik</p></div>
    <h6 class="font-weight-bolder">${name}</h6>
    <p class="event-date">10 Kwietnia 2099</p>
    <div class="event-card-content"><a class="link" href="${path}">Dołącz</a></div>
  </div></div>`

const header = html => `<html><body><div class="col-md-7 header-title centered"><h1>${html}</h1></div></body></html>`

// Runs scrape() over a listing of one card per organizer: { slug: [name, path, headerHtml] }.
async function scrapeWith(organizers) {
  const pages = {
    [`${B}/kalendarz/`]: '<meta name="csrf-token" content="t">' +
      Object.values(organizers).map(([name, path]) => card(name, path)).join(''),
  }
  for (const [slug, [, , headerHtml]] of Object.entries(organizers)) {
    pages[`${B}/${slug}/index`] = header(headerHtml)
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const body = pages[url]
    return { ok: body != null, status: body == null ? 404 : 200, headers: new Headers(), text: async () => body ?? '' }
  }
  try {
    return (await scrape()).map(e => e.name)
  } finally {
    globalThis.fetch = realFetch
  }
}

test('events of an organizer whose page is headed "Imprezy rowerowe" are dropped', async () => {
  // Kórnickie Bractwo Rowerowe, sampled 2026-12-27. Neither the event name, its
  // slug nor the organizer slug says cycling. Only the page header does.
  const names = await scrapeWith({
    Bractwo: [
      'XII Kórnicki Maraton Turystyczny',
      '/Bractwo/zapisy_na_xiii_kornicki_maraton_turystyczny/13445',
      '<p><strong>Imprezy rowerowe&nbsp;</strong></p><p><strong>KBR Kórnik</strong></p>',
    ],
    ultra_swir: ['Ultra Świr 2027', '/ultra_swir/zapisy_na_wiosenny_ultra_swir_6h_2027/12700', 'ULTRA ŚWIR'],
  })
  assert.deepEqual(names, ['Ultra Świr 2027'])
})

test('a cycling club name or a mixed programme in the header keeps the run', async () => {
  const names = await scrapeWith({
    klub: ['Bieg Wiosenny', '/klub/zapisy_na_bieg_wiosenny/1', 'Klub Kolarski Kórnik'],
    mosir: ['Bieg Jesienny', '/mosir/zapisy_na_bieg_jesienny/2', 'Imprezy rowerowe i biegowe'],
  })
  assert.deepEqual(names, ['Bieg Wiosenny', 'Bieg Jesienny'])
})
