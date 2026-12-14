// Deterministic regulamin (rules document) discovery on the row's OWN
// registration page.
//
// WHY THIS EXISTS
// The search step asks Claude to find a regulamin with web queries, but the
// registration page is already known on the row and Polish timing platforms
// link the regulamin straight from it. Reading a page we already have costs
// nothing; a web search costs money and can come back empty.
//
// WYSPOWY ULTRA ŚWIR (2027-06-26, biegigorskie:wyspowy-ultra-swir-2027-06-26)
// is the case that showed it. Its registration_url is
// https://b4sportonline.pl/ultra_swir/, which links the regulamin three times,
// once per distance. The search ran on 2026-09-21, found nothing, and the row
// published with regulamin_url, price_from and price_to all null — prices are
// mined from the regulamin, so a missing regulamin empties them too. Measured
// 2026-09-21: 42 future scraper_all rows had been through the search step with
// a known registration_url and no regulamin_url.
//
// AMBIGUITY IS THE WHOLE PROBLEM
// A b4sport organizer page hosts several editions of a race side by side, and
// biegigorskie sets registration_url to whatever the sign-up cell links — the
// organizer landing page — so two of our rows can carry the SAME
// registration_url. "This page links a Regulamin" is therefore not "this page
// links THIS event's regulamin", not even when it links exactly one. Two
// guards, in this order:
//
//   1. ATTRIBUTION. A candidate is only this row's if the section of the page
//      it sits in names this event (or, failing that, its city) better than
//      any section standing beside it does. This is the same question
//      b4sport.js pickRegulamin() asks, and it is what keeps the autumn
//      edition's rules off the June row even when they are the only rules on
//      the page — a lone candidate still has to beat the Wyspowy section it is
//      sitting next to.
//   2. ONE DOCUMENT. Whatever survives attribution must resolve to a single
//      document: every survivor is fetched and compared byte for byte. Three
//      links to the same file is one document, which is exactly what
//      ultra_swir publishes (all three .odt files share an md5). Two different
//      files is a choice the markup cannot make for us.
//
// Either guard failing returns null and leaves it to the web search. A null
// regulamin costs one empty field; the wrong edition's regulamin costs every
// field the next enricher reads out of it.

import { createHash } from 'crypto'
import * as cheerio from 'cheerio'
import { scoreRegulaminCandidate } from '../../src/lib/pickRegulaminUrl.js'
// The naming rules that tell two races on one organizer's site apart already
// exist, in the scraper that needed them first. Sharing them keeps one
// definition of "a distinctive token of this event's name".
import { nameTokens, citySlug } from '../../src/scrapers/sources/b4sport.js'

const UA = 'leszy.run/1.0 (lukasz@leszy.run)'

// A regulamin may also be a plain HTML page, but on a registration page every
// link is an HTML page, so "it is a document" is what separates the rules file
// from the sign-up form and the results list. This is why the step cannot help
// a platform that serves its rules from an extensionless download URL
// (elektronicznezapisy's /download/<hash>/open) — there the markup gives us
// nothing to separate the two.
const DOCUMENT = /\.(pdf|odt|docx?|rtf)($|[?#])/i

// Elements that label the block that follows them. A b4sport organizer menu
// introduces each edition with a bare <a> above the <ul> of its distances;
// other sites use a heading. An <li> is deliberately NOT a label: the <li>
// before ours is the sibling edition, and pulling its text in is the exact
// confusion this is here to prevent.
const SECTION_LABEL = 'a,h1,h2,h3,h4,h5,h6,strong,b,summary,dt,legend,caption,th'

// Far enough to climb out of a nested menu, short of the whole page. Climbing
// to <body> would give every candidate the same context and tell us nothing.
const MAX_SECTION_DEPTH = 8

// The fingerprint only has to tell two documents apart. verifyPdf.js gets away
// with a HEAD; we cannot, because we compare bytes — so we cap what we pull
// down instead. Two regulamins that agree on their first 2 MB are one document
// as far as this step is concerned.
const MAX_DOC_BYTES = 2 * 1024 * 1024

/**
 * Read a link's place on the page, as two things:
 *
 *   own    — the link's own href and text plus the nearest label above each
 *            block enclosing it. On ultra_swir that reads "Regulamin" ←
 *            "Bieg 43 km" ← "Wyspowy Ultra Świr 2027": the edition the document
 *            is filed under.
 *   rivals — the labels of the blocks standing BESIDE those, which is what a
 *            page hosting more than one event looks like. "Jesienny ULTRA ŚWIR"
 *            is a rival of the link above.
 *
 * A label above us describes us (a page heading covers everything under it); a
 * label inside the block next to us describes something else. That is the whole
 * distinction, and it is what lets a single regulamin on a two-edition page be
 * refused.
 *
 * Both sides are normalised the way b4sport normalises its haystacks.
 */
function readSection($, a) {
  const href = $(a).attr('href') || ''
  let decoded = href
  try { decoded = decodeURIComponent(href) } catch { /* leave it encoded */ }
  const own = [decoded, $(a).text()]
  const rivals = []
  let branch = $(a)
  for (let depth = 0; depth < MAX_SECTION_DEPTH; depth++) {
    const label = branch.prevAll(SECTION_LABEL).first()
    if (label.length) own.push(label.text())
    branch.siblings().not(SECTION_LABEL).each((_, block) => {
      $(block).find(SECTION_LABEL).each((__, l) => rivals.push(citySlug($(l).text())))
    })
    collectBareLabelRivals($, branch, rivals)
    branch = branch.parent()
    if (!branch.length || branch[0].tagName === 'body') break
  }
  const text = own.join(' ')
  // The same without the link's host. A site named after its town
  // (sp4.grajewo.com) puts the town in every file it hosts, so the city tier
  // reads this one: on 2026-12-08 the school's STATUT pdf became the regulamin of
  // the Grajewo run it hosted a poster for.
  // Protocol-relative hrefs (//host/x.pdf) carry the host without a scheme.
  const hostless = own.with(0, decoded.replace(/^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/]+/i, ''))
  return {
    own: citySlug(text),
    // The words the section's headings and the link's own text name, without
    // the href (an upload path is no race's name). attributableCandidates reads
    // them to tell another edition of a series apart.
    labelWords: nameTokens(own.slice(1).join(' ')),
    ownPath: citySlug(hostless.join(' ')),
    // Editions of one race most often differ by nothing but the year, which
    // nameTokens() drops on purpose (a bare number tells two races apart about
    // as often as it confuses them). Kept separately so it can be checked
    // against the row's date, on text that still has its word boundaries.
    years: [...new Set(text.match(/\b20\d{2}\b/g) || [])],
    rivals: rivals.filter(Boolean),
  }
}

/**
 * The rivals a flat page states as bare siblings rather than inside a block.
 *
 * `<h2>…</h2><div>…</div><h2>…</h2><div>…</div>` introduces every section with
 * a heading that stands BESIDE our block instead of wrapping it, so the scan
 * for labels inside sibling blocks cannot reach it and the section next door
 * loses its voice. That layout is at least as common as the nested menu, and
 * on it a candidate could be disowned by nothing at all.
 *
 * Which of them count:
 *
 *   after us: a label heads what follows it, so every one of them heads a
 *               later section.
 *   before us: readSection() adopts the nearest as our own, and labels
 *               touching it are the rest of one heading stack (<h1> page title
 *               above an <h2> section). A label only becomes a rival once a
 *               block stands between it and the label we adopted: that block
 *               is what it heads. Without that rule `<h1>` above `<div>x</div>`
 *               above us would be read as a rival naming us better than we
 *               name ourselves, and the city tier tolerates no tie.
 */
function collectBareLabelRivals($, branch, rivals) {
  branch.nextAll(SECTION_LABEL).each((_, l) => rivals.push(citySlug($(l).text())))

  let adoptedOwn = false
  let blockBetween = false
  branch.prevAll().each((_, el) => {
    if (!$(el).is(SECTION_LABEL)) {
      blockBetween = true
      return
    }
    if (adoptedOwn && blockBetween) rivals.push(citySlug($(el).text()))
    adoptedOwn = true
  })
}

/**
 * Collect the document links on a page that declare themselves a regulamin,
 * in DOM order, absolute and deduplicated. Each carries the section it sits in
 * so it can be attributed to a row later.
 *
 * The href alone is not enough: b4sport stores uploads under an opaque hash
 * (/users-folder/1104/files/63269af0….odt), so only the anchor text says what
 * the file is. scoreRegulaminCandidate applies the project rule — a link is
 * the regulamin only if it says so, and never an oświadczenie, a klauzula RODO
 * or a course map.
 *
 * @param {string} html
 * @param {string} baseUrl  resolve relative hrefs against this
 * @returns {Array<{url: string, own: string, years: string[], rivals: string[]}>}
 */
export function collectRegulaminDocLinks(html, baseUrl) {
  const $ = cheerio.load(html)
  const seen = new Set()
  const out = []

  $('a[href]').each((_, a) => {
    const href = ($(a).attr('href') || '').trim()
    if (!href || !DOCUMENT.test(href)) return
    const score = scoreRegulaminCandidate({ href, text: $(a).text() })
    if (score === null || score < 1) return

    let url
    try { url = new URL(href, baseUrl).toString() } catch { return }
    if (seen.has(url)) return
    seen.add(url)
    out.push({ url, ...readSection($, a) })
  })

  return out
}

/**
 * Keep only the candidates this row can claim.
 *
 * The same two tiers b4sport.js pickRegulamin() uses — distinctive tokens of
 * the event's name, then the city — but asked against the page's own sections
 * rather than only against the other candidates. That difference is the point.
 * pickRegulamin() picks the best of a set gathered FOR an event, so a lone
 * candidate is safe to take. Here nothing promises this row's regulamin is on
 * the page at all: the page may host a sibling edition and carry only ITS
 * rules, and a lone candidate would sail through any comparison between
 * candidates. So no rival section beside a candidate may name our row BETTER
 * than the section holding it does — "Wyspowy Ultra Świr 2027" beats "Jesienny
 * ULTRA ŚWIR", and the autumn edition's lone regulamin loses to the Wyspowy
 * section it sits next to. A tie is not held against a candidate: on a
 * one-event page the page title repeats the event name, and that is the page
 * agreeing with us, not a rival.
 *
 * Ties are where the year earns its place. Two editions of one race differ by
 * nothing else, so a section that names a year has to name this row's.
 *
 * @param {Array<{url: string, own: string, years: string[], rivals: string[]}>} candidates
 * @param {object} row  needs name and date, and location for the city tier
 * @returns {Array} the subset this row can claim, possibly empty
 */
// Words a section heading or link carries that name no race.
const DOC_WORDS = new Set([
  'regulamin', 'regulaminu', 'regulaminy', 'dokument', 'dokumenty', 'dokumentow',
  'pobrania', 'pobierz', 'zapisy', 'zapisow', 'informacje', 'plik', 'pliki',
  'lista', 'uczestnikow', 'wyniki', 'trasa', 'trasy', 'mapa', 'start',
])

// A section that misses one of the row's words AND names a word of its own is
// another race of the same series. On 2026-12-14 Turbacz Summer Trail
// (2027-07-03) took the "Turbacz Winter Trail 2027" regulamin: the section named
// two of its three words, and "winter" was the word that said it was not ours.
// A word sharing its first five letters with a row word is the same word
// declined (Wiosenny / Wiosennego), not a rival.
function namesAnotherRace(candidate, tokens) {
  const ours = w => tokens.some(t => t === w || (t.length >= 5 && w.length >= 5 && t.slice(0, 5) === w.slice(0, 5)))
  return (candidate.labelWords || []).some(w => !DOC_WORDS.has(w) && !ours(w))
}

export function attributableCandidates(candidates, row) {
  const year = String(row?.date || '').slice(0, 4)
  // A section that dates itself has to agree with the row. One that names no
  // year at all says nothing either way and is left to the name tiers.
  const rightYear = c => !year || c.years.length === 0 || c.years.includes(year)
  const dated = candidates.filter(rightYear)

  const tokens = nameTokens(row?.name)
  if (tokens.length > 0) {
    const hits = hay => tokens.filter(t => hay.includes(t)).length
    const named = dated.filter(c => {
      const own = hits(c.own)
      if (own > 0 && own < tokens.length && namesAnotherRace(c, tokens)) return false
      return own > 0 && c.rivals.every(r => hits(r) <= own)
    })
    if (named.length > 0) return named
  }

  // Tier 2: city, for a multi-city series that names its files by town. Two
  // letters would match half the page, so require a real name.
  const city = citySlug(row?.location)
  if (city.length >= 3) {
    const placed = dated.filter(c =>
      (c.ownPath ?? c.own).includes(city) && !c.rivals.some(r => r.includes(city)))
    if (placed.length > 0) return placed
  }

  return []
}

/**
 * Fetch a URL and consume its body, all under one abort timer. The timer has
 * to outlive the headers: fetch() resolves as soon as the response line is in,
 * so clearing it there leaves a server that sends headers and then stalls on
 * the body free to hang the whole run.
 *
 * @param {Function} consume  (res, contentType) => value|null, awaited inside
 */
async function fetchWithin(url, { fetchImpl, timeoutMs }, consume) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': UA },
    })
    if (!res.ok) return null
    const contentType = (res.headers.get('content-type') || '').toLowerCase()
    return await consume(res, contentType)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Read at most `limit` bytes of a response body, then hang up. */
async function readCapped(res, limit) {
  const reader = res.body?.getReader?.()
  if (!reader) return Buffer.from(await res.arrayBuffer()).subarray(0, limit)

  const chunks = []
  let total = 0
  try {
    while (total < limit) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(Buffer.from(value))
      total += value.length
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks).subarray(0, limit)
}

/**
 * Fetch one candidate and return a fingerprint of its bytes, or null if it is
 * not a live document. b4sport serves .odt as application/octet-stream and
 * other hosts serve PDFs under half a dozen types, so we do not require a
 * particular one — we only refuse text/html, which is what a soft 404 or a
 * login redirect answers with.
 */
async function documentFingerprint(url, opts) {
  return fetchWithin(url, opts, async (res, contentType) => {
    if (contentType.includes('text/html')) return null
    const bytes = await readCapped(res, opts.maxDocBytes)
    if (bytes.length === 0) return null
    return createHash('sha1').update(bytes).digest('hex')
  })
}

/**
 * Find this row's regulamin among the document links of a page we already
 * hold. Returns a fetch-verified URL, or null when the page links none, links
 * none this row can claim, or links more than one distinct document.
 *
 * Two kinds of page are asked this question, and they fail in the same way, so
 * they get the same answer:
 *
 *   a registration page, which links the rules beside the sign-up form; and
 *   a regulamin_url that turns out to be a WRAPPER: an HTML page whose whole
 *     body is a heading and a link to the document, which is how a WordPress
 *     site publishes rules written in Word. Its own text reads as no regulamin
 *     at all, so attribution is the only thing standing between the row and
 *     whatever else the site links: on an elektronicznezapisy page the only
 *     documents are the PORTAL's terms of service and privacy policy, and the
 *     terms carry the word regulamin in their filename.
 *
 * @param {string} html     the page's markup
 * @param {string} pageUrl  where it came from, for resolving relative hrefs
 * @param {object} row      needs name and date, and location for the city tier
 * @param {object} [deps]   see resolveRegistrationPageRegulamin
 */
export async function resolveRegulaminFromPageHtml(html, pageUrl, row, deps = {}) {
  const {
    fetchImpl = fetch,
    timeoutMs = 10000,
    maxCandidates = 6,
    maxDocBytes = MAX_DOC_BYTES,
  } = deps
  const opts = { fetchImpl, timeoutMs, maxDocBytes }

  const candidates = collectRegulaminDocLinks(html, pageUrl)
  if (candidates.length === 0 || candidates.length > maxCandidates) return null

  const mine = attributableCandidates(candidates, row)
  if (mine.length === 0) return null

  let fingerprint = null
  for (const c of mine) {
    const seen = await documentFingerprint(c.url, opts)
    if (!seen) return null
    if (fingerprint === null) fingerprint = seen
    else if (seen !== fingerprint) return null
  }

  return mine[0].url
}

// A link whose text opens with the word: "Regulamin - XVIII Koszaliński Bieg
// Górski". On a registration page that is a title, not a sentence like
// "Akceptuję regulamin" or "Regulamin i zapisy" sitting on the sign-up form.
const REGULAMIN_TITLE = /^\s*regulamin\s*[-–:]/i

const bareHost = url => new URL(url).hostname.replace(/^www\./, '')

// Words, lowercased and stripped of diacritics. Tokens are matched as word
// prefixes ("koszalinski" in "koszalinskiego"), never as substrings of one
// glued slug, where "xvii" sits inside "xviii".
const wordsOf = text => String(text || '').split(/[^\p{L}\p{N}]+/u).map(citySlug).filter(Boolean)

// The edition: a Roman numeral up to LXXXIX, or a leading number ("4. MP").
// A lone "i" counts only as the first word; elsewhere it is the conjunction.
const ROMAN = /^(?=[ivxl])l?x{0,3}(?:ix|iv|v?i{0,3})$/
const editionOf = text => {
  const ws = wordsOf(text)
  return ws.filter((w, i) => (ROMAN.test(w) && (w !== 'i' || i === 0)) || (i === 0 && /^\d+$/.test(w)))
    .sort().join(' ')
}

/**
 * The regulamin a hub publishes as a plain HTML page, titled with the race it
 * belongs to.
 *
 * XVIII KOSZALIŃSKI BIEG GÓRSKI (2027-04-10, herkules:4350) is the case. Its
 * registration_url is the B4Sport white-label hub https://biegikoszalin.eu/,
 * whose menu reads "Regulamin - XVIII Koszaliński Bieg Górski",
 * "Regulamin - 4. MP MASTERS W BIEGU GÓRSKIM" and
 * "Regulamin - XVII Koszaliński Bieg Sylwestrowy", each a page on the same
 * host. No file anywhere, so the document scan above had nothing to claim and
 * the row published with regulamin_url, prices, distances and deadline null.
 *
 * Every link is an HTML page, so the guards are stricter than for documents:
 *
 *   - same host as the page, so a portal's own terms elsewhere never count;
 *   - the link's own text carries EVERY distinctive token of the row's name,
 *     because siblings on one hub share the city and the word "Bieg";
 *   - when the row's name carries an edition (XVIII), the link names the same
 *     one, so last year's regulamin never lends this year its prices;
 *   - exactly one such page;
 *   - fetched, it is HTML and its own text, with every link and the menu
 *     removed, names the event and the row's year. The hub template repeats
 *     the menu, "Regulamin - XVIII Koszaliński Bieg Górski" included, on
 *     every page, and an unknown path answers 200, so the full body text
 *     would name the event on any page of the site.
 *
 * @returns {Promise<string|null>}
 */
async function resolveRegulaminPageLink(html, pageUrl, row, opts) {
  const tokens = nameTokens(row?.name)
  if (tokens.length === 0) return null
  const names = text => {
    const ws = wordsOf(text)
    return tokens.every(t => ws.some(w => w.startsWith(t)))
  }
  const edition = editionOf(row?.name)
  const year = String(row?.date || '').slice(0, 4)

  let host
  try { host = bareHost(pageUrl) } catch { return null }

  const $ = cheerio.load(html)
  const found = new Set()
  $('a[href]').each((_, a) => {
    const href = ($(a).attr('href') || '').trim()
    const text = $(a).text()
    if (!href || DOCUMENT.test(href) || !REGULAMIN_TITLE.test(text)) return
    const score = scoreRegulaminCandidate({ href, text })
    if (score === null || score < 1 || !names(text)) return
    if (edition && editionOf(text.replace(REGULAMIN_TITLE, '')) !== edition) return
    let url
    try { url = new URL(href, pageUrl); url.hash = '' } catch { return }
    if (!/^https?:$/.test(url.protocol) || bareHost(url.toString()) !== host) return
    found.add(url.toString())
  })
  if (found.size !== 1) return null

  const [url] = found
  const body = await fetchWithin(url, opts, (res, contentType) =>
    contentType.includes('text/html') ? res.text() : null)
  if (!body) return null
  const $page = cheerio.load(body)
  $page('script, style, nav, header, footer, a').remove()
  const own = $page('body').text()
  if (!names(own)) return null
  if (/^\d{4}$/.test(year) && !own.includes(year)) return null
  return url
}

/**
 * Find the regulamin linked from a scraper_all-shaped row's own registration
 * page. Returns a fetch-verified URL, or null when the page links none, links
 * none this row can claim, links more than one distinct document, or will not
 * load.
 *
 * @param {object} row  needs registration_url, and name/location to claim a link
 * @param {object} [deps]
 * @param {Function} [deps.fetchImpl]
 * @param {number}   [deps.timeoutMs]
 * @param {number}   [deps.maxCandidates]  above this the page is a document
 *                                         index, not an event page
 * @param {number}   [deps.maxDocBytes]
 */
export async function resolveRegistrationPageRegulamin(row, deps = {}) {
  const { fetchImpl = fetch, timeoutMs = 10000, maxDocBytes = MAX_DOC_BYTES } = deps
  const pageUrl = row?.registration_url
  if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return null

  const html = await fetchWithin(pageUrl, { fetchImpl, timeoutMs, maxDocBytes }, (res, contentType) =>
    contentType.includes('text/html') ? res.text() : null)
  if (!html) return null

  return await resolveRegulaminFromPageHtml(html, pageUrl, row, deps)
    || resolveRegulaminPageLink(html, pageUrl, row, { fetchImpl, timeoutMs, maxDocBytes })
}
