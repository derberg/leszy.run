// An accepted user report is a person's correction, like an admin edit, so it
// locks the field it changed (calendar_events.locked_fields): publish and
// enricher sync must not write the scraped value back over it. The accept
// route wrote the value and locked nothing; harmless while publish only filled
// empty fields, but regulamin_url now follows its scraper_all record
// (lib/publishRegulamin.js), which would revert an accepted correction to the
// very link the runner reported. "cancelled" sets the status, not a field.

/**
 * @param {string[]|null|undefined} current calendar_events.locked_fields
 * @param {string} field calendar_event_reports.field
 * @returns {string[]|null} the new list, or null when nothing changes
 */
export function lockedFieldsAfterReport(current, field) {
  if (!field || field === 'cancelled') return null
  const list = Array.isArray(current) ? current : []
  if (list.includes(field)) return null
  return [...list, field]
}
