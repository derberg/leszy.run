/** Polish plural form: 1 one, 2-4 few (not 12-14), everything else many. */
export function plural(n, one, few, many) {
  const a = Math.abs(n)
  if (a === 1) return one
  const last = a % 10
  const tens = a % 100
  if (last >= 2 && last <= 4 && !(tens >= 12 && tens <= 14)) return few
  return many
}
