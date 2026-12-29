// A recurring run the operator does not want in the calendar at all. Rejecting an edition
// hides only that row (its source_id), so the next edition comes back to the review queue
// under a new id. A series listed here is dropped at the merge instead.
//
// "Bieg do Herbacianego Domku": a free social run in Park Bródnowski, Warszawa, at least
// monthly. maratonypolskie lists each edition with no distance, link or fee, sometimes as
// "Herbatka u Tadka #339" or "Herbatka u Tadka, czyli Bieg do Herbacia..." (long names are
// cut). Banned by the operator on 2026-12-29, after nine rows; no other name of the 4236 in
// calendar_events matched.
const BANNED = /bieg\s+do\s+herbac|herbatka\s+u\s+tadka/i

export function isBannedSeries(name) {
  return BANNED.test(name || '')
}
