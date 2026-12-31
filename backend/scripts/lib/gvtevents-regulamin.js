// Deterministic regulamin discovery for races that register on gvtevents.pl.
//
// gvtevents has no rules file. The organizer types the rules into the event,
// and the event page shows them in its #regulamin section, so the event page is
// the regulamin. The page's HTML is an empty script shell: the text comes from
//   https://gvtevents.pl/api/index.php?route=app/state
// which lists every event with its rules, so neither the search step nor the
// registration page resolver sees it.
//
// 27. Toyota EKO Półmaraton Wałbrzych (2027-09-05, motivato) is the case. On
// 2026-12-31 its event held 12 445 characters of 2027 rules, and the row was
// stamped as searched with regulamin_url null.
//
// GUARDS. Any one failing returns null and leaves the field to the web search.
//   1. The event id equals the URL slug. A copy ("<slug>-kopia-mxsxoxw4") is
//      another event, and the Toyota race has one, with no rules.
//   2. The event is published. The site shows no other event to a visitor.
//   3. The text reads as a regulamin. The default "Regulamin do uzupełnienia."
//      and one-line notes ("Regulamin zostanie opublikowany...") do not.
//   4. The text names the race and its date, year included, so rules carried
//      over from last year's event do not count.

import { eventNameHits, looksLikeRegulamin } from '../../src/lib/looksLikeRegulamin.js'
import { dateMentions, mentionsDay } from './dateMentions.js'

const BASE = 'https://gvtevents.pl'
const STATE_URL = `${BASE}/api/index.php?route=app/state`

/**
 * The gvtevents event slug from the row's registration_url or website.
 * @returns {string|null}
 */
export function gvteventsSlug(row) {
  for (const url of [row.registration_url, row.website]) {
    const m = (url || '').match(/^https?:\/\/(?:www\.)?gvtevents\.pl\/event\/([a-z0-9-]+)\/?(?:[?#]|$)/i)
    if (m) return m[1]
  }
  return null
}

async function fetchEvents(timeoutMs) {
  // One deadline for headers and body.
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(STATE_URL, { redirect: 'follow', signal: ctrl.signal })
    if (!res.ok) return []
    const events = (await res.json())?.data?.events
    return Array.isArray(events) ? events : []
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The event page, when it shows this race's real rules, or null.
 */
export async function resolveGvteventsRegulamin(row, { timeoutMs = 10000 } = {}) {
  const slug = gvteventsSlug(row)
  const date = String(row.date || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!slug || !date) return null

  const event = (await fetchEvents(timeoutMs)).find((e) => e?.id === slug)
  if (!event || event.status !== 'published') return null

  const rules = String(event.rules || '')
  if (looksLikeRegulamin(rules, { eventName: row.name }).verdict !== 'regulamin') return null
  // Two distinctive words of the race name, or the only one it has.
  const name = eventNameHits(rules, row.name)
  if (name.of === 0 || name.hits < Math.min(2, name.of)) return null
  const [year, month, day] = date.slice(1).map(Number)
  if (!mentionsDay(dateMentions(rules), { day, month, year })) return null

  return `${BASE}/event/${slug}`
}
