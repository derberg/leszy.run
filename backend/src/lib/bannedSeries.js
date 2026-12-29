// A recurring run the operator does not want in the calendar at all. Rejecting an edition
// hides only that row (its source_id), so the next edition comes back to the review queue
// under a new id. A series listed here is dropped at the merge instead.
//
// "Bieg do Herbacianego Domku": a free social run in Park Bródnowski, Warszawa, at least
// monthly. maratonypolskie lists each edition with no distance, link or fee, sometimes as
// "Herbatka u Tadka czyli Bieg do herbacian..." (names are cut). Five were rejected by hand;
// banned by the operator on 2026-12-29.
const BANNED = /bieg\s+do\s+herbacian/i

export function isBannedSeries(name) {
  return BANNED.test(name || '')
}
