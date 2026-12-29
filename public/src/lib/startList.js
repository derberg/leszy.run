// The public start list (RA8 / RA8d) as display values, from the /api/startlist
// snapshot (start_list() in Supabase), and its filters. Pure, so the page and the
// unit tests call the same functions. No birth date, contact, bib or price ever
// reaches it: start_list() does not return them.
//
// An entry's category is its kids group in a kids competition, else its age group.
// The filters live in the page's state, never in the URL: a search names a person,
// and the address is what analytics sees.
//
// Entries awaiting payment are listed by name as „czeka na wpłatę” (user decision
// 2026-11-22, relaxing ruling P3-R14, which only counted them). No town at all
// (user decision 2026-11-22): the organizer keeps it, the public list never shows it. An entry is 'paid' (money moved), 'free'
// (nothing to pay: a free event or a 0 zł entry) or 'awaiting'; only 'paid'
// reads „opłacone”. A free event never mentions payment.
//
// Ruling P3-R15: the limit counts paid entries only, so „N / limit” and the bar
// are paid + free; an entry awaiting payment holds no place and is only named
// beside them („+N czeka na wpłatę”).
//
// A confirmed team is one entry of the list and one slot of its competition (D5-28), so a team
// competition's numbers count teams. A team has no club, gender or age group: Kategoria, Płeć and
// Klub hide it (ruling 8), and search reads its name and its members' names. `size` is the squad; the
// names can be fewer, because a person who has not accepted yet is not named: `unnamed` counts them
// („+2 czekają na potwierdzenie”).
//
// A paid gift voucher holds a place in its competition until it is redeemed (competitions.held,
// served by /api/event, not by start_list()). It is no entry, so it is never in „N opłacone” or in
// „N / limit”; the card and the header name it („1 z vouchera”) and the bar shows it, so a
// smaller „wolne” on the event page is explained. Nothing about the buyer or the recipient.

import { countPl, pluralPl } from './plural.js'

const pct = (n, of) => (of > 0 ? Math.round((n / of) * 1000) / 10 : 0)

const paidText = (n) => countPl(n, ['opłacone', 'opłacone', 'opłaconych'])
const freeText = (n) => `${n} bez opłaty`
const awaitingText = (n) => `+${n} ${pluralPl(n, 'czeka', 'czekają', 'czeka')} na wpłatę`
const registeredText = (n) => countPl(n, ['osoba zapisana', 'osoby zapisane', 'osób zapisanych'])
const teamsText = (n) => countPl(n, ['drużyna zapisana', 'drużyny zapisane', 'drużyn zapisanych'])
const sizeText = (n) => countPl(n, ['osoba', 'osoby', 'osób'])
const unnamedText = (n) => `+${n} ${pluralPl(n, 'czeka', 'czekają', 'czeka')} na potwierdzenie`

const heldText = (n) => `${n} z ${n === 1 ? 'vouchera' : 'voucherów'}`

const isTeam = (e) => e.kind === 'team'

/** The entry's payment label on a paid event: „opłacone”, „czeka na wpłatę” or none (free). */
const badgeOf = (payment, paidEvent) => {
  if (!paidEvent) return null
  if (payment === 'paid') return 'opłacone'
  if (payment === 'awaiting') return 'czeka na wpłatę'
  return null
}
const sum = (rows, k) => rows.reduce((n, c) => n + (c[k] ?? 0), 0)

// A paid event's header for a team competition: the unit is in every phrase, so it never reads as
// people. race-registration skill, teams.md: people and teams are never added into one number.
const teamPaidText = (n) => countPl(n, ['drużyna opłacona', 'drużyny opłacone', 'drużyn opłaconych'])
const teamFreeText = (n) => `${countPl(n, ['drużyna', 'drużyny', 'drużyn'])} bez opłaty`
const teamAwaitingText = (n) => `+${countPl(n, ['drużyna', 'drużyny', 'drużyn'])} ${pluralPl(n, 'czeka', 'czekają', 'czeka')} na wpłatę`
const peoplePaidText = (n) => countPl(n, ['osoba opłacona', 'osoby opłacone', 'osób opłaconych'])
const peopleFreeText = (n) => `${countPl(n, ['osoba', 'osoby', 'osób'])} bez opłaty`
const peopleAwaitingText = (n) => `+${countPl(n, ['osoba', 'osoby', 'osób'])} ${pluralPl(n, 'czeka', 'czekają', 'czeka')} na wpłatę`

/**
 * „53 opłacone · 5 bez opłaty · +2 czekają na wpłatę” with no team competition, as before. With
 * one, people (the individual competitions, when there are any) then teams, each phrase with its
 * unit: „2 osoby opłacone · 2 drużyny opłacone · 1 drużyna bez opłaty · +1 drużyna czeka na wpłatę”.
 */
function paidHeader(peopleComps, teamComps) {
  const part = (rows, [paid, free, awaiting], always) => {
    const p = sum(rows, 'paid')
    const f = sum(rows, 'free')
    const a = sum(rows, 'awaiting')
    return [p > 0 || always ? paid(p) : null, f > 0 ? free(f) : null, a > 0 ? awaiting(a) : null]
  }
  if (!teamComps.length) return part(peopleComps, [paidText, freeText, awaitingText], true).filter(Boolean).join(' · ')
  return [
    ...(peopleComps.length ? part(peopleComps, [peoplePaidText, peopleFreeText, peopleAwaitingText], true) : []),
    ...part(teamComps, [teamPaidText, teamFreeText, teamAwaitingText], true),
  ].filter(Boolean).join(' · ')
}

function teamEntry(e, paidEvent) {
  const membersText = e.members.join(', ')
  const size = sizeText(e.size)
  const unnamed = Math.max(0, (e.size ?? 0) - e.members.length)
  return {
    kind: 'team',
    name: e.name,
    members: e.members,
    membersText,
    unnamedText: unnamed > 0 ? unnamedText(unnamed) : null,
    squad: e.size ?? 0,
    size,
    club: null,
    categoryId: e.categoryId,
    competition: e.competition,
    category: null,
    gender: null,
    where: membersText,
    what: `${e.competition} · ${size}`,
    badge: badgeOf(e.payment, paidEvent),
    awaiting: paidEvent && e.payment === 'awaiting',
  }
}

/**
 * @param {object} snapshot the /api/startlist answer
 * @param {{ paidEvent: boolean, held?: Record<string, number> }} opts paidEvent: the event's
 *   pricingMode is not 'free'; held: places paid gift vouchers hold, by categoryId (/api/event)
 */
export function startListView(snapshot, { paidEvent, held = {} }) {
  const comps = snapshot?.competitions ?? []
  const entries = snapshot?.entries ?? []
  const teamComps = comps.filter((c) => c.kind === 'team')
  const peopleComps = comps.filter((c) => c.kind !== 'team')
  const teams = sum(teamComps, 'paid') + sum(teamComps, 'free')
  const people = sum(peopleComps, 'paid') + sum(peopleComps, 'free')
  const heldOf = (c) => (Number.isInteger(held[c.categoryId]) && held[c.categoryId] > 0 ? held[c.categoryId] : 0)
  const heldAll = comps.reduce((n, c) => n + heldOf(c), 0)
  const header = [
    paidEvent
      ? paidHeader(peopleComps, teamComps)
      : [people > 0 || teams === 0 ? registeredText(people) : null, teams > 0 ? teamsText(teams) : null].filter(Boolean).join(' · '),
    heldAll > 0 ? heldText(heldAll) : null,
  ].filter(Boolean).join(' · ')
  return {
    header,
    paidEvent,
    competitions: comps.map((c) => {
      const cPaid = c.paid ?? 0
      const cFree = c.free ?? 0
      const cAwaiting = c.awaiting ?? 0
      const paidPct = Math.min(100, pct(cPaid, c.capacity))
      const freePct = Math.min(100 - paidPct, pct(cFree, c.capacity))
      const cHeld = heldOf(c)
      const heldPct = Math.min(100 - paidPct - freePct, pct(cHeld, c.capacity))
      return {
        categoryId: c.categoryId,
        name: c.name,
        label: c.kind === 'team' ? `${c.name} · drużyny` : c.name,
        isKids: c.isKids === true,
        taken: cPaid + cFree,
        capacity: c.capacity,
        paidPct,
        freePct,
        heldPct,
        paidLabel: paidEvent && cPaid > 0 ? paidText(cPaid) : null,
        freeLabel: paidEvent && cFree > 0 ? freeText(cFree) : null,
        awaitingLabel: cAwaiting > 0 ? awaitingText(cAwaiting) : null,
        heldLabel: cHeld > 0 ? heldText(cHeld) : null,
      }
    }),
    entries: entries.map((e) => {
      if (isTeam(e)) return teamEntry(e, paidEvent)
      const category = e.kidsGroupLabel ?? e.ageGroupLabel ?? null
      return {
        name: e.name,
        club: e.club ?? null,
        categoryId: e.categoryId,
        competition: e.competition,
        category,
        gender: e.gender ?? null,
        where: e.club ?? '',
        what: [e.competition, category].filter(Boolean).join(' · '),
        badge: badgeOf(e.payment, paidEvent),
        awaiting: paidEvent && e.payment === 'awaiting',
      }
    }),
  }
}

/** „Bez klubu” in the club filter. */
export const NO_CLUB = '__none'

const collator = new Intl.Collator('pl-PL')

/** Lower case, no diacritics („Wiśniewska” → „wisniewska”, „Łoś” → „los”). */
export function foldPl(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
}

/**
 * The choices of RA8's selects, from the list itself: competitions in card order,
 * categories and clubs in Polish order, „Bez klubu” only when somebody has no club.
 * With a kids competition selected the genders read „Dziewczynki” / „Chłopcy”.
 * @param {ReturnType<typeof startListView>} view
 * @param {{ categoryId?: string }} [selected] the viewer's current filters
 */
export function startListFilterOptions(view, { categoryId = '' } = {}) {
  const kids = (view?.competitions ?? []).some((c) => c.categoryId === categoryId && c.isKids)
  const genderLabels = kids ? { K: 'Dziewczynki', M: 'Chłopcy' } : { K: 'Kobiety', M: 'Mężczyźni' }
  // A team has neither a gender nor a club, so it offers no „Bez klubu”.
  const entries = (view?.entries ?? []).filter((e) => !isTeam(e))
  const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort(collator.compare)
  const genders = new Set(entries.map((e) => e.gender))
  const clubs = uniq(entries.map((e) => e.club)).map((c) => ({ value: c, label: c }))
  if (entries.some((e) => !e.club)) clubs.push({ value: NO_CLUB, label: 'Bez klubu' })
  return {
    competitions: (view?.competitions ?? []).map((c) => ({ value: c.categoryId, label: c.name })),
    categories: uniq(entries.map((e) => e.category)),
    genders: ['K', 'M'].filter((g) => genders.has(g)).map((value) => ({ value, label: genderLabels[value] })),
    clubs,
  }
}

/**
 * The entries a viewer's filters keep, in start_list's order. Every empty filter
 * keeps everyone; `club` '__none' keeps those with no club; `q` matches name
 * and club, ignoring case and Polish diacritics, its words in any order („Łoś Tomasz”) but
 * all in one name or club. A team stays only with `category`,
 * `gender` and `club` empty, and `q` matches its name and first names. `total` is the
 * whole list.
 * @param {ReturnType<typeof startListView>} view
 * @param {{ categoryId?: string, category?: string, gender?: string, club?: string, q?: string }} filters
 */
export function filterStartList(view, { categoryId = '', category = '', gender = '', club = '', q = '' } = {}) {
  const all = view?.entries ?? []
  const words = foldPl(q).split(/\s+/).filter(Boolean)
  const matches = (field) => { const f = foldPl(field); return words.every((w) => f.includes(w)) }
  const entries = all.filter((e) =>
    (!categoryId || e.categoryId === categoryId)
    && (isTeam(e)
      ? !category && !gender && !club
      : (!category || e.category === category)
        && (!gender || e.gender === gender)
        && (!club || (club === NO_CLUB ? !e.club : e.club === club)))
    && (!words.length || (isTeam(e) ? [e.name, ...e.members] : [e.name, e.club]).some(matches)))
  return { entries, total: all.length }
}

/** How many selects are set (the collapsed „Filtry (N)” toggle); the search is outside the panel. */
export function activeFilterCount({ categoryId = '', category = '', gender = '', club = '' } = {}) {
  return [categoryId, category, gender, club].filter(Boolean).length
}

/**
 * The shown entries as RA8's two lists: people, then teams, each in start_list's order.
 * @param {Array<object>} entries
 */
export function splitStartList(entries) {
  return { people: entries.filter((e) => !isTeam(e)), teams: entries.filter(isTeam) }
}

/**
 * „Na liście: …” for the shown entries. With no team on the list it is the bare number, as
 * before; with one, people and teams each with their unit, never added (race-registration skill, teams.md).
 * @param {{ people: object[], teams: object[] }} shown
 * @param {{ people: object[], teams: object[] }} all the whole list, for „z N”
 * @param {boolean} filtered
 */
export function startListCountText(shown, all, filtered) {
  if (all.teams.length === 0) return `${shown.people.length}${filtered ? ` z ${all.people.length}` : ''}`
  const part = (n, of, forms) => `${countPl(n, forms)}${filtered ? ` z ${of}` : ''}`
  return [
    all.people.length > 0 ? part(shown.people.length, all.people.length, ['osoba', 'osoby', 'osób']) : null,
    part(shown.teams.length, all.teams.length, ['drużyna', 'drużyny', 'drużyn']),
  ].filter(Boolean).join(' · ')
}
