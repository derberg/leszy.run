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

const NUMERIC = /(?<![0-9.,])(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?[./]\s?(\d{1,2}|[ivx]{1,4})(?![a-z])(?:[./]\s?(\d{4}))?(?![0-9])/g
const DASHED = /(?<![0-9.,-])(\d{1,2})-(\d{1,2})-(\d{4})(?![0-9])/g
const ROMAN_SPACED = /(?<![0-9])(\d{1,2})\s+([ivx]{1,4})\s+(\d{4})(?![0-9])/g
const YEAR_FIRST = /(?<![0-9])(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?![0-9])/g
const NAMED = new RegExp(`(?<![0-9])(\\d{1,2})${RANGE}${DAY_SUFFIX}\\s*(${MONTH_ALT})(?![a-z])(?:,?\\s*(\\d{4}))?`, 'g')
const MONTH_FIRST = new RegExp(`(?<![a-z])(${ENGLISH.join('|')})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![0-9])(?:,?\\s*(\\d{4}))?`, 'g')

/**
 * @returns {Array<{from: number, to: number, month: number, year: number|null}>}
 */
export function dateMentions(text) {
  const t = foldPl(text)
  const out = []
  const push = (d1, d2, month, year) => {
    const from = Number(d1)
    const to = d2 ? Number(d2) : from
    if (!(month >= 1 && month <= 12) || from < 1 || to > 31 || to < from) return
    out.push({ from, to, month, year: year ? Number(year) : null })
  }
  const monthOf = (s) => (/^\d+$/.test(s) ? Number(s) : ROMAN.indexOf(s) + 1)
  for (const m of t.matchAll(NUMERIC)) push(m[1], m[2], monthOf(m[3]), m[4])
  for (const m of t.matchAll(DASHED)) push(m[1], null, Number(m[2]), m[3])
  for (const m of t.matchAll(ROMAN_SPACED)) push(m[1], null, monthOf(m[2]), m[3])
  for (const m of t.matchAll(YEAR_FIRST)) push(m[3], null, Number(m[2]), m[1])
  for (const m of t.matchAll(NAMED)) push(m[1], m[2], MONTH_OF.get(m[3]), m[4])
  for (const m of t.matchAll(MONTH_FIRST)) push(m[2], null, MONTH_OF.get(m[1]), m[3])
  return out
}

/** Does one of the mentions cover this day of this month (and this year, when given)? */
export function mentionsDay(mentions, { day, month, year = null }) {
  return mentions.some((d) => d.month === month && d.from <= day && day <= d.to &&
    (year === null ? true : d.year === year))
}
