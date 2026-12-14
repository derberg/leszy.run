// A race with no distances borrows them from its previous edition.
//
// Distances rarely change between editions, and a pending 2027 row is usually
// scraped months before the organizer publishes anything about it: on
// 2026-12-14 "Bieg Tygrysa" (Orzysz, 2027-08-07) and "31 Bieg o Nóż Komandosa"
// (Lubliniec, 2027-10-09) were empty while their 2026 editions in
// calendar_events listed 2, 12, 20, 30 km and 10 km. A copy is better than a
// blank, and it never blocks the real value: the row records the edition it
// copied from in calendar_events.distances_copied_from, and run-publish treats
// copied distances as empty, so the first distances the source publishes
// replace them (publishToCalendar in src/scrapers/index.js).
//
// Pure: the caller hands in the calendar_events rows to search.

import { tokenize, distinguishingTags, hasDistinguishingConflict } from '../scrapers/dedup.js'

/** An edition copied from is at most this many days older than the race. */
export const PREVIOUS_EDITION_MAX_DAYS = 800

/**
 * Similarity (editionNameSimilarity) at or above which two races in one town
 * are one series. Measured on calendar_events 2026-12-14 by pretending each of
 * the 2,400 rows with distances had none: at 0.6 every pair read by hand was
 * one race, at 0.5 the pairs included Turbacz Winter/Summer Trail and Grand
 * Prix Biskupca #2/#3.
 */
export const PREVIOUS_EDITION_MIN_SIMILARITY = 0.6

/** Below the bar but at or above this, a candidate is reported as a near miss. */
export const NEAR_MISS_SIMILARITY = 0.34

// Statuses whose distances a person accepted (active) or that ran under that
// name until called off (cancelled). A pending row is unreviewed; a rejected
// one was killed as wrong.
const SOURCE_STATUSES = new Set(['active', 'cancelled'])

// Words that only number an edition or state that there is one, and function
// words that make two different races look alike ("Bieg dla WOŚP" and
// "Bieg dla Serca").
const IGNORED_WORDS = new Set([
  'edycja', 'edycji', 'edycję', 'edycje', 'jubileuszowa', 'jubileuszowy',
  'dla', 'przy', 'pod', 'nad', 'oraz', 'imienia', 'the', 'and', 'for',
])

// Generic words (dedup's STOP_WORDS): "Bieg" in two names says nothing about
// whether they are one race. Compared only when nothing else is left.
const GENERIC_WORDS = new Set(['bieg', 'run', 'maraton', 'marathon', 'biegi', 'zawody', 'impreza'])

// A season or time of day in the name makes a different race of one series:
// Zimowy Bieg Zbója is not Bieg Zbója, Gdynia Ultra Way Winter Race is not the
// Summer Race (both in calendar_events on 2026-12-14).
const VARIANT_PATTERNS = [
  /\bzim(?:a|ow\p{L}*)(?!\p{L})|\bwinter\b/iu,
  /\blato(?!\p{L})|\bletni\p{L}*|\bsummer\b/iu,
  /\bwiosn\p{L}*|\bwiosen\p{L}*|\bspring\b/iu,
  /jesie[nń]\p{L}*|\bautumn\b/iu,
  /\bnoc(?:n\p{L}*)?(?!\p{L})|\bnight\b/iu,
]

/** True when the value holds at least one distance. */
export function hasDistances(value) {
  if (Array.isArray(value)) return value.some((d) => String(d ?? '').trim())
  if (typeof value === 'string') return value.split(',').some((d) => d.trim())
  return false
}

/** Distances a person set: run-publish never writes over them, copied or not. */
export function distancesLocked(ce) {
  const has = (list) => Array.isArray(list) && list.includes('distances')
  return has(ce?.locked_fields) || has(ce?.community_locked_fields)
}

function fold(s) {
  return String(s || '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '')
}

function locationText(loc) {
  if (!loc) return null
  if (typeof loc === 'string') return loc
  if (typeof loc === 'object') return loc.city || null
  return String(loc)
}

// The town part of a location: before the first comma, dash or bracket,
// letters only, diacritics folded. "Krajkowo / Mosina" keeps both words.
function townWords(location) {
  const head = String(locationText(location) || '')
    .replace(/\s*(ul\.|al\.|os\.|pl\.)\s.*/i, '')
    .split(/[,\-–(]/)[0]
  const town = fold(head).replace(/[^a-z]+/g, ' ').trim()
  return town ? town.split(' ').filter((w) => w.length >= 3) : []
}

/**
 * True when both locations name the same town. Stricter than dedup's
 * citiesMatch, which compares substrings and so found Wrocław inside
 * Inowrocław. One location's town may be whole words of the other's ("Mosina"
 * in "Krajkowo / Mosina").
 */
export function sameTown(locA, locB) {
  const a = townWords(locA).join(' ')
  const b = townWords(locB).join(' ')
  if (!a || !b) return false
  const inside = (small, big) => (' ' + big + ' ').includes(' ' + small + ' ')
  return a === b || inside(a, b) || inside(b, a)
}

// A name word that is the town or its adjective ("Lisewski" in Lisewo,
// "Biskupca" in Biskupiec): the same first letters, at least four.
function isTownWord(token, towns) {
  const t = fold(token)
  if (t.length < 4) return false
  return towns.some((w) => {
    const n = Math.max(4, Math.min(t.length, w.length) - 3)
    return t.slice(0, n) === w.slice(0, n)
  })
}

/**
 * Name tokens with the edition taken out. dedup's tokenize already drops
 * numbers (an ordinal, a year), Roman numerals and words under three letters;
 * this also drops any word holding a digit ("31-szy", "2026r", "10k": a
 * distance in the name is compared by variantConflict instead) and the
 * IGNORED_WORDS.
 */
export function editionNameTokens(name) {
  return tokenize(String(name || ''))
    .filter((t) => !/\d/.test(t))
    .filter((t) => !IGNORED_WORDS.has(t))
}

function jaccard(x, y) {
  const setA = new Set(x)
  const setB = new Set(y)
  if (setA.size === 0 || setB.size === 0) return 0
  const shared = [...setA].filter((t) => setB.has(t)).length
  return shared / new Set([...setA, ...setB]).size
}

/**
 * Jaccard similarity of the names of two races in one town, after removing
 * the edition markers, the town and the generic words ("bieg"). When nothing
 * but generic words is left on both sides ("Półmaraton Opole", "3 Półmaraton
 * Opole"), the generic words are compared instead.
 */
export function editionNameSimilarity(a, b, location = null) {
  const towns = townWords(location)
  const allA = editionNameTokens(a).filter((t) => !isTownWord(t, towns))
  const allB = editionNameTokens(b).filter((t) => !isTownWord(t, towns))
  const specificA = allA.filter((t) => !GENERIC_WORDS.has(t))
  const specificB = allB.filter((t) => !GENERIC_WORDS.has(t))
  if (specificA.length === 0 && specificB.length === 0) return jaccard(allA, allB)
  return jaccard(specificA, specificB)
}

function nameDistances(name) {
  const out = new Set()
  for (const m of String(name || '').matchAll(/(\d+(?:[.,]\d+)?)\s*(?:k|km)\b/gi)) {
    out.add(String(parseFloat(m[1].replace(',', '.'))))
  }
  return out
}

/**
 * True when the names state a different season, time of day or distance:
 * "Silesia 10K RUN" is not "Silesia 5K RUN", and "Chwałowicki Maraton
 * Napoleoński - Wiosna" is not the summer one. One side stating it and the
 * other not counts as different.
 */
export function variantConflict(a, b) {
  for (const re of VARIANT_PATTERNS) {
    if (re.test(String(a || '')) !== re.test(String(b || ''))) return true
  }
  const da = nameDistances(a)
  const db = nameDistances(b)
  if (da.size !== db.size) return true
  return [...da].some((d) => !db.has(d))
}

function editionFreeTags(event) {
  const tags = distinguishingTags(event)
  for (const t of [...tags]) if (t.startsWith('edition:')) tags.delete(t)
  return tags
}

function daysBetween(earlier, later) {
  return Math.round((Date.parse(later) - Date.parse(earlier)) / 86400000)
}

function distanceList(value) {
  if (Array.isArray(value)) return value.map((d) => String(d).trim()).filter(Boolean)
  return String(value || '').split(',').map((d) => d.trim()).filter(Boolean)
}

/**
 * Finds the edition of `target` whose distances it may copy.
 *
 * @param {{ id?: string, name: string, date: string, location?: string,
 *           event_type?: string[], event_types?: string[] }} target
 * @param {Array<{ id: string, name: string, date: string, status: string,
 *           location?: string, distances?: string[], event_type?: string[],
 *           distances_copied_from?: string|null }>} pool calendar_events rows
 * @returns {{ match: object|null, nearMisses: object[] }}
 *   match: `{ id, name, date, location, distances, similarity }` of the most
 *   recent qualifying edition (a tie goes to the higher similarity).
 *   nearMisses: earlier rows in the same town with distances that look like the
 *   race but were refused, with `reason` (`below_threshold`, `name_variant` or
 *   `distinguishing_conflict`).
 */
export function findPreviousEdition(target, pool, {
  maxDays = PREVIOUS_EDITION_MAX_DAYS,
  minSimilarity = PREVIOUS_EDITION_MIN_SIMILARITY,
  nearMissSimilarity = NEAR_MISS_SIMILARITY,
} = {}) {
  const nearMisses = []
  if (!target?.date || !target?.name) return { match: null, nearMisses }
  const targetLoc = locationText(target.location)
  if (!targetLoc) return { match: null, nearMisses }
  let targetTags = null
  const candidates = []

  for (const ce of pool || []) {
    if (!ce || ce.id === target.id) continue
    if (!SOURCE_STATUSES.has(ce.status)) continue
    // Only distances that came from a source or a person: a copy of a copy
    // would carry one edition's numbers forward with nothing behind them.
    if (ce.distances_copied_from) continue
    if (!hasDistances(ce.distances)) continue
    // A bare number is a decimal split on its comma ("21", "0975 km"): the
    // list is broken, and a copy would spread it to the next edition.
    if (distanceList(ce.distances).some((d) => /^\d+$/.test(d))) continue
    if (!ce.date || ce.date >= target.date) continue
    const age = daysBetween(ce.date, target.date)
    if (!(age > 0 && age <= maxDays)) continue
    if (!sameTown(targetLoc, ce.location)) continue

    const similarity = editionNameSimilarity(target.name, ce.name, targetLoc)
    if (similarity < Math.min(nearMissSimilarity, minSimilarity)) continue
    const entry = {
      id: ce.id,
      name: ce.name,
      date: ce.date,
      location: locationText(ce.location),
      distances: distanceList(ce.distances),
      similarity: Math.round(similarity * 1000) / 1000,
    }
    if (similarity < minSimilarity) {
      nearMisses.push({ ...entry, reason: 'below_threshold' })
      continue
    }
    if (variantConflict(target.name, ce.name)) {
      nearMisses.push({ ...entry, reason: 'name_variant' })
      continue
    }
    targetTags ??= editionFreeTags(target)
    if (hasDistinguishingConflict(targetTags, editionFreeTags(ce))) {
      nearMisses.push({ ...entry, reason: 'distinguishing_conflict' })
      continue
    }
    candidates.push(entry)
  }

  candidates.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.similarity - a.similarity))
  return { match: candidates[0] || null, nearMisses }
}

/**
 * What run-publish writes for the distances of a row that ends up with none.
 *
 * @param {object} row the calendar_events row as it will stand after this
 *   publish: its distances, `distances_copied_from`, lock lists, name, date,
 *   location and event_type
 * @param {object[]} pool calendar_events rows to search
 * @param {string} today Warsaw date, YYYY-MM-DD: a race already run gets nothing
 * @returns {{ write: { distances: string[], distances_copied_from: string }|null,
 *             match: object|null, nearMisses: object[] }}
 */
export function previousEditionFill(row, pool, today) {
  const none = { write: null, match: null, nearMisses: [] }
  if (!row || distancesLocked(row)) return none
  if (!row.date || (today && row.date < today)) return none
  // Real distances stay. Copied ones are refreshed when a newer edition shows up.
  if (hasDistances(row.distances) && !row.distances_copied_from) return none
  const { match, nearMisses } = findPreviousEdition(row, pool)
  if (!match) return { write: null, match: null, nearMisses }
  const current = distanceList(row.distances)
  const same = row.distances_copied_from === match.id
    && current.length === match.distances.length
    && current.every((d, i) => d === match.distances[i])
  if (same) return { write: null, match, nearMisses }
  return { write: { distances: match.distances, distances_copied_from: match.id }, match, nearMisses }
}

/**
 * run-publish's rule for a source's own distances on an existing row. Fills
 * an empty field, or upgrades when the source lists strictly more distances.
 * Copied distances count as empty, so the source's replace them whatever their
 * number, and the marker is cleared. Never touches locked distances.
 *
 * @param {object} ce calendar_events row (distances, distances_copied_from, lock lists)
 * @param {string|string[]|null} saValue scraper_all distances (comma string or array)
 * @returns {{ upd: object, skipped: object[] }}
 */
export function sourceDistancesUpdate(ce, saValue) {
  const upd = {}
  const skipped = []
  const saDistances = distanceList(saValue)
  if (distancesLocked(ce)) {
    if (saDistances.length) skipped.push({ field: 'distances', reason: 'locked', ce_value: ce.distances, sa_value: saValue })
    return { upd, skipped }
  }
  if (!saDistances.length) return { upd, skipped }
  const copied = Boolean(ce.distances_copied_from)
  const ceDistances = copied ? [] : (Array.isArray(ce.distances) ? ce.distances : [])
  if (ceDistances.length === 0 || saDistances.length > ceDistances.length) {
    upd.distances = saDistances
    if (copied) upd.distances_copied_from = null
  } else if (saDistances.length === ceDistances.length) {
    // Same count: no upgrade, even when the values differ.
    if (!saDistances.every((d) => ceDistances.includes(d))) {
      skipped.push({ field: 'distances', reason: 'same_count_different_values', ce_value: ceDistances, sa_value: saDistances })
    }
  } else {
    skipped.push({ field: 'distances', reason: 'lower_count', ce_value: ceDistances, sa_value: saDistances })
  }
  return { upd, skipped }
}

/**
 * A person writing the distances (admin edit, accepted report) makes them real:
 * the copy marker goes with the copied values. Returns the update to send.
 */
export function withCopyMarkerCleared(updates) {
  if (!updates || !Object.prototype.hasOwnProperty.call(updates, 'distances')) return updates
  return { ...updates, distances_copied_from: null }
}
