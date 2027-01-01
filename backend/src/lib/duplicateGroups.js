import { jaccardSimilarity, citiesMatch, citiesConflict, nameDistancesConflict, sameDostartuSignup } from '../scrapers/dedup.js'
import { isKidsRaceBeside } from '../../../public/scripts/lib/eventSeries.js'

/** Both rows sign up at one address (or one dostartu event under two addresses): one signup listed twice, whatever the names say. */
const sameRegistration = (a, b) => {
  if (sameDostartuSignup(a, b)) return true
  const url = r => String(r?.registration_url ?? '').trim().toLowerCase().replace(/\/+$/, '')
  return url(a) !== '' && url(a) === url(b)
}

/**
 * Should the admin "Duplikaty" tab offer these two same-date events as one?
 *
 * Tiered match. This is a manual-review tab — false positives are
 * dismissable, missed duplicates are not — so the same-city bar is
 * deliberately low (0.15). Real duplicates cluster at jaccard 0.25–0.33 (one
 * name is a short variant of the other, e.g. "Wataha 7 km" vs "Wataha 7 km
 * Nordic Walking"), so a single 0.35 cutoff silently hid every duplicate. The
 * 0.6 tier still matches without a city match, for a row with a missing or
 * misspelt town, but never across two plainly different towns: on 11 November
 * every town runs a "Bieg Niepodległości", and the name-only tier put about
 * fifty of them in one group. The merge got the same guard in #284.
 *
 * A kids' race beside the main one ("… - Bieg dla dzieci") is not a duplicate:
 * since #626 the race page shows the two as tabs of one series, each with its
 * own signup. It still is one when both rows sign up at the same address. The same holds for
 * two races whose names state different distances ("… na 5 km" and "… na 10 km").
 *
 * One dostartu event id is a duplicate outright, whatever the names and towns
 * say ("Oleszyce" and "Zabiała, Stare Oleszyce" on 2027-02-28).
 */
export function isDuplicatePair(a, b) {
  if (sameDostartuSignup(a, b)) return true
  if (citiesConflict(a.location, b.location)) return false
  if (!sameRegistration(a, b) && (isKidsRaceBeside(a, b) || isKidsRaceBeside(b, a) || nameDistancesConflict(a.name, b.name))) return false
  const sim = jaccardSimilarity(a.name, b.name)
  if (sim > 0.6) return true
  return citiesMatch(a.location, b.location) && sim > 0.15
}

const dayOf = (d) => String(d).slice(0, 10)

/**
 * The candidates that are the same race as `row`, leaving out pairs dismissed in
 * the Duplikaty tab. The one test for every approval: run-auto-approve.js and
 * PATCH /calendar-events/:id/approve.
 * @param {Set<string>} dismissed `${id1}:${id2}` keys, both orders
 */
export function findTwins(row, candidates, dismissed = new Set()) {
  return candidates.filter((other) => other.id !== row.id
    && dayOf(other.date) === dayOf(row.date)
    && !dismissed.has(`${row.id}:${other.id}`)
    && isDuplicatePair(row, other))
}

/**
 * Groups same-date events into duplicate clusters of two or more.
 *
 * Two clusters join only when no member of one conflicts by town with a
 * member of the other. Without that, a row with no location bridged
 * "Bieg Niepodległości" in Radom to the one in Gdynia, since each pair on its
 * own passed.
 *
 * @param {Array<{id: string, name: string, date: string, location: ?string}>} events
 * @param {Set<string>} dismissed `${id1}:${id2}` keys, both orders
 */
export function groupDuplicates(events, dismissed = new Set()) {
  const byDate = {}
  for (const e of events) (byDate[e.date] ||= []).push(e)

  const parent = {}
  const members = {}
  for (const e of events) { parent[e.id] = e.id; members[e.id] = [e] }
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] } return x }
  const union = (a, b) => {
    const ra = find(a), rb = find(b)
    if (ra === rb) return
    const clash = members[ra].some(x => members[rb].some(y => citiesConflict(x.location, y.location) && !sameDostartuSignup(x, y)))
    if (clash) return
    parent[ra] = rb
    members[rb] = members[rb].concat(members[ra])
    delete members[ra]
  }

  for (const sameDay of Object.values(byDate)) {
    for (let i = 0; i < sameDay.length; i++) {
      for (let j = i + 1; j < sameDay.length; j++) {
        const a = sameDay[i], b = sameDay[j]
        if (dismissed.has(`${a.id}:${b.id}`)) continue
        if (isDuplicatePair(a, b)) union(a.id, b.id)
      }
    }
  }

  return Object.values(members)
    .filter(g => g.length > 1)
    .sort((a, b) => a[0].date.localeCompare(b[0].date))
}
