// Biegnijmy.pl ("Rozbiegany Koszalin") — regional running portal for Koszalin /
// Zachodniopomorskie (Białogard, Świdwin, Tychowo, Karlino, Manowo, Świeszyno,
// Połczyn-Zdrój, …). Custom PHP site, not WordPress permalinks.
//
// Data source: the upcoming-events page index.php?plik=zapowiedzi and the archive
// index.php?plik=imprezy&co=<YEAR>- (see listingUrls) render one
// `<tr class="bieg">` per event, fully server-side. Each row carries everything we
// need except the sign-up deadline (see below):
//   - td.czarny            → event name
//   - a "YYYY-MM-DD, City"  → clean ISO date + city
//   - "Dystans:" row        → distances (with bieg/NW/kids qualifiers inline)
//   - "Organizator:" row    → organizer (unused)
//   - anchors STRONA BIEGU / REGULAMIN / ZAPISY
//   - "ID#YYYYMMDD-n"        → stable id; the ZAPISY href encodes <id>-<city>
//
// URLs:
//   - source_url = the event page the listing links from the name cell,
//     biegnijmy.pl/<slug>-<year> (one row per edition: date, distances, organizer,
//     REGULAMIN / ZAPISY / LISTA STARTOWA buttons). All 45 rows of the 2026 listing
//     carry one. Falls back to the ZAPISY page when the name has no link.
//   - registration_url = the ZAPISY page biegnijmy.pl/index.php?kat=zapisy/<id>-<city>&plik=zapisy,
//     taken from the row's own ZAPISY button. biegnijmy hosts the sign-up form there
//     (the page loads /zapisy/sprawdz.php to check entries) and after the deadline
//     the same page says "ZAPISY ELEKTRONICZNE ZOSTAŁY ZAKOŃCZONE". Verified
//     2026-10-11 with curl -sIL: a single 200, no redirect, heading names the event
//     ("ZAPISY - Nordic Walking wokół jeziora Bukowiec - Świdwin"). No row had an
//     open form that day, so the live form itself was not seen. Ruled out: the
//     site-wide biegnijmy.pl/zapisy (a list of every event, not this one) and
//     LISTA STARTOWA (the start list). No manual click-through by the user.
//     Earlier versions called this page "info only" and left the field null, so the
//     enricher wrote biegnijmy.pl/zapisy out of the regulamin instead.
//   - regulamin_url = biegnijmy-hosted PDF when present (verified content-type=pdf).
//   - website = STRONA BIEGU declared official link (kept even if it's a Facebook
//     org page, per the declared-official-link rule; only biegnijmy's own host stripped).
//
// 5.biegnijmy.pl is the Leśna Piątka series' own news blog (regulamin, its own
// zapisy-all form). Every Leśna Piątka race is also a row on the portal's listings,
// so the subdomain is not read.
//
// This is a regional listing/aggregator that also takes entries for some events → priority 8.
//
// RUNNING FILTER: biegnijmy has no discipline field, so non-running events are
// dropped by name keyword — cycling ("rowerowy"/"kolarski"/MTB), triathlon/duathlon,
// swimming, skiing — and CANCELLED events ("odwołane"). Mixed bieg+marsz+rower events
// keep their running distances (cycling segments stripped from the distances string).
// voivodeship left null → geocoded from city. prices → enricher.
//
// registration_deadline: the listings carry none. Each future event's page
// (source_url) shows it as <li class="bnj-z-signup-date"> "Zapisy do
// <strong>31 stycznia 2027</strong>" (seen 2026-12-19 on the Kępice WOŚP 2027
// page; the zapowiedzi listing had no such line). One fetch per future event,
// same delay as the listings. No line → null.

import * as cheerio from 'cheerio'

const BASE = 'https://biegnijmy.pl'
const UA = 'leszy.run/1.0 (lukasz@leszy.run)'

// JS \b doesn't recognize Polish letters — use a manual non-letter boundary.
const NB = '[^a-ząćęłńóśźż]'

const NON_RUNNING_NAME = /rowerow|kolarsk|\bmtb\b|\brajd\s+rowerow|triathlon|duathlon|aquathlon|pływan|kajak|narciar|\bnordic\s*ski/i
const CANCELLED = /odwoł|odwolan/i

const slugify = (s) =>
  (s || '')
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, c => ({ ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' }[c] || c))
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

function cleanCity(raw) {
  if (!raw) return null
  let c = raw
    .replace(/\(.*$/s, '') // drop from first "(" on — "Dębowa Góra (gm. Wyrzysk)" → "Dębowa Góra"
    .split(/\s[-–]\s/)[0] // "Strzekęcino - Szosa Leśna" → "Strzekęcino"
    .split('!')[0] // "Białogard!!! UWAGA…" → "Białogard"
    .replace(/\bUWAGA\b.*$/is, '')
    .replace(/\s+/g, ' ')
    .trim()
  return c || null
}

// "10 km (bieg), 5 km (NW), 1,2 km (młodzież), 800 m, 400 m, 200 m, 100 m (dzieci)"
//   → "10 km, 5 km, 1.2 km, 800 m, 400 m, 200 m, 100 m"
// "200, 400, 800, 1200 m, 5 km" → trailing unit applies to preceding bare numbers
// cycling segments ("rower 9.5 km", "Rajd ...", "35 km MINI" in a Rowerowy event) dropped
function cleanDistances(raw) {
  if (!raw) return null
  // Polish decimal comma → dot BEFORE splitting on list commas ("1,2 km" vs "5 km, 10 km")
  const s = raw.replace(/(\d),(\d)/g, '$1.$2')
  const tokens = s.split(',').map(t => t.trim()).filter(Boolean)
  const out = []
  const seen = new Set()
  let bareQueue = []
  const push = (n, unit) => {
    const val = `${n} ${unit}`
    if (!seen.has(val)) { seen.add(val); out.push(val) }
  }
  for (let tok of tokens) {
    if (/rower|rajd|\bmtb\b|kolarsk/i.test(tok)) { bareQueue = []; continue } // cycling segment
    tok = tok
      .replace(/\([^)]*\)/g, '') // strip qualifiers (bieg)/(NW)/(dzieci)/(Cross)/...
      .replace(new RegExp(`${NB}?(?:bieg|marsz|nordic\\s*walking|plus|mini|mega|open)${NB}?`, 'gi'), ' ')
      .trim()
    const km = tok.match(/(\d+(?:\.\d+)?)\s*km/i)
    const m = tok.match(/(\d+(?:\.\d+)?)\s*m\b/i)
    if (km) {
      bareQueue.forEach(n => push(n, 'km')) // bare numbers before a km token = km
      bareQueue = []
      push(km[1], 'km')
    } else if (m) {
      bareQueue.forEach(n => push(n, 'm'))
      bareQueue = []
      push(m[1], 'm')
    } else {
      const bare = tok.match(/^(\d+(?:\.\d+)?)$/)
      if (bare) bareQueue.push(bare[1])
    }
  }
  return out.length ? out.join(', ') : null
}

function detectEventTypes(blob) {
  const s = (blob || '').toLowerCase()
  const tags = new Set()
  if (/przełaj|g[oó]rsk|leśn|\blas\b|lasku|\btrail\b|cross(?:owy|owa|owe)?\b/i.test(s)) tags.add('trail')
  if (new RegExp(`nordic\\s*walking|${NB}nw${NB}|marsz\\s*nw|marsz\\s+z\\s+kijami`, 'i').test(` ${s} `)) tags.add('nordic walking')
  if (/\bultra\b/i.test(s)) tags.add('ultra')
  if (/\bocr\b/i.test(s)) tags.add('ocr')
  if (/charytatywn|wośp|pustego grobu|hospic/i.test(s)) tags.add('charytatywny')
  if (/nocn/i.test(s)) tags.add('nocny')
  if (/uliczn/i.test(s)) tags.add('uliczny')
  if (tags.size === 0 || (tags.size === 1 && tags.has('charytatywny'))) tags.add('uliczny')
  return [...tags]
}

function hasKidsSignal(blob) {
  if (!blob) return false
  const s = ` ${blob.toLowerCase()} `
  if (/(?:biegi|bieg|dla)\s+dzieci/.test(s)) return true
  if (new RegExp(`${NB}dzieci${NB}`).test(s)) return true
  if (new RegExp(`${NB}m[lł]odzie[zż]`).test(s)) return true
  if (new RegExp(`${NB}kids?${NB}`).test(s)) return true
  if (new RegExp(`${NB}świetlik`).test(s)) return true
  return false
}

function isValidDate(d) {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const year = Number(d.slice(0, 4))
  return year >= 2024 && year <= 2100
}

function parseListing(html) {
  const $ = cheerio.load(html)
  const rows = []

  $('tr.bieg').each((_, el) => {
    const r = $(el)
    const szczegoly = r.find('td.szczegoly')
    if (!szczegoly.length) return

    const nameCell = szczegoly.find('td.czarny').first()
    const name = nameCell.text().replace(/\s+/g, ' ').trim()
    if (!name) return
    const eventPath = (nameCell.find('a').first().attr('href') || '').trim()

    // ISO date + city cell
    let dateCity = ''
    szczegoly.find('td').each((__, td) => {
      const t = $(td).text().trim()
      if (/^\d{4}-\d{2}-\d{2},/.test(t)) dateCity = t
    })
    const dm = dateCity.match(/^(\d{4}-\d{2}-\d{2}),\s*(.+)$/)
    if (!dm) return
    const date = dm[1]
    const city = cleanCity(dm[2])

    // labeled rows: Dystans / Organizator
    let distances = null
    szczegoly.find('tr').each((__, tr) => {
      const tds = $(tr).find('td')
      if (tds.length >= 2 && /^Dystans/i.test($(tds[0]).text().trim())) {
        distances = $(tds[1]).text().replace(/\s+/g, ' ').trim()
      }
    })

    // links by anchor text
    let regulamin_url = null
    let website = null
    let zapisySlug = null
    r.find('a').each((__, a) => {
      const t = $(a).text().trim().toUpperCase()
      const href = ($(a).attr('href') || '').trim()
      if (!href) return
      if (/REGULAMIN/.test(t) && /\.pdf$/i.test(href)) regulamin_url = href
      else if (/STRONA\s*BIEGU/.test(t)) website = href
      else if (/ZAPIS/.test(t)) {
        const sm = href.match(/kat=zapisy\/([^&]+)/i)
        if (sm) zapisySlug = sm[1]
      }
    })

    const idMatch = r.text().match(/ID#(\d{8}-\d+)/)
    const id = idMatch ? idMatch[1] : null
    const source_id = zapisySlug || (id ? `${id}-${slugify(city || '')}` : slugify(`${name}-${date}`))
    const zapisyUrl = `${BASE}/index.php?kat=zapisy/${source_id}&plik=zapisy`
    const registration_url = zapisySlug ? zapisyUrl : null
    const source_url = /^\/[a-z0-9-]+$/i.test(eventPath) ? `${BASE}${eventPath}` : zapisyUrl

    if (website && /biegnijmy\.pl/i.test(website)) website = null // never the portal itself

    rows.push({ name, date, city, distances, regulamin_url, registration_url, website, source_id, source_url })
  })

  return rows
}

// The two listings, upcoming first so an event on both keeps its live links.
//   - index.php?plik=zapowiedzi: every event from today on. It ignores any year
//     or month parameter (checked 2026-11-08: co=2027- and co=2026-12- return the
//     same five rows), so one fetch covers the whole future.
//   - index.php?plik=imprezy&co=<YEAR>-: the archive, events from today BACKWARDS.
//     On 2026-11-08 the 2026 page ended at that day's race and the 2027 page was
//     empty. Until 2026-11-08 this was the only page read, so every row reached
//     scraper_biegnijmy on or after its race day, too late for the merge, which
//     drops past events. It stays for today's race and a missed day's runs.
// The search form posts to /DANE/php/szukajzapowiedzi.php, which robots.txt
// disallows; it is not used.
function listingUrls(now) {
  const y = now.getFullYear()
  return [
    `${BASE}/index.php?plik=zapowiedzi`,
    `${BASE}/index.php?plik=imprezy&co=${y}-`,
    `${BASE}/index.php?plik=imprezy&co=${y + 1}-`,
  ]
}

async function defaultFetchHtml(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } })
  if (!res.ok) return ''
  return res.text()
}

const MONTHS = {
  stycznia: '01', lutego: '02', marca: '03', kwietnia: '04', maja: '05', czerwca: '06',
  lipca: '07', sierpnia: '08', września: '09', października: '10', listopada: '11', grudnia: '12',
}

// "31 stycznia 2027" → "2027-01-31"
function parsePolishDate(text) {
  const m = (text || '').toLowerCase().match(/(\d{1,2})\s+([a-ząćęłńóśźż]+)\s+(\d{4})/)
  if (!m || !MONTHS[m[2]]) return null
  const d = `${m[3]}-${MONTHS[m[2]]}-${m[1].padStart(2, '0')}`
  return isValidDate(d) ? d : null
}

function parseSignupDeadline(html) {
  if (!html) return null
  const $ = cheerio.load(html)
  return parsePolishDate($('.bnj-z-signup-date strong').first().text())
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

export async function scrape({ knownIds, fetchHtml = defaultFetchHtml, now = new Date(), delayMs = 1100 } = {}) {
  const byId = new Map()
  const urls = listingUrls(now)
  for (let i = 0; i < urls.length; i++) {
    if (i > 0 && delayMs) await sleep(delayMs)
    for (const row of parseListing(await fetchHtml(urls[i]))) {
      if (!byId.has(row.source_id)) byId.set(row.source_id, row)
    }
  }

  const today = now.toISOString().slice(0, 10)
  const events = []
  for (const r of byId.values()) {
    if (!isValidDate(r.date)) continue
    if (CANCELLED.test(r.name)) continue
    if (NON_RUNNING_NAME.test(r.name)) continue

    let registration_deadline = null
    if (r.date >= today && r.source_url) {
      if (delayMs) await sleep(delayMs)
      registration_deadline = parseSignupDeadline(await fetchHtml(r.source_url))
    }

    const blob = `${r.name} ${r.distances || ''}`
    events.push({
      name: r.name,
      date: r.date,
      location: r.city || null,
      distances: cleanDistances(r.distances),
      registration_url: r.registration_url,
      registration_deadline,
      regulamin_url: r.regulamin_url || null,
      website: r.website || null,
      is_kids: hasKidsSignal(blob),
      event_types: detectEventTypes(blob),
      price_from: null,
      price_to: null,
      source: 'biegnijmy',
      source_id: r.source_id,
      source_url: r.source_url,
    })
  }

  return events
}

export { parseListing, parseSignupDeadline }
