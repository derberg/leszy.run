// Does this document's TEXT actually read like a race regulamin?
//
// WHY A STRUCTURAL TEST AND NOT A KEYWORD
// The obvious check — "does it contain the word regulamin" — does not work. A
// parental consent form says "oświadczam, że zapoznałem/am się z treścią
// REGULAMINU Biegu…", so it passes a keyword test while containing no fee, no
// deadline, no distances. That is exactly the document that reached the LLM for
// the Oława races and produced a fabricated 0–500 zł price range.
//
// What actually separates them is STRUCTURE. A regulamin is a multi-section
// document (postanowienia, klasyfikacja, nagrody, zgłoszenia, opłata, biuro
// zawodów…). A consent form is one short page of first-person declarations and
// GDPR boilerplate, repeated once per copy.
//
// This gate runs where the text already exists — the enrichment step — so it
// costs no extra download and needs no PDF parser of its own.

import { nameTokens } from '../scrapers/sources/b4sport.js'

// Sections/《furniture》a real regulamin has. Counted as DISTINCT hits, so a
// consent form repeating one phrase ten times does not accumulate a score.
//
// Each entry carries its English wording too. Some organisers publish the
// regulamin in translation and pickRegulaminUrl lands on that copy: Silesia 5K
// RUN 2026 pointed at /en/regulamin-silesia-5k-run-2026/, a complete document
// with tiered entry fees and an entry deadline, which the Polish-only stems
// scored 1 of 12. One section is one hit whichever language states it.
const SECTIONS = [
  /(postanowienia|(final|general)\s+provisions)/i,
  /(klasyfikacj|classification)/i,
  /(nagrod|prizes?\b|awards?\b)/i,
  /(zg[lł]oszeni|registration)/i,
  /(op[lł]at[ay]|wpisow|(entry|registration|start(ing)?)\s+fee)/i,
  /(biuro\s+zawod|(race|competition)\s+office)/i,
  /(limit\s+(czasu|zawodnik|uczestnik|miejsc)|(time|participant)\s+limit|limit\s+of\s+(spots|places|participants))/i,
  /(dystans|trasa|trasy|\bdistance|\broute\b|\bcourse\b)/i,
  /(organizator|organi[sz]er)/i,
  /(uczestnictw|warunki\s+udzia[lł]|participation)/i,
  /(start\b|meta\b|finish\b)/i,
  /(kategori|generaln|categor(y|ies)\b)/i,
]

// First-person declaration furniture — the signature of a consent form, in
// either language. Kept first-person on purpose: a real regulamin often ends
// with a third-person GDPR clause ("the participant declares that…"), and that
// must not count against it.
const DECLARATIONS = [
  /o[sś]wiadczam/i,
  /wyra[zż]am\s+zgod/i,
  /podpis\s+(rodzica|opiekuna|uczestnika|zawodnika)/i,
  /imi[eę]\s+i\s+nazwisko\s+(osoby\s+niepe[lł]noletniej|rodzica|opiekuna)/i,
  /zgod[aę]\s+na\s+udzia[lł]/i,
  /jako\s+rodzic/i,
  /\bi\s+(hereby\s+)?declare\b/i,
  /\bi\s+(hereby\s+)?(consent|agree)\s+to\b/i,
  /signature\s+of\s+the\s+(parent|legal\s+guardian|participant|competitor)/i,
  /name\s+and\s+surname\s+of\s+the\s+(minor|child|parent|legal\s+guardian)/i,
  /\bas\s+a\s+(parent|legal\s+guardian)\b/i,
]

// Below this much extractable text we cannot judge the document at all. That is
// NOT the same as judging it wrong, and the difference matters: measured over
// one live regulamin per source (2026-09-11, 28 documents), two legitimate ones
// yield almost no text — foxter publishes a three-line hub linking a regulamin
// per distance, and zapisyonline serves scans with no text layer. Rejecting
// those would null good data, so they come back 'unknown' and the caller leaves
// them alone.
const MIN_TEXT_CHARS = 400

// A one-page race announcement: the Wielki Las page is 1 200 characters, the
// Niepokalanej page 1 400. Two pages of text is still short.
const SHORT_DOC_CHARS = 6000

/**
 * How many of the event name's distinctive words the document carries.
 *
 * Matched on a stem (the word less its last two letters, at least four kept),
 * because Polish declines the name inside the text: "Nocna Przebieżka" is
 * "Nocnej Przebieżki" in the sentence that announces it.
 *
 * @returns {{hits: number, of: number}}
 */
export function eventNameHits(text, eventName) {
  const tokens = nameTokens(eventName)
  if (tokens.length === 0) return { hits: 0, of: 0 }
  const hay = ` ${fold(text)}`
  const hits = tokens.filter((t) => hay.includes(` ${t.slice(0, Math.max(4, t.length - 2))}`)).length
  return { hits, of: tokens.length }
}

function fold(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (ch) => ({ ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' }[ch] || ch))
    .replace(/[^a-z0-9]+/g, ' ')
}

// The document says what it is in its first line: "REGULAMIN V Kaliskiego
// Biegu Niepodległości", "Regulamin cyklu treningowego AKTYWNA WARSZAWA". A
// consent form opens with "Oświadczenie" or "Zgoda", an annex with "Załącznik".
function titledRegulamin(text) {
  const head = fold(String(text).trim().slice(0, 200)).trim().split(' ').slice(0, 4)
  return head.some((w) => w.startsWith('regulamin'))
}

// An institution's own statute: "STATUT SZKOŁY PODSTAWOWEJ NR 4 im. Henryka
// Sienkiewicza w Grajewie" has postanowienia ogólne, organy, uczestnicy and a
// dozen more sections, so it scores as a full regulamin. On 2026-12-08 it became
// the regulamin of the run the school's page announced. Naming the race is no
// defence here: fifty pages of a school's rules say "integracyjny" and
// "świąteczny" on their own. A race's own rules titled "Statut Biegu …" are not
// matched, nor "Statut Gminnego Biegu …": the word after "statut" must be an
// institution's noun, never an adjective a race name uses.
const INSTITUTION_STATUTE = /^statut\w* (szkoly|stowarzyszenia|klubu|fundacji|gminy|miasta|powiatu|przedszkola|spoldzielni|zwiazku|towarzystwa|uczelni|osrodka|zespolu|parafii|(ludowego|uczniowskiego|miedzyszkolnego) klubu)\b/

function institutionStatute(text) {
  return INSTITUTION_STATUTE.test(fold(String(text).trim().slice(0, 200)).trim())
}

/**
 * @param {string} text  extracted document text
 * @param {object} [opts]
 * @param {string} [opts.eventName]  the race this document is supposed to
 *        govern. A short document that names the race and opens as a
 *        regulamin passes with fewer sections than a document that names
 *        nothing.
 * @returns {{verdict: 'regulamin'|'not-regulamin'|'unknown', sections: number, declarations: number, reason: string|null}}
 */
export function looksLikeRegulamin(text, { eventName } = {}) {
  const t = String(text || '')
  if (t.replace(/\s+/g, '').length < MIN_TEXT_CHARS) {
    return {
      verdict: 'unknown',
      sections: 0,
      declarations: 0,
      reason: 'too little extractable text to judge (scan, or a link-hub PDF)',
    }
  }

  const sections = SECTIONS.filter((re) => re.test(t)).length
  const declarations = DECLARATIONS.filter((re) => re.test(t)).length
  const titled = titledRegulamin(t)
  const name = eventNameHits(t, eventName)
  // Two distinctive words of the race name, or the only one it has.
  const namesEvent = name.of > 0 && name.hits >= Math.min(2, name.of)

  // A small race publishes one page: the date, the distances, the start, the
  // fee. Measured 2026-11-08: the Nocna Przebieżka „Wielki Las” page (20 zł,
  // entries until 11.12) scored 4 sections and the Bieg dla Niepokalanej page
  // 3, and both were thrown away while a national park's visitor rules, which
  // also score 4, were rightly thrown away beside them. What separates them is
  // that the race's own page names the race. And a document that calls itself
  // a regulamin and names the race is its regulamin however few of the usual
  // headings it uses: the AKTYWNA WARSZAWA training cycle's rules say
  // "Trening" where a race says "zawody", and scored 2.
  //
  // Short is part of the rule. A long text that names the race and scores 3 is
  // a web page with the race in its news column (kluki.pl, 31 000 characters).
  const short = t.replace(/\s+/g, ' ').length <= SHORT_DOC_CHARS
  const shortButOwn = namesEvent && declarations < 2 &&
    ((short && sections >= 3) || (titled && sections >= 2))

  if (institutionStatute(t)) {
    return {
      verdict: 'not-regulamin',
      sections,
      declarations,
      reason: "an institution's statute, not a race's rules",
    }
  }

  // A regulamin covers many sections. Below this it is some other document —
  // a consent form, a map legend, a GDPR clause, a results list.
  if (sections < 5 && !shortButOwn) {
    return {
      verdict: 'not-regulamin',
      sections,
      declarations,
      reason: `only ${sections} regulamin sections present (need 5)`,
    }
  }

  // A long consent form can brush 5 sections by quoting the event's details, so
  // heavy first-person declaration furniture still disqualifies it unless the
  // document is unambiguously a full regulamin. A document whose first line
  // says REGULAMIN is one: the V Kaliski Bieg Niepodległości regulamin (7
  // sections) carries the parent's consent as its last page, 4 declaration
  // markers, and was rejected as a consent form on 2026-11-08.
  if (declarations >= 2 && sections < 8 && !titled) {
    return {
      verdict: 'not-regulamin',
      sections,
      declarations,
      reason: `reads as a declaration/consent form (${declarations} declaration markers, ${sections} sections)`,
    }
  }

  return { verdict: 'regulamin', sections, declarations, reason: null }
}
