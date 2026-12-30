import * as cheerio from 'cheerio'

const BASE_URL = 'https://liveds.datasport.pl'
const LIST_URL = `${BASE_URL}/lista.html`

// The number a race category name carries: kilometres ("Bieg 10km", "Bieg 5 km")
// or a duration ("Bieg 4h", "Bieg 6H"). Digits only, so it holds whatever the
// Polish letters around them look like.
function readDistanceDigits(text, distances) {
  // Extract km from heading like "Bieg 10km", "Bieg 5 km", "Półmaraton".
  //
  // A multiplier in front of the number means a relay leg, not the race:
  // "Sztafeta 4x5km" is four legs of five, and reading 5 km there publishes a
  // fifth of the distance. The stats JSON lists results categories, where relay
  // and age-group names turn up that the <h4> headings never carried, so a
  // number preceded by a multiplier is not read at all.
  const kmMatch = text.match(/(?<![\dx×]\s*)(\d+[.,]?\d*)\s*km/i)
  if (kmMatch) {
    const km = parseFloat(kmMatch[1].replace(',', '.'))
    const label = `${km} km`
    if (km > 0 && km < 500 && !distances.includes(label)) distances.push(label)
  }
  // Metres as a whole word ("Bieg 1963 m"), never "min" or "mm". XIV EDYCJA
  // BIEGU TROPEM WILCZYM (12970) names its races in metres only. Same relay guard.
  // Lowercase only: a capital M after a birth year means men ("Dzieci 2016 M").
  if (!kmMatch) {
    const mMatch = text.match(/(?<![\dx×]\s*)\b(\d{2,5})\s*m\b/)
    if (mMatch) {
      const m = parseInt(mMatch[1])
      const label = m >= 1000 ? `${Number((m / 1000).toFixed(4))} km` : `${m} m`
      if (m > 0 && !distances.includes(label)) distances.push(label)
    }
  }
  // Time-based durations (e.g., "Bieg 4h", "Bieg 6H")
  const hourMatch = text.match(/\b(\d{1,2})\s*[hH]\b/)
  if (hourMatch) {
    const hours = parseInt(hourMatch[1])
    const label = `${hours}h`
    if (hours > 0 && hours <= 48 && !distances.includes(label)) distances.push(label)
  }
}

// A heading, where a distance may also be spelled out as a word.
function readDistanceHeading(text, distances) {
  readDistanceDigits(text, distances)
  // Named distances
  if (/półmaraton|polmaraton/i.test(text) && !distances.some(d => d.includes('21'))) {
    distances.push('21.1 km')
  }
  if (/\bmaraton\b/i.test(text) && !/pół|pol/i.test(text) && !distances.some(d => d.includes('42'))) {
    distances.push('42.2 km')
  }
}

// Race categories as the stats page reads them. The JSON is UTF-8, unlike the
// windows-1250 event pages, so the default fetch decoding is the right one.
async function fetchStatsDistances(eventId) {
  try {
    const res = await fetch(`${BASE_URL}/statcont/statystyki${eventId}.json`, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    if (!res.ok) return []

    const data = await res.json()
    const all = data && data.distances && data.distances.all
    return Array.isArray(all) ? all.map(d => d && d.name).filter(Boolean) : []
  } catch (err) {
    return []
  }
}

// A children's category: "bieg małego patrioty", "młodzież", "dzieci".
// Not a bare "mał": "Mała Pętla Izerska" is a 10 km race.
const KIDS_CATEGORY = /dzieci|małego|małych|młodego|młodych|młodzie|\bkids?\b|junior/i

// "5 - 7 lat (roczniki 2020 - 2022)" is a children's category, "Bieg 5 km
// (roczniki 2008 i starsi)" is not: the oldest year named is at most 15 years
// before the race.
function isKidsHeading(text, raceDate) {
  if (KIDS_CATEGORY.test(text)) return true
  const years = /roczni/i.test(text) ? (text.match(/\b(?:19|20)\d\d\b/g) || []).map(Number) : []
  return Boolean(raceDate && years.length) && Math.min(...years) >= Number(raceDate.slice(0, 4)) - 15
}

// Entry fees and the registration deadline from the tables under the headings.
//
// A row is "od dnia | do dnia | 90.00 PLN", or "100 | 89.00 PLN" when the tiers
// are sold by number of entries. Only the first table under a heading is read:
// the later ones are for some entrants only (a resident card, "65 lat"), as is a
// cell that says more than the amount ("60.00 PLN (Dla roczników: 2009 - 2018)"),
// unless its birth years take in every adult (coversAdults).
// A children's fee counts only when the event has no other, and a free start
// beside a paid one does not make the race free.
//
// The deadline is the last tier end, and none when a tier ends after the race:
// then the page does not say when signup closes.
// "Dla roczników: 1900 - 2010" on a 2027 race is everybody who may start, so its
// fee is the fee of the race. "1900 - 1967" is a senior discount and
// "2007 - 2012" a youth one: neither takes in both a 20- and a 60-year-old.
function coversAdults(from, to, raceDate) {
  if (!raceDate) return false
  const year = Number(raceDate.slice(0, 4))
  return Number(from) <= year - 60 && Number(to) >= year - 20
}

function readFee(cell, raceDate) {
  const fee = cell.match(/^(\d+(?:[.,]\d+)?)\s*PLN(?:\s*\(Dla roczników:\s*(\d{4})\s*-\s*(\d{4})\))?$/i)
  if (!fee || (fee[2] && !coversAdults(fee[2], fee[3], raceDate))) return null
  return parseFloat(fee[1].replace(',', '.'))
}

function readPriceTiers($, section, raceDate) {
  const adult = []
  const kids = []
  let deadline = null
  let afterRace = false
  let isKids = false
  let tableRead = false

  section.find('h4, table').each((_, el) => {
    if (el.tagName === 'h4') {
      isKids = isKidsHeading($(el).text(), raceDate)
      tableRead = false
      return
    }
    if (tableRead) return
    tableRead = true
    $(el).find('tr').each((_, tr) => {
      const cells = $(tr).find('td').map((_, td) => $(td).text().trim()).get()
      const fee = readFee(cells[cells.length - 1] || '', raceDate)
      if (fee !== null) (isKids ? kids : adult).push(fee)

      const end = cells.length === 3 && /^\d{4}-\d{2}-\d{2}$/.test(cells[1]) ? cells[1] : null
      if (end && raceDate && end > raceDate) afterRace = true
      if (end && (!deadline || end > deadline)) deadline = end
    })
  })
  const hasTiers = Boolean(deadline || adult.length || kids.length)
  if (afterRace) deadline = null

  const all = adult.length ? adult : kids
  const paid = all.filter(fee => fee > 0)
  const fees = paid.length ? paid : all
  return {
    hasTiers,
    priceFrom: fees.length ? Math.min(...fees) : null,
    priceTo: fees.length ? Math.max(...fees) : null,
    registrationDeadline: deadline,
  }
}

async function fetchDetailPage(eventId, raceDate = null) {
  try {
    const url = `${BASE_URL}/zawody_files/zawody${eventId}.html`
    const res = await fetch(url, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    if (!res.ok) return null

    const buffer = await res.arrayBuffer()
    const html = new TextDecoder('windows-1250').decode(buffer)
    const $ = cheerio.load(html)

    // Extract distances from <h4> race category headings in the section after #features.
    // Structure: <section id="features">...</section> <section>...<h4>Bieg 10km</h4>...
    // These headings contain the actual race names with distances — no junk.
    const distances = []
    const featuresSection = $('section#features')
    const categorySection = featuresSection.next('section')
    const headings = categorySection.length ? categorySection.find('h4') : $('h4')

    headings.each((_, el) => readDistanceHeading($(el).text().trim(), distances))

    // Newer "Panel zapisów" pages carry no category headings at all: the
    // #features section holds generic cards only (results, signup, group signup,
    // list, stats). The categories are still published, but only in the JSON the
    // stats page fetches client-side. 25 BIEG MARATOŃCZYKA (12775, 2026-12-20)
    // is such a page — zero <h4>, while statystyki12775.json lists "Bieg 10km".
    //
    // Only the digits are read there. datasport mangles Polish letters in those
    // names — event 12557's "XI PÓŁMARATON PIASTOWSKI" arrives as "PӣMARATON",
    // which still matches /maraton/ but no longer matches /pół/, so the word
    // branch would publish 42.2 km for a half marathon. No distance beats a
    // wrong one.
    if (distances.length === 0) {
      const names = await fetchStatsDistances(eventId)
      for (const name of names) readDistanceDigits(name, distances)
    }

    // Regulamin PDF URL
    const regulaminLink = $(`a[href*="regulaminy/regulamin_${eventId}.pdf"]`).attr('href') || null

    return {
      distances: distances.join(', '),
      regulaminUrl: regulaminLink,
      ...readPriceTiers($, categorySection, raceDate),
    }
  } catch (err) {
    return null
  }
}

// Should this listing entry have its detail page read?
//
// A known source_id is not a finished row. The rows scraped from a "Panel
// zapisów" page before the stats JSON was read have no distances, and skipping
// every known id meant the page was never opened again, so they stayed empty for
// good — 25 BIEG MARATOŃCZYKA (12775, 2026-12-20) among them. The regulamin has
// the same problem: organizers list the distances months before they upload the
// rules, so 47. Półmaraton Wiązowski (12859, 2027-02-28) was skipped as complete
// and its rules would never have been seen. The fee and the deadline come from
// the same page. A stored future row missing any of them is read again; a past
// race is left alone.
//
// knownRows comes from the raw table and is empty unless the source declares
// knownColumns, so a known id with no stored row keeps the old skip rather than
// re-fetching blind.
function needsDetail(entry, knownIds, knownRows, today) {
  if (!knownIds.has(entry.sourceId)) return true
  const known = knownRows.get(entry.sourceId)
  if (!known) return false
  // A fee of 0 is a free race, so only an absent one counts as missing.
  const incomplete = !known.distances || !known.regulamin_url
    || known.price_from == null || !known.registration_deadline
  return incomplete && String(known.date) >= today
}

// Should this entry be written at all?
//
// fetchDetailPage returns null for ANY failure, and a re-scrape is authoritative
// for its own record, so a row emitted from a null detail overwrites the stored
// regulamin URL with null. The re-check set is exactly the rows waiting for
// distances, and 18 of the 30 there today already carry a regulamin PDF, so one
// bad minute at the source would erase it. A known row whose detail page could
// not be read is left exactly as it is; a new row is still worth recording from
// the listing alone, since there is nothing there to lose.
//
// This covers an unreadable page only. A page that reads but shows no regulamin
// anchor is handled by keepStoredRegulamin below.
function shouldEmitRow(detail, isKnown) {
  return detail !== null || !isKnown
}

// The regulamin URL to store for an entry that is being read again.
//
// A detail page that parses is not proof that the regulamin is gone: the anchor
// can be absent for a run while the document is still published, and runPipeline
// writes the whole mapped field set on an existing row, so a null here deletes a
// stored PDF from the raw table. scraper_all is safe — the merge refuses to let
// an incoming null win — but the raw table is where the next re-check reads
// from. A fresh URL replaces the stored one; an absent one leaves it standing.
function keepStoredRegulamin(fresh, known) {
  return fresh || (known && known.regulamin_url) || null
}

// The fee and deadline to store for an entry that is being read again: what the
// page says now, or the stored values when it shows no fee table at all. They
// are taken as one set, because a table that is there and gives no deadline
// (its last tier ends after the race) means the stored one no longer holds.
function keepStoredTiers(detail, known) {
  if (known && !detail?.hasTiers) {
    return {
      price_from: known.price_from ?? null,
      price_to: known.price_to ?? null,
      registration_deadline: known.registration_deadline ?? null,
    }
  }
  return {
    price_from: detail?.priceFrom ?? null,
    price_to: detail?.priceTo ?? null,
    registration_deadline: detail?.registrationDeadline ?? null,
  }
}

async function scrape({ knownIds = new Set(), knownRows = new Map(), today } = {}) {
  const results = []
  const asOf = today || new Date().toISOString().split('T')[0]

  try {
    const res = await fetch(LIST_URL, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    const buffer = await res.arrayBuffer()
    const html = new TextDecoder('windows-1250').decode(buffer)
    const $ = cheerio.load(html)

    const entries = []

    $('.event-list-box').each((_, el) => {
      const box = $(el)
      const nameLink = box.find('h5 a').first()
      const name = nameLink.text().trim()
      const href = nameLink.attr('href')

      const allText = box.text()
      const dateMatch = allText.match(/(\d{4}-\d{2}-\d{2})/)
      const date = dateMatch ? dateMatch[1] : null

      const location = box.find('li').first().text().trim()

      if (!name || !date) return

      const idMatch = href ? href.match(/zawody(\d+)/) : null
      const sourceId = idMatch ? idMatch[1] : `${name}-${date}`

      entries.push({
        name, date, location, sourceId,
        href: href ? (href.startsWith('http') ? href : `${BASE_URL}/${href}`) : null,
      })
    })

    const newEntries = entries.filter(e => needsDetail(e, knownIds, knownRows, asOf))
    const recheckCount = newEntries.filter(e => knownIds.has(e.sourceId)).length
    console.log(`[datasport] Found ${entries.length} events, ${newEntries.length - recheckCount} new, ${recheckCount} re-checked (skipping ${entries.length - newEntries.length} known)`)

    // Fetch detail pages only for new and re-checked events
    for (let i = 0; i < newEntries.length; i++) {
      const entry = newEntries[i]
      const known = knownRows.get(entry.sourceId)
      let distances = ''

      let regulaminUrl = null
      const detail = await fetchDetailPage(entry.sourceId, entry.date)
      if (!shouldEmitRow(detail, knownIds.has(entry.sourceId))) {
        console.log(`[datasport] ${entry.sourceId}: detail page unreadable, keeping stored values`)
        await new Promise(r => setTimeout(r, 1100))
        continue
      }
      if (detail) {
        distances = detail.distances
        regulaminUrl = detail.regulaminUrl
      }

      // The exact URL datasport's own "Zapisz się na zawody" button uses on the
      // public event page. Goes through liveds.datasport.pl's anti-bot queue,
      // then to the per-race signup form (which itself enforces login).
      //
      // VERIFIED:
      //   1. scraped the public event page on 6 different competition IDs —
      //      same /queue/?redirect_url=… pattern every time
      //   2. user manually clicked through six concrete URLs and confirmed each
      //      lands on the right race's signup form (post-login)
      //
      // Two seemingly-cleaner alternatives both fail:
      //   online.datasport.pl/zapisy/portal/baza/wizardnew/?zawody=<id>  → 302 to login.php (race id stripped)
      //   online.datasport.pl/zapisy/portal/form/?zawody=<id>&co=form    → 302 to zaloguj.php (race id stripped)
      // The /queue/?redirect_url=… wrapper keeps the race id in a query param
      // that survives the auth round-trip.
      const formUrl = encodeURIComponent(`https://online.datasport.pl/zapisy/portal/form/?zawody=${entry.sourceId}&co=form`)
      const registrationUrl = `${BASE_URL}/queue/?redirect_url=${formUrl}`

      results.push({
        name: entry.name,
        date: entry.date,
        location: entry.location,
        distances,
        registration_url: registrationUrl,
        regulamin_url: keepStoredRegulamin(regulaminUrl, known),
        ...keepStoredTiers(detail, known),
        source: 'datasport',
        source_url: `${BASE_URL}/zawody_files/zawody${entry.sourceId}.html`,
        source_id: entry.sourceId,
      })

      // Rate limit
      await new Promise(r => setTimeout(r, 1100))

      if ((i + 1) % 50 === 0) {
        console.log(`[datasport] Detail pages: ${i + 1}/${newEntries.length}`)
      }
    }

    console.log(`[datasport] Scraped ${results.length} events with details`)
  } catch (err) {
    console.error('[datasport] Scrape failed:', err.message)
  }

  return results
}

export { scrape, fetchDetailPage, needsDetail, shouldEmitRow, keepStoredRegulamin }
