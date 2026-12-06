/**
 * A distance for display: metres under a kilometre ("800 m"), else kilometres with one
 * decimal and a Polish comma ("13,6 km"), rounded to the nearest 0,1 km.
 * @param {number} meters
 * @returns {string}
 */
export function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`
  return `${(Math.round(meters / 100) / 10).toFixed(1).replace('.', ',')} km`
}
