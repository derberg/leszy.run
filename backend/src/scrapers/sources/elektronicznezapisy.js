import * as cheerio from 'cheerio'
import { isDostartuLikeUrl, enrichFromUrl } from '../apiEnrich.js'

const BASE_URL = 'https://elektronicznezapisy.pl'

// One listing per discipline. The organizer picks the disciplines, and plenty of
// running events are filed only under a narrower one than "bieg": on 2026-05-09..11
// the portal held 8 running events outside disciplines 1 and 2 (an ultra, three
// cross-country races, a mountain festival, a Cooper test, a kids race), and on
// 2026-11-08 a night marathon (48 only) and four Bieg Niepodległości races (57
// only). Reading just /1/ and /2/ missed every one of them.
//
// Running and NW disciplines only, ids from the archive's discipline filter
// (events/archive.html). 14 and 65 were empty on 2026-11-08 and cost one request
// each. Left out on purpose: 11 inne (strength classes, sauna evenings), 7 bieg na
// orientację, 86 Kids Cup (a series that includes cycling), 40/60 timing-company
// tags (any sport), the dog races (90/91) and every non-running sport. An event listed under several disciplines
// is fetched once (dedup by eventId below). The slug after the id is ignored by
// the portal; it is kept readable.
export const CATEGORY_URLS = [
  { url: `${BASE_URL}/1/bieg.html`, type: 'running' },
  { url: `${BASE_URL}/2/nordic-walking.html`, type: 'nordic' },
  { url: `${BASE_URL}/14/bieg-sztafetowy.html`, type: 'running' },
  { url: `${BASE_URL}/19/biegi-dla-dzieci.html`, type: 'running' },
  { url: `${BASE_URL}/23/bieg-ekstremalny.html`, type: 'running' },
  { url: `${BASE_URL}/28/rajd-nordic-walking.html`, type: 'nordic' },
  { url: `${BASE_URL}/32/biegi-ocr.html`, type: 'running' },
  { url: `${BASE_URL}/37/tropem-wilczym.html`, type: 'running' },
  { url: `${BASE_URL}/48/bieg-przelajowy.html`, type: 'running' },
  { url: `${BASE_URL}/52/ultra.html`, type: 'running' },
  { url: `${BASE_URL}/57/bieg-niepodleglosci.html`, type: 'running' },
  { url: `${BASE_URL}/62/bieg-gorski.html`, type: 'running' },
  { url: `${BASE_URL}/64/bieg-z-przeszkodami.html`, type: 'running' },
  { url: `${BASE_URL}/65/backyard-ultra.html`, type: 'running' },
  { url: `${BASE_URL}/71/bieg-na-czas.html`, type: 'running' },
]

// Known scraper source domains — if the event links to one of these, save the link
// but don't try to extract further data (the other scraper will handle it)
const KNOWN_SOURCE_DOMAINS = [
  'maratonypolskie.pl',
  'datasport.pl',
  'liveds.datasport.pl',
  'biegiwpolsce.pl', // no longer scraped (dropped 2026-11-04), but still never fetched: it refuses automated clients
  'dostartu.pl',
  'pomiarczasuatelier.pl',
  'timekeeper.pl',
  'competitions.timekeeper.pl',
]

function isKnownSourceUrl(url) {
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, '')
    return KNOWN_SOURCE_DOMAINS.some(d => hostname === d || hostname.endsWith(`.${d}`))
  } catch {
    return false
  }
}

// Distances an organizer wrote into the description instead of the price list.
//
// The Cennik table is the structured answer and stays authoritative; this reads the
// prose only when that table yields nothing, which is the state of every event
// announced before registration opens. It is deliberately anchored rather than
// greedy: a description states the course as well as the races, and "2 km asfaltu",
// "300 m przewyższenia" and "dwie pętle – 2 km oraz 3 km" are not races. So a figure
// counts only when a race word introduces it, and only the first figure after that
// word is taken — everything further along the sentence describes it.
//
// Kilometres, and a metres figure only in a narrow shape. Kids races are published
// in metres ("100, 300, 500 metrów"), and those belong in is_kids, not in the
// distance list. But Tropem Wilczym Zabrze (16402, 2026-12-14) states its only
// race as "nasz dystans biegowy wynosi 1963 metry" and published with no distance.
// So a metres figure counts only when it is the FIRST number after the race word
// (a list of kids distances starts with a short one), is at least METRES_MIN, is
// not a climb, and no kids word sits between the race word and it.
const RACE_WORD = /\b(bieg\w*|marsz\w*|dystans\w*|p[oó][lł]maraton\w*|maraton\w*|ultra\w*)/gi
// How far past the race word the figure may sit. A longer reach starts crossing into
// the next item of a numbered programme.
const FIGURE_REACH = 60
// One figure, or a list of them sharing a unit: "3 lub 6 km", "17,5 KM".
const FIGURE = /(\d+(?:[.,]\d+)?(?:\s*(?:lub|i|oraz|\/|,)\s*\d+(?:[.,]\d+)?)*)\s*km\b/i
// A kids race, not a mention of children. "biegi dla dzieci" and "biegi malucha"
// are races; "obok rodziców z dziećmi" is the crowd.
const KIDS_RACE = /(bieg\w*|marsz\w*)[^.]{0,30}?(dzieci|maluch\w*|junior\w*|m[lł]odzie[zż]\w*)/i
// The first number of the window, when metres follow it directly.
const FIRST_NUMBER = /\d+(?:[.,]\d+)?/
const METRES_AFTER = /^\s*(?:m|metr\w*)\b(?!\s*(?:przewy|podbieg|wznies|n\.?\s*p\.?\s*m))/i
const METRES_MIN = 1000
const KIDS_WORD = /dzieci|dzieck|maluch|junior|m[lł]odzie[zż]|przedszkol/i

function metresFigure(window) {
  const first = window.match(FIRST_NUMBER)
  if (!first || /[.,]/.test(first[0])) return null
  const rest = window.slice(first.index + first[0].length)
  if (!METRES_AFTER.test(rest)) return null
  if (KIDS_WORD.test(window.slice(0, first.index))) return null
  const m = parseInt(first[0], 10)
  if (!(m >= METRES_MIN && m < 100000)) return null
  return { index: first.index, label: `${m} m` }
}

// A kids-only event (its name says so) lists its races in metres, and nothing
// else: POSTAW NA SPORT! - biegi dla dzieci i młodzieży 2027 (16424: 100, 250,
// 400, 800 m) and ONE TERMINAL RUN HUTCHISON PORTS GDYNIA 2027 - KIDS (16429:
// 100, 200, 400, 600 m) published with no distance, because the rule above keeps
// kids metres out of an adult event's list. For a kids event they ARE the list.
// The figure is the first metres figure after a race word ("Bieg dziewcząt
// 9 lat (400 m)", "Bieg TURBO JEŻYKÓW … - 250 m"), never a climb.
const KIDS_REACH = 100
const KIDS_EVENT_NAME = /dzieci|dzieck|kids?(?![a-z])|m[lł]odzie[zż]|maluch|przedszkol/i
const KIDS_METRES = /(?<![\d.,])(\d{2,4})\s*(?:m|metr\w*)(?![a-ząćęłńóśźż])(?!\s*(?:przewy|podbieg|wznies|n\.?\s*p\.?\s*m))/i

// An adult race named or described next to the kids races ("Półmaraton Ziemi X
// i biegi dla dzieci", "Bieg główny na dystansie 10 kilometrów") is no
// kids-only event: its kids metres would stand in for the main race. Such a row
// stays empty and is read again.
const ADULT_RACE = /\d\s*km(?![a-ząćęłńóśźż])|kilometr|p[oó][lł]?maraton|maraton|\bultra|bieg\w*\s+g[lł][oó]wn/i

export function kidsDistancesFromDescription(text, name) {
  if (!KIDS_EVENT_NAME.test(name || '')) return []
  const prose = String(text || '').replace(/\s+/g, ' ')
  if (ADULT_RACE.test(name || '') || ADULT_RACE.test(prose)) return []
  const metres = new Set()
  const race = /\b(bieg\w*|marsz\w*|dystans\w*)/gi
  let anchor
  while ((anchor = race.exec(prose)) !== null) {
    // A kids programme line names the age group and birth years before the
    // figure ("Bieg SZYBKICH SOKOŁÓW dziewczęta – 12-13 lat (roczniki 2014-2015)
    // - 800 m"), so it reaches further; the first figure is still its own.
    const window = prose.slice(anchor.index + anchor[0].length, anchor.index + anchor[0].length + KIDS_REACH)
    const m = window.match(KIDS_METRES)
    if (!m) continue
    const v = parseInt(m[1], 10)
    // Below 2000: a kids race is shorter, and "rocznik 2017 M" is a year.
    if (v >= 30 && v < 2000) metres.add(v)
  }
  return [...metres].sort((a, b) => a - b).map(v => (v >= 1000 ? `${Number((v / 1000).toFixed(3))} km` : `${v} m`))
}

export function distancesFromDescription(text) {
  const prose = String(text || '').replace(/\s+/g, ' ')
  const distances = []
  const seen = new Set()

  RACE_WORD.lastIndex = 0
  let anchor
  while ((anchor = RACE_WORD.exec(prose)) !== null) {
    const window = prose.slice(anchor.index + anchor[0].length, anchor.index + anchor[0].length + FIGURE_REACH)
    const figure = window.match(FIGURE)
    const metres = metresFigure(window)
    if (metres && (!figure || metres.index < figure.index)) {
      if (!seen.has(metres.label)) {
        distances.push(metres.label)
        seen.add(metres.label)
      }
      continue
    }
    if (!figure) continue
    // Read the numbers back out rather than splitting on the separators: a comma is
    // both of them at once, and splitting turned "17,5 km" into a 17 and a 5.
    for (const part of figure[1].match(/\d+(?:[.,]\d+)?/g) || []) {
      const km = parseFloat(part.replace(',', '.'))
      if (!(km > 0 && km < 500)) continue
      const label = `${km} km`
      if (seen.has(label)) continue
      distances.push(label)
      seen.add(label)
    }
  }

  return { distances, isKids: KIDS_RACE.test(prose) }
}

// Is this entry worth a detail fetch?
//
// A known source_id is not a finished row. elektronicznezapisy publishes the event
// page as soon as the organizer announces a date and opens the Cennik later, so a
// row first scraped in that window has no distances and no prices. Skipping every
// known id meant the page was never read again and those fields stayed empty for
// good: 16096 (VII Ultras Oliwski, 2027-09-18) lists its three distances in the
// description today and would never have been re-read.
//
// knownRows comes from the raw table and is empty unless the source declares
// knownColumns, so a known id with no stored row keeps the old skip rather than
// re-fetching blind. A past race is left alone — its Cennik is not going to open.
export function needsDetail(entry, knownIds, knownRows, today) {
  if (!knownIds.has(entry.eventId)) return true
  const known = knownRows.get(entry.eventId)
  if (!known) return false
  // A row with distances but no price is re-read too: 35. Żukowski Przełaj Kids
  // (16403, 16333) had its distances read before the fee tiers were published,
  // and stayed without a price (2026-12-14). A free race stores 0, not null.
  // So is a row with no regulamin: XV Bieg Tropem Wilczym Jędrzejów (16488) got
  // its PDF an hour after the first scrape (2026-12-31). The API fills
  // regulamin_url and leaves regulamin_urls empty, so either one counts.
  const noRegulamin = !known.regulamin_urls?.length && !known.regulamin_url
  return (!known.distances || known.price_from == null || noRegulamin) && String(known.date) >= today
}

export async function fetchDetailPage(eventId) {
  try {
    const url = `${BASE_URL}/event/${eventId}/strona.html`
    const res = await fetch(url, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    const html = await res.text()
    const $ = cheerio.load(html)

    // Name from <h1>
    const name = $('h1').first().text().trim()

    // City: try multiple patterns
    let location = null

    // Pattern 1: <a href="/m/city">City</a>
    const cityLink = $('a[href^="/m/"]').first()
    if (cityLink.length) {
      location = cityLink.text().trim()
    }

    // Pattern 2: "Miejsce: <strong>City</strong>" in list-group-item
    if (!location) {
      $('li.list-group-item').each((_, el) => {
        const text = $(el).text().trim()
        const match = text.match(/Miejsce:\s*(.+)/i)
        if (match && !location) {
          location = match[1].trim()
        }
      })
    }

    // Date and registration deadline from list items
    let date = null
    let deadline = null
    let opening = null
    let closing = null
    const STAMP = '(\\d{4})[.\\-](\\d{2})[.\\-](\\d{2})(?:\\s+(\\d{1,2}:\\d{2}))?'
    $('li.list-group-item').each((_, el) => {
      const text = $(el).text().trim()
      const startMatch = text.match(/Początek imprezy:\s*(\d{4})[.\-](\d{2})[.\-](\d{2})/)
      if (startMatch && !date) {
        date = `${startMatch[1]}-${startMatch[2]}-${startMatch[3]}`
      }
      const openMatch = text.match(new RegExp(`Otwarcie rejestracji:\\s*${STAMP}`))
      if (openMatch && !opening) opening = openMatch.slice(1).join(' ')
      const deadlineMatch = text.match(new RegExp(`Zamknięcie rejestracji:\\s*${STAMP}`))
      if (deadlineMatch && !deadline) {
        deadline = `${deadlineMatch[1]}-${deadlineMatch[2]}-${deadlineMatch[3]}`
        closing = deadlineMatch.slice(1).join(' ')
      }
    })
    // A "zapisy niebawem" placeholder (registration not configured yet) shows
    // its creation timestamp as both opening and closing: 15282, Goń Zajączka
    // III Bieg Charytatywny (2027-04-10), read 2026.04.13 09:40 for both on
    // 2026-11-11. That is no deadline.
    if (opening && closing && opening === closing) deadline = null
    // Fallback: any YYYY.MM.DD / YYYY-MM-DD in body
    if (!date) {
      const bodyText = $('body').text()
      const dateMatch = bodyText.match(/(\d{4})[.\-](\d{2})[.\-](\d{2})/)
      if (dateMatch) date = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`
    }

    // Distances and prices from Cennik / Opłaty startowe section.
    // Iterates rows: first td = category name (distances + kids), second td = price.
    const distances = []
    const seen = new Set()
    const prices = []
    let isKids = false
    // Metres in a category name ("50m - rocznik 2018 i młodsi"), used only for a
    // kids-only event (kidsDistancesFromDescription): 16322 Promar – Run 5 Bieg
    // Zawierciański - biegi dla dzieci lists 50, 100 and 200 m only there.
    const cennikMetres = []
    $('li.list-group-item-info').each((_, header) => {
      const headerText = $(header).text().trim()
      if (headerText !== 'Cennik' && headerText !== 'Opłaty startowe') return
      const cennikList = $(header).closest('ul.list-group')
      cennikList.find('tr').each((_, tr) => {
        const cells = $(tr).find('td')
        if (cells.length < 2) return
        const name = $(cells[0]).text().trim()
        const priceText = $(cells[1]).text().trim()

        // Distances from category name
        const kmMatch = name.match(/(\d+[.,]?\d*)\s*km/i)
        if (kmMatch) {
          const km = parseFloat(kmMatch[1].replace(',', '.'))
          const label = `${km} km`
          if (km > 0 && km < 500 && !seen.has(label)) {
            distances.push(label)
            seen.add(label)
          }
        }
        if (/półmaraton|polmaraton/i.test(name) && !seen.has('21.1 km')) {
          distances.push('21.1 km')
          seen.add('21.1 km')
        }
        const hourMatch = name.match(/(\d{1,2})\s*[hH]\b/)
        if (hourMatch) {
          const label = `${parseInt(hourMatch[1])}h`
          if (!seen.has(label)) { distances.push(label); seen.add(label) }
        }

        const metresMatch = name.match(KIDS_METRES)
        if (metresMatch && metresMatch.index <= 3) cennikMetres.push(`${metresMatch[1]} m`)

        // Kids detection from category name
        if (/dzieci|junior|maluch|młodzież|mlodzież/i.test(name)) isKids = true

        // Price from second cell
        const priceMatch = priceText.match(/(\d+(?:[.,]\d+)?)\s*PLN/i)
        if (priceMatch) prices.push(parseFloat(priceMatch[1].replace(',', '.')))
      })
    })

    // Description — the event's own text, and the only place a distance appears
    // before the organizer opens the price list.
    const contentDiv = $('div[style*="padding:10px"]').first()

    // Cennik yielded nothing: read the description instead. Only in that branch —
    // a price table that names its races has already answered, and the prose of the
    // same event tends to round ("półmaraton na dystansie około 21 km" against the
    // Cennik's 21.1).
    if (distances.length === 0 && contentDiv.length) {
      const fromProse = distancesFromDescription(contentDiv.text())
      distances.push(...fromProse.distances)
      if (fromProse.isKids) isKids = true
    }
    if (distances.length === 0) {
      const text = [contentDiv.length ? contentDiv.text() : '', ...cennikMetres.map(m => `bieg ${m}`)].join(' ')
      distances.push(...kidsDistancesFromDescription(text, name))
    }

    // Regulamin — event-specific PDFs (not portal regulamin)
    const regulaminUrls = []
    $('li.list-group-item-info').each((_, header) => {
      if (!$(header).text().trim().match(/^Regulamin$/)) return
      const regList = $(header).closest('ul.list-group')
      regList.find('a[href*="download/"]').each((_, a) => {
        const href = $(a).attr('href')
        if (href) {
          regulaminUrls.push(href.startsWith('http') ? href : `${BASE_URL}/${href}`)
        }
      })
    })

    // External links from description content — look for links to known sources
    // or event's own website
    let externalWebsite = null
    if (contentDiv.length) {
      contentDiv.find('a[href^="http"]').each((_, a) => {
        const href = $(a).attr('href')
        if (!href || externalWebsite) return
        // Skip social media, tracking pixels, etc.
        if (/facebook\.com|twitter\.com|instagram\.com|tpay\.com|fasttony\.com/i.test(href)) return
        externalWebsite = href
      })
    }

    return {
      name: name || null,
      location,
      date,
      distances: distances.join(', '),
      regulaminUrls,
      externalWebsite,
      price_from: prices.length ? Math.round(Math.min(...prices)) : null,
      price_to: prices.length ? Math.round(Math.max(...prices)) : null,
      registration_deadline: deadline,
      is_kids: isKids,
    }
  } catch (err) {
    console.error(`[elektronicznezapisy] Detail fetch failed for event ${eventId}:`, err.message)
    return null
  }
}

async function fetchSignupPageLinks(eventId) {
  try {
    const url = `${BASE_URL}/event/${eventId}/signup.html`
    const res = await fetch(url, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    const html = await res.text()
    const $ = cheerio.load(html)

    // Find external links in signup page content
    let externalLink = null
    $('a[href^="http"]').each((_, a) => {
      const href = $(a).attr('href')
      if (!href || externalLink) return
      if (/elektronicznezapisy|google|facebook|twitter|instagram|tpay|fasttony|recaptcha|pixel|googleapis|gtm|cloudflare|jquery/i.test(href)) return
      externalLink = href
    })

    return externalLink
  } catch {
    return null
  }
}


async function scrape({ knownIds = new Set(), knownRows = new Map(), today, pauseMs = 1100 } = {}) {
  const asOf = today || new Date().toISOString().slice(0, 10)
  // Step 1: collect event IDs + basic data from listing pages
  const eventEntries = []

  for (const [i, category] of CATEGORY_URLS.entries()) {
    // Fifteen listings now, so they get the same pause as the detail pages.
    if (i > 0 && pauseMs) await new Promise(r => setTimeout(r, pauseMs))
    try {
      const res = await fetch(category.url, {
        headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
      })
      const html = await res.text()
      const $ = cheerio.load(html)

      $('tr').each((_, el) => {
        const cells = $(el).find('td')
        if (cells.length < 4) return

        const nameCell = $(cells[1])
        const href = nameCell.find('a').first().attr('href')

        const dateText = $(cells[2]).text().trim()
        const dateMatch = dateText.match(/(\d{4}-\d{2}-\d{2})/)
        const date = dateMatch ? dateMatch[1] : null

        if (!href || !date) return

        const idMatch = href.match(/event\/(\d+)/)
        if (!idMatch) return

        const signupLink = $(el).find('a[href*="signup"]').attr('href')

        eventEntries.push({
          eventId: idMatch[1],
          date,
          signupLink,
          categoryUrl: category.url,
        })
      })
    } catch (err) {
      console.error(`[elektronicznezapisy] Listing scrape failed for ${category.url}:`, err.message)
    }
  }

  // Dedup by eventId — same event can appear in multiple category pages
  const seenIds = new Set()
  const uniqueEntries = eventEntries.filter(e => {
    if (seenIds.has(e.eventId)) return false
    seenIds.add(e.eventId)
    return true
  })
  const newEntries = uniqueEntries.filter(e => needsDetail(e, knownIds, knownRows, asOf))
  const recheck = newEntries.filter(e => knownIds.has(e.eventId)).length
  console.log(`[elektronicznezapisy] Found ${eventEntries.length} events (${eventEntries.length - uniqueEntries.length} cross-category dupes), ${newEntries.length - recheck} new, ${recheck} re-checked for missing distances, price or regulamin (skipping ${uniqueEntries.length - newEntries.length} known)`)

  // Step 2: fetch detail pages only for new events
  const results = []

  for (const entry of newEntries) {
    const detail = await fetchDetailPage(entry.eventId)

    if (detail && detail.name) {
      // If detail page is sparse, check signup page for external registration link
      let signupExternalLink = null
      if (!detail.distances) {
        signupExternalLink = await fetchSignupPageLinks(entry.eventId)
        if (signupExternalLink) {
          console.log(`[elektronicznezapisy] Signup page redirect: ${entry.eventId} → ${signupExternalLink}`)
          await new Promise(r => setTimeout(r, 1100))
        }
      }

      const externalWebsite = detail.externalWebsite || signupExternalLink || null

      // If description links to a known source, save the link but skip further processing
      const knownSourceLink = externalWebsite && isKnownSourceUrl(externalWebsite)
        ? externalWebsite
        : null

      // Enrich from dostartu-like API if external link is a dostartu-compatible platform.
      // This covers cases where externalWebsite is dostartu but registration_url is EZ —
      // index.js-level enrichment won't see the dostartu URL in those cases.
      let apiData = {}
      if (externalWebsite && isDostartuLikeUrl(externalWebsite)) {
        const enriched = await enrichFromUrl({ registration_url: externalWebsite, name: detail.name })
        apiData = enriched
        console.log(`[elektronicznezapisy] API-enriched ${entry.eventId}: distances=${apiData.distances}, price_from=${apiData.price_from}, deadline=${apiData.registration_deadline}`)
        await new Promise(r => setTimeout(r, 500))
      }

      results.push({
        name: detail.name,
        date: detail.date || entry.date,
        location: apiData.location || detail.location || '',
        lat: apiData.lat ?? null,
        lng: apiData.lng ?? null,
        distances: apiData.distances || detail.distances || '',
        registration_url: signupExternalLink || (entry.signupLink
          ? `${BASE_URL}/${entry.signupLink}`
          : `${BASE_URL}/event/${entry.eventId}/strona.html`),
        regulamin_urls: detail.regulaminUrls || [],
        regulamin_url: apiData.regulamin_url || null,
        external_website: externalWebsite,
        known_source_link: knownSourceLink,
        price_from: detail.price_from ?? apiData.price_from,
        price_to: detail.price_to ?? apiData.price_to,
        registration_deadline: detail.registration_deadline || apiData.registration_deadline,
        website: apiData.website || null,
        is_kids: detail.is_kids || apiData.is_kids || false,
        source: 'elektronicznezapisy',
        source_url: `${BASE_URL}/event/${entry.eventId}/strona.html`,
        source_id: entry.eventId,
      })
    }

    console.log(`[elektronicznezapisy] Detail pages: ${results.length}/${newEntries.length} — ${detail?.name || entry.eventId}`)

    // Rate limit: 1 req/sec
    await new Promise(r => setTimeout(r, 1100))
  }

  console.log(`[elektronicznezapisy] Scraped ${results.length} events with details`)
  return results
}

export { scrape }
