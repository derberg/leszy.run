// The save rules of a calendar event's fields, shared by the desktop cells and
// the mobile edit sheet. Saving a field locks it on the server, an empty one
// included: that is how „brak” is recorded.

const NUMERIC_FIELDS = new Set(['price_from', 'price_to'])
const ARRAY_FIELDS = new Set(['event_type', 'distances'])

export const hasValue = (v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)

export const isNumericField = (field) => NUMERIC_FIELDS.has(field)

// The Polish keypad of a phone types a comma.
const toNumber = (text) => Number(text.replace(',', '.'))

/** A price that is not a number, which would otherwise be saved as „brak”. */
export const isBadNumber = (field, text) =>
  NUMERIC_FIELDS.has(field) && text.trim() !== '' && !Number.isFinite(toNumber(text.trim()))

/**
 * „21,0975 km, 10 km” → two items: a single comma between digits is a decimal
 * one. A run of them separates, „5,10,21 km” → three, and nothing in a run is
 * taken for a decimal: „5,10,21,0975 km” → four.
 */
export function splitList(text) {
  const kept = text.replace(/[\d.]+(?:,[\d.]+)+/g, run => (/^\d+,\d+$/.test(run) ? run.replace(',', '\0') : run))
  return kept.split(',').map(s => s.replaceAll('\0', ',').trim()).filter(Boolean)
}

// Distances copied from the race's previous edition: saving them, unchanged
// too, confirms them. The server then locks the field and clears the marker.
const isCopied = (event, field) => field === 'distances' && Boolean(event.distances_copied_from)

/** The text an edit starts from. */
export function fieldText(event, field) {
  const v = event[field]
  if (!hasValue(v)) return ''
  return Array.isArray(v) ? v.join(', ') : String(v)
}

/**
 * The PATCH body for an edited field, or null when nothing changed. An empty
 * list saved again is a change: it is the desktop cell's only way to say „brak”.
 * So is an unchanged list still marked as copied from the previous edition.
 * @param {object} event
 * @param {string} field
 * @param {string} text
 */
export function fieldUpdate(event, field, text) {
  if (ARRAY_FIELDS.has(field)) {
    const list = hasValue(event[field]) && text === fieldText(event, field) ? event[field] : splitList(text)
    if (list.length > 0 && !isCopied(event, field) && JSON.stringify(list) === JSON.stringify(event[field])) return null
    return { [field]: list.length > 0 ? list : null }
  }
  const trimmed = text.trim()
  if (trimmed === fieldText(event, field)) return null
  if (trimmed === '') return { [field]: null }
  if (NUMERIC_FIELDS.has(field)) {
    const n = toNumber(trimmed)
    return { [field]: Number.isFinite(n) ? n : null }
  }
  return { [field]: trimmed }
}
