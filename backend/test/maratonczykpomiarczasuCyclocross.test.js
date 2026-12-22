import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as cheerio from 'cheerio'
import { parseCalendar } from '../src/scrapers/sources/maratonczykpomiarczasu.js'

// maratonczykpomiarczasu files the PROTOUR CYCLOCROSS CUP 2026/27 rounds as
// running events. The merge drops them (SKIP_KEYWORDS' \w*cyclo\w*, #222), but
// the scraper's own filter let them into scraper_maratonczykpomiarczasu. Name
// copied from the listing; cyclo matches inside a glued word too, as in the merge.

const row = (slug, name, kinds = 'bieg') => `<li class="kal-wiersz" data-rodzaj="${kinds}" data-miasto="Kalisz" data-woj="wielkopolskie" data-miesiac="2026-11">
  <span class="kartka"><strong>29</strong></span>
  <span class="kal-opis"><b>${name}</b></span>
  <span class="kal-akcje"><a href="https://panel.maratonczykpomiarczasu.pl/${slug}">Zapisz się</a></span>
</li>`

test('cyclocross rounds are not running events', () => {
  const $ = cheerio.load(`<ul>
    ${row('protour-1', 'PROTOUR CYCLOCROSS CUP SEZON 2026/27 - Zwierzyn')}
    ${row('protour-2', 'PROTOURCYCLOCROSS CUP Runda 2')}
    ${row('bieg', 'Bieg Niepodległości')}
  </ul>`)
  assert.deepEqual(parseCalendar($).map(r => r.name), ['Bieg Niepodległości'])
})

// The new calendar files cycling under data-rodzaj="rower" whatever the name,
// and open water, triathlon and Harpagan's orienteering walk under "inne".
test('a card that is neither a run nor nordic walking is dropped', () => {
  const $ = cheerio.load(`<ul>
    ${row('mtb', 'Zachodnia Liga MTB 2027 – Skwierzyna', 'rower')}
    ${row('ow', 'Lusowo Hard Survival Open Water 2027', 'inne')}
    ${row('nw', 'Górskie Mistrzostwa Bydgoszczy w Nordic Walking', 'nordic')}
  </ul>`)
  assert.deepEqual(parseCalendar($).map(r => r.name), ['Górskie Mistrzostwa Bydgoszczy w Nordic Walking'])
})
