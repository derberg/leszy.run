// Every date a page or document states, in the ways Polish race pages write
// them. Shared by the edition gate of step 8.1 (editionCheck), statesDate() in
// regulaminHunt.js and the year rule of the verify gate (verify-url.js); the
// enricher's twin is enricher/enricher/steps/date_mentions.py; keep them equal.
//
// The first parser read only "10.01.2027", "10 stycznia 2027" and ISO dates. On
// 2026-12-14 a reviewer showed that a correct regulamin writing its race day as
// "10-go stycznia 2027", "10 I 2027", "10 styczeń 2027", "2027.01.10" or
// "10th January 2027" was judged another edition and its URL cleared, because
// the only dates read were the registration deadline's.

const GENITIVE = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca',
  'sierpnia', 'wrzesnia', 'pazdziernika', 'listopada', 'grudnia']
const NOMINATIVE = ['styczen', 'luty', 'marzec', 'kwiecien', 'maj', 'czerwiec', 'lipiec',
  'sierpien', 'wrzesien', 'pazdziernik', 'listopad', 'grudzien']
const ENGLISH = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december']
const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii']

const MONTH_OF = new Map()
for (const list of [GENITIVE, NOMINATIVE, ENGLISH]) list.forEach((w, i) => MONTH_OF.set(w, i + 1))
// Longest first, so "maja" is not read as "maj" + "a".
const MONTH_ALT = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|')

export function foldPl(s) {
  return String(s || '').toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (ch) => ({ ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' }[ch]))
    .replace(/\s+/g, ' ')
}

// "10-go", "10-tego", "10go", "10th", "1st", "10." before a month name.
const DAY_SUFFIX = '(?:\\s*-?\\s*(?:go|tego)(?![a-z])|st|nd|rd|th)?\\.?'
const RANGE = '(?:\\s*[-–]\\s*(\\d{1,2}))?'

// Second review, 2026-12-14: still unread were "10 / 01 / 2027" and "10 .01
// .2027" (spaces around the separators), "10 sty 2027" (abbreviated months),
// "10 I 27" (a two-digit year), "10-11 I 2027" (a range before a Roman month)
// and "10 stycz-\nnia 2027" (a PDF line break inside the month).
// Abbreviated months count only with a year: "sie" is also "się" folded.
const ABBREV = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paz', 'lis', 'gru']
// A two-digit year only where nothing follows that makes it a count: "10 I 27"
// or "10 I 27 r." is a date, "10 maja 25 km" is not.
// Character classes are spelled out so JS and Python read them alike.
const SHORT_YEAR = '\\d{2}(?![0-9])(?=\\s*r(?![a-z0-9])|\\s*$|[^a-z0-9_\\s.,%]|[.,](?![0-9])|\\s+[^a-z0-9_\\s])'
const YEAR_OR_SHORT = `(\\d{4}(?![0-9])|${SHORT_YEAR})`

const NUMERIC = /(?<![0-9.,])(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?[./]\s?(\d{1,2}|[ivx]{1,4})(?![a-z])(?:[./]\s?(\d{4}))?(?![0-9])/g
const DASHED = /(?<![0-9.,-])(\d{1,2})-(\d{1,2})-(\d{4})(?![0-9])/g
const NUMERIC_SPACED = /(?<![0-9.,])(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*[./]\s*(\d{1,2}|[ivx]{1,4})\s*[./]\s*(\d{4})(?![0-9])/g
const ROMAN_SPACED = new RegExp(`(?<![0-9])(\\d{1,2})${RANGE}\\s+([ivx]{1,4})\\s+${YEAR_OR_SHORT}`, 'g')
const YEAR_FIRST = /(?<![0-9])(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?![0-9])/g
const NAMED = new RegExp(`(?<![0-9])(\\d{1,2})${RANGE}${DAY_SUFFIX}\\s*(${MONTH_ALT})(?![a-z])(?:,?\\s*${YEAR_OR_SHORT})?`, 'g')
const NAMED_ABBREV = new RegExp(`(?<![0-9])(\\d{1,2})${RANGE}${DAY_SUFFIX}\\s*(${ABBREV.filter(a => !MONTH_OF.has(a)).join('|')})(?![a-z])\\.?,?\\s*${YEAR_OR_SHORT}`, 'g')
const MONTH_FIRST = new RegExp(`(?<![a-z])(${ENGLISH.join('|')})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![0-9])(?:,?\\s*(\\d{4}))?`, 'g')

/**
 * @returns {Array<{from: number, to: number, month: number, year: number|null}>}
 */
export function dateMentions(text) {
  // A word a PDF broke across lines: "stycz-\nnia" is "stycznia".
  const t = foldPl(String(text || '').replace(/(\p{L})-[ \t]*\r?\n[ \t]*(\p{L})/gu, '$1$2'))
  const out = []
  const push = (d1, d2, month, year) => {
    const from = Number(d1)
    const to = d2 ? Number(d2) : from
    if (!(month >= 1 && month <= 12) || from < 1 || to > 31 || to < from) return
    const y = year ? Number(year) : null
    out.push({ from, to, month, year: y !== null && String(year).length === 2 ? 2000 + y : y })
  }
  const monthOf = (s) => (/^\d+$/.test(s) ? Number(s) : ROMAN.indexOf(s) + 1)
  for (const m of t.matchAll(NUMERIC)) push(m[1], m[2], monthOf(m[3]), m[4])
  for (const m of t.matchAll(DASHED)) push(m[1], null, Number(m[2]), m[3])
  for (const m of t.matchAll(NUMERIC_SPACED)) if (/\s/.test(m[0])) push(m[1], m[2], monthOf(m[3]), m[4])
  for (const m of t.matchAll(ROMAN_SPACED)) push(m[1], m[2], monthOf(m[3]), m[4])
  for (const m of t.matchAll(YEAR_FIRST)) push(m[3], null, Number(m[2]), m[1])
  for (const m of t.matchAll(NAMED)) push(m[1], m[2], MONTH_OF.get(m[3]), m[4])
  for (const m of t.matchAll(NAMED_ABBREV)) push(m[1], m[2], ABBREV.indexOf(m[3]) + 1, m[4])
  for (const m of t.matchAll(MONTH_FIRST)) push(m[2], null, MONTH_OF.get(m[1]), m[3])
  return out
}

/** Does one of the mentions cover this day of this month (and this year, when given)? */
export function mentionsDay(mentions, { day, month, year = null }) {
  return mentions.some((d) => d.month === month && d.from <= day && day <= d.to &&
    (year === null ? true : d.year === year))
}
