// A competition's free places: its limit less the confirmed entries (`taken`) and the places paid gift
// vouchers hold (`held`). The JS copy of the rule every SQL capacity check uses (claim_competition_slots,
// registration_order_fits, change_competition): taken + held + n <= capacity. A row without `held`
// (an older payload) counts none. Pure, plain ESM: runs in Deno, Node and the browser.

/** @param {{ capacity: number, taken: number, held?: number|null }} c → the free places, never negative */
export function freePlaces(c) {
  return Math.max(0, c.capacity - c.taken - (c.held ?? 0))
}

/** @param {{ capacity: number, taken: number, held?: number|null }} c → whether n more places fit */
export function fitsPlaces(c, n) {
  return c.taken + (c.held ?? 0) + n <= c.capacity
}

/**
 * The `capacity_below_taken` refusal's text: the limit cannot go below the confirmed entries (`taken`)
 * plus the places unused gift vouchers hold (`held`), both named when any place is held. `name` (the
 * competition) makes it the „Opublikuj zmiany” sentence. With nothing held (or `c` null: not read)
 * the wizard's sentence stays the plain one it always was.
 * @param {{ name?: string, taken: number, held?: number|null } | null} c
 * @param {{ publish?: boolean }} [opts]
 */
export function capacityBelowMessage(c, { publish = false } = {}) {
  const held = c?.held ?? 0
  if (publish) {
    const base = `Nie można opublikować: limit „${c?.name ?? ''}” jest mniejszy niż liczba zapisanych (${c?.taken ?? '?'})`
    return held > 0 ? `${base} i niewykorzystanych voucherów prezentowych (${held}).` : `${base}.`
  }
  return held > 0
    ? `Limit nie może być mniejszy niż liczba zapisanych (${c.taken}) i niewykorzystanych voucherów prezentowych (${held}).`
    : 'Limit nie może być mniejszy niż liczba zapisanych.'
}
