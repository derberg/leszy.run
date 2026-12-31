// The sign-up link a regulamin states.
//
// "Zgłoszenia przyjmowane są wyłącznie poprzez formularz zgłoszeniowy na
// stronie https://www.cronochip.pl/42-bieg-sylwestrowy" is the organizer's own
// declaration, yet step 8.1 read that document for 42 Bieg Sylwestrowy
// (maratonypolskie:91888, 2026-12-31), filled the price and the deadline, and
// left registration_url null.
//
// Read from the text, not asked of the model: a link is either in the sentence
// about sign-up or it is not. An empty field is better than a wrong one, so
// anything doubtful gives null: two different links, a home page, a platform's
// list of every event (ultimasport.pl/zapisy/), a link that names another year.

import * as cheerio from 'cheerio'
import { htmlToText, isDocumentAddress, FETCH_HEADERS } from './regulaminDocument.js'
import { SIGNUP_HOSTS } from './verify-url.js'
import { isSearchOrMapUrl, isSiteRoot } from '../../src/lib/notEventUrl.js'

const SIGNUP = /zg[łl]osze[nń]|zg[łl]asza|zapis(?:y|u|ów|ow|ach|ać|ac)(?!\p{L})|zapisz|rejestrac/giu
// What else a sentence can send the reader to a page for. Counts only after
// the last sign-up word: "Zgłoszenia do 10.12, wyniki na stronie …".
const OTHER = /wynik|regulamin|polityk|prywatno|rodo(?!\p{L})|ustaw|rozporz|p[łl]atno|op[łl]at|wp[łl]at|przelew|reklamac|protest|mapa|nocleg|wolontari|dzieci|lista startowa|listy startowe/iu
const NOT_SIGNUP_PATH = /wynik|result|regulamin|polityk|prywatno|privacy|rodo|lista|startlist|dzieci|zasady/i
const SOCIAL = /(^|\.)(facebook|fb|instagram|youtube|youtu|twitter|x|tiktok|strava)\.(com|be|me)$/
// A collection for charity: V Lubliniecki Bieg WOŚP's regulamin links its own.
const COLLECTION = /(^|\.)(eskarbonka\.wosp\.org\.pl|siepomaga\.pl|zrzutka\.pl|pomagam\.pl)$/
// A path made only of these names no event.
const GENERIC = /^(pl|zapisy|zapisz-sie|zgloszeni[ae]|rejestracja|formularz|registration|register|signup|events?|wydarzeni[ae]|zawody|kalendarz|startmeta|index)(\.(php|html?))?$/i

const URL_IN_TEXT = /(?:https?:\/\/|www\.)[^\s<>"'„”»()[\]]+/giu
const MAX_CONTEXT = 300

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' } }
const under = (host, parent) => host === parent || host.endsWith(`.${parent}`)
const keyOf = (u) => u.replace(/#.*$/, '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '').toLowerCase()

// The page's text with each link's address written after its label.
function textWithLinks(html, baseUrl) {
  const $ = cheerio.load(html)
  $('a[href]').each((_, a) => {
    let url
    try { url = new URL($(a).attr('href').trim(), baseUrl) } catch { return }
    if (!/^https?:$/.test(url.protocol)) return
    const label = $(a).text().trim()
    $(a).text(/^(https?:|www\.)/i.test(label) ? ` ${url} ` : `${label} ${url} `)
  })
  return htmlToText($.html(), { contentOnly: true })
}

// The words of the same sentence before the link. A page has a line per block;
// a PDF wraps its sentences over lines, so there only a blank line or a list
// marker ends one. A link alone on its line belongs to the line above it.
function sentenceBefore(text, index, isPage) {
  const end = isPage
    ? /\n|[.!?]\s+(?=\p{Lu})/u
    : /\n\s*\n|\n\s*(?:[•●▪*–-]|\d{1,2}[.)]|[a-z][.)])\s|[.!?]\s+(?=\p{Lu})/u
  const parts = text.slice(Math.max(0, index - MAX_CONTEXT), index).split(end).filter((p) => p.trim())
  return parts.pop() || ''
}

function aboutSignup(sentence) {
  const last = [...sentence.matchAll(SIGNUP)].pop()
  return !!last && !OTHER.test(sentence.slice(last.index))
}

// A PDF breaks a long address over two lines, and half an address is a wrong
// one that a host answering 403 would not give away.
function isCutByLineBreak(url, rest) {
  if (!/^[ \t]*\r?\n/.test(rest)) return false
  return /[-_=&?%]$/.test(url) || /^\s*[\p{L}\d]+[-_/=]\S/u.test(rest)
}

function namesNoEvent(url, ownHosts) {
  const { pathname, search } = new URL(url)
  if (search || !pathname.split('/').filter(Boolean).every((s) => GENERIC.test(s))) return false
  // The organizer's own /zapisy is the sign-up page; a platform's lists
  // every event it serves.
  const host = hostOf(url)
  return SIGNUP_HOSTS.some((h) => under(host, h)) || !ownHosts.some((h) => under(host, h) || under(h, host))
}

// The address carries a roman numeral and it is not this edition's: XXI Śląski
// Maraton Noworoczny's regulamin still links dostartu.pl/xx-jubileuszowy-….
// One letter is skipped, it can be a word or an id.
const romans = (s) => s.toLowerCase().match(/(?<![\p{L}\d])[ivxl]{2,}(?![\p{L}\d])/gu) || []
function namesOtherEdition(url, name) {
  const inUrl = romans(new URL(url).pathname)
  const inName = romans(String(name || ''))
  return inUrl.length > 0 && inName.length > 0 && !inUrl.some((n) => inName.includes(n))
}

/**
 * The one sign-up link the document states, or null.
 *
 * @param {{ text?: string, html?: string, pageUrl?: string, resolvedUrl?: string }} doc  from acquireRegulamin()
 * @param {{ name?: string, date?: string, regulamin_url?: string, website?: string }} row
 * @returns {string|null}
 */
export function statedSignupLink(doc, row) {
  const own = [row.regulamin_url, doc.pageUrl, doc.resolvedUrl, row.website].filter(Boolean)
  const ownKeys = new Set(own.map(keyOf))
  const ownHosts = own.map(hostOf).filter(Boolean)
  const year = String(row.date || '').slice(0, 4)
  const text = doc.html ? textWithLinks(doc.html, doc.pageUrl || row.regulamin_url) : (doc.text || '')

  const found = new Map()
  for (const m of text.matchAll(URL_IN_TEXT)) {
    if (!aboutSignup(sentenceBefore(text, m.index, !!doc.html))) continue
    const raw = m[0].replace(/[.,;:!?]+$/, '')
    if (!doc.html && isCutByLineBreak(m[0], text.slice(m.index + m[0].length))) continue
    const url = /^www\./i.test(raw) ? `https://${raw}` : raw
    if (!hostOf(url) || ownKeys.has(keyOf(url))) continue
    if (isSiteRoot(url) || isSearchOrMapUrl(url) || isDocumentAddress(url)) continue
    if (SOCIAL.test(hostOf(url)) || COLLECTION.test(hostOf(url)) || NOT_SIGNUP_PATH.test(new URL(url).pathname)) continue
    if (namesNoEvent(url, ownHosts) || namesOtherEdition(url, row.name)) continue
    const years = url.match(/(?<!\d)20\d{2}(?!\d)/g)
    if (years && year && !years.includes(year)) continue
    if (!found.has(keyOf(url))) found.set(keyOf(url), url)
  }
  return found.size === 1 ? [...found.values()][0] : null
}

/**
 * Is the stated link dead? Only 404, 410, no answer at all, or a redirect to a
 * home page says so. The organizer declared the link, so a host that refuses
 * scripts (cronochip.pl answers 403) does not cost the row its sign-up.
 */
export async function isDeadLink(url) {
  try {
    const res = await fetch(url, { headers: FETCH_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(30000) })
    await res.body?.cancel()
    return res.status === 404 || res.status === 410 || (res.redirected && isSiteRoot(res.url))
  } catch {
    return true
  }
}
