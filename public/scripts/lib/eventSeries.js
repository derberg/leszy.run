// One address per race series on /kalendarz.
//
// Every calendar row used to get its own page at /kalendarz/<name>-<yyyy-mm-dd>, so each
// year of the same race, and the kids' race held beside the adults' one, had a separate
// address: links, search ranking and shares were split between them, and last year's page
// went noindex the day after the race. Now:
//
//   /kalendarz/<series>               the series' current edition: the next one to happen,
//                                     or the last one when none is announced yet. Always
//                                     indexed; its address never changes.
//   /kalendarz/<series>/<yyyy-mm-dd>  every other edition, by its first day
//
// An edition is every race of the series within EDITION_WINDOW_DAYS of its first day, so the
// kids' race the day before the main one and a two-day festival land on one page, each race
// with its own registration and regulamin.
//
// A series is the rows that share a name and a town once the year, the edition number
// ("XVI", "13.", "2 edycja") and dates are taken out of the name. A kids' race (is_kids,
// type "dzieci", or a kids word in its name) whose name contains another series' name in
// the same town, within the edition window of one of its races, joins that series:
// "IV Bieg Zająca - dzieci" joins "IV Bieg Zająca".
//
// The series slug is assigned once, by publish-event-pages.js, and stored in the manifest
// entry (`series`). Later runs keep it by event id, so a new race with the same name in
// another town never renames an existing page: it gets the town in its own slug instead.
// When a race's series does change, its old series address is kept in `former_series` and
// becomes a redirect. A series whose races all leave the calendar for a while (sent back to
// pending, rejected and restored) is remembered in the series registry (name|town → slug,
// kalendarz-series.json in Storage, never pruned), so it returns at its old address, and no
// other series takes that address meanwhile.

export const EDITION_WINDOW_DAYS = 3
export const FORMER_SERIES_MAX = 10
// Registry key prefix of a slug given up with --reslug (no series key starts with "~").
export const TOMBSTONE = '~dropped|'
// Registry key prefix of a series merged into another by hand: ~merge|<its key> → the slug it joined.
export const ALIAS = '~merge|'
export const ALIAS_KEY = '~mergekey|'
// Addresses under /kalendarz/ that are not a series.
export const RESERVED_SERIES = new Set(['dodaj', 'events-json', 'index', 'og-png'])

const POLISH_MAP = {
  'ą': 'a', 'ć': 'c', 'ę': 'e', 'ł': 'l', 'ń': 'n', 'ó': 'o', 'ś': 's', 'ź': 'z', 'ż': 'z',
}

/** Lower case, ASCII, words separated by one space: 'Bieg Zająca – dzieci!' → 'bieg zajaca dzieci'. */
export function fold(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, ch => POLISH_MAP[ch])
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const slugOf = text => fold(text).replace(/ /g, '-')

// Roman numerals up to 100, never the lone "i" (Polish "and").
const ROMAN = /^(c|xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/
const isRoman = t => t !== 'i' && t !== '' && ROMAN.test(t)
const isYear = t => /^(19|20)\d{2}r?$/.test(t)
const isOrdinal = t => /^\d{1,3}$/.test(t)
const EDITION_WORDS = new Set(['edycja', 'edycji', 'ed'])
// A race run every month names its edition by the month at the end ("Panewnicki Bieg Dzika –
// edycja XIV - maj", "MLB 5 km - Luty 2027"): there the month is the edition, not the name.
// Only the last word, and only the nominative: "Poznański Czerwiec '56", "3 Maja" and
// "Bieg Listopadowy" are names.
const MONTHS = new Set(['styczen', 'luty', 'marzec', 'kwiecien', 'maj', 'czerwiec', 'lipiec', 'sierpien', 'wrzesien', 'pazdziernik', 'listopad', 'grudzien'])
// A stage of a series run in stages ("Etap IV", "etap 2", "II runda", "etap finałowy") is
// an edition of that series, not a series of its own. "runda" only with a roman numeral:
// "Sokołowska RUNda" and "BIEG RUNda 29" are names.
const STAGE_MARK = { etap: t => isRoman(t) || t === 'i' || isOrdinal(t) || /^final/.test(t), runda: t => isRoman(t) || t === 'i' }

/**
 * The series part of a race name: no year, no date, no edition number.
 * 'XVI Cross Straceńców 2026' → 'cross stracencow'.
 */
export function seriesName(name) {
  const text = String(name ?? '')
    // dates such as 4.04.2026r or (26.04.2026), before folding turns the dots into spaces
    .replace(/\b\d{1,2}[./-]\d{1,2}[./-](\d{4}|\d{2})\s*r?\.?/gi, ' ')
    // "2026 r." / "2026r": the year with its abbreviation
    .replace(/\b(19|20)\d{2}\s*r\b\.?/gi, ' ')
  const tokens = fold(text).split(' ').filter(Boolean)
  // Stage marks: the stage word and its number, on either side.
  const drop = new Set()
  tokens.forEach((t, i) => {
    const isMark = STAGE_MARK[t]
    if (!isMark) return
    if (i + 1 < tokens.length && isMark(tokens[i + 1])) drop.add(i).add(i + 1)
    // "<numeral> etap/runda" marks a stage, except at the very start of the name, where the
    // numeral is the edition and the word is the name: "VI RUNda KAMPINOS".
    else if (i > 1 && isMark(tokens[i - 1]) && tokens[i - 1] !== 'i') drop.add(i).add(i - 1)
    else if (i === 1 && t === 'etap' && isMark(tokens[0])) drop.add(i).add(i - 1)
    else if (i > 0 && tokens[i - 1] === 'i' && t === 'etap') drop.add(i).add(i - 1)
    else if (i > 0 && tokens[i - 1] === 'i' && t === 'runda') drop.add(i).add(i - 1)
  })
  const out = []
  for (let i = 0; i < tokens.length; i++) {
    if (drop.has(i)) continue
    const t = tokens[i]
    if (isYear(t) || isRoman(t)) continue
    // A name never starts with the Polish "i": there it is the numeral ("I Trójbieg Dębicki").
    if (t === 'i' && out.length === 0 && i + 1 < tokens.length) continue
    if (EDITION_WORDS.has(t)) continue
    // "13 PKO Białystok Półmaraton", "34. Żukowski Przełaj", "1 edycja ...": a number that
    // opens the name or stands next to "edycja" is the edition, not the race's name.
    if (isOrdinal(t) && (out.length === 0 || EDITION_WORDS.has(tokens[i + 1]) || EDITION_WORDS.has(tokens[i - 1]))) continue
    out.push(t)
  }
  if (out.length > 1 && MONTHS.has(out[out.length - 1])) out.pop()
  return out.join(' ') || fold(name)
}

/** The town: the location up to its first comma. 'Kędzierzyn-Koźle, OP' → 'kedzierzyn kozle'. */
export function townKey(location) {
  return fold(String(location ?? '').split(',')[0])
}

const KIDS_TOKENS = /^(dzieci|dziecka|dzieciak\w*|dzieciec\w*|dziecin\w*|kids?|junior\w*|juniora|mini|maluch\w*|malucha|przedszkol\w*|mlodziez\w*)$/

/** A kids' race: flagged by the pipeline, typed "dzieci", or named so. */
export function isKidsRace(entry) {
  if (entry?.is_kids === true) return true
  if (Array.isArray(entry?.event_type) && entry.event_type.includes('dzieci')) return true
  return fold(entry?.name).split(' ').some(t => KIDS_TOKENS.test(t))
}

const DAY_MS = 86400000
const dayOf = d => String(d ?? '').slice(0, 10)
const daysBetween = (a, b) => Math.round((Date.parse(`${dayOf(b)}T00:00:00Z`) - Date.parse(`${dayOf(a)}T00:00:00Z`)) / DAY_MS)

/** `needle` is a run of whole words in `hay` (both folded). */
const containsWords = (hay, needle) => ` ${hay} `.includes(` ${needle} `)

// A series name short enough to be a common phrase ("bieg", "kids run") never pulls in
// another town's kids' race on its own.
const attachable = key => key.split(' ').length >= 2 && key.length >= 8

/**
 * `kid` is the kids' race held beside `main`: same town, and its series name is main's
 * plus words that say kids. "III Szczeciński Bieg Klimatyczny - Bieg dla dzieci" beside
 * "III Szczeciński Bieg Klimatyczny". groupSeries puts such a pair on one page as two
 * races, so the admin "Duplikaty" tab must not offer them as one race listed twice.
 */
export function isKidsRaceBeside(kid, main) {
  const k = seriesName(kid?.name)
  const m = seriesName(main?.name)
  if (k === m || !attachable(m) || !containsWords(k, m)) return false
  if (townKey(kid?.location) !== townKey(main?.location)) return false
  const extra = ` ${k} `.replace(` ${m} `, ' ').trim().split(' ')
  return extra.some(t => KIDS_TOKENS.test(t))
}

/**
 * Group manifest slugs into series. Pure and deterministic.
 * @param {Record<string, object>} manifest slug → entry
 * @returns {{ key: string, name: string, town: string, slugs: string[] }[]}
 */
export function groupSeries(manifest) {
  const groups = new Map()
  const kids = []
  for (const [slug, entry] of Object.entries(manifest || {})) {
    if (!entry?.name || !entry?.date) continue
    const name = seriesName(entry.name)
    const town = townKey(entry.location)
    const key = `${name}|${town}`
    if (!groups.has(key)) groups.set(key, { key, name, town, slugs: [] })
    groups.get(key).slugs.push(slug)
    if (isKidsRace(entry)) kids.push({ slug, key, name, town, date: entry.date })
  }

  // A kids' race whose name holds another series' name, same town, same weekend, joins it.
  // The longest matching name wins ("bieg zajaca" over a shorter, looser one).
  for (const kid of kids) {
    let best = null
    for (const g of groups.values()) {
      if (g.key === kid.key || g.town !== kid.town || !attachable(g.name)) continue
      if (!containsWords(kid.name, g.name)) continue
      const near = g.slugs.some(s => s !== kid.slug && Math.abs(daysBetween(manifest[s].date, kid.date)) <= EDITION_WINDOW_DAYS)
      if (!near) continue
      if (!best || g.name.length > best.name.length) best = g
    }
    if (!best) continue
    const own = groups.get(kid.key)
    own.slugs = own.slugs.filter(s => s !== kid.slug)
    if (!own.slugs.length) groups.delete(kid.key)
    best.slugs.push(kid.slug)
  }

  const firstDate = g => g.slugs.map(s => dayOf(manifest[s].date)).sort()[0]
  return [...groups.values()]
    .map(g => ({ ...g, slugs: g.slugs.sort() }))
    .sort((a, b) => firstDate(a).localeCompare(firstDate(b)) || a.key.localeCompare(b.key))
}

// Words that do not tell one race from another: a name made only of these ("Bieg",
// "Biegi Górskie", "Nocny Bieg Niepodległości") always carries its town in the address.
const GENERIC_WORDS = new Set(('bieg biegi biegu biegow marsz rajd run running trail cross crossowy maraton polmaraton '
  + 'ultra dycha piatka mila sztafeta sztafety gorski gorskie gorska nocny nocna nocne uliczny uliczna uliczne '
  + 'przelajowy przelajowe lesny lesna lesne charytatywny charytatywna rodzinny rodzinna swiateczny mikolajkowy '
  + 'sylwestrowy noworoczny walentynkowy wielkanocny niepodleglosci wiosenny jesienny zimowy letni nordic walking '
  + 'grand prix memorial festiwal o na w i z ze dla po im km 5 10 5k 10k').split(' '))
export const isGenericName = name => fold(name).split(' ').every(t => GENERIC_WORDS.has(t))

const mostCommon = values => {
  const counts = new Map()
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v)
}

/**
 * Give every entry of `next` its series slug (`entry.series`), keeping the slug each event
 * had in `prev` (matched by event id), else the one the registry remembers for its series.
 * Mutates `next`, and `registry` (name|town → slug), which gains every series of `next`.
 * Pass the same manifest twice to fill in only what is missing.
 * @param {Record<string, object>} prev the published manifest
 * @param {Record<string, object>} next the manifest being built
 * @param {Record<string, string>} [registry] every series slug ever published, by series key
 * @param {{ reslug?: Iterable<string>, merge?: Iterable<[string, string]>, rename?: Iterable<[string, string]> }} [options]
 *   reslug: published slugs to give up on purpose (a naming rule was fixed): their series get
 *   a newly computed slug, and the old one becomes a redirect that no other series may take.
 *   merge: [from, to] series slugs, for a race renamed between years ("NieboCross - Pamięci
 *   Marka Nowakowskiego" → "II NieboCross"): `from`'s races join `to` for good (the registry
 *   keeps an alias), and the `from` address redirects
 *   rename: [from, to] series slugs: the series that carries `from` gets the address `to`, chosen by
 *   hand ("lisia-dycha-67-i-grand-prix-…" → "lisia-dycha"); `from` stays a redirect for good. Runs
 *   after the merges, so a merge target can be renamed in the same run.
 * @returns {{ id: string, from: string, to: string }[]} events whose series slug changed
 */
export function assignSeries(prev, next, registry = {}, { reslug = [], merge = [], rename = [] } = {}) {
  const dropped = new Set(reslug)
  const renameTo = new Map()
  for (const [from, to] of rename) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(to || '')) throw new Error(`--rename: ${to} is not an address (a-z, 0-9, single dashes)`)
    if (from === to) throw new Error(`--rename: ${from} to itself`)
    // A merge source is already a redirect: rename its target instead.
    if ([...merge].some(([f]) => f === from)) throw new Error(`--rename: ${from} is merged away; rename its target`)
    renameTo.set(from, to)
    dropped.add(from)
  }
  const prevById = new Map()
  for (const entry of Object.values(prev || {})) {
    if (entry?.id && entry.series) prevById.set(entry.id, entry)
  }
  const prevSeries = (slug) => prevById.get(next[slug].id)?.series
  let groups = groupSeries(next)
  for (const [from, to] of merge) {
    if (from === to) throw new Error(`--merge: ${from} into itself`)
    const target = groups.find(g => g.slugs.some(s => prevSeries(s) === to))
    if (!target) throw new Error(`--merge: no published series ${to}`)
    const sources = groups.filter(g => g.slugs.some(s => prevSeries(s) === from))
    if (!sources.length) throw new Error(`--merge: no published series ${from}`)
    for (const g of sources) {
      registry[`${ALIAS}${g.key}`] = to
      registry[`${ALIAS_KEY}${g.key}`] = target.key
      if (registry[g.key] === from) delete registry[g.key]
    }
    // An earlier merge into `from` follows it (A → B, then B → C: A joins C).
    for (const [k, v] of Object.entries(registry)) if (k.startsWith(ALIAS) && v === from) registry[k] = to
    dropped.add(from)
  }
  // A series merged by hand (a race renamed between years) joins the series whose races carry
  // the address it was merged into, found by event id, so it follows that series through a
  // rename of its own. A merged series whose target has left the calendar stays on its own.
  // The target's key is kept too, so a target that left the calendar for a while is found
  // again by its key when it returns.
  const aliasTo = new Map(Object.entries(registry).filter(([k]) => k.startsWith(ALIAS)).map(([k, v]) => [k.slice(ALIAS.length), v]))
  const targetOf = (key) => {
    const own = groups.filter(g => !aliasTo.has(g.key))
    return own
      .map(g => [g, g.slugs.filter(s => prevSeries(s) === aliasTo.get(key)).length])
      .filter(([, n]) => n > 0)
      .sort((x, y) => y[1] - x[1])[0]?.[0]
      || own.find(g => g.key === registry[`${ALIAS_KEY}${key}`])
  }
  const mergedInto = new Map()
  for (const g of groups) {
    const t = aliasTo.has(g.key) ? targetOf(g.key) : null
    if (!t) continue
    t.slugs.push(...g.slugs)
    g.slugs = []
    mergedInto.set(g.key, t)
  }
  groups = groups.filter(g => g.slugs.length)

  // A series address may never be an edition's own (old-style) address, nor one the
  // registry keeps for another series.
  // A slug given up on purpose stays a redirect forever: the registry keeps it under a
  // tombstone key that no series can have.
  for (const slug of dropped) registry[`${TOMBSTONE}${slug}`] = slug
  const reserved = new Map()
  for (const [key, slug] of Object.entries(registry)) {
    if (key.startsWith(ALIAS) || key.startsWith(ALIAS_KEY)) continue
    if (!reserved.has(slug)) reserved.set(slug, new Set())
    reserved.get(slug).add(key)
  }
  const liveKeys = new Set(groups.map(g => g.key))
  const taken = new Set([...RESERVED_SERIES, ...Object.keys(next), ...dropped])
  // A new slug: never one the registry keeps for any series.
  const free = (slug, g) => !taken.has(slug) && [...(reserved.get(slug) || [g.key])].every(k => k === g.key)
  // A slug the group's races already carried: kept unless another series on the calendar
  // holds it, so a race whose name or town is corrected keeps its address.
  const keepable = (slug, g) => !taken.has(slug) && [...(reserved.get(slug) || [])].every(k => k === g.key || (!liveKeys.has(k) && !k.startsWith(TOMBSTONE)))
  const slugFor = new Map()

  // 1. Groups that had a slug keep it: the most common one among their races, else the
  // one the registry remembers for the series.
  const fresh = []
  const renamed = new Set()
  for (const g of groups) {
    const had = mostCommon(g.slugs.map(s => prevById.get(next[s].id)?.series).filter(Boolean))
    const from = had.find(s => renameTo.has(s))
    if (from) {
      const to = renameTo.get(from)
      // Not an address another series on the calendar carries (it keeps its own in step 1).
      const heldByOther = groups.some(o => o !== g && o.slugs.some(x => prevSeries(x) === to))
      if (heldByOther || !free(to, g) || dropped.has(to)) throw new Error(`--rename: ${to} is taken`)
      taken.add(to)
      slugFor.set(g, to)
      renamed.add(from)
      continue
    }
    const keep = had.find(s => keepable(s, g)) || (registry[g.key] && free(registry[g.key], g) ? registry[g.key] : null)
    if (keep) {
      taken.add(keep)
      slugFor.set(g, keep)
    } else {
      fresh.push(g)
    }
  }

  // 2. New groups: the bare name when no other series has it; the town is added when
  // another series (old or new) shares the name, so "Bieg Niepodległości" in many towns
  // never hands one town the plain address.
  const baseCount = new Map()
  for (const g of fresh) baseCount.set(slugOf(g.name), (baseCount.get(slugOf(g.name)) || 0) + 1)
  for (const g of fresh) {
    const base = slugOf(g.name) || 'bieg'
    // A long location ("Plaża Miejska w Grudziądzu ul. Zaleśna 1") gives its first words.
    const town = slugOf(g.town.split(' ').slice(0, 3).join(' '))
    const candidates = []
    if (baseCount.get(base) === 1 && !isGenericName(g.name) && !/\d{4}-\d{2}-\d{2}$/.test(base)) candidates.push(base)
    if (town) candidates.push(`${base}-${town}`)
    let slug = candidates.find(c => free(c, g))
    for (let n = 2; !slug; n++) {
      const c = `${town ? `${base}-${town}` : base}-${n}`
      if (free(c, g)) slug = c
    }
    taken.add(slug)
    slugFor.set(g, slug)
  }

  for (const from of renameTo.keys()) if (!renamed.has(from)) throw new Error(`--rename: no published series ${from}`)

  // An alias follows its target's address and key, whatever happened to them in this run
  // (given up with reslug, renamed).
  for (const [key, t] of mergedInto) {
    registry[`${ALIAS}${key}`] = slugFor.get(t)
    registry[`${ALIAS_KEY}${key}`] = t.key
  }

  const live = new Set(slugFor.values())
  const changed = []
  for (const g of groups) {
    const slug = slugFor.get(g)
    // The registry follows the slug: a series renamed (its key changed) hands its old key's
    // entry over, so the slug has one owner.
    for (const k of reserved.get(slug) || []) if (k !== g.key) delete registry[k]
    registry[g.key] = slug
    for (const s of g.slugs) {
      const entry = next[s]
      const before = entry.id ? prevById.get(entry.id) : null
      const former = [...(before?.former_series || [])]
      if (before?.series && before.series !== slug) {
        former.push(before.series)
        changed.push({ id: entry.id, from: before.series, to: slug })
      }
      entry.series = slug
      const kept = [...new Set(former)].filter(f => f && !live.has(f)).slice(-FORMER_SERIES_MAX)
      if (kept.length) entry.former_series = kept
      else delete entry.former_series
    }
  }
  return changed
}

const raceOrder = manifest => (a, b) =>
  Number(isKidsRace(manifest[a])) - Number(isKidsRace(manifest[b]))
  || dayOf(manifest[a].date).localeCompare(dayOf(manifest[b].date))
  || String(manifest[a].name).localeCompare(String(manifest[b].name), 'pl')
  || a.localeCompare(b)

/**
 * Every page of the calendar's race section, from a manifest whose entries carry `series`
 * (entries without one are assigned here, as publish would).
 * @param {Record<string, object>} manifest slug → entry
 * @param {string} today YYYY-MM-DD
 * @returns {{
 *   pages: { path: string, series: string, edition: string, isMain: boolean, lastDate: string,
 *            slugs: string[], editions: { edition: string, path: string, isMain: boolean, lastDate: string, name: string }[] }[],
 *   pathBySlug: Record<string, string>,
 *   linkBySlug: Record<string, string>,
 *   mainBySeries: Record<string, string>,
 * }}
 */
export function seriesPages(manifest, today) {
  if (Object.values(manifest || {}).some(e => e?.name && e?.date && !e.series)) assignSeries(manifest, manifest)

  const bySeries = new Map()
  for (const [slug, entry] of Object.entries(manifest || {})) {
    if (!entry?.series || !entry?.date) continue
    if (!bySeries.has(entry.series)) bySeries.set(entry.series, [])
    bySeries.get(entry.series).push(slug)
  }

  const pages = []
  const pathBySlug = {}
  // A link to one race: its page, plus `#<slug>` (its tab, raceTabId) when the page has more than one.
  const linkBySlug = {}
  const mainBySeries = {}
  for (const [series, slugs] of [...bySeries.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    slugs.sort((a, b) => dayOf(manifest[a].date).localeCompare(dayOf(manifest[b].date)) || a.localeCompare(b))
    const editions = []
    for (const slug of slugs) {
      const date = dayOf(manifest[slug].date)
      const last = editions[editions.length - 1]
      if (last && daysBetween(last.edition, date) <= EDITION_WINDOW_DAYS) {
        last.slugs.push(slug)
        last.lastDate = date
      } else {
        editions.push({ edition: date, lastDate: date, slugs: [slug] })
      }
    }
    const main = editions.find(e => e.lastDate >= today) || editions[editions.length - 1]
    const list = editions.map(e => {
      const isMain = e === main
      const ordered = [...e.slugs].sort(raceOrder(manifest))
      return {
        edition: e.edition,
        lastDate: e.lastDate,
        isMain,
        path: isMain ? `/kalendarz/${series}` : `/kalendarz/${series}/${e.edition}`,
        name: manifest[ordered[0]].name,
        slugs: ordered,
      }
    })
    mainBySeries[series] = `/kalendarz/${series}`
    const summary = list.map(({ edition, path, isMain, lastDate, name }) => ({ edition, path, isMain, lastDate, name }))
    for (const e of list) {
      for (const s of e.slugs) {
        pathBySlug[s] = e.path
        linkBySlug[s] = e.slugs.length > 1 ? `${e.path}#${s}` : e.path
      }
      pages.push({ path: e.path, series, edition: e.edition, isMain: e.isMain, lastDate: e.lastDate, slugs: e.slugs, editions: summary })
    }
  }
  return { pages, pathBySlug, linkBySlug, mainBySeries }
}

const DATE_AT_END = /(\d{4}-\d{2}-\d{2})(-[0-9a-f]{4})?$/

/**
 * The redirect stubs the build writes, path → { target, event }: never over a live page and
 * never twice (the first claim wins).
 *  - /kalendarz/<series>/<date> for every date a race of a page has or had (its own, and
 *    the one in each former address), under its series and every former one → the page:
 *    the current edition's dated address (a page of its own once the next edition takes
 *    over), and an edition's old address after its date moved or a race the day before
 *    joined it;
 *  - every race's old address /kalendarz/<name>-<date> (the manifest key), and every one it
 *    had before (former_slugs) → its page;
 *  - a series address the race left (former_series) → its series page.
 * @returns {Map<string, { target: string, event: object }>}
 */
export function seriesRedirects(pages, manifest, pathBySlug) {
  const live = new Set(pages.map(p => p.path))
  const stubs = new Map()
  const add = (path, target, event) => {
    if (!path || path === target || live.has(path) || stubs.has(path)) return
    stubs.set(path, { target, event })
  }
  for (const page of pages) {
    for (const slug of page.slugs) {
      const event = manifest[slug]
      const dates = new Set([dayOf(event.date)])
      for (const former of [slug, ...(event.former_slugs || [])]) {
        const m = DATE_AT_END.exec(former)
        if (m) dates.add(m[1])
      }
      for (const series of [page.series, ...(event.former_series || [])]) {
        for (const d of dates) add(`/kalendarz/${series}/${d}`, page.path, event)
      }
    }
  }
  for (const [slug, event] of Object.entries(manifest)) {
    const target = pathBySlug[slug]
    if (!target) continue
    add(`/kalendarz/${slug}`, target, event)
    for (const former of event.former_slugs || []) add(`/kalendarz/${former}`, target, event)
  }
  for (const [slug, event] of Object.entries(manifest)) {
    if (!pathBySlug[slug]) continue
    for (const former of event.former_series || []) add(`/kalendarz/${former}`, `/kalendarz/${event.series}`, event)
  }
  return stubs
}

/**
 * The results page of a race LESZY.RUN timed: the past public event of
 * public/events/.manifest.json linked by leszyrun_event_id, else the one with the race's
 * date, series name and town (a calendar row not linked to its event). Null otherwise.
 * @param {object} race a kalendarz manifest entry
 * @param {{ id: string, slug: string, name: string, date: string, location?: string }[]} events
 */
export function resultsPathOf(race, events) {
  // Only an event that timed someone. stats.participants counts entries, not finishers,
  // so an event with entries but no results must not count.
  const timed = (events || []).filter(e => e.results?.length > 0)
  const ev = timed.find(e => e.id && e.id === race.leszyrun_event_id)
    || timed.find(e => dayOf(e.date) === dayOf(race.date) && townKey(race.location)
      && seriesName(e.name) === seriesName(race.name) && townKey(e.location) === townKey(race.location))
  return ev?.slug ? `/events/${ev.slug}/results` : null
}
