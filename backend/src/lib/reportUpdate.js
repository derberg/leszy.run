// What accepting a calendar_event_reports row writes to calendar_events.
//
// A report names the column it corrects, and anybody can send one, logged in or not
// (submit-contribution). The accept route used to write `eventUpdate[report.field] = value`
// for whatever name the report held, so a report could name `status`, `source` or
// `locked_fields`, and a `javascript:` link in a URL field became a clickable href on the
// admin's screen and on public pages. Only the fields „Zgłoś problem” offers are written, and a
// link must be http(s). Keep REPORT_FIELDS equal to the list in
// supabase/functions/_shared/contributionValidation.js (backend/test/reportUpdate.test.js).

export const REPORT_FIELDS = Object.freeze([
  'name', 'date', 'location', 'voivodeship', 'distances', 'event_type',
  'registration_url', 'website', 'regulamin_url', 'price_from', 'price_to',
  'registration_deadline', 'location_map', 'cancelled',
])
const URL_FIELDS = ['registration_url', 'website', 'regulamin_url']
const LIST_FIELDS = ['distances', 'event_type']
const PRICE_FIELDS = ['price_from', 'price_to']
const DATE_FIELDS = ['date', 'registration_deadline']
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** The calendar_events columns an accepted report locks (a map correction writes lat and lng). */
export function reportLockFields(field) {
  if (field === 'location_map') return ['lat', 'lng']
  if (!REPORT_FIELDS.includes(field) || field === 'cancelled') return []
  return [field]
}

function isHttpUrl(v) {
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * @param {string} field the report's field
 * @param {string|null|undefined} value the suggested (or admin-overridden) value
 * @returns {{ update: Record<string, unknown> } | { skip: true } | { error: string }}
 *   `skip`: a report on a field the form does not offer (an old 'general' one): accepting it
 *   marks it reviewed and writes nothing to the event.
 */
export function reportEventUpdate(field, value) {
  if (!REPORT_FIELDS.includes(field)) return { skip: true }
  if (field === 'cancelled') return { update: { status: 'cancelled' } }

  const text = typeof value === 'string' ? value.trim() : value == null ? '' : String(value)
  if (!text) return { error: 'Brak wartości do zapisania.' }

  if (LIST_FIELDS.includes(field)) {
    return { update: { [field]: text.split(',').map((s) => s.trim()).filter(Boolean) } }
  }
  if (field === 'location_map') {
    const [lat, lng] = text.split(',').map(Number)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return { error: 'Nieprawidłowe współrzędne.' }
    }
    return { update: { lat, lng } }
  }
  if (URL_FIELDS.includes(field) && !isHttpUrl(text)) return { error: 'Link musi zaczynać się od http:// lub https://.' }
  if (PRICE_FIELDS.includes(field)) {
    const price = Number(text.replace(',', '.').replace(/\s*zł$/i, ''))
    if (!Number.isFinite(price) || price < 0 || price > 100000) return { error: 'Cena musi być liczbą złotych.' }
    return { update: { [field]: price } }
  }
  if (DATE_FIELDS.includes(field) && (!DATE_RE.test(text) || Number.isNaN(Date.parse(text)))) {
    return { error: 'Data musi mieć postać RRRR-MM-DD.' }
  }
  return { update: { [field]: text } }
}
