import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { scrape } from '../src/scrapers/sources/raatiming.js'

// zapisy.raatiming.pl, sampled 2026-12-14. The event slug is
// "biegbeskidnika-zima" but the form pages are named "biegbeskidnika-21km-...".
// The form page labels its links in the surrounding text ("Regulamin: <a>url</a>"),
// not in the anchor text.
const MAIN_HTML = `<html><body><ul class="portfolio-list">
  <li><a href="/rejestracja-biegbeskidnika-zima/">VI Zimowy Bieg Beskidnika 7.03.2027</a></li>
</ul></body></html>`

const EVENT_HTML = `<html><body>
  <ul class="nav"><li><a href="polityka.html">Polityka</a></li><li><a href="regulamin.html">regulamin serwisu</a></li></ul>
  <ul class="portfolio-list sort-destination">
    <li><div class="portfolio-item"><a href="https://zapisy.raatiming.pl/biegbeskidnika-21km-beskidnik.html">
      <span class="thumb-info-inner">„Beskidnik” 21 km</span></a></div></li>
    <li><div class="portfolio-item"><a href="https://zapisy.raatiming.pl/biegbeskidnika-6km-beskidniczek.html">
      <span class="thumb-info-inner">„Beskidniczek” 6km</span></a></div></li>
  </ul>
  <a href="kontakt.html">Kontakt 5 km</a>
</body></html>`

const FORM_HTML = `<html><body>
  <ul><li><a href="regulamin.html">regulamin serwisu</a></li></ul>
  <table><tr><td style="font-size: large;">Folusz, 7.03.2027r.</td></tr></table>
  <p><span><a href="https://mdkjaslo.pl/pl/familiaris" target="_blank">https://mdkjaslo.pl/pl/familiaris</a></span></p>
  <p>Organizator MDK Jasło. Regulamin i strona biegu poniżej, partner: <a href="https://sponsor.example.pl/" target="_blank">https://sponsor.example.pl</a></p>
  <p><strong><strong>Strona biegu: <a href="https://www.biegbeskidnika.powiat.jaslo.pl/" target="_blank">https://www.biegbeskidnika.powiat.jaslo.pl</a></strong></strong></p>
  <p><span><strong><strong>Regulamin: <a href="https://www.biegbeskidnika.powiat.jaslo.pl/?page_id=75" target="_blank">https://www.biegbeskidnika.powiat.jaslo.pl/?page_id=75</a></strong></strong></span></p>
</body></html>`

const PAGES = {
  'https://zapisy.raatiming.pl': MAIN_HTML,
  'https://zapisy.raatiming.pl/rejestracja-biegbeskidnika-zima/': EVENT_HTML,
  'https://zapisy.raatiming.pl/biegbeskidnika-21km-beskidnik.html': FORM_HTML,
}

test('raatiming reads form links whose filename lacks the full slug', async (t) => {
  t.after(() => mock.restoreAll())
  mock.method(globalThis, 'fetch', async (url) => {
    const body = PAGES[String(url)]
    return { ok: body !== undefined, status: body ? 200 : 404, text: async () => body }
  })

  const [row] = await scrape()

  assert.equal(row.source_id, 'biegbeskidnika-zima')
  assert.equal(row.distances, '21 km, 6 km')
  assert.equal(row.registration_url, 'https://zapisy.raatiming.pl/biegbeskidnika-21km-beskidnik.html')
  assert.equal(row.website, 'https://www.biegbeskidnika.powiat.jaslo.pl/')
  assert.equal(row.regulamin_url, 'https://www.biegbeskidnika.powiat.jaslo.pl/?page_id=75')
})

// Slug-named cards with labelled anchors ("Strona zawodów i regulamin"), as on
// zamczyskatrail. Without ul.portfolio-list the scraper must still find the cards.
const OLD_PAGES = {
  'https://zapisy.raatiming.pl': `<html><body><ul class="portfolio-list">
    <li><a href="/rejestracja-zamczyskatrail/">Zamczyska Trail 12.04.2027</a></li></ul></body></html>`,
  'https://zapisy.raatiming.pl/rejestracja-zamczyskatrail/': `<html><body>
    <ul class="nav"><li><a href="polityka.html">Polityka</a></li><li><a href="kontakt.html">Kontakt 5 km</a></li></ul>
    <div class="cards">
      <a href="https://zapisy.raatiming.pl/zamczyskatrail-dycha-10km.html">Dycha na Zamczyska 10km</a>
      <a href="https://zapisy.raatiming.pl/zamczyskatrail-polmaraton-21km.html">Półmaraton 21km</a>
    </div></body></html>`,
  'https://zapisy.raatiming.pl/zamczyskatrail-dycha-10km.html': `<html><body>
    <table><tr><td><a href="https://zamczyskatrail.com/regulamin/" target="_blank">Strona zawodów i regulamin </a></td></tr></table>
  </body></html>`,
}

test('raatiming still parses slug-named cards outside ul.portfolio-list', async (t) => {
  t.after(() => mock.restoreAll())
  mock.method(globalThis, 'fetch', async (url) => {
    const body = OLD_PAGES[String(url)]
    return { ok: body !== undefined, status: body ? 200 : 404, text: async () => body }
  })

  const [row] = await scrape()

  assert.equal(row.source_id, 'zamczyskatrail')
  assert.equal(row.distances, '10 km, 21 km')
  assert.equal(row.registration_url, 'https://zapisy.raatiming.pl/zamczyskatrail-dycha-10km.html')
  assert.equal(row.website, 'https://zamczyskatrail.com/regulamin/')
  assert.equal(row.regulamin_url, 'https://zamczyskatrail.com/regulamin/')
})
