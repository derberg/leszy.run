// Short tab labels for the races of one edition page (/kalendarz/<series>[/<date>]), so a
// page with the adults' and the kids' race shows one race at a time instead of both one
// under the other. Shared by EventPage.jsx and the static page (scripts/generate-event-pages.js).
import { isKidsRace, fold } from '../../scripts/lib/eventSeries.js'

const MAX = 32
const WEEKDAYS = ['nd.', 'pn.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.']

const trimEdges = s => s.replace(/^[\s\-–—:|(,.]+/, '').replace(/[\s\-–—:|,.)]+$/, '').trim()
const capital = s => (s ? s[0].toLocaleUpperCase('pl') + s.slice(1) : s)
const short = s => (s.length > MAX ? `${s.slice(0, MAX - 1).trimEnd()}…` : s)

/** What a race's name adds to the main race's: 'Bieg X – biegi dzieci' after 'Bieg X' → 'biegi dzieci'. */
export function nameRest(name, primaryName) {
  const words = String(name).split(/\s+/).filter(Boolean)
  const base = String(primaryName).split(/\s+/).filter(Boolean).map(fold)
  let i = 0
  while (i < words.length && i < base.length && fold(words[i]) === base[i]) i++
  return trimEdges(words.slice(i).join(' '))
}

const words = s => String(s).split(/\s+/).filter(Boolean)

/**
 * The main race's own label when its name says more than the part it shares with every other
 * adults' race: 'Pobiegnij nad Bałtykiem - VII Krokowska 5' beside '… - XII Krokowska 10' →
 * 'VII Krokowska 5'. Otherwise '' ('Bieg X' beside 'Bieg X - Sztafety', or no shared start).
 */
function primaryRest(primary, others) {
  const own = words(primary.name)
  let shared = own.length
  for (const race of others) {
    const w = words(race.name)
    let i = 0
    while (i < shared && i < w.length && fold(w[i]) === fold(own[i])) i++
    shared = i
  }
  const rest = shared === 0 ? '' : trimEdges(own.slice(shared).join(' '))
  // A year or an edition number alone ('2026', 'XII') names no race.
  return /^[\divxlc.\s]+r?$/i.test(rest) ? '' : rest
}

function dayLabel(date) {
  const d = new Date(`${String(date).slice(0, 10)}T00:00:00`)
  return isNaN(d.getTime()) ? '' : `${WEEKDAYS[d.getDay()]} ${d.getDate()}.${String(d.getMonth() + 1).padStart(2, '0')}`
}

/**
 * One label per race, in the page's order (the main race first).
 * @param {{ name: string, date: string, is_kids?: boolean, event_type?: string[] }[]} races
 * @returns {{ label: string, title: string }[]} label for the tab, title the race's full name
 */
export function raceTabLabels(races) {
  if (!races?.length) return []
  const primary = races[0]
  const kids = races.map(isKidsRace)
  const kidsCount = kids.filter(Boolean).length
  // The same race on several days (a two-day festival listed per day): the day is the label.
  const sameName = races.every(r => fold(r.name) === fold(primary.name))
  const labels = races.map((race, i) => {
    if (sameName) return capital(dayLabel(race.date)) || race.name
    if (i === 0) {
      if (kids.slice(1).every(Boolean) && !kids[0]) return 'Dorośli'
      return capital(primaryRest(primary, races.filter((_, j) => j > 0 && !kids[j]))) || 'Bieg główny'
    }
    if (kids[i] && kidsCount === 1) return 'Dzieci'
    return capital(nameRest(race.name, primary.name)) || capital(dayLabel(race.date)) || race.name
  })
  // Two races with one label: the day tells them apart.
  const seen = new Map()
  labels.forEach(l => seen.set(l, (seen.get(l) || 0) + 1))
  return races.map((race, i) => ({
    label: short(seen.get(labels[i]) > 1 ? `${labels[i]} · ${dayLabel(race.date)}` : labels[i]),
    title: race.name,
  }))
}

/** The tab's id in the address (#…): the race's manifest slug, so a link can open the kids' tab. */
export const raceTabId = race => String(race.slug || race.id || '')

/** "2 biegi", "5 biegów": the Polish count above the tabs. */
export function racesCount(n) {
  const few = n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)
  return `${n} ${n === 1 ? 'bieg' : few ? 'biegi' : 'biegów'}`
}
