const API_URL = 'https://api.dostartu.pl'

// Only running-related event types
const RUNNING_TYPES = [1, 6, 16, 21] // running, mountain_running, ocr, nordic_walking

const TYPE_MAP = {
  1: 'bieg',
  6: 'trail',
  16: 'ocr',
  21: 'nordic-walking',
}

// Hosts where a dostartu operator serves the same SPA under its own brand
// (page meta "Dostartu - platforma zawodów sportowych", redirecting to
// /<name>-op<operator id>). Competition links there keep dostartu's
// "-v<id>" / "-vc<id>" suffix and the data comes from api.dostartu.pl.
// Confirmed 2026-11-08 by fetching each host's root: personalbest (op4),
// domtel-sport (op5), mktime (op7). zapisy.o-timing.pl no longer resolves and
// is kept only because older rows still link to it. The operator ids came from
// the redirect target; GET /operators/<id> names the company but not its host,
// so a new white-label host is only found by seeing one in our data.
export const WHITE_LABEL_HOSTS = [
  'zapisy.personalbest.pl',
  'zapisy.domtel-sport.pl',
  'zapisy.mktime.pl',
  'zapisy.o-timing.pl',
]

// The public listing returns only competitions with mainPromo = true: the
// switch an operator (or dostartu's admin) uses to show a competition on the
// dostartu.pl front page. A competition with it off is still published, has a
// working registration page and answers GET /competitions/<id> in full, but no
// listing shows it, not even the operator's own white-label front page (its
// "operator=<id>" listing applies the same filter). On 2026-11-08, 427 of the
// 943 running competitions since 2026-06-01 were like that, among them 16402
// (Mały Memoriał Żylewicza, Gdańsk) and 16182 (Grand Prix Stargardu), both run
// by Domtel-Sport clubs and reached through zapisy.domtel-sport.pl links.
// The same endpoint with panel=1 (what the organizer panel's lists send, and
// it answers without a session) drops the mainPromo filter. It also returns
// drafts and organizers' test competitions, which isPlaceholderCompetition()
// removes, and it carries mainPromo and deleted on every row.
async function fetchPage(page, dateSince, { panel = false } = {}) {
  const params = new URLSearchParams({
    dateSince,
    itemsPerPage: '100',
    page: String(page),
  })
  for (const t of RUNNING_TYPES) {
    params.append('types[]', String(t))
  }
  if (panel) params.set('panel', '1')

  const res = await fetch(`${API_URL}/competitions?${params}`, {
    headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
  })
  if (!res.ok) throw new Error(`dostartu API ${res.status}`)
  const json = await res.json()
  return json.competitions || []
}

// A competition that is not a race: dostartu's onboarding creates one named
// "Moje pierwsze zawody" for every new organizer account, organizers make
// "Test …" competitions to try the form, and "… - KOPIA" is a copy made in the
// panel before it is renamed. Organizer 643 ("Organizator", phone 123456789)
// is dostartu's own test account. Every one of these on 2026-11-08 had
// mainPromo = false, so they only ever arrive through the panel listing.
// "Test Coopera" is a real race, so a Cooper test never matches the test rule.
const PLACEHOLDER_ORGANIZERS = new Set([643])
export function isPlaceholderCompetition(ev = {}) {
  if (ev.deleted === true) return true
  if (PLACEHOLDER_ORGANIZERS.has(ev.organizer)) return true
  const name = String(ev.name || '').trim()
  if (!name) return true
  const isCooper = /cooper/i.test(name)
  if (!isCooper && (/^test/i.test(name) || /\btest\s*\d*$/i.test(name))) return true
  if (/moje pierwsze zawody/i.test(name)) return true
  if (/-\s*kopia$/i.test(name)) return true
  if (/\b(template|szablon)\b/i.test(name)) return true
  return false
}

// The panel listing's competitions that the public listing did not return
// (on 2026-11-08 every one of them had mainPromo = false), minus placeholders.
export function unlistedCompetitions(panelItems = [], listedIds = new Set()) {
  const seen = new Set(listedIds)
  const out = []
  for (const ev of panelItems) {
    const id = String(ev?.id ?? '')
    if (!id || seen.has(id)) continue
    if (isPlaceholderCompetition(ev)) continue
    seen.add(id)
    out.push(ev)
  }
  return out
}

async function fetchAllPages(dateSince, opts) {
  let page = 1
  let all = []
  while (true) {
    const items = await fetchPage(page, dateSince, opts)
    if (!items || items.length === 0) break
    all = all.concat(items)
    console.log(`[dostartu] ${opts?.panel ? 'Unlisted pass, page' : 'Page'} ${page}: ${items.length} events`)
    if (items.length < 100) break
    page++
    await new Promise(r => setTimeout(r, 500))
  }
  return all
}

async function fetchCompetition(competitionId) {
  try {
    const res = await fetch(`${API_URL}/competitions/${competitionId}`, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    if (!res.ok) return null
    const json = await res.json()
    return json.competition || null
  } catch {
    return null
  }
}

async function fetchClassifications(competitionId) {
  try {
    const res = await fetch(`${API_URL}/competitions/${competitionId}/classifications`, {
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    if (!res.ok) return []
    const json = await res.json()
    return json.classifications || []
  } catch {
    return []
  }
}

function parseClassifications(classifications, eventName) {
  if (!Array.isArray(classifications) || classifications.length === 0) {
    return { distances: '', isKids: false, priceFrom: null, priceTo: null, latestEndedTime: null }
  }

  // Detect kids run: playerType=kids, or name/classification contains kids keywords
  const kidsKeywords = /dzieci|młodzie[żz]|junior|kid/i
  const allKids = classifications.every(c =>
    c.classificationSetting?.playerType === 'kids' || kidsKeywords.test(c.namePl || '')
  )
  const isKids = allKids || kidsKeywords.test(eventName)

  const seen = new Set()
  const parts = []

  // Aggregate price tiers and registration deadline across classifications.
  // Skip kids classifications in mixed events for both distance AND price aggregation —
  // a kids 100m at 20 PLN would dominate price_from for an adults marathon at 100 PLN.
  const adultPrices = []
  let latestEndedTime = null
  // Free-event detection. dostartu states this explicitly per classification via
  // classificationSetting.isPay — an empty classificationPrices array on its own is
  // ambiguous (it also describes a paid race whose fee tiers aren't configured yet).
  // We count the two independently and only conclude "free" when every counted
  // classification says isPay:false AND no tier was found anywhere.
  let countedClassifications = 0
  let anyPaidClassification = false

  for (const c of classifications) {
    const name = (c.namePl || '').trim()
    const isKidsClassification =
      c.classificationSetting?.playerType === 'kids' || kidsKeywords.test(name)

    if (!isKids && isKidsClassification) {
      continue
    }

    countedClassifications++
    if (c.classificationSetting?.isPay === true) anyPaidClassification = true

    // Price tiers: { price: "259.00", endedTime: "2026-05-31T..." }
    const tiers = Array.isArray(c.classificationPrices) ? c.classificationPrices : []
    for (const t of tiers) {
      const n = Number(t.price)
      if (Number.isFinite(n) && n >= 0) adultPrices.push(n)
      if (t.endedTime && (!latestEndedTime || t.endedTime > latestEndedTime)) {
        latestEndedTime = t.endedTime
      }
    }

    // 1. API distance field (km)
    if (c.distance && c.distance > 0) {
      const label = `${c.distance} km`
      if (!seen.has(label)) { parts.push(label); seen.add(label) }
      continue
    }

    // 2. Time-based: "4 H", "6H", "12h", backyard
    const hourMatch = name.match(/\b(\d{1,2})\s*[hH]\b/)
    if (hourMatch) {
      const label = `${parseInt(hourMatch[1])}h`
      if (!seen.has(label)) { parts.push(label); seen.add(label) }
      continue
    }
    if (/backyard/i.test(name)) {
      if (!seen.has('backyard')) { parts.push('backyard'); seen.add('backyard') }
      continue
    }

    // 3. Meter distances from name: "100m", "800m", "1200m"
    const meterMatch = name.match(/\b(\d{2,5})\s*m\b/i)
    if (meterMatch) {
      const m = parseInt(meterMatch[1])
      const label = m >= 1000 ? `${(m / 1000).toFixed(1).replace(/\.0$/, '')} km` : `${m}m`
      if (!seen.has(label)) { parts.push(label); seen.add(label) }
      continue
    }

    // 4. Named distances: mila, półmaraton, maraton, cooper
    if (/\bmila\b/i.test(name)) {
      if (!seen.has('1 mila')) { parts.push('1 mila'); seen.add('1 mila') }
    } else if (/półmaraton|polmaraton/i.test(name)) {
      if (!seen.has('21.1 km')) { parts.push('21.1 km'); seen.add('21.1 km') }
    } else if (/\bmaraton\b/i.test(name) && !/pół/i.test(name)) {
      if (!seen.has('42.2 km')) { parts.push('42.2 km'); seen.add('42.2 km') }
    } else if (/cooper/i.test(name)) {
      if (!seen.has('test coopera')) { parts.push('test coopera'); seen.add('test coopera') }
    }
  }

  // A genuinely free event: dostartu marked every counted classification isPay:false
  // and published no tier. Emit 0/0 rather than null so the calendar can say "free"
  // instead of "price unknown". A mixed event (some free entries, some paid) keeps
  // tier-derived prices — a free kids race inside a paid event must not report 0.
  const isFree =
    adultPrices.length === 0 && countedClassifications > 0 && !anyPaidClassification

  return {
    distances: parts.join(', '),
    isKids,
    priceFrom: adultPrices.length > 0 ? Math.min(...adultPrices) : isFree ? 0 : null,
    priceTo: adultPrices.length > 0 ? Math.max(...adultPrices) : isFree ? 0 : null,
    latestEndedTime,
  }
}

// Fallback when the classifications give no distance. Competition 17484 has one
// classification "Biegi Dzieci" with distance 0, and the per-age-group distances
// ("na dystansie 250 m", "dystansie1500 m") are only in descriptionPl.
function distancesFromDescription(description) {
  if (!description) return ''
  const seen = new Set()
  const parts = []
  // "1 500 m" uses a thousands space; \p{L} covers inflections like "dystansów".
  const re = /dystans\p{L}*\s*(\d{1,3}(?:[ \u00a0]\d{3})+|\d+(?:[.,]\d+)?)\s*(km|m)(?!\p{L})/giu
  for (const match of description.matchAll(re)) {
    const n = parseFloat(match[1].replace(/[ \u00a0]/g, '').replace(',', '.'))
    if (!Number.isFinite(n) || n <= 0) continue
    const m = match[2].toLowerCase() === 'km' ? n * 1000 : n
    const label = m >= 1000 ? `${(m / 1000).toFixed(1).replace(/\.0$/, '')} km` : `${m}m`
    if (!seen.has(label)) { parts.push(label); seen.add(label) }
  }
  return parts.join(', ')
}

// The regulamin of one competition.
//
// statuteLinkPl wins over statuteFilePl, but EITHER field can be a bare path
// ("statute_files/17510_pl.pdf"), which is not a URL: stored as-is, nothing can
// fetch it, so run-enrich-from-regulamin skips the row and the race keeps no
// price, no deadline and no distances. On 2026-09-29 the bare one was
// statuteFilePl (#181 handled only that field). On 2026-10-27 the API returned
// it the other way round, for 17510 and 17498: statuteLinkPl bare, statuteFilePl
// absolute, so 81 scraper_dostartu rows still held a bare path. Both fields go
// through the same absolutising now. Verified against 17343 and 17498:
// https://dostartu.pl/statute_files/<id>_pl.pdf answers 200 application/pdf
// with no redirect. A /files/ prefix also answers 200, but with text/html, so it
// is a soft 404 and not the base.
export function statuteUrl(ev = {}) {
  return absoluteStatute(ev.statuteLinkPl) || absoluteStatute(ev.statuteFilePl)
}

function absoluteStatute(value) {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!v) return null
  if (/^https?:\/\//i.test(v)) return v
  if (v.startsWith('//')) return `https:${v}`
  // An organizer's link typed without a scheme names its own host.
  if (/^[^/]+\.[a-z]{2,}(\/|$)/i.test(v) && !/\.(pdf|docx?|odt|html?)$/i.test(v.split('/')[0])) return `https://${v}`
  return `https://dostartu.pl/${v.replace(/^\/+/, '')}`
}

// The API names statute_files/<id>_pl.pdf from the day a competition is created, whether or
// not the organizer uploaded a file. Until they do, the address answers 200 with the site's
// JavaScript shell (text/html). Stored too early, step 8.1 found no document and cleared the
// link from scraper_all, and the upload changed nothing in the API, so nobody looked again:
// 17814's file came 7 hours after our run (2026-12-26). Emitting the address only once the
// file is there makes the upload a change of regulamin_url, a knownColumn, which sends the
// row back through the merge and step 8.1. Without a clear answer a known row keeps
// what it has stored (`stored`), so one timeout never looks like an upload.
const HOSTED_STATUTE = /^https?:\/\/(www\.)?dostartu\.pl\/statute_files\//i

export async function uploadedStatute(url, { stored = url, fetchImpl = fetch } = {}) {
  if (!url || !HOSTED_STATUTE.test(url)) return url
  try {
    const res = await fetchImpl(url, {
      method: 'HEAD',
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
      signal: AbortSignal.timeout(15000),
    })
    if (res.status === 404) return null
    const type = res.headers.get('content-type') || ''
    if (res.ok && type) return /text\/html/i.test(type) ? null : url
    console.warn(`[dostartu] ${url} not checked: HTTP ${res.status}`)
  } catch (err) {
    console.warn(`[dostartu] ${url} not checked: ${err.message}`)
  }
  return stored
}

// dostartu drops a new competition's map pin in the middle of Poland, near
// Łódź, and an organizer who never moves it publishes that point. Read as a
// location it made races hundreds of km away Łódzkie (Sztafeta JYSK 2027
// Gnatowo, 2026-12-23), so it counts as no pin and the geocoder reads the town.
const DEFAULT_PIN = { lat: 52.142479791733, lng: 19.423828125 }

export function eventCoords(ev = {}) {
  const lat = ev.locationLat == null || ev.locationLat === '' ? null : Number(ev.locationLat)
  const lng = ev.locationLng == null || ev.locationLng === '' ? null : Number(ev.locationLng)
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (!lat && !lng)) return { lat: null, lng: null }
  if (Math.abs(lat - DEFAULT_PIN.lat) < 1e-6 && Math.abs(lng - DEFAULT_PIN.lng) < 1e-6) return { lat: null, lng: null }
  return { lat, lng }
}

function makeUrl(permaLink, id) {
  if (permaLink) return `https://dostartu.pl${permaLink}`
  return `https://dostartu.pl/permalink-v${id}`
}

async function scrape({ knownIds = new Set(), knownRows = new Map() } = {}) {
  const results = []
  const dateSince = new Date().toISOString()

  // Paginate through all future running events
  const listed = await fetchAllPages(dateSince)
  let allEvents = listed

  // Then the competitions the public listing hides (see fetchPage). A failure
  // here only loses the extra rows, never the listed ones.
  try {
    const panelItems = await fetchAllPages(dateSince, { panel: true })
    const extra = unlistedCompetitions(panelItems, new Set(listed.map(ev => String(ev.id))))
    console.log(`[dostartu] Unlisted pass: ${panelItems.length} competitions, ${extra.length} not on the public listing and not placeholders`)
    allEvents = listed.concat(extra)
  } catch (err) {
    console.warn(`[dostartu] Unlisted pass failed, continuing with the public listing only: ${err.message}`)
  }

  // Deliberately NOT filtered by knownIds — dostartu events are re-read every run.
  // The knownIds skip other scrapers use exists to avoid re-fetching expensive HTML
  // detail pages; here the "detail" is one cheap JSON call, and organizers routinely
  // fill in fee tiers, deadlines and extra classifications AFTER first publishing.
  // Skipping known events froze that data at first-scrape time — e.g. competition
  // 16843 was scraped 2026-07-03 with no tiers and still reported price=null months
  // after the organizer set it to 10 PLN. runPipeline() already routes re-emitted
  // known rows into a selective UPDATE that preserves merged_at, so re-emitting them
  // refreshes the row without making merge re-process it.
  const newCount = allEvents.filter(ev => !knownIds.has(String(ev.id))).length
  console.log(`[dostartu] Found ${allEvents.length} events (${newCount} new, ${allEvents.length - newCount} known — refreshing all)`)

  for (let i = 0; i < allEvents.length; i++) {
    const ev = allEvents[i]

    const date = ev.startedTime ? ev.startedTime.split('T')[0] : null
    if (!date) continue

    // Fetch distances + prices + deadline from classifications
    const classifications = await fetchClassifications(ev.id)
    const parsed = parseClassifications(classifications, ev.name)
    const { isKids, priceFrom, priceTo, latestEndedTime } = parsed
    // The list endpoint already carries descriptionPl, so no extra fetch is needed.
    // Only kids events: in a mixed event the description also lists the kids
    // distances that parseClassifications deliberately skipped.
    const distances = parsed.distances || (isKids ? distancesFromDescription(ev.descriptionPl) : '')

    const location = ev.location || null
    const { lat, lng } = eventCoords(ev)
    const sourceUrl = makeUrl(ev.permaLink, ev.id)
    // dostartu permalink IS the canonical registration target. Even when
    // ev.websitePl is set, that's the organizer's info site (often static,
    // sometimes a Facebook page) — registrations still happen on dostartu.
    // ev.websitePl belongs in `website`, not `registration_url`.
    const eventType = TYPE_MAP[ev.type] || null
    // Prefer external link (real PDF) over dostartu-hosted (often SPA shell)
    const regulaminUrl = await uploadedStatute(statuteUrl(ev), { stored: knownRows.get(String(ev.id))?.regulamin_url })

    // Registration deadline source preference (ev.endDate is null for ~95% of races):
    //   1. max(classificationPrices.endedTime) — the last paid tier closes registration
    //   2. competition.provisionTime — explicit registration close date
    //   3. competition.endDate — legacy field, almost always null
    const deadlineIso = latestEndedTime || ev.provisionTime || ev.endDate
    const registrationDeadline = deadlineIso ? deadlineIso.split('T')[0] : null

    results.push({
      name: ev.name,
      date,
      registration_deadline: registrationDeadline,
      location,
      distances,
      registration_url: sourceUrl,
      regulamin_url: regulaminUrl,
      website: ev.websitePl || null,
      source: 'dostartu',
      source_url: sourceUrl,
      source_id: String(ev.id),
      lat,
      lng,
      event_type: eventType,
      is_kids: isKids,
      price_from: priceFrom,
      price_to: priceTo,
    })

    console.log(`[dostartu] Detail pages: ${i + 1}/${allEvents.length} — ${ev.name}`)

    // Rate limit
    await new Promise(r => setTimeout(r, 500))
  }

  console.log(`[dostartu] Scraped ${results.length} events with details`)
  return results
}

export { scrape, fetchCompetition, fetchClassifications, parseClassifications, distancesFromDescription }
