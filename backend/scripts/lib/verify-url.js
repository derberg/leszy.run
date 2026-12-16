import { execSync } from 'child_process'
import { writeFileSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import * as cheerio from 'cheerio'
import { raceKindConflict } from '../../src/lib/raceKind.js'
import { acquireRegulamin, fetchDoc, htmlToText } from './regulaminDocument.js'
import { dateMentions } from './dateMentions.js'
import { renderPage, looksNotFound } from './renderedPage.js'

// Second opinion on a URL that a web search produced. Only search-derived
// candidates come here: a scraper column is the organizer's own declaration,
// and resolveDostartuRegulamin derives its URL deterministically and fetches it.
//
// The verifier runs as its own `claude -p` process with WebFetch and WITHOUT
// WebSearch. It can only fetch and judge the URLs handed to it, so it cannot
// answer with a URL of its own, and it holds no record of why the first agent
// chose the candidate. Granting WebSearch here would collapse the two roles
// back into one agent grading its own work, which is the failure this module
// exists to break.
const ALLOWED_TOOLS = 'WebFetch'

// Verdict names match parse_verdict() in enricher/enricher/steps/audit_verdict.py
// so both pipelines report the same three outcomes.
const ALLOWED_VERDICTS = new Set(['match', 'mismatch', 'uncertain'])

// How much of a locally read document goes into the prompt.
const LOCAL_TEXT_CHARS = 12000

export function buildVerifyPrompt(event, urls, localTexts = {}) {
  const year = (event.date || '').slice(0, 4)
  const fields = Object.keys(urls)
  const urlBlock = fields.map(f => `  ${f}: ${urls[f]}`).join('\n')
  // WebFetch cannot read a .docx, a Google Doc or a Drive file, so those are
  // read here and handed over as text (Zimowy Bieg Zbója's .docx regulamin,
  // 2026-12-14, came back "uncertain" and was dropped).
  const localBlock = fields
    .filter(f => localTexts[f])
    .map(f => `  ${f} (read for you; do not fetch this URL, judge this text):\n${String(localTexts[f]).slice(0, LOCAL_TEXT_CHARS)}`)
    .join('\n\n')
  const shape = fields
    .map(f => `  "${f}": { "verdict": "match" | "mismatch" | "uncertain", "confidence": 0.0-1.0, "reasoning": "one short sentence citing evidence from the page" }`)
    .join(',\n')

  return `You are checking whether each URL below really belongs to one specific Polish running event. Another agent proposed these URLs. Your job is to confirm or reject them, not to find better ones.

EVENT
  name: ${event.name}
  date: ${event.date}
  year: ${year || '(unknown)'}
  city: ${event.location || '(unknown)'}
  voivodeship: ${event.voivodeship || '(unknown)'}
  known distances: ${event.distances || '(unknown)'}

URLS TO CHECK
${urlBlock}
${localBlock ? `\nDOCUMENT TEXT\n${localBlock}\n` : ''}
METHOD
  Fetch every URL above that has no DOCUMENT TEXT. For a PDF, read its text. Then
  judge each one on its own.

  Return "match" only when all three of these hold on the fetched page:
    1. The event name appears, allowing for Polish letter folding (a for ą, c for ć,
       e for ę, l for ł, n for ń, o for ó, s for ś, z for ź and ż) and for at least
       80% token overlap with the name above.
    2. The year ${year || 'of the event'} appears, or the page states the full event date.
    3. The city appears, or the page names a location within a few kilometres of it.

  Return "mismatch" when any of these is true:
    - The page describes a previous or later edition of the same race. A page for the
      same name in a different year is a mismatch, not a match. This is the single
      most common error, so check the year on every page before answering.
    - The page describes a different race, or is a news article.
    - The page is an aggregator listing rather than the event's own registration or
      rules document (maratonypolskie.pl, kalendarzbiegowy.pl, zawodybiegowe.pl,
      zapisysportowe.pl and similar).
    - The page does not load, returns an error, or shows a generic login or search
      screen with no event content.

  What the page must BE, on top of belonging to the event:
    - For a registration_url the page must let a runner sign up for THIS edition: a
      registration form, a sign-up button or embedded form, or the race's entry on a
      registration platform. A news article, announcement or description of the race
      that does not itself offer sign-up is a "mismatch", even when it is about this
      race (Suwałki and Nałęczów got such pages on 2026-12-14).
    - For a regulamin_url the page must BE the rules document of this race. A page that
      lists several regulamins (of different races or editions) without being one of
      them is a "mismatch".
  A page that shows another year or another edition number and not ${year || 'the event\'s year'}
  is a "mismatch". If the page states no year at all, judge by the other evidence
  ("uncertain" if unclear).

  Return "uncertain" only when the page loads and you genuinely cannot tell.

RULES
  Do not search the web. Judge only the URLs listed above.
  Do not propose a replacement URL. A rejection is a complete answer.

OUTPUT - return ONLY valid JSON, no other text:
{
${shape}
}`
}

export function parseVerdicts(raw, fields) {
  const out = {}
  let parsed = null
  const text = typeof raw === 'string' ? raw : ''
  const cleaned = text.replace(/```json\s*/g, '').replace(/```\s*/g, '')
  const match = cleaned.match(/\{[\s\S]*\}/)
  if (match) {
    try {
      parsed = JSON.parse(match[0])
    } catch {
      parsed = null
    }
  }

  for (const field of fields) {
    const entry = parsed?.[field]
    const verdict = entry?.verdict
    // A field the verifier skipped, or answered with a name we do not recognise,
    // is not evidence of a match. Dropping the candidate keeps the column empty,
    // which a later run can retry. Keeping it would write the exact unchecked
    // URL this module exists to stop.
    if (!ALLOWED_VERDICTS.has(verdict)) {
      out[field] = {
        verdict: 'mismatch',
        confidence: 0,
        reasoning: parsed === null
          ? 'Verifier returned no parseable JSON.'
          : `Verifier returned no usable verdict for ${field}.`,
      }
      continue
    }
    const confidence = typeof entry.confidence === 'number'
      ? Math.min(1, Math.max(0, entry.confidence))
      : 0
    out[field] = {
      verdict,
      confidence,
      reasoning: typeof entry.reasoning === 'string' ? entry.reasoning : '',
    }
  }
  return out
}

function runClaudeVerify(prompt) {
  const promptFile = join(tmpdir(), `verify-prompt-${Date.now()}.txt`)
  try {
    writeFileSync(promptFile, prompt, 'utf-8')
    // Same isolation as callClaude in run-enrich-search.js: without
    // --setting-sources "" and --strict-mcp-config, a Stop hook from the
    // interactive setup replaces the final message, so response.result carries
    // the hook's text instead of the verdict JSON and every field is rejected.
    const raw = execSync(
      `cat "${promptFile}" | claude -p --setting-sources "" --strict-mcp-config --allowedTools "${ALLOWED_TOOLS}" --model sonnet --output-format json`,
      { encoding: 'utf-8', timeout: 300000, maxBuffer: 2 * 1024 * 1024, cwd: tmpdir() }
    )
    const response = JSON.parse(raw)
    return {
      text: response.result || '',
      costUsd: response.total_cost_usd || 0,
      inputTokens: (response.usage?.input_tokens || 0) + (response.usage?.cache_read_input_tokens || 0),
      outputTokens: response.usage?.output_tokens || 0,
    }
  } finally {
    try { unlinkSync(promptFile) } catch {}
  }
}

// plus-timing.pl answers every automated client with a JavaScript challenge
// ("Please wait while your request is being verified..."), so the verifier
// never sees the form and rejected every one, zuk-2027 and
// recordowa-dziesiatka-2027 among them (2026-11-09). Its form addresses name the
// edition, and the operator ruled (2026-11-10) that a /zgloszenia/ address
// carrying the event's year is that edition's form. Same rule as
// is_plus_timing_form_for_event_year() in enricher/enricher/steps/verify.py.
// The challenge is never bypassed.
export function isPlusTimingFormForEventYear(url, event) {
  const year = String(event?.date || '').slice(0, 4)
  if (!url || !/^\d{4}$/.test(year)) return false
  let parts
  try { parts = new URL(url) } catch { return false }
  const host = parts.hostname.toLowerCase().replace(/^www\./, '')
  if (host !== 'plus-timing.pl') return false
  const segs = parts.pathname.split('/').filter(Boolean)
  if (segs.length < 2 || segs[0].toLowerCase() !== 'zgloszenia') return false
  return new RegExp(`(?<!\\d)${year}(?!\\d)`).test(segs[1])
}

// --- What the page is, decided before the model (2026-12-14 audit) ----------

const DOC_PATH = /\.(pdf|docx?|odt)$/i

/** A document WebFetch cannot read as a page: a file, a Drive file or folder, a Google Doc. */
export function isDocumentUrl(url) {
  let u
  try { u = new URL(url) } catch { return false }
  const host = u.hostname.toLowerCase()
  if (DOC_PATH.test(decodeURIComponent(u.pathname))) return true
  if (host === 'drive.google.com') return /\/file\/d\/|\/drive\/folders\/|^\/uc$/.test(u.pathname) || u.searchParams.has('id')
  if (host === 'docs.google.com') return /^\/document\/(u\/\d+\/)?d\//.test(u.pathname)
  return false
}

// A local read shorter than this is a script shell or an error page, not content.
const MIN_READ_CHARS = 200

/**
 * Read a candidate here, with the tools run-enrich-from-regulamin.js uses.
 * @returns {Promise<{ok: boolean, kind?: string, text?: string, html?: string, error?: string}>}
 */
export async function readPageLocally(url) {
  try {
    if (isDocumentUrl(url)) {
      const doc = await acquireRegulamin(url, null, { followWrapper: false })
      if (doc.path) { try { unlinkSync(doc.path) } catch {} }
      if (doc.error) return { ok: false, error: doc.error }
      const text = doc.text || ''
      return { ok: text.trim().length >= MIN_READ_CHARS, kind: 'document', text }
    }
    const page = await fetchDoc(url)
    if (page.error) return { ok: false, error: page.error }
    const text = page.html ? htmlToText(page.html, { contentOnly: true }) : (page.text || '')
    return { ok: text.trim().length >= MIN_READ_CHARS, kind: page.kind, text, html: page.html }
  } catch (err) {
    return { ok: false, error: String(err?.message || err).slice(0, 100) }
  }
}

// Mirrors FORM_HOSTS + PLATFORM_HOSTS in enricher/enricher/steps/discover.py;
// test/signupHostsParity.test.js keeps them equal. docs.google.com is only a
// form under /forms/, checked in onSignupHost().
export const SIGNUP_HOSTS = [
  'forms.cloud.microsoft', 'forms.office.com', 'forms.gle', 'form.jotform.com', 'jotform.com',
  'tally.so', 'typeform.com',
  'dostartu.pl', 'plus-timing.pl', 'b4sportonline.pl', 'elektronicznezapisy.pl', 'datasport.pl',
  'zapisyonline.pl', 'e-gepard.eu', 'foxter-sport.pl', 'zapisy.info', 'sts-timing.pl',
  'superczas.pl', 'time-sport.pl', 'timekeeper.pl', 'chronotex.pl', 'zmierzymyczas.pl',
  'inessport.pl', 'ultimasport.pl', 'pomiaryczasu.pl', 'wbtiming.pl', 'bgtimesport.pl',
  'protiming24.pl', 'sport-time.com.pl', 'time4run.com.pl', 'ecityup.pl',
  'maratonczykpomiarczasu.pl', 'raatiming.pl', 'catchtime.pl', 'czasomierzyk.pl',
  'kepasport.pl', 'etiming.pl', 'raceresult.com', 'raxero.com',
]
const REG_WORD = /zapis|rejestr|zgłosz|zglos|formularz|registration|register|sign.?up|entry/i
const REG_BUTTON = /zapisz\s+si|zarejestruj|formularz\s+zg[lł]osz|wy[sś]lij\s+zg[lł]osz/i
// Visible text shorter than this is too little to say a page offers no sign-up.
const SHORT_PAGE = 300
// The empty element a single-page app mounts into.
const APP_MOUNT = '#app, #root, #__next, #__nuxt, [data-reactroot], [ng-app], [ng-version]'
const MEDIA_HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com|vimeo\.com|facebook\.com|instagram\.com|twitter\.com|x\.com|spotify\.com|openstreetmap\.org)$/i

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' }
}
const onSignupHost = (url) => {
  const h = hostOf(url)
  return !!h && (SIGNUP_HOSTS.some(d => h === d || h.endsWith(`.${d}`)) ||
    (h === 'docs.google.com' && /\/forms\//.test(url)))
}

/**
 * Whether anything on the page could be a way to sign up: a registration word in
 * the address or a link, a form that is not a search box, an embedded form, a
 * form or platform link, or a sign-up button. Only a page with none of these is
 * refused before the model: the miastosuwalki.pl article Suwałki got as its
 * registration_url (2026-12-14) describes the race and offers no sign-up.
 */
export function offersRegistration(url, page) {
  if (onSignupHost(url)) return true
  let u = null
  try { u = new URL(url) } catch {}
  if (u && REG_WORD.test(`${u.hostname} ${u.pathname} ${u.search}`)) return true
  const body = String(page || '')
  if (!/<[a-z][\s\S]*>/i.test(body)) return body.trim().length < SHORT_PAGE || REG_BUTTON.test(body)
  const $ = cheerio.load(body)
  // A sign-up that is a JavaScript widget leaves nothing in the HTML to find:
  // an app shell (<div id="app"></div><script src=...>) or a page with almost
  // no text. Not refused here; the model judges what the browser read
  // (reviewer, 2026-12-14).
  if (($('body').length ? $('body') : $.root()).text().replace(/\s+/g, ' ').trim().length < SHORT_PAGE) return true
  if ($('script[src]').length > 0 && $(APP_MOUNT).filter((_, el) => !$(el).text().trim()).length > 0) return true
  let found = false
  $('form').each((_, el) => {
    const f = $(el)
    const meta = `${f.attr('role') || ''} ${f.attr('class') || ''} ${f.attr('id') || ''} ${f.attr('action') || ''}`
    if (/search|szukaj/i.test(meta)) return
    const fields = f.find('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea')
    if (fields.length >= 2) found = true
  })
  if (found) return true
  $('iframe[src]').each((_, el) => {
    const src = $(el).attr('src') || ''
    if (/^https?:/i.test(src) && !MEDIA_HOSTS.test(hostOf(src)) && !/google\.[a-z.]+\/maps/i.test(src)) found = true
  })
  if (found) return true
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') || ''
    const label = $(el).text() || ''
    let path = href
    try { path = new URL(href, url).pathname } catch {}
    if (REG_WORD.test(label) || REG_WORD.test(path) || onSignupHost(href)) found = true
  })
  if (found) return true
  const buttons = $('button, input[type=submit], input[type=button]').map((_, el) => `${$(el).text()} ${$(el).attr('value') || ''}`).get().join(' ')
  return REG_BUTTON.test(buttons) || REG_BUTTON.test(htmlToText(body))
}

const L = '\\p{L}'
const ROMAN_ON_PAGE = new RegExp(`(?<![${L}])([IVXLC]+)\\.?\\s+((?:[${L}]+\\s+){0,1}[${L}]+)`, 'gu')
const ROMAN_IN_NAME = new RegExp(`(?<![${L}])([IVXLC]+)\\.?\\s+([${L}]+)(?:\\s+([${L}]+))?`, 'u')

const ROMAN_VALUES = { I: 1, V: 5, X: 10, L: 50, C: 100 }
function romanToInt(numeral) {
  let total = 0
  for (let i = 0; i < numeral.length; i++) {
    const v = ROMAN_VALUES[numeral[i]]
    const next = ROMAN_VALUES[numeral[i + 1]] || 0
    total += v < next ? -v : v
  }
  return total
}

/**
 * The page puts another edition's roman numeral before the race's name and
 * names neither this edition nor the race's year. IX Półmaraton Świebody i
 * Sulecha (2027) got the VIII edition's page on 2026-12-14. Upper-case numerals
 * only, so the conjunction "i" is never one.
 *
 * This edition counts in Roman or Arabic ("24. Maraton Komandosa", "24-ty
 * Maraton…"), and so does the event's year anywhere on the page: a race's own
 * page often links last year's results ("Wyniki: XXIII Maraton Komandosa") and
 * writes its own numeral in digits or not at all (reviewer, 2026-12-14). Same
 * rule as page_names_other_edition() in enricher/enricher/steps/verify.py.
 */
export function pageNamesOtherEdition(event, text) {
  const m = ROMAN_IN_NAME.exec(event?.name || '')
  if (!m || !text) return false
  const numeral = m[1]
  const words = [m[2], m[3]].filter(Boolean).map(w => w.toLowerCase().slice(0, 4))
  const found = new Set()
  for (const hit of String(text).matchAll(ROMAN_ON_PAGE)) {
    const docWords = hit[2].toLowerCase().split(/\s+/)
    if (docWords.length >= words.length && words.every((w, i) => docWords[i].startsWith(w))) {
      found.add(hit[1].toUpperCase())
    }
  }
  if (found.size === 0 || found.has(numeral)) return false
  const arabic = new RegExp(`(?<!\\d)${romanToInt(numeral)}(?:\\.|-?[${L}]{1,3})?\\s+${words[0]}`, 'iu')
  if (arabic.test(text)) return false
  const year = Number(String(event?.date || '').slice(0, 4))
  if (year && pageYears(text).has(year)) return false
  return true
}

// Years that say nothing about the edition: link targets, laws cited by date,
// copyright lines.
const URLISH = /\]\([^)]*\)|https?:\/\/\S+/g
const NOT_EDITION_YEAR = /(z\s+dnia|ustaw\S*|dz\.\s*u\.?|rozporz\S*)[^\n]{0,40}/gi
const COPYRIGHT_LINE = /^.*(©|copyright|wszelkie prawa).*$/gim
const SEASON = /(?<!\d)(20\d\d)\s*[/-]\s*((?:20)?\d\d)(?!\d)/g
const YEAR = /(?<!\d)(20\d\d)(?!\d)/g

export function pageYears(text) {
  const t = String(text || '').replace(COPYRIGHT_LINE, ' ').replace(URLISH, ' ').replace(NOT_EDITION_YEAR, ' ')
  const years = new Set()
  for (const m of t.matchAll(SEASON)) {
    const a = Number(m[1])
    const b = m[2].length === 4 ? Number(m[2]) : Math.floor(a / 100) * 100 + Number(m[2])
    if (b - a > 0 && b - a <= 1) { years.add(a); years.add(b) }
  }
  for (const m of t.matchAll(YEAR)) years.add(Number(m[1]))
  return years
}

// How long before a race its page may date things in the previous year: a
// January race opens registration in the autumn.
const LEAD_DAYS = 183

/**
 * The page is another edition's: years near the event's (three before to one
 * after) appear on it and the event's is not one, and nothing ties it to this
 * race's day.
 *
 * Reviewer, 2026-12-14: for Zimowy Bieg Zbója (2027-01-10) a page reading
 * "Zimowy Bieg 10 stycznia. Zapisy od 1.12.2026", or "wyniki 2026, zapisy na
 * 10 stycznia", was refused, which is how every January to March race's page
 * looks in December. So:
 *   - the race's day and month on the page, with no year (or the event's), keeps it;
 *   - a full date in another year counts against it unless it falls in the
 *     half year before the race (a sign-up window, "Zapisy od 1.12.2026");
 *     IX Półmaraton Świebody i Sulecha (2027-03-21) got a page stating
 *     29.03.2026, a year earlier, and that still refuses it;
 *   - a race in January to March whose page names only the year before, with
 *     no full date of another edition, is left to the model.
 * Same rule as page_misses_event_year() in enricher/enricher/steps/verify.py.
 */
export function pageMissesEventYear(event, text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(event?.date || ''))
  if (!m) return false
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const near = [...pageYears(text)].filter(y => y >= year - 3 && y <= year + 1)
  if (near.length === 0 || near.includes(year)) return false
  const mentions = dateMentions(String(text || '').replace(URLISH, ' ').replace(NOT_EDITION_YEAR, ' '))
  if (mentions.some(d => d.year === null && d.month === month && d.from <= day && day <= d.to)) return false
  const race = Date.UTC(year, month - 1, day)
  const otherEdition = mentions.some((d) => {
    if (d.year === null || d.year === year || d.year < year - 3 || d.year > year + 1) return false
    const at = Date.UTC(d.year, d.month - 1, d.from)
    return !(at < race && race - at <= LEAD_DAYS * 86400000)
  })
  if (otherEdition) return true
  if (month <= 3 && near.every(y => y === year - 1)) return false
  return true
}

const REGULAMIN_ENTRY = /regulamin\S*\s+([^\n\](|]{3,120})/gi
const ENTRY_STOP = /\s[-–—]\s|\d|\(|,|:/
const REGULAMIN_BODY = /organizator|zgłoszeni|zgloszeni|opłat|oplat|nagrod|klasyfikac|postanowieni|pomiar czasu|uczestni/gi

/**
 * A page that lists several races' regulamins without being one:
 * turbacztrail.pl/regulaminy/ (2026-12-14), "Regulamin Turbacz Summer Trail - 3
 * lipca 2027" and "Regulamin Turbacz Winter Trail - 13-14 lutego 2027". Two or
 * more entries naming different races and no regulamin body (paragraphs,
 * sections on the organizer, entries, fees, prizes).
 */
export function isRegulaminListing(text) {
  if (!text) return false
  const names = new Set()
  for (const m of String(text).matchAll(REGULAMIN_ENTRY)) {
    const head = m[1].split(ENTRY_STOP)[0]
    const words = (head.toLowerCase().match(/[\p{L}]{3,}/gu) || []).slice(0, 4)
    if (words.length) names.add(words.join(' '))
  }
  if (names.size < 2) return false
  if ((String(text).match(/§/g) || []).length >= 2) return false
  const body = new Set((String(text).match(REGULAMIN_BODY) || []).map(w => w.toLowerCase().slice(0, 6)))
  return body.size < 3
}

// A JavaScript app answers every address with the same shell, so a plain read
// says nothing (portal.zmierzymyczas.pl, 2026-12-14). Such a candidate is
// rendered in a headless browser once, at most RENDER_CAP times a run, and the
// rendered text is judged like any page. RENDERED_VERIFY=off turns it off.
export const RENDER_CAP = 40
let rendersThisRun = 0
/** Reset the per-run render budget (tests). */
export function resetRenderBudget() { rendersThisRun = 0 }

/** Whether fetched HTML is a script shell: an empty app mount, or almost no text beside scripts. */
export function isAppShell(html) {
  const body = String(html || '')
  if (!/<script/i.test(body)) return false
  const $ = cheerio.load(body)
  if ($(APP_MOUNT).filter((_, el) => !$(el).text().trim()).length > 0) return true
  $('script, style, noscript').remove()
  return ($('body').length ? $('body') : $.root()).text().replace(/\s+/g, ' ').trim().length < SHORT_PAGE
}

function wantsRender(url, read) {
  if (isDocumentUrl(url)) return false
  if (!read) return false
  return !read.ok || isAppShell(read.html)
}

/** Render a candidate, within the run's budget. Returns a read, or null to keep the plain one. */
async function renderRead(url, render) {
  if (!render || process.env.RENDERED_VERIFY === 'off') return null
  if (rendersThisRun >= RENDER_CAP) return null
  rendersThisRun++
  const r = await render(url)
  // An HTTP error page (a dead link, a bot block) stays unread, as before rendering.
  if (!r || r.error || (r.status && r.status >= 400)) return null
  if (looksNotFound(r)) return { ok: true, kind: 'rendered', notFound: true, text: r.text || '', html: r.html }
  const text = [r.title ? `Title: ${r.title}` : '', (r.h1 || []).length ? `H1: ${r.h1.join(' | ')}` : '', r.text || '']
    .filter(Boolean).join('\n')
  if (String(r.text || '').trim().length < MIN_READ_CHARS) return null
  return { ok: true, kind: 'rendered', text, html: r.html }
}

/** The reason to refuse a locally read candidate before the model, or null. */
function preReject(event, field, url, read) {
  if (!read?.ok) return null
  if (read.notFound) return 'Rendered in a browser, the page says the event was not found.'
  const text = read.text || ''
  if (pageNamesOtherEdition(event, text)) return 'The page names another edition of the race and never this one.'
  if (pageMissesEventYear(event, text)) return 'The page states years around the event\'s, and not the event\'s own.'
  if (field === 'registration_url' && !isDocumentUrl(url) && !offersRegistration(url, read.html || text)) {
    return 'Nothing on the page offers sign-up: no form, platform or registration link.'
  }
  if (field === 'regulamin_url' && isRegulaminListing(text)) {
    return 'The page lists the regulamins of several races and is none of them.'
  }
  return null
}

/**
 * Confirm that each search-found URL belongs to this event.
 *
 * @param {object} event   scraper_all row, needs name/date/location at minimum
 * @param {object} urls    {field: url} produced by the search step only
 * @param {object} [deps]  {runClaude, readPage, renderPage} injection points for
 *                         tests; readPage(url) returning null skips the local
 *                         read. With readPage injected and no renderPage, no
 *                         page is rendered.
 * @returns {Promise<{verdicts: object, kept: object, dropped: Array, unread: Array,
 *                    costUsd: number, inputTokens: number, outputTokens: number}>}
 *          `kept` holds only the fields whose verdict is match, so a caller can
 *          assign it straight into its updates. `unread` holds the candidates
 *          the verifier was "uncertain" about and nothing could read: not
 *          evidence against the URL, so they are not rejections and a later run
 *          may try again.
 */
export async function verifySearchUrls(event, urls, deps = {}) {
  const runClaude = deps.runClaude || runClaudeVerify
  const readPage = deps.readPage || readPageLocally
  const render = 'renderPage' in deps ? deps.renderPage : (deps.readPage ? null : renderPage)
  const preKept = {}
  const preVerdicts = {}
  const preDropped = []
  for (const f of Object.keys(urls || {})) {
    // The other race of a pair (lib/raceKind.js): decided by the address, before the model.
    if (urls[f] && raceKindConflict(event, urls[f])) {
      const v = { verdict: 'mismatch', confidence: 1, reasoning: 'The address is for a half marathon and the race is a marathon, or the reverse.' }
      preVerdicts[f] = v
      preDropped.push({ field: f, url: urls[f], ...v })
      continue
    }
    if (f === 'registration_url' && isPlusTimingFormForEventYear(urls[f], event)) {
      preKept[f] = urls[f]
      preVerdicts[f] = { verdict: 'match', confidence: 0.8, reasoning: 'plus-timing form behind a bot challenge; its slug carries the event year.' }
    }
  }
  // Read every remaining candidate here first: a document WebFetch cannot
  // open gets its text into the prompt, and what the page is (another edition,
  // another year, a news article, a list of regulamins) is decided for free.
  const reads = {}
  const localTexts = {}
  for (const f of Object.keys(urls || {})) {
    if (!urls[f] || preKept[f] || preVerdicts[f]) continue
    let read = await readPage(urls[f])
    if (!read) continue
    if (wantsRender(urls[f], read)) read = (await renderRead(urls[f], render)) || read
    reads[f] = read
    const reason = preReject(event, f, urls[f], read)
    if (reason) {
      const v = { verdict: 'mismatch', confidence: 1, reasoning: reason }
      preVerdicts[f] = v
      preDropped.push({ field: f, url: urls[f], ...v })
      continue
    }
    // WebFetch cannot run a JavaScript app either, so the rendered text goes in too.
    if (read.ok && (isDocumentUrl(urls[f]) || read.kind === 'rendered')) localTexts[f] = read.text
  }

  const fields = Object.keys(urls || {}).filter(f => urls[f] && !preKept[f] && !preVerdicts[f])
  const empty = { verdicts: { ...preVerdicts }, kept: { ...preKept }, dropped: [...preDropped], unread: [], costUsd: 0, inputTokens: 0, outputTokens: 0 }
  if (fields.length === 0) return empty

  const scoped = {}
  for (const f of fields) scoped[f] = urls[f]

  let result
  try {
    result = await runClaude(buildVerifyPrompt(event, scoped, localTexts))
  } catch (err) {
    // A crashed or timed-out verifier confirms nothing, so every candidate drops.
    return {
      verdicts: { ...preVerdicts },
      kept: { ...preKept },
      dropped: [...preDropped, ...fields.map(f => ({
        field: f, url: scoped[f], verdict: 'mismatch', confidence: 0,
        reasoning: `Verifier failed: ${String(err?.message || err).slice(0, 200)}`,
      }))],
      unread: [],
      costUsd: 0, inputTokens: 0, outputTokens: 0,
    }
  }

  const verdicts = { ...preVerdicts, ...parseVerdicts(result?.text, fields) }
  const kept = { ...preKept }
  const dropped = [...preDropped]
  const unread = []
  for (const f of fields) {
    const v = verdicts[f]
    if (v.verdict === 'match') {
      kept[f] = scoped[f]
    } else if (v.verdict === 'uncertain' && reads[f] && !reads[f].ok) {
      unread.push({ field: f, url: scoped[f], ...v, readError: reads[f].error || 'empty body' })
    } else {
      dropped.push({ field: f, url: scoped[f], ...v })
    }
  }

  return {
    verdicts,
    kept,
    dropped,
    unread,
    costUsd: result?.costUsd || 0,
    inputTokens: result?.inputTokens || 0,
    outputTokens: result?.outputTokens || 0,
  }
}
