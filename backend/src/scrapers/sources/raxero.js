import * as cheerio from 'cheerio'
import { pickRegulaminFromDom } from '../../lib/pickRegulaminUrl.js'

// raxero.com — a registration and timing platform from Kielce (Świętokrzyskie):
// Ultra CK Maraton, Kielecki Bieg Sylwestrowy, Bieg Lisów in Jędrzejów, and
// races elsewhere such as I Zimowy Bieg Górala in Laliki. It hosts the sign-up,
// the regulamin and the price tiers, which the listing sites that also carry
// these races (maratonypolskie, pomiaryczasu) do not.
//
// robots.txt: "User-agent: * / Disallow:" (checked 2026-12-16).
//
// Server-rendered Laravel pages, no API, no sitemap, no iCal:
//   /                                           upcoming events, each card links
//                                               /wydarzenie/<eventId>-<slug>/<editionId>-<slug>
//   that edition page                           <title> "<name> - Raxero", the hero
//                                               (date, venue, "Zapisz się teraz!"),
//                                               a "Regulamin" tab, one tab per
//                                               distance with a route table and a
//                                               price table, and the coordinates
//                                               of the venue in an inline script
//
// An event with several editions (a cycle) has one edition per race, so the
// edition id is the source_id.
//
// registration_url — the "Zapisz się teraz!" button, /zapisz/<event>/<edition>.
// Verified 2026-12-16 with curl -sIL on 59/123 (I Zimowy Bieg Górala): 200 with
// no redirect, the page title "Zapisy: I Zimowy Bieg Górala ..." and a prompt to
// log in on the same page, so the id survives the login. Once registration
// closes the button is replaced by "Zapisy zakończone (termin upłynął <date>)",
// and the edition page is the registration url, as on chronotex.
//
// The home page lists a handful of events, so every one is re-read on every
// run and no field can be nulled by re-emitting a known row.

const BASE_URL = 'https://www.raxero.com'
const USER_AGENT = 'leszy.run/1.0 (lukasz@leszy.run)'

const NB = '[^a-ząćęłńóśźż]'

// A distance tab that is not a run: Ultra CK Maraton sells an MTB loop beside
// its runs, and the platform also times cross triathlon and MTB cycles.
const NOT_RUNNING = /rower|mtb|kolar|triathlon|duathlon|aquathlon|pływ|plyw|swim|rolk|gravel/i

export function hasKidsSignal(text) {
  if (!text) return false
  const s = ` ${text.toLowerCase()} `
  if (/(?:biegi|bieg|dla)\s+dzieci/.test(s)) return true
  if (new RegExp(`${NB}dzieci${NB}`).test(s)) return true
  if (new RegExp(`${NB}m[lł]odzie[zż]`).test(s)) return true
  if (new RegExp(`${NB}kids?${NB}`).test(s)) return true
  return false
}

const STYLE_RULES = [
  ['trail', /g[oó]rsk|(?:^|[^a-ząćęłńóśźż])le[sś]n|\btrail\b|cross(?:owy|owa|owe)?\b|przełaj|przelaj/],
  ['nordic walking', /nordic\s*walking|\bnw\b|marsz\s+z\s+kijami/],
  ['charytatywny', /charytatywn/],
]

// Style from the name (adding-a-new-scraper 5b). A distance tab adds a style
// only when the name carries none: a "Bieg Leśny" with a Nordic Walking tab
// stays {trail}, matching what the listing sites say about the same race.
export function detectEventTypes(name, distanceLabels = []) {
  const fromText = (text) => STYLE_RULES.filter(([, re]) => re.test(text)).map(([tag]) => tag)
  const tags = fromText((name || '').toLowerCase())
  if (tags.some(t => t !== 'charytatywny')) return tags
  const extra = fromText(distanceLabels.join(' ').toLowerCase()).filter(t => t !== 'charytatywny')
  return [...new Set([...tags, ...extra])]
}

function clean(text) {
  return (text || '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim()
}

// "Laliki", "KIELCE Hala Legionów ul.L.Drogosza", "Jędrzejów Świętej Barbary".
// The hero line is the venue: town first, then the place and the street. Cut at
// the first word that starts a venue or an address; a string with none is kept
// whole. A town in capitals is written as a name.
const VENUE_START = /\s+(?:hala|ul\.|ul\s|ulica|al\.|aleja|aleje|os\.|osiedle|pl\.|plac|rynek|stadion|park|boisko|szkoła|szkola|zalew|kościół|kosciol|parafia|świętej|swietej|św\.|sw\.|centrum|amfiteatr|mosir|osir|gok|ośrodek|osrodek|polana|parking|teren|przy)(?=\s|$|[A-ZĄĆĘŁŃÓŚŹŻ.])/i

export function townFromVenue(venue) {
  const text = clean(venue)
  if (!text) return null
  const cut = text.search(VENUE_START)
  const town = (cut > 0 ? text.slice(0, cut) : text).replace(/[,;\s]+$/, '')
  if (town !== town.toUpperCase()) return town
  return town.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase())
}

// "16.01.2027" → "2027-01-16"
export function isoDate(text) {
  const m = clean(text).match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/)
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null
}

function kmValue(text) {
  const m = clean(text).match(/(\d+(?:[.,]\d+)?)\s*(km|m)(?![a-ząćęłńóśźż])/i)
  if (!m) return null
  let value = parseFloat(m[1].replace(',', '.'))
  if (!Number.isFinite(value) || value <= 0) return null
  if (m[2].toLowerCase() === 'm') {
    if (value < 100) return null
    if (value < 1000) return `${value} m`
    value /= 1000
  }
  return `${Math.round(value * 10) / 10} km`
}

export function parseListing(html) {
  const $ = cheerio.load(html)
  const seen = new Map()
  $('a[href*="/wydarzenie/"]').each((_, a) => {
    const href = $(a).attr('href') || ''
    const m = href.match(/\/wydarzenie\/(\d+)-[^/]+\/(\d+)-[^/?#]+/)
    if (!m || href.includes('/wydarzenie/zawodnicy/')) return
    const url = new URL(href, BASE_URL).href.replace(/[?#].*$/, '')
    if (!seen.has(m[2])) seen.set(m[2], { eventId: m[1], editionId: m[2], url })
  })
  return [...seen.values()]
}

export function parseDetail(html) {
  const $ = cheerio.load(html)

  const name = clean($('title').first().text()).replace(/\s*-\s*Raxero$/i, '') || null

  const hero = $('header.event-hero p').first()
  const date = isoDate(hero.find('.bi-calendar-event').first().parent().text())
  const venue = clean(hero.find('.bi-geo-alt-fill').first()[0]?.nextSibling?.data || '')

  // One pane per distance: its label, the route table's "Dystans" column (from
  // the GPX, e.g. "51,18 km") and the price table. Several distances get a tab
  // button each with the label; a single one has no tabs and carries the label
  // as the pane's own <h4> (Kielecki Bieg Sylwestrowy, "Bieg 5 km").
  const distances = []
  $('div.tab-pane[id^="distance-"]').each((_, el) => {
    const id = ($(el).attr('id') || '').replace(/^distance-/, '')
    if (!/^\d+$/.test(id)) return
    const pane = $(el)
    const label = clean($(`button[data-bs-target="#distance-${id}"]`).first().text())
      || clean(pane.children('h4').first().text())
    let routeKm = null
    pane.find('table').each((__, table) => {
      const heads = $(table).find('thead th').map((___, th) => clean($(th).text()).toLowerCase()).get()
      const col = heads.indexOf('dystans')
      if (col < 0 || routeKm) return
      $(table).find('tbody tr').each((___, tr) => {
        routeKm = routeKm || kmValue($(tr).find('td').eq(col).text())
      })
    })
    const prices = []
    const tierEnds = []
    pane.find('table').each((__, table) => {
      const heads = $(table).find('thead th').map((___, th) => clean($(th).text()).toLowerCase()).get()
      const amountCol = heads.indexOf('kwota')
      const toCol = heads.indexOf('do daty')
      if (amountCol < 0) return
      $(table).find('tbody tr').each((___, tr) => {
        const cells = $(tr).find('td')
        // "1 200,00 PLN": the thousands are separated by a space.
        const amount = clean(cells.eq(amountCol).text()).replace(/(\d)\s+(?=\d{3}\b)/g, '$1').match(/(\d+(?:[.,]\d+)?)\s*PLN/i)
        if (amount) prices.push(parseFloat(amount[1].replace(',', '.')))
        const end = toCol >= 0 ? isoDate(cells.eq(toCol).text()) : null
        if (end) tierEnds.push(end)
      })
    })
    distances.push({ label, km: kmValue(label) || routeKm, prices, tierEnds })
  })

  // The event's documents live under /storage/; the tab bar links the
  // regulamin with the label "Regulamin" (a closed event repeats it as
  // "Regulamin wydarzenia"), while the filename may say nothing
  // (storage/125/reg.pdf), so the label is the evidence. The footer's
  // "Regulamin" is the platform's own terms at /regulamin and is not under
  // /storage/.
  const regulaminUrl = pickRegulaminFromDom($, { selector: 'a[href*="/storage/"]', baseUrl: BASE_URL }) || null

  const signUp = $('a[href*="/zapisz/"]').filter((_, a) => /zapisz/i.test($(a).text())).first().attr('href') || null
  const closedOn = isoDate($('.alert').filter((_, el) => /zapisy zakończone/i.test($(el).text())).first().text())

  const num = (re) => { const m = html.match(re); return m ? parseFloat(m[1]) : null }
  const lat = num(/const latitude = (-?\d+(?:\.\d+)?);/)
  const lng = num(/const longitude = (-?\d+(?:\.\d+)?);/)

  return { name, date, venue, distances, regulaminUrl, signUp, closedOn, lat, lng }
}

export function buildRow(entry, detail) {
  if (!detail.name || !detail.date) return null
  const runs = detail.distances.filter(d => !NOT_RUNNING.test(d.label))
  // An event whose every distance is a bike or a swim is not a race for us.
  if (detail.distances.length > 0 && runs.length === 0) return null
  if (NOT_RUNNING.test(detail.name) && runs.length === 0) return null

  const kms = [...new Set(runs.map(d => d.km).filter(Boolean))]
  const prices = runs.flatMap(d => d.prices)
  // The last price tier ends when online registration does (Ultra CK Maraton:
  // 04.01 for a race on 06.01); a closed event states the date itself.
  const lastTier = runs.flatMap(d => d.tierEnds).sort().at(-1) || null
  const deadline = detail.closedOn || (lastTier && lastTier <= detail.date ? lastTier : null)
  const labels = runs.map(d => d.label)

  return {
    name: detail.name,
    date: detail.date,
    location: townFromVenue(detail.venue),
    distances: kms.length ? kms.join(', ') : null,
    registration_url: detail.signUp ? new URL(detail.signUp, BASE_URL).href : entry.url,
    registration_deadline: deadline,
    regulamin_url: detail.regulaminUrl,
    website: null,
    is_kids: hasKidsSignal(detail.name) || labels.some(hasKidsSignal),
    event_types: detectEventTypes(detail.name, labels),
    price_from: prices.length ? Math.min(...prices) : null,
    price_to: prices.length ? Math.max(...prices) : null,
    lat: detail.lat,
    lng: detail.lng,
    source: 'raxero',
    source_id: entry.editionId,
    source_url: entry.url,
  }
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.text()
}

async function scrape() {
  const results = []
  try {
    const entries = parseListing(await fetchText(`${BASE_URL}/`))
    const today = new Date().toISOString().slice(0, 10)
    console.log(`[raxero] Found ${entries.length} events`)
    for (const entry of entries) {
      try {
        const row = buildRow(entry, parseDetail(await fetchText(entry.url)))
        if (row && row.date >= today) results.push(row)
      } catch (err) {
        // A row without its detail page would null the stored fields. Skip it;
        // the next run reads it again.
        console.log(`[raxero] ${entry.editionId}: detail page unreadable (${err.message}), skipped`)
      }
      await new Promise(r => setTimeout(r, 1100))
    }
    console.log(`[raxero] Scraped ${results.length} events with details`)
  } catch (err) {
    console.error('[raxero] Scrape failed:', err.message)
  }
  return results
}

export { scrape }
