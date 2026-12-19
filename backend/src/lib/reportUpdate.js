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
 * @returns {{ update: Record<string, unknown> } | { error: string }}
 */
export function reportEventUpdate(field, value) {
  if (!REPORT_FIELDS.includes(field)) return { error: `Pole „${field}” nie może być poprawione zgłoszeniem.` }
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
  return { update: { [field]: text } }
}
