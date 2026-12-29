/**
 * The pre-publish review's findings about the columns that are still empty and
 * undecided on this event.
 * @returns {Array<[string, { verdict: string, summary?: string, decided_at?: string }]>}
 */
export function fieldVerdicts(event) {
  return Object.entries(event.field_verdicts || {}).filter(([field]) => {
    const value = event[field]
    const empty = value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
    return empty && !(event.locked_fields || []).includes(field)
  })
}
