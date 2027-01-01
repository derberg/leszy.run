import { supabase } from '../lib/supabaseClient.js'

// Source priority — lower number = higher priority (wins on conflict)
const SOURCE_PRIORITY = {
  dostartu: 1,
  timekeeper: 3,
  lumisport: 3,
  protiming24: 3,
  elektronicznezapisy: 4,
  datasport: 7,
  maratonypolskie: 9,
  b4sport: 8,
  supersport: 5,
  zmierzymyczas: 6,
  raatiming: 8,
  superczas: 10,
  bgtimesport: 3,
  rajsportactive: 3,
  sporttime: 8,
  wbtiming: 8,
  czasomierzyk: 8,
  kepasport: 3,
  inessport: 3,
  aleczas: 8,
  maratonczykpomiarczasu: 8,
  timing4u: 8,
  zapisyonline: 4,
  foxter: 3,
  herkules: 3,
  zapisyvaldano: 3,
  pomiaryczasu: 3,
  pifsport: 3,
  egepard: 3,
  timesport: 3,
  plustiming: 3,
  biegnijmy: 8,
  motivato: 8,
  biegigorskie: 8,
  chronotex: 3,
  raxero: 3,
  botaniczna5: 3,
  ststiming: 3,
  biegiwlkp: 6,
  ultimasport: 3,
  catchtime: 3,
  zapisyinfo: 3,
  etiming: 3,
}

// Polish adjective/noun suffixes for rough stemming
const SUFFIXES = ['owski', 'ewski', 'owska', 'ewska', 'ński', 'ńska', 'ski', 'ska', 'owy', 'owa', 'owe', 'iego', 'ego', 'ach', 'iem']

function stemPL(word) {
  for (const s of SUFFIXES) {
    if (word.endsWith(s) && word.length - s.length >= 3) {
      return word.slice(0, -s.length)
    }
  }
  return word
}

const STOP_WORDS = new Set(['bieg', 'run', 'maraton', 'marathon', 'biegi', 'edycja', 'zawody', 'impreza'])

function tokenize(name) {
  return name.toLowerCase()
    .replace(/[^a-z0-9ąćęłńóśźż ]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length > 2)
    .filter(t => !/^\d+$/.test(t) && !/^[ivxlcdm]+$/.test(t))
    .map(stemPL)
}

function jaccardSimilarity(a, b) {
  const tokA = tokenize(a)
  const tokB = tokenize(b)
  const setA = new Set(tokA)
  const setB = new Set(tokB)
  const intersection = [...setA].filter(t => setB.has(t)).length
  const union = new Set([...setA, ...setB]).size
  return union === 0 ? 0 : intersection / union
}

/**
 * The whole shorter name, two words or more, stands word for word inside the longer one:
 * "X Chwaszczyńska 10" in "Rozbiegaj się w Chwaszczynie - X Chwaszczyńska 10". Numerals and
 * numbers count here; tokenize drops them, which left that name one token and jaccard 0.25.
 * Use only for the same date and town, behind the distinguishing-tag guard. On 2026-12-24 it
 * added two pairs in scraper_all, both one race. Not used at publish: there it would take
 * "Bieg na 10km podczas Imprezy pod nazwą DOZ Maraton Łódź 2027" for "DOZ Maraton Łódź".
 */
function nameContainsName(a, b) {
  const words = name => (name || '').toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()
  const [shorter, longer] = [words(a), words(b)].sort((x, y) => x.length - y.length)
  return shorter.includes(' ') && ` ${longer} `.includes(` ${shorter} `)
}

function distinctTokenSimilarity(a, b) {
  const tokA = tokenize(a).filter(t => !STOP_WORDS.has(t))
  const tokB = tokenize(b).filter(t => !STOP_WORDS.has(t))
  const setA = new Set(tokA)
  const setB = new Set(tokB)
  if (setA.size === 0 && setB.size === 0) return 1
  const intersection = [...setA].filter(t => setB.has(t)).length
  const union = new Set([...setA, ...setB]).size
  return union === 0 ? 0 : intersection / union
}

function extractCity(location) {
  if (!location) return null
  const city = location
    .replace(/\s*(ul\.|al\.|os\.|pl\.)\s.*/i, '')
    .split(/[,\-–]/)[0]
    .trim()
    .toLowerCase()
    .replace(/[^a-ząćęłńóśźż ]/g, '')
    .trim()
  return city.length >= 2 ? city : null
}

function citiesMatch(locA, locB) {
  const cityA = extractCity(locA)
  const cityB = extractCity(locB)
  if (!cityA || !cityB) return false
  return cityA.includes(cityB) || cityB.includes(cityA)
}

function foldDiacritics(s) {
  return s.toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '')
}

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

/**
 * True when both locations name a town and the towns are plainly different.
 * Stricter than `!citiesMatch`, because sources spell one town several ways:
 * without diacritics (Dzialdowo), with a typo (Świdnia), or as a venue near it
 * (Rzyki k/Andrychowa, Przełęcz Lądecka). Each of those names a word of the
 * other location, stem included, or sits within two edits of it.
 *
 * Name similarity alone merged a Baranowo race into a Radom one on 2026-11-11,
 * because every town runs a "Bieg i Marsz Niepodległości" that day.
 */
function citiesConflict(locA, locB) {
  const cityA = extractCity(locA)
  const cityB = extractCity(locB)
  if (!cityA || !cityB) return false
  const a = foldDiacritics(cityA)
  const b = foldDiacritics(cityB)
  // Containment counts only from the start of a word: "opole" inside
  // "kozmin wielkopolski" is not Opole (two races on 2027-01-31 merged on it).
  const words = s => foldDiacritics(s).replace(/[^a-z]+/g, ' ').trim()
  const atWordStart = (needle, hay) => ` ${words(hay)}`.includes(` ${words(needle)}`)
  if (atWordStart(b, a) || atWordStart(a, b)) return false
  if (Math.min(a.length, b.length) >= 5 && editDistance(a, b) <= 2) return false

  const sharesWord = (city, location) => {
    const haystack = ` ${words(location)} `
    return words(city).split(' ').some(w => w.length >= 4 && haystack.includes(` ${w.slice(0, Math.max(4, w.length - 2))}`))
  }
  return !sharesWord(cityA, locB) && !sharesWord(cityB, locA)
}

// Roman numeral → int (uppercase input, only I/V/X/L/C handled — enough for
// race edition numbers, which don't reach D=500).
function romanToInt(s) {
  const vals = { I: 1, V: 5, X: 10, L: 50, C: 100 }
  let total = 0
  for (let i = 0; i < s.length; i++) {
    const cur = vals[s[i]]
    const next = vals[s[i + 1]]
    if (!cur) return NaN
    if (next && cur < next) total -= cur
    else total += cur
  }
  return total
}

/**
 * Leading edition number that identifies WHICH occurrence of a recurring race
 * this is ("V Bieg Wolności" = 5th, "7. Bieg Św. Dominika" = 7th). Two sources
 * naming the same date+race should agree on it; a mismatch means they're
 * different events sharing a generic name (e.g. "V Bieg Wolności" in Rząśnia vs
 * "IX Bieg Wolności Kije" — same date, different town, different series).
 * Returns an int or null. Only a LEADING ordinal counts (so "Bieg na 10 km"
 * never reads the 10 as an edition); roman editions are capped at 1..99.
 */
function editionNumber(name) {
  const n = (name || '').trim()
  // Arabic ordinal: "7.", "35)", "3 ." at the very start.
  let m = n.match(/^(\d{1,3})\s*[.)]/)
  if (m) return parseInt(m[1], 10)
  // Roman edition: leading roman token followed by a space + more text. Requires
  // the trailing space so words like "Cross"/"Leśny" (start with C/L) don't match.
  m = n.match(/^([IVXLC]+)\s+\S/i)
  if (m) {
    const v = romanToInt(m[1].toUpperCase())
    if (Number.isFinite(v) && v >= 1 && v <= 99) return v
  }
  return null
}

// Number words that Polish races use as a name for the distance: "Botaniczna Piątka",
// "Lisia Dycha", "8 Dyszka Jurandówny", "Policka Piętnastka".
const DISTANCE_WORDS = [
  [/^pi[ąa]tk[aięeąo]$/, 5],
  [/^(?:dych[aęyi]|dyszk[aęi]|dziesi[ąa]tk[aięe])$/, 10],
  [/^pi[ęe]tnastk[aięe]$/, 15],
]

/**
 * The distances a race's NAME states, in km: "Bieg Stolemów na 10 km" → [10], "XII Krokowska
 * 10" → [10], "Cicha Piątka / Cicha Dycha" → [5, 10]. A bare number counts only as 5, 10 or 15
 * at the very end after a word that does not number an edition, a stage or a day.
 */
function nameDistances(name) {
  const n = (name || '').toLowerCase().trim()
  const out = new Set()
  const num = s => parseFloat(s.replace(',', '.'))
  // One unit can close a list: "5 i 10 km", "5, 10 i 21 km", "5/10 km". No dash and no
  // year: "Bieg Nocny 2026 - 5km" is 5 km.
  for (const m of n.matchAll(/(?<![\p{L}\d.,])((?:\d+(?:[.,]\d+)?(?:\s*(?:,|\/|\+|&|i|oraz)\s*))*\d+(?:[.,]\d+)?)\s*(?:km|k)(?![\p{L}\d])/gu)) {
    for (const d of m[1].match(/\d+(?:[.,]\d+)?/g)) if (!/^(?:19|20)\d\d$/.test(d)) out.add(num(d))
  }
  // A relay leg states the leg and the whole: "4x1km" is 1 and 4.
  for (const m of n.matchAll(/(\d+)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(?:km|k)(?![\p{L}\d])/gu)) out.add(num(m[2])).add(Number(m[1]) * num(m[2]))
  for (const w of n.split(/[^\p{L}\d]+/u)) {
    for (const [re, km] of DISTANCE_WORDS) if (re.test(w)) out.add(km)
  }
  if (out.size === 0) {
    const m = n.match(/(\p{L}+)["”']?\s+(5|10|15)$/u)
    if (m && !/^(?:edycja|edycji|nr|numer|etap|cz|część|runda|vol|dzień|dnia|kategoria|bieg)$/.test(m[1])) out.add(Number(m[2]))
  }
  // Beside another distance a half or full marathon is one of the list ("Półmaraton Ełcki i Ełcka
  // Piątka"). On its own it is the distance: category's business.
  if (out.size > 0) {
    if (/p[óo][łl]maraton/.test(n)) out.add(21.1)
    if (/(?:^|[^\p{L}])maraton/u.test(n)) out.add(42.2)
  }
  return [...out].filter(km => km > 0)
}

/**
 * Both names state a distance and share none: two races, each with its own signup ("VII
 * Krokowska 5" and "XII Krokowska 10"). Within 15% is one distance (21 and 21.0975 km). A name
 * without a distance conflicts with nothing. Tokenizing drops numbers, so to the name
 * similarity such a pair is one race: on 2026-12-23 there were 19 rows in scraper_all holding
 * two or more races this rule tells apart, and none it split wrongly.
 */
function nameDistancesConflict(a, b) {
  const kmA = nameDistances(a)
  const kmB = nameDistances(b)
  if (kmA.length === 0 || kmB.length === 0) return false
  return !kmA.some(x => kmB.some(y => Math.abs(x - y) <= 0.15 * Math.max(x, y)))
}

const kmOf = tags => [...tags].filter(t => t.startsWith('km:')).map(t => `${t.slice(3)} km`).join(' ')

/**
 * Extract semantic "distinguishing tags" from an event — categories of
 * meaning where a difference between two events SHOULD prevent merging
 * even when their tokenized names overlap. Five categories:
 *   - audience: kids vs adult
 *   - distance: Maraton vs Półmaraton vs Ćwierćmaraton
 *   - km:       the distance the name states (nameDistances); see nameDistancesConflict
 *   - style:    trail / nordic walking / ocr / ultra
 *   - edition:  Nth occurrence (different editions = different events)
 *
 * Used by both `findScraperAllMatch` (raw → scraper_all merge) and
 * `run-dedup.js` (within-scraper_all dedup) so identical semantic-distinct
 * pairs aren't re-collapsed downstream.
 */
function distinguishingTags(event) {
  const tags = new Set()
  const n = (event.name || '').toLowerCase()

  // Audience — kids events should never collapse with adult events.
  // Guard is name-based only: is_kids=true in scraper_* can come from
  // sub-category detection on mixed events where the umbrella name has no
  // kids keywords — using it here would create false conflicts between
  // scrapers that see the kids sub-races and scrapers that don't.
  // Name-derived kids signal is STRICT (own `kids:` category): a kids-NAMED event
  // ("Kamień Extreme Kids 2026") must never fold into its non-kids-named sibling
  // ("21. Kamień Extreme"). Reliable because both rows always have a name.
  if (/dzieci|świetlik|małych\s+żeglar|małych\s+biega|junior|młodzież|biegi\s+dla\s+dzieci|\bkids?\b/i.test(n)) {
    tags.add('kids:named')
  }
  // CE rows fold is_kids into event_type as 'dzieci' — pick that up so the
  // guard applies on both sides of the publish-time fuzzy compare. Note that
  // mixed family events (e.g. CE event_type=['uliczny','dzieci']) tag as
  // audience:kids here, which matches a same-event SA row whose is_kids flag
  // is also true. Both sides see "kids race exists" → no conflict, allowed
  // to merge. SA rows with is_kids=true that are kids-only (e.g. Świetlików,
  // Małych Żeglarzy) still get rejected against CE rows lacking 'dzieci'.
  const eventTypes = []
  if (Array.isArray(event.event_types)) eventTypes.push(...event.event_types)
  if (Array.isArray(event.event_type)) eventTypes.push(...event.event_type)
  if (eventTypes.includes('dzieci')) tags.add('audience:kids')

  // Distance class — most-specific match first (Polish-letter-aware so
  // "maraton" inside "półmaraton"/"ćwierćmaraton" doesn't double-tag)
  if (/półmaraton|pulmaraton|pólmaraton/i.test(n)) tags.add('distance:half')
  else if (/ćwierćmaraton|cwiercmaraton|ćwierć\s*maraton|cwierc\s*maraton/i.test(n)) tags.add('distance:quarter')
  else if (/(?:^|[^\p{L}])maraton(?:[^\p{L}]|$)/iu.test(n)) tags.add('distance:full')

  // Style — collected from event_types/event_type AND from name regexes.
  //
  // `ultra` is deliberately NOT a style. It states a distance, not the character
  // of the course, and sources disagree about it constantly: one tags a festival
  // with a 100 km race as ultra, the next does not, and a name carrying the word
  // adds it on one side only. Because a category is compared as a set, every one
  // of those disagreements used to reject a correct merge. Measured 2026-09-17,
  // biegigorskie produced 28 new rows for 50 races against rows we already held;
  // with ultra out of this category it produced 20.
  const types = []
  if (Array.isArray(event.event_types)) types.push(...event.event_types)
  if (Array.isArray(event.event_type)) types.push(...event.event_type)
  else if (typeof event.event_type === 'string') types.push(event.event_type)
  for (const t of types) {
    if (t === 'trail') tags.add('style:trail')
    else if (t === 'nordic walking') tags.add('style:nw')
    else if (t === 'ocr') tags.add('style:ocr')
  }
  // A style stated in the NAME is also recorded as `named:<style>`, so the
  // guard can tell it from one that only event_types carry (the LLM enricher, or
  // a scraper reading sub-races or the surface). See hasDistinguishingConflict.
  if (/nordic\s*walking|\bnw\b/i.test(n)) { tags.add('style:nw'); tags.add('named:nw') }
  if (/\bocr\b/i.test(n)) { tags.add('style:ocr'); tags.add('named:ocr') }
  if (/cross(owy|owa|owe)\b|\btrail\b/i.test(n)) { tags.add('style:trail'); tags.add('named:trail') }
  // Name forms that state a style without the regexes above, so they qualify
  // the subset check only (`named:`, never `style:`). Measured in scraper_all
  // 2026-11-08: "Marsz z kijami/kijkami", "Rajd z Kijami", a truncated
  // "Nordic Wa..." and the typo "Nordic Waking"; and "Cross" / "przełaj" as nouns
  // ("Leśny Cross", "Żukowski Przełaj").
  if (/\bnordic\b|\bz\s+kij(?:ami|kami)\b/i.test(n)) tags.add('named:nw')
  if (/\bcross\b|przełaj|przelaj/i.test(n)) tags.add('named:trail')

  // Edition — Nth occurrence. Different stated editions on the same date with a
  // generic shared name = different events. One-sided absence is tolerated by
  // hasDistinguishingConflict, so a source omitting the number still merges.
  const ed = editionNumber(n)
  if (ed != null) tags.add(`edition:${ed}`)

  for (const km of nameDistances(n)) tags.add(`km:${km}`)

  return tags
}

/**
 * Returns true if events A and B have conflicting tags in any category.
 * Conflict = within a category, A and B have different tag sets (different
 * presence, or different specific tags). Identical sets in all categories
 * (including both empty) → no conflict, merge can proceed.
 *
 * Style is the one category where a strict SUBSET is tolerated: {trail} against
 * {trail, nw} merges, unless an extra style on the bigger side is stated in that
 * side's own name (`named:`). An extra style that only event_types carry is
 * almost always the enricher or a scraper seeing a side race of the same event:
 * Leśna Piątka Odwrotnie (biegnijmy {trail} vs an LLM-enriched {trail, nw})
 * stayed a duplicate this way. Measured on scraper_all 2026-11-08: 11 dedup
 * pairs and 1 merge pair were blocked only by a style subset, all 12 one event;
 * the rule merges 11 of them and keeps apart the one whose name says
 * "oraz marsz Nordic Walking" (a conservative miss). A name that states the
 * extra style is how a separate NW race reads ("Wataha 7 km Nordic Walking").
 * Disjoint style sets ({trail} vs {ocr}) still conflict.
 */
function styleSubsetTolerated(inA, inB, tagsA, tagsB) {
  const aInB = inA.every(t => inB.includes(t))
  const bInA = inB.every(t => inA.includes(t))
  if (aInB === bInA) return false
  const [small, big, bigTags] = aInB ? [inA, inB, tagsB] : [inB, inA, tagsA]
  return big
    .filter(t => !small.includes(t))
    .every(t => !bigTags.has(`named:${t.slice('style:'.length)}`))
}

function hasDistinguishingConflict(tagsA, tagsB) {
  const categories = new Set()
  for (const t of tagsA) categories.add(t.split(':')[0])
  for (const t of tagsB) categories.add(t.split(':')[0])
  // `named:` only qualifies `style:`; it is never compared on its own.
  categories.delete('named')
  // One shared distance is enough: "Piątka i Dycha" and "Dycha" can be one event.
  categories.delete('km')
  if (nameDistancesConflict(kmOf(tagsA), kmOf(tagsB))) return true
  for (const cat of categories) {
    const inA = [...tagsA].filter(t => t.startsWith(cat + ':'))
    const inB = [...tagsB].filter(t => t.startsWith(cat + ':'))
    // One side has no info for this category (e.g. unenriched scraper row with
    // event_types=null vs LLM-enriched row with trail/nw). Absence ≠ denial —
    // skip rather than flagging a spurious conflict.
    //
    // Exception: the `kids:` category is name-derived (a kids-NAMED event vs a
    // non-kids-named one) and reliable on both sides, so one-sided presence IS a
    // conflict — "Kamień Extreme Kids 2026" must not fold into "21. Kamień
    // Extreme". (Enrichment-derived `audience:kids` stays tolerant: a same-event
    // row tagged kids by the LLM should still merge with one that wasn't.)
    if (inA.length === 0 || inB.length === 0) {
      if (cat === 'kids') return true
      continue
    }
    if (inA.length === inB.length && inA.every(t => inB.includes(t))) continue
    if (cat === 'style' && styleSubsetTolerated(inA, inB, new Set(tagsA), new Set(tagsB))) continue
    return true
  }
  return false
}

// hasDistinguishingConflict is stricter for AUTO-MERGE: a style subset merges
// there only when the extra style is not stated in the bigger side's name. For
// review any subset is fine — a
// subset means one source simply saw more sub-races than the other, which is
// the normal shape of a cross-source duplicate. The Krajenka pair is exactly
// this and was invisible until the rule was relaxed here.
//
// A genuinely DISJOINT set in a category (distance:half vs distance:full) still
// excludes the pair, as does a one-sided kids: tag — a kids-named race is a
// different event, not a less-complete view of the same one.
/** Review-list guard used by run-dedup.js (isReviewCandidate). */
function hasHardConflict(tagsA, tagsB) {
  const categories = new Set()
  for (const t of [...tagsA, ...tagsB]) categories.add(t.split(':')[0])
  categories.delete('named') // qualifies style: only, see hasDistinguishingConflict
  categories.delete('km')
  if (nameDistancesConflict(kmOf(tagsA), kmOf(tagsB))) return true
  for (const cat of categories) {
    const inA = [...tagsA].filter((t) => t.startsWith(cat + ':'))
    const inB = [...tagsB].filter((t) => t.startsWith(cat + ':'))
    if (inA.length === 0 || inB.length === 0) {
      if (cat === 'kids') return true
      continue
    }
    const aSubsetB = inA.every((t) => inB.includes(t))
    const bSubsetA = inB.every((t) => inA.includes(t))
    if (!aSubsetB && !bSubsetA) return true
  }
  return false
}

function isEmpty(val) {
  return val === null || val === undefined ||
    (Array.isArray(val) && val.length === 0) ||
    val === ''
}

/**
 * Find a matching calendar_events row for the given normalized event.
 * Checks source_links jsonb first, then fuzzy match.
 */
async function findExistingMatch(event) {
  if (!supabase) return null

  // 1. Check if any source_link from this event exists in calendar_events
  const sourceLinks = event.source_links || []
  for (const link of sourceLinks) {
    if (!link.source_id) continue

    const { data } = await supabase
      .from('calendar_events')
      .select('*')
      .contains('source_links', JSON.stringify([{ source: link.source, source_id: link.source_id }]))

    if (data && data.length > 0) return data[0]
  }

  // Fallback: legacy source/source_id columns
  if (event.source_id) {
    const { data: legacy } = await supabase
      .from('calendar_events')
      .select('*')
      .eq('source', event.source)
      .eq('source_id', event.source_id)
      .single()

    if (legacy) return legacy
  }

  // 2. Cross-source fuzzy match: same date + name similarity
  const { data: candidates } = await supabase
    .from('calendar_events')
    .select('*')
    .eq('date', event.date)

  if (!candidates) return null

  for (const c of candidates) {
    if (citiesConflict(c.location, event.location)) continue
    const jaccard = jaccardSimilarity(c.name, event.name)
    const locMatch = citiesMatch(c.location, event.location)

    if (jaccard > 0.6) return c
    if (locMatch && jaccard > 0.35) return c
    if (locMatch && distinctTokenSimilarity(c.name, event.name) > 0.4) return c
    if (locMatch && tokenize(c.name).length <= 3 && tokenize(event.name).length <= 3 && jaccard > 0.25) return c
  }

  return null
}

/** The event id of a dostartu sign-up link: 17700 for both `/permalink-v17700` and `/3-uliczna-mila-4-parkowa-piatka-v17700`. */
function dostartuSignupId(url) {
  return String(url ?? '').trim().match(/^https?:\/\/(?:www\.)?dostartu\.pl\/[^/?#]*-v(\d+)\/?(?:[?#]|$)/i)?.[1] ?? null
}

/** Both rows sign up at one dostartu event, however each source spells the link. */
function sameDostartuSignup(a, b) {
  const id = dostartuSignupId(a?.registration_url)
  return id !== null && id === dostartuSignupId(b?.registration_url)
}

/**
 * Merge two rows of the same date on their dostartu sign-up alone, whatever the
 * names and towns say? Callers compare the dates. Measured on scraper_all
 * 2027-01-01: 5 same-date pairs shared an id, each of them one event, and the
 * name rules missed them ("3. Uliczna Mila / 4. Parkowa Piątka" and "Mistrzostwa
 * Polski Masters … Uliczna Mila" score 0.22) or the towns differed (Łochów and
 * Jerzyska). A kids race, or another distance, edition or style, stays a row of its own.
 */
function mergesBySignup(a, b) {
  return sameDostartuSignup(a, b) && !hasHardConflict(distinguishingTags(a), distinguishingTags(b))
}

export { dostartuSignupId, sameDostartuSignup, mergesBySignup, findExistingMatch, jaccardSimilarity, nameContainsName, citiesMatch, citiesConflict, tokenize, SOURCE_PRIORITY, distinguishingTags, hasDistinguishingConflict, hasHardConflict, nameDistances, nameDistancesConflict }
