import * as cheerio from 'cheerio'
import { pickRegulaminFromDom, scoreRegulaminCandidate } from '../../lib/pickRegulaminUrl.js'
import { looksNonRunningSport } from '../../lib/nonRunningSport.js'
import { looksMultisport } from '../../lib/multisportEvent.js'

const BASE_URL = 'https://www.zmierzymyczas.pl'

// zmierzymyczas's "Miejsce" cell is a free-text venue string, not a city: the town
// is usually followed by the venue/street ("Krasiejów, Park Nauki i Rozrywki ul. 1
// Maja 10", "Prószków (Stadion Miejski, ul. Sportowa 3)"). Geocoding and the public
// kalendarz both want the bare town, so peel the qualifier off — but ONLY when the
// leading segment is unambiguously a bare place name. Plenty of rows put the venue
// FIRST ("Przystań kajakowa „Amazonka”, Staniszcze Wielkie", "Park Szczodre, Stawowa
// 6"); truncating those would throw the town away, so they are left verbatim for the
// geocoder/enricher to deal with.
// NOTE the \p{L} boundaries instead of \b: JS's \b is ASCII-only, so /\bprzystań\b/
// never matches ("ń" is not \w, so there is no word boundary after it) — which is
// exactly the case ("Przystań kajakowa „Amazonka”, Staniszcze Wielkie") where the
// venue comes first and truncating would discard the town.
const VENUE_WORDS = /(?<!\p{L})(stadion|park|hala|boisko|osrodek|ośrodek|osw|zamek|jezioro|zalew|staw|dolina|przystań|przystan|plaża|plaza|kopalnia|szkoła|szkola|klub|arena|strefa|centrum|amfiteatr|molo|rynek|ul\.|ulica|al\.|aleja|pl\.|plac)(?!\p{L})/iu

function looksLikeBareTown(segment) {
  if (!segment) return false
  if (/\d/.test(segment)) return false            // house numbers, "Dolina 3 Stawów"
  if (VENUE_WORDS.test(segment)) return false     // venue named before the town
  return segment.split(/\s+/).length <= 3         // "Staniszcze Wielkie" ok, prose not
}

function cityFromVenue(location) {
  if (!location) return null
  const clean = location.replace(/\s+/g, ' ').trim()
  if (!clean) return null
  // "Prószków (Stadion Miejski, ul. Sportowa 3)" / "Kup (obok boiska LZS Kup, ...)"
  const parened = clean.split('(')[0].trim()
  if (parened !== clean && looksLikeBareTown(parened)) return parened
  // "Krasiejów, Park Nauki i Rozrywki ul. 1 Maja 10"
  const comma = clean.split(',')[0].trim()
  if (comma !== clean && looksLikeBareTown(comma)) return comma
  // "Wrocław - Park Południowy" / "Zagwiździe – teren kompleksu ...". Spaces around
  // the dash are required so hyphenated towns (Jelcz-Laskowice, Kędzierzyn-Koźle)
  // are never split.
  const dashed = clean.split(/ [-–—] /)[0].trim()
  if (dashed !== clean && looksLikeBareTown(dashed)) return dashed
  return clean
}

async function fetchDetailPage(href) {
  try {
    const url = href.startsWith('http') ? href : `${BASE_URL}${href}`
    const res = await fetch(url, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    if (!res.ok) return null

    const html = await res.text()
    const $ = cheerio.load(html)

    // Regulamin PDF link — pattern: /images/regulaminy/*.pdf
    //
    // zmierzymyczas publishes SEVERAL documents per event under that same path:
    // the regulamin plus oświadczenie/zgoda consent forms, and sometimes a
    // course map. This used to keep the LAST match, and since the regulamin is
    // linked first and the consent forms after it, the consent form won every
    // time — 19 rows in scraper_all carried one as their regulamin, which then
    // fed the enricher a document with no fee, no deadline and no distances.
    // pickRegulaminUrl requires positive "regulamin" evidence instead of
    // relying on link order.
    const regulaminUrl = pickRegulaminFromDom($, {
      selector: 'a[href*="/images/regulaminy/"]',
      baseUrl: BASE_URL,
    })

    // Registration form link — pattern: /edit/{id}/{slug}.html
    let registrationUrl = null
    $('a[href*="/edit/"]').each((_, el) => {
      const h = $(el).attr('href')
      if (h) {
        registrationUrl = h.startsWith('http') ? h : `${BASE_URL}${h}`
      }
    })

    const fee = registrationUrl ? await fetchFormFee(registrationUrl) : null

    return { regulaminUrl, registrationUrl, fee }
  } catch (err) {
    return null
  }
}

// The fee is never on the event page. It lives only on the /edit/ registration
// form: one hidden rodz_cena_hid_<id> input per option, mirrored by a radio label
// ending "- 40 PLN". 2683 (Statuetka - cykl biegów KB Harcownik 2026) published
// with no price because this form was never read, and its "Zasady" PDF has no fee
// for the enricher to find either. 0 is a free race and is kept.
function parseFormFee(html) {
  const $ = cheerio.load(html)
  let amounts = $('input[name^="rodz_cena_hid_"]')
    .map((_, el) => parseFloat(String($(el).attr('value')).replace(',', '.')))
    .get()
    .filter(Number.isFinite)
  if (amounts.length === 0) {
    amounts = [...$.root().text().matchAll(/(\d+(?:[.,]\d+)?)\s*PLN/gi)]
      .map(m => parseFloat(m[1].replace(',', '.')))
  }
  if (amounts.length === 0) return null
  return { priceFrom: Math.min(...amounts), priceTo: Math.max(...amounts) }
}

async function fetchFormFee(url) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    if (!res.ok) return null
    return parseFormFee(await res.text())
  } catch (err) {
    return null
  }
}

// Is this listing entry's detail page worth fetching on this run?
//
// A known source_id is not a finished row. zmierzymyczas publishes the event page
// first and opens registration later — until then the page says "Zapisy zostaną
// otwarte <date> o <time>" and carries no /edit/ link at all, so the first scrape
// correctly stores registration_url null. Skipping every known id meant that page
// was never read again and the link that appeared hours later was never picked up:
// 12 future-dated rows sit at null today, one of them (2664, XIX ZIMNAR, 2027-01-10)
// with a live /edit/ link on the page right now.
//
// knownRows comes from the raw table. A known id with no row there (a source that
// does not declare knownColumns) keeps the old skip rather than re-fetching blind.
// A past race is left alone — its registration is not going to open.
function needsDetail(entry, knownIds, knownRows, today) {
  if (!knownIds.has(entry.sourceId)) return true
  const known = knownRows.get(entry.sourceId)
  if (!known) return false
  return !known.registration_url && String(known.date) >= today
}

// Should this entry be written at all?
//
// fetchDetailPage returns null for ANY failure — a timeout, a 502, a reset — and
// a re-scrape is authoritative for its own record, so a row emitted from a null
// detail overwrites the stored URLs with nulls. The re-check set is exactly the
// rows that already have a regulamin and are waiting for a registration link, so
// one bad minute at the source erased a good regulamin PDF. A known row whose
// detail page could not be read is left exactly as it is; a new row is still
// worth recording from the listing alone, since there is nothing there to lose.
function shouldEmitRow(detail, isKnown) {
  return detail !== null || !isKnown
}

// ── portal.zmierzymyczas.pl ─────────────────────────────────────────────────
//
// In late 2026 zmierzymyczas moved its 2027 editions to a new portal,
// https://portal.zmierzymyczas.pl, a React SPA. The old site still lists them,
// but its row links straight to the portal (absolute href, no /<id>/ path), so
// the listing parser above drops them. On 2026-12-14 the portal held 7 future
// races and 4 were in none of our tables: 8. Bieg Policz Się z Cukrzycą (Kamień
// Śląski), XVIII Półmaraton Komandosa (Warszawa), XI Setka Komandosa (Lubliniec)
// and 8 NOCNA DYCHA W BRZEGU.
//
// Same source, same table: it is the same organizer and timing company, so the
// merge priority (6) and the dedup history stay. Portal ids are UUIDs, written as
// "portal-<uuid>", so they can never meet the old site's numeric ids.
//
// Data: the SPA reads a public JSON API with no authentication,
//   https://portal-api.zmierzymyczas.pl/api/v1/events?page=N&pageSize=M
//     → { data[], total, page, pageSize, totalPages }, upcoming events only.
// Each listing record already carries everything the detail endpoint
// (/api/v1/events/<uuid>) returns that we read: distances with price tiers and
// package variants, documents, organizerInfo, registrationDeadline, city, and a
// voivodeship the detail does not even have (compared field by field on XXIV
// Maraton Komandosa, 2026-12-14). So one listing call per page is the whole
// scrape and no detail page is fetched. Every record is re-emitted whole on
// each run, so re-emitting a known one cannot null a field; knownIds is ignored.
//
// registration_url = source_url = https://portal.zmierzymyczas.pl/events/<slug>.
// Verified 2026-12-14, not guessed:
//   - the organizer's own old site links each portal race to exactly that URL
//     (www.zmierzymyczas.pl row for 8. Bieg Policz Się z Cukrzycą →
//     portal.zmierzymyczas.pl/events/8-bieg-policz-sie-z-cukrzyca-biegowe-swiatelko-do-nieba);
//   - the SPA bundle (assets/index-*.js) declares the route `path:"/events/:slug"`
//     and builds its links as `/events/${e.slug}`; `slug` is the API field;
//   - the API record's name and date match for all 7 races (e.g. xxiv-maraton-komandosa
//     = XXIV Maraton Komandosa 2027-11-27, xi-setka-komandosa = XI Setka Komandosa
//     2027-04-02, 8-nocna-dycha-w-brzegu = 8 NOCNA DYCHA W BRZEGU 2027-04-17).
// The SPA answers 200 for any path, so curl -sIL proves nothing about content.
// Ruled out: /events/:slug/register (the form; the event page carries the
// "Zapisz się" button and the information, and is what the old site links) and
// /series/<slug> (a season package, Wielki Szlem Komandosa, not one race).
// Verified 2026-12-14 by headless render (scripts/check-rendered-url.js) of six
// 2027 slugs: the title and h1 named each race, and a made-up slug rendered
// "Wydarzenie nie zostało znalezione". The owner clicked xxiv-maraton-komandosa.
const PORTAL_SITE = 'https://portal.zmierzymyczas.pl'
const PORTAL_API = 'https://portal-api.zmierzymyczas.pl/api/v1/events'
const PORTAL_PAGE_SIZE = 50
const PORTAL_MAX_PAGES = 10
const PORTAL_DELAY_MS = 1100
const USER_AGENT = 'leszy.run/1.0 (lukasz@leszy.run)'

// The portal's discipline vocabulary (from the SPA): running, ocr, cycling,
// triathlon, swimming, nordic_walking, multisport, other.
const RUNNING_DISCIPLINES = new Set(['running', 'ocr', 'nordic_walking'])

const warsawDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' })

function portalDisciplines(event) {
  const list = Array.isArray(event.disciplines) && event.disciplines.length
    ? event.disciplines
    : [event.discipline].filter(Boolean)
  return list
}

function isPortalRunningEvent(event) {
  const disciplines = portalDisciplines(event)
  if (disciplines.length && !disciplines.some(d => RUNNING_DISCIPLINES.has(d))) return false
  if (looksNonRunningSport(event.name)) return false
  if (looksMultisport({ name: event.name })) return false
  return true
}

function isPublicPortalEvent(event) {
  if (event.isTest || event.isHidden || event.isPrivate) return false
  if (event.visibility && event.visibility !== 'public') return false
  if (event.publicationStatus && event.publicationStatus !== 'published') return false
  return true
}

function num(v) {
  const n = parseFloat(String(v ?? '').replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

// "42.195" km → "42.195 km", "10.000" → "10 km", "400" m → "400 m".
function portalDistanceLabel(d) {
  const length = num(d.length)
  if (length === null || length <= 0) return null
  const unit = String(d.unit || 'km').toLowerCase() === 'm' ? 'm' : 'km'
  return `${Number(length.toFixed(4))} ${unit}`
}

function distanceKm(d) {
  const length = num(d.length)
  if (length === null) return null
  return String(d.unit || 'km').toLowerCase() === 'm' ? length / 1000 : length
}

// Entry prices per start. A distance's public pricing variants replace its base
// price when it has any (the SPA does the same); only the cheapest one counts,
// because the others are the same entry with merchandise on top (13.
// Ćwierćmaraton Komandosa: PODSTAWOWY 220/320 zł vs PREMIUM with a fleece, cap
// and socks 350/450 zł). An office-only variant is the day-of price at the race
// office (8 NOCNA DYCHA: 150 zł) and never offered online. A per-team relay fee
// is not an individual entry. 0 is a free race and is kept.
export function portalPrices(event) {
  const prices = []
  for (const d of event.distances || []) {
    if (d.startType && d.startType !== 'individual' && d.teamPricingMode !== 'per_person') continue
    const variants = (d.pricingVariants || [])
      .filter(v => !Number(v.officeOnly) && (v.visibleInPublicForm ?? 1) !== 0 && num(v.price) !== null)
    const basis = variants.length
      ? variants.reduce((a, b) => (num(b.price) < num(a.price) ? b : a))
      : d
    for (const p of [basis.price, ...(basis.priceTiers || []).map(t => t.price)]) {
      const v = num(p)
      if (v !== null && v >= 0) prices.push(v)
    }
  }
  if (!prices.length) return { price_from: null, price_to: null }
  return { price_from: Math.min(...prices), price_to: Math.max(...prices) }
}

// The uploaded file URL is an opaque hash, so the pickRegulaminUrl rules are
// applied to the document's own file name and title instead. A document the
// organizer typed `regulamin` is regulamin-scoped (requireToken: false); any
// other document needs the token, and a known non-regulamin name (oświadczenie,
// zgoda, mapa, …) disqualifies it either way.
export function portalRegulamin(event) {
  let best = null
  let bestScore = -1
  for (const doc of event.documents || []) {
    if (!doc?.fileUrl) continue
    const score = scoreRegulaminCandidate({ href: doc.fileName || doc.fileUrl, text: doc.name || '' })
    if (score === null) continue
    if (doc.type !== 'regulamin' && score < 1) continue
    if (score > bestScore) {
      bestScore = score
      best = doc.fileUrl
    }
  }
  return best
}

const CONTACT_PATH = /^\/(?:kontakt|contact|o-nas)(?:[/?#.]|$)/i

// The organizer's declared site (organizerInfo.contacts[].website), a Facebook
// page included (adding-a-new-scraper 5f). A contact page is cut to its site
// root: 8. Bieg Policz Się z Cukrzycą declares silesiaring.pl/kontakt/, and the
// organizer is the racetrack whose home that is. Sponsors are never read.
export function portalWebsite(event) {
  for (const c of event.organizerInfo?.contacts || []) {
    const raw = String(c?.website || '').trim()
    if (!/^https?:\/\//i.test(raw)) continue
    let url
    try { url = new URL(raw) } catch { continue }
    if (/(?:^|\.)zmierzymyczas\.pl$/i.test(url.hostname)) continue
    if (CONTACT_PATH.test(url.pathname)) return `${url.origin}/`
    return raw
  }
  return null
}

// "2027-11-10T23:45" is a Warsaw wall-clock time. A close at 00:00 ends
// registration as that day begins, so the day before is the last one.
function portalDeadline(event) {
  const raw = event.registrationDeadline
  if (raw) {
    const m = String(raw).match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/)
    if (!m) return null
    if (m[2] === '00' && m[3] === '00') {
      const prev = new Date(`${m[1]}T12:00:00Z`)
      prev.setUTCDate(prev.getUTCDate() - 1)
      return prev.toISOString().slice(0, 10)
    }
    return m[1]
  }
  return event.registrationUntilEventStart ? event.date : null
}

function capitalizeVoivodeship(v) {
  if (!v) return null
  return String(v).trim().replace(/(?:^|[\s-])\S/g, c => c.toUpperCase()) || null
}

const STYLE_RULES = [
  ['trail', /g[oó]rsk|(?:^|[^a-ząćęłńóśźż])le[sś]n|\btrail\b|cross(?:owy|owa|owe)?\b|prze[lł]aj|terenow/],
  ['nordic walking', /nordic\s*walking|\bnw\b|marsz\s+z\s+kij/],
  ['ocr', /\bocr\b|przeszkod/],
]

// Style from the umbrella name (adding-a-new-scraper 5b). The portal's own
// discipline adds Nordic Walking or OCR only when the name carries no style.
function portalEventTypes(event) {
  const name = String(event.name || '').toLowerCase()
  const tags = []
  for (const [tag, re] of STYLE_RULES) if (re.test(name)) tags.push(tag)
  if (tags.length === 0) {
    const disciplines = portalDisciplines(event)
    if (disciplines.includes('nordic_walking')) tags.push('nordic walking')
    if (disciplines.includes('ocr')) tags.push('ocr')
  }
  if (/\bultra\b/.test(name)) tags.push('ultra')
  if (/charytatywn/.test(name)) tags.push('charytatywny')
  return tags
}

const NB = '[^a-ząćęłńóśźż]'
function portalKids(event) {
  const s = ` ${[event.name, ...(event.distances || []).map(d => d.name)].filter(Boolean).join(' ').toLowerCase()} `
  if (/(?:biegi|bieg|dla)\s+dzieci/.test(s)) return true
  if (new RegExp(`${NB}dzieci${NB}`).test(s)) return true
  if (new RegExp(`${NB}m[lł]odzie[zż]`).test(s)) return true
  if (new RegExp(`${NB}kids?${NB}`).test(s)) return true
  return (event.distances || []).some(d => {
    const km = distanceKm(d)
    return km !== null && km > 0 && km <= 1
  })
}

export function portalRow(event, today) {
  if (!event?.id || !event.slug || !event.name) return null
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(event.date || '')) ? event.date : null
  if (!date || date < today) return null
  if (!isPublicPortalEvent(event) || !isPortalRunningEvent(event)) return null
  const labels = [...new Set((event.distances || []).map(portalDistanceLabel).filter(Boolean))]
  const pageUrl = `${PORTAL_SITE}/events/${encodeURIComponent(event.slug)}`
  return {
    name: event.name.replace(/\s+/g, ' ').trim(),
    date,
    location: String(event.city || '').trim() || null,
    voivodeship: capitalizeVoivodeship(event.voivodeship),
    distances: labels.length ? labels.join(', ') : null,
    registration_url: pageUrl,
    registration_deadline: portalDeadline(event),
    regulamin_url: portalRegulamin(event),
    website: portalWebsite(event),
    is_kids: portalKids(event),
    event_types: portalEventTypes(event),
    ...portalPrices(event),
    source: 'zmierzymyczas',
    source_id: `portal-${event.id}`,
    source_url: pageUrl,
  }
}

async function scrapePortal(today) {
  const rows = []
  try {
    for (let page = 1; page <= PORTAL_MAX_PAGES; page++) {
      if (page > 1) await new Promise(r => setTimeout(r, PORTAL_DELAY_MS))
      const res = await fetch(`${PORTAL_API}?page=${page}&pageSize=${PORTAL_PAGE_SIZE}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = await res.json()
      const data = Array.isArray(body?.data) ? body.data : []
      for (const event of data) {
        const row = portalRow(event, today)
        if (row) rows.push(row)
      }
      if (!data.length || page >= (Number(body?.totalPages) || 1)) break
    }
    console.log(`[zmierzymyczas] Portal: ${rows.length} upcoming running events`)
  } catch (err) {
    // An outage must not stop the old-site rows; the portal rows are simply
    // re-emitted on the next run.
    console.error('[zmierzymyczas] Portal scrape failed:', err.message)
    return []
  }
  return rows
}

async function scrape({ knownIds = new Set(), knownRows = new Map(), today = warsawDay.format(new Date()) } = {}) {
  const results = []

  try {
    const res = await fetch(`${BASE_URL}/`, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    const html = await res.text()
    const $ = cheerio.load(html)

    const entries = []

    $('table.table-bordered.zebra tbody tr').each((_, el) => {
      const row = $(el)
      const cells = row.find('td')

      const dateCell = cells.filter('#zapisy_list_data').first()
      const nameCell = cells.filter('#zapisy_list_nazwa').first()
      const distCell = cells.filter('#zapisy_list_dystans').first()
      const locCell = cells.filter('#zapisy_list_miejsce').first()

      const date = dateCell.find('a').text().trim()
      const name = nameCell.find('a').text().trim()
      const distances = distCell.find('a').text().trim()
      const location = locCell.find('a').text().trim()
      const href = nameCell.find('a').attr('href')

      if (!name || !date) return

      // Extract source_id from href like /2484/slug.html
      const idMatch = href ? href.match(/^\/(\d+)\//) : null
      const sourceId = idMatch ? idMatch[1] : null
      if (!sourceId) return

      entries.push({ name, date, distances, location: cityFromVenue(location), href, sourceId })
    })

    const dueEntries = entries.filter(e => needsDetail(e, knownIds, knownRows, today))
    const recheckCount = dueEntries.filter(e => knownIds.has(e.sourceId)).length
    console.log(`[zmierzymyczas] Found ${entries.length} events, ${dueEntries.length - recheckCount} new, ${recheckCount} re-checked (skipping ${entries.length - dueEntries.length} known)`)

    for (let i = 0; i < dueEntries.length; i++) {
      const entry = dueEntries[i]

      const detail = await fetchDetailPage(entry.href)
      if (!shouldEmitRow(detail, knownIds.has(entry.sourceId))) {
        console.log(`[zmierzymyczas] ${entry.sourceId}: detail page unreadable, keeping stored values`)
        await new Promise(r => setTimeout(r, 1100))
        continue
      }

      const sourceUrl = `${BASE_URL}${entry.href}`
      results.push({
        name: entry.name,
        date: entry.date,
        location: entry.location || null,
        distances: entry.distances || null,
        registration_url: detail?.registrationUrl || null,
        regulamin_url: detail?.regulaminUrl || null,
        price_from: detail?.fee?.priceFrom ?? null,
        price_to: detail?.fee?.priceTo ?? null,
        // No external organizer-site detection here — the enricher upgrades this
        // later if it finds a real organizer domain. Default to the public info
        // page (same URL as source_url) so events without a separate website
        // still have a usable "Strona wydarzenia" link instead of NULL.
        website: sourceUrl,
        source: 'zmierzymyczas',
        source_url: sourceUrl,
        source_id: entry.sourceId,
      })

      // Rate limit
      await new Promise(r => setTimeout(r, 1100))

      if ((i + 1) % 50 === 0) {
        console.log(`[zmierzymyczas] Detail pages: ${i + 1}/${dueEntries.length}`)
      }
    }

    console.log(`[zmierzymyczas] Scraped ${results.length} events with details`)
  } catch (err) {
    console.error('[zmierzymyczas] Scrape failed:', err.message)
  }

  // The portal is a second listing of the same organizer, read whether or not
  // the old site answered.
  results.push(...await scrapePortal(today))

  return results
}

export { scrape, scrapePortal, needsDetail, shouldEmitRow, parseFormFee }
