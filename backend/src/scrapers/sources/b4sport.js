import { looksNonRunningSport } from '../../lib/nonRunningSport.js'
import * as cheerio from 'cheerio'
import { verifyPdf } from '../../lib/verifyPdf.js'

const BASE_URL = 'https://b4sportonline.pl'
const LIST_URL = `${BASE_URL}/kalendarz/`
const MAX_PAGES = 50 // safety cap — ~500 events max per run
const MAX_CONTENT_PAGES = 4 // per organizer, on top of the index and /regulamin routes

// Polish genitive month names as they appear in card dates, e.g. "18 Kwietnia 2026"
const POLISH_MONTHS = {
  stycznia: '01', lutego: '02', marca: '03', kwietnia: '04',
  maja: '05', czerwca: '06', lipca: '07', sierpnia: '08',
  wrzesnia: '09', września: '09', pazdziernika: '10', października: '10',
  listopada: '11', grudnia: '12',
}

// Non-running events (b4sport hosts bike races, triathlons, etc. alongside running).
// Keep trail, gorski, ultra, nordic walking, OCR, road running — filter out obvious non-running.
//
// "brevet" and "audax" name a long-distance cycling ride and nothing else, so
// they are safe to drop on sight. They earn their place here because a brevet
// often carries a name with no cycling word in it at all: KBR Kórnik registered
// its Brevet Niepodległa as "Rajd piastowski z okazji Święta Niepodległości".
// Bare "rajd" stays out of this list, because a rajd is as often a walk.
//
// The cycling stems run to the end of the word. Polish declines them, and
// `rowerow[aey]?` read "Festiwal Turystyki Rowerowej" as a running event
// because it stopped one letter short of "rowerowej". "rajd rowerowy" is gone
// as a phrase: `rowerow[a-z]*` already covers it.
const SKIP_KEYWORDS = /\b(mtb|rowerow[a-z]*|kolarsk[a-z]*|triathlon|duathlon|bike race|bike|aquathlon|gravel|gravelow[a-z]*|enduro|sup race|wrotkars[a-z]*|brevet[a-z]*|audax|jumping zoo|skill lab|turniej|3v3)\b/i

// The organizer segment is read for these two words only. On 2026-12-14
// "Letnie Gorce" (organizer rajdy_piesze, a hiking rally with no classification)
// and "Wolontariat - Turbacz Winter Trail 2025" (organizer
// turbacz_trail_wolontariat, a volunteer sign-up form) were published as races.
// A club account named for walking rallies or volunteers lists no races, unlike
// a "bike_team" club, which is why the cycling words still never read it.
const ORGANIZER_NOT_A_RACE = /rajd\w*_piesz|wolontar/i

// The header of an organizer's page, when it says the events are cycling.
// "XII Kórnicki Maraton Turystyczny" and "Pyra Trail" (organizer Bractwo) are
// bike marathons with no cycling word in the name or either slug. Only the
// header says it: "Imprezy rowerowe KBR Kórnik" (2026-12-27). The phrase has to
// describe the events. A club name ("Klub Kolarski") is not enough, and a
// header that also names running keeps its events.
function isCyclingHeader(text) {
  return /imprezy\s+(?:rowerowe|kolarskie)/i.test(text) && !/bieg/i.test(text)
}

function organizerSegment(url) {
  try {
    return new URL(url).pathname.split('/').filter(Boolean)[0] || ''
  } catch {
    return ''
  }
}

// The words of a registration slug, for SKIP_KEYWORDS to read.
//
// b4sport URLs are /<organizer>/<event slug>/<id>, and the event slug often
// names the race the organizer actually runs while the listing title does not.
// Only that one segment is read. The organizer segment is excluded on purpose:
// a club called "bike_team" would otherwise lose every running event it hosts.
// Underscores are word characters to a regex, so `brevet_niepodlegla` hides
// `\bbrevet\b` until the separators become spaces.
function registrationSlugWords(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean)
    return parts.length >= 2 ? parts[1].replace(/[^a-zA-Z0-9]+/g, ' ') : ''
  } catch {
    return ''
  }
}

// Whether this listing row is a sport we do not carry.
// Snow sports, pumptrack and off-road rallies come from the shared list in
// lib/nonRunningSport.js, read over the same two texts.
// A volunteer sign-up form: the title or the event slug STARTS with the
// volunteer word ("Wolontariat - Turbacz Winter Trail 2025",
// zapisy_na_wolontariat__turbacz_…). Anywhere else it may name a race, "Bieg
// Wolontariatu" (reviewer, 2026-12-14).
const VOLUNTEER_FORM = /^\s*(?:zapisy na\s+)?wolontar/i

function isNonRunningEvent(name, registrationUrl) {
  const slugWords = registrationSlugWords(registrationUrl)
  return SKIP_KEYWORDS.test(name || '') ||
    VOLUNTEER_FORM.test(name || '') ||
    VOLUNTEER_FORM.test(slugWords) ||
    SKIP_KEYWORDS.test(slugWords) ||
    ORGANIZER_NOT_A_RACE.test(organizerSegment(registrationUrl)) ||
    looksNonRunningSport(name, slugWords)
}

function parseCardDate(raw) {
  if (!raw) return null
  // e.g. " 18 Kwietnia 2026"
  const m = raw.trim().match(/^(\d{1,2})\s+([A-Za-zĄąĆćĘęŁłŃńÓóŚśŹźŻż]+)\s+(\d{4})$/)
  if (!m) return null
  const day = m[1].padStart(2, '0')
  const monthKey = m[2].toLowerCase()
  const month = POLISH_MONTHS[monthKey]
  if (!month) return null
  return `${m[3]}-${month}-${day}`
}

function extractNumericId(url) {
  if (!url) return null
  const m = url.match(/\/(\d+)(?:[/?#]|$)/)
  return m ? m[1] : null
}

// Extract distances from multi-distance child list items.
// Examples: "7 Bieg Korczaka - bieg 5km", "Po Grudzie Bike Race 2026" (parent) + "zapisy_na_dystans_100km" (child),
// "dzieci__kat_810_lat_20182016__dystans_ok_400m".
function extractDistancesFromChildren($, listEl) {
  const dists = new Set()
  listEl.find('li').each((_, li) => {
    // Only use visible text, NOT href — URL slugs concatenate numbers (e.g. "1012km" = "10-12km")
    const text = $(li).text()
    // Match "5km", "21.0975km", "400m", "10 km", "5 K" — normalize to lowercase with units
    const matches = text.matchAll(/(\d+(?:[.,]\d+)?)\s*(km|m)\b/gi)
    for (const mm of matches) {
      const num = mm[1].replace(',', '.')
      const unit = mm[2].toLowerCase()
      // Ignore bare years (1998, 2025) and category-age tokens that caught on "m"
      if (unit === 'm' && parseFloat(num) > 1000) continue
      dists.add(`${num}${unit}`)
    }
  })
  return [...dists].join(', ')
}

// Extract organizer slug from registration URL path
// e.g. "/Bractwo/zapisy_na_pyra_trail_2026/11223" → "Bractwo"
function extractOrgSlug(url) {
  try {
    const path = new URL(url).pathname
    const parts = path.split('/').filter(Boolean)
    return parts.length >= 1 ? parts[0] : null
  } catch {
    return null
  }
}

// Domains that are NOT organizer websites
const SKIP_DOMAINS = /b4sport|facebook\.com|fb\.com|youtube\.com|instagram\.com|twitter\.com|google\.|tiktok\.com/i

// Strip Polish diacritics + non-letters so a city name matches the way it
// appears in a regulamin filename (e.g. "Gdynia" → "gdynia",
// "regulamin_x_gdynia_x_formoza…pdf" → "…gdynia…").
function citySlug(s) {
  return (s || '')
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, ch => ({ ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' }[ch] || ch))
    .replace(/[^a-z0-9]/g, '')
}

// Lowercase + de-diacritic, keeping word boundaries. citySlug() also strips
// spaces, which is right for filename matching but destroys phrase markers.
function plainText(s) {
  return (s || '')
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, ch => ({ ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' }[ch] || ch))
    .replace(/\s+/g, ' ')
}

// Words that appear in nearly every Polish race name. They cannot tell two
// races on the same organizer's site apart.
const NAME_STOPWORDS = new Set([
  'bieg', 'biegi', 'biegu', 'biegow', 'biegowe', 'biegowy', 'biegowa', 'biegach',
  'marsz', 'marszu', 'edycja', 'edycji', 'memorial', 'memorialu', 'imprezy',
  'zawody', 'zawodow', 'otwarte', 'otwarty', 'oraz', 'roku', 'zycia', 'lata',
  'doroslych', 'dzieci', 'nordic', 'walking', 'ogolnopolski', 'ogolnopolskie',
])

// The tokens of an event name that separate it from another race. "Mile
// Biegowe" and "Mistrzostwa Koszalina na dystansie 5 000m" differ on "mile".
function nameTokens(name) {
  return [...new Set(
    plainText(name)
      .split(/[^a-z0-9]+/)
      .filter(t => t.length >= 4 && !NAME_STOPWORDS.has(t) && !/^\d+$/.test(t))
  )]
}

// The b4sport path a link points at, or null when it leaves b4sport. Matched on
// the host, not on BASE_URL: b4sport links to itself over http as well as https,
// and an http self-link read as "another domain" would skip the slug check.
function b4sportPath(href) {
  if (!href.startsWith('http')) return href.startsWith('/') ? href : `/${href}`
  try {
    const u = new URL(href)
    return /(^|\.)b4sportonline\.pl$/i.test(u.hostname) ? `${u.pathname}${u.search}` : null
  } catch {
    return '/' // unparseable — treat as b4sport's own, so the slug check drops it
  }
}

// Collect candidate regulamin links from a loaded page: PDFs anywhere, HTML
// pages under this organizer's own b4sport path, and HTML pages on any other
// domain. Only links whose href or text mentions "regulamin" qualify (skips
// oświadczenie/zgoda documents).
//
// Not every organizer publishes a PDF. TKKF Koszalin serves its regulamin as
// an ordinary page at /Biegi_Koszalin_2016/mile, where a PDF-only collector
// finds nothing. Distances, price and registration deadline all live in the
// regulamin, so that page is the only source for any of them.
//
// Inside b4sport the path names the owner, so candidates stay scoped to
// `/<slug>/` and another organizer's regulamin is kept out. Off b4sport there
// is no such path to read, and the restriction only cost us real documents:
// the same TKKF Koszalin links its Bieg Sylwestrowy regulamin to
// biegikoszalin.eu, its own domain. verifyRegulaminPage() already refuses a
// page that does not carry this event's name, so the domain check was
// duplicate safety.
//
// `context` is the label of the page the links were found on. A race page says
// which race it is about, and the link on it often says no more than
// "Regulamin", so the label is what lets pickRegulamin() tell two regulamins on
// one organizer apart. It is kept in its own field, never folded into `hay`:
// it describes the page, not the document, so only the name tier may read it.
// A label that happens to name a city would otherwise make the city tier see
// two matches in a series that used to resolve on one.
function collectRegulaminLinks($, slug, context = '') {
  const out = []
  const ctx = citySlug(context)
  const push = (href, text, kind, offsite = false) => {
    const hay = `${href} ${text}`.toLowerCase()
    if (!hay.includes('regulamin')) return
    const url = href.startsWith('http')
      ? href
      : `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`
    out.push({ url, hay: citySlug(hay), context: ctx, text, kind, offsite })
  }

  $('a[href]').each((_, a) => {
    const href = ($(a).attr('href') || '').trim()
    if (!href || href.startsWith('#') || /^(mailto|javascript|tel):/i.test(href)) return
    const text = $(a).text()

    if (href.toLowerCase().includes('.pdf')) {
      push(href, text, 'pdf')
      return
    }
    const path = b4sportPath(href)
    if (path !== null) {
      // On b4sport the path names the owner, so this organizer's pages only.
      // With no slug there is nothing to check a path against, and an
      // unparseable href resolves to '/', so both fall out here.
      if (!slug || !path.startsWith(`/${slug}/`)) return
      push(href, text, 'html')
      return
    }
    // Off b4sport there is no path to read, and the domain check only ever
    // cost us real documents. Flagged, because this is the one class of
    // candidate that did not exist before: pickRegulamin() lets it win a tier,
    // never lets it take a tier away from something that used to win.
    push(href, text, 'html', true)
  })
  return out
}

// Routes on an organizer's site that carry no editorial text: the registration
// wizard, the participant and result lists, the gallery, the ticket form. Every
// other `/<slug>/<page>` is something the organizer wrote.
const NON_CONTENT_ROUTE = /^(index|regulamin|gallery|galeria|contact|kontakt|tickets|zapisy|rejestracja|logowanie|lista_|listy_|wyniki|results)/i

// The organizer's own content pages, as linked from the index, mapped to the
// menu label that names them. b4sport gives each race on a site a page of its
// own at /<slug>/<race>, and that page is where TKKF Koszalin keeps the only
// link to the Bieg Sylwestrowy regulamin — the index and the /regulamin route
// both list the unrelated Mile Biegowe one instead.
function collectContentPages($, slug) {
  const out = new Map()
  if (!slug) return out
  const prefix = `/${slug}/`

  $('a[href]').each((_, a) => {
    const href = ($(a).attr('href') || '').trim()
    if (!href || href.startsWith('#')) return
    const path = b4sportPath(href)
    if (!path || !path.startsWith(prefix)) return
    const page = path.slice(prefix.length).replace(/[?#].*$/, '').replace(/\/$/, '')
    // One segment only: /<slug>/<race>/<id> is a registration or list page.
    if (!page || page.includes('/')) return
    if (NON_CONTENT_ROUTE.test(page)) return
    const url = `${BASE_URL}${prefix}${page}`
    if (!out.has(url)) out.set(url, $(a).text().trim())
  })
  return out
}

// A menu entry that names a race: a discipline word, or an edition year. The
// informational pages that pad a long menu — Aktualności, Trasa, Nagrody,
// Hotele, Noclegi, Historia — carry neither.
const RACE_LABEL = /\b(bieg\w*|marsz\w*|maraton\w*|polmaraton\w*|cross|rajd\w*|triathlon|duathlon|nordic|mila|mile|sztafeta|grand prix)\b|\b(19|20)\d{2}\b/

// Order content pages so the race pages are read before MAX_CONTENT_PAGES
// runs out. In raw menu order an organizer with a long menu spends the whole
// budget on Aktualności, Trasa, Nagrody and Kontakt, and the race page — the
// only reason to read anything past the index — is never reached. The sort is
// stable, so the menu still decides between two equally race-like pages. The
// last path segment is read alongside the label because the label can be
// empty; the slug is not, or every page on /Biegi_Koszalin_2016/ would look
// like a race.
function rankContentPages(pages) {
  const raceLike = ([url, label]) =>
    RACE_LABEL.test(plainText(`${label} ${url.slice(url.lastIndexOf('/') + 1)}`)) ? 1 : 0
  return [...pages].sort((a, b) => raceLike(b) - raceLike(a))
}

// Section headings every Polish regulamin carries. A menu page or a soft-404
// that only links the word "Regulamin" carries none of them.
const REGULAMIN_MARKERS = [
  'cel imprezy', 'organizator', 'uczestnictw', 'zgloszen', 'zapisy',
  'oplat', 'trasa', 'postanowienia', 'nagrody', 'klasyfikacj', 'termin',
]

/**
 * Verify an HTML regulamin page. CLAUDE.md's URL rule states that a 200 is not
 * proof, because the destination must carry event-specific content. So a page
 * has to pass four checks. It answers with live HTML. Its body holds at least
 * 1500 characters. It shows at least three regulamin section headings. It
 * names at least one distinctive token of this event's name. A page that
 * misses any of them is dropped rather than written.
 *
 * Checked against the live source on 2026-09-11. /Biegi_Koszalin_2016/mile
 * passes. The event page /Biegi_Koszalin_2016/…/13036 fails, although the same
 * menu links the word "Regulamin" from it. The rejected alternative was to
 * trust any same-organizer page that mentions the word. That would have
 * written the event page as the regulamin for every race on the site.
 *
 * @returns {Promise<boolean>}
 */
async function verifyRegulaminPage(url, eventName, { timeoutMs = 10000, fetchImpl = fetch, ownText = false, slug = '' } = {}) {
  let tokens = nameTokens(eventName)
  if (tokens.length === 0) return false
  // ownText: the page is the organizer's /<slug>/regulamin route, picked for
  // want of a link that names the race. The menu around it links every race
  // on the site, so the name is read with the links removed, and every name
  // token the slug does not already carry must appear: a town or a month in
  // the event name is what tells this race's regulamin from a sibling's.
  if (ownText) {
    const rest = tokens.filter(t => !citySlug(slug).includes(t))
    if (rest.length) tokens = rest
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
    })
    if (!res.ok) return false
    if (!(res.headers.get('content-type') || '').toLowerCase().includes('text/html')) return false

    const $ = cheerio.load(await res.text())
    $('script, style, nav, header, footer').remove()
    if (ownText) $('a').remove()
    const text = plainText($('body').text())
    if (text.length < 1500) return false

    const markers = REGULAMIN_MARKERS.filter(m => text.includes(m)).length
    if (markers < 3) return false
    return ownText ? tokens.every(t => text.includes(t)) : tokens.some(t => text.includes(t))
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

// Pick the regulamin for one event from an organizer's candidate list, then
// verify it before returning. Two things make the choice ambiguous. A
// multi-city series such as Formoza exposes one regulamin per city. A single
// organizer often runs several races off one site: Koszalin has a 5000 m
// championship and a mile series. So the event's own name settles the choice
// first, and a city match settles it second. Neither one conclusive means no
// choice at all. Writing the wrong race's regulamin is worse than writing
// none. Returns a verified URL or null.
async function pickRegulamin(candidates, city, eventName, deps = {}) {
  const { verifyPdfFn = verifyPdf, verifyPageFn = verifyRegulaminPage } = deps
  if (!candidates || candidates.length === 0) return null

  let chosen = null

  // Tier 1: distinctive tokens of this event's name. The words on the link
  // itself decide first, and the label of the page it was found on only
  // separates links the words tie on. A race page can link a sibling race's
  // regulamin ("zobacz też Regulamin biegu B"), and that document then wears
  // this page's label without being this page's document — weaker evidence
  // than the link's own text, and it must not displace a link that names the
  // race outright. Either way tier 1 needs an outright winner: a tie means two
  // races share the wording and neither is provable.
  const tokens = nameTokens(eventName)
  const scored = candidates
    .map(c => ({
      c,
      own: tokens.filter(t => c.hay.includes(t)).length,
      ctx: tokens.filter(t => (c.context || '').includes(t)).length,
    }))
    .sort((a, b) => (b.own - a.own) || (b.ctx - a.ctx))
  const [top, next] = scored
  if (top.own + top.ctx > 0 && (!next || top.own > next.own || top.ctx > next.ctx)) {
    chosen = top.c
  }

  // Tier 2: city, for a multi-city series. Unique for the same reason. Reads
  // `hay` only — see collectRegulaminLinks() on why the page label is not in
  // it.
  if (!chosen) {
    const cs = citySlug(city)
    const hits = cs ? candidates.filter(c => c.hay.includes(cs)) : []
    if (hits.length === 1) chosen = hits[0]
  }

  // Tier 3: a lone PDF on an organizer that runs one race. HTML never reaches
  // this tier. A menu link repeats on every page of the site, so being the
  // only candidate proves nothing about which race it covers.
  //
  // "Lone" ignores off-b4sport HTML. Most links off the site that match the
  // word are not race documents at all — a payment provider's "Regulamin
  // serwisu" in a footer is one. Counting one would take a one-race
  // organizer's only PDF away from it, a loss that reading more pages was
  // never meant to cause.
  if (!chosen) {
    const onsite = candidates.filter(c => !c.offsite && !c.added)
    if (onsite.length === 1 && onsite[0].kind === 'pdf') chosen = onsite[0]
  }

  // Tier 4: the organizer's own /<slug>/regulamin route. An organizer that
  // runs one race keeps its regulamin there and links it from the menu as
  // plain "Regulamin", beside a kids' regulamin. The slug puts the race's
  // name into every link, so tier 1 ties and nothing else separates them.
  // Bieg Sylwestrowy in Brzoza published without a regulamin that way. The
  // route is only taken when its own text, the menu removed, names the race:
  // TKKF Koszalin's /regulamin is the Mile Biegowe one, and its menu names
  // every other race on the site.
  if (!chosen) {
    for (const c of candidates) {
      if (c.kind !== 'html' || c.offsite) continue
      const m = (b4sportPath(c.url) || '').match(/^\/([^/?#]+)\/regulamin\/?(?:[?#].*)?$/i)
      if (!m) continue
      return await verifyPageFn(c.url, eventName, { ownText: true, slug: m[1] }) ? c.url : null
    }
    return null
  }
  const ok = chosen.kind === 'html'
    ? await verifyPageFn(chosen.url, eventName)
    : await verifyPdfFn(chosen.url)
  return ok ? chosen.url : null
}

// Forms in the index table whose distance is not a race distance of the event.
// A children's run would read as one more distance of the main race. A timed
// race carries its loop: Ultra Świr lists 15.50 km for its 6h and its 48h.
const KIDS_FORM = /\b(dzieci\w*|kids?|malego|mlodziez\w*|junior\w*)\b/
const TIMED_FORM = /\b\d+\s*(h|godz\w*)\b/

// The #eventList table on /<slug>/index, as form id → distance ("33.00 km" →
// "33km"). Shop items and coach tickets sit in the same table at 0.00 km.
function collectFormDistances($) {
  const out = new Map()
  $('#eventList tr').each((_, tr) => {
    const row = $(tr)
    const id = extractNumericId(row.find('a[href*="/lista_"]').first().attr('href'))
    const m = row.text().match(/Dystans:\s*(\d+(?:[.,]\d+)?)\s*(km|m)\b/i)
    if (!id || !m) return
    const num = parseFloat(m[1].replace(',', '.'))
    const name = plainText(row.find('strong').first().text())
    if (!num || KIDS_FORM.test(name) || TIMED_FORM.test(name)) return
    out.set(id, `${num}${m[2].toLowerCase()}`)
  })
  return out
}

/**
 * Fetch organizer pages per slug and extract:
 * - website: from navbar logo link or footer copyright link (index page)
 * - regulaminCandidates: regulamin links, both PDFs and HTML pages, from the
 *   index page, the dedicated /<slug>/regulamin route (which lists per-city
 *   PDFs for series) AND the organizer's own per-race content pages. Per-event
 *   selection and verification happen later in pickRegulamin().
 * - formDistances: form id → distance, from the table on the index page.
 * - cycling: true when the index page header says the events are bike events.
 *   Nothing else is fetched for such an organizer, scrape() drops its events.
 */
async function fetchOrganizerDetails(orgSlugs) {
  const details = new Map() // orgSlug → { website, regulaminCandidates, formDistances, cycling }
  const cleanUrl = (u) => u ? u.replace(/^https?:\/\/https?:\/\//, 'https://') : u

  for (const slug of orgSlugs) {
    let website = null
    let cycling = false
    let contentPages = new Map()
    let formDistances = new Map()
    const candidates = []

    // 1. Index page — website + any regulamin links present there
    try {
      const res = await fetch(`${BASE_URL}/${slug}/index`, {
        headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
        redirect: 'follow',
      })
      const $ = cheerio.load(await res.text())
      cycling = isCyclingHeader($('.header-title').text())

      const logoLink = $('a:has(img.navbar-logo)').first()
      if (logoLink.length) {
        const href = cleanUrl(logoLink.attr('href') || '')
        if (href && href.startsWith('http') && !SKIP_DOMAINS.test(href)) website = href
      }
      if (!website) {
        $('div.footer a[target="_blank"]').each((_, a) => {
          if (website) return
          const href = cleanUrl($(a).attr('href') || '')
          if (href && href.startsWith('http') && !SKIP_DOMAINS.test(href)) website = href
        })
      }
      candidates.push(...collectRegulaminLinks($, slug))
      contentPages = collectContentPages($, slug)
      formDistances = collectFormDistances($)
    } catch (err) {
      console.error(`[b4sport] Index fetch failed for ${slug}:`, err.message?.slice(0, 100))
    }

    if (cycling) {
      details.set(slug, { website, regulaminCandidates: [], formDistances, cycling })
      console.log(`[b4sport] Detail ${slug}: cycling organizer, events dropped`)
      await new Promise(r => setTimeout(r, 500))
      continue
    }

    // 2. Dedicated regulamin route — lists per-city regulamin PDFs
    try {
      await new Promise(r => setTimeout(r, 300))
      const res = await fetch(`${BASE_URL}/${slug}/regulamin`, {
        headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
        redirect: 'follow',
      })
      if (res.ok) {
        const $ = cheerio.load(await res.text())
        // The route is a candidate itself, linked from the menu or not:
        // pickRegulamin() reads it as the last resort. `added` keeps it out
        // of the lone-PDF count when the menu never linked it, so a one-race
        // organizer's only PDF still wins. A menu link to it was collected
        // from the index first and wins the dedup below, as it always did.
        const route = `${BASE_URL}/${slug}/regulamin`
        candidates.push({ url: route, hay: citySlug(`${slug} regulamin`), context: '', text: 'Regulamin', kind: 'html', offsite: false, added: true })
        candidates.push(...collectRegulaminLinks($, slug))
      }
    } catch (err) {
      console.error(`[b4sport] Regulamin route failed for ${slug}:`, err.message?.slice(0, 100))
    }

    // 3. The organizer's own race pages, race-looking ones first. Read after
    //    the index on purpose: the site menu repeats on every page, so a menu
    //    link already collected above dedups away here and cannot pick up
    //    this page's label.
    const toRead = rankContentPages(contentPages)
      .filter(([url]) => !candidates.some(c => c.url === url))
      .slice(0, MAX_CONTENT_PAGES)
    for (const [url, label] of toRead) {
      try {
        await new Promise(r => setTimeout(r, 300))
        const res = await fetch(url, {
          headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
          redirect: 'follow',
        })
        if (!res.ok) continue
        const $ = cheerio.load(await res.text())
        candidates.push(...collectRegulaminLinks($, slug, label))
      } catch (err) {
        console.error(`[b4sport] Content page failed for ${url}:`, err.message?.slice(0, 100))
      }
    }

    // Dedup candidates by url, ignoring the ?lang= switcher. b4sport renders
    // the same regulamin at ?lang=pl and ?lang=en. Left in, the pair ties on
    // every selection tier, and an organizer whose only regulamin is that
    // route resolves to nothing.
    const seen = new Set()
    const regulaminCandidates = candidates.filter(c => {
      const key = c.url.replace(/[?&]lang=[a-z]{2}\b/i, '')
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })

    details.set(slug, { website, regulaminCandidates, formDistances, cycling })
    console.log(`[b4sport] Detail ${slug}: website=${website || '-'} regulaminCandidates=${regulaminCandidates.length}`)

    // Rate limit
    await new Promise(r => setTimeout(r, 500))
  }

  return details
}

function parseEventCards(html, { today }) {
  const $ = cheerio.load(html)
  const events = []

  $('div.event-soon-card').each((_, el) => {
    const card = $(el)
    const inner = card.find('div.col-12').first()

    // City: first short <p> inside flex-column block
    const city = inner.find('div.d-flex.flex-column p').first().text().trim()

    // Name
    const name = inner.find('h6.font-weight-bolder').first().text().trim()
    if (!name || name.length < 4) return
    // Skip garbage names that are just a year or a number (some organizers misuse the title field)
    if (/^\d{4}$/.test(name)) return

    // Date
    const dateText = inner.find('p.event-date').first().text().trim()
    const date = parseCardDate(dateText)
    if (!date) return
    if (date < today) return

    // Link: either single Dołącz or child list
    const content = inner.find('.event-card-content').first()
    const singleLink = content.find('a.link[href]').first()
    const singleHref = singleLink.attr('href') || ''

    const hiddenList = inner.find('.event-card-hidden-list ul.event-card-list-container').first()

    let registrationPath = null
    let distances = ''
    let formIds = null

    if (hiddenList.length > 0) {
      // Multi-distance card — pick first child link as representative
      const firstChild = hiddenList.find('li a[href]').first()
      registrationPath = firstChild.attr('href') || ''
      distances = extractDistancesFromChildren($, hiddenList)
      formIds = hiddenList.find('li a[href]').map((_, a) => extractNumericId($(a).attr('href'))).get()
    } else if (singleHref && singleHref !== '#') {
      registrationPath = singleHref
    } else {
      return // no usable link
    }

    const registrationUrl = registrationPath.startsWith('http')
      ? registrationPath
      : `${BASE_URL}${registrationPath}`

    // source_id: numeric ID from the (first) registration URL
    const numericId = extractNumericId(registrationUrl)
    if (!numericId) return

    // Skip non-running events
    if (isNonRunningEvent(name, registrationUrl)) return

    events.push({
      name,
      date,
      location: city || '',
      distances,
      registration_url: registrationUrl,
      source: 'b4sport',
      source_id: numericId,
      source_url: registrationUrl,
      form_ids: formIds || [numericId], // every form on the card, not stored
    })
  })

  return events
}

async function fetchInitialPage() {
  const res = await fetch(LIST_URL, {
    headers: { 'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)' },
  })
  const html = await res.text()

  // Extract CSRF token and session cookie for subsequent AJAX calls
  const csrfMatch = html.match(/name="csrf-token"\s+content="([^"]+)"/)
  const csrfToken = csrfMatch ? csrfMatch[1] : null

  const setCookie = res.headers.get('set-cookie') || ''
  // We only need the session cookie portion — forward whatever the server gave us
  const cookies = setCookie
    .split(/,\s*(?=[A-Za-z0-9_\-]+=)/)
    .map(c => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ')

  return { html, csrfToken, cookies }
}

async function fetchNextPage(nextUrl, csrfToken, cookies) {
  const url = nextUrl.includes('all=1') ? nextUrl : `${nextUrl}&all=1`
  const res = await fetch(`${BASE_URL}${url}`, {
    method: 'POST',
    headers: {
      'User-Agent': 'leszy.run/1.0 (lukasz@leszy.run)',
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
      'Accept': 'application/json, text/javascript, */*; q=0.01',
      'Referer': LIST_URL,
      'Cookie': cookies,
    },
    body: new URLSearchParams({ _csrf: csrfToken }).toString(),
  })

  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Walk the listing from `firstUrl`, handing every non-empty HTML fragment to
 * `onFragment`. Returns the number of pages read.
 *
 * `exceededLimit` is advisory and is NOT the end of the list. b4sport raises it
 * while it is still serving events. Measured 2026-09-17, it turned true on the
 * page at offset 40, offset 50 still carried Bolesławiec Run and XV Maraton
 * Wigry 2027, and the listing only ran dry at offset 60. Breaking on the flag
 * dropped that tail on every run, and those source_ids were missing from
 * scraper_b4sport entirely. The list ends where it says it ends: an empty
 * fragment, a missing nextUrl, or a response we cannot read.
 */
async function paginateListing({ firstUrl, fetchPage, onFragment, maxPages = MAX_PAGES, delayMs = 400 }) {
  let nextUrl = firstUrl
  let page = 0

  while (nextUrl && page < maxPages) {
    page++
    const result = await fetchPage(nextUrl)
    if (!result) {
      console.error(`[b4sport] Page ${page}: bad JSON response — stopping`)
      break
    }

    const fragment = result.events || ''
    if (!fragment.trim()) {
      console.log(`[b4sport] Page ${page}: empty — end of list`)
      break
    }

    onFragment(fragment, page)

    if (result.exceededLimit) {
      console.log(`[b4sport] Page ${page}: exceededLimit=true, advisory only, still paging`)
    }

    nextUrl = result.nextUrl || null

    // Rate limit: small delay between AJAX calls
    if (nextUrl && delayMs) await new Promise(r => setTimeout(r, delayMs))
  }

  if (page >= maxPages) console.warn(`[b4sport] Hit the ${maxPages}-page cap, the listing may be truncated`)

  return page
}

/**
 * Which stored row a listing card belongs to.
 *
 * The source_id is the numeric id of the card's registration form, and an
 * organizer reuses one form for every edition of a series, changing only its
 * date. Sianowska Alfa i Omega ran Sianowska 5 on 2026-05-01, 07-18, 09-05 and
 * 12-05 off form 6973, and its Łazy run on 2026-08-01 off form 10192, which had
 * been Bajko Run on 05-31. Skipping every known id froze 6973 at 05-01, so
 * each later edition was dropped as already known (checked against the live
 * listing and the Wayback copy of 2026-07-12, which shows Sianowska 5 on 18
 * July under form 6973).
 *
 * - unknown id: a new row under the form id, as before;
 * - known id on its stored date: skipped, as before;
 * - known id whose stored edition is still ahead: the organizer moved the
 *   date, so the same row is emitted again and updated (`changed`);
 * - known id whose stored edition is over: a new edition, stored under
 *   `<id>-<date>` so the finished edition keeps its own row and its
 *   calendar entry, and the merge and publish treat the new one as a new
 *   event. Once stored, that row is skipped like any other.
 *
 * A known id with no stored row (a source run without knownRows) keeps the old
 * skip rather than re-fetching blind. An edition row that later moves its date
 * gets another `<id>-<date>` row; that is rare and costs one stale duplicate,
 * never a missed race.
 *
 * @returns {{ sourceId: string, known: boolean, changed: boolean }}
 */
function editionKey(ev, knownIds, knownRows, today) {
  const id = ev.source_id
  if (!knownIds.has(id)) return { sourceId: id, known: false, changed: false }
  const stored = knownRows.get(id)
  const storedDate = stored && stored.date ? String(stored.date).slice(0, 10) : null
  if (!storedDate || storedDate === ev.date) return { sourceId: id, known: true, changed: false }
  if (storedDate >= today) return { sourceId: id, known: true, changed: true }
  const edition = `${id}-${ev.date}`
  return { sourceId: edition, known: knownIds.has(edition), changed: false }
}

async function scrape({ knownIds = new Set(), knownRows = new Map() } = {}) {
  const today = new Date().toISOString().split('T')[0]
  const all = []
  const seen = new Set()

  try {
    const { html, csrfToken, cookies } = await fetchInitialPage()
    if (!csrfToken) {
      console.error('[b4sport] Failed to extract CSRF token — aborting')
      return []
    }

    // Parse initial 10
    const initial = parseEventCards(html, { today })
    for (const ev of initial) {
      if (seen.has(ev.source_id)) continue
      seen.add(ev.source_id)
      all.push(ev)
    }
    console.log(`[b4sport] Initial page: ${initial.length} parsed (total: ${all.length})`)

    // Find starting nextUrl from button
    const $ = cheerio.load(html)
    let nextUrl = $('#getNextForAll').attr('data-url') || null

    await paginateListing({
      firstUrl: nextUrl,
      fetchPage: url => fetchNextPage(url, csrfToken, cookies),
      onFragment: (fragment, page) => {
        const parsed = parseEventCards(fragment, { today })
        let added = 0
        for (const ev of parsed) {
          if (seen.has(ev.source_id)) continue
          seen.add(ev.source_id)
          all.push(ev)
          added++
        }
        console.log(`[b4sport] Page ${page}: parsed=${parsed.length} added=${added} (total: ${all.length})`)
      },
    })
  } catch (err) {
    console.error('[b4sport] Scrape failed:', err.message)
    return all
  }

  // Filter against the stored rows. See editionKey() on reused forms.
  const fresh = []
  let moved = 0
  for (const ev of all) {
    const key = editionKey(ev, knownIds, knownRows, today)
    if (key.known && !key.changed) continue
    if (key.changed) moved++
    ev.source_id = key.sourceId
    fresh.push(ev)
  }
  console.log(`[b4sport] Scraped ${all.length} events total (${fresh.length - moved} new, ${moved} moved date, ${all.length - fresh.length} already known)`)

  if (fresh.length === 0) return fresh

  // Step 2: fetch detail pages — one per unique organizer slug
  const orgMap = new Map() // orgSlug → [event indices]
  for (const ev of fresh) {
    const slug = extractOrgSlug(ev.registration_url)
    if (slug) {
      if (!orgMap.has(slug)) orgMap.set(slug, [])
      orgMap.get(slug).push(ev)
    }
  }

  console.log(`[b4sport] Fetching details for ${orgMap.size} unique organizers...`)
  const orgDetails = await fetchOrganizerDetails([...orgMap.keys()])

  // Merge organizer details back into events. Regulamin is chosen per-event
  // (matched on the event's own name, then city) and verified before writing.
  for (const [slug, events] of orgMap) {
    const detail = orgDetails.get(slug)
    if (!detail || detail.cycling) continue
    for (const ev of events) {
      if (detail.website) ev.website = detail.website
      // The first form is not always the main race, so every form counts.
      if (!ev.distances) {
        const found = ev.form_ids.map(id => detail.formDistances.get(id)).filter(Boolean)
        ev.distances = [...new Set(found)].join(', ')
      }
      const regulamin = await pickRegulamin(detail.regulaminCandidates, ev.location, ev.name)
      if (regulamin) ev.regulamin_url = regulamin
      // A row emitted again because its date moved is written whole, so a
      // regulamin or website not found this run would erase the stored one.
      const stored = knownRows.get(ev.source_id)
      if (stored) {
        if (!ev.regulamin_url && stored.regulamin_url) ev.regulamin_url = stored.regulamin_url
        if (!ev.website && stored.website) ev.website = stored.website
      }
    }
  }

  const running = fresh.filter(e => !orgDetails.get(extractOrgSlug(e.registration_url))?.cycling)

  const withWebsite = running.filter(e => e.website).length
  const withRegulamin = running.filter(e => e.regulamin_url).length
  console.log(`[b4sport] Detail enrichment: ${withWebsite}/${running.length} with website, ${withRegulamin}/${running.length} with regulamin`)

  return running
}

export { scrape, editionKey, paginateListing, fetchOrganizerDetails, pickRegulamin, collectRegulaminLinks, collectContentPages, rankContentPages, verifyRegulaminPage, nameTokens, citySlug, registrationSlugWords, isNonRunningEvent }
