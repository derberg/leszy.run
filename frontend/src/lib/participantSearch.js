// The search box above the cards of the phone and tablet layout: a bib or a name, typed
// without looking for the Polish letters.

/** Lower case, without diacritics: „Świerk” → „swierk”. */
export const fold = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l').trim()

/** Digits match the start of the bib, anything else every typed word against the name. */
export function matchesPerson(person, query) {
  const q = fold(query).replace(/^#/, '')
  if (!q) return true
  if (/^\d+$/.test(q)) return String(person?.bibNumber ?? '').startsWith(q)
  const name = fold(`${person?.firstName ?? ''} ${person?.lastName ?? ''}`)
  return q.split(/\s+/).every(word => name.includes(word))
}

/**
 * The rows a query leaves, in their order, with the exact bib first.
 * @param {(row: object) => object} personOf the runner of a row
 */
export function searchPeople(rows, query, personOf = (r) => r) {
  const found = rows.filter(r => matchesPerson(personOf(r), query))
  const bib = fold(query).replace(/^#/, '')
  const exact = found.filter(r => String(personOf(r)?.bibNumber ?? '') === bib)
  return exact.length ? [...exact, ...found.filter(r => !exact.includes(r))] : found
}
