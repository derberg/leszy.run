import * as cheerio from 'cheerio'
import { verifyPdf } from '../../lib/verifyPdf.js'
import { pickRegulaminFromDom } from '../../lib/pickRegulaminUrl.js'

// The organizer moved its site off Drupal in December 2026. The old listing
// (/wydarzenia-biegowe, a paged Views table) answers 404 since then, and the
// scraper read nothing from 2026-11-29 until this rewrite (found 2026-12-22,
// when 3. Bieg Niezłomnych reached the review queue with no link while the
// organizer's page had its price, deadline and sign-up).
//
// The new site lists every event on one page, /kalendarz/, as li.kal-wiersz
// cards (52 on 2026-12-22): name, day, data-miesiac="YYYY-MM", data-miasto,
// data-woj, data-rodzaj (bieg / nordic / rower / inne), one pill per distance,
// and links labelled "Zapisz się", "Regulamin" and "Strona". Most events still
// sell entries on the old panel (panel.maratonczykpomiarczasu.pl/<slug>), read
// by parseTournamentPage below. Newer ones have a page on the new site,
// /<slug>/, read by parseEventPage. robots.txt (checked 2026-12-22) disallows
// /panel/, /konto/, /api/, /*/zapis/ and /*/lista-startowa/, so the event page
// itself is the registration_url, never its /zapis/ form; /kalendarz/ and
// /<slug>/ are allowed. Verified with curl -sIL: /bieg-niezlomnych-lubon/
// answers 200 directly and names the race, the date and Luboń.
const BASE_URL = 'https://www.maratonczykpomiarczasu.pl'
const CALENDAR_URL = `${BASE_URL}/kalendarz/`
const UA = 'leszy.run/1.0 (lukasz@leszy.run)'

// cyclo anywhere in a word, as in the merge's SKIP_KEYWORDS (#222): the listing
// files the PROTOUR CYCLOCROSS CUP SEZON 2026/27 rounds as running events.
const SKIP = /\w*cyclo\w*|\btenis|roller\s+cup|kolarstw|kryterium\s+uliczne|klasyk\s+szosow|gravelow|maraton\s+rowerow|\browerow(?:y|a|e|ej|ego)\b|\bMTB\b|p[lł]ywa[nń]|open\s+water|\btriathlon\b|\bduathlon\b|trimotion|duo\s+cykl|\betap\s+\d/i

// data-woj is lower case ("kujawsko-pomorskie"); calendar rows store
// "Kujawsko-Pomorskie".
function normalizeVoivodeship(raw) {
  const v = (raw || '').trim().toLowerCase()
  if (!v) return null
  return v.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('-')
}

// Non-letter boundary — JS \b doesn't recognize Polish letters
const NB = '[^a-ząćęłńóśźż]'

function hasKidsSignal(name) {
  if (!name) return false
  const s = ` ${name.toLowerCase()} `
  if (/(?:biegi|dla)\s+dzieci/.test(s)) return true
  if (new RegExp(`${NB}dzieci${NB}`).test(s)) return true
  if (new RegExp(`${NB}m[lł]odzie[zż]`).test(s)) return true
  if (new RegExp(`${NB}świetlik`).test(s)) return true
  if (new RegExp(`${NB}kids?${NB}`).test(s)) return true
  if (new RegExp(`${NB}mini[\\-a-ząćęłńóśźż]`).test(s)) return true
  return false
}

function detectEventTypes(blob) {
  const tags = new Set()
  if (/g[oó]rsk[aiey]|le[sś]n[aey]|\blesie\b|\btrail\b|cross(?:owy|owa|owe)?\b/i.test(blob)) tags.add('trail')
  if (/nordic\s*walking|\bnw\b/i.test(blob)) tags.add('nordic walking')
  if (/\bultra\b|\b\d{1,3}\s*h\s*run\b/i.test(blob)) tags.add('ultra')
  if (/\bocr\b/i.test(blob)) tags.add('ocr')
  return [...tags]
}

function cleanDistances(raw) {
  if (!raw) return null
  // Polish decimal comma → dot (e.g. 21,095km → 21.095 km, 42,195 km → 42.195 km)
  // (?!\d) avoids matching thousands separators in larger numbers
  let s = raw.replace(/(\d),(\d{1,3})(?!\d)/g, '$1.$2')
  s = s.replace(/(\d+(?:\.\d+)?)\s*km\b/gi, (_, n) => `${n} km`)
  s = s.replace(/(\d{2,})\s*m\b/g, (_, n) => `${n} m`)
  s = s.trim().replace(/^[,\s]+|[,\s]+$/g, '').replace(/,\s*,+/g, ',').trim()
  return s || null
}

function fold(s) {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/gi, 'l').toLowerCase()
}

// Links the listing puts on rows of more than one event. The organizer pastes
// one event's sign-up link into its neighbours, so a shared link belongs to at
// most one of them. Returns url → the rows contending for it.
function sharedLinks(rows) {
  const byUrl = new Map()
  for (const r of rows) {
    if (!r.registration_url) continue
    if (!byUrl.has(r.registration_url)) byUrl.set(r.registration_url, [])
    byUrl.get(r.registration_url).push(r)
  }
  const shared = new Map()
  for (const [url, contenders] of byUrl) {
    if (new Set(contenders.map(r => r.source_id)).size > 1) shared.set(url, contenders)
  }
  return shared
}

// A city has to be matched on words, not on its whole string: ONWF titles
// "Kostrzyn nad Odrą" as "Kostrzyn, Poland 2026", so requiring the full value
// would make the event that owns the page look like a stranger on it. Words
// under four letters ("nad", "i", "n.") name no city on their own.
function cityWords(city) {
  return fold(city).split(/[^a-z0-9]+/).filter(w => w.length >= 4)
}

function titleNamesCity(title, city) {
  const want = cityWords(city)
  if (want.length === 0) return false
  const have = fold(title).split(/[^a-z0-9]+/).filter(Boolean)
  return want.some(w => have.some(h => h.startsWith(w)))
}

// What a shared registration page says about the row we are holding. Only the
// <title> counts — the body lists clubs ("Walka Kostrzyn" is entered at
// Bełchatów), so body text names cities that are not selling anything.
//
//   'mine'    the title names this row's city and no other contender's
//   'foreign' it names exactly one contender, and that is not this row
//   'unknown' it names none of them, or several — no evidence either way
//
// 'unknown' is the answer for a link several rows legitimately share: a panel
// page titled with the event name alone, or a league hub listing every round.
// There we keep the link we were given and read nothing off the page, because
// a price that could belong to any of the rows belongs to none of them.
function ownership($$, ev, contenders) {
  const title = $$('title').first().text()
  const named = contenders.filter(c => titleNamesCity(title, c.location))
  if (named.length !== 1) return 'unknown'
  return named[0].source_id === ev.source_id ? 'mine' : 'foreign'
}

const ONWF_HOST = 'poland.nordicwalkingworldleague.com'
const ONWF_SEARCH = `https://${ONWF_HOST}/pl/tournaments/list/getEvents`

// The three league rounds the listing hands one round's link each have their
// own ONWF page; the listing just does not link it. ONWF's event search takes a
// city, so ask it for this row's city and accept a hit only when the row it
// returns carries this row's date and the page it points at is titled with this
// row's city. Anything less is a guess, and a guess is not an answer.
async function resolveOwnTournamentPage(ev) {
  if (!ev.location) return null
  const res = await fetch(ONWF_SEARCH, {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: ev.location, cycleId: 'all', page: '1', grade: '[]' }).toString(),
  })
  if (!res.ok) return null
  const $ = cheerio.load(await res.text())

  let href = null
  $('.row.signin-data').each((_, row) => {
    if (href) return
    const dates = $(row).text().match(/\d{4}-\d{2}-\d{2}/g) || []
    if (!dates.includes(ev.date)) return
    $(row).find('a[href*="/tournaments/"]').each((_, a) => {
      const h = $(a).attr('href') || ''
      if (!href && !h.includes('/applications')) href = h
    })
  })
  if (!href) return null

  const url = new URL(href, `https://${ONWF_HOST}`).toString()
  const page = await fetch(url, { headers: { 'User-Agent': UA } })
  if (!page.ok) return null
  const $$ = cheerio.load(await page.text())
  if (!titleNamesCity($$('title').first().text(), ev.location)) return null
  return { url, $: $$ }
}

// Concession rates — a kids or disabled-entrant tier undercuts the general
// entry fee, and price_from has to be the fee a reader can actually pay.
const KIDS_TIER = /dzieci|młodzie[żz]|junior|kid/i
const DISABLED_TIER = /niepełnosprawn|niewidom|niedowidz/i
// An entry fee always names its distance. Add-ons on the same price ladder
// ("posiłek dla kibica - 30 PLN") do not, and must not become price_from.
const TIER_DISTANCE = /\d+(?:[.,]\d+)?\s*(?:km|m)\b/i

// ONWF tournament pages (poland.nordicwalkingworldleague.com) put both the
// price ladder and the registration close in .row.collapse-data pairs: a label
// or quota on the left, the value on the right.
function parseTournamentPage($$, { isKids = false } = {}) {
  const tiers = []
  let deadline = null

  $$('.row.collapse-data').each((_, row) => {
    const label = $$(row).children().not('.collapse-data-right').first().text().trim()
    const value = $$(row).find('.collapse-data-right').first().text().trim()
    if (!value) return

    if (fold(label) === 'zamkniecie rejestracji') {
      deadline = parseDeadline(value) || deadline
      return
    }

    // "Nordic Walking 20km - w biurze zawodów - 270 PLN" — the fee is the last
    // dash-separated part, everything before it names the category. Grosze are
    // written with a comma ("85,00 PLN") and are still a fee.
    const m = value.match(/^(.*)-\s*(\d+(?:[.,]\d{1,2})?)\s*PLN$/)
    if (!m) return
    const category = m[1]
    if (!TIER_DISTANCE.test(category)) return
    if (DISABLED_TIER.test(category)) return
    if (!isKids && KIDS_TIER.test(category)) return
    tiers.push(Number(m[2].replace(',', '.')))
  })

  // Custom panel layouts ('mk26') have no collapse-data rows and write the
  // close in prose: "Zapisy online do 1.12.2026 (wtorek), godz. 23:59".
  if (!deadline) {
    const m = $$('body').text().match(/zapisy online do\s+(\d{1,2}\.\d{1,2}\.\d{4})/i)
    if (m) deadline = parseDeadline(m[1])
  }

  // "BEZPŁATNIE / Udział w biegu jest bezpłatny" — free entry is price 0. Only a
  // tile about taking part (udział) counts: free parking, water or a free
  // pakiet startowy is not a free race, and a free kids run is not the adult fee.
  let free = false
  if (tiers.length === 0) {
    $$('.tile').each((_, el) => {
      const text = $$(el).text()
      if (!/bezpłatn/i.test(text) || !/udział/i.test(text)) return
      if (!isKids && KIDS_TIER.test(text)) return
      free = true
    })
  }

  return {
    price_from: tiers.length > 0 ? Math.min(...tiers) : free ? 0 : null,
    price_to: tiers.length > 0 ? Math.max(...tiers) : free ? 0 : null,
    registration_deadline: deadline,
  }
}

// "16.08.2026 23:59" → "2026-08-16", "1.12.2026" → "2026-12-01". A date we
// cannot read is dropped.
function parseDeadline(raw) {
  const m = (raw || '').match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/)
  if (!m) return null
  const yyyy = m[3]
  const dd = m[1].padStart(2, '0')
  const mm = m[2].padStart(2, '0')
  const d = new Date(`${yyyy}-${mm}-${dd}T00:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.getUTCDate() !== Number(dd)) return null
  return `${yyyy}-${mm}-${dd}`
}

// The id a Drupal-era row got from its title ("50. Bieg/NW Sylwestrowy w
// Miałach" → "50-biegnw-sylwestrowy-w-miałach"): punctuation dropped, runs of
// spaces and hyphens joined into one hyphen, dashes – and — kept.
function slugId(name) {
  return name.toLowerCase().replace(/[^\p{L}\p{N}\s\-–—]/gu, '').trim().replace(/[\s-]+/g, '-')
}

// A pill reads "5 km", "NW 6,5 km", "półmaraton", "dzieci 100–800 m". A range is
// several kids' races in one pill; it names no single distance, so it is left
// to the event page.
function pillDistance(text) {
  const t = text.trim()
  if (/\d\s*[–-]\s*\d/.test(t)) return null
  if (/półmaraton/i.test(t)) return '21.1 km'
  if (/maraton/i.test(t)) return '42.2 km'
  const m = t.match(/(\d+(?:[.,]\d+)?)\s*(km|m)\b/i)
  return m ? `${m[1]} ${m[2].toLowerCase()}` : null
}

function absolute(href) {
  if (!href) return null
  try { return new URL(href, BASE_URL).toString() } catch { return null }
}

// A page of the new site (/<slug>/), as opposed to the old panel.
function isEventPage(url) {
  try { return new URL(url).hostname === 'www.maratonczykpomiarczasu.pl' } catch { return false }
}

function parseCalendar($) {
  const results = []
  $('li.kal-wiersz').each((_, el) => {
    const card = $(el)
    const name = card.find('.kal-opis b').first().text().replace(/\s+/g, ' ').trim()
    if (!name || SKIP.test(name)) return

    // Cycling and "inne" (open water, triathlon, Harpagan's orienteering walk)
    // carry neither discipline; a running or nordic walking event carries one.
    const kinds = (card.attr('data-rodzaj') || '').split(/\s+/)
    if (!kinds.includes('bieg') && !kinds.includes('nordic')) return

    const month = (card.attr('data-miesiac') || '').match(/^(\d{4})-(\d{2})$/)
    const day = card.find('.kartka strong').first().text().trim()
    if (!month || !/^\d{1,2}$/.test(day)) return
    const date = `${month[1]}-${month[2]}-${day.padStart(2, '0')}`

    const pills = card.find('.pigulka').map((_, p) => {
      const q = $(p).clone()
      q.find('.ukryte').remove()
      return q.text().replace(/\s+/g, ' ').trim()
    }).get()
    const distances = cleanDistances([...new Set(pills.map(pillDistance).filter(Boolean))].join(', '))

    const link = label => card.find('a').filter((_, a) => $(a).text().trim() === label).first().attr('href')
    const registrationUrl = absolute(link('Zapisz się'))
    const website = absolute(link('Strona'))
    const regulamin = absolute(link('Regulamin'))

    const tags = new Set(detectEventTypes(`${name} ${pills.join(' ')}`))
    if (kinds.includes('nordic')) tags.add('nordic walking')

    results.push({
      name,
      date,
      location: (card.attr('data-miasto') || '').replace(/\s+/g, ' ').trim() || null,
      voivodeship: normalizeVoivodeship(card.attr('data-woj')),
      distances,
      registration_url: registrationUrl,
      website: website && website !== registrationUrl ? website : null,
      regulamin_candidate: regulamin,
      is_kids: hasKidsSignal(name),
      event_types: [...tags],
      source: 'maratonczykpomiarczasu',
      source_url: registrationUrl && isEventPage(registrationUrl) ? registrationUrl : CALENDAR_URL,
    })
  })
  return results
}

// Ids are kept across the move. A stored row is the same event when it has the
// card's sign-up link and date; a kids' card and an adults' card that share a
// link and a date (X Charytatywny Bieg z Misiem) are told apart by the kids
// signal in the name. Anything else gets an id made the Drupal way from its name.
function assignIds(rows, knownRows = new Map()) {
  const byLink = new Map()
  for (const k of knownRows.values()) {
    if (!k.registration_url || !k.date) continue
    const key = `${k.registration_url}|${String(k.date).slice(0, 10)}`
    if (!byLink.has(key)) byLink.set(key, [])
    byLink.get(key).push(k)
  }
  const used = new Set()
  for (const r of rows) {
    let candidates = byLink.get(`${r.registration_url}|${r.date}`) || []
    if (candidates.length > 1) candidates = candidates.filter(k => hasKidsSignal(k.name) === r.is_kids)
    let id = candidates.length === 1 ? candidates[0].source_id : slugId(r.name)
    // A slug is not unique the way a Drupal path was: next year's "Bieg dla
    // WOŚP – Czarnków" has last year's name, and taking last year's id would
    // make it look known and skip it. Another date means another event.
    const stored = knownRows.get(id)
    if (candidates.length !== 1 && stored && String(stored.date).slice(0, 10) !== r.date) id = `${id}-${r.date}`
    const base = id
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`
    used.add(id)
    r.source_id = id
  }
  return rows
}

// A page of the new site. Distances are the ticket names ("Bieg główny - 10km",
// "700m x 40min"); the fee ladder is the "Opłaty" section, one ol.ev-progi per
// group of tickets, headed by their names. Kids' tickets sit under an
// h3.ev-pod "Biegi dzieci" in the distance list, and their fee group does not
// set an adults' event's price. Add-ons ("Koszulka techniczna +50 zł") are in a
// section of their own and never read.
function parseEventPage($$, { isKids = false } = {}) {
  const kidsTickets = new Set()
  const found = []
  $$('#dystanse ul.ev-bilety').each((_, ul) => {
    const kids = /dzieci|młodzie/i.test($$(ul).prevAll('h3.ev-pod').first().text())
    $$(ul).find('.ev-b-nazwa h3').each((_, h) => {
      const label = $$(h).text().replace(/\s+/g, ' ').trim()
      if (kids) kidsTickets.add(label)
      const m = label.match(/(\d+(?:[.,]\d+)?)\s*(km|m)\b/i)
      if (m) found.push(`${m[1]} ${m[2].toLowerCase()}`)
    })
  })

  const fees = []
  const ticketFees = []
  $$('#dystanse ul.ev-bilety').each((_, ul) => {
    const kids = /dzieci|młodzie/i.test($$(ul).prevAll('h3.ev-pod').first().text())
    if (kids && !isKids) return
    $$(ul).find('.ev-b-cena').each((_, c) => {
      const m = $$(c).text().match(/(\d+(?:[.,]\d{1,2})?)\s*zł/)
      if (m) ticketFees.push(Number(m[1].replace(',', '.')))
    })
  })
  $$('section.ev-sekcja').filter((_, sec) => $$(sec).children('h2').first().text().trim() === 'Opłaty').find('ol.ev-progi').each((_, ol) => {
    const head = $$(ol).prev('h3.ev-pod')
    const label = head.length ? head.text().replace(/\s+/g, ' ').trim() : ''
    if (/w biurze zawodów/i.test(label)) return
    const parts = label.split('·').map(x => x.trim()).filter(Boolean)
    const kids = parts.length > 0 && parts.every(x => kidsTickets.has(x) || KIDS_TIER.test(x))
    if (kids && !isKids) return
    $$(ol).find('li b').each((_, b) => {
      const m = $$(b).text().match(/(\d+(?:[.,]\d{1,2})?)\s*zł/)
      if (m) fees.push(Number(m[1].replace(',', '.')))
    })
  })
  // A page without an "Opłaty" section (I Wałecki Bieg, 85 zł) states the fee
  // only on its tickets.
  if (fees.length === 0) fees.push(...ticketFees)
  const free = fees.length === 0 && /bezpłatn/i.test($$('.ev-opis').text()) && /udział/i.test($$('.ev-opis').text())

  const okres = $$('.ev-k-okres').first().text()
  const close = okres.match(/do\s+(\d{1,2}\.\d{1,2}\.\d{4})/)
  const regulamin = $$('a.ev-k-regulamin').first().attr('href')

  return {
    distances: cleanDistances([...new Set(found)].join(', ')),
    price_from: fees.length > 0 ? Math.min(...fees) : free ? 0 : null,
    price_to: fees.length > 0 ? Math.max(...fees) : free ? 0 : null,
    registration_deadline: close ? parseDeadline(close[1]) : null,
    regulamin_url: regulamin ? absolute(regulamin) : null,
  }
}

async function scrape({ knownIds = new Set(), knownRows = new Map() } = {}) {
  let results
  try {
    const res = await fetch(CALENDAR_URL, { headers: { 'User-Agent': UA } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    results = assignIds(parseCalendar(cheerio.load(await res.text())), knownRows)
  } catch (err) {
    console.error('[maratonczykpomiarczasu] Calendar failed:', err.message)
    return []
  }
  if (results.length === 0) console.error('[maratonczykpomiarczasu] ❌ Calendar parsed to 0 events: the page layout changed')

  const newResults = results.filter(r => !knownIds.has(r.source_id))
  console.log(`[maratonczykpomiarczasu] Calendar: ${results.length} events, ${newResults.length} new`)

  // The listing carries no regulamin. Each event's registration page
  // (panel.maratonczykpomiarczasu.pl/<slug>) links the regulamin PDF directly.
  // Fetch it per new event, then VERIFY the PDF is live before writing — a
  // dead/wrong link is dropped, never stored.
  //
  // The same page also carries price and registration close, and is the only
  // place this source publishes them. Read both while we are there — but only
  // off a page that has proven it belongs to this event, because a link the
  // listing puts on several rows points at one event's page and sells one
  // event's entries.
  const shared = sharedLinks(results)
  let withRegulamin = 0
  let withPrice = 0
  let reassigned = 0
  let dropped = 0
  let ambiguous = 0
  for (const ev of newResults) {
    const candidate = ev.regulamin_candidate
    delete ev.regulamin_candidate
    // The card's own "Regulamin" link is this event's, even where the sign-up
    // link is shared. A PDF must be live; a page the organizer labels
    // Regulamin (bieg-trzech-kroli.pl/regulamin) is taken as it is.
    if (candidate && (!/\.pdf(?:$|\?)/i.test(candidate) || await verifyPdf(candidate))) {
      ev.regulamin_url = candidate
      withRegulamin++
    }
    if (!ev.registration_url) continue
    if (isEventPage(ev.registration_url)) {
      try {
        await new Promise(r => setTimeout(r, 600))
        const res = await fetch(ev.registration_url, { headers: { 'User-Agent': UA } })
        if (!res.ok) continue
        const page = parseEventPage(cheerio.load(await res.text()), { isKids: ev.is_kids })
        if (page.distances) ev.distances = page.distances
        if (page.price_from !== null) {
          ev.price_from = page.price_from
          ev.price_to = page.price_to
          withPrice++
        }
        if (page.registration_deadline) ev.registration_deadline = page.registration_deadline
        if (!ev.regulamin_url && page.regulamin_url && await verifyPdf(page.regulamin_url)) {
          ev.regulamin_url = page.regulamin_url
          withRegulamin++
        }
      } catch (err) {
        console.error(`[maratonczykpomiarczasu] event page failed for ${ev.source_id}:`, err.message?.slice(0, 80))
      }
      continue
    }
    try {
      await new Promise(r => setTimeout(r, 600))
      const res = await fetch(ev.registration_url, { headers: { 'User-Agent': UA } })
      if (!res.ok) continue
      let $$ = cheerio.load(await res.text())
      let pageUrl = ev.registration_url

      const contenders = shared.get(ev.registration_url)
      if (contenders) {
        const verdict = ownership($$, ev, contenders)
        if (verdict === 'unknown') {
          // No evidence the page is anyone else's. Keep the link the listing
          // gave us — deleting a field on a hunch is worse than the blank it
          // would fill — and take nothing off a page we cannot attribute.
          ambiguous++
          continue
        }
        if (verdict === 'foreign') {
          const own = await resolveOwnTournamentPage(ev)
          if (!own) {
            ev.registration_url = null
            dropped++
            continue
          }
          ev.registration_url = own.url
          pageUrl = own.url
          $$ = own.$
          reassigned++
        }
      }

      if (!ev.regulamin_url) {
        const picked = pickRegulaminFromDom($$, {
          selector: 'a[href*=".pdf"]',
          baseUrl: pageUrl,
        })
        if (picked && await verifyPdf(picked)) {
          ev.regulamin_url = picked
          withRegulamin++
        }
      }

      const { price_from, price_to, registration_deadline } = parseTournamentPage($$, { isKids: ev.is_kids })
      if (price_from !== null) {
        ev.price_from = price_from
        ev.price_to = price_to
        withPrice++
      }
      if (registration_deadline) ev.registration_deadline = registration_deadline
      if (!ev.distances) ev.distances = parsePanelDistances($$)
    } catch (err) {
      console.error(`[maratonczykpomiarczasu] detail fetch failed for ${ev.source_id}:`, err.message?.slice(0, 80))
    }
  }
  console.log(`[maratonczykpomiarczasu] regulamin: ${withRegulamin}/${newResults.length} verified, price: ${withPrice}, shared links: ${reassigned} repointed, ${dropped} dropped, ${ambiguous} left alone`)

  return newResults
}

// Custom panel layouts ('mk26') state the distance as a tile headline:
// <div class="tile"><span class="big">2026 M</span>3 okrążenia…</div>.
// Only a headline that is a bare number and a unit counts. "100 RODZIN" does not.
function parsePanelDistances($$) {
  const found = []
  $$('.tile .big').each((_, el) => {
    const m = $$(el).text().trim().match(/^(\d+(?:[.,]\d+)?)\s*(km|m)$/i)
    if (m) found.push(`${m[1]} ${m[2].toLowerCase()}`)
  })
  return cleanDistances(found.join(', '))
}

export { scrape, parseCalendar, assignIds, parseEventPage, slugId, sharedLinks, titleNamesCity, parseTournamentPage, parsePanelDistances }
